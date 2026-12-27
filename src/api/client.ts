import type { Language } from "../i18n/languages.ts";
import type {
  BirthdayOccurrence,
  BoardItem,
  BoardItemKind,
  BoardLink,
  StoreFile,
  CalendarEvent,
  ChatMessage,
  ReactionCode,
  ReactionSummary,
  ClassMember,
  ClassMemberRole,
  Classroom,
  ClassroomBan,
  DirectConversation,
  DirectMessage,
  KeyDate,
  MemberNote,
  ClassScheduleImage,
  User,
  CalendarItem,
  CalendarItemKind,
  CalendarSource,
  MyCalendarResponse,
} from "../types.ts";

const BASE_URL = "/api";

/**
 * Letters are written in Russian or English only (the two full mail templates).
 * The stored UI language decides which, so a person reading the English
 * interface does not receive a Russian letter. Every other locale gets English.
 */
function currentMailLanguage(): "ru" | "en" {
  try {
    const stored = window.localStorage.getItem("preferred_lang");
    if (!stored) return "ru";
    return stored.toLowerCase().startsWith("ru") ? "ru" : "en";
  } catch {
    return "ru";
  }
}

const unauthorizedListeners = new Set<() => void>();

export interface ApiMessageResponse {
  success: boolean;
  message: string;
}

export interface AuthConfigResponse {
  smtp_configured: boolean;
  registration_mode: "open" | "invite" | "closed";
  registration_requires_invite: boolean;
  registration_available: boolean;
}

export interface ChatMessagesResponse {
  messages: ChatMessage[];
  chat_enabled: boolean;
  has_more: boolean;
  next_after: string | null;
  next_before: string | null;
}

export interface ChatSummaryResponse {
  chat_enabled: boolean;
  unread_count: number;
  last_read_at: string | null;
}

export interface DirectMessagesResponse {
  peer: {
    user_id: string;
    username: string;
    display_name?: string;
    avatar_url?: string | null;
    last_seen_at?: string | null;
    muted?: boolean;
    blocked?: boolean;
    blocked_by_peer?: boolean;
  };
  messages: DirectMessage[];
  has_more: boolean;
  next_after: string | null;
  next_before: string | null;
}

export interface DirectConversationsResponse {
  conversations: DirectConversation[];
  unread_count: number;
}

export interface ClassroomPatchPayload {
  name?: string;
  description?: string;
  is_closed?: boolean;
  max_members?: number;
  chat_enabled?: boolean;
  members_can_create_events?: boolean;
  profanity_filter_enabled?: boolean;
}

export interface StoreFilePayload {
  kind: "link" | "file";
  title: string;
  description?: string | null;
  url?: string;
  data_url?: string;
  file_name?: string;
  mime_type?: string;
}

export interface BoardItemPayload {
  kind?: BoardItemKind;
  title?: string;
  body?: string | null;
  date_at?: string | null;
  color?: string;
  pinned?: boolean;
  x?: number;
  y?: number;
  z?: number;
}

export interface EventPayload {
  title: string;
  description: string;
  starts_at: string;
  ends_at: string;
  color?: string;
  event_type?: string;
  audience?: "class" | "subgroup";
  all_day?: boolean;
  recipient_ids?: string[];
  reminder_minutes?: number | null;
  reminder_channels?: Array<"push" | "email">;
  recurrence?: {
    frequency?: "weekly" | "yearly";
    until: string;
    weekdays: number[];
    timezone: string;
  };
}

export interface PersonalEventPayload {
  title: string;
  description?: string;
  location?: string;
  starts_at: string;
  ends_at: string;
  all_day?: boolean;
  color?: string;
  /** IANA zone of the day; a whole-day reminder is anchored at 09:00 there. */
  timezone?: string | null;
  reminder_minutes?: number | null;
  /** Repeats the celebration on the same date every year. */
  recurrence?: {
    frequency?: "yearly";
    until: string;
    weekdays?: number[];
    timezone: string;
  };
}

export interface CalendarFeedInfo {
  token: string | null;
  path: string | null;
  url: string | null;
}

export type TelegramDigestMode = "off" | "personal" | "groups";

export interface TelegramLinkStatus {
  configured: boolean;
  bot_username: string | null;
  linked: boolean;
  chat_username: string | null;
  digest_mode: TelegramDigestMode;
  digest_time: string;
  timezone: string;
  linked_at: string | null;
}

export interface TelegramLinkCode {
  code: string;
  expires_at: string;
  deep_link: string;
}

export interface PushSubscriptionPayload {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export class ApiError extends Error {
  status: number;
  code?: string;
  meta?: Record<string, unknown>;

  constructor(message: string, status: number, code?: string, meta?: Record<string, unknown>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.meta = meta;
  }
}

export function onUnauthorizedSession(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function notifyUnauthorized(): void {
  unauthorizedListeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // Ignore listener errors
    }
  });
}

function sanitizeErrorMessage(rawMessage: unknown, status: number): string {
  if (typeof rawMessage === "string") {
    const trimmed = rawMessage.trim();
    if (trimmed && !/<\/?[a-z][\s\S]*>/i.test(trimmed)) {
      return trimmed;
    }
  }
  return `HTTP ${status}`;
}

async function request<T>(
  path: string,
  options: RequestInit = {},
  suppressUnauthorizedBroadcast = false
): Promise<T> {
  const url = `${BASE_URL}${path}`;
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
    ...((options.headers as Record<string, string>) || {}),
  };

  const response = await fetch(url, {
    ...options,
    headers,
    credentials: "include",
  });

  const text = await response.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    data = { detail: text };
  }

  if (!response.ok) {
    const cleanDetail = sanitizeErrorMessage(data?.detail, response.status);
    const code = typeof data?.code === "string" ? data.code : undefined;
    if (response.status === 401 && !suppressUnauthorizedBroadcast) {
      notifyUnauthorized();
    }
    throw new ApiError(cleanDetail, response.status, code, data);
  }

  return data as T;
}

export const apiClient = {
  // Auth endpoints
  async getAuthConfig(): Promise<AuthConfigResponse> {
    return request<AuthConfigResponse>("/auth/config", { method: "GET" }, true);
  },

  async register(
    username: string,
    password: string,
    email?: string,
    inviteCode?: string,
    telegramUsername?: string
  ): Promise<User> {
    return request<User>(
      "/auth/register",
      {
        method: "POST",
        body: JSON.stringify({
          username,
          password,
          email: email || undefined,
          invite_code: inviteCode || undefined,
          telegram_username: telegramUsername || undefined,
          lang: currentMailLanguage(),
        }),
      },
      true
    );
  },

  async login(username: string, password: string): Promise<User> {
    return request<User>(
      "/auth/login",
      {
        method: "POST",
        body: JSON.stringify({ username, password }),
      },
      true
    );
  },

  async me(): Promise<User> {
    return request<User>("/auth/me", { method: "GET" }, true);
  },

  async updateProfile(profile: {
    username?: string;
    display_name?: string;
    email?: string | null;
    current_password?: string;
    lang?: string;
    bio?: string | null;
    birth_date?: string | null;
    birthday_visible?: boolean;
    telegram_username?: string | null;
    allow_group_add?: boolean;
  }): Promise<User> {
    return request<User>("/auth/me", {
      method: "PATCH",
      // `lang` never changes the profile; it only picks the language of a
      // confirmation letter when this save sends one.
      body: JSON.stringify({ ...profile, lang: currentMailLanguage() }),
    });
  },

  async completeOnboarding(): Promise<{ onboarding_completed: boolean }> {
    return request<{ onboarding_completed: boolean }>("/auth/me/onboarding", {
      method: "POST",
    });
  },

  async listKeyDates(): Promise<KeyDate[]> {
    return request<KeyDate[]>("/auth/me/key-dates", { method: "GET" });
  },

  async createKeyDate(payload: {
    title: string;
    date_at: string;
    recurring: boolean;
  }): Promise<KeyDate> {
    return request<KeyDate>("/auth/me/key-dates", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async updateKeyDate(
    id: string,
    payload: { title?: string; date_at?: string; recurring?: boolean }
  ): Promise<KeyDate> {
    return request<KeyDate>(`/auth/me/key-dates/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  async deleteKeyDate(id: string): Promise<{ success: boolean }> {
    return request<{ success: boolean }>(`/auth/me/key-dates/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  },

  async changePassword(currentPassword: string, newPassword: string): Promise<ApiMessageResponse> {
    return request<ApiMessageResponse>("/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    });
  },

  async uploadAvatar(image: string): Promise<{ avatar_url: string | null }> {
    return request<{ avatar_url: string | null }>("/auth/me/avatar", {
      method: "POST",
      body: JSON.stringify({ image }),
    });
  },

  async deleteAccount(password: string): Promise<ApiMessageResponse> {
    return request<ApiMessageResponse>("/auth/me", {
      method: "DELETE",
      body: JSON.stringify({ password }),
    });
  },

  async logout(): Promise<ApiMessageResponse> {
    return request<ApiMessageResponse>("/auth/logout", { method: "POST" }, true);
  },

  async requestPasswordReset(email: string, lang: Language = "ru"): Promise<ApiMessageResponse> {
    return request<ApiMessageResponse>(
      "/auth/password-reset/request",
      {
        method: "POST",
        body: JSON.stringify({ email, lang }),
      },
      true
    );
  },

  async confirmPasswordReset(
    email: string,
    code: string,
    newPassword: string
  ): Promise<ApiMessageResponse> {
    return request<ApiMessageResponse>(
      "/auth/password-reset/confirm",
      {
        method: "POST",
        body: JSON.stringify({ email, code, new_password: newPassword }),
      },
      true
    );
  },

  /** "Is this address still free?" — used while the profile form is typed. */
  async checkEmailAvailability(
    email: string,
    signal?: AbortSignal
  ): Promise<{ email: string; available: boolean }> {
    return request<{ email: string; available: boolean }>(
      `/auth/email-availability?email=${encodeURIComponent(email)}`,
      { method: "GET", signal }
    );
  },

  /** Completes the change with the 6-digit code from the letter. */
  async verifyEmailCode(code: string): Promise<{ verified: boolean; email: string }> {
    return request<{ verified: boolean; email: string }>("/auth/me/email/verify", {
      method: "POST",
      body: JSON.stringify({ code }),
    });
  },

  /**
   * One-click confirmation from the letter. Deliberately unauthenticated: the
   * same link has to work on a phone where nobody is signed in.
   */
  async verifyEmailLink(token: string): Promise<{ verified: boolean; email: string }> {
    return request<{ verified: boolean; email: string }>(
      "/auth/email/verify-link",
      { method: "POST", body: JSON.stringify({ token }) },
      true
    );
  },

  async resendEmailVerification(): Promise<{ pending_email?: string; email_verification_sent: boolean }> {
    return request<{ pending_email?: string; email_verification_sent: boolean }>(
      "/auth/me/email/resend",
      { method: "POST", body: JSON.stringify({ lang: currentMailLanguage() }) }
    );
  },

  async cancelEmailVerification(): Promise<{ success: boolean }> {
    return request<{ success: boolean }>("/auth/me/email/cancel", {
      method: "POST",
      body: JSON.stringify({}),
    });
  },

  // Classroom endpoints
  async listClassrooms(signal?: AbortSignal): Promise<Classroom[]> {
    return request<Classroom[]>("/classrooms", { method: "GET", signal });
  },

  async createClassroom(name: string, description?: string): Promise<Classroom> {
    return request<Classroom>("/classrooms", {
      method: "POST",
      body: JSON.stringify({ name, description }),
    });
  },

  async joinClassroom(inviteCode: string): Promise<Classroom> {
    return request<Classroom>("/classrooms/join", {
      method: "POST",
      body: JSON.stringify({ invite_code: inviteCode }),
    });
  },

  async getClassroom(id: string, signal?: AbortSignal): Promise<Classroom> {
    return request<Classroom>(`/classrooms/${id}`, { method: "GET", signal });
  },

  async updateClassroom(id: string, payload: ClassroomPatchPayload): Promise<Classroom> {
    return request<Classroom>(`/classrooms/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  async deleteClassroom(id: string): Promise<ApiMessageResponse> {
    return request<ApiMessageResponse>(`/classrooms/${id}`, {
      method: "DELETE",
    });
  },

  // Roster / Member endpoints
  async listMembers(classroomId: string, signal?: AbortSignal): Promise<ClassMember[]> {
    return request<ClassMember[]>(`/classrooms/${classroomId}/members`, {
      method: "GET",
      signal,
    });
  },

  async addMember(
    classroomId: string,
    username: string,
    role: Exclude<ClassMemberRole, "owner">
  ): Promise<ClassMember> {
    return request<ClassMember>(`/classrooms/${classroomId}/members`, {
      method: "POST",
      body: JSON.stringify({ username, role }),
    });
  },

  async updateMemberRole(
    classroomId: string,
    memberId: string,
    role: Exclude<ClassMemberRole, "owner">
  ): Promise<ClassMember> {
    return request<ClassMember>(`/classrooms/${classroomId}/members/${memberId}`, {
      method: "PATCH",
      body: JSON.stringify({ role }),
    });
  },

  async updateMemberStatus(
    classroomId: string,
    memberId: string,
    statusLabel: string | null
  ): Promise<ClassMember> {
    return request<ClassMember>(`/classrooms/${classroomId}/members/${memberId}`, {
      method: "PATCH",
      body: JSON.stringify({ status_label: statusLabel }),
    });
  },

  // Private notes about a member: the API returns only the caller's own text.
  async getMemberNote(
    classroomId: string,
    memberId: string,
    signal?: AbortSignal
  ): Promise<MemberNote> {
    return request<MemberNote>(`/classrooms/${classroomId}/members/${memberId}/notes`, {
      method: "GET",
      signal,
    });
  },

  async saveMemberNote(
    classroomId: string,
    memberId: string,
    note: string
  ): Promise<MemberNote> {
    return request<MemberNote>(`/classrooms/${classroomId}/members/${memberId}/notes`, {
      method: "PUT",
      body: JSON.stringify({ note }),
    });
  },

  async deleteMemberNote(classroomId: string, memberId: string): Promise<MemberNote> {
    return request<MemberNote>(`/classrooms/${classroomId}/members/${memberId}/notes`, {
      method: "DELETE",
    });
  },

  async regenerateInviteCode(classroomId: string): Promise<Classroom> {
    return request<Classroom>(`/classrooms/${classroomId}/invite-code/regenerate`, {
      method: "POST",
    });
  },

  async removeMember(classroomId: string, memberId: string): Promise<ApiMessageResponse> {
    return request<ApiMessageResponse>(`/classrooms/${classroomId}/members/${memberId}`, {
      method: "DELETE",
    });
  },

  async listBans(classroomId: string, signal?: AbortSignal): Promise<ClassroomBan[]> {
    return request<ClassroomBan[]>(`/classrooms/${classroomId}/bans`, {
      method: "GET",
      signal,
    });
  },

  async addBan(classroomId: string, username: string): Promise<ClassroomBan> {
    return request<ClassroomBan>(`/classrooms/${classroomId}/bans`, {
      method: "POST",
      body: JSON.stringify({ username }),
    });
  },

  async removeBan(classroomId: string, userId: string): Promise<ApiMessageResponse> {
    return request<ApiMessageResponse>(
      `/classrooms/${classroomId}/bans/${encodeURIComponent(userId)}`,
      { method: "DELETE" }
    );
  },

  // Classroom chat endpoints
  async listChatMessages(
    classroomId: string,
    options?: { before?: string; after?: string; limit?: number; signal?: AbortSignal }
  ): Promise<ChatMessagesResponse> {
    const params = new URLSearchParams();
    if (options?.before) params.set("before", options.before);
    if (options?.after) params.set("after", options.after);
    if (options?.limit) params.set("limit", String(options.limit));
    const qs = params.toString();
    return request<ChatMessagesResponse>(
      `/classrooms/${classroomId}/chat/messages${qs ? `?${qs}` : ""}`,
      { method: "GET", signal: options?.signal }
    );
  },

  async sendChatMessage(
    classroomId: string,
    body: string,
    image?: string | null
  ): Promise<ChatMessage> {
    return request<ChatMessage>(`/classrooms/${classroomId}/chat/messages`, {
      method: "POST",
      body: JSON.stringify({ body, image: image || undefined }),
    });
  },

  async listBirthdays(
    classroomId: string,
    from: string,
    to: string,
    signal?: AbortSignal
  ): Promise<BirthdayOccurrence[]> {
    const params = new URLSearchParams({ from, to });
    return request<BirthdayOccurrence[]>(
      `/classrooms/${encodeURIComponent(classroomId)}/birthdays?${params.toString()}`,
      { method: "GET", signal }
    );
  },

  async listScheduleImages(
    classroomId: string,
    options?: { from?: string; to?: string; signal?: AbortSignal }
  ): Promise<ClassScheduleImage[]> {
    const params = new URLSearchParams();
    if (options?.from) params.set("from", options.from);
    if (options?.to) params.set("to", options.to);
    const qs = params.toString();
    return request<ClassScheduleImage[]>(
      `/classrooms/${encodeURIComponent(classroomId)}/schedule${qs ? `?${qs}` : ""}`,
      { method: "GET", signal: options?.signal }
    );
  },

  async uploadScheduleImage(
    classroomId: string,
    dateAt: string,
    image: string
  ): Promise<ClassScheduleImage> {
    return request<ClassScheduleImage>(
      `/classrooms/${encodeURIComponent(classroomId)}/schedule`,
      { method: "POST", body: JSON.stringify({ date_at: dateAt, image }) }
    );
  },

  async deleteScheduleImage(
    classroomId: string,
    scheduleId: string
  ): Promise<{ success: boolean }> {
    return request<{ success: boolean }>(
      `/classrooms/${encodeURIComponent(classroomId)}/schedule/${encodeURIComponent(scheduleId)}`,
      { method: "DELETE" }
    );
  },

  async setChatReaction(
    classroomId: string,
    messageId: string,
    reaction: ReactionCode
  ): Promise<{ message_id: string; reactions: ReactionSummary[] }> {
    return request<{ message_id: string; reactions: ReactionSummary[] }>(
      `/classrooms/${classroomId}/chat/messages/${encodeURIComponent(messageId)}/reaction`,
      { method: "PUT", body: JSON.stringify({ reaction }) }
    );
  },

  async clearChatReaction(
    classroomId: string,
    messageId: string
  ): Promise<{ message_id: string; reactions: ReactionSummary[] }> {
    return request<{ message_id: string; reactions: ReactionSummary[] }>(
      `/classrooms/${classroomId}/chat/messages/${encodeURIComponent(messageId)}/reaction`,
      { method: "DELETE" }
    );
  },

  async setChatEnabled(classroomId: string, enabled: boolean): Promise<{ chat_enabled: boolean }> {
    return request<{ chat_enabled: boolean }>(`/classrooms/${classroomId}/chat`, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    });
  },

  async getChatSummary(
    classroomId: string,
    signal?: AbortSignal
  ): Promise<ChatSummaryResponse> {
    return request<ChatSummaryResponse>(`/classrooms/${classroomId}/chat/summary`, {
      method: "GET",
      signal,
    });
  },

  async getClassChatMutes(classroomId: string): Promise<{ muted_user_ids: string[] }> {
    return request<{ muted_user_ids: string[] }>(
      `/classrooms/${encodeURIComponent(classroomId)}/chat/mutes`
    );
  },

  async setClassChatMute(
    classroomId: string,
    userId: string,
    muted: boolean
  ): Promise<{ user_id: string; muted: boolean }> {
    return request<{ user_id: string; muted: boolean }>(
      `/classrooms/${encodeURIComponent(classroomId)}/chat/mutes/${encodeURIComponent(userId)}`,
      { method: "PATCH", body: JSON.stringify({ muted }) }
    );
  },

  async markChatRead(classroomId: string, lastReadAt?: string): Promise<{ last_read_at: string }> {
    return request<{ last_read_at: string }>(`/classrooms/${classroomId}/chat/read`, {
      method: "POST",
      body: JSON.stringify(lastReadAt ? { last_read_at: lastReadAt } : {}),
    });
  },

  // Direct message endpoints
  async listDirectConversations(signal?: AbortSignal): Promise<DirectConversationsResponse> {
    return request<DirectConversationsResponse>("/dm/conversations", {
      method: "GET",
      signal,
    });
  },

  async listDirectMessages(
    peerId: string,
    options?: { before?: string; after?: string; limit?: number; signal?: AbortSignal }
  ): Promise<DirectMessagesResponse> {
    const params = new URLSearchParams();
    if (options?.before) params.set("before", options.before);
    if (options?.after) params.set("after", options.after);
    if (options?.limit) params.set("limit", String(options.limit));
    const qs = params.toString();
    return request<DirectMessagesResponse>(
      `/dm/${encodeURIComponent(peerId)}/messages${qs ? `?${qs}` : ""}`,
      { method: "GET", signal: options?.signal }
    );
  },

  async sendDirectMessage(peerId: string, body: string): Promise<DirectMessage> {
    return request<DirectMessage>(`/dm/${encodeURIComponent(peerId)}/messages`, {
      method: "POST",
      body: JSON.stringify({ body }),
    });
  },

  async setDirectReaction(
    peerId: string,
    messageId: string,
    reaction: ReactionCode
  ): Promise<{ message_id: string; reactions: ReactionSummary[] }> {
    return request<{ message_id: string; reactions: ReactionSummary[] }>(
      `/dm/${encodeURIComponent(peerId)}/messages/${encodeURIComponent(messageId)}/reaction`,
      { method: "PUT", body: JSON.stringify({ reaction }) }
    );
  },

  async clearDirectReaction(
    peerId: string,
    messageId: string
  ): Promise<{ message_id: string; reactions: ReactionSummary[] }> {
    return request<{ message_id: string; reactions: ReactionSummary[] }>(
      `/dm/${encodeURIComponent(peerId)}/messages/${encodeURIComponent(messageId)}/reaction`,
      { method: "DELETE" }
    );
  },

  async setDirectPreferences(
    peerId: string,
    prefs: { muted?: boolean; blocked?: boolean }
  ): Promise<{ muted: boolean; blocked: boolean; blocked_by_peer: boolean }> {
    return request<{ muted: boolean; blocked: boolean; blocked_by_peer: boolean }>(
      `/dm/${encodeURIComponent(peerId)}/preferences`,
      { method: "PATCH", body: JSON.stringify(prefs) }
    );
  },

  async markDirectRead(peerId: string, lastReadAt?: string): Promise<{ last_read_at: string }> {
    return request<{ last_read_at: string }>(`/dm/${encodeURIComponent(peerId)}/read`, {
      method: "POST",
      body: JSON.stringify(lastReadAt ? { last_read_at: lastReadAt } : {}),
    });
  },

  async getDirectSummary(signal?: AbortSignal): Promise<{ unread_count: number }> {
    return request<{ unread_count: number }>("/dm/summary", { method: "GET", signal });
  },

  // Event endpoints
  async listEvents(
    classroomId: string,
    options?: { from?: string; to?: string; signal?: AbortSignal }
  ): Promise<CalendarEvent[]> {
    const params = new URLSearchParams();
    if (options?.from) params.set("from", options.from);
    if (options?.to) params.set("to", options.to);
    const qs = params.toString();
    return request<CalendarEvent[]>(`/classrooms/${classroomId}/events${qs ? `?${qs}` : ""}`, {
      method: "GET",
      signal: options?.signal,
    });
  },

  async createEvent(
    classroomId: string,
    payload: EventPayload
  ): Promise<CalendarEvent & { series_count?: number }> {
    return request<CalendarEvent & { series_count?: number }>(`/classrooms/${classroomId}/events`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async deleteEventSeries(
    classroomId: string,
    eventId: string
  ): Promise<{ success: boolean; deleted: number }> {
    return request<{ success: boolean; deleted: number }>(
      `/classrooms/${classroomId}/events/${eventId}?scope=series`,
      { method: "DELETE" }
    );
  },

  async updateEvent(
    classroomId: string,
    eventId: string,
    payload: Partial<EventPayload>
  ): Promise<CalendarEvent> {
    return request<CalendarEvent>(`/classrooms/${classroomId}/events/${eventId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  async deleteEvent(classroomId: string, eventId: string): Promise<ApiMessageResponse> {
    return request<ApiMessageResponse>(`/classrooms/${classroomId}/events/${eventId}`, {
      method: "DELETE",
    });
  },

  async setEventRsvp(
    classroomId: string,
    eventId: string,
    status: "going" | "not_going" | null
  ): Promise<{
    going_count: number;
    not_going_count: number;
    my_rsvp: "going" | "not_going" | null;
  }> {
    return request(`/classrooms/${classroomId}/events/${eventId}/rsvp`, {
      method: "PUT",
      body: JSON.stringify({ status }),
    });
  },

  async getTelegramLink(): Promise<TelegramLinkStatus> {
    return request<TelegramLinkStatus>("/telegram/link", { method: "GET" });
  },

  async createTelegramLinkCode(): Promise<TelegramLinkCode> {
    return request<TelegramLinkCode>("/telegram/link-code", { method: "POST" });
  },

  async updateTelegramLink(payload: {
    digest_mode?: TelegramDigestMode;
    digest_time?: string;
    timezone?: string;
  }): Promise<Pick<TelegramLinkStatus, "digest_mode" | "digest_time" | "timezone">> {
    return request<Pick<TelegramLinkStatus, "digest_mode" | "digest_time" | "timezone">>(
      "/telegram/link",
      { method: "PATCH", body: JSON.stringify(payload) }
    );
  },

  async unlinkTelegram(): Promise<{ success: boolean }> {
    return request<{ success: boolean }>("/telegram/link", { method: "DELETE" });
  },

  async getCalendarFeed(): Promise<CalendarFeedInfo> {
    return request<CalendarFeedInfo>("/calendar/feed", { method: "GET" });
  },

  async createCalendarFeed(rotate = false): Promise<CalendarFeedInfo> {
    return request<CalendarFeedInfo>(rotate ? "/calendar/feed/rotate" : "/calendar/feed", {
      method: "POST",
    });
  },

  async deleteCalendarFeed(): Promise<void> {
    await request<void>("/calendar/feed", { method: "DELETE" });
  },

  // Class board / shared storage
  async listBoardItems(classroomId: string, signal?: AbortSignal): Promise<BoardItem[]> {
    return request<BoardItem[]>(`/classrooms/${classroomId}/board`, {
      method: "GET",
      signal,
    });
  },

  async createBoardItem(classroomId: string, payload: BoardItemPayload): Promise<BoardItem> {
    return request<BoardItem>(`/classrooms/${classroomId}/board`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async updateBoardItem(
    classroomId: string,
    itemId: string,
    payload: BoardItemPayload
  ): Promise<BoardItem> {
    return request<BoardItem>(`/classrooms/${classroomId}/board/${itemId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  async moveBoardItem(
    classroomId: string,
    itemId: string,
    direction: "up" | "down" | "front"
  ): Promise<BoardItem[]> {
    return request<BoardItem[]>(`/classrooms/${classroomId}/board/${itemId}/layer`, {
      method: "POST",
      body: JSON.stringify({ direction }),
    });
  },

  async deleteBoardItem(classroomId: string, itemId: string): Promise<ApiMessageResponse> {
    return request<ApiMessageResponse>(`/classrooms/${classroomId}/board/${itemId}`, {
      method: "DELETE",
    });
  },

  async listBoardLinks(classroomId: string, signal?: AbortSignal): Promise<BoardLink[]> {
    return request<BoardLink[]>(`/classrooms/${classroomId}/board/links`, {
      method: "GET",
      signal,
    });
  },

  async createBoardLink(
    classroomId: string,
    fromItemId: string,
    toItemId: string
  ): Promise<BoardLink> {
    return request<BoardLink>(`/classrooms/${classroomId}/board/links`, {
      method: "POST",
      body: JSON.stringify({ from_item_id: fromItemId, to_item_id: toItemId }),
    });
  },

  async deleteBoardLink(classroomId: string, linkId: string): Promise<ApiMessageResponse> {
    return request<ApiMessageResponse>(`/classrooms/${classroomId}/board/links/${linkId}`, {
      method: "DELETE",
    });
  },

  // Shared file workspace: every item expires after 30 days.
  async listStoreFiles(classroomId: string, signal?: AbortSignal): Promise<StoreFile[]> {
    return request<StoreFile[]>(`/classrooms/${classroomId}/files`, {
      method: "GET",
      signal,
    });
  },

  async createStoreFile(classroomId: string, payload: StoreFilePayload): Promise<StoreFile> {
    return request<StoreFile>(`/classrooms/${classroomId}/files`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async deleteStoreFile(classroomId: string, fileId: string): Promise<ApiMessageResponse> {
    return request<ApiMessageResponse>(`/classrooms/${classroomId}/files/${fileId}`, {
      method: "DELETE",
    });
  },

  // Push notifications
  async pushPublicKey(): Promise<{ public_key: string }> {
    return request<{ public_key: string }>("/push/public-key", { method: "GET" });
  },

  async subscribePush(payload: PushSubscriptionPayload): Promise<{ ok: boolean }> {
    return request<{ ok: boolean }>("/push/subscribe", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async unsubscribePush(endpoint: string): Promise<void> {
    await request<void>("/push/subscribe", {
      method: "DELETE",
      body: JSON.stringify({ endpoint }),
    });
  },

  async testPush(): Promise<{ sent: number; removed: number }> {
    return request<{ sent: number; removed: number }>("/push/test", { method: "POST" });
  },

  async heartbeat(): Promise<{ ok: boolean; last_seen_at: string }> {
    return request<{ ok: boolean; last_seen_at: string }>("/auth/heartbeat", {
      method: "POST",
    });
  },

  // Personal calendar ("Мой календарь")
  async listMyCalendar(
    from: string,
    to: string,
    signal?: AbortSignal
  ): Promise<MyCalendarResponse> {
    const params = new URLSearchParams({ from, to });
    return request<MyCalendarResponse>(`/my/events?${params.toString()}`, {
      method: "GET",
      signal,
    });
  },

  async getMyCalendarItem(
    kind: CalendarItemKind,
    id: string,
    signal?: AbortSignal
  ): Promise<{ item: CalendarItem }> {
    return request<{ item: CalendarItem }>(`/my/items/${kind}/${encodeURIComponent(id)}`, {
      method: "GET",
      signal,
    });
  },

  async importIcs(ics: string): Promise<{ imported: number; skipped: number; total: number }> {
    return request<{ imported: number; skipped: number; total: number }>("/my/import/ics", {
      method: "POST",
      body: JSON.stringify({ ics }),
    });
  },

  async createPersonalEvent(payload: PersonalEventPayload): Promise<CalendarItem> {
    return request<CalendarItem>("/my/events", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  async updatePersonalEvent(
    eventId: string,
    payload: Partial<PersonalEventPayload>
  ): Promise<CalendarItem> {
    return request<CalendarItem>(`/my/events/${eventId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  async deletePersonalEvent(
    eventId: string,
    options: { series?: boolean } = {}
  ): Promise<ApiMessageResponse> {
    // One yearly occurrence is a day of its own; `series` removes every year of
    // the same celebration in a single request.
    const query = options.series ? "?scope=series" : "";
    return request<ApiMessageResponse>(`/my/events/${eventId}${query}`, { method: "DELETE" });
  },

  async setCalendarItemState(
    kind: CalendarItemKind,
    id: string,
    patch: { hidden?: boolean; pinned?: boolean; note?: string | null }
  ): Promise<{ hidden: boolean; pinned: boolean; note: string | null }> {
    return request<{ hidden: boolean; pinned: boolean; note: string | null }>(
      `/my/state/${kind}/${encodeURIComponent(id)}`,
      { method: "PATCH", body: JSON.stringify(patch) }
    );
  },

  async listCalendarSources(): Promise<{ sources: CalendarSource[] }> {
    return request<{ sources: CalendarSource[] }>("/my/sources", { method: "GET" });
  },

  async addCalendarSource(payload: {
    url: string;
    name?: string;
    color?: string;
  }): Promise<{
    source: CalendarSource;
    sync: { ok: boolean; events: number; error: string | null };
  }> {
    return request(`/my/sources`, { method: "POST", body: JSON.stringify(payload) });
  },

  async updateCalendarSource(
    sourceId: string,
    payload: { name?: string; color?: string; enabled?: boolean }
  ): Promise<{ source: CalendarSource }> {
    return request<{ source: CalendarSource }>(`/my/sources/${sourceId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },

  async deleteCalendarSource(sourceId: string): Promise<ApiMessageResponse> {
    return request<ApiMessageResponse>(`/my/sources/${sourceId}`, { method: "DELETE" });
  },

  async syncCalendarSource(sourceId: string): Promise<{
    sync: { ok: boolean; events: number; error: string | null };
    source: CalendarSource;
  }> {
    return request(`/my/sources/${sourceId}/sync`, { method: "POST" });
  },
};
