import { Router } from "express";
import {
  optionalAuth,
  requireAuth,
  requireCsrfIfCookieAuth,
} from "../../middlewares/auth.middleware.js";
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
  optionalAuth,
  requireCsrfIfCookieAuth,
  validateRequest(addCartItemSchema),
  addCartItemController,
);
router.patch(
  "/items/:variantId",
  optionalAuth,
  requireCsrfIfCookieAuth,
  validateRequest(updateCartItemSchema),
  updateCartItemController,
);
router.delete(
  "/items/:variantId",
  optionalAuth,
  requireCsrfIfCookieAuth,
  validateRequest(cartItemParamSchema),
  removeCartItemController,
);
router.delete("/", optionalAuth, requireCsrfIfCookieAuth, clearCartController);

router.post(
  "/merge",
  requireAuth,
  validateRequest(mergeCartSchema),
  mergeCartController,
);

export default router;
