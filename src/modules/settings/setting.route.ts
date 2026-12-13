import { Router } from "express";
import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { UserRole } from "../../generated/prisma/client.js";
import { requireAuth, requireRole } from "../../middlewares/auth.middleware.js";
import { validateRequest } from "../../middlewares/validateRequest.middleware.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  extractActorFromRequest,
  extractIpFromRequest,
  recordAuditLog,
} from "../audit-logs/audit-log.service.js";
import { smsDeliveryService } from "../notifications/sms.service.js";
import {
  getAdminStoreSettings,
  getPublicStoreSettings,
  updateStoreSettings,
} from "./setting.service.js";
import {
  TestSmsInput,
  testSmsSchema,
  UpdateStoreSettingsInput,
  updateStoreSettingsSchema,
} from "./setting.validation.js";

const router = Router();

router.get(
  "/public",
  catchAsync(async (_req, res) => {
    const settings = await getPublicStoreSettings();
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Store settings retrieved successfully.",
      data: { settings },
    });
  }),
);

router.get(
  "/admin",
  requireAuth,
  requireRole(UserRole.ADMIN, UserRole.MODERATOR),
  catchAsync(async (_req, res) => {
    const settings = await getAdminStoreSettings();
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Store settings retrieved successfully.",
      data: { settings },
    });
  }),
);

router.patch(
  "/",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(updateStoreSettingsSchema),
  catchAsync(async (req, res) => {
    const { body } = res.locals.validated as { body: UpdateStoreSettingsInput };
    const settings = await updateStoreSettings(
      body,
      extractActorFromRequest(req),
      extractIpFromRequest(req),
    );
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Store settings updated successfully.",
      data: { settings },
    });
  }),
);

router.post(
  "/test-sms",
  requireAuth,
  requireRole(UserRole.ADMIN),
  validateRequest(testSmsSchema),
  catchAsync(async (req, res) => {
    const { body } = res.locals.validated as { body: TestSmsInput };
    const message =
      body.message ?? "OZYIN test SMS: Your SMS gateway is configured and working!";

    await smsDeliveryService.sendSms({
      to: body.phone,
      message,
      metadata: { test: true },
    });

    await recordAuditLog({
      actor: extractActorFromRequest(req),
      action: "TEST_SMS_SENT",
      entityType: "StoreSetting",
      summary: `Sent test SMS to ${body.phone}`,
      ipAddress: extractIpFromRequest(req),
    });

    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: `Test SMS sent successfully to ${body.phone}.`,
    });
  }),
);

export default router;
