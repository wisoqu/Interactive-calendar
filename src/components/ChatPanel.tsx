import React, { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowLeft,
  Ban,
  Bell,
  BellOff,
  Check,
  ChevronRight,
  Download,
  GripVertical,
  ImagePlus,
  Loader2,
  Lock,
  MessageSquare,
  MoreVertical,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  VolumeX,
  X,
} from "lucide-react";
import type {
  ChatMessage,
  ClassMember,
  DirectConversation,
  DirectMessage,
  ReactionCode,
  ReactionSummary,
} from "../types.ts";
import { apiClient, ApiError } from "../api/client.ts";
import { useAuth } from "../store/AuthContext.tsx";
import { useThemeLanguage, type Language } from "../store/ThemeLanguageContext.tsx";
import { localeFor } from "../i18n/languages.ts";
import { getLocalizedApiError } from "../utils/errorMessages.ts";
import { displayNameOf } from "../utils/displayName.ts";
import { isOnline } from "../utils/presence.ts";
import { mergeMessageWindow, optimisticReactions } from "../utils/reactions.ts";
import { imageFileFromTransfer, prepareImageDataUrl, remainingRetention } from "../utils/imageUpload.ts";
import {
  CHAT_WINDOW_STORAGE_KEY,
  clampChatWindowGeometry,
  defaultChatWindowGeometry,
  parseChatWindowGeometry,
} from "../utils/chatWindow.ts";
import { Avatar } from "./Avatar.tsx";
import { PresenceDot } from "./PresenceDot.tsx";
import { ReactionBar } from "./chat/ReactionBar.tsx";
import { ReadReceipt } from "./chat/ReadReceipt.tsx";

interface ChatPanelProps {
  open: boolean;
  onClose: () => void;
  onUnreadChange: (count: number) => void;
  focusPeerId?: string | null;
  onFocusConsumed?: () => void;
}

type ChatTab = "class" | "direct";

// Bounded in-memory window: polling an open chat for hours must not grow the
// message array without limit. Older pages remain reachable through `before`.
const MESSAGE_WINDOW = 400;

function formatTime(iso: string, lang: Language): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString(localeFor(lang), {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDay(iso: string, lang: Language): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(localeFor(lang), {
    day: "numeric",
    month: "long",
  });
}

type AnyMessage = ChatMessage | DirectMessage;

function formatConversationTime(iso: string, lang: Language): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return formatTime(iso, lang);
  return date.toLocaleDateString(localeFor(lang), {
    day: "numeric",
    month: "short",
  });
}

/**
 * Chat drawer with two scopes: the classroom group chat and private messages
 * between people who share a classroom. Both use short polling, not WebSockets,
 * to keep the Docker/Nginx deployment simple. All message bodies are rendered as
 * plain text by React, so they cannot inject markup.
 */
export const ChatPanel: React.FC<ChatPanelProps> = ({
  open,
  onClose,
  onUnreadChange,
  focusPeerId = null,
  onFocusConsumed,
}) => {
  const { currentClassroom, user, refreshClassrooms } = useAuth();
  const { lang, t } = useThemeLanguage();

  const [tab, setTab] = useState<ChatTab>("class");

  // Classroom chat
  const [classMessages, setClassMessages] = useState<ChatMessage[]>([]);
  const [members, setMembers] = useState<ClassMember[]>([]);
  const [chatEnabled, setChatEnabled] = useState(currentClassroom?.chat_enabled !== false);
  const [classLoading, setClassLoading] = useState(false);
  const [classLoadingOlder, setClassLoadingOlder] = useState(false);
  const [classSending, setClassSending] = useState(false);
  const [classHasMore, setClassHasMore] = useState(false);
  const [classNextBefore, setClassNextBefore] = useState<string | null>(null);
  const [classDraft, setClassDraft] = useState("");
  const [classPhoto, setClassPhoto] = useState<string | null>(null);
  const [classPhotoBusy, setClassPhotoBusy] = useState(false);
  const [classError, setClassError] = useState<string | null>(null);
  const [classWarning, setClassWarning] = useState<string | null>(null);

  // Direct messages
  const [conversations, setConversations] = useState<DirectConversation[]>([]);
  const [conversationsLoading, setConversationsLoading] = useState(false);
  const [activePeer, setActivePeer] = useState<DirectConversation | null>(null);
  const [dmMessages, setDmMessages] = useState<DirectMessage[]>([]);
  const [dmLoading, setDmLoading] = useState(false);
  const [dmLoadingOlder, setDmLoadingOlder] = useState(false);
  const [dmSending, setDmSending] = useState(false);
  const [dmHasMore, setDmHasMore] = useState(false);
  const [dmNextBefore, setDmNextBefore] = useState<string | null>(null);
  const [dmDraft, setDmDraft] = useState("");
  const [dmError, setDmError] = useState<string | null>(null);
  const [peerMenuOpen, setPeerMenuOpen] = useState(false);
  const [peerPrefBusy, setPeerPrefBusy] = useState(false);
  const [classMutedIds, setClassMutedIds] = useState<string[]>([]);
  const [classPrefsOpen, setClassPrefsOpen] = useState(false);
  const [classMuteBusyId, setClassMuteBusyId] = useState<string | null>(null);

  const [toggling, setToggling] = useState(false);
  const [unreadClass, setUnreadClass] = useState(0);
  const [unreadDirect, setUnreadDirect] = useState(0);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const classPhotoInputRef = useRef<HTMLInputElement | null>(null);
  const classPollBusyRef = useRef(false);
  const dmPollBusyRef = useRef(false);
  const classPollControllerRef = useRef<AbortController | null>(null);
  const dmPollControllerRef = useRef<AbortController | null>(null);
  const skipClassTrimRef = useRef(false);
  const skipDmTrimRef = useRef(false);
  const latestClassIdRef = useRef<string | null>(null);
  const latestDmIdRef = useRef<string | null>(null);
  const classPollTickRef = useRef(0);
  const dmPollTickRef = useRef(0);
  const reactionBusyRef = useRef<Set<string>>(new Set());

  const [isDesktop, setIsDesktop] = useState(() => window.innerWidth >= 640);
  const [geometry, setGeometry] = useState(() => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const stored = parseChatWindowGeometry(localStorage.getItem(CHAT_WINDOW_STORAGE_KEY));
    return clampChatWindowGeometry(stored || defaultChatWindowGeometry(viewport), viewport);
  });
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);

  const classroomId = currentClassroom?.id || "";
  const role = currentClassroom?.user_role || "member";
  const canToggle = role === "owner" || role === "admin";
  const isClassMessageMine = (message: ChatMessage) => message.sender_id === user?.id;
  const isDmMine = (message: DirectMessage) => message.sender_id === user?.id;

  const persistGeometry = (next: typeof geometry) => {
    setGeometry(next);
    try {
      localStorage.setItem(CHAT_WINDOW_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Private mode may reject writes; dragging still works this session.
    }
  };

  useEffect(() => {
    const handleResize = () => {
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      setIsDesktop(viewport.width >= 640);
      setGeometry((previous) => clampChatWindowGeometry(previous, viewport));
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);

  useEffect(() => {
    if (!dragging) return;
    const handleMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      setGeometry((previous) =>
        clampChatWindowGeometry(
          {
            ...previous,
            x: drag.originX + event.clientX - drag.startX,
            y: drag.originY + event.clientY - drag.startY,
          },
          viewport
        )
      );
    };
    const handleUp = () => {
      dragRef.current = null;
      setDragging(false);
      document.body.style.userSelect = "";
      setGeometry((previous) => {
        try {
          localStorage.setItem(CHAT_WINDOW_STORAGE_KEY, JSON.stringify(previous));
        } catch {
          // Ignore storage errors.
        }
        return previous;
      });
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };
  }, [dragging]);

  const startWindowDrag = (event: React.PointerEvent) => {
    if (!isDesktop || event.button !== 0) return;
    const target = event.target as HTMLElement;
    if (target.closest("button, input, textarea, select, a, [role='menuitem']")) return;
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: geometry.x,
      originY: geometry.y,
    };
    document.body.style.userSelect = "none";
    setDragging(true);
  };

  const finishWindowResize = () => {
    if (!isDesktop) return;
    const node = document.getElementById("chat-window");
    if (!node) return;
    const rect = node.getBoundingClientRect();
    persistGeometry(
      clampChatWindowGeometry(
        {
          x: Math.round(rect.left),
          y: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
        { width: window.innerWidth, height: window.innerHeight }
      )
    );
  };

  useEffect(() => {
    onUnreadChange(unreadClass + unreadDirect);
  }, [unreadClass, unreadDirect, onUnreadChange]);

  useEffect(() => {
    setChatEnabled(currentClassroom?.chat_enabled !== false);
  }, [currentClassroom?.id, currentClassroom?.chat_enabled]);

  // A closed drawer always reopens on the class tab.
  useEffect(() => {
    if (!open) {
      setTab("class");
      setActivePeer(null);
    }
    setPeerMenuOpen(false);
  }, [open]);

  const scrollToBottom = (behavior: ScrollBehavior = "smooth") => {
    requestAnimationFrame(() => {
      const element = scrollRef.current;
      if (element) element.scrollTo({ top: element.scrollHeight, behavior });
    });
  };

  const scrollToBottomIfNear = () => {
    const element = scrollRef.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    if (distance < 180) scrollToBottom();
  };

  const markClassRead = async () => {
    if (!classroomId) return;
    try {
      await apiClient.markChatRead(classroomId);
      setUnreadClass(0);
    } catch {
      // Read receipts are best-effort; a failed call must not break the chat.
    }
  };

  const refreshDirectUnread = async () => {
    try {
      const summary = await apiClient.getDirectSummary();
      setUnreadDirect(summary.unread_count);
    } catch {
      // The badge is best-effort.
    }
  };

  const markDirectRead = async (peerId: string) => {
    try {
      await apiClient.markDirectRead(peerId);
      setConversations((prev) =>
        prev.map((conversation) =>
          conversation.user_id === peerId ? { ...conversation, unread_count: 0 } : conversation
        )
      );
      await refreshDirectUnread();
    } catch {
      // Best-effort.
    }
  };

  const toggleReaction = async (
    scope: "class" | "direct",
    message: AnyMessage,
    code: ReactionCode
  ) => {
    if (!user) return;
    const busyKey = `${scope}:${message.id}`;
    if (reactionBusyRef.current.has(busyKey)) return;
    reactionBusyRef.current.add(busyKey);
    const previous = message.reactions || [];
    const next = optimisticReactions(previous, code, {
      id: user.id,
      display_name: user.display_name || user.username,
      avatar_url: user.avatar_url,
    });
    const apply = (reactions: ReactionSummary[]) => {
      if (scope === "class") {
        setClassMessages((prev) =>
          prev.map((item) => (item.id === message.id ? { ...item, reactions } : item))
        );
      } else {
        setDmMessages((prev) =>
          prev.map((item) => (item.id === message.id ? { ...item, reactions } : item))
        );
      }
    };
    apply(next);
    const mineBefore = previous.find((summary) => summary.me)?.reaction;
    try {
      const result =
        scope === "class"
          ? mineBefore === code
            ? await apiClient.clearChatReaction(classroomId, message.id)
            : await apiClient.setChatReaction(classroomId, message.id, code)
          : mineBefore === code
          ? await apiClient.clearDirectReaction(activePeer?.user_id || "", message.id)
          : await apiClient.setDirectReaction(activePeer?.user_id || "", message.id, code);
      apply(result.reactions);
    } catch (err) {
      apply(previous);
      const text = getLocalizedApiError(err, lang, t.chat_error);
      if (scope === "class") setClassError(text);
      else setDmError(text);
    } finally {
      reactionBusyRef.current.delete(busyKey);
    }
  };

  // Keep both chat buffers bounded. `loadOlder*` explicitly opts out once so a
  // deliberate history request is never dropped immediately after it loads.
  useEffect(() => {
    if (skipClassTrimRef.current) {
      skipClassTrimRef.current = false;
      return;
    }
    if (classMessages.length <= MESSAGE_WINDOW) return;
    const kept = classMessages.slice(-MESSAGE_WINDOW);
    setClassMessages(kept);
    setClassNextBefore(kept[0]?.id ?? null);
    setClassHasMore(true);
  }, [classMessages]);

  useEffect(() => {
    if (skipDmTrimRef.current) {
      skipDmTrimRef.current = false;
      return;
    }
    if (dmMessages.length <= MESSAGE_WINDOW) return;
    const kept = dmMessages.slice(-MESSAGE_WINDOW);
    setDmMessages(kept);
    setDmNextBefore(kept[0]?.id ?? null);
    setDmHasMore(true);
  }, [dmMessages]);

  // Keep the open DM header in sync with preference changes from the list.
  useEffect(() => {
    if (!activePeer) return;
    const match = conversations.find((item) => item.user_id === activePeer.user_id);
    if (!match) return;
    if (
      match.muted === activePeer.muted &&
      match.blocked === activePeer.blocked &&
      match.blocked_by_peer === activePeer.blocked_by_peer
    ) {
      return;
    }
    setActivePeer({
      ...activePeer,
      muted: match.muted,
      blocked: match.blocked,
      blocked_by_peer: match.blocked_by_peer,
    });
  }, [conversations, activePeer]);

  useEffect(() => {
    if (!open || !classroomId) return;
    let active = true;
    apiClient
      .getClassChatMutes(classroomId)
      .then((data) => {
        if (active) setClassMutedIds(data.muted_user_ids);
      })
      .catch(() => {
        // Mute preferences are best-effort; chat still works without them.
      });
    return () => {
      active = false;
    };
  }, [open, classroomId]);

  // Load classroom members and the latest page of the group chat.
  useEffect(() => {
    if (!open || !classroomId || tab !== "class") return;

    let active = true;
    const controller = new AbortController();
    setClassLoading(true);
    setClassError(null);
    setClassMessages([]);
    setClassHasMore(false);
    setClassNextBefore(null);
    latestClassIdRef.current = null;

    (async () => {
      try {
        const memberList = await apiClient.listMembers(classroomId, controller.signal);
        if (active) setMembers(memberList);
      } catch (err) {
        if (active && !(err instanceof DOMException && err.name === "AbortError")) {
          setClassError(getLocalizedApiError(err, lang, t.chat_error));
        }
      }

      try {
        const data = await apiClient.listChatMessages(classroomId, {
          limit: 50,
          signal: controller.signal,
        });
        if (!active) return;
        setClassMessages(data.messages);
        setClassHasMore(data.has_more);
        setClassNextBefore(data.next_before);
        setChatEnabled(data.chat_enabled);
        latestClassIdRef.current = data.messages[data.messages.length - 1]?.id || null;
        scrollToBottom("auto");
        await markClassRead();
      } catch (err) {
        if (!active) return;
        if (err instanceof ApiError && err.code === "CHAT_DISABLED") {
          setChatEnabled(false);
        } else if (!(err instanceof DOMException && err.name === "AbortError")) {
          setClassError(getLocalizedApiError(err, lang, t.chat_error));
        }
      } finally {
        if (active) setClassLoading(false);
      }
    })();

    return () => {
      active = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, classroomId, tab, lang]);

  // Poll the class chat only while its tab is visible.
  useEffect(() => {
    if (!open || !classroomId || tab !== "class" || !chatEnabled) return;

    const interval = window.setInterval(async () => {
      if (classPollBusyRef.current || document.visibilityState !== "visible") return;
      classPollBusyRef.current = true;
      const controller = new AbortController();
      classPollControllerRef.current = controller;
      try {
        // Every fifth tick refreshes the visible window so reactions and read
        // receipts on already-loaded messages are picked up too (an `after`
        // cursor alone would miss them forever).
        const fullRefresh = classPollTickRef.current++ % 5 === 4;
        const data = await apiClient.listChatMessages(classroomId, {
          after: fullRefresh ? undefined : latestClassIdRef.current || undefined,
          limit: 100,
          signal: controller.signal,
        });
        if (data.messages.length > 0) {
          setClassMessages((prev) => mergeMessageWindow(prev, data.messages));
          latestClassIdRef.current =
            data.messages[data.messages.length - 1]?.id || latestClassIdRef.current;
          if (!fullRefresh) {
            scrollToBottomIfNear();
            await markClassRead();
          }
        }
      } catch (err) {
        if (err instanceof ApiError && err.code === "CHAT_DISABLED") {
          setChatEnabled(false);
        }
      } finally {
        if (classPollControllerRef.current === controller) {
          classPollControllerRef.current = null;
          classPollBusyRef.current = false;
        }
      }
    }, 4000);

    return () => {
      window.clearInterval(interval);
      classPollControllerRef.current?.abort();
      classPollControllerRef.current = null;
      classPollBusyRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, classroomId, tab, chatEnabled]);

  // A Web Push notification carries the peer id. Open that exact thread as
  // soon as the contact list has loaded; otherwise the drawer would merely show
  // whichever conversation happened to be open before.
  useEffect(() => {
    if (!open || !focusPeerId) return;
    setTab("direct");
    const match = conversations.find((conversation) => conversation.user_id === focusPeerId);
    if (match) {
      setActivePeer(match);
      onFocusConsumed?.();
    }
  }, [open, focusPeerId, conversations, onFocusConsumed]);

  // Focus the composer when a direct thread is opened.
  useEffect(() => {
    if (!open || !activePeer) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 80);
    return () => window.clearTimeout(timer);
  }, [open, activePeer?.user_id]);

  // Load the contact list whenever the direct tab is shown without an open thread.
  useEffect(() => {
    if (!open || tab !== "direct" || activePeer) return;

    let active = true;
    const controller = new AbortController();
    setConversationsLoading(true);
    setDmError(null);

    const load = async (initial: boolean) => {
      try {
        const data = await apiClient.listDirectConversations(controller.signal);
        if (!active) return;
        setConversations(data.conversations);
        setUnreadDirect(data.unread_count);
      } catch (err) {
        if (active && initial && !(err instanceof DOMException && err.name === "AbortError")) {
          setDmError(getLocalizedApiError(err, lang, t.chat_direct_error));
        }
      } finally {
        if (active && initial) setConversationsLoading(false);
      }
    };

    load(true);
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") load(false);
    }, 10000);

    return () => {
      active = false;
      controller.abort();
      window.clearInterval(interval);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab, activePeer?.user_id, lang]);

  // Load a direct thread.
  useEffect(() => {
    if (!open || tab !== "direct" || !activePeer) return;

    let active = true;
    const controller = new AbortController();
    const peerId = activePeer.user_id;
    setDmLoading(true);
    setDmError(null);
    setDmMessages([]);
    setDmHasMore(false);
    setDmNextBefore(null);
    latestDmIdRef.current = null;

    (async () => {
      try {
        const data = await apiClient.listDirectMessages(peerId, {
          limit: 50,
          signal: controller.signal,
        });
        if (!active) return;
        setDmMessages(data.messages);
        setDmHasMore(data.has_more);
        setDmNextBefore(data.next_before);
        setActivePeer((prev) =>
          prev && prev.user_id === peerId
            ? {
                ...prev,
                username: data.peer.username,
                display_name: data.peer.display_name,
                avatar_url: data.peer.avatar_url,
              }
            : prev
        );
        latestDmIdRef.current = data.messages[data.messages.length - 1]?.id || null;
        scrollToBottom("auto");
        await markDirectRead(peerId);
      } catch (err) {
        if (active && !(err instanceof DOMException && err.name === "AbortError")) {
          setDmError(getLocalizedApiError(err, lang, t.chat_direct_error));
        }
      } finally {
        if (active) setDmLoading(false);
      }
    })();

    return () => {
      active = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab, activePeer?.user_id, lang]);

  // Poll the open direct thread.
  useEffect(() => {
    if (!open || tab !== "direct" || !activePeer) return;
    const peerId = activePeer.user_id;

    const interval = window.setInterval(async () => {
      if (dmPollBusyRef.current || document.visibilityState !== "visible") return;
      dmPollBusyRef.current = true;
      const controller = new AbortController();
      dmPollControllerRef.current = controller;
      try {
        const fullRefresh = dmPollTickRef.current++ % 5 === 4;
        const data = await apiClient.listDirectMessages(peerId, {
          after: fullRefresh ? undefined : latestDmIdRef.current || undefined,
          limit: 100,
          signal: controller.signal,
        });
        if (data.messages.length > 0) {
          setDmMessages((prev) => mergeMessageWindow(prev, data.messages));
          latestDmIdRef.current =
            data.messages[data.messages.length - 1]?.id || latestDmIdRef.current;
          if (!fullRefresh) {
            scrollToBottomIfNear();
            await markDirectRead(peerId);
          }
        }
        if (fullRefresh) {
          setActivePeer((prev) =>
            prev && prev.user_id === peerId
              ? {
                  ...prev,
                  last_seen_at: data.peer.last_seen_at ?? prev.last_seen_at,
                }
              : prev
          );
        }
      } catch {
        // Polling failures are silent; the open thread remains usable.
      } finally {
        if (dmPollControllerRef.current === controller) {
          dmPollControllerRef.current = null;
          dmPollBusyRef.current = false;
        }
      }
    }, 4000);

    return () => {
      window.clearInterval(interval);
      dmPollControllerRef.current?.abort();
      dmPollControllerRef.current = null;
      dmPollBusyRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, tab, activePeer?.user_id]);

  // Header badge summary: classroom unread when its tab is not open, plus all
  // direct messages. Hidden tabs skip the request entirely.
  useEffect(() => {
    if (!classroomId) return;
    let active = true;
    let controller = new AbortController();

    const loadSummary = async () => {
      if (document.visibilityState !== "visible") return;
      controller.abort();
      controller = new AbortController();
      try {
        const [summary, dm] = await Promise.all([
          apiClient.getChatSummary(classroomId, controller.signal),
          apiClient.getDirectSummary(controller.signal),
        ]);
        if (!active) return;
        if (!(open && tab === "class")) setUnreadClass(summary.unread_count);
        setUnreadDirect(dm.unread_count);
        setChatEnabled(summary.chat_enabled);
      } catch {
        // Ignore badge errors; the chat itself reports problems when opened.
      }
    };

    loadSummary();
    const interval = window.setInterval(loadSummary, 15000);
    return () => {
      active = false;
      window.clearInterval(interval);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [classroomId, open, tab]);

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

  const activeError = tab === "class" ? classError : dmError;

  const loadOlderClass = async () => {
    if (!classNextBefore || classLoadingOlder) return;
    const element = scrollRef.current;
    const previousHeight = element?.scrollHeight || 0;
    setClassLoadingOlder(true);
    try {
      const data = await apiClient.listChatMessages(classroomId, {
        before: classNextBefore,
        limit: 50,
      });
      skipClassTrimRef.current = true;
      setClassMessages((prev) => {
        const known = new Set(prev.map((message) => message.id));
        return [...data.messages.filter((message) => !known.has(message.id)), ...prev];
      });
      setClassHasMore(data.has_more);
      setClassNextBefore(data.next_before);
      requestAnimationFrame(() => {
        if (element) element.scrollTop = element.scrollHeight - previousHeight;
      });
    } catch (err) {
      setClassError(getLocalizedApiError(err, lang, t.chat_error));
    } finally {
      setClassLoadingOlder(false);
    }
  };

  const loadOlderDirect = async () => {
    if (!activePeer || !dmNextBefore || dmLoadingOlder) return;
    const element = scrollRef.current;
    const previousHeight = element?.scrollHeight || 0;
    setDmLoadingOlder(true);
    try {
      const data = await apiClient.listDirectMessages(activePeer.user_id, {
        before: dmNextBefore,
        limit: 50,
      });
      skipDmTrimRef.current = true;
      setDmMessages((prev) => {
        const known = new Set(prev.map((message) => message.id));
        return [...data.messages.filter((message) => !known.has(message.id)), ...prev];
      });
      setDmHasMore(data.has_more);
      setDmNextBefore(data.next_before);
      requestAnimationFrame(() => {
        if (element) element.scrollTop = element.scrollHeight - previousHeight;
      });
    } catch (err) {
      setDmError(getLocalizedApiError(err, lang, t.chat_direct_error));
    } finally {
      setDmLoadingOlder(false);
    }
  };

  const sendClassMessage = async (event?: React.FormEvent) => {
    event?.preventDefault();
    const body = classDraft.trim();
    if ((!body && !classPhoto) || classSending || classPhotoBusy || !chatEnabled) return;

    setClassSending(true);
    setClassError(null);
    setClassWarning(null);
    try {
      const message = await apiClient.sendChatMessage(classroomId, body, classPhoto);
      setClassMessages((prev) => {
        if (prev.some((item) => item.id === message.id)) return prev;
        return [...prev, message];
      });
      latestClassIdRef.current = message.id;
      if (message.profanity_filtered) {
        setClassWarning(
          t.chat_profanity_warning.replace(
            "{n}",
            String(message.profanity_filtered_count || 1)
          )
        );
      }
      setClassDraft("");
      setClassPhoto(null);
      scrollToBottom();
      await markClassRead();
    } catch (err) {
      setClassError(getLocalizedApiError(err, lang, t.chat_error));
    } finally {
      setClassSending(false);
    }
  };

  const applyClassPhoto = async (file: File) => {
    setClassError(null);
    setClassPhotoBusy(true);
    try {
      const prepared = await prepareImageDataUrl(file);
      setClassPhoto(prepared);
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      setClassError(message === "IMAGE_TOO_LARGE" ? t.chat_photo_too_large : t.chat_photo_too_large);
    } finally {
      setClassPhotoBusy(false);
    }
  };

  const handleClassPhotoFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) void applyClassPhoto(file);
  };

  const handleComposerPaste = (event: React.ClipboardEvent<HTMLFormElement>) => {
    const file = imageFileFromTransfer(event.clipboardData);
    if (!file) return;
    event.preventDefault();
    if (!classSending && !classPhotoBusy && chatEnabled) void applyClassPhoto(file);
  };

  const renderPhotoRetention = (message: ChatMessage) => {
    if (message.image_url) {
      const remaining = remainingRetention(message.image_expires_at, Date.now());
      if (remaining.expired) return null;
      const label =
        remaining.days > 0
          ? t.chat_photo_expires
              .replace("{days}", String(remaining.days))
              .replace("{hours}", String(remaining.hours))
          : t.chat_photo_expires_soon;
      return (
        <span className="mt-1 flex flex-wrap items-center gap-1.5 pl-1 text-[10px] font-semibold text-zinc-600 dark:text-zinc-300">
          <span>{label}</span>
          <a
            href={`${message.image_url}?download=1`}
            download
            className="inline-flex items-center gap-0.5 rounded-full border border-zinc-300/40 bg-zinc-100 px-1.5 py-0.5 font-bold text-zinc-700 transition hover:bg-zinc-100 dark:bg-zinc-900/40 dark:text-zinc-200"
            title={t.chat_photo_download}
          >
            <Download className="h-2.5 w-2.5" />
            {t.chat_photo_download}
          </a>
        </span>
      );
    }
    if (message.image_expired) {
      return (
        <span className="mt-1 block pl-1 text-[10px] font-semibold text-zinc-400 dark:text-zinc-500">
          {t.chat_photo_expired}
        </span>
      );
    }
    return null;
  };

  const sendDirectMessage = async (event?: React.FormEvent) => {
    event?.preventDefault();
    const body = dmDraft.trim();
    if (!body || dmSending || !activePeer) return;
    if (activePeer.blocked || activePeer.blocked_by_peer) {
      setDmError(t.chat_blocked_composer);
      return;
    }

    setDmSending(true);
    setDmError(null);
    try {
      const message = await apiClient.sendDirectMessage(activePeer.user_id, body);
      setDmMessages((prev) => {
        if (prev.some((item) => item.id === message.id)) return prev;
        return [...prev, message];
      });
      latestDmIdRef.current = message.id;
      setDmDraft("");
      scrollToBottom();
      setConversations((prev) => {
        const rest = prev.filter((conversation) => conversation.user_id !== activePeer.user_id);
        const current =
          prev.find((conversation) => conversation.user_id === activePeer.user_id) || activePeer;
        return [
          {
            ...current,
            last_message: { body: message.body, created_at: message.created_at, mine: true },
            unread_count: 0,
          },
          ...rest,
        ];
      });
    } catch (err) {
      setDmError(getLocalizedApiError(err, lang, t.chat_direct_error));
    } finally {
      setDmSending(false);
    }
  };

  const toggleChat = async () => {
    if (!canToggle || toggling) return;
    setToggling(true);
    setClassError(null);
    try {
      const result = await apiClient.setChatEnabled(classroomId, !chatEnabled);
      setChatEnabled(result.chat_enabled);
      await refreshClassrooms();
    } catch (err) {
      setClassError(getLocalizedApiError(err, lang, t.chat_error));
    } finally {
      setToggling(false);
    }
  };

  const openDirect = (peer: DirectConversation) => {
    setActivePeer(peer);
    setTab("direct");
    setDmDraft("");
    setDmError(null);
    setPeerMenuOpen(false);
    if (peer.unread_count > 0) {
      setUnreadDirect((current) => Math.max(0, current - peer.unread_count));
    }
  };

  const openDirectForMember = (member: ClassMember) => {
    const existing = conversations.find((conversation) => conversation.user_id === member.user_id);
    openDirect(
      existing || {
        user_id: member.user_id,
        username: member.username,
        display_name: member.display_name,
        avatar_url: member.avatar_url,
        last_message: null,
        unread_count: 0,
      }
    );
  };

  const closeDirect = () => {
    setActivePeer(null);
    setDmMessages([]);
    setDmDraft("");
    setDmError(null);
    setPeerMenuOpen(false);
  };

  const updateDirectPreference = async (patch: { muted?: boolean; blocked?: boolean }) => {
    if (!activePeer || peerPrefBusy) return;
    setPeerPrefBusy(true);
    setDmError(null);
    try {
      const result = await apiClient.setDirectPreferences(activePeer.user_id, patch);
      const updated: DirectConversation = {
        ...activePeer,
        muted: result.muted,
        blocked: result.blocked,
        blocked_by_peer: result.blocked_by_peer,
        unread_count: result.muted || result.blocked || result.blocked_by_peer ? 0 : activePeer.unread_count,
      };
      setActivePeer(updated);
      setConversations((prev) =>
        prev.map((conversation) =>
          conversation.user_id === updated.user_id
            ? {
                ...conversation,
                muted: updated.muted,
                blocked: updated.blocked,
                blocked_by_peer: updated.blocked_by_peer,
                unread_count: updated.unread_count,
              }
            : conversation
        )
      );
      await refreshDirectUnread();
    } catch (err) {
      setDmError(getLocalizedApiError(err, lang, t.error_generic));
    } finally {
      setPeerPrefBusy(false);
    }
  };

  const toggleClassMute = async (memberUserId: string) => {
    if (!classroomId || classMuteBusyId) return;
    const muted = !classMutedIds.includes(memberUserId);
    setClassMuteBusyId(memberUserId);
    try {
      await apiClient.setClassChatMute(classroomId, memberUserId, muted);
      setClassMutedIds((prev) =>
        muted ? Array.from(new Set([...prev, memberUserId])) : prev.filter((id) => id !== memberUserId)
      );
      try {
        const summary = await apiClient.getChatSummary(classroomId);
        setUnreadClass(summary.unread_count);
      } catch {
        // The next poll will refresh the badge.
      }
    } catch (err) {
      setClassError(getLocalizedApiError(err, lang, t.error_generic));
    } finally {
      setClassMuteBusyId(null);
    }
  };

  const peerBlocked = Boolean(activePeer?.blocked || activePeer?.blocked_by_peer);
  const onlineCount = members.filter((member) => isOnline(member.last_seen_at)).length;

  let lastDay = "";

  const renderDay = (iso: string) => {
    const day = formatDay(iso, lang);
    if (day === lastDay) return null;
    lastDay = day;
    return (
      <div className="flex items-center gap-3 py-2">
        <div className="h-px flex-1 bg-zinc-200/80 dark:bg-zinc-700/70" />
        <span className="rounded-full bg-white/70 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-zinc-400 dark:bg-zinc-800/70 dark:text-zinc-500">
          {day}
        </span>
        <div className="h-px flex-1 bg-zinc-200/80 dark:bg-zinc-700/70" />
      </div>
    );
  };

  const renderEmptyState = (title: string, description: string) => (
    <div className="flex h-full min-h-[220px] flex-col items-center justify-center gap-3 px-8 text-center">
      <div className="flex h-14 w-14 items-center justify-center rounded-3xl bg-white/80 shadow-sm ring-1 ring-zinc-200/80 dark:bg-zinc-800/80 dark:ring-zinc-700">
        <MessageSquare className="h-6 w-6 text-zinc-400 dark:text-zinc-500" />
      </div>
      <p className="text-xs font-extrabold text-zinc-700 dark:text-zinc-200">{title}</p>
      <p className="max-w-[260px] text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
        {description}
      </p>
    </div>
  );

  return (
    <div id="chat-drawer" className="fixed inset-0 z-[80]">
      <button
        type="button"
        aria-label={t.close}
        onClick={onClose}
        className="absolute inset-0 h-full w-full cursor-default bg-zinc-950/45 backdrop-blur-sm"
      />

      <aside
        id="chat-window"
        onPointerUp={finishWindowResize}
        style={
          isDesktop
            ? {
                left: geometry.x,
                top: geometry.y,
                right: "auto",
                bottom: "auto",
                width: geometry.width,
                height: geometry.height,
                resize: dragging ? "none" : "both",
              }
            : undefined
        }
        className={`absolute flex flex-col overflow-hidden bg-white/90 shadow-[0_0_80px_-20px_rgba(24,24,27,0.6)] backdrop-blur-2xl dark:bg-zinc-900/90 ${
          isDesktop
            ? "rounded-[30px] border border-white/60 dark:border-zinc-700/70"
            : "chat-mobile-height right-0 top-0 w-full"
        }`}
        aria-label={t.chat_title}
      >
        <header
          onPointerDown={startWindowDrag}
          className={`bg-gradient-to-br from-zinc-900 via-zinc-900 to-zinc-800 px-4 pb-3 pt-[calc(1rem+env(safe-area-inset-top))] text-white dark:from-zinc-950 dark:via-zinc-950 dark:to-zinc-900 sm:pb-4 sm:pt-4 ${
            isDesktop ? "cursor-move touch-none select-none" : ""
          }`}
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 text-sm font-extrabold tracking-tight">
                {isDesktop && <GripVertical className="h-4 w-4 shrink-0 text-zinc-500" aria-hidden="true" />}
                <MessageSquare className="h-4 w-4 shrink-0" />
                <span className="truncate">{t.chat_title}</span>
              </h2>
              <p className="mt-1 truncate text-[11px] font-semibold text-zinc-300">
                {activePeer && tab === "direct"
                  ? `${displayNameOf(activePeer)} · ${t.chat_tab_direct.toLowerCase()}`
                  : `${currentClassroom.name} · ${t.online_count.replace(
                      "{n}",
                      String(onlineCount)
                    )}`}
              </p>
            </div>
            <button
              id="chat-close-btn"
              type="button"
              onClick={onClose}
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
              aria-label={t.close}
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          <div className="mt-3 flex gap-1 rounded-2xl bg-white/10 p-1 ring-1 ring-white/10">
            <button
              id="chat-tab-class"
              type="button"
              onClick={() => {
                setTab("class");
                setActivePeer(null);
              }}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[11px] font-bold transition ${
                tab === "class"
                  ? "bg-white text-zinc-900 shadow-sm"
                  : "text-zinc-300 hover:bg-white/10 hover:text-white"
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              {t.chat_tab_class}
              {unreadClass > 0 && tab !== "class" && (
                <span className="rounded-full bg-red-500 px-1.5 text-[9px] font-extrabold text-white">
                  {unreadClass > 99 ? "99+" : unreadClass}
                </span>
              )}
            </button>
            <button
              id="chat-tab-direct"
              type="button"
              onClick={() => setTab("direct")}
              className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-[11px] font-bold transition ${
                tab === "direct"
                  ? "bg-white text-zinc-900 shadow-sm"
                  : "text-zinc-300 hover:bg-white/10 hover:text-white"
              }`}
            >
              <MessageSquare className="h-3.5 w-3.5" />
              {t.chat_tab_direct}
              {unreadDirect > 0 && tab !== "direct" && (
                <span className="rounded-full bg-red-500 px-1.5 text-[9px] font-extrabold text-white">
                  {unreadDirect > 99 ? "99+" : unreadDirect}
                </span>
              )}
            </button>
          </div>
        </header>

        {tab === "class" && canToggle && (
          <div className="flex items-center justify-between gap-3 border-b border-zinc-200/70 bg-white/50 px-4 py-2.5 backdrop-blur-sm dark:border-zinc-800/80 dark:bg-zinc-800/30">
            <span className="flex items-center gap-1.5 text-[11px] font-bold text-zinc-600 dark:text-zinc-300">
              {chatEnabled ? (
                <Check className="h-3.5 w-3.5 text-emerald-600" />
              ) : (
                <Lock className="h-3.5 w-3.5 text-zinc-500" />
              )}
              {chatEnabled ? t.chat_enabled_label : t.chat_disabled_label}
            </span>
            <button
              id="chat-toggle-btn"
              type="button"
              onClick={toggleChat}
              disabled={toggling}
              className={`rounded-full border px-3 py-1 text-[11px] font-bold transition-colors disabled:opacity-50 ${
                chatEnabled
                  ? "border-zinc-200 bg-white/80 text-zinc-700 hover:bg-white dark:border-zinc-600 dark:bg-zinc-900/70 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  : "border-emerald-600/40 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-300"
              }`}
            >
              {toggling ? t.saving : chatEnabled ? t.chat_disable : t.chat_enable}
            </button>
          </div>
        )}

        {tab === "class" && (
          <section className="border-b border-zinc-200/70 px-4 py-3 dark:border-zinc-800/80">
            <div className="mb-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                <Users className="h-3.5 w-3.5" />
                {t.chat_members}
              </div>
              <button
                id="chat-class-prefs-btn"
                type="button"
                onClick={() => setClassPrefsOpen((value) => !value)}
                aria-expanded={classPrefsOpen}
                aria-controls="chat-class-prefs-panel"
                className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[10px] font-bold transition ${
                  classPrefsOpen
                    ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                    : "border-zinc-200 bg-white/70 text-zinc-600 hover:bg-white dark:border-zinc-700 dark:bg-zinc-800/70 dark:text-zinc-300"
                }`}
                title={t.chat_prefs}
              >
                <SlidersHorizontal className="h-3 w-3" />
                {t.chat_prefs}
              </button>
            </div>
            <div className="flex gap-2 overflow-x-auto pb-1">
              {members.map((member) => (
                <button
                  key={member.id}
                  type="button"
                  disabled={member.user_id === user?.id}
                  onClick={() => openDirectForMember(member)}
                  className="group flex w-[74px] shrink-0 flex-col items-center gap-1.5 rounded-2xl px-1 py-1 transition hover:bg-zinc-900/5 disabled:cursor-default disabled:opacity-60 dark:hover:bg-white/5"
                  title={
                    member.user_id === user?.id
                      ? `${displayNameOf(member)} · ${t.chat_you}`
                      : `${displayNameOf(member)} · ${t.chat_direct_start}`
                  }
                >
                  <span className="relative">
                    <Avatar
                      username={displayNameOf(member)}
                      url={member.avatar_url}
                      size="sm"
                      className="rounded-full ring-2 ring-white/80 transition group-hover:ring-zinc-900/10 dark:ring-zinc-800"
                    />
                    <PresenceDot
                      lastSeenAt={member.last_seen_at}
                      className="absolute -bottom-0.5 -end-0.5"
                    />
                  </span>
                  <span className="w-full truncate text-center text-[10px] font-semibold text-zinc-600 dark:text-zinc-300">
                    {displayNameOf(member)}
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}

        {tab === "class" && classPrefsOpen && (
          <section
            id="chat-class-prefs-panel"
            className="max-h-56 overflow-y-auto border-b border-zinc-200/70 bg-zinc-50/80 px-4 py-3 dark:border-zinc-800/80 dark:bg-zinc-950/40"
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className="text-[11px] font-extrabold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                {t.chat_prefs}
              </p>
              <button
                type="button"
                onClick={() => setClassPrefsOpen(false)}
                className="rounded-full p-1 text-zinc-400 transition hover:bg-zinc-900/5 hover:text-zinc-700 dark:hover:bg-white/10 dark:hover:text-zinc-200"
                aria-label={t.close}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <p className="mb-3 text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              {t.chat_mute_hint}
            </p>
            <div className="space-y-1">
              {members
                .filter((member) => member.user_id !== user?.id)
                .map((member) => {
                  const muted = classMutedIds.includes(member.user_id);
                  return (
                    <div
                      key={member.id}
                      className="flex items-center gap-2 rounded-xl px-1.5 py-1.5 transition hover:bg-white dark:hover:bg-zinc-800/70"
                    >
                      <Avatar
                        username={displayNameOf(member)}
                        url={member.avatar_url}
                        size="xs"
                        className="rounded-full"
                      />
                      <span className="min-w-0 flex-1 truncate text-[11px] font-bold text-zinc-800 dark:text-zinc-100">
                        {displayNameOf(member)}
                      </span>
                      <button
                        type="button"
                        id={`chat-class-mute-${member.user_id}`}
                        onClick={() => toggleClassMute(member.user_id)}
                        disabled={classMuteBusyId !== null}
                        aria-pressed={muted}
                        title={muted ? t.chat_unmute : t.chat_mute}
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[10px] font-bold transition disabled:opacity-50 ${
                          muted
                            ? "border-zinc-300/40 bg-zinc-100 text-zinc-700 dark:bg-zinc-900/40 dark:text-zinc-300"
                            : "border-zinc-200 bg-white/80 text-zinc-600 hover:bg-white dark:border-zinc-700 dark:bg-zinc-800/70 dark:text-zinc-300"
                        }`}
                      >
                        {muted ? <BellOff className="h-3 w-3" /> : <Bell className="h-3 w-3" />}
                        {muted ? t.chat_muted : t.chat_mute}
                      </button>
                    </div>
                  );
                })}
            </div>
          </section>
        )}

        {tab === "direct" && !activePeer && (
          <div className="border-b border-zinc-200/70 px-4 py-3 dark:border-zinc-800/80">
            <div className="flex items-center gap-1.5 text-[11px] font-extrabold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              <MessageSquare className="h-3.5 w-3.5" />
              {t.chat_direct_title}
            </div>
            <p className="mt-1 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              {t.chat_direct_desc}
            </p>
          </div>
        )}

        {tab === "direct" && activePeer && (
          <div className="flex items-center gap-2 border-b border-zinc-200/70 px-3 py-2.5 dark:border-zinc-800/80">
            <button
              id="dm-back-btn"
              type="button"
              onClick={closeDirect}
              className="rounded-full p-1.5 text-zinc-500 transition hover:bg-zinc-900/5 hover:text-zinc-900 dark:hover:bg-white/10 dark:hover:text-zinc-100"
              aria-label={t.chat_direct_back}
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <span className="relative">
              <Avatar
                username={displayNameOf(activePeer)}
                url={activePeer.avatar_url}
                size="xs"
                className="rounded-full"
              />
              <PresenceDot
                lastSeenAt={activePeer.last_seen_at}
                className="absolute -bottom-0.5 -end-0.5"
              />
            </span>
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 truncate text-xs font-extrabold text-zinc-900 dark:text-zinc-100">
                <span className="truncate">{displayNameOf(activePeer)}</span>
                {activePeer.muted && <VolumeX className="h-3 w-3 shrink-0 text-zinc-500" />}
                {activePeer.blocked && <Ban className="h-3 w-3 shrink-0 text-red-600" />}
              </p>
              <p className="text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
                {activePeer.blocked
                  ? t.chat_blocked
                  : activePeer.blocked_by_peer
                  ? t.chat_blocked_by_peer
                  : activePeer.muted
                  ? t.chat_muted
                  : ""}
                {!activePeer.blocked &&
                  !activePeer.blocked_by_peer &&
                  !activePeer.muted && (
                    <PresenceDot
                      lastSeenAt={activePeer.last_seen_at}
                      withLabel
                    />
                  )}
              </p>
            </div>
            <div className="relative ms-auto shrink-0">
              <button
                id="dm-prefs-btn"
                type="button"
                onClick={() => setPeerMenuOpen((value) => !value)}
                aria-expanded={peerMenuOpen}
                aria-controls="dm-prefs-menu"
                className="rounded-full p-1.5 text-zinc-500 transition hover:bg-zinc-900/5 hover:text-zinc-900 dark:hover:bg-white/10 dark:hover:text-zinc-100"
                title={t.chat_prefs}
                aria-label={t.chat_prefs}
              >
                <MoreVertical className="h-4 w-4" />
              </button>
              {peerMenuOpen && (
                <>
                  <button
                    type="button"
                    aria-label={t.close}
                    onClick={() => setPeerMenuOpen(false)}
                    className="fixed inset-0 z-10 cursor-default"
                  />
                  <div
                    id="dm-prefs-menu"
                    className="absolute end-0 top-full z-20 mt-1 w-60 overflow-hidden rounded-2xl border border-zinc-200 bg-white p-1.5 shadow-xl dark:border-zinc-700 dark:bg-zinc-900"
                  >
                    <button
                      type="button"
                      id="dm-mute-btn"
                      onClick={() => updateDirectPreference({ muted: !activePeer.muted })}
                      disabled={peerPrefBusy}
                      className="flex w-full items-start gap-2 rounded-xl px-2.5 py-2 text-start transition hover:bg-zinc-100 disabled:opacity-50 dark:hover:bg-zinc-800"
                    >
                      {activePeer.muted ? (
                        <Bell className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500" />
                      ) : (
                        <BellOff className="mt-0.5 h-4 w-4 shrink-0 text-zinc-500" />
                      )}
                      <span className="min-w-0">
                        <span className="block text-[11px] font-extrabold text-zinc-900 dark:text-zinc-100">
                          {activePeer.muted ? t.chat_unmute : t.chat_mute}
                        </span>
                        <span className="mt-0.5 block text-[10px] leading-snug text-zinc-500 dark:text-zinc-400">
                          {t.chat_mute_hint}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      id="dm-block-btn"
                      onClick={() => updateDirectPreference({ blocked: !activePeer.blocked })}
                      disabled={peerPrefBusy}
                      className="flex w-full items-start gap-2 rounded-xl px-2.5 py-2 text-start transition hover:bg-red-50 disabled:opacity-50 dark:hover:bg-red-950/40"
                    >
                      {activePeer.blocked ? (
                        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                      ) : (
                        <Ban className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                      )}
                      <span className="min-w-0">
                        <span className="block text-[11px] font-extrabold text-zinc-900 dark:text-zinc-100">
                          {activePeer.blocked ? t.chat_unblock : t.chat_block}
                        </span>
                        <span className="mt-0.5 block text-[10px] leading-snug text-zinc-500 dark:text-zinc-400">
                          {t.chat_block_hint}
                        </span>
                      </span>
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        <div
          ref={scrollRef}
          id="chat-messages"
          className="flex-1 overflow-y-auto bg-zinc-50/50 px-3 py-3 dark:bg-zinc-950/30"
        >
          {tab === "class" ? (
            !chatEnabled ? (
              <div className="flex h-full min-h-[220px] flex-col items-center justify-center gap-3 px-8 text-center">
                <div className="flex h-14 w-14 items-center justify-center rounded-3xl bg-zinc-100 ring-1 ring-zinc-300/30 dark:bg-zinc-900/40">
                  <Lock className="h-6 w-6 text-zinc-600 dark:text-zinc-300" />
                </div>
                <p className="text-xs font-extrabold text-zinc-700 dark:text-zinc-200">
                  {t.chat_disabled_title}
                </p>
                <p className="max-w-[260px] text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {t.chat_disabled_desc}
                </p>
              </div>
            ) : classLoading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-xs font-semibold text-zinc-500">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t.chat_loading}
              </div>
            ) : (
              <>
                {classHasMore && (
                  <div className="pb-2 text-center">
                    <button
                      type="button"
                      onClick={loadOlderClass}
                      disabled={classLoadingOlder}
                      className="rounded-full bg-white/70 px-3 py-1 text-[11px] font-bold text-zinc-600 shadow-sm ring-1 ring-zinc-200 transition hover:bg-white disabled:opacity-50 dark:bg-zinc-800/70 dark:text-zinc-300 dark:ring-zinc-700"
                    >
                      {classLoadingOlder ? t.saving : t.chat_load_earlier}
                    </button>
                  </div>
                )}

                {classMessages.length === 0
                  ? renderEmptyState(t.chat_empty, t.chat_empty_desc)
                  : classMessages.map((message) => {
                      const mine = isClassMessageMine(message);
                      return (
                        <React.Fragment key={message.id}>
                          {renderDay(message.created_at)}
                          <div
                          className={`group mb-1.5 flex gap-2 ${
                            mine ? "justify-end" : "justify-start"
                          }`}
                        >
                            {!mine && (
                              <Avatar
                                username={displayNameOf({
                                  username: message.sender_username,
                                  display_name: message.sender_display_name,
                                })}
                                url={message.sender_avatar_url}
                                size="xs"
                                className="mt-0.5 rounded-full"
                              />
                            )}
                            <div
                              className={`flex max-w-[82%] flex-col ${mine ? "items-end" : "items-start"}`}
                            >
                              {!mine && (
                                <span className="mb-1 pl-1 text-[10px] font-bold text-zinc-500 dark:text-zinc-400">
                                  {displayNameOf({
                                    username: message.sender_username,
                                    display_name: message.sender_display_name,
                                  })}
                                </span>
                              )}
                              <div
                                className={`break-words shadow-sm ${
                                  message.image_url || message.image_expired ? "p-1.5" : "whitespace-pre-wrap px-3.5 py-2 text-[12px] leading-relaxed"
                                } ${
                                  mine
                                    ? "rounded-2xl rounded-br-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                                    : "rounded-2xl rounded-bl-md border border-zinc-200/80 bg-white/90 text-zinc-800 dark:border-zinc-700 dark:bg-zinc-800/90 dark:text-zinc-100"
                                }`}
                              >
                                {message.image_url && (
                                  <a
                                    href={message.image_url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="block overflow-hidden rounded-xl bg-black/10"
                                  >
                                    <img
                                      src={message.image_url}
                                      alt={t.chat_attach_photo}
                                      width={message.image_width || undefined}
                                      height={message.image_height || undefined}
                                      loading="lazy"
                                      className="max-h-64 w-full object-contain"
                                    />
                                  </a>
                                )}
                                {message.body && (
                                  <div
                                    dir="auto"
                                    className={`whitespace-pre-wrap px-2 py-1.5 text-[12px] leading-relaxed ${
                                      message.image_url ? "" : "px-0 py-0"
                                    }`}
                                  >
                                    {message.body}
                                  </div>
                                )}
                                {!message.image_url && message.image_expired && (
                                  <div className="px-2 py-1.5 text-[11px] font-semibold opacity-75">
                                    {t.chat_photo_expired}
                                  </div>
                                )}
                              </div>
                              {renderPhotoRetention(message)}
                              <ReactionBar
                                reactions={message.reactions}
                                mine={mine}
                                onToggle={(code) => toggleReaction("class", message, code)}
                                t={t}
                              />
                              <div
                                className={`mt-0.5 flex items-center gap-1.5 ${mine ? "pr-1" : "pl-1"}`}
                              >
                                <span className="text-[10px] tabular-nums text-zinc-400 dark:text-zinc-500">
                                  {formatTime(message.created_at, lang)}
                                </span>
                                {mine && (
                                  <ReadReceipt
                                    readBy={message.read_by}
                                    total={Math.max(1, members.length - 1)}
                                    createdAt={message.created_at}
                                    lang={lang}
                                    t={t}
                                  />
                                )}
                              </div>
                            </div>
                          </div>
                        </React.Fragment>
                      );
                    })}
              </>
            )
          ) : !activePeer ? (
            conversationsLoading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-xs font-semibold text-zinc-500">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t.chat_loading}
              </div>
            ) : conversations.length === 0 ? (
              renderEmptyState(t.chat_direct_empty_title, t.chat_direct_empty_desc)
            ) : (
              <div className="space-y-1">
                {conversations.map((conversation) => (
                  <button
                    key={conversation.user_id}
                    id={`dm-conversation-${conversation.user_id}`}
                    type="button"
                    onClick={() => openDirect(conversation)}
                    className="flex w-full items-center gap-3 rounded-2xl px-2.5 py-2.5 text-left transition hover:bg-white/80 dark:hover:bg-zinc-800/70"
                  >
                    <span className="relative">
                      <Avatar
                        username={displayNameOf(conversation)}
                        url={conversation.avatar_url}
                        size="md"
                        className="rounded-full"
                      />
                      <PresenceDot
                        lastSeenAt={conversation.last_seen_at}
                        className="absolute -bottom-0.5 -end-0.5"
                      />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="flex min-w-0 items-center gap-1 truncate text-xs font-extrabold text-zinc-900 dark:text-zinc-100">
                          <span className="truncate">{displayNameOf(conversation)}</span>
                          {conversation.muted && (
                            <VolumeX className="h-3 w-3 shrink-0 text-zinc-500" aria-label={t.chat_muted} />
                          )}
                          {conversation.blocked && (
                            <Ban className="h-3 w-3 shrink-0 text-red-600" aria-label={t.chat_blocked} />
                          )}
                        </span>
                        {conversation.last_message && (
                          <span className="shrink-0 text-[10px] tabular-nums text-zinc-400 dark:text-zinc-500">
                            {formatConversationTime(conversation.last_message.created_at, lang)}
                          </span>
                        )}
                      </span>
                      <span className="mt-0.5 flex items-center justify-between gap-2">
                        <span
                          className={`min-w-0 flex-1 truncate text-[11px] ${
                            conversation.unread_count > 0
                              ? "font-bold text-zinc-800 dark:text-zinc-100"
                              : "text-zinc-500 dark:text-zinc-400"
                          }`}
                        >
                          {conversation.last_message
                            ? `${
                                conversation.last_message.mine ? `${t.chat_direct_you}: ` : ""
                              }${conversation.last_message.body}`
                            : t.chat_direct_start}
                        </span>
                        {conversation.unread_count > 0 ? (
                          <span className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-red-600 px-1 text-[9px] font-extrabold text-white">
                            {conversation.unread_count > 99 ? "99+" : conversation.unread_count}
                          </span>
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-zinc-300 dark:text-zinc-600" />
                        )}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            )
          ) : dmLoading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs font-semibold text-zinc-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              {t.chat_loading}
            </div>
          ) : (
            <>
              {dmHasMore && (
                <div className="pb-2 text-center">
                  <button
                    type="button"
                    onClick={loadOlderDirect}
                    disabled={dmLoadingOlder}
                    className="rounded-full bg-white/70 px-3 py-1 text-[11px] font-bold text-zinc-600 shadow-sm ring-1 ring-zinc-200 transition hover:bg-white disabled:opacity-50 dark:bg-zinc-800/70 dark:text-zinc-300 dark:ring-zinc-700"
                  >
                    {dmLoadingOlder ? t.saving : t.chat_load_earlier}
                  </button>
                </div>
              )}

              {dmMessages.length === 0
                ? renderEmptyState(t.chat_direct_empty_title, t.chat_direct_no_messages)
                : dmMessages.map((message) => {
                    const mine = isDmMine(message);
                    return (
                      <React.Fragment key={message.id}>
                        {renderDay(message.created_at)}
                        <div
                          className={`group mb-1.5 flex gap-2 ${
                            mine ? "justify-end" : "justify-start"
                          }`}
                        >
                          {!mine && (
                            <Avatar
                              username={displayNameOf({
                                username: message.sender_username,
                                display_name: message.sender_display_name,
                              })}
                              url={message.sender_avatar_url}
                              size="xs"
                              className="mt-0.5 rounded-full"
                            />
                          )}
                          <div
                            className={`flex max-w-[82%] flex-col ${mine ? "items-end" : "items-start"}`}
                          >
                            {!mine && (
                              <span className="mb-1 pl-1 text-[10px] font-bold text-zinc-500 dark:text-zinc-400">
                                {displayNameOf({
                                  username: message.sender_username,
                                  display_name: message.sender_display_name,
                                })}
                              </span>
                            )}
                            <div
                              dir="auto"
                              className={`whitespace-pre-wrap break-words px-3.5 py-2 text-[12px] leading-relaxed shadow-sm ${
                                mine
                                  ? "rounded-2xl rounded-br-md bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                                  : "rounded-2xl rounded-bl-md border border-zinc-200/80 bg-white/90 text-zinc-800 dark:border-zinc-700 dark:bg-zinc-800/90 dark:text-zinc-100"
                              }`}
                            >
                              {message.body}
                            </div>
                            <ReactionBar
                              reactions={message.reactions}
                              mine={mine}
                              onToggle={(code) => toggleReaction("direct", message, code)}
                              t={t}
                            />
                            <div
                              className={`mt-0.5 flex items-center gap-1.5 ${mine ? "pr-1" : "pl-1"}`}
                            >
                              <span className="text-[10px] tabular-nums text-zinc-400 dark:text-zinc-500">
                                {formatTime(message.created_at, lang)}
                              </span>
                              {mine && (
                                <ReadReceipt
                                  readBy={message.read_by}
                                  total={1}
                                  createdAt={message.created_at}
                                  lang={lang}
                                  t={t}
                                />
                              )}
                            </div>
                          </div>
                        </div>
                      </React.Fragment>
                    );
                  })}
            </>
          )}
        </div>

        {classWarning && tab === "class" && (
          <div
            id="chat-profanity-warning"
            className="mx-3 mb-2 flex items-start gap-2 rounded-2xl border border-amber-500/30 bg-amber-50/90 p-2.5 text-[11px] font-semibold text-amber-900 backdrop-blur-sm dark:bg-amber-950/40 dark:text-amber-200"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1">{classWarning}</span>
            <button
              type="button"
              onClick={() => setClassWarning(null)}
              className="shrink-0 rounded-full px-1 text-amber-700 hover:bg-amber-100 dark:text-amber-300 dark:hover:bg-amber-900/40"
              aria-label={t.close}
            >
              ×
            </button>
          </div>
        )}

        {activeError && (
          <div className="mx-3 mb-2 flex items-start gap-2 rounded-2xl border border-red-600/30 bg-red-50/80 p-2.5 text-[11px] font-semibold text-red-800 backdrop-blur-sm dark:bg-red-950/40 dark:text-red-300">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{activeError}</span>
          </div>
        )}

        {tab === "class" && chatEnabled && (
          <form
            onSubmit={sendClassMessage}
            onPaste={handleComposerPaste}
            onDoubleClick={(event) => {
              const target = event.target as HTMLElement;
              if (target.closest("textarea, input, button, a")) return;
              if (!classSending && chatEnabled) classPhotoInputRef.current?.click();
            }}
            className="border-t border-zinc-200/70 bg-white/60 px-3 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur-xl dark:border-zinc-800/80 dark:bg-zinc-900/60 sm:pb-3"
          >
            {classPhoto && (
              <div className="mb-2 flex items-center gap-2 rounded-2xl border border-zinc-200 bg-white/80 p-2 dark:border-zinc-700 dark:bg-zinc-800/70">
                <img
                  src={classPhoto}
                  alt={t.chat_attach_photo}
                  className="h-14 w-14 rounded-xl object-cover"
                />
                <span className="min-w-0 flex-1 text-[11px] font-bold text-zinc-600 dark:text-zinc-300">
                  {t.chat_photo_uploading}
                </span>
                <button
                  type="button"
                  onClick={() => setClassPhoto(null)}
                  className="rounded-full p-1.5 text-zinc-400 transition hover:bg-zinc-900/5 hover:text-zinc-900 dark:hover:bg-white/10 dark:hover:text-white"
                  aria-label={t.delete}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            <div className="flex items-end gap-2">
              <input
                ref={classPhotoInputRef}
                id="chat-photo-input"
                type="file"
                accept="image/png,image/jpeg"
                className="hidden"
                onChange={handleClassPhotoFile}
              />
              <button
                id="chat-attach-photo"
                type="button"
                onClick={() => classPhotoInputRef.current?.click()}
                disabled={classSending || classPhotoBusy}
                className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-2xl border border-zinc-200 bg-white/80 text-zinc-600 transition hover:bg-white disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-300 dark:hover:bg-zinc-700"
                title={t.paste_photo_hint}
                aria-label={t.chat_attach_photo}
              >
                {classPhotoBusy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ImagePlus className="h-4 w-4" />
                )}
              </button>
              <textarea
                ref={inputRef}
                id="chat-message-input"
                value={classDraft}
                onChange={(event) => {
                  setClassDraft(event.target.value);
                  if (classError) setClassError(null);
                  if (classWarning) setClassWarning(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    sendClassMessage();
                  }
                }}
                rows={2}
                maxLength={2000}
                placeholder={t.chat_placeholder}
                className="max-h-28 min-h-[44px] flex-1 resize-none rounded-2xl border border-zinc-200/80 bg-white/80 px-3.5 py-2.5 text-sm text-zinc-900 shadow-sm outline-none placeholder-zinc-400 transition focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-100 dark:focus:border-zinc-300 dark:focus:ring-white/10"
              />
              <button
                id="chat-send-btn"
                type="submit"
                disabled={classSending || classPhotoBusy || (!classDraft.trim() && !classPhoto)}
                className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-2xl bg-zinc-900 text-white shadow-md shadow-zinc-900/20 transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                title={t.chat_send}
                aria-label={t.chat_send}
              >
                {classSending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
              </button>
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-3 text-[10px] text-zinc-400 dark:text-zinc-500">
              <span className="hidden min-w-0 truncate sm:inline">{t.paste_photo_hint}</span>
              <span className="ml-auto shrink-0 tabular-nums">{classDraft.length}/2000</span>
            </div>
          </form>
        )}

        {tab === "direct" && activePeer && peerBlocked && (
          <div
            id="dm-blocked-banner"
            className="mx-3 mb-3 flex items-start gap-2 rounded-2xl border border-red-600/25 bg-red-50/80 p-3 text-[11px] font-semibold text-red-800 backdrop-blur-sm dark:bg-red-950/40 dark:text-red-300"
          >
            <Ban className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="leading-relaxed">
              {activePeer.blocked_by_peer ? t.chat_blocked_by_peer : t.chat_blocked_composer}
            </span>
          </div>
        )}

        {tab === "direct" && activePeer && !peerBlocked && (
          <form
            onSubmit={sendDirectMessage}
            className="border-t border-zinc-200/70 bg-white/60 px-3 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur-xl dark:border-zinc-800/80 dark:bg-zinc-900/60 sm:pb-3"
          >
            <div className="flex items-end gap-2">
              <textarea
                ref={inputRef}
                id="dm-message-input"
                value={dmDraft}
                onChange={(event) => {
                  setDmDraft(event.target.value);
                  if (dmError) setDmError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    sendDirectMessage();
                  }
                }}
                rows={2}
                maxLength={2000}
                placeholder={t.chat_placeholder}
                className="max-h-28 min-h-[44px] flex-1 resize-none rounded-2xl border border-zinc-200/80 bg-white/80 px-3.5 py-2.5 text-sm text-zinc-900 shadow-sm outline-none placeholder-zinc-400 transition focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-100 dark:focus:border-zinc-300 dark:focus:ring-white/10"
              />
              <button
                id="dm-send-btn"
                type="submit"
                disabled={dmSending || !dmDraft.trim()}
                className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-2xl bg-zinc-900 text-white shadow-md shadow-zinc-900/20 transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                title={t.chat_send}
                aria-label={t.chat_send}
              >
                {dmSending ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
              </button>
            </div>
            <p className="mt-1.5 text-right text-[10px] tabular-nums text-zinc-400 dark:text-zinc-500">
              {dmDraft.length}/2000
            </p>
          </form>
        )}
      </aside>
    </div>
  );
};
