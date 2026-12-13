import { randomUUID } from "node:crypto";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { Prisma, ProductStatus } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { evaluateBundlesForItems } from "../bundles/bundle.service.js";
import { getActiveFlashSaleMap } from "../flash-sales/flash-sale.service.js";
import { getStoreSettings } from "../settings/setting.service.js";
import { AddCartItemInput } from "./cart.validation.js";

export const CART_TOKEN_COOKIE = "OZYIN_cart_token";
export const CART_TOKEN_HEADER = "x-cart-token";

const cartSelect = {
  id: true,
  userId: true,
  guestToken: true,
  items: {
    select: {
      id: true,
      variantId: true,
      quantity: true,
      variant: {
        select: {
          id: true,
          name: true,
          sku: true,
          price: true,
          compareAtPrice: true,
          image: true,
          isActive: true,
          product: {
            select: {
              id: true,
              name: true,
              slug: true,
              status: true,
              images: {
                where: { isPrimary: true },
                select: { url: true },
                take: 1,
              },
            },
          },
          inventory: {
            select: {
              quantity: true,
              reservedQuantity: true,
              trackInventory: true,
              allowBackorder: true,
            },
          },
        },
      },
    },
    orderBy: { createdAt: "asc" as const },
  },
} as const;

type LoadedCart = Prisma.CartGetPayload<{ select: typeof cartSelect }>;

export interface CartIdentity {
  userId?: string;
  guestToken?: string;
}

const formatCart = async (cart: LoadedCart | null) => {
  const settings = await getStoreSettings();
  const freeDeliveryThreshold = settings.freeDeliveryThreshold;

  if (!cart) {
    return {
      id: null,
      guestToken: null,
      items: [],
      itemCount: 0,
      subtotal: "0.00",
      bundleDiscount: "0.00",
      estimatedTotal: "0.00",
      appliedBundle: null,
      upsellSuggestions: [],
      freeDeliveryThreshold: freeDeliveryThreshold
        ? freeDeliveryThreshold.toFixed(2)
        : null,
      freeDeliveryUnlocked: false,
      freeDeliveryRemaining: freeDeliveryThreshold
        ? freeDeliveryThreshold.toFixed(2)
        : null,
      currency: "BDT",
    };
  }

  const variantIds = cart.items.map((item) => item.variantId);
  const flashMap = await getActiveFlashSaleMap(variantIds);

  let subtotal = new Prisma.Decimal(0);
  let itemCount = 0;
  const bundleLines: Array<{
    variantId: string;
    quantity: number;
    unitPrice: Prisma.Decimal;
  }> = [];

  const items = cart.items.map((item) => {
    const flash = flashMap.get(item.variantId);
    const unitPrice = flash ? flash.salePrice : item.variant.price;
    const lineTotal = unitPrice.mul(item.quantity);
    subtotal = subtotal.add(lineTotal);
    itemCount += item.quantity;
    bundleLines.push({
      variantId: item.variantId,
      quantity: item.quantity,
      unitPrice,
    });

    const inv = item.variant.inventory;
    const availableQuantity = inv
      ? Math.max(0, inv.quantity - inv.reservedQuantity)
      : 0;
    const isAvailable =
      item.variant.isActive &&
      item.variant.product.status === ProductStatus.ACTIVE &&
      (!inv ||
        !inv.trackInventory ||
        inv.allowBackorder ||
        availableQuantity >= item.quantity);

    return {
      id: item.id,
      variantId: item.variantId,
      quantity: item.quantity,
      unitPrice: unitPrice.toFixed(2),
      regularUnitPrice: item.variant.price.toFixed(2),
      compareAtPrice: item.variant.compareAtPrice
        ? item.variant.compareAtPrice.toFixed(2)
        : null,
      flashSaleName: flash?.flashSaleName ?? null,
      flashSaleEndsAt: flash?.endsAt ?? null,
      lineTotal: lineTotal.toFixed(2),
      isAvailable,
      availableQuantity,
      variantName: item.variant.name,
      sku: item.variant.sku,
      image:
        item.variant.image ?? item.variant.product.images[0]?.url ?? null,
      product: {
        id: item.variant.product.id,
        name: item.variant.product.name,
        slug: item.variant.product.slug,
      },
    };
  });

  const bundleEval = await evaluateBundlesForItems(bundleLines);
  const bundleDiscount = bundleEval.appliedBundle
    ? bundleEval.appliedBundle.discountAmount
    : new Prisma.Decimal(0);
  const estimatedTotal = Prisma.Decimal.max(
    new Prisma.Decimal(0),
    subtotal.sub(bundleDiscount),
  );
  const freeDeliveryUnlocked =
    freeDeliveryThreshold !== null &&
    freeDeliveryThreshold.gt(0) &&
    subtotal.gte(freeDeliveryThreshold);
  const freeDeliveryRemaining =
    freeDeliveryThreshold !== null && freeDeliveryThreshold.gt(0)
      ? Prisma.Decimal.max(
          new Prisma.Decimal(0),
          freeDeliveryThreshold.sub(subtotal),
        ).toFixed(2)
      : null;

  return {
    id: cart.id,
    guestToken: cart.userId ? null : cart.guestToken,
    items,
    itemCount,
    subtotal: subtotal.toFixed(2),
    bundleDiscount: bundleDiscount.toFixed(2),
    estimatedTotal: estimatedTotal.toFixed(2),
    appliedBundle: bundleEval.appliedBundle
      ? {
          id: bundleEval.appliedBundle.bundleId,
          name: bundleEval.appliedBundle.bundleName,
          discountAmount: bundleEval.appliedBundle.discountAmount.toFixed(2),
        }
      : null,
    upsellSuggestions: bundleEval.upsellSuggestions,
    freeDeliveryThreshold: freeDeliveryThreshold
      ? freeDeliveryThreshold.toFixed(2)
      : null,
    freeDeliveryUnlocked,
    freeDeliveryRemaining,
    currency: "BDT",
  };
};

const findCart = async (identity: CartIdentity): Promise<LoadedCart | null> => {
  if (identity.userId) {
    return prisma.cart.findUnique({
      where: { userId: identity.userId },
      select: cartSelect,
    });
  }

  if (identity.guestToken) {
    return prisma.cart.findUnique({
      where: { guestToken: identity.guestToken },
      select: cartSelect,
    });
  }

  return null;
};

const validatePurchasableVariant = async (
  variantId: string,
  desiredQuantity: number,
) => {
  const variant = await prisma.productVariant.findUnique({
    where: { id: variantId },
    select: {
      id: true,
      isActive: true,
      product: {
        select: { status: true },
      },
      inventory: {
        select: {
          quantity: true,
          reservedQuantity: true,
          trackInventory: true,
          allowBackorder: true,
        },
      },
    },
  });

  if (
    !variant ||
    !variant.isActive ||
    variant.product.status !== ProductStatus.ACTIVE
  ) {
    throw new ApiError(
      HTTP_STATUS.NOT_FOUND,
      "Product variant is not available for purchase.",
    );
  }

  const inv = variant.inventory;
  if (inv && inv.trackInventory && !inv.allowBackorder) {
    const available = Math.max(0, inv.quantity - inv.reservedQuantity);
    if (desiredQuantity > available) {
      throw new ApiError(
        HTTP_STATUS.CONFLICT,
        available === 0
          ? "This variant is currently out of stock."
          : `Only ${available} unit(s) available in stock.`,
      );
    }
  }
};

export const getCart = async (identity: CartIdentity) => {
  const cart = await findCart(identity);
  return formatCart(cart);
};

export const addItemToCart = async (
  identity: CartIdentity,
  input: AddCartItemInput,
) => {
  const existingCart = await findCart(identity);

  let cartId = existingCart?.id;
  let guestTokenToReturn: string | null =
    identity.userId ? null : (existingCart?.guestToken ?? null);

  if (!cartId) {
    if (identity.userId) {
      const created = await prisma.cart.upsert({
        where: { userId: identity.userId },
        update: {},
        create: { userId: identity.userId },
        select: { id: true },
      });
      cartId = created.id;
    } else {
      const newToken = identity.guestToken ?? randomUUID();
      const created = await prisma.cart.upsert({
        where: { guestToken: newToken },
        update: {},
        create: { guestToken: newToken },
        select: { id: true, guestToken: true },
      });
      cartId = created.id;
      guestTokenToReturn = created.guestToken;
    }
  }

  const existingItem = existingCart?.items.find(
    (item) => item.variantId === input.variantId,
  );
  const nextQuantity = (existingItem?.quantity ?? 0) + input.quantity;

  if (nextQuantity > 50) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Maximum quantity per variant in cart is 50.",
    );
  }

  await validatePurchasableVariant(input.variantId, nextQuantity);

  await prisma.cartItem.upsert({
    where: {
      cartId_variantId: {
        cartId,
        variantId: input.variantId,
      },
    },
    update: { quantity: nextQuantity },
    create: {
      cartId,
      variantId: input.variantId,
      quantity: nextQuantity,
    },
  });

  const updated = await prisma.cart.findUnique({
    where: { id: cartId },
    select: cartSelect,
  });

  return {
    cart: await formatCart(updated),
    guestToken: guestTokenToReturn,
  };
};

export const updateCartItemQuantity = async (
  identity: CartIdentity,
  variantId: string,
  quantity: number,
) => {
  const cart = await findCart(identity);
  if (!cart) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Cart not found.");
  }

  const existingItem = cart.items.find((i) => i.variantId === variantId);
  if (!existingItem) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Item not found in cart.");
  }

  if (quantity === 0) {
    await prisma.cartItem.delete({
      where: {
        cartId_variantId: {
          cartId: cart.id,
          variantId,
        },
      },
    });
  } else {
    await validatePurchasableVariant(variantId, quantity);
    await prisma.cartItem.update({
      where: {
        cartId_variantId: {
          cartId: cart.id,
          variantId,
        },
      },
      data: { quantity },
    });
  }

  const updated = await prisma.cart.findUnique({
    where: { id: cart.id },
    select: cartSelect,
  });

  return formatCart(updated);
};

export const clearCart = async (identity: CartIdentity) => {
  const cart = await findCart(identity);
  if (!cart) {
    return formatCart(null);
  }

  await prisma.cartItem.deleteMany({
    where: { cartId: cart.id },
  });

  const updated = await prisma.cart.findUnique({
    where: { id: cart.id },
    select: cartSelect,
  });

  return formatCart(updated);
};

export const mergeGuestCartIntoUser = async (
  userId: string,
  guestToken: string | undefined,
) => {
  if (!guestToken) {
    return getCart({ userId });
  }

  const guestCart = await prisma.cart.findUnique({
    where: { guestToken },
    select: cartSelect,
  });

  if (!guestCart || guestCart.items.length === 0) {
    if (guestCart) {
      await prisma.cart.delete({ where: { id: guestCart.id } });
    }
    return getCart({ userId });
  }

  await prisma.$transaction(async (tx) => {
    const userCart = await tx.cart.upsert({
      where: { userId },
      update: {},
      create: { userId },
      select: {
        id: true,
        items: {
          select: { variantId: true, quantity: true },
        },
      },
    });

    const existingMap = new Map(
      userCart.items.map((item) => [item.variantId, item.quantity]),
    );

    for (const guestItem of guestCart.items) {
      if (
        !guestItem.variant.isActive ||
        guestItem.variant.product.status !== ProductStatus.ACTIVE
      ) {
        continue;
      }

      const currentQty = existingMap.get(guestItem.variantId) ?? 0;
      let mergedQty = Math.min(50, currentQty + guestItem.quantity);

      const inv = guestItem.variant.inventory;
      if (inv && inv.trackInventory && !inv.allowBackorder) {
        const available = Math.max(0, inv.quantity - inv.reservedQuantity);
        if (available <= 0) {
          continue;
        }
        mergedQty = Math.min(mergedQty, available);
      }

      await tx.cartItem.upsert({
        where: {
          cartId_variantId: {
            cartId: userCart.id,
            variantId: guestItem.variantId,
          },
        },
        update: { quantity: mergedQty },
        create: {
          cartId: userCart.id,
          variantId: guestItem.variantId,
          quantity: mergedQty,
        },
      });
    }

    await tx.cart.delete({ where: { id: guestCart.id } });
  });

  return getCart({ userId });
};
