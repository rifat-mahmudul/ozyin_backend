import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import bcrypt from "bcryptjs";

import app from "../src/app/app.js";
import {
  FulfillmentType,
  ProductStatus,
  UserRole,
  UserStatus,
} from "../src/generated/prisma/client.js";
import { prisma } from "../src/lib/prisma.js";
import {
  mediaService,
  validateImageBuffer,
} from "../src/modules/media/media.service.js";
import { ApiError } from "../src/utils/ApiError.js";
import { completeLoginWithOtpViaHttp } from "./test-isolation.helper.js";

const TEST_EMAIL_SUFFIX = "@prod-test.ozyin.local";
const TEST_SLUG_PREFIX = "test-prod-";
const TEST_SKU_PREFIX = "TEST-PROD-";
const TEST_PASSWORD = "StrongPassword123!";

let server: http.Server;
let baseUrl: string;
let deletedPublicIds: string[] = [];

const makeEmail = (tag: string): string =>
  `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${TEST_EMAIL_SUFFIX}`;

const cleanupTestData = async (): Promise<void> => {
  await prisma.product.deleteMany({
    where: { slug: { startsWith: TEST_SLUG_PREFIX } },
  });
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

const createAndLoginUser = async (role: UserRole): Promise<string> => {
  const email = makeEmail(role.toLowerCase());
  const passwordHash = await bcrypt.hash(TEST_PASSWORD, 10);

  await prisma.user.create({
    data: {
      name: `${role} User`,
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

describe("Products, Variants, Images & Media Suite", () => {
  before(async () => {
    mock.method(mediaService, "uploadImage", async (input: { buffer: Buffer; mimetype: string; folder: string }) => {
      validateImageBuffer(input.buffer, input.mimetype);
      return {
        url: `https://res.cloudinary.com/demo/image/upload/OZYIN/${input.folder}/sample.webp`,
        publicId: `OZYIN/${input.folder}/sample-${Date.now()}`,
        width: 800,
        height: 800,
        format: "webp",
        bytes: input.buffer.length,
      };
    });

    mock.method(mediaService, "deleteImage", async (publicId: string) => {
      deletedPublicIds.push(publicId);
    });

    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
  });

  beforeEach(async () => {
    deletedPublicIds = [];
    await cleanupTestData();
  });

  after(async () => {
    mock.restoreAll();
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

  it("validates image magic bytes and enforces ADMIN RBAC on media upload/delete", async () => {
    const validPng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
    ]);
    const spoofedPng = Buffer.from("not-really-a-png-file");

    assert.throws(
      () => validateImageBuffer(spoofedPng, "image/png"),
      (err: ApiError) => err.statusCode === 400,
    );
    assert.doesNotThrow(() => validateImageBuffer(validPng, "image/png"));

    const userToken = await createAndLoginUser(UserRole.USER);
    const adminToken = await createAndLoginUser(UserRole.ADMIN);

    const formForbidden = new FormData();
    formForbidden.append(
      "image",
      new Blob([validPng], { type: "image/png" }),
      "earbuds.png",
    );

    const userUploadRes = await fetch(`${baseUrl}/media/upload?folder=products`, {
      method: "POST",
      headers: { Authorization: `Bearer ${userToken}` },
      body: formForbidden,
    });
    assert.equal(userUploadRes.status, 403);

    const formValid = new FormData();
    formValid.append(
      "image",
      new Blob([validPng], { type: "image/png" }),
      "earbuds.png",
    );

    const adminUploadRes = await fetch(`${baseUrl}/media/upload?folder=products`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
      body: formValid,
    });
    assert.equal(adminUploadRes.status, 201);
    const uploadJson = (await adminUploadRes.json()) as {
      data: { image: { url: string; publicId: string } };
    };
    assert.ok(uploadJson.data.image.publicId.startsWith("OZYIN/products/"));

    const deleteRes = await fetch(`${baseUrl}/media`, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ publicId: uploadJson.data.image.publicId }),
    });
    assert.equal(deleteRes.status, 200);
    assert.equal(deletedPublicIds.length, 1);
  });

  it("creates products with decimal-safe variants, enforces visibility & costPrice redaction by role", async () => {
    const adminToken = await createAndLoginUser(UserRole.ADMIN);
    const modToken = await createAndLoginUser(UserRole.MODERATOR);
    const userToken = await createAndLoginUser(UserRole.USER);

    const parentCat = await prisma.category.create({
      data: { name: "Test Prod Audio", slug: `${TEST_SLUG_PREFIX}audio` },
    });
    const childCat = await prisma.category.create({
      data: {
        name: "Test Prod Earbuds",
        slug: `${TEST_SLUG_PREFIX}earbuds`,
        parentId: parentCat.id,
      },
    });
    const brand = await prisma.brand.create({
      data: { name: "Test Prod CYXG", slug: `${TEST_SLUG_PREFIX}cyxg` },
    });

    // compareAtPrice < price must fail
    const badPriceRes = await fetch(`${baseUrl}/products`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "Test Prod Bad Price",
        slug: `${TEST_SLUG_PREFIX}bad-price`,
        categoryId: childCat.id,
        variants: [
          {
            name: "Default",
            sku: `${TEST_SKU_PREFIX}BAD-1`,
            price: "1900.00",
            compareAtPrice: "1800.00",
          },
        ],
      }),
    });
    assert.equal(badPriceRes.status, 400);

    // Create DRAFT product
    const createRes = await fetch(`${baseUrl}/products`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "Test Prod CYXG Q102 Earbuds",
        slug: `${TEST_SLUG_PREFIX}cyxg-q102`,
        shortDescription: "3-in-1 wireless earbuds",
        status: ProductStatus.DRAFT,
        fulfillmentType: FulfillmentType.SUPPLIER,
        isFeatured: true,
        categoryId: childCat.id,
        brandId: brand.id,
        variants: [
          {
            name: "Matte Black",
            sku: `${TEST_SKU_PREFIX}Q102-BLK`,
            price: "1900.00",
            compareAtPrice: "1950.00",
            costPrice: "1200.00",
            attributes: { color: "Black" },
            isDefault: true,
            inventory: { quantity: 10, trackInventory: true },
          },
          {
            name: "Hidden Special",
            sku: `${TEST_SKU_PREFIX}Q102-HID`,
            price: "2100.00",
            costPrice: "1300.00",
            isActive: false,
          },
        ],
        images: [
          {
            url: "https://res.cloudinary.com/demo/image/upload/OZYIN/products/img1.webp",
            publicId: "OZYIN/products/img1",
            altText: "Front view",
          },
          {
            url: "https://res.cloudinary.com/demo/image/upload/OZYIN/products/img2.webp",
            publicId: "OZYIN/products/img2",
            altText: "Case view",
          },
        ],
      }),
    });

    assert.equal(createRes.status, 201);
    const createdJson = (await createRes.json()) as {
      data: {
        product: {
          id: string;
          slug: string;
          minPrice: string;
          variants: Array<{ id: string; price: string; costPrice?: string }>;
          images: Array<{ id: string; isPrimary: boolean }>;
        };
      };
    };

    const productId = createdJson.data.product.id;
    assert.equal(createdJson.data.product.minPrice, "1900.00");
    assert.equal(createdJson.data.product.variants[0].costPrice, "1200.00");
    assert.equal(createdJson.data.product.images[0].isPrimary, true);

    // Public & USER cannot view DRAFT product
    assert.equal(
      (await fetch(`${baseUrl}/products/${TEST_SLUG_PREFIX}cyxg-q102`)).status,
      404,
    );
    assert.equal(
      (
        await fetch(`${baseUrl}/products/${productId}`, {
          headers: { Authorization: `Bearer ${userToken}` },
        })
      ).status,
      404,
    );

    // MODERATOR can view DRAFT product + inactive variants, but NEVER costPrice
    const modDraftRes = await fetch(`${baseUrl}/products/${productId}`, {
      headers: { Authorization: `Bearer ${modToken}` },
    });
    assert.equal(modDraftRes.status, 200);
    const modDraftJson = (await modDraftRes.json()) as {
      data: { product: { variants: Array<{ costPrice?: string }> } };
    };
    assert.equal(modDraftJson.data.product.variants.length, 2);
    assert.equal(modDraftJson.data.product.variants[0].costPrice, undefined);

    // Publish product -> public sees ACTIVE variant only, no costPrice
    const publishRes = await fetch(`${baseUrl}/products/${productId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ status: ProductStatus.ACTIVE }),
    });
    assert.equal(publishRes.status, 200);

    const publicGetRes = await fetch(
      `${baseUrl}/products/${TEST_SLUG_PREFIX}cyxg-q102`,
    );
    assert.equal(publicGetRes.status, 200);
    const publicGetJson = (await publicGetRes.json()) as {
      data: {
        product: {
          variants: Array<{ sku: string; costPrice?: string }>;
        };
      };
    };
    assert.equal(publicGetJson.data.product.variants.length, 1);
    assert.equal(
      publicGetJson.data.product.variants[0].costPrice,
      undefined,
    );

    // Filter by parent category slug includes child category product
    const catFilterRes = await fetch(
      `${baseUrl}/products?category=${parentCat.slug}&minPrice=1800&maxPrice=2000`,
    );
    assert.equal(catFilterRes.status, 200);
    const catFilterJson = (await catFilterRes.json()) as {
      data: { products: Array<{ id: string }> };
    };
    assert.equal(catFilterJson.data.products.length, 1);
    assert.equal(catFilterJson.data.products[0].id, productId);
  });

  it("supports search, price sorting, variant/image management, and Cloudinary cleanup on delete", async () => {
    const adminToken = await createAndLoginUser(UserRole.ADMIN);

    const cat = await prisma.category.create({
      data: { name: "Test Prod Keyboards", slug: `${TEST_SLUG_PREFIX}keyboards` },
    });

    const p1Res = await fetch(`${baseUrl}/products`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "Test Prod Budget Mouse",
        slug: `${TEST_SLUG_PREFIX}budget-mouse`,
        status: ProductStatus.ACTIVE,
        categoryId: cat.id,
        variants: [
          {
            name: "Standard",
            sku: `${TEST_SKU_PREFIX}MOUSE-1`,
            price: "850.00",
            inventory: { quantity: 5 },
          },
        ],
      }),
    });
    assert.equal(p1Res.status, 201);

    const p2Res = await fetch(`${baseUrl}/products`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "Test Prod Mech Keyboard",
        slug: `${TEST_SLUG_PREFIX}mech-kb`,
        status: ProductStatus.ACTIVE,
        categoryId: cat.id,
        variants: [
          {
            name: "Red Switch",
            sku: `${TEST_SKU_PREFIX}KB-RED`,
            price: "3200.00",
            isDefault: true,
            inventory: { quantity: 3 },
          },
        ],
        images: [
          {
            url: "https://res.cloudinary.com/demo/image/upload/OZYIN/products/kb1.webp",
            publicId: "OZYIN/products/kb1",
            sortOrder: 0,
            isPrimary: true,
          },
          {
            url: "https://res.cloudinary.com/demo/image/upload/OZYIN/products/kb2.webp",
            publicId: "OZYIN/products/kb2",
            sortOrder: 1,
          },
        ],
      }),
    });
    assert.equal(p2Res.status, 201);
    const p2Json = (await p2Res.json()) as {
      data: {
        product: {
          id: string;
          variants: Array<{ id: string }>;
          images: Array<{ id: string }>;
        };
      };
    };
    const kbId = p2Json.data.product.id;
    const redVariantId = p2Json.data.product.variants[0].id;
    const primaryImgId = p2Json.data.product.images[0].id;
    const secondImgId = p2Json.data.product.images[1].id;

    // Price sort asc & desc
    const ascRes = await fetch(
      `${baseUrl}/products?category=${cat.slug}&sortBy=price_asc`,
    );
    assert.equal(ascRes.status, 200);
    const ascJson = (await ascRes.json()) as {
      data: { products: Array<{ minPrice: string }> };
    };
    assert.equal(ascJson.data.products[0].minPrice, "850.00");
    assert.equal(ascJson.data.products[1].minPrice, "3200.00");

    const descRes = await fetch(
      `${baseUrl}/products?category=${cat.slug}&sortBy=price_desc`,
    );
    assert.equal(descRes.status, 200);
    const descJson = (await descRes.json()) as {
      data: { products: Array<{ minPrice: string }> };
    };
    assert.equal(descJson.data.products[0].minPrice, "3200.00");

    // Search by variant SKU
    const skuSearchRes = await fetch(
      `${baseUrl}/products?search=${TEST_SKU_PREFIX}KB-RED`,
    );
    const skuSearchJson = (await skuSearchRes.json()) as {
      data: { products: Array<{ id: string }> };
    };
    assert.equal(skuSearchJson.data.products.length, 1);
    assert.equal(skuSearchJson.data.products[0].id, kbId);

    // Cannot deactivate last active variant of active product
    const badDeactivate = await fetch(
      `${baseUrl}/products/${kbId}/variants/${redVariantId}`,
      {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ isActive: false }),
      },
    );
    assert.equal(badDeactivate.status, 400);

    // Add second variant as default -> unsets previous default
    const addVarRes = await fetch(`${baseUrl}/products/${kbId}/variants`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "Brown Switch",
        sku: `${TEST_SKU_PREFIX}KB-BRN`,
        price: "3350.00",
        isDefault: true,
      }),
    });
    assert.equal(addVarRes.status, 201);

    const oldDefault = await prisma.productVariant.findUnique({
      where: { id: redVariantId },
    });
    assert.equal(oldDefault?.isDefault, false);

    // Delete primary image -> second image promoted to primary + Cloudinary delete called
    const delImgRes = await fetch(
      `${baseUrl}/products/${kbId}/images/${primaryImgId}`,
      {
        method: "DELETE",
        headers: { Authorization: `Bearer ${adminToken}` },
      },
    );
    assert.equal(delImgRes.status, 200);
    assert.ok(deletedPublicIds.includes("OZYIN/products/kb1"));

    const promotedImg = await prisma.productImage.findUnique({
      where: { id: secondImgId },
    });
    assert.equal(promotedImg?.isPrimary, true);

    // Delete whole product -> remaining Cloudinary image cleaned up
    const delProdRes = await fetch(`${baseUrl}/products/${kbId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(delProdRes.status, 200);
    assert.ok(deletedPublicIds.includes("OZYIN/products/kb2"));
  });
});
