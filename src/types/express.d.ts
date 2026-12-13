import { UserRole, UserStatus } from "../generated/prisma/client.js";

export interface AuthenticatedUser {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: UserRole;
  status: UserStatus;
}

declare global {
  namespace Express {
    interface Locals {
      validated?: {
        body?: unknown;
        query?: unknown;
        params?: unknown;
      };
    }

    interface Request {
      user?: AuthenticatedUser;
      authMethod?: "bearer" | "cookie";
    }
  }
}

export {};
