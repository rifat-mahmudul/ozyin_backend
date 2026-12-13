import { HTTP_STATUS } from "../../constants/http-status.constants.js";
import {
  ApplicationStatus,
  JobStatus,
  Prisma,
} from "../../generated/prisma/client.js";
import { cacheGetOrSet, cacheInvalidatePrefix } from "../../lib/cache.js";
import { prisma } from "../../lib/prisma.js";
import { ApiError } from "../../utils/ApiError.js";
import { buildPaginationMeta, parsePagination } from "../../utils/pagination.js";
import { slugify } from "../../utils/slug.js";
import { publishRealtimeNotification } from "../notifications/realtime-notification.service.js";
import { AuditActor, recordAuditLog } from "../audit-logs/audit-log.service.js";
import {
  ApplyToJobInput,
  CreateJobPostingInput,
  ListApplicationsQuery,
  UpdateJobPostingInput,
} from "./career.validation.js";

export const listPublicJobs = async () => {
  return cacheGetOrSet("careers:public:open", 120, async () => {
    return prisma.jobPosting.findMany({
      where: {
        status: JobStatus.OPEN,
        OR: [{ deadline: null }, { deadline: { gt: new Date() } }],
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        title: true,
        slug: true,
        department: true,
        location: true,
        jobType: true,
        workplaceType: true,
        salaryRange: true,
        summary: true,
        openings: true,
        deadline: true,
        createdAt: true,
      },
    });
  });
};

export const getPublicJobBySlug = async (slug: string) => {
  return cacheGetOrSet(`careers:public:slug:${slug}`, 120, async () => {
    const job = await prisma.jobPosting.findUnique({
      where: { slug },
    });
    if (
      !job ||
      job.status !== JobStatus.OPEN ||
      (job.deadline && job.deadline <= new Date())
    ) {
      throw new ApiError(HTTP_STATUS.NOT_FOUND, "Job posting not found or closed.");
    }
    return job;
  });
};

export const submitJobApplication = async (
  slug: string,
  input: ApplyToJobInput,
) => {
  const job = await prisma.jobPosting.findUnique({
    where: { slug },
    select: { id: true, title: true, status: true, deadline: true },
  });

  if (!job || job.status !== JobStatus.OPEN) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "This position is no longer accepting applications.",
    );
  }

  if (job.deadline && job.deadline < new Date()) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Application deadline for this position has passed.",
    );
  }

  const application = await prisma.jobApplication.create({
    data: {
      jobId: job.id,
      applicantName: input.applicantName,
      applicantEmail: input.applicantEmail,
      applicantPhone: input.applicantPhone,
      portfolioUrl: input.portfolioUrl ?? null,
      resumeUrl: input.resumeUrl,
      coverLetter: input.coverLetter ?? null,
      expectedSalary: input.expectedSalary ?? null,
      yearsExperience: input.yearsExperience ?? null,
    },
  });

  publishRealtimeNotification({
    type: "CAREER_APPLICATION",
    severity: "info",
    title: `New Candidate: ${job.title}`,
    message: `${application.applicantName} (${application.applicantPhone}) applied.`,
    href: "/admin/careers?tab=applications",
  });

  return application;
};

export const listAdminJobs = async () => {
  return prisma.jobPosting.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      _count: { select: { applications: true } },
    },
  });
};

export const createJobPosting = async (input: CreateJobPostingInput) => {
  const baseSlug = slugify(input.slug || input.title);
  if (baseSlug.length < 2) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Could not derive a valid slug from job title. Please provide a longer title or slug.",
    );
  }
  const existing = await prisma.jobPosting.findUnique({
    where: { slug: baseSlug },
    select: { id: true },
  });
  const slug = existing ? `${baseSlug}-${Date.now().toString(36)}` : baseSlug;

  const created = await prisma.jobPosting.create({
    data: {
      title: input.title,
      slug,
      department: input.department,
      location: input.location,
      jobType: input.jobType,
      workplaceType: input.workplaceType,
      salaryRange: input.salaryRange ?? null,
      summary: input.summary,
      responsibilities: input.responsibilities,
      requirements: input.requirements,
      status: input.status,
      openings: input.openings,
      deadline: input.deadline ? new Date(input.deadline) : null,
    },
    include: { _count: { select: { applications: true } } },
  });

  await cacheInvalidatePrefix("careers:");
  return created;
};

export const updateJobPosting = async (
  id: string,
  input: UpdateJobPostingInput,
) => {
  const existing = await prisma.jobPosting.findUnique({
    where: { id },
    select: { id: true },
  });
  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Job posting not found.");
  }

  const nextSlug =
    input.slug !== undefined ? slugify(input.slug) : undefined;
  if (nextSlug !== undefined && nextSlug.length < 2) {
    throw new ApiError(
      HTTP_STATUS.BAD_REQUEST,
      "Slug must contain at least 2 alphanumeric characters.",
    );
  }

  const updated = await prisma.jobPosting.update({
    where: { id },
    data: {
      ...(input.title !== undefined && { title: input.title }),
      ...(nextSlug !== undefined && { slug: nextSlug }),
      ...(input.department !== undefined && { department: input.department }),
      ...(input.location !== undefined && { location: input.location }),
      ...(input.jobType !== undefined && { jobType: input.jobType }),
      ...(input.workplaceType !== undefined && {
        workplaceType: input.workplaceType,
      }),
      ...(input.salaryRange !== undefined && { salaryRange: input.salaryRange }),
      ...(input.summary !== undefined && { summary: input.summary }),
      ...(input.responsibilities !== undefined && {
        responsibilities: input.responsibilities,
      }),
      ...(input.requirements !== undefined && {
        requirements: input.requirements,
      }),
      ...(input.status !== undefined && { status: input.status }),
      ...(input.openings !== undefined && { openings: input.openings }),
      ...(input.deadline !== undefined && {
        deadline: input.deadline ? new Date(input.deadline) : null,
      }),
    },
    include: { _count: { select: { applications: true } } },
  });

  await cacheInvalidatePrefix("careers:");
  return updated;
};

export const deleteJobPosting = async (id: string) => {
  const existing = await prisma.jobPosting.findUnique({
    where: { id },
    select: { id: true },
  });
  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Job posting not found.");
  }
  await prisma.jobPosting.delete({ where: { id } });
  await cacheInvalidatePrefix("careers:");
};

export const listAdminApplications = async (query: ListApplicationsQuery) => {
  const { page, limit, skip } = parsePagination(query.page, query.limit ?? 20);

  const where: Prisma.JobApplicationWhereInput = {
    ...(query.jobId && { jobId: query.jobId }),
    ...(query.status && { status: query.status }),
    ...(query.search && {
      OR: [
        { applicantName: { contains: query.search, mode: "insensitive" } },
        { applicantEmail: { contains: query.search, mode: "insensitive" } },
        { applicantPhone: { contains: query.search, mode: "insensitive" } },
      ],
    }),
  };

  const [items, total] = await Promise.all([
    prisma.jobApplication.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
      include: {
        job: { select: { id: true, title: true, department: true, slug: true } },
      },
    }),
    prisma.jobApplication.count({ where }),
  ]);

  return {
    items,
    meta: buildPaginationMeta(page, limit, total),
  };
};

export const updateApplicationStatus = async (
  id: string,
  input: { status: ApplicationStatus; adminNotes?: string | null },
  actor?: AuditActor | null,
  ipAddress?: string | null,
) => {
  const existing = await prisma.jobApplication.findUnique({
    where: { id },
    select: { id: true, applicantName: true, status: true },
  });
  if (!existing) {
    throw new ApiError(HTTP_STATUS.NOT_FOUND, "Job application not found.");
  }

  const updated = await prisma.jobApplication.update({
    where: { id },
    data: {
      status: input.status,
      ...(input.adminNotes !== undefined && { adminNotes: input.adminNotes }),
    },
    include: {
      job: { select: { id: true, title: true, department: true, slug: true } },
    },
  });

  if (actor) {
    await recordAuditLog({
      actor,
      action: "CAREER_APPLICATION_UPDATED",
      entityType: "JOB_APPLICATION",
      entityId: updated.id,
      summary: `Moved applicant ${existing.applicantName} from ${existing.status} to ${updated.status}`,
      ipAddress,
    }).catch(() => undefined);
  }

  return updated;
};
