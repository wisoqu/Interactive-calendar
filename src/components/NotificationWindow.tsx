import React, { useCallback, useEffect, useRef, useState } from "react";
import { Bell, ChevronDown, GripVertical, Minus, Trash2, X } from "lucide-react";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";
import { useIsMobile } from "../hooks/useIsMobile.ts";

export interface NotificationPayload {
  title?: string;
  body?: string;
  url?: string;
  kind?: "class" | "direct" | "event";
  classroom_id?: string;
  peer_id?: string;
  message_id?: string;
  event_id?: string;
  sender_name?: string;
  tag?: string;
}

interface NotificationItem extends NotificationPayload {
  id: string;
  receivedAt: number;
}

interface NotificationWindowProps {
  onOpen: (payload: NotificationPayload) => void;
}

const STORAGE_KEY = "ic-notification-window";
const MAX_ITEMS = 20;

interface WindowGeometry {
  x: number;
  y: number;
  width: number;
  height: number;
  minimized: boolean;
  hidden: boolean;
}

function defaultGeometry(): WindowGeometry {
  const width = Math.max(240, Math.min(340, window.innerWidth - 24));
  const height = Math.max(160, Math.min(300, window.innerHeight - 24));
  return {
    x: Math.max(12, window.innerWidth - width - 12),
    y: Math.max(12, window.innerHeight - height - 20),
    width,
    height,
    minimized: false,
    hidden: true,
  };
}

function loadGeometry(): WindowGeometry {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultGeometry();
    const parsed = JSON.parse(raw) as Partial<WindowGeometry>;
    if (
      typeof parsed.x === "number" &&
      typeof parsed.y === "number" &&
      typeof parsed.width === "number" &&
      typeof parsed.height === "number"
    ) {
      const width = Math.max(240, Math.min(560, parsed.width, window.innerWidth - 24));
      return {
        x: Math.min(Math.max(0, parsed.x), Math.max(0, window.innerWidth - width - 12)),
        y: Math.min(Math.max(0, parsed.y), Math.max(0, window.innerHeight - 60)),
        width,
        height: Math.max(160, Math.min(620, parsed.height)),
        minimized: Boolean(parsed.minimized),
        hidden: parsed.hidden !== false,
      };
    }
  } catch {
    // Corrupt storage must not break the app.
  }
  return defaultGeometry();
}

function playChime(): void {
  try {
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const context = new Ctor();
    void context.resume().catch(() => undefined);
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(880, context.currentTime);
    oscillator.frequency.exponentialRampToValueAtTime(1320, context.currentTime + 0.12);
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.12, context.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.28);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.3);
    window.setTimeout(() => void context.close().catch(() => undefined), 500);
  } catch {
    // Sound is a bonus; the OS notification sound is the primary channel.
  }
}

/**
 * Floating notification panel: draggable, resizable (native CSS resize),
 * minimisable and hideable. Geometry survives a reload, so a teacher can pin it
 * to a corner that does not cover the timetable.
 */
export const NotificationWindow: React.FC<NotificationWindowProps> = ({ onOpen }) => {
  const { t } = useThemeLanguage();
  const isMobile = useIsMobile();
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [geometry, setGeometry] = useState<WindowGeometry>(loadGeometry);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(
    null
  );
  const panelRef = useRef<HTMLDivElement | null>(null);

  const persist = useCallback((next: WindowGeometry) => {
    setGeometry(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Private mode can reject writes; the panel still works for this session.
    }
  }, []);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const handler = (event: MessageEvent) => {
      const data = event.data;
      if (!data) return;
      if (data.type === "notification-click") {
        onOpen((data.payload || {}) as NotificationPayload);
        return;
      }
      if (data.type !== "push-notification") return;
      const payload = data.payload as NotificationPayload;
      setItems((prev) => {
        const nextItem: NotificationItem = {
          ...payload,
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          receivedAt: Date.now(),
        };
        return [nextItem, ...prev].slice(0, MAX_ITEMS);
      });
      setGeometry((prev) => {
        if (!prev.hidden) return prev;
        const next = { ...prev, hidden: false };
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage errors.
        }
        return next;
      });
      playChime();
    };
    navigator.serviceWorker.addEventListener("message", handler);
    return () => navigator.serviceWorker.removeEventListener("message", handler);
  }, [onOpen]);

  useEffect(() => {
    if (!dragging) return;
    const handleMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      setGeometry((prev) => {
        const maxX = window.innerWidth - Math.min(prev.width, window.innerWidth);
        const maxY = window.innerHeight - 48;
        const next = {
          ...prev,
          x: Math.min(Math.max(0, drag.originX + event.clientX - drag.startX), Math.max(0, maxX)),
          y: Math.min(Math.max(0, drag.originY + event.clientY - drag.startY), Math.max(0, maxY)),
        };
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage errors.
        }
        return next;
      });
    };
    const handleUp = () => {
      dragRef.current = null;
      setDragging(false);
      document.body.style.userSelect = "";
    };
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
    };
  }, [dragging]);

  const startDrag = (event: React.PointerEvent) => {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button")) return;
    dragRef.current = {
      startX: event.clientX,
      startY: event.clientY,
      originX: geometry.x,
      originY: geometry.y,
    };
    document.body.style.userSelect = "none";
    setDragging(true);
  };

  const hide = () => persist({ ...geometry, hidden: true });
  const toggleMinimized = () => persist({ ...geometry, minimized: !geometry.minimized });
  const clearAll = () => setItems([]);

  const handleResizeEnd = () => {
    const node = panelRef.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    persist({
      ...geometry,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      x: Math.round(rect.left),
      y: Math.round(rect.top),
    });
  };

  if (geometry.hidden) {
    if (items.length === 0) return null;
    return (
      <button
        type="button"
        id="notification-window-restore"
        onClick={() => persist({ ...geometry, hidden: false })}
        className="fixed bottom-[calc(1.25rem+env(safe-area-inset-bottom))] end-5 z-[85] flex h-11 w-11 items-center justify-center rounded-full bg-zinc-900 text-white shadow-lg shadow-zinc-900/25 transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900"
        aria-label={t.notifications_show}
        title={t.notifications_show}
      >
        <Bell className="h-5 w-5" />
        {items.length > 0 && (
          <span className="absolute -top-1 -end-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-extrabold text-white">
            {items.length > 9 ? "9+" : items.length}
          </span>
        )}
      </button>
    );
  }

  return (
    <div
      ref={panelRef}
      id="notification-window"
      className="fixed z-[85] flex flex-col overflow-hidden rounded-2xl border border-zinc-200/80 bg-white/95 shadow-2xl shadow-zinc-950/20 backdrop-blur-xl dark:border-zinc-700/80 dark:bg-zinc-900/95"
      style={
        isMobile
          ? {
              left: 12,
              right: 12,
              top: "auto",
              bottom: "calc(0.75rem + env(safe-area-inset-bottom))",
              width: "auto",
              height: geometry.minimized
                ? 48
                : Math.min(geometry.height, Math.round(window.innerHeight * 0.55)),
              resize: "none",
              minWidth: 0,
              minHeight: 48,
            }
          : {
              left: geometry.x,
              top: geometry.y,
              width: geometry.width,
              height: geometry.minimized ? 48 : geometry.height,
              resize: geometry.minimized ? "none" : "both",
              minWidth: 260,
              minHeight: 48,
            }
      }
      onPointerUp={handleResizeEnd}
      role="dialog"
      aria-label={t.notifications_title}
    >
      <div
        className={`flex touch-none items-center gap-2 border-b border-zinc-200/70 bg-gradient-to-r from-zinc-900 to-zinc-800 px-2.5 py-2 text-white dark:from-zinc-950 dark:to-zinc-900 ${
          isMobile ? "" : "cursor-move"
        }`}
        onPointerDown={isMobile ? undefined : startDrag}
      >
        {!isMobile && (
          <GripVertical className="h-3.5 w-3.5 shrink-0 text-zinc-400" aria-hidden="true" />
        )}
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px] font-extrabold">
          <Bell className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{t.notifications_title}</span>
          {items.length > 0 && (
            <span className="rounded-full bg-white/15 px-1.5 text-[9px] tabular-nums">
              {items.length}
            </span>
          )}
        </span>
        <button
          type="button"
          onClick={clearAll}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-zinc-300 transition hover:bg-white/10 hover:text-white"
          aria-label={t.notifications_clear}
          title={t.notifications_clear}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={toggleMinimized}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-zinc-300 transition hover:bg-white/10 hover:text-white"
          aria-label={geometry.minimized ? t.notifications_expand : t.notifications_minimize}
          title={geometry.minimized ? t.notifications_expand : t.notifications_minimize}
        >
          {geometry.minimized ? <ChevronDown className="h-3.5 w-3.5" /> : <Minus className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          onClick={hide}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-zinc-300 transition hover:bg-white/10 hover:text-white"
          aria-label={t.notifications_hide}
          title={t.notifications_hide}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {!geometry.minimized && (
        <div className="flex-1 overflow-y-auto p-2">
          {items.length === 0 ? (
            <p className="px-3 py-8 text-center text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              {t.notifications_empty}
            </p>
          ) : (
            <ul className="space-y-1.5">
              {items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => {
                      onOpen(item);
                      setItems((prev) => prev.filter((entry) => entry.id !== item.id));
                    }}
                    className="w-full rounded-xl border border-zinc-200/70 bg-white/70 px-2.5 py-2 text-start transition hover:border-zinc-300 hover:bg-white dark:border-zinc-700/70 dark:bg-zinc-800/60 dark:hover:bg-zinc-800"
                  >
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-[11px] font-extrabold text-zinc-900 dark:text-zinc-100">
                        {item.title || t.notifications_title}
                      </span>
                      <span className="shrink-0 text-[9px] tabular-nums text-zinc-400">
                        {new Date(item.receivedAt).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </span>
                    <span className="mt-0.5 line-clamp-3 block text-[10px] leading-snug text-zinc-600 dark:text-zinc-300">
                      {item.body}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
};
