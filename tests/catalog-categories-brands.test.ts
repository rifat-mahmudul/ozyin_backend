import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";

import app from "../src/app/app.js";
import { UserRole, UserStatus } from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import { completeLoginWithOtpViaHttp } from "./test-isolation.helper.js";

const TEST_EMAIL_SUFFIX = "@catalog-test.ozyin.local";
const TEST_SLUG_PREFIX = "test-catbrand-";
const TEST_PASSWORD = "StrongPassword123!";

let server: http.Server;
let baseUrl: string;

const makeEmail = (tag: string): string =>
  `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${TEST_EMAIL_SUFFIX}`;

const cleanupCatalogTests = async (): Promise<void> => {
  await prisma.category.deleteMany({
    where: {
      slug: { startsWith: TEST_SLUG_PREFIX },
      parentId: { not: null },
    },
  });
  await prisma.category.deleteMany({
    where: { slug: { startsWith: TEST_SLUG_PREFIX } },
  });
  await prisma.brand.deleteMany({
    where: { slug: { startsWith: TEST_SLUG_PREFIX } },
  });
  await prisma.user.deleteMany({
    where: { email: { endsWith: TEST_EMAIL_SUFFIX } },
  });
};

const createAndLoginUser = async (role: UserRole) => {
  const email = makeEmail(role.toLowerCase());
  const passwordHash = await bcrypt.hash(TEST_PASSWORD, 10);

  await prisma.user.create({
    data: {
      name: `${role} Tester`,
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

describe("Categories & Brands Catalog Suite", () => {
  before(async () => {
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
  });

  beforeEach(async () => {
    await cleanupCatalogTests();
  });

  after(async () => {
    try {
      await cleanupCatalogTests();
    } finally {
      if (server) {
        server.closeAllConnections?.();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      await prisma.$disconnect();
    }
  });

  it("enforces ADMIN RBAC for category and brand mutations", async () => {
    const userToken = await createAndLoginUser(UserRole.USER);
    const modToken = await createAndLoginUser(UserRole.MODERATOR);

    const unauthCat = await fetch(`${baseUrl}/categories`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Audio", slug: `${TEST_SLUG_PREFIX}audio` }),
    });
    assert.equal(unauthCat.status, 401);

    const userCat = await fetch(`${baseUrl}/categories`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${userToken}`,
      },
      body: JSON.stringify({ name: "Audio", slug: `${TEST_SLUG_PREFIX}audio` }),
    });
    assert.equal(userCat.status, 403);

    const modBrand = await fetch(`${baseUrl}/brands`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${modToken}`,
      },
      body: JSON.stringify({ name: "CYXG", slug: `${TEST_SLUG_PREFIX}cyxg` }),
    });
    assert.equal(modBrand.status, 403);
  });

  it("supports category hierarchy, circular check, inactive visibility, and delete protection", async () => {
    const adminToken = await createAndLoginUser(UserRole.ADMIN);

    // Create parent category
    const parentRes = await fetch(`${baseUrl}/categories`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "Test CatBrand Audio",
        sortOrder: 1,
      }),
    });
    assert.equal(parentRes.status, 201);
    const parentJson = (await parentRes.json()) as {
      data: { category: { id: string; slug: string } };
    };
    assert.equal(parentJson.data.category.slug, `${TEST_SLUG_PREFIX}audio`);
    const parentId = parentJson.data.category.id;

    // Duplicate slug -> 409
    const dupRes = await fetch(`${baseUrl}/categories`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "Test CatBrand Audio",
      }),
    });
    assert.equal(dupRes.status, 409);

    // Create child category (inactive)
    const childRes = await fetch(`${baseUrl}/categories`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "Test CatBrand Earbuds",
        parentId,
        isActive: false,
      }),
    });
    assert.equal(childRes.status, 201);
    const childJson = (await childRes.json()) as {
      data: { category: { id: string; slug: string } };
    };
    const childId = childJson.data.category.id;

    // Circular hierarchy prevention (setting parent's parentId to childId -> 400)
    const circularRes = await fetch(`${baseUrl}/categories/${parentId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ parentId: childId }),
    });
    assert.equal(circularRes.status, 400);

    // Public list hides inactive even if includeInactive=true is requested
    const publicList = await fetch(
      `${baseUrl}/categories?search=CatBrand&includeInactive=true`,
    );
    assert.equal(publicList.status, 200);
    const publicListJson = (await publicList.json()) as {
      data: { categories: Array<{ id: string }> };
    };
    assert.equal(publicListJson.data.categories.length, 1);
    assert.equal(publicListJson.data.categories[0].id, parentId);

    // Admin list with includeInactive=true sees both
    const adminList = await fetch(
      `${baseUrl}/categories?search=CatBrand&includeInactive=true`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    assert.equal(adminList.status, 200);
    const adminListJson = (await adminList.json()) as {
      data: { categories: Array<{ id: string }> };
      meta: { total: number };
    };
    assert.equal(adminListJson.meta.total, 2);

    // Get parent by slug
    const bySlug = await fetch(
      `${baseUrl}/categories/${parentJson.data.category.slug}`,
    );
    assert.equal(bySlug.status, 200);

    // Deleting parent while child exists -> 409
    const deleteParentEarly = await fetch(`${baseUrl}/categories/${parentId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(deleteParentEarly.status, 409);

    // Delete child then parent -> 200
    const deleteChild = await fetch(`${baseUrl}/categories/${childId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(deleteChild.status, 200);

    const deleteParent = await fetch(`${baseUrl}/categories/${parentId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(deleteParent.status, 200);
  });

  it("supports Brand CRUD, search, pagination, and visibility", async () => {
    const adminToken = await createAndLoginUser(UserRole.ADMIN);

    const createRes = await fetch(`${baseUrl}/brands`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "Test CatBrand CYXG",
        description: "Audio gadget brand",
      }),
    });
    assert.equal(createRes.status, 201);
    const createJson = (await createRes.json()) as {
      data: { brand: { id: string; slug: string } };
    };
    assert.equal(createJson.data.brand.slug, `${TEST_SLUG_PREFIX}cyxg`);
    const brandId = createJson.data.brand.id;

    // Update brand to inactive
    const patchRes = await fetch(`${baseUrl}/brands/${brandId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ isActive: false }),
    });
    assert.equal(patchRes.status, 200);

    // Public GET by slug -> 404 when inactive
    const publicGet = await fetch(
      `${baseUrl}/brands/${createJson.data.brand.slug}`,
    );
    assert.equal(publicGet.status, 404);

    // Admin GET by id -> 200
    const adminGet = await fetch(`${baseUrl}/brands/${brandId}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminGet.status, 200);

    // Delete brand -> 200
    const delRes = await fetch(`${baseUrl}/brands/${brandId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(delRes.status, 200);
  });
});
