export interface User {
  id: string;
  username: string;
  display_name?: string;
  email?: string;
  avatar_url?: string | null;
}

export type ClassMemberRole = "owner" | "admin" | "member";

export interface Classroom {
  id: string;
  name: string;
  description?: string;
  owner_id: string;
  owner_username: string;
  owner_display_name?: string;
  invite_code: string;
  user_role: ClassMemberRole;
  is_closed?: boolean;
  max_members?: number;
  member_count?: number;
  chat_enabled?: boolean;
  created_at: string;
}

export interface ClassMember {
  id: string;
  user_id: string;
  username: string;
  display_name?: string;
  avatar_url?: string | null;
  role: ClassMemberRole;
  created_at: string;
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
}

export interface DirectConversation {
  user_id: string;
  username: string;
  display_name?: string;
  avatar_url?: string | null;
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
  created_at: string;
  updated_at: string;
}
