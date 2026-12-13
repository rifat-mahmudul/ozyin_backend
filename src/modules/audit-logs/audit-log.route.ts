import { Router } from "express";
import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import { listAuditLogsController } from "./audit-log.controller.js";
import { listAuditLogsSchema } from "./audit-log.validation.js";

const router = Router();

router.use(requireAuth, requireRole(UserRole.ADMIN));

router.get("/", validateRequest(listAuditLogsSchema), listAuditLogsController);

export default router;
