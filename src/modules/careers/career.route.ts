import { Router } from "express";

import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware.js";
import { publicMutationRateLimiter } from "../../middlewares/rateLimit.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import {
  applyToJobController,
  createJobPostingController,
  deleteJobPostingController,
  getPublicJobController,
  listAdminApplicationsController,
  listAdminJobsController,
  listPublicJobsController,
  updateApplicationStatusController,
  updateJobPostingController,
} from "./career.controller.js";
import {
  applyToJobSchema,
  careerIdParamSchema,
  createJobPostingSchema,
  listApplicationsSchema,
  updateApplicationStatusSchema,
  updateJobPostingSchema,
} from "./career.validation.js";

const router = Router();

// Public Storefront Career Portal
router.get("/jobs", listPublicJobsController);
router.get("/jobs/:slug", getPublicJobController);
router.post(
  "/jobs/:slug/apply",
  publicMutationRateLimiter,
  validateRequest(applyToJobSchema),
  applyToJobController,
);

// Admin & HR Management Routes
router.use("/admin", requireAuth, requireRole(UserRole.ADMIN, UserRole.MODERATOR));
router.get("/admin/jobs", listAdminJobsController);
router.post(
  "/admin/jobs",
  requireRole(UserRole.ADMIN),
  validateRequest(createJobPostingSchema),
  createJobPostingController,
);
router.patch(
  "/admin/jobs/:id",
  requireRole(UserRole.ADMIN),
  validateRequest(updateJobPostingSchema),
  updateJobPostingController,
);
router.delete(
  "/admin/jobs/:id",
  requireRole(UserRole.ADMIN),
  validateRequest(careerIdParamSchema),
  deleteJobPostingController,
);
router.get(
  "/admin/applications",
  validateRequest(listApplicationsSchema),
  listAdminApplicationsController,
);
router.patch(
  "/admin/applications/:id",
  validateRequest(updateApplicationStatusSchema),
  updateApplicationStatusController,
);

export default router;
