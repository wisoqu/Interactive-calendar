import type { Request } from "express";

export type MemberRole = "owner" | "admin" | "member";

export interface UserRecord {
  id: string;
  username: string;
  display_name: string;
  email: string | null;
  password_hash: string;
  avatar_version: number;
  last_seen_at: string | null;
  bio: string | null;
  birth_date: string | null;
  birthday_visible: number;
  telegram_username: string | null;
  allow_group_add: number;
  onboarding_completed_at: string | null;
  created_at: string;
  /** When the confirmed address was proven; NULL for "no email" / unconfirmed. */
  email_verified_at: string | null;
  /** Address requested by the person and awaiting its confirmation code. */
  pending_email: string | null;
}

export interface ClassroomRecord {
  id: string;
  name: string;
  description: string | null;
  owner_id: string;
  invite_code: string;
  is_closed: number;
  max_members: number;
  chat_enabled: number;
  members_can_create_events: number;
  profanity_filter_enabled: number;
  created_at: string;
  updated_at: string;
}

export interface ClassroomWithMeta extends ClassroomRecord {
  owner_username: string | null;
  owner_display_name: string | null;
  member_count: number;
}

export interface MemberRecord {
  id: string;
  user_id: string;
  classroom_id: string;
  role: MemberRole;
  status_label: string | null;
  created_at: string;
}

export interface EventRecord {
  id: string;
  classroom_id: string;
  creator_id: string;
  title: string;
  description: string | null;
  starts_at: string;
  ends_at: string;
  color: string;
  event_type: string;
  audience: string;
  all_day: number;
  /** IANA zone of the event's day; `null` means UTC. */
  timezone: string | null;
  sequence: number;
  reminder_minutes: number | null;
  reminder_channels: string;
  series_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface SessionRecord {
  id: string;
  session_id: string;
  user_id: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
}

export interface ResetCodeRecord {
  id: string;
  user_id: string;
  code_hash: string;
  expires_at: string;
  used_at: string | null;
  attempts: number;
  created_at: string;
}

/**
 * A pending email confirmation. The code is what the person types; the token is
 * the same request as a one-click link, so either path completes the change.
 */
export interface EmailVerificationRecord {
  id: string;
  user_id: string;
  email: string;
  code_hash: string;
  token_hash: string;
  attempts: number;
  created_at: string;
  expires_at: string;
  used_at: string | null;
}

export interface AuthenticatedUser {
  id: string;
  username: string;
  display_name: string;
  email?: string;
  avatar_url?: string | null;
  last_seen_at?: string | null;
  bio?: string | null;
  birth_date?: string | null;
  birthday_visible?: boolean;
  telegram_username?: string | null;
  allow_group_add?: boolean;
  onboarding_completed?: boolean;
}

// Express 5 types every route parameter as `string | string[]` (a name can
// repeat in a path). The routers here never declare such a path, so the request
// keeps plain strings and handlers stay readable.
export interface AppRequest extends Request<Record<string, string>> {
  cookies: Record<string, string>;
  sessionId?: string;
  user?: AuthenticatedUser;
  classroom?: ClassroomWithMeta;
  callerMembership?: MemberRecord;
  callerRole?: MemberRole;
}

export interface RateLimitRule {
  windowMs: number;
  max: number;
}

export interface RateLimitConfig {
  /** Last-resort per-IP cap for every HTTP request, including static files. */
  trafficTotal: RateLimitRule;
  /** Per-IP cap for API traffic, applied before JSON parsing. */
  apiTotal: RateLimitRule;
  /** Per-IP cap for large (6 MB) JSON upload bodies, applied before parsing. */
  apiUpload: RateLimitRule;
  /** Per-IP budget for each GET/HEAD route, isolated per endpoint. */
  apiRouteRead: RateLimitRule;
  /** Per-IP budget for each POST/PUT/PATCH/DELETE route, isolated per endpoint. */
  apiRouteWrite: RateLimitRule;
  /** Per-account budget across all authenticated routes of one router. */
  apiAccount: RateLimitRule;
  /** Per-account budget for avatar image reads. */
  avatarRead: RateLimitRule;
  /** Per-account cap on creating new groups. */
  createClassroom: RateLimitRule;
  login: RateLimitRule;
  /** Broad anti-abuse cap for all login attempts from one IP. */
  loginIp: RateLimitRule;
  /** Per-IP cap for failed credentials only (credential stuffing). */
  loginFailure: RateLimitRule;
  register: RateLimitRule;
  resetRequest: RateLimitRule;
  resetConfirm: RateLimitRule;
  resetConfirmIp: RateLimitRule;
  emailCheck: RateLimitRule;
  emailVerify: RateLimitRule;
  emailVerifyIp: RateLimitRule;
  joinClassroom: RateLimitRule;
  chatMessage: RateLimitRule;
}

export interface ServerOptions {
  dbPath?: string;
  attachFrontend?: boolean;
  enableRateLimit?: boolean;
  enableReminderScheduler?: boolean;
  rateLimitOverrides?: Partial<RateLimitConfig>;
  onResetCodeGenerated?: (email: string, code: string) => void;
  /** Test seam: receives the confirmation code and the one-click link. */
  onEmailVerificationCode?: (email: string, code: string, link: string) => void;
  /** Test seam for the Telegram API; production uses global fetch. */
  telegramFetcher?: typeof fetch;
}
