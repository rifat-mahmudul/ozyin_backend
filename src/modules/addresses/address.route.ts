import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  createAddressController,
  deleteAddressController,
  listAddressesController,
  updateAddressController,
} from "./address.controller.js";
import {
  addressIdParamSchema,
  createAddressSchema,
  updateAddressSchema,
} from "./address.validation.js";

const router = Router();

router.use(requireAuth);

router.get("/", listAddressesController);
router.post("/", validateRequest(createAddressSchema), createAddressController);
router.patch(
  "/:id",
  validateRequest(updateAddressSchema),
  updateAddressController,
);
router.delete(
  "/:id",
  validateRequest(addressIdParamSchema),
  deleteAddressController,
);

export default router;
