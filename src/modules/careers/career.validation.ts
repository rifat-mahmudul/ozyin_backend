import { z } from "zod";
import {
  ApplicationStatus,
  JobStatus,
  JobType,
} from "../../generated/prisma/client.js";

export const careerIdParamSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid record ID"),
  }),
});

export const createJobPostingSchema = z.object({
  body: z.object({
    title: z.string().trim().min(3).max(140),
    slug: z.string().trim().min(2).max(160).optional(),
    department: z.string().trim().min(2).max(80),
    location: z.string().trim().min(2).max(100),
    jobType: z.enum(JobType).default(JobType.FULL_TIME),
    workplaceType: z.enum(["ON_SITE", "REMOTE", "HYBRID"]).default("ON_SITE"),
    salaryRange: z.string().trim().max(100).nullable().optional(),
    summary: z.string().trim().min(10).max(1000),
    responsibilities: z.string().trim().min(10).max(5000),
    requirements: z.string().trim().min(10).max(5000),
    status: z.enum(JobStatus).default(JobStatus.OPEN),
    openings: z.coerce.number().int().min(1).max(100).default(1),
    deadline: z.string().datetime().nullable().optional(),
  }),
});

export const updateJobPostingSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid job posting ID"),
  }),
  body: z
    .object({
      title: z.string().trim().min(3).max(140).optional(),
      slug: z.string().trim().min(2).max(160).optional(),
      department: z.string().trim().min(2).max(80).optional(),
      location: z.string().trim().min(2).max(100).optional(),
      jobType: z.enum(JobType).optional(),
      workplaceType: z.enum(["ON_SITE", "REMOTE", "HYBRID"]).optional(),
      salaryRange: z.string().trim().max(100).nullable().optional(),
      summary: z.string().trim().min(10).max(1000).optional(),
      responsibilities: z.string().trim().min(10).max(5000).optional(),
      requirements: z.string().trim().min(10).max(5000).optional(),
      status: z.enum(JobStatus).optional(),
      openings: z.coerce.number().int().min(1).max(100).optional(),
      deadline: z.string().datetime().nullable().optional(),
    })
    .refine((data) => Object.keys(data).length > 0, {
      message: "At least one field is required to update",
    }),
});

export const applyToJobSchema = z.object({
  body: z.object({
    applicantName: z.string().trim().min(2).max(100),
    applicantEmail: z
      .email("Valid email address is required")
      .transform((v) => v.toLowerCase().trim()),
    applicantPhone: z.string().trim().min(8).max(24),
    portfolioUrl: z
      .url({ protocol: /^https?$/, error: "Portfolio URL must be HTTP(S)" })
      .max(500)
      .nullable()
      .optional(),
    resumeUrl: z
      .url({ protocol: /^https?$/, error: "Resume URL must be HTTP(S)" })
      .max(500),
    coverLetter: z.string().trim().max(4000).nullable().optional(),
    expectedSalary: z.string().trim().max(80).nullable().optional(),
    yearsExperience: z.coerce.number().int().min(0).max(50).nullable().optional(),
  }),
});

export const listApplicationsSchema = z.object({
  query: z.object({
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
    jobId: z.string().uuid().optional(),
    status: z.enum(ApplicationStatus).optional(),
    search: z.string().trim().max(100).optional(),
  }),
});

export const updateApplicationStatusSchema = z.object({
  params: z.object({
    id: z.uuid("Invalid application ID"),
  }),
  body: z.object({
    status: z.enum(ApplicationStatus),
    adminNotes: z.string().trim().max(2000).nullable().optional(),
  }),
});

export type CreateJobPostingInput = z.infer<
  typeof createJobPostingSchema
>["body"];
export type UpdateJobPostingInput = z.infer<
  typeof updateJobPostingSchema
>["body"];
export type ApplyToJobInput = z.infer<typeof applyToJobSchema>["body"];
export type ListApplicationsQuery = z.infer<
  typeof listApplicationsSchema
>["query"];
