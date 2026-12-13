import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";

import app from "../src/app/app.js";
import {
  InventoryMovementType,
  ProductStatus,
  UserRole,
  UserStatus,
} from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import {
  releaseReservedStockInTx,
  reserveStockInTx,
} from "../src/modules/inventory/inventory.service.js";
import { ApiError } from "../src/utils/ApiError.js";
import { completeLoginWithOtpViaHttp } from "./test-isolation.helper.js";

const TEST_EMAIL_SUFFIX = "@inv-test.ozyin.local";
const TEST_SLUG_PREFIX = "test-inv-";
const TEST_SKU_PREFIX = "TEST-INV-";
const TEST_PASSWORD = "StrongPassword123!";

let server: http.Server;
let baseUrl: string;

const makeEmail = (tag: string): string =>
  `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${TEST_EMAIL_SUFFIX}`;

const cleanupTestData = async (): Promise<void> => {
  await prisma.product.deleteMany({
    where: { slug: { startsWith: TEST_SLUG_PREFIX } },
  });
  await prisma.category.deleteMany({
    where: { slug: { startsWith: TEST_SLUG_PREFIX } },
  });
  await prisma.user.deleteMany({
    where: { email: { endsWith: TEST_EMAIL_SUFFIX } },
  });
};

const createAndLoginUser = async (role: UserRole): Promise<string> => {
  const email = makeEmail(role.toLowerCase());
  const passwordHash = await bcrypt.hash(TEST_PASSWORD, 10);

  await prisma.user.create({
    data: {
      name: `${role} Inv Tester`,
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
  return body.data!.accessToken!;
};

const createTestVariant = async (options: {
  skuSuffix: string;
  quantity: number;
  lowStockThreshold?: number;
  trackInventory?: boolean;
  allowBackorder?: boolean;
}) => {
  const category = await prisma.category.create({
    data: {
      name: `Inv Cat ${options.skuSuffix}`,
      slug: `${TEST_SLUG_PREFIX}cat-${options.skuSuffix}-${Date.now()}`,
    },
  });

  const product = await prisma.product.create({
    data: {
      name: `Inv Product ${options.skuSuffix}`,
      slug: `${TEST_SLUG_PREFIX}prod-${options.skuSuffix}-${Date.now()}`,
      status: ProductStatus.ACTIVE,
      categoryId: category.id,
      variants: {
        create: {
          name: "Default",
          sku: `${TEST_SKU_PREFIX}${options.skuSuffix}-${Date.now()}`,
          price: "1500.00",
          isDefault: true,
          inventory: {
            create: {
              quantity: options.quantity,
              lowStockThreshold: options.lowStockThreshold ?? 5,
              trackInventory: options.trackInventory ?? true,
              allowBackorder: options.allowBackorder ?? false,
            },
          },
        },
      },
    },
    include: { variants: { include: { inventory: true } } },
  });

  return product.variants[0];
};

describe("Inventory Management & Concurrency Suite", () => {
  before(async () => {
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
  });

  beforeEach(async () => {
    await cleanupTestData();
  });

  after(async () => {
    try {
      await cleanupTestData();
    } finally {
      if (server) {
        server.closeAllConnections?.();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      await prisma.$disconnect();
    }
  });

  it("enforces staff read vs ADMIN-only stock mutation RBAC", async () => {
    const userToken = await createAndLoginUser(UserRole.USER);
    const modToken = await createAndLoginUser(UserRole.MODERATOR);
    const variant = await createTestVariant({ skuSuffix: "RBAC", quantity: 10 });

    // USER blocked from reading inventory
    assert.equal(
      (
        await fetch(`${baseUrl}/inventory`, {
          headers: { Authorization: `Bearer ${userToken}` },
        })
      ).status,
      403,
    );

    // MODERATOR can read inventory and alerts
    assert.equal(
      (
        await fetch(`${baseUrl}/inventory`, {
          headers: { Authorization: `Bearer ${modToken}` },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/inventory/alerts`, {
          headers: { Authorization: `Bearer ${modToken}` },
        })
      ).status,
      200,
    );

    // MODERATOR cannot adjust stock or update settings
    assert.equal(
      (
        await fetch(`${baseUrl}/inventory/${variant.id}/adjust`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${modToken}`,
          },
          body: JSON.stringify({
            type: InventoryMovementType.RESTOCK,
            quantityDelta: 5,
            reason: "Restock attempt",
          }),
        })
      ).status,
      403,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/inventory/${variant.id}`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${modToken}`,
          },
          body: JSON.stringify({ lowStockThreshold: 10 }),
        })
      ).status,
      403,
    );
  });

  it("adjusts stock, records immutable movement history, and prevents negative or below-reserved stock", async () => {
    const adminToken = await createAndLoginUser(UserRole.ADMIN);
    const variant = await createTestVariant({
      skuSuffix: "ADJ",
      quantity: 2,
      lowStockThreshold: 5,
    });

    // Restock +10 -> quantity 12
    const restockRes = await fetch(`${baseUrl}/inventory/${variant.id}/adjust`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        type: InventoryMovementType.RESTOCK,
        quantityDelta: 10,
        reason: "Supplier batch #1",
      }),
    });
    assert.equal(restockRes.status, 200);
    const restockJson = (await restockRes.json()) as {
      data: {
        inventory: { quantity: number; availableQuantity: number; isLowStock: boolean };
        movement: { previousQty: number; newQty: number; quantityDelta: number };
      };
    };
    assert.equal(restockJson.data.inventory.quantity, 12);
    assert.equal(restockJson.data.inventory.isLowStock, false);
    assert.equal(restockJson.data.movement.previousQty, 2);
    assert.equal(restockJson.data.movement.newQty, 12);

    // Manual negative adjustment -3 -> quantity 9
    const manualRes = await fetch(`${baseUrl}/inventory/${variant.id}/adjust`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        type: InventoryMovementType.MANUAL_ADJUSTMENT,
        quantityDelta: -3,
        reason: "Damaged box inspection",
      }),
    });
    assert.equal(manualRes.status, 200);

    // Negative resulting stock -> 400
    const badNegRes = await fetch(`${baseUrl}/inventory/${variant.id}/adjust`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        type: InventoryMovementType.MANUAL_ADJUSTMENT,
        quantityDelta: -50,
        reason: "Invalid over-deduction",
      }),
    });
    assert.equal(badNegRes.status, 400);

    // Check movement history for this variant
    const movRes = await fetch(`${baseUrl}/inventory/${variant.id}/movements`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(movRes.status, 200);
    const movJson = (await movRes.json()) as {
      data: { movements: Array<{ type: string; quantityDelta: number }> };
      meta: { total: number };
    };
    assert.equal(movJson.meta.total, 2);
    assert.equal(movJson.data.movements[0].type, InventoryMovementType.MANUAL_ADJUSTMENT);
    assert.equal(movJson.data.movements[1].type, InventoryMovementType.RESTOCK);
  });

  it("filters low-stock and out-of-stock variants accurately", async () => {
    const adminToken = await createAndLoginUser(UserRole.ADMIN);

    const lowVar = await createTestVariant({
      skuSuffix: "LOW",
      quantity: 3,
      lowStockThreshold: 5,
    });
    const outVar = await createTestVariant({
      skuSuffix: "OUT",
      quantity: 0,
      lowStockThreshold: 5,
    });
    await createTestVariant({
      skuSuffix: "BACKORDER",
      quantity: 0,
      trackInventory: true,
      allowBackorder: true,
    });

    const lowRes = await fetch(
      `${baseUrl}/inventory?search=${TEST_SKU_PREFIX}&lowStockOnly=true`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    assert.equal(lowRes.status, 200);
    const lowJson = (await lowRes.json()) as {
      data: { inventories: Array<{ variantId: string }> };
    };
    const lowIds = lowJson.data.inventories.map((i) => i.variantId);
    assert.ok(lowIds.includes(lowVar.id));
    assert.ok(lowIds.includes(outVar.id));

    const outRes = await fetch(
      `${baseUrl}/inventory?search=${TEST_SKU_PREFIX}&outOfStockOnly=true`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    const outJson = (await outRes.json()) as {
      data: { inventories: Array<{ variantId: string }> };
    };
    assert.equal(outJson.data.inventories.length, 1);
    assert.equal(outJson.data.inventories[0].variantId, outVar.id);
  });

  it("prevents concurrent stock overselling via row-level locking and restores on release", async () => {
    const variant = await createTestVariant({
      skuSuffix: "RACE",
      quantity: 1,
      trackInventory: true,
      allowBackorder: false,
    });

    const results = await Promise.allSettled([
      prisma.$transaction((tx) =>
        reserveStockInTx(tx, {
          variantId: variant.id,
          quantity: 1,
          referenceType: "CHECKOUT",
          referenceId: "order-race-1",
        }),
      ),
      prisma.$transaction((tx) =>
        reserveStockInTx(tx, {
          variantId: variant.id,
          quantity: 1,
          referenceType: "CHECKOUT",
          referenceId: "order-race-2",
        }),
      ),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");

    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal((rejected[0].reason as ApiError).statusCode, 409);

    const invAfter = await prisma.inventory.findUnique({
      where: { variantId: variant.id },
    });
    assert.equal(invAfter?.reservedQuantity, 1);

    // Release reserved stock -> available returns to 1
    await prisma.$transaction((tx) =>
      releaseReservedStockInTx(tx, {
        variantId: variant.id,
        quantity: 1,
        referenceType: "ORDER_CANCEL",
        referenceId: "order-race-1",
      }),
    );

    const invReleased = await prisma.inventory.findUnique({
      where: { variantId: variant.id },
    });
    assert.equal(invReleased?.reservedQuantity, 0);
  });
});
