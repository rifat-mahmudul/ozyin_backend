import { RequestHandler } from "express";

import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import { ApplicationStatus } from "../../generated/prisma/client.js";
import { catchAsync } from "../../utils/catchAsync.js";
import { sendResponse } from "../../utils/sendResponse.js";
import {
  extractActorFromRequest,
  extractIpFromRequest,
} from "../audit-logs/audit-log.service.js";
import {
  createJobPosting,
  deleteJobPosting,
  getPublicJobBySlug,
  listAdminApplications,
  listAdminJobs,
  listPublicJobs,
  submitJobApplication,
  updateApplicationStatus,
  updateJobPosting,
} from "./career.service.js";
import {
  ApplyToJobInput,
  CreateJobPostingInput,
  ListApplicationsQuery,
  UpdateJobPostingInput,
} from "./career.validation.js";

export const listPublicJobsController: RequestHandler = catchAsync(
  async (_req, res) => {
    const items = await listPublicJobs();
    res.setHeader("Cache-Control", "public, max-age=60, stale-while-revalidate=120");
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Open positions fetched",
      data: { items },
    });
  },
);

export const getPublicJobController: RequestHandler = catchAsync(
  async (req, res) => {
    const job = await getPublicJobBySlug(String(req.params.slug));
    res.setHeader("Cache-Control", "public, max-age=60, stale-while-revalidate=120");
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Job posting fetched",
      data: { job },
    });
  },
);

export const applyToJobController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as { body: ApplyToJobInput };
    const application = await submitJobApplication(String(req.params.slug), body);
    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Application submitted successfully",
      data: { application },
    });
  },
);

export const listAdminJobsController: RequestHandler = catchAsync(
  async (_req, res) => {
    const items = await listAdminJobs();
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Job postings fetched",
      data: { items },
    });
  },
);

export const createJobPostingController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as { body: CreateJobPostingInput };
    const job = await createJobPosting(body);
    sendResponse(res, {
      statusCode: HTTP_STATUS.CREATED,
      message: "Job posting created",
      data: { job },
    });
  },
);

export const updateJobPostingController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as { body: UpdateJobPostingInput };
    const job = await updateJobPosting(String(req.params.id), body);
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Job posting updated",
      data: { job },
    });
  },
);

export const deleteJobPostingController: RequestHandler = catchAsync(
  async (req, res) => {
    await deleteJobPosting(String(req.params.id));
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Job posting deleted",
      data: null,
    });
  },
);

export const listAdminApplicationsController: RequestHandler = catchAsync(
  async (_req, res) => {
    const { query } = res.locals.validated as { query: ListApplicationsQuery };
    const data = await listAdminApplications(query);
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Job applications fetched",
      data: { items: data.items },
      meta: data.meta,
    });
  },
);

export const updateApplicationStatusController: RequestHandler = catchAsync(
  async (req, res) => {
    const { body } = res.locals.validated as {
      body: { status: ApplicationStatus; adminNotes?: string | null };
    };
    const application = await updateApplicationStatus(
      String(req.params.id),
      body,
      extractActorFromRequest(req),
      extractIpFromRequest(req),
    );
    sendResponse(res, {
      statusCode: HTTP_STATUS.OK,
      message: "Application status updated",
      data: { application },
    });
  },
);
