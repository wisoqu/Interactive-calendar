import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Loader2,
  Lock,
  MessageSquare,
  Send,
  Users,
  X,
} from "lucide-react";
import type { ChatMessage, ClassMember } from "../types.ts";
import { apiClient, ApiError } from "../api/client.ts";
import { useAuth } from "../store/AuthContext.tsx";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";
import { getLocalizedApiError } from "../utils/errorMessages.ts";
import { Avatar } from "./Avatar.tsx";

interface ChatPanelProps {
  open: boolean;
  onClose: () => void;
  onUnreadChange: (count: number) => void;
}

function formatTime(iso: string, lang: "ru" | "en"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString(lang === "ru" ? "ru-RU" : "en-US", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDay(iso: string, lang: "ru" | "en"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(lang === "ru" ? "ru-RU" : "en-US", {
    day: "numeric",
    month: "long",
  });
}

/** Russian needs three plural forms: 1 участник, 2 участника, 5 участников. */
function pluralMembers(count: number, lang: "ru" | "en"): string {
  if (lang === "en") return count === 1 ? "member" : "members";
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return "участник";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "участника";
  return "участников";
}

/**
 * Class-scoped chat drawer. It intentionally uses short polling rather than a
 * WebSocket: one small request every few seconds is enough for a classroom and
 * keeps Nginx/Docker deployment simple. Messages are rendered as plain text by
 * React (no dangerouslySetInnerHTML), so chat cannot inject markup.
 */
export const ChatPanel: React.FC<ChatPanelProps> = ({ open, onClose, onUnreadChange }) => {
  const { currentClassroom, user, refreshClassrooms } = useAuth();
  const { lang, t } = useThemeLanguage();

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [members, setMembers] = useState<ClassMember[]>([]);
  const [chatEnabled, setChatEnabled] = useState(currentClassroom?.chat_enabled !== false);
  const [loading, setLoading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sending, setSending] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const pollBusyRef = useRef(false);
  const latestIdRef = useRef<string | null>(null);

  const classroomId = currentClassroom?.id || "";
  const role = currentClassroom?.user_role || "member";
  const canToggle = role === "owner" || role === "admin";
  const isMine = (message: ChatMessage) => message.sender_id === user?.id;

  const scrollToBottom = (behavior: ScrollBehavior = "smooth") => {
    requestAnimationFrame(() => {
      const element = scrollRef.current;
      if (element) element.scrollTo({ top: element.scrollHeight, behavior });
    });
  };

  const markRead = async () => {
    if (!classroomId) return;
    try {
      await apiClient.markChatRead(classroomId);
      onUnreadChange(0);
    } catch {
      // Read receipts are best-effort; a failed call must not break the chat.
    }
  };

  useEffect(() => {
    setChatEnabled(currentClassroom?.chat_enabled !== false);
  }, [currentClassroom?.id, currentClassroom?.chat_enabled]);

  // Load members and the latest page whenever the drawer opens or the class changes.
  useEffect(() => {
    if (!open || !classroomId) return;

    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setMessages([]);
    setHasMore(false);
    setNextBefore(null);
    latestIdRef.current = null;

    (async () => {
      try {
        const memberList = await apiClient.listMembers(classroomId, controller.signal);
        if (active) setMembers(memberList);
      } catch (err) {
        if (active && !(err instanceof DOMException && err.name === "AbortError")) {
          setError(getLocalizedApiError(err, lang, t.chat_error));
        }
      }

      try {
        const data = await apiClient.listChatMessages(classroomId, {
          limit: 50,
          signal: controller.signal,
        });
        if (!active) return;
        setMessages(data.messages);
        setHasMore(data.has_more);
        setNextBefore(data.next_before);
        setChatEnabled(data.chat_enabled);
        latestIdRef.current = data.messages[data.messages.length - 1]?.id || null;
        scrollToBottom("auto");
        await markRead();
      } catch (err) {
        if (!active) return;
        if (err instanceof ApiError && err.code === "CHAT_DISABLED") {
          setChatEnabled(false);
        } else if (!(err instanceof DOMException && err.name === "AbortError")) {
          setError(getLocalizedApiError(err, lang, t.chat_error));
        }
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, classroomId, lang]);

  // Poll only while the drawer is open and visible.
  useEffect(() => {
    if (!open || !classroomId || !chatEnabled) return;

    const interval = window.setInterval(async () => {
      if (pollBusyRef.current || document.visibilityState !== "visible") return;
      pollBusyRef.current = true;
      try {
        const data = await apiClient.listChatMessages(classroomId, {
          after: latestIdRef.current || undefined,
          limit: 100,
        });
        if (data.messages.length > 0) {
          setMessages((prev) => {
            const known = new Set(prev.map((message) => message.id));
            const fresh = data.messages.filter((message) => !known.has(message.id));
            return fresh.length > 0 ? [...prev, ...fresh] : prev;
          });
          latestIdRef.current = data.messages[data.messages.length - 1]?.id || latestIdRef.current;
          scrollToBottom();
          await markRead();
        }
      } catch (err) {
        if (err instanceof ApiError && err.code === "CHAT_DISABLED") {
          setChatEnabled(false);
        }
      } finally {
        pollBusyRef.current = false;
      }
    }, 4000);

    return () => window.clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, classroomId, chatEnabled]);

  // While closed, refresh the unread badge periodically (one tiny query).
  useEffect(() => {
    if (open || !classroomId) return;
    let active = true;

    const loadSummary = async () => {
      // Hidden tabs do not need unread polling; the next visible tick refreshes it.
      if (document.visibilityState !== "visible") return;
      try {
        const summary = await apiClient.getChatSummary(classroomId);
        if (active) {
          setChatEnabled(summary.chat_enabled);
          onUnreadChange(summary.unread_count);
        }
      } catch {
        // Ignore badge errors; the chat itself will report problems when opened.
      }
    };

    loadSummary();
    const interval = window.setInterval(loadSummary, 15000);
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [open, classroomId, onUnreadChange]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 80);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
      window.clearTimeout(focusTimer);
    };
  }, [open, onClose]);

  if (!open || !currentClassroom) return null;

  const loadOlder = async () => {
    if (!nextBefore || loadingOlder) return;
    const element = scrollRef.current;
    const previousHeight = element?.scrollHeight || 0;
    setLoadingOlder(true);
    try {
      const data = await apiClient.listChatMessages(classroomId, {
        before: nextBefore,
        limit: 50,
      });
      setMessages((prev) => {
        const known = new Set(prev.map((message) => message.id));
        return [...data.messages.filter((message) => !known.has(message.id)), ...prev];
      });
      setHasMore(data.has_more);
      setNextBefore(data.next_before);
      requestAnimationFrame(() => {
        if (element) element.scrollTop = element.scrollHeight - previousHeight;
      });
    } catch (err) {
      setError(getLocalizedApiError(err, lang, t.chat_error));
    } finally {
      setLoadingOlder(false);
    }
  };

  const sendMessage = async (event?: React.FormEvent) => {
    event?.preventDefault();
    const body = draft.trim();
    if (!body || sending || !chatEnabled) return;

    setSending(true);
    setError(null);
    try {
      const message = await apiClient.sendChatMessage(classroomId, body);
      setMessages((prev) => {
        if (prev.some((item) => item.id === message.id)) return prev;
        return [...prev, message];
      });
      latestIdRef.current = message.id;
      setDraft("");
      scrollToBottom();
      await markRead();
    } catch (err) {
      setError(getLocalizedApiError(err, lang, t.chat_error));
    } finally {
      setSending(false);
    }
  };

  const toggleChat = async () => {
    if (!canToggle || toggling) return;
    setToggling(true);
    setError(null);
    try {
      const result = await apiClient.setChatEnabled(classroomId, !chatEnabled);
      setChatEnabled(result.chat_enabled);
      await refreshClassrooms();
      if (result.chat_enabled) {
        setError(null);
      }
    } catch (err) {
      setError(getLocalizedApiError(err, lang, t.chat_error));
    } finally {
      setToggling(false);
    }
  };

  let lastDay = "";

  return (
    <div id="chat-drawer" className="fixed inset-0 z-[80]">
      <button
        type="button"
        aria-label={t.close}
        onClick={onClose}
        className="absolute inset-0 h-full w-full cursor-default bg-black/50 backdrop-blur-[2px]"
      />

      <aside
        className="absolute right-0 top-0 flex h-full w-full flex-col border-l-2 border-zinc-900 bg-white shadow-2xl dark:border-zinc-700 dark:bg-zinc-900 sm:w-[440px]"
        aria-label={t.chat_title}
      >
        <header className="flex items-start justify-between gap-3 border-b-2 border-zinc-900 bg-zinc-900 px-4 py-4 text-white dark:border-zinc-700 dark:bg-zinc-950">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-sm font-extrabold tracking-tight">
              <MessageSquare className="h-4 w-4 shrink-0" />
              <span className="truncate">{t.chat_title}</span>
            </h2>
            <p className="mt-1 truncate text-[11px] font-semibold text-zinc-300">
              {currentClassroom.name} · {members.length} {pluralMembers(members.length, lang)}
            </p>
          </div>
          <button
            id="chat-close-btn"
            type="button"
            onClick={onClose}
            className="shrink-0 p-1 text-zinc-400 hover:text-white"
            aria-label={t.close}
          >
            <X className="h-5 w-5" />
          </button>
        </header>

        {canToggle && (
          <div className="flex items-center justify-between gap-3 border-b border-zinc-200 bg-zinc-50 px-4 py-2.5 dark:border-zinc-800 dark:bg-zinc-800/60">
            <span className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-600 dark:text-zinc-300">
              {chatEnabled ? (
                <Check className="h-3.5 w-3.5 text-emerald-600" />
              ) : (
                <Lock className="h-3.5 w-3.5 text-amber-600" />
              )}
              {chatEnabled ? t.chat_enabled_label : t.chat_disabled_label}
            </span>
            <button
              id="chat-toggle-btn"
              type="button"
              onClick={toggleChat}
              disabled={toggling}
              className={`border px-2.5 py-1 text-[11px] font-bold transition-colors disabled:opacity-50 ${
                chatEnabled
                  ? "border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-100 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-700"
                  : "border-emerald-600 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300"
              }`}
            >
              {toggling ? t.saving : chatEnabled ? t.chat_disable : t.chat_enable}
            </button>
          </div>
        )}

        <section className="border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <div className="mb-2 flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
            <Users className="h-3.5 w-3.5" />
            {t.chat_members}
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {members.map((member) => (
              <div
                key={member.id}
                className="flex w-[74px] shrink-0 flex-col items-center gap-1.5"
                title={`${member.username} · ${member.role}`}
              >
                <Avatar username={member.username} url={member.avatar_url} size="sm" />
                <span className="w-full truncate text-center text-[10px] font-semibold text-zinc-600 dark:text-zinc-300">
                  {member.username}
                </span>
              </div>
            ))}
          </div>
        </section>

        <div
          ref={scrollRef}
          id="chat-messages"
          className="flex-1 space-y-2 overflow-y-auto bg-zinc-50/70 px-3 py-3 dark:bg-zinc-950/40"
        >
          {!chatEnabled ? (
            <div className="flex h-full min-h-[220px] flex-col items-center justify-center gap-3 px-8 text-center">
              <div className="flex h-12 w-12 items-center justify-center border-2 border-amber-500 bg-amber-50 dark:bg-amber-950/40">
                <Lock className="h-5 w-5 text-amber-700 dark:text-amber-300" />
              </div>
              <p className="text-xs font-extrabold text-zinc-700 dark:text-zinc-200">
                {t.chat_disabled_title}
              </p>
              <p className="max-w-[260px] text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                {t.chat_disabled_desc}
              </p>
            </div>
          ) : loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs font-semibold text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t.chat_loading}
            </div>
          ) : (
            <>
              {hasMore && (
                <div className="pb-2 text-center">
                  <button
                    type="button"
                    onClick={loadOlder}
                    disabled={loadingOlder}
                    className="text-[11px] font-bold text-zinc-600 underline decoration-zinc-300 underline-offset-2 hover:text-zinc-900 disabled:opacity-50 dark:text-zinc-300 dark:hover:text-white"
                  >
                    {loadingOlder ? t.saving : t.chat_load_earlier}
                  </button>
                </div>
              )}

              {messages.length === 0 ? (
                <div className="flex h-full min-h-[180px] flex-col items-center justify-center gap-2 px-6 text-center">
                  <MessageSquare className="h-8 w-8 text-zinc-300 dark:text-zinc-700" />
                  <p className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">
                    {t.chat_empty}
                  </p>
                </div>
              ) : (
                messages.map((message) => {
                  const mine = isMine(message);
                  const day = formatDay(message.created_at, lang);
                  const showDay = day !== lastDay;
                  lastDay = day;

                  return (
                    <React.Fragment key={message.id}>
                      {showDay && (
                        <div className="flex items-center gap-2 py-2">
                          <div className="h-px flex-1 bg-zinc-200 dark:bg-zinc-800" />
                          <span className="text-[10px] font-bold uppercase tracking-wide text-zinc-400 dark:text-zinc-500">
                            {day}
                          </span>
                          <div className="h-px flex-1 bg-zinc-200 dark:bg-zinc-800" />
                        </div>
                      )}
                      <div className={`flex gap-2 ${mine ? "justify-end" : "justify-start"}`}>
                        {!mine && (
                          <Avatar
                            username={message.sender_username}
                            url={message.sender_avatar_url}
                            size="xs"
                            className="mt-0.5"
                          />
                        )}
                        <div className={`max-w-[82%] ${mine ? "items-end" : "items-start"} flex flex-col`}>
                          {!mine && (
                            <span className="mb-1 pl-0.5 text-[10px] font-bold text-zinc-500 dark:text-zinc-400">
                              {message.sender_username}
                            </span>
                          )}
                          <div
                            className={`whitespace-pre-wrap break-words border-2 px-3 py-2 text-[12px] leading-relaxed ${
                              mine
                                ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                                : "border-zinc-200 bg-white text-zinc-800 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100"
                            }`}
                          >
                            {message.body}
                          </div>
                          <span
                            className={`mt-1 text-[10px] tabular-nums text-zinc-400 dark:text-zinc-500 ${
                              mine ? "pr-0.5" : "pl-0.5"
                            }`}
                          >
                            {formatTime(message.created_at, lang)}
                          </span>
                        </div>
                      </div>
                    </React.Fragment>
                  );
                })
              )}
            </>
          )}
        </div>

        {error && (
          <div className="mx-3 mb-2 flex items-start gap-2 border-2 border-red-600 bg-red-50 p-2.5 text-[11px] font-semibold text-red-800 dark:bg-red-950/40 dark:text-red-300">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {chatEnabled ? (
          <form
            onSubmit={sendMessage}
            className="border-t-2 border-zinc-900 bg-white p-3 dark:border-zinc-700 dark:bg-zinc-900"
          >
            <div className="flex items-end gap-2">
              <textarea
                ref={inputRef}
                id="chat-message-input"
                value={draft}
                onChange={(event) => {
                  setDraft(event.target.value);
                  if (error) setError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    sendMessage();
                  }
                }}
                rows={2}
                maxLength={2000}
                placeholder={t.chat_placeholder}
                className="max-h-28 min-h-[44px] flex-1 resize-none border-2 border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-900 placeholder-zinc-400 focus:border-zinc-900 focus:outline-none dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:focus:border-zinc-300"
              />
              <button
                id="chat-send-btn"
                type="submit"
                disabled={sending || !draft.trim()}
                className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center bg-zinc-900 text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                title={t.chat_send}
                aria-label={t.chat_send}
              >
                {sending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
              </button>
            </div>
            <p className="mt-1.5 text-right text-[10px] tabular-nums text-zinc-400 dark:text-zinc-500">
              {draft.length}/2000
            </p>
          </form>
        ) : null}
      </aside>
    </div>
  );
};
