import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  ArrowDown,
  ArrowUp,
  CalendarDays,
  CalendarRange,
  ChevronsUp,
  LayoutGrid,
  List as ListIcon,
  FolderOpen,
  Link2,
  Lock,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Plus,
  StickyNote,
  Trash2,
} from "lucide-react";
import type { BoardItem, BoardItemKind, BoardLink } from "../types.ts";
import { ApiError, apiClient, type BoardItemPayload } from "../api/client.ts";
import { useAuth } from "../store/AuthContext.tsx";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";
import { NoticeModal, type NoticeModalState } from "../components/NoticeModal.tsx";
import { ConfirmModal, type ConfirmModalState } from "../components/ConfirmModal.tsx";
import { BoardItemEditor } from "../components/board/BoardItemEditor.tsx";
import { FileWorkspace } from "../components/store/FileWorkspace.tsx";
import { getLocalizedApiError } from "../utils/errorMessages.ts";
import {
  BOARD_CARD_WIDTH,
  BOARD_FILTERS,
  BOARD_KIND_OPTIONS,
  clampBoardPosition,
  boardDateTone,
  filterBoardItems,
  formatBoardDate,
  formatBoardShortDate,
  sortBoardItems,
  type BoardFilter,
} from "../utils/board.ts";
import { eventColorOption } from "../utils/eventColors.ts";
import type { Translations } from "../i18n/types.ts";

type StoreView = "list" | "board" | "files";

interface CardMenuProps {
  item: BoardItem;
  t: Translations;
  open: boolean;
  onToggle: () => void;
  onPin: () => void;
  onFront: () => void;
  onUp: () => void;
  onDown: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

const CardMenu: React.FC<CardMenuProps> = ({
  item,
  t,
  open,
  onToggle,
  onPin,
  onFront,
  onUp,
  onDown,
  onEdit,
  onDelete,
}) => {
  const menuItemClass =
    "flex min-h-10 w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-[11px] font-semibold text-zinc-700 transition hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-700";
  return (
    <div className="relative shrink-0" data-board-menu-root={item.id}>
      <button
        type="button"
        id={`board-menu-btn-${item.id}`}
        onClick={(event) => {
          event.stopPropagation();
          onToggle();
        }}
        aria-label={t.board_card_menu}
        aria-expanded={open}
        className="flex h-10 w-10 items-center justify-center rounded-full text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-800 dark:hover:bg-zinc-700 dark:hover:text-zinc-100"
      >
        <MoreHorizontal className="h-4 w-4" />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 z-30 mt-1 w-44 rounded-2xl border border-zinc-200 bg-white p-1.5 shadow-xl shadow-zinc-950/15 dark:border-zinc-700 dark:bg-zinc-800"
        >
          <button type="button" className={menuItemClass} onClick={onPin}>
            {item.pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
            {item.pinned ? t.board_unpin : t.board_pin}
          </button>
          <button type="button" className={menuItemClass} onClick={onFront}>
            <ChevronsUp className="h-3.5 w-3.5" />
            {t.board_to_front}
          </button>
          <button type="button" className={menuItemClass} onClick={onUp}>
            <ArrowUp className="h-3.5 w-3.5" />
            {t.board_move_up}
          </button>
          <button type="button" className={menuItemClass} onClick={onDown}>
            <ArrowDown className="h-3.5 w-3.5" />
            {t.board_move_down}
          </button>
          <div className="my-1 border-t border-zinc-200 dark:border-zinc-700" />
          <button type="button" className={menuItemClass} onClick={onEdit}>
            <Pencil className="h-3.5 w-3.5" />
            {t.board_edit_item}
          </button>
          <button
            type="button"
            className={`${menuItemClass} text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40`}
            onClick={onDelete}
          >
            <Trash2 className="h-3.5 w-3.5" />
            {t.board_delete}
          </button>
        </div>
      )}
    </div>
  );
};

const KIND_ICONS: Record<BoardItemKind, React.ReactNode> = {
  note: <StickyNote className="h-3 w-3" />,
  date: <CalendarDays className="h-3 w-3" />,
  event: <CalendarRange className="h-3 w-3" />,
};

interface CardBodyProps {
  item: BoardItem;
  t: Translations;
  canEdit: boolean;
  menuOpen: boolean;
  compact?: boolean;
  onMenuToggle: () => void;
  onPin: () => void;
  onFront: () => void;
  onUp: () => void;
  onDown: () => void;
  onEdit: () => void;
  onDelete: () => void;
}

export const CardBody: React.FC<CardBodyProps> = ({
  item,
  t,
  canEdit,
  menuOpen,
  compact,
  onMenuToggle,
  onPin,
  onFront,
  onUp,
  onDown,
  onEdit,
  onDelete,
}) => {
  const { lang } = useThemeLanguage();
  const color = eventColorOption(item.color);
  const kindLabel = BOARD_KIND_OPTIONS.find((option) => option.value === item.kind)?.labelKey;
  const tone = boardDateTone(item.date_at);
  return (
    <>
      <span
        aria-hidden="true"
        className="absolute inset-x-5 top-0 h-1 rounded-b-full"
        style={{ backgroundColor: color.hex }}
      />
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[9px] font-extrabold uppercase tracking-wide ${color.tint} text-zinc-700 dark:text-zinc-200`}
          >
            {KIND_ICONS[item.kind]}
            {kindLabel ? t[kindLabel] : item.kind}
          </span>
          {item.pinned && (
            <span className="inline-flex items-center gap-1 rounded-full bg-zinc-900 px-2 py-1 text-[9px] font-extrabold uppercase tracking-wide text-white dark:bg-zinc-100 dark:text-zinc-900">
              <Pin className="h-2.5 w-2.5" />
              {t.board_pinned}
            </span>
          )}
        </div>
        {canEdit && (
          <CardMenu
            item={item}
            t={t}
            open={menuOpen}
            onToggle={onMenuToggle}
            onPin={onPin}
            onFront={onFront}
            onUp={onUp}
            onDown={onDown}
            onEdit={onEdit}
            onDelete={onDelete}
          />
        )}
      </div>

      <h3
        className={`mt-3 break-words font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 ${
          compact ? "line-clamp-2 text-sm leading-5" : "text-base leading-6"
        }`}
      >
        {item.title}
      </h3>

      {item.date_at && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span
            className={`inline-flex items-center gap-1.5 rounded-xl px-2 py-1 text-[10px] font-bold ${
              tone === "today"
                ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                : tone === "past"
                ? "bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400"
                : "bg-white/80 text-zinc-700 ring-1 ring-zinc-200 dark:bg-zinc-800/80 dark:text-zinc-200 dark:ring-zinc-700"
            }`}
          >
            <CalendarDays className="h-3 w-3" />
            {compact ? formatBoardShortDate(item.date_at, lang) : formatBoardDate(item.date_at, lang)}
          </span>
          {tone === "today" && (
            <span className="text-[9px] font-extrabold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
              {t.board_date_today}
            </span>
          )}
          {tone === "past" && (
            <span className="text-[9px] font-extrabold uppercase tracking-wide text-zinc-400 dark:text-zinc-500">
              {t.board_date_past}
            </span>
          )}
        </div>
      )}

      {item.body && (
        <p
          className={`mt-2 whitespace-pre-line break-words text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400 ${
            compact ? "line-clamp-3" : "line-clamp-4"
          }`}
        >
          {item.body}
        </p>
      )}

      <div className="mt-3 flex items-center justify-between gap-2 border-t border-zinc-100 pt-2.5 dark:border-zinc-800">
        <span className="min-w-0 truncate text-[9px] font-semibold text-zinc-400 dark:text-zinc-500">
          {t.board_created_by.replace("{name}", item.creator_display_name)}
        </span>
        {!canEdit && <Lock className="h-3 w-3 shrink-0 text-zinc-300 dark:text-zinc-600" />}
      </div>
    </>
  );
};

export const StorePage: React.FC = () => {
  const { currentClassroom, user, refreshClassrooms } = useAuth();
  const { t, lang } = useThemeLanguage();
  const classroomId = currentClassroom?.id || "";
  const role = currentClassroom?.user_role || "member";

  const [items, setItems] = useState<BoardItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<BoardFilter>("all");
  const [view, setView] = useState<StoreView>(() => {
    try {
      const saved = window.localStorage.getItem("board-view");
      return saved === "board" || saved === "files" ? saved : "list";
    } catch {
      return "list";
    }
  });
  const [links, setLinks] = useState<BoardLink[]>([]);
  const [fileCount, setFileCount] = useState(0);
  const [cardHeights, setCardHeights] = useState<Record<string, number>>({});
  const [linkDrag, setLinkDrag] = useState<{ fromId: string; x: number; y: number } | null>(null);
  const [editor, setEditor] = useState<{ item: BoardItem | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [notice, setNotice] = useState<NoticeModalState | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmModalState | null>(null);

  const canvasRef = useRef<HTMLDivElement | null>(null);
  const itemsRef = useRef<BoardItem[]>([]);
  const linkDragRef = useRef<{ fromId: string } | null>(null);
  const dragRef = useRef<{
    id: string;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    lastX: number;
    lastY: number;
    moved: boolean;
  } | null>(null);
  itemsRef.current = items;

  useEffect(() => {
    try {
      window.localStorage.setItem("board-view", view);
    } catch {
      // private mode: the preference simply does not persist
    }
  }, [view]);

  useEffect(() => {
    if (!flash) return;
    const timer = window.setTimeout(() => setFlash(null), 3200);
    return () => window.clearTimeout(timer);
  }, [flash]);

  const loadItems = useCallback(
    async (signal?: AbortSignal) => {
      if (!classroomId) return;
      setLoading(true);
      try {
        const list = await apiClient.listBoardItems(classroomId, signal);
        if (!signal?.aborted) setItems(list);
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
          await refreshClassrooms();
        }
        setNotice({
          variant: "error",
          title: t.board_error_load,
          message: getLocalizedApiError(err, lang, t.error_generic),
        });
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [classroomId, lang, refreshClassrooms, t.board_error_load, t.error_generic]
  );

  const loadLinks = useCallback(
    async (signal?: AbortSignal) => {
      if (!classroomId) return;
      try {
        const list = await apiClient.listBoardLinks(classroomId, signal);
        if (!signal?.aborted) setLinks(list);
      } catch {
        // A board without links is still a fully usable board.
      }
    },
    [classroomId]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadItems(controller.signal);
    void loadLinks(controller.signal);
    return () => controller.abort();
  }, [loadItems, loadLinks]);

  useEffect(() => {
    if (!menuId) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest(`[data-board-menu-root="${menuId}"]`)) return;
      setMenuId(null);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [menuId]);

  const canEdit = useCallback(
    (item: BoardItem) =>
      item.creator_id === user?.id || role === "owner" || role === "admin",
    [role, user?.id]
  );

  const sorted = useMemo(() => sortBoardItems(items), [items]);
  const visible = useMemo(() => filterBoardItems(sorted, filter), [filter, sorted]);

  const canvasHeight = useMemo(() => {
    const lowest = items.reduce((max, item) => Math.max(max, item.y + 250), 0);
    return Math.max(570, lowest + 36);
  }, [items]);

  const handleSave = async (payload: BoardItemPayload) => {
    if (!classroomId) return;
    setSaving(true);
    try {
      if (editor?.item) {
        const updated = await apiClient.updateBoardItem(classroomId, editor.item.id, payload);
        setItems((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      } else {
        const created = await apiClient.createBoardItem(classroomId, payload);
        setItems((prev) => [...prev, created]);
      }
      setEditor(null);
      setFlash(t.board_saved);
    } catch (err) {
      setNotice({
        variant: "error",
        title: t.board_error_save,
        message: getLocalizedApiError(err, lang, t.error_generic),
      });
    } finally {
      setSaving(false);
    }
  };

  const patchItem = async (item: BoardItem, payload: BoardItemPayload) => {
    if (!classroomId || !canEdit(item)) return;
    try {
      const updated = await apiClient.updateBoardItem(classroomId, item.id, payload);
      setItems((prev) => prev.map((entry) => (entry.id === updated.id ? updated : entry)));
    } catch (err) {
      setNotice({
        variant: "error",
        title: t.board_error_save,
        message: getLocalizedApiError(err, lang, t.error_generic),
      });
      void loadItems();
    } finally {
      setMenuId(null);
    }
  };

  const togglePin = (item: BoardItem) => patchItem(item, { pinned: !item.pinned });

  const changeLayer = async (item: BoardItem, direction: "up" | "down" | "front") => {
    if (!classroomId || !canEdit(item)) return;
    setMenuId(null);
    try {
      const reordered = await apiClient.moveBoardItem(classroomId, item.id, direction);
      setItems(reordered);
    } catch (err) {
      setNotice({
        variant: "error",
        title: t.board_error_save,
        message: getLocalizedApiError(err, lang, t.error_generic),
      });
      void loadItems();
    }
  };

  const requestDelete = (item: BoardItem) => {
    setMenuId(null);
    setConfirmState({
      title: t.board_delete,
      message: t.board_delete_confirm.replace("{title}", item.title),
      confirmLabel: t.board_delete,
      onConfirm: async () => {
        if (!classroomId) return;
        try {
          await apiClient.deleteBoardItem(classroomId, item.id);
          setItems((prev) => prev.filter((entry) => entry.id !== item.id));
          setLinks((prev) =>
            prev.filter((link) => link.from_item_id !== item.id && link.to_item_id !== item.id)
          );
          setEditor((current) => (current?.item?.id === item.id ? null : current));
          setFlash(t.board_deleted);
        } catch (err) {
          setNotice({
            variant: "error",
            title: t.board_error_delete,
            message: getLocalizedApiError(err, lang, t.error_generic),
          });
        }
      },
    });
  };

  // Drag & drop for the board view. Cards keep their layer while moving; the
  // final position is persisted once, on pointer release, not on every frame.
  useEffect(() => {
    const handleMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      const canvas = canvasRef.current;
      if (!drag || !canvas) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      drag.moved = true;
      const clamped = clampBoardPosition(
        drag.originX + dx,
        drag.originY + dy,
        canvas.clientWidth,
        canvas.clientHeight
      );
      drag.lastX = clamped.x;
      drag.lastY = clamped.y;
      setItems((prev) =>
        prev.map((item) =>
          item.id === drag.id ? { ...item, x: drag.lastX, y: drag.lastY } : item
        )
      );
    };

    const handleUp = () => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      setDraggingId(null);
      const item = itemsRef.current.find((entry) => entry.id === drag.id);
      if (!item) return;
      if (!drag.moved) {
        if (canEdit(item)) {
          setMenuId(null);
          setEditor({ item });
        }
        return;
      }
      void patchItem(item, { x: drag.lastX, y: drag.lastY });
    };

    const handleCancel = () => {
      if (!dragRef.current) return;
      dragRef.current = null;
      setDraggingId(null);
      void loadItems();
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleCancel);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleCancel);
    };
  }, [canEdit, loadItems, t.board_error_save, t.error_generic, lang]);

  // Link lines attach to the bottom-centre handle of each card. Measuring the
  // real card height keeps the line attached even when a note has more text.
  useEffect(() => {
    if (view !== "board") return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const measure = () => {
      const next: Record<string, number> = {};
      canvas.querySelectorAll<HTMLElement>("[data-board-item]").forEach((element) => {
        const id = element.dataset.boardItem;
        if (id) next[id] = element.offsetHeight;
      });
      setCardHeights(next);
    };
    measure();
    const timer = window.setTimeout(measure, 120);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(measure);
      canvas.querySelectorAll<HTMLElement>("[data-board-item]").forEach((element) => {
        observer?.observe(element);
      });
    }
    return () => {
      window.clearTimeout(timer);
      observer?.disconnect();
    };
  }, [view, items, links, filter]);

  const createLink = async (fromId: string, toId: string) => {
    if (!classroomId || fromId === toId) return;
    if (
      links.some(
        (link) =>
          (link.from_item_id === fromId && link.to_item_id === toId) ||
          (link.from_item_id === toId && link.to_item_id === fromId)
      )
    ) {
      setFlash(t.board_link_exists);
      return;
    }
    try {
      const created = await apiClient.createBoardLink(classroomId, fromId, toId);
      setLinks((previous) =>
        previous.some((link) => link.id === created.id) ? previous : [...previous, created]
      );
      setFlash(t.board_link_saved);
    } catch (err) {
      setNotice({
        variant: "error",
        title: t.board_error_save,
        message: getLocalizedApiError(err, lang, t.error_generic),
      });
    }
  };

  // A dedicated pointer session for the link handle. It does not share state
  // with card dragging, so a finger can pull the dot without moving the card.
  useEffect(() => {
    const handleMove = (event: PointerEvent) => {
      const session = linkDragRef.current;
      const canvas = canvasRef.current;
      if (!session || !canvas) return;
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      setLinkDrag({
        fromId: session.fromId,
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      });
    };
    const finish = (event: PointerEvent) => {
      const session = linkDragRef.current;
      if (!session) return;
      linkDragRef.current = null;
      setLinkDrag(null);
      const target = document
        .elementFromPoint(event.clientX, event.clientY)
        ?.closest<HTMLElement>("[data-board-item]");
      const toId = target?.dataset.boardItem;
      if (toId && toId !== session.fromId) {
        void createLink(session.fromId, toId);
      }
    };
    const cancel = () => {
      linkDragRef.current = null;
      setLinkDrag(null);
    };
    window.addEventListener("pointermove", handleMove, { passive: false });
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
    };
  }); // createLink intentionally reads the latest links/translations each turn

  const requestDeleteLink = (link: BoardLink) => {
    setConfirmState({
      title: t.board_link_remove,
      message: t.board_link_remove_confirm,
      confirmLabel: t.board_link_remove,
      onConfirm: async () => {
        if (!classroomId) return;
        try {
          await apiClient.deleteBoardLink(classroomId, link.id);
          setLinks((previous) => previous.filter((entry) => entry.id !== link.id));
        } catch (err) {
          setNotice({
            variant: "error",
            title: t.board_error_save,
            message: getLocalizedApiError(err, lang, t.error_generic),
          });
        }
      },
    });
  };

  const handleLinkPointerDown = (event: React.PointerEvent, item: BoardItem) => {
    if (event.button !== 0) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = canvas.getBoundingClientRect();
    linkDragRef.current = { fromId: item.id };
    setLinkDrag({
      fromId: item.id,
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    });
  };

  const handlePointerDown = (event: React.PointerEvent, item: BoardItem) => {
    if (event.button !== 0 || !canEdit(item)) return;
    const target = event.target as HTMLElement;
    if (target.closest("button, a, input, textarea")) return;
    event.preventDefault();
    dragRef.current = {
      id: item.id,
      startX: event.clientX,
      startY: event.clientY,
      originX: item.x,
      originY: item.y,
      lastX: item.x,
      lastY: item.y,
      moved: false,
    };
    setDraggingId(item.id);
    setMenuId(null);
  };

  const menuHandlers = (item: BoardItem) => ({
    onMenuToggle: () => setMenuId((current) => (current === item.id ? null : item.id)),
    onPin: () => void togglePin(item),
    onFront: () => void changeLayer(item, "front"),
    onUp: () => void changeLayer(item, "up"),
    onDown: () => void changeLayer(item, "down"),
    onEdit: () => {
      setMenuId(null);
      setEditor({ item });
    },
    onDelete: () => requestDelete(item),
  });

  const empty = !loading && visible.length === 0;

  return (
    <div id="store-page" className="space-y-5">
      <section className="relative overflow-hidden rounded-[28px] border border-zinc-200 bg-gradient-to-br from-white via-zinc-50 to-zinc-100/60 p-5 shadow-sm dark:border-zinc-800 dark:from-zinc-900 dark:via-zinc-900 dark:to-zinc-900/20 sm:p-7">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full bg-zinc-300/20 blur-3xl dark:bg-zinc-300/10"
        />
        <div className="relative flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-start gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-zinc-900 text-white shadow-lg shadow-zinc-900/20 dark:bg-zinc-100 dark:text-zinc-900">
              <Archive className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 sm:text-2xl">
                  {t.board_title}
                </h1>
                <span className="rounded-full bg-white/80 px-2.5 py-1 text-[10px] font-extrabold text-zinc-500 ring-1 ring-zinc-200 dark:bg-zinc-800/80 dark:text-zinc-400 dark:ring-zinc-700">
                  {t.board_total.replace("{n}", String(view === "files" ? fileCount : items.length))}
                </span>
              </div>
              <p className="mt-1 max-w-xl text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                {t.board_subtitle}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 sm:justify-end">
            <div className="flex rounded-full bg-white/80 p-1 ring-1 ring-zinc-200 dark:bg-zinc-800/80 dark:ring-zinc-700">
              <button
                id="store-view-list"
                type="button"
                onClick={() => setView("list")}
                aria-pressed={view === "list"}
                className={`inline-flex min-h-10 items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-bold transition ${
                  view === "list"
                    ? "bg-zinc-900 text-white shadow-sm dark:bg-zinc-100 dark:text-zinc-900"
                    : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                }`}
              >
                <ListIcon className="h-3.5 w-3.5" />
                {t.board_view_list}
              </button>
              <button
                id="store-view-board"
                type="button"
                onClick={() => setView("board")}
                aria-pressed={view === "board"}
                className={`inline-flex min-h-10 items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-bold transition ${
                  view === "board"
                    ? "bg-zinc-900 text-white shadow-sm dark:bg-zinc-100 dark:text-zinc-900"
                    : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                }`}
              >
                <LayoutGrid className="h-3.5 w-3.5" />
                {t.board_view_board}
              </button>
              <button
                id="store-view-files"
                type="button"
                onClick={() => setView("files")}
                aria-pressed={view === "files"}
                className={`inline-flex min-h-10 items-center gap-1.5 rounded-full px-3 py-1.5 text-[11px] font-bold transition ${
                  view === "files"
                    ? "bg-zinc-900 text-white shadow-sm dark:bg-zinc-100 dark:text-zinc-900"
                    : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                }`}
              >
                <FolderOpen className="h-3.5 w-3.5" />
                {t.board_view_files}
              </button>
            </div>
            {view !== "files" && (
            <button
              id="store-add-btn"
              type="button"
              onClick={() => setEditor({ item: null })}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/20 transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              <Plus className="h-4 w-4" />
              {t.board_add}
            </button>
            )}
          </div>
        </div>
      </section>

      {flash && (
        <div
          role="status"
          className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-semibold text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300"
        >
          {flash}
        </div>
      )}

      {view !== "files" && (
      <div className="flex flex-wrap items-center gap-1.5" id="store-filters">
        {BOARD_FILTERS.map((entry) => {
          const active = filter === entry.value;
          return (
            <button
              key={entry.value}
              type="button"
              onClick={() => setFilter(entry.value)}
              aria-pressed={active}
              className={`min-h-10 rounded-full px-3 py-1.5 text-[11px] font-bold transition ${
                active
                  ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                  : "bg-white text-zinc-500 ring-1 ring-zinc-200 hover:text-zinc-900 dark:bg-zinc-900 dark:text-zinc-400 dark:ring-zinc-700 dark:hover:text-zinc-100"
              }`}
            >
              {t[entry.labelKey]}
            </button>
          );
        })}
        {view === "board" && (
          <span className="ml-auto hidden text-[10px] font-semibold text-zinc-400 dark:text-zinc-500 sm:inline">
            {t.board_board_hint}
          </span>
        )}
      </div>
      )}

      {view === "files" ? (
        <FileWorkspace
          classroomId={classroomId}
          role={role}
          t={t}
          onCountChange={setFileCount}
        />
      ) : loading ? (
        <div id="store-loading" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((index) => (
            <div
              key={index}
              className="h-40 animate-pulse rounded-[24px] border border-zinc-200 bg-white/60 dark:border-zinc-800 dark:bg-zinc-900/60"
            />
          ))}
          <span className="sr-only">{t.board_loading}</span>
        </div>
      ) : empty ? (
        <div
          id="store-empty"
          className="flex flex-col items-center justify-center rounded-[28px] border border-dashed border-zinc-300 bg-white/60 px-6 py-14 text-center dark:border-zinc-700 dark:bg-zinc-900/40"
        >
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-zinc-100 text-zinc-400 dark:bg-zinc-800 dark:text-zinc-500">
            <Archive className="h-6 w-6" />
          </div>
          <h2 className="mt-3 text-sm font-extrabold text-zinc-900 dark:text-zinc-50">
            {t.board_empty_title}
          </h2>
          <p className="mt-1 max-w-sm text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
            {items.length === 0 ? t.board_empty_desc : t.board_empty_filtered}
          </p>
          {items.length === 0 && (
            <button
              type="button"
              onClick={() => setEditor({ item: null })}
              className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-zinc-900 px-4 py-2 text-xs font-bold text-white dark:bg-zinc-100 dark:text-zinc-900"
            >
              <Plus className="h-3.5 w-3.5" />
              {t.board_add}
            </button>
          )}
        </div>
      ) : view === "list" ? (
        <div
          id="store-list-view"
          className="grid items-start gap-3 sm:grid-cols-2 lg:grid-cols-3"
        >
          {visible.map((item) => {
            const color = eventColorOption(item.color);
            return (
              <article
                key={item.id}
                id={`board-item-${item.id}`}
                data-board-item={item.id}
                aria-label={item.title}
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && event.target === event.currentTarget && canEdit(item)) {
                    setEditor({ item });
                  }
                }}
                className={`relative rounded-[24px] border border-zinc-200/80 bg-white p-4 pt-5 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md focus:outline-none focus:ring-2 focus:ring-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 ${
                  item.pinned ? "ring-1 ring-zinc-900/10 dark:ring-white/10" : ""
                }`}
                style={{ borderTopColor: color.hex }}
              >
                <CardBody
                  item={item}
                  t={t}
                  canEdit={canEdit(item)}
                  menuOpen={menuId === item.id}
                  {...menuHandlers(item)}
                />
              </article>
            );
          })}
        </div>
      ) : (
        <div
          id="store-board-view"
          className="overflow-x-auto rounded-[24px] border border-zinc-200 bg-zinc-100/60 dark:border-zinc-800 dark:bg-zinc-900/60"
        >
          <div
            ref={canvasRef}
            className="relative min-w-[780px]"
            style={{
              height: canvasHeight,
              backgroundImage:
                "radial-gradient(circle, rgba(113,113,122,0.22) 1px, transparent 1px)",
              backgroundSize: "22px 22px",
            }}
          >
            <svg
              className="pointer-events-none absolute inset-0 h-full w-full"
              aria-hidden="true"
            >
              {links.map((link) => {
                const from = visible.find((item) => item.id === link.from_item_id);
                const to = visible.find((item) => item.id === link.to_item_id);
                if (!from || !to) return null;
                const x1 = from.x + BOARD_CARD_WIDTH / 2;
                const y1 = from.y + (cardHeights[from.id] || 188);
                const x2 = to.x + BOARD_CARD_WIDTH / 2;
                const y2 = to.y + (cardHeights[to.id] || 188);
                const curve = Math.max(28, Math.abs(y2 - y1) * 0.35);
                const d = `M ${x1} ${y1} C ${x1} ${y1 + curve}, ${x2} ${y2 + curve}, ${x2} ${y2}`;
                return (
                  <g key={link.id}>
                    <path
                      d={d}
                      fill="none"
                      stroke="transparent"
                      strokeWidth={16}
                      className="pointer-events-auto cursor-pointer"
                      onClick={() => requestDeleteLink(link)}
                    >
                      <title>{t.board_link_remove}</title>
                    </path>
                    <path
                      d={d}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2}
                      strokeDasharray="6 5"
                      strokeLinecap="round"
                      className="pointer-events-none text-zinc-400 dark:text-zinc-500"
                    />
                  </g>
                );
              })}
              {linkDrag &&
                (() => {
                  const from = visible.find((item) => item.id === linkDrag.fromId);
                  if (!from) return null;
                  const x1 = from.x + BOARD_CARD_WIDTH / 2;
                  const y1 = from.y + (cardHeights[from.id] || 188);
                  const curve = Math.max(24, Math.abs(linkDrag.y - y1) * 0.3);
                  return (
                    <path
                      d={`M ${x1} ${y1} C ${x1} ${y1 + curve}, ${linkDrag.x} ${linkDrag.y + curve}, ${linkDrag.x} ${linkDrag.y}`}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2.5}
                      strokeDasharray="4 4"
                      strokeLinecap="round"
                      className="text-zinc-900 dark:text-zinc-100"
                    />
                  );
                })()}
            </svg>

            {visible.map((item) => {
              const color = eventColorOption(item.color);
              const dragging = draggingId === item.id;
              const menuOpen = menuId === item.id;
              return (
                <article
                  key={item.id}
                  id={`board-item-${item.id}`}
                  data-board-item={item.id}
                  aria-label={item.title}
                  tabIndex={0}
                  onPointerDown={(event) => handlePointerDown(event, item)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      event.target === event.currentTarget &&
                      canEdit(item)
                    ) {
                      setEditor({ item });
                    }
                  }}
                  className={`absolute w-[232px] touch-none select-none rounded-[22px] border border-zinc-200/90 bg-white p-4 pt-5 shadow-[0_14px_34px_-20px_rgba(24,24,27,0.45)] transition-shadow focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:border-zinc-700 dark:bg-zinc-800 dark:focus-visible:ring-zinc-500 ${
                    dragging
                      ? "cursor-grabbing shadow-2xl ring-2 ring-zinc-900/20 dark:ring-white/20"
                      : canEdit(item)
                      ? "cursor-grab"
                      : "cursor-default"
                  } ${menuOpen ? "shadow-xl" : ""}`}
                  style={{
                    left: item.x,
                    top: item.y,
                    zIndex: menuOpen ? 100_001 : dragging ? 100_002 : item.z,
                    borderTopColor: color.hex,
                  }}
                >
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-5 top-0 h-1 rounded-b-full"
                    style={{ backgroundColor: color.hex }}
                  />
                  <CardBody
                    item={item}
                    t={t}
                    canEdit={canEdit(item)}
                    menuOpen={menuOpen}
                    compact
                    {...menuHandlers(item)}
                  />
                  <button
                    type="button"
                    data-board-link-handle={item.id}
                    aria-label={t.board_link_handle}
                    title={t.board_link_handle}
                    onPointerDown={(event) => handleLinkPointerDown(event, item)}
                    onClick={(event) => event.stopPropagation()}
                    className="absolute -bottom-2.5 left-1/2 z-10 flex h-6 w-6 -translate-x-1/2 touch-none items-center justify-center rounded-full border-2 border-white bg-zinc-700 shadow-md transition hover:scale-110 hover:bg-zinc-900 dark:border-zinc-900 dark:bg-zinc-300 dark:hover:bg-zinc-100"
                  >
                    <Link2 className="h-3 w-3 text-white dark:text-zinc-900" />
                  </button>
                </article>
              );
            })}

            {empty && (
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
                <Archive className="h-7 w-7 text-zinc-300 dark:text-zinc-600" />
                <p className="mt-2 text-xs font-bold text-zinc-500 dark:text-zinc-400">
                  {t.board_empty_title}
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {view === "board" && !loading && visible.length > 0 && (
        <p className="text-center text-[10px] font-semibold text-zinc-400 dark:text-zinc-500 sm:hidden">
          {t.board_board_hint}
        </p>
      )}

      {editor && (
        <BoardItemEditor
          key={editor.item?.id || "new"}
          item={editor.item}
          saving={saving}
          onClose={() => {
            if (!saving) setEditor(null);
          }}
          onSave={handleSave}
        />
      )}

      <ConfirmModal
        id="board-confirm-modal"
        state={confirmState}
        cancelLabel={t.board_cancel}
        onClose={() => setConfirmState(null)}
      />

      <NoticeModal
        notice={notice}
        onClose={() => setNotice(null)}
        defaultActionLabel={t.got_it}
      />
    </div>
  );
};
