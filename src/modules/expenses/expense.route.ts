import { Router } from "express";
import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  createExpenseController,
  deleteExpenseController,
  listExpensesController,
  updateExpenseController,
} from "./expense.controller.js";
import {
  createExpenseSchema,
  expenseIdParamSchema,
  listExpensesSchema,
  updateExpenseSchema,
} from "./expense.validation.js";

const router = Router();

router.use(requireAuth, requireRole(UserRole.ADMIN));

router.get("/", validateRequest(listExpensesSchema), listExpensesController);
router.post("/", validateRequest(createExpenseSchema), createExpenseController);
router.patch(
  "/:id",
  validateRequest(updateExpenseSchema),
  updateExpenseController,
);
router.delete(
  "/:id",
  validateRequest(expenseIdParamSchema),
  deleteExpenseController,
);

export default router;
