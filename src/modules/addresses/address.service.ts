import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import {
  CreateAddressInput,
  UpdateAddressInput,
} from "./address.validation.js";

export const listUserAddresses = async (userId: string) => {
  return prisma.address.findMany({
    where: { userId },
    orderBy: [{ isDefault: "desc" }, { updatedAt: "desc" }],
  });
};

export const createUserAddress = async (
  userId: string,
  input: CreateAddressInput,
) => {
  return prisma.$transaction(async (tx) => {
    const existingCount = await tx.address.count({ where: { userId } });
    const shouldBeDefault = input.isDefault || existingCount === 0;

    if (shouldBeDefault) {
      await tx.address.updateMany({
        where: { userId, isDefault: true },
        data: { isDefault: false },
      });
    }

    return tx.address.create({
      data: {
        userId,
        fullName: input.fullName,
        phone: input.phone,
        division: input.division,
        district: input.district,
        upazila: input.upazila,
        area: input.area,
        street: input.street,
        postalCode: input.postalCode,
        addressType: input.addressType,
        isDefault: shouldBeDefault,
      },
    });
  });
};

export const updateUserAddress = async (
  userId: string,
  addressId: string,
  input: UpdateAddressInput,
) => {
  const existing = await prisma.address.findFirst({
    where: { id: addressId, userId },
    select: { id: true },
  });

  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Address not found.");
  }

  return prisma.$transaction(async (tx) => {
    if (input.isDefault === true) {
      await tx.address.updateMany({
        where: { userId, id: { not: addressId }, isDefault: true },
        data: { isDefault: false },
      });
    }

    return tx.address.update({
      where: { id: addressId },
      data: {
        ...(input.fullName !== undefined && { fullName: input.fullName }),
        ...(input.phone !== undefined && { phone: input.phone }),
        ...(input.division !== undefined && { division: input.division }),
        ...(input.district !== undefined && { district: input.district }),
        ...(input.upazila !== undefined && { upazila: input.upazila }),
        ...(input.area !== undefined && { area: input.area }),
        ...(input.street !== undefined && { street: input.street }),
        ...(input.postalCode !== undefined && { postalCode: input.postalCode }),
        ...(input.addressType !== undefined && {
          addressType: input.addressType,
        }),
        ...(input.isDefault !== undefined && { isDefault: input.isDefault }),
      },
    });
  });
};

export const deleteUserAddress = async (
  userId: string,
  addressId: string,
): Promise<void> => {
  const existing = await prisma.address.findFirst({
    where: { id: addressId, userId },
    select: { id: true, isDefault: true },
  });

  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Address not found.");
  }

  await prisma.$transaction(async (tx) => {
    await tx.address.delete({ where: { id: addressId } });

    if (existing.isDefault) {
      const next = await tx.address.findFirst({
        where: { userId },
        orderBy: { updatedAt: "desc" },
        select: { id: true },
      });
      if (next) {
        await tx.address.update({
          where: { id: next.id },
          data: { isDefault: true },
        });
      }
    }
  });
};
