import {
  OtpChannel,
  UserRole,
  UserStatus,
} from "../../generated/prisma/client.js";

export interface RegisteredUserSummary {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  status: UserStatus;
  createdAt: Date;
}

export interface RegisterUserResponse {
  user: RegisteredUserSummary;
  verification: {
    challengeId: string;
    expiresAt: Date;
  };
}

export interface VerifyEmailResponse {
  userId: string;
  email: string;
  status: UserStatus;
  emailVerifiedAt: Date;
}

export interface AuthUserProfile {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: UserRole;
  status: UserStatus;
  avatar: string | null;
  emailVerifiedAt: Date | null;
  phoneVerifiedAt: Date | null;
  createdAt: Date;
}

export interface SessionMeta {
  userAgent?: string;
  ipAddress?: string;
}

export interface LoginChallengeResult {
  requiresOtp: true;
  challengeId: string;
  channel: OtpChannel;
  destination: string;
  expiresAt: Date;
  resendAvailableInSeconds: number;
}

export interface AuthSessionResult {
  user: AuthUserProfile;
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
  expiresIn: number;
}

export type LoginResult =
  | LoginChallengeResult
  | ({ requiresOtp: false } & AuthSessionResult);

export interface ActiveSessionSummary {
  familyId: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: Date;
  lastActiveAt: Date;
  expiresAt: Date;
  isCurrent: boolean;
}
