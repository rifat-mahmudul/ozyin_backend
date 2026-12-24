import { Router } from "express";
import {
  optionalAuth,
  requireAuth,
  requireCsrfIfCookieAuth,
} from "../../middlewares/auth.middleware.js";
import { publicMutationRateLimiter } from "../../middlewares/rateLimit.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  addCartItemController,
  clearCartController,
  getCartController,
  mergeCartController,
  removeCartItemController,
  updateCartItemController,
} from "./cart.controller.js";
import {
  addCartItemSchema,
  cartItemParamSchema,
  mergeCartSchema,
  updateCartItemSchema,
} from "./cart.validation.js";

const router = Router();

router.get("/", optionalAuth, getCartController);

router.post(
  "/items",
  publicMutationRateLimiter,
  optionalAuth,
  requireCsrfIfCookieAuth,
  validateRequest(addCartItemSchema),
  addCartItemController,
);
router.patch(
  "/items/:variantId",
  publicMutationRateLimiter,
  optionalAuth,
  requireCsrfIfCookieAuth,
  validateRequest(updateCartItemSchema),
  updateCartItemController,
);
router.delete(
  "/items/:variantId",
  publicMutationRateLimiter,
  optionalAuth,
  requireCsrfIfCookieAuth,
  validateRequest(cartItemParamSchema),
  removeCartItemController,
);
router.delete(
  "/",
  publicMutationRateLimiter,
  optionalAuth,
  requireCsrfIfCookieAuth,
  clearCartController,
);

router.post(
  "/merge",
  requireAuth,
  validateRequest(mergeCartSchema),
  mergeCartController,
);

export default router;
