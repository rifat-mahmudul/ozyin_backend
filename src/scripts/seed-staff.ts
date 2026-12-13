import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import bcrypt from "bcryptjs";
import { z } from "zod";

import { UserRole, UserStatus } from "../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";
import { normalizeBangladeshPhone } from "../utils/phone.js";

const staffSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.email().transform((v) => v.toLowerCase().trim()),
  phone: z
    .string({ error: "Mobile number is required" })
    .trim()
    .min(1, "Mobile number is required")
    .transform((value, ctx) => {
      const normalized = normalizeBangladeshPhone(value);
      if (!normalized) {
        ctx.addIssue({
          code: "custom",
          message:
            "Please provide a valid Bangladeshi phone number (e.g. 01XXXXXXXXX)",
        });
        return z.NEVER;
      }
      return normalized;
    }),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
  role: z.enum([UserRole.ADMIN, UserRole.MODERATOR]),
});

const run = async () => {
  const rl = readline.createInterface({ input, output });

  try {
    const roleInput =
      process.env.STAFF_ROLE?.trim().toUpperCase() ||
      (await rl.question("Role (ADMIN or MODERATOR) [ADMIN]: "))
        .trim()
        .toUpperCase() ||
      "ADMIN";

    const nameInput =
      process.env.STAFF_NAME?.trim() ||
      (await rl.question("Full name: ")).trim();

    const emailInput =
      process.env.STAFF_EMAIL?.trim() ||
      (await rl.question("Email: ")).trim();

    const phoneInput =
      process.env.STAFF_PHONE?.trim() ||
      (await rl.question("BD Mobile Number (01XXXXXXXXX): ")).trim();

    const passwordInput =
      process.env.STAFF_PASSWORD ||
      (await rl.question("Password (min 8 chars): "));

    const parsed = staffSchema.safeParse({
      name: nameInput,
      email: emailInput,
      phone: phoneInput,
      password: passwordInput,
      role: roleInput,
    });

    if (!parsed.success) {
      console.error("Invalid input:", parsed.error.issues[0]?.message);
      process.exitCode = 1;
      return;
    }

    const { name, email, phone, password, role } = parsed.data;
    const passwordHash = await bcrypt.hash(password, 12);

    const existing = await prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });

    const user = existing
      ? await prisma.$transaction(async (tx) => {
          await tx.refreshToken.updateMany({
            where: { userId: existing.id, revokedAt: null },
            data: { revokedAt: new Date() },
          });
          return tx.user.update({
            where: { id: existing.id },
            data: {
              name,
              phone,
              password: passwordHash,
              role,
              status: UserStatus.ACTIVE,
              emailVerifiedAt: new Date(),
              tokenVersion: { increment: 1 },
            },
            select: {
              id: true,
              name: true,
              email: true,
              phone: true,
              role: true,
              status: true,
            },
          });
        })
      : await prisma.user.create({
          data: {
            name,
            email,
            phone,
            password: passwordHash,
            role,
            status: UserStatus.ACTIVE,
            emailVerifiedAt: new Date(),
          },
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            role: true,
            status: true,
          },
        });

    console.log(
      `${existing ? "Updated" : "Created"} ${user.role} account: ${user.email} | ${user.phone} (${user.status})`,
    );
  } finally {
    rl.close();
    await prisma.$disconnect();
  }
};

void run();
