import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";

import app from "../src/app/app.js";
import { UserRole, UserStatus } from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import { completeLoginWithOtpViaHttp } from "./test-isolation.helper.js";

const TEST_EMAIL_SUFFIX = "@scn-test.ozyin.local";
const TEST_SLUG_PREFIX = "test-scn-";
const TEST_PASSWORD = "StrongPassword123!";

let server: http.Server;
let baseUrl: string;

const makeEmail = (tag: string): string =>
  `${tag.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${TEST_EMAIL_SUFFIX}`;

const cleanupTestData = async (): Promise<void> => {
  await prisma.supportConversation.deleteMany({
    where: { customerEmail: { endsWith: TEST_EMAIL_SUFFIX } },
  });
  await prisma.jobApplication.deleteMany({
    where: { applicantEmail: { endsWith: TEST_EMAIL_SUFFIX } },
  });
  await prisma.jobPosting.deleteMany({
    where: { slug: { startsWith: TEST_SLUG_PREFIX } },
  });
  await prisma.user.deleteMany({
    where: { email: { endsWith: TEST_EMAIL_SUFFIX } },
  });
};

const createAccountAndLogin = async (role: UserRole, tag: string) => {
  const email = makeEmail(`${role}-${tag}`);
  const passwordHash = await bcrypt.hash(TEST_PASSWORD, 10);
  const user = await prisma.user.create({
    data: {
      name: `${role} ${tag}`,
      email,
      password: passwordHash,
      role,
      status: UserStatus.ACTIVE,
      emailVerifiedAt: new Date(),
    },
  });

  const { body } = await completeLoginWithOtpViaHttp(baseUrl, {
    email,
    password: TEST_PASSWORD,
  });

  return { user, token: body.data!.accessToken!, email };
};

describe("Support Chat, Careers/Hiring, Real-Time Notifications & Security Guards Suite", () => {
  before(async () => {
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
        resolve();
      });
    });
    await cleanupTestData();
  });

  beforeEach(async () => {
    await cleanupTestData();
  });

  after(async () => {
    await cleanupTestData();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("requires customer login for Support Chat, enforces IDOR protection, and allows staff reply flow", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "sup-admin");
    const customer = await createAccountAndLogin(UserRole.USER, "sup-cust");
    const otherCustomer = await createAccountAndLogin(UserRole.USER, "sup-other");

    // Unauthenticated guest must be rejected with 401
    const guestStartRes = await fetch(`${baseUrl}/support-chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        customerName: "Guest User",
        customerEmail: makeEmail("guest-sup"),
        subject: "Guest Inquiry",
        message: "Should require sign in",
      }),
    });
    assert.equal(guestStartRes.status, 401);

    const guestListRes = await fetch(`${baseUrl}/support-chat/my`);
    assert.equal(guestListRes.status, 401);

    // Authenticated customer starts conversation
    const startRes = await fetch(`${baseUrl}/support-chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${customer.token}`,
      },
      body: JSON.stringify({
        customerName: "Tanvir Customer",
        customerEmail: customer.email,
        customerPhone: "01711000011",
        subject: "Order Delivery Inquiry",
        message: "When will my gadget parcel arrive?",
      }),
    });
    assert.equal(startRes.status, 201);
    const startJson = (await startRes.json()) as {
      data: { conversation: { id: string } };
    };
    const convId = startJson.data.conversation.id;

    // Another customer cannot read this conversation (IDOR protection)
    const badFetch = await fetch(`${baseUrl}/support-chat/my/${convId}`, {
      headers: { Authorization: `Bearer ${otherCustomer.token}` },
    });
    assert.equal(badFetch.status, 403);

    // Owning customer reads conversation
    const goodFetch = await fetch(`${baseUrl}/support-chat/my/${convId}`, {
      headers: { Authorization: `Bearer ${customer.token}` },
    });
    assert.equal(goodFetch.status, 200);

    // Admin fetches inbox & thread -> marks customer message as seen
    const adminInbox = await fetch(`${baseUrl}/support-chat/admin`, {
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    assert.equal(adminInbox.status, 200);

    const adminThreadRes = await fetch(`${baseUrl}/support-chat/admin/${convId}`, {
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    assert.equal(adminThreadRes.status, 200);
    const adminThreadJson = (await adminThreadRes.json()) as {
      data: {
        conversation: {
          unreadForAdmin: number;
          messages: Array<{ senderRole: string; seenAt: string | null }>;
        };
      };
    };
    assert.equal(adminThreadJson.data.conversation.unreadForAdmin, 0);
    assert.ok(adminThreadJson.data.conversation.messages[0]?.seenAt);

    // Admin marks conversation as unseen, then replies
    const adminMarkUnseen = await fetch(
      `${baseUrl}/support-chat/admin/${convId}/read`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${admin.token}`,
        },
        body: JSON.stringify({ seen: false }),
      },
    );
    assert.equal(adminMarkUnseen.status, 200);
    const adminUnseenJson = (await adminMarkUnseen.json()) as {
      data: { conversation: { unreadForAdmin: number } };
    };
    assert.equal(adminUnseenJson.data.conversation.unreadForAdmin, 1);

    const replyRes = await fetch(`${baseUrl}/support-chat/admin/${convId}/reply`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ body: "Dispatched via Steadfast today!" }),
    });
    assert.equal(replyRes.status, 201);

    // Customer opens thread -> marks staff reply as seen, then can toggle unseen
    const custSeenFetch = await fetch(`${baseUrl}/support-chat/my/${convId}`, {
      headers: { Authorization: `Bearer ${customer.token}` },
    });
    assert.equal(custSeenFetch.status, 200);
    const custSeenJson = (await custSeenFetch.json()) as {
      data: {
        conversation: {
          unreadForCustomer: number;
          messages: Array<{ senderRole: string; seenAt: string | null }>;
        };
      };
    };
    assert.equal(custSeenJson.data.conversation.unreadForCustomer, 0);
    assert.ok(
      custSeenJson.data.conversation.messages.every((m) => Boolean(m.seenAt)),
    );

    const custMarkUnseen = await fetch(
      `${baseUrl}/support-chat/my/${convId}/read`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${customer.token}`,
        },
        body: JSON.stringify({ seen: false }),
      },
    );
    assert.equal(custMarkUnseen.status, 200);
    const custUnseenJson = (await custMarkUnseen.json()) as {
      data: { conversation: { unreadForCustomer: number } };
    };
    assert.equal(custUnseenJson.data.conversation.unreadForCustomer, 1);
  });

  it("enforces Careers RBAC, preserves partial PATCH fields, and blocks unsafe resumeUrl schemes", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "hr-admin");
    const mod = await createAccountAndLogin(UserRole.MODERATOR, "hr-mod");
    const slug = `${TEST_SLUG_PREFIX}growth-${Date.now()}`;

    const createRes = await fetch(`${baseUrl}/careers/admin/jobs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({
        title: "E-Commerce Ops Lead",
        slug,
        department: "Operations",
        location: "Dhaka",
        jobType: "PART_TIME",
        workplaceType: "HYBRID",
        status: "PAUSED",
        openings: 3,
        summary: "Lead daily gadget warehouse fulfillment and courier coordination.",
        responsibilities: "Oversee dispatch SLA and stock accuracy.",
        requirements: "2+ years in Dhaka e-commerce logistics.",
      }),
    });
    assert.equal(createRes.status, 201);
    const createdJob = ((await createRes.json()) as {
      data: { job: { id: string; jobType: string; workplaceType: string; status: string; openings: number } };
    }).data.job;

    // Partial PATCH updating only title must NOT reset jobType, workplaceType, status, or openings
    const patchRes = await fetch(`${baseUrl}/careers/admin/jobs/${createdJob.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ title: "Senior Ops Lead" }),
    });
    assert.equal(patchRes.status, 200);
    const patchedJob = ((await patchRes.json()) as {
      data: { job: { title: string; jobType: string; workplaceType: string; status: string; openings: number } };
    }).data.job;
    assert.equal(patchedJob.title, "Senior Ops Lead");
    assert.equal(patchedJob.jobType, "PART_TIME");
    assert.equal(patchedJob.workplaceType, "HYBRID");
    assert.equal(patchedJob.status, "PAUSED");
    assert.equal(patchedJob.openings, 3);

    // Reopen for public application test
    const openRes = await fetch(`${baseUrl}/careers/admin/jobs/${createdJob.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${admin.token}`,
      },
      body: JSON.stringify({ status: "OPEN" }),
    });
    assert.equal(openRes.status, 200);

    // Unsafe javascript: resumeUrl must be rejected with 400
    const xssApply = await fetch(`${baseUrl}/careers/jobs/${slug}/apply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        applicantName: "Candidate X",
        applicantEmail: makeEmail("cand-xss"),
        applicantPhone: "01711000022",
        resumeUrl: "javascript:alert(1)",
      }),
    });
    assert.equal(xssApply.status, 400);

    // Valid HTTPS application succeeds
    const validApply = await fetch(`${baseUrl}/careers/jobs/${slug}/apply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        applicantName: "Candidate Safe",
        applicantEmail: makeEmail("cand-ok"),
        applicantPhone: "01711000033",
        resumeUrl: "https://example.com/cv.pdf",
      }),
    });
    assert.equal(validApply.status, 201);

    // MODERATOR must NOT be allowed to DELETE job postings
    const modDeleteRes = await fetch(
      `${baseUrl}/careers/admin/jobs/${createdJob.id}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${mod.token}` },
      },
    );
    assert.equal(modDeleteRes.status, 403);
  });

  it("handles real-time notifications feed, test dispatch, read, and delete", async () => {
    const admin = await createAccountAndLogin(UserRole.ADMIN, "notif-admin");

    const testRes = await fetch(`${baseUrl}/notifications/test`, {
      method: "POST",
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    assert.equal(testRes.status, 201);
    const notifId = ((await testRes.json()) as {
      data: { notification: { id: string } };
    }).data.notification.id;

    const listRes = await fetch(`${baseUrl}/notifications`, {
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      data: { items: Array<{ id: string }>; unreadCount: number };
    };
    assert.ok(listJson.data.items.some((x) => x.id === notifId));

    const delRes = await fetch(`${baseUrl}/notifications/${notifId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    assert.equal(delRes.status, 200);

    const listAfter = await fetch(`${baseUrl}/notifications`, {
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    const listAfterJson = (await listAfter.json()) as {
      data: { items: Array<{ id: string }> };
    };
    assert.ok(!listAfterJson.data.items.some((x) => x.id === notifId));
  });
});
