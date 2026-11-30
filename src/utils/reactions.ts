import type { ReactionCode, ReactionSummary } from "../types.ts";

export interface MinimalMessage {
  id: string;
  created_at: string;
}

/** Merge a freshly polled page into the bounded in-memory window. */
export function mergeMessageWindow<T extends MinimalMessage>(
  previous: T[],
  incoming: T[]
): T[] {
  if (incoming.length === 0) return previous;
  const incomingById = new Map(incoming.map((message) => [message.id, message]));
  const known = new Set(previous.map((message) => message.id));
  const updated = previous.map((message) => incomingById.get(message.id) || message);
  const fresh = incoming.filter((message) => !known.has(message.id));
  return fresh.length > 0 ? [...updated, ...fresh] : updated;
}

/**
 * Optimistic toggle matching the server rule: one reaction per user/message.
 * Clicking the same emoji removes it; a different emoji replaces it.
 */
export function optimisticReactions(
  current: ReactionSummary[],
  nextCode: ReactionCode,
  me: { id: string; display_name: string; avatar_url?: string | null }
): ReactionSummary[] {
  const mineCode = current.find((summary) => summary.me)?.reaction;
  const cleaned = current
    .map((summary) => {
      if (summary.reaction !== mineCode) return summary;
      return {
        ...summary,
        me: false,
        count: Math.max(0, summary.count - 1),
        users: summary.users.filter((user) => user.user_id !== me.id),
      };
    })
    .filter((summary) => summary.count > 0);
  if (mineCode === nextCode) return cleaned;
  const target = cleaned.find((summary) => summary.reaction === nextCode);
  if (target) {
    return cleaned.map((summary) =>
      summary.reaction === nextCode
        ? {
            ...summary,
            me: true,
            count: summary.count + 1,
            users: [
              ...summary.users,
              { user_id: me.id, display_name: me.display_name, avatar_url: me.avatar_url },
            ],
          }
        : summary
    );
  }
  return [
    ...cleaned,
    {
      reaction: nextCode,
      count: 1,
      me: true,
      users: [{ user_id: me.id, display_name: me.display_name, avatar_url: me.avatar_url }],
    },
  ];
}
