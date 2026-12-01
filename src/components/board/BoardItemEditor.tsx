import React, { useEffect, useState } from "react";
import { CalendarDays, CalendarRange, Check, StickyNote, X } from "lucide-react";
import type { BoardItem, BoardItemKind, EventColor } from "../../types.ts";
import type { BoardItemPayload } from "../../api/client.ts";
import { useThemeLanguage } from "../../store/ThemeLanguageContext.tsx";
import { EVENT_COLOR_OPTIONS } from "../../utils/eventColors.ts";
import { formatLocalDatePart } from "../../utils/calendarDate.ts";
import { BOARD_DEFAULT_COLORS, BOARD_KIND_OPTIONS } from "../../utils/board.ts";

interface BoardItemEditorProps {
  item: BoardItem | null;
  saving: boolean;
  onClose: () => void;
  onSave: (payload: BoardItemPayload) => Promise<void>;
}

const KIND_ICONS: Record<BoardItemKind, React.ReactNode> = {
  note: <StickyNote className="h-3.5 w-3.5" />,
  date: <CalendarDays className="h-3.5 w-3.5" />,
  event: <CalendarRange className="h-3.5 w-3.5" />,
};

export const BoardItemEditor: React.FC<BoardItemEditorProps> = ({
  item,
  saving,
  onClose,
  onSave,
}) => {
  const { t } = useThemeLanguage();
  const [kind, setKind] = useState<BoardItemKind>(item?.kind || "note");
  const [title, setTitle] = useState(item?.title || "");
  const [body, setBody] = useState(item?.body || "");
  const [dateAt, setDateAt] = useState(item?.date_at || "");
  const [color, setColor] = useState<EventColor>(item?.color || BOARD_DEFAULT_COLORS.note);
  const [pinned, setPinned] = useState(item?.pinned || false);
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !saving) onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose, saving]);

  const changeKind = (next: BoardItemKind) => {
    setKind(next);
    setColor(BOARD_DEFAULT_COLORS[next]);
    if (next !== "note" && !dateAt) {
      setDateAt(formatLocalDatePart(new Date()));
    }
  };

  const titleInvalid = title.trim().length < 2;
  const dateInvalid = kind !== "note" && !dateAt;
  const canSubmit = !titleInvalid && !dateInvalid && !saving;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (!canSubmit) return;
    await onSave({
      kind,
      title: title.trim(),
      body: body.trim() || null,
      date_at: kind === "note" ? null : dateAt,
      color,
      pinned,
    });
  };

  return (
    <div
      id="board-item-editor"
      role="dialog"
      aria-modal="true"
      aria-labelledby="board-item-editor-title"
      onClick={() => {
        if (!saving) onClose();
      }}
      className="fixed inset-0 z-[65] flex items-end justify-center bg-zinc-950/45 p-0 backdrop-blur-md sm:items-center sm:p-4"
    >
      <div
        onClick={(event) => event.stopPropagation()}
        className="max-h-[92dvh] w-full overflow-y-auto rounded-t-[28px] border border-white/70 bg-white/95 p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] shadow-[0_30px_90px_-24px_rgba(24,24,27,0.55)] backdrop-blur-2xl dark:border-zinc-700/70 dark:bg-zinc-900/95 sm:max-w-lg sm:rounded-[28px] sm:p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[10px] font-extrabold uppercase tracking-[0.16em] text-zinc-400 dark:text-zinc-500">
              {t.board_title}
            </p>
            <h2
              id="board-item-editor-title"
              className="mt-1 text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50"
            >
              {item ? t.board_edit_item : t.board_new_item}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-full p-1.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-50 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            aria-label={t.board_cancel}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <span className="mb-2 block text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
              {t.board_field_kind}
            </span>
            <div className="grid grid-cols-3 gap-1.5 rounded-2xl bg-zinc-100 p-1 dark:bg-zinc-800/80">
              {BOARD_KIND_OPTIONS.map((option) => {
                const active = kind === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => changeKind(option.value)}
                    className={`flex items-center justify-center gap-1.5 rounded-xl px-2 py-2 text-[11px] font-bold transition ${
                      active
                        ? "bg-white text-zinc-900 shadow-sm dark:bg-zinc-700 dark:text-zinc-50"
                        : "text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-100"
                    }`}
                  >
                    {KIND_ICONS[option.value]}
                    <span>{t[option.labelKey]}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <label className="block">
            <span className="mb-1.5 block text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
              {t.board_field_title}
            </span>
            <input
              id="board-title-input"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              maxLength={140}
              autoFocus
              placeholder={t.board_title_placeholder}
              className="w-full rounded-2xl border border-zinc-200 bg-white px-3.5 py-2.5 text-sm font-semibold text-zinc-900 outline-none transition placeholder:font-normal placeholder:text-zinc-400 focus:border-zinc-400 focus:ring-4 focus:ring-zinc-900/5 dark:border-zinc-700 dark:bg-zinc-950/60 dark:text-zinc-50 dark:focus:border-zinc-500"
            />
            {touched && titleInvalid && (
              <span className="mt-1 block text-[10px] font-semibold text-red-600 dark:text-red-400">
                {t.board_field_title}: 2+
              </span>
            )}
          </label>

          <label className="block">
            <span className="mb-1.5 block text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
              {t.board_field_body}
            </span>
            <textarea
              id="board-body-input"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              maxLength={3000}
              rows={3}
              placeholder={t.board_body_placeholder}
              className="w-full resize-none rounded-2xl border border-zinc-200 bg-white px-3.5 py-2.5 text-xs leading-relaxed text-zinc-900 outline-none transition placeholder:text-zinc-400 focus:border-zinc-400 focus:ring-4 focus:ring-zinc-900/5 dark:border-zinc-700 dark:bg-zinc-950/60 dark:text-zinc-50 dark:focus:border-zinc-500"
            />
          </label>

          {kind !== "note" && (
            <label className="block">
              <span className="mb-1.5 block text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
                {t.board_field_date}
              </span>
              <input
                id="board-date-input"
                type="date"
                value={dateAt}
                onChange={(event) => setDateAt(event.target.value)}
                className="w-full rounded-2xl border border-zinc-200 bg-white px-3.5 py-2.5 text-sm font-semibold text-zinc-900 outline-none transition focus:border-zinc-400 focus:ring-4 focus:ring-zinc-900/5 dark:border-zinc-700 dark:bg-zinc-950/60 dark:text-zinc-50 dark:[color-scheme:dark] dark:focus:border-zinc-500"
              />
              {touched && dateInvalid && (
                <span className="mt-1 block text-[10px] font-semibold text-red-600 dark:text-red-400">
                  {t.board_field_date}
                </span>
              )}
            </label>
          )}

          <div>
            <span className="mb-2 block text-[11px] font-bold text-zinc-500 dark:text-zinc-400">
              {t.board_field_color}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {EVENT_COLOR_OPTIONS.map((option) => {
                const active = color === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => setColor(option.value)}
                    title={t[option.labelKey]}
                    aria-label={t[option.labelKey]}
                    aria-pressed={active}
                    className={`flex h-8 w-8 items-center justify-center rounded-full ring-2 ring-offset-2 ring-offset-white transition dark:ring-offset-zinc-900 ${
                      active ? "ring-zinc-900 dark:ring-zinc-100" : "ring-transparent hover:ring-zinc-300"
                    } ${option.swatch}`}
                  >
                    {active && <Check className="h-4 w-4 text-white" />}
                  </button>
                );
              })}
            </div>
          </div>

          <label className="flex cursor-pointer items-center justify-between gap-3 rounded-2xl border border-zinc-200 bg-zinc-50/70 px-3.5 py-3 dark:border-zinc-700 dark:bg-zinc-800/50">
            <span>
              <span className="block text-xs font-bold text-zinc-800 dark:text-zinc-100">
                {t.board_pin}
              </span>
              <span className="block text-[10px] text-zinc-500 dark:text-zinc-400">
                {t.board_pinned}
              </span>
            </span>
            <input
              id="board-pinned-input"
              type="checkbox"
              checked={pinned}
              onChange={(event) => setPinned(event.target.checked)}
              className="h-4 w-4 rounded border-zinc-300 text-zinc-900 focus:ring-zinc-400 dark:border-zinc-600 dark:bg-zinc-800"
            />
          </label>

          <div className="flex gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="flex-1 rounded-2xl bg-white px-4 py-2.5 text-xs font-bold text-zinc-700 ring-1 ring-zinc-200 transition hover:bg-zinc-50 disabled:opacity-50 dark:bg-zinc-800 dark:text-zinc-200 dark:ring-zinc-700 dark:hover:bg-zinc-700"
            >
              {t.board_cancel}
            </button>
            <button
              id="board-save-btn"
              type="submit"
              disabled={!canSubmit}
              className="flex-1 rounded-2xl bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/20 transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
            >
              {saving ? `${t.board_save}…` : t.board_save}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
