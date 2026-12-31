export interface User {
  id: string;
  username: string;
  display_name?: string;
  email?: string;
  /** True when `email` was confirmed by its owner (recovery codes work). */
  email_verified?: boolean;
  /** Address the person asked for and which is waiting for its code. */
  pending_email?: string;
  /** Set on responses that just sent a confirmation letter. */
  email_verification_sent?: boolean;
  avatar_url?: string | null;
  bio?: string | null;
  birth_date?: string | null;
  birthday_visible?: boolean;
  telegram_username?: string | null;
  allow_group_add?: boolean;
  onboarding_completed?: boolean;
}

export interface KeyDate {
  id: string;
  title: string;
  date_at: string;
  recurring: boolean;
  created_at: string;
  updated_at: string;
}

export interface BirthdayOccurrence {
  user_id: string;
  display_name: string;
  username: string;
  avatar_url?: string | null;
  date_at: string;
  month_day: string;
}

export type ClassMemberRole = "owner" | "admin" | "member";

export interface Classroom {
  id: string;
  name: string;
  description?: string;
  owner_id: string;
  owner_username: string;
  owner_display_name?: string;
  // Present only for owners and admins: a member cannot hand out access.
  invite_code?: string;
  user_role: ClassMemberRole;
  is_closed?: boolean;
  max_members?: number;
  member_count?: number;
  chat_enabled?: boolean;
  members_can_create_events?: boolean;
  profanity_filter_enabled?: boolean;
  created_at: string;
}

export type BoardItemKind = "note" | "date" | "event";

export interface BoardItem {
  id: string;
  classroom_id: string;
  creator_id: string;
  creator_username: string;
  creator_display_name: string;
  kind: BoardItemKind;
  title: string;
  body?: string | null;
  date_at?: string | null;
  color: EventColor;
  pinned: boolean;
  x: number;
  y: number;
  z: number;
  created_at: string;
  updated_at: string;
}

export interface BoardLink {
  id: string;
  classroom_id: string;
  from_item_id: string;
  to_item_id: string;
  created_at: string;
}

export type StoreFileKind = "link" | "image" | "document";

export interface StoreFile {
  id: string;
  classroom_id: string;
  uploader_id: string;
  uploader_username: string;
  uploader_display_name: string;
  kind: StoreFileKind;
  title: string;
  description?: string | null;
  url?: string | null;
  file_name?: string | null;
  mime_type?: string | null;
  size_bytes: number;
  content_url?: string | null;
  created_at: string;
  expires_at: string;
}

export interface ClassMember {
  id: string;
  user_id: string;
  username: string;
  display_name?: string;
  avatar_url?: string | null;
  bio?: string | null;
  birthday?: string | null;
  role: ClassMemberRole;
  status_label?: string | null;
  last_seen_at?: string | null;
  created_at: string;
}

/** A private note one member keeps about another; only the author ever sees it. */
export interface MemberNote {
  note: string | null;
  updated_at: string | null;
}

export interface ClassroomBan {
  user_id: string;
  username: string;
  display_name: string;
  avatar_url?: string | null;
  created_at: string;
}

export type ReactionCode = "like" | "heart" | "laugh" | "wow" | "sad" | "party";

export interface ReactionUser {
  user_id: string;
  display_name: string;
  avatar_url?: string | null;
}

export interface ReactionSummary {
  reaction: ReactionCode;
  count: number;
  me: boolean;
  users: ReactionUser[];
}

export interface ReadReceipt {
  user_id: string;
  display_name: string;
  avatar_url?: string | null;
  read_at: string;
}

export interface ChatMessage {
  id: string;
  classroom_id: string;
  sender_id: string;
  sender_username: string;
  sender_display_name?: string;
  sender_avatar_url?: string | null;
  body: string;
  created_at: string;
  image_url?: string | null;
  image_width?: number | null;
  image_height?: number | null;
  image_expires_at?: string | null;
  image_expired?: boolean;
  profanity_filtered?: boolean;
  profanity_filtered_count?: number;
  reactions?: ReactionSummary[];
  read_by?: ReadReceipt[];
}

export interface ClassScheduleImage {
  id: string;
  classroom_id: string;
  date_at: string;
  uploader_id: string;
  uploader_username: string;
  uploader_display_name?: string;
  image_url: string;
  expires_at: string;
  created_at: string;
}

export interface DirectMessage {
  id: string;
  sender_id: string;
  recipient_id: string;
  sender_username: string;
  sender_display_name?: string;
  sender_avatar_url?: string | null;
  body: string;
  created_at: string;
  reactions?: ReactionSummary[];
  read_by?: ReadReceipt[];
}

export interface DirectConversation {
  user_id: string;
  username: string;
  display_name?: string;
  avatar_url?: string | null;
  last_seen_at?: string | null;
  last_message: {
    body: string;
    created_at: string;
    mine: boolean;
  } | null;
  unread_count: number;
  muted?: boolean;
  blocked?: boolean;
  blocked_by_peer?: boolean;
}

export type EventColor = "zinc" | "blue" | "emerald" | "amber" | "rose" | "violet";
export type EventType = "general" | "test" | "deadline" | "meeting";
export type EventAudience = "class" | "subgroup";
export type RsvpStatus = "going" | "not_going";

export interface CalendarEvent {
  id: string;
  classroom_id: string;
  creator_id: string;
  creator_username: string;
  creator_display_name?: string;
  title: string;
  description?: string;
  starts_at: string; // ISO string
  ends_at: string;   // ISO string
  color?: EventColor;
  event_type?: EventType;
  audience?: EventAudience;
  /** The event fills whole days, stored as UTC midnight with an exclusive end. */
  all_day?: boolean;
  /** IANA zone of the event's own day; `null` means UTC. */
  timezone?: string | null;
  recipient_ids?: string[];
  reminder_minutes?: number | null;
  reminder_channels?: Array<"push" | "email">;
  sequence?: number;
  going_count?: number;
  not_going_count?: number;
  my_rsvp?: RsvpStatus | null;
  /** Set when the event belongs to a materialised weekly or yearly series. */
  series_id?: string | null;
  created_at: string;
  updated_at: string;
}

/** A row of the personal calendar: a class event, a private event or an import. */
export type CalendarItemKind = "class" | "personal" | "external";

export interface CalendarItem {
  kind: CalendarItemKind;
  id: string;
  title: string;
  description?: string | null;
  location?: string | null;
  starts_at: string;
  ends_at: string;
  all_day: boolean;
  color: EventColor;
  /** IANA zone of the event's own day; `null` means UTC. */
  timezone?: string | null;
  /** Shared id of a yearly personal series, `null` for a one-off item. */
  series_id?: string | null;
  source_name: string;
  classroom_id?: string | null;
  classroom_name?: string | null;
  creator_name?: string | null;
  my_rsvp?: RsvpStatus | null;
  going_count?: number;
  not_going_count?: number;
  hidden: boolean;
  pinned: boolean;
  note?: string | null;
  editable: boolean;
  can_rsvp: boolean;
  source_id?: string | null;
  reminder_minutes?: number | null;
}

export interface CalendarSource {
  id: string;
  name: string;
  color: EventColor;
  enabled: boolean;
  last_synced_at: string | null;
  last_sync_status: string | null;
  last_error: string | null;
  event_count: number;
  created_at: string;
}

export interface CalendarConflict {
  first: CalendarItem;
  second: CalendarItem;
  starts_at: string;
  ends_at: string;
  minutes: number;
}

export interface MyCalendarResponse {
  from: string;
  to: string;
  items: CalendarItem[];
  sources: CalendarSource[];
}
