import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarDays,
  CalendarPlus,
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  Download,
  Plus,
  Printer,
  RefreshCw,
  Upload,
  Sparkles,
} from "lucide-react";
import { useAuth } from "../store/AuthContext.tsx";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";
import type {
  CalendarConflict,
  CalendarItem,
  CalendarItemKind,
  CalendarSource,
  RsvpStatus,
} from "../types.ts";
import { ApiError, apiClient, type PersonalEventPayload } from "../api/client.ts";
import { getLocalizedApiError } from "../utils/errorMessages.ts";
import {
  addDays,
  countHidden,
  filterCalendarItems,
  findConflicts,
  formatDayTitle,
  formatTimeRange,
  formatWeekTitle,
  itemOverlapsDay,
  localDayKey,
  nextItem,
  shiftAnchor,
  sourceKeyOf,
  weekDaysOf,
  type CalendarView,
} from "../utils/myCalendar.ts";
import { isRtlLanguage, localeFor } from "../i18n/languages.ts";
import { DayTimeline } from "../components/calendar/DayTimeline.tsx";
import { WeekTimeline } from "../components/calendar/WeekTimeline.tsx";
import { CalendarItemSheet } from "../components/calendar/CalendarItemSheet.tsx";
import { PersonalEventEditor } from "../components/calendar/PersonalEventEditor.tsx";
import { CalendarSourcesCard } from "../components/calendar/CalendarSourcesCard.tsx";
import { ConfirmModal, type ConfirmModalState } from "../components/ConfirmModal.tsx";
import { CalendarFeedCard } from "../components/calendar/CalendarFeedCard.tsx";
import { TelegramDigestCard } from "../components/calendar/TelegramDigestCard.tsx";
import { ScheduleImportDialog } from "../components/calendar/ScheduleImportDialog.tsx";
import { IcsImportDialog } from "../components/calendar/IcsImportDialog.tsx";
import type { ScheduleCsvRow } from "../utils/scheduleCsv.ts";

interface MyCalendarPageProps {
  focusEventId?: string | null;
  onFocusConsumed?: () => void;
  onOpenClassroom?: (classroomId: string) => void;
}

interface EditorState {
  item: CalendarItem | null;
  date: Date;
  hour: number;
}

const ALL_KINDS = new Set<CalendarItemKind>();

function readEventFromHash(): string | null {
  const query = (window.location.hash || "").split("?")[1];
  if (!query) return null;
  const value = new URLSearchParams(query).get("event");
  return value || null;
}

function rangeFor(view: CalendarView, anchor: Date): { from: Date; to: Date } {
  if (view === "day") {
    return { from: addDays(anchor, -1), to: addDays(anchor, 2) };
  }
  const days = weekDaysOf(anchor);
  return { from: addDays(days[0], -1), to: addDays(days[6], 2) };
}

export const MyCalendarPage: React.FC<MyCalendarPageProps> = ({
  focusEventId = null,
  onFocusConsumed,
  onOpenClassroom,
}) => {
  const { classrooms } = useAuth();
  const { lang, t } = useThemeLanguage();
  const [view, setView] = useState<CalendarView>("day");
  const [anchor, setAnchor] = useState(() => new Date());
  const [items, setItems] = useState<CalendarItem[]>([]);
  const [sources, setSources] = useState<CalendarSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedDownloadBusy, setFeedDownloadBusy] = useState(false);
  const [selected, setSelected] = useState<CalendarItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [sourceFilter, setSourceFilter] = useState<Set<string>>(new Set());
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmModalState | null>(null);
  const [sourcesError, setSourcesError] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [icsOpen, setIcsOpen] = useState(false);
  const [sourceBusy, setSourceBusy] = useState<string | null>(null);
  const [pendingFocus, setPendingFocus] = useState<string | null>(
    () => focusEventId || readEventFromHash()
  );

  const range = useMemo(() => rangeFor(view, anchor), [view, anchor]);
  const weekDays = useMemo(() => weekDaysOf(anchor), [anchor]);
  const locale = localeFor(lang);
  const isRtl = isRtlLanguage(lang);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      try {
        const data = await apiClient.listMyCalendar(
          range.from.toISOString(),
          range.to.toISOString(),
          signal
        );
        if (signal?.aborted) return;
        setItems(data.items);
        setSources(data.sources);
      } catch (err) {
        if ((err as { name?: string })?.name === "AbortError") return;
        if (!signal?.aborted) setError(getLocalizedApiError(err, lang, t.error_generic));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [range.from, range.to, lang, t.error_generic]
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  // A push can arrive while the page is already open: the app keeps a single
  // screen, so the prop changes without remounting this component.
  useEffect(() => {
    if (focusEventId) setPendingFocus(focusEventId);
  }, [focusEventId]);

  useEffect(() => {
    const onHashChange = () => {
      const id = readEventFromHash();
      if (id) setPendingFocus(id);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    if (!pendingFocus) return;
    let active = true;
    const findLoaded = () => {
      const found = items.find((item) => item.id === pendingFocus);
      if (found) {
        setAnchor(new Date(found.starts_at));
        setSelected(found);
        setPendingFocus(null);
        onFocusConsumed?.();
        return true;
      }
      return false;
    };
    if (findLoaded()) return;
    // A push can point at an event outside the currently loaded window.
    const loadOne = async () => {
      for (const kind of ["class", "personal", "external"] as CalendarItemKind[]) {
        try {
          const { item } = await apiClient.getMyCalendarItem(kind, pendingFocus);
          if (!active) return;
          setAnchor(new Date(item.starts_at));
          setSelected(item);
          setPendingFocus(null);
          onFocusConsumed?.();
          return;
        } catch (err) {
          if (err instanceof ApiError && err.status === 404) continue;
          break;
        }
      }
      if (active) setPendingFocus(null);
    };
    void loadOne();
    return () => {
      active = false;
    };
    // `items` is intentionally read once after a reload; the effect must not
    // re-run on every list change or it would reopen a closed card.
  }, [pendingFocus, items]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the open card in sync after a refresh or an optimistic update.
  useEffect(() => {
    if (!selected) return;
    const fresh = items.find((item) => item.id === selected.id && item.kind === selected.kind);
    if (fresh && fresh !== selected) setSelected(fresh);
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps

  const visibleItems = useMemo(
    () =>
      filterCalendarItems(items, {
        showHidden,
        kinds: ALL_KINDS,
        sourceIds: sourceFilter,
      }),
    [items, showHidden, sourceFilter]
  );

  const dayItems = useMemo(
    () => visibleItems.filter((item) => itemOverlapsDay(item, anchor)),
    [visibleItems, anchor]
  );
  const conflicts = useMemo(() => findConflicts(dayItems), [dayItems]);
  const hiddenCount = useMemo(() => countHidden(items), [items]);
  const upcoming = useMemo(() => {
    const today = localDayKey(anchor) === localDayKey(new Date());
    return today ? nextItem(items) : null;
  }, [items, anchor]);

  const patchItemLocally = useCallback(
    (kind: CalendarItemKind, id: string, patch: Partial<CalendarItem>) => {
      setItems((previous) =>
        previous.map((item) => (item.kind === kind && item.id === id ? { ...item, ...patch } : item))
      );
      setSelected((previous) =>
        previous && previous.kind === kind && previous.id === id
          ? { ...previous, ...patch }
          : previous
      );
    },
    []
  );

  const handleToggleState = useCallback(
    async (item: CalendarItem, patch: { hidden?: boolean; pinned?: boolean; note?: string | null }) => {
      setBusy(true);
      try {
        const state = await apiClient.setCalendarItemState(item.kind, item.id, patch);
        patchItemLocally(item.kind, item.id, state);
      } catch (err) {
        setError(getLocalizedApiError(err, lang, t.error_generic));
      } finally {
        setBusy(false);
      }
    },
    [lang, patchItemLocally, t.error_generic]
  );

  const handleRsvp = useCallback(
    async (item: CalendarItem, status: RsvpStatus | null) => {
      if (!item.classroom_id) return;
      setBusy(true);
      try {
        const result = await apiClient.setEventRsvp(item.classroom_id, item.id, status);
        patchItemLocally("class", item.id, {
          going_count: result.going_count,
          not_going_count: result.not_going_count,
          my_rsvp: result.my_rsvp,
        });
      } catch (err) {
        setError(getLocalizedApiError(err, lang, t.error_generic));
      } finally {
        setBusy(false);
      }
    },
    [lang, patchItemLocally, t.error_generic]
  );

  const openEditor = (date: Date, hour: number, item: CalendarItem | null = null) => {
    setEditor({ date, hour, item });
  };

  const handleSavePersonalEvent = async (payload: PersonalEventPayload) => {
    if (editor?.item) {
      await apiClient.updatePersonalEvent(editor.item.id, payload);
    } else {
      await apiClient.createPersonalEvent(payload);
    }
    setEditor(null);
    await load();
  };

  const handleDeletePersonalEvent = (item: CalendarItem) => {
    setConfirmState({
      title: t.delete_event_title,
      message: t.delete_event_desc,
      confirmLabel: t.delete,
      onConfirm: async () => {
        try {
          await apiClient.deletePersonalEvent(item.id);
          setSelected(null);
          await load();
        } catch (err) {
          setError(getLocalizedApiError(err, lang, t.error_generic));
        }
      },
    });
  };

  const toggleSourceFilter = (key: string) => {
    setSourceFilter((previous) => {
      const next = new Set(previous);
      if (next.size === 0) {
        next.add(key);
        return next;
      }
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const sourceChips = useMemo(() => {
    const chips: Array<{ key: string; label: string }> = [
      { key: "personal", label: t.personal },
    ];
    for (const classroom of classrooms) {
      chips.push({ key: `class:${classroom.id}`, label: classroom.name });
    }
    for (const source of sources) {
      chips.push({ key: `external:${source.id}`, label: source.name });
    }
    return chips;
  }, [classrooms, sources, t.personal]);

  const handleAddSource = async (url: string, name: string) => {
    setSourcesError(null);
    const result = await apiClient.addCalendarSource({ url, name: name || undefined });
    if (!result.sync.ok) {
      setSourcesError(result.sync.error || t.subscription_error_hint);
    }
    await load();
  };

  const handleSyncSource = async (sourceId: string) => {
    setSourceBusy(sourceId);
    setSourcesError(null);
    try {
      const result = await apiClient.syncCalendarSource(sourceId);
      if (!result.sync.ok) setSourcesError(result.sync.error || t.subscription_error_hint);
      await load();
    } catch (err) {
      setSourcesError(getLocalizedApiError(err, lang, t.error_generic));
    } finally {
      setSourceBusy(null);
    }
  };

  const handleDeleteSource = async (sourceId: string) => {
    setSourceBusy(sourceId);
    try {
      await apiClient.deleteCalendarSource(sourceId);
      setSourceFilter((previous) => {
        const next = new Set(previous);
        next.delete(`external:${sourceId}`);
        return next;
      });
      await load();
    } catch (err) {
      setSourcesError(getLocalizedApiError(err, lang, t.error_generic));
    } finally {
      setSourceBusy(null);
    }
  };

  const handleQuickFeedDownload = async () => {
    if (feedDownloadBusy) return;
    setFeedDownloadBusy(true);
    setError(null);
    try {
      let info = await apiClient.getCalendarFeed();
      if (!info.url) {
        info = await apiClient.createCalendarFeed(false);
      }
      if (!info.url) throw new Error("FEED_URL_MISSING");
      const link = document.createElement("a");
      link.href = `${info.url}${info.url.includes("?") ? "&" : "?"}download=1`;
      link.download = "interactive-calendar.ics";
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (err) {
      setError(getLocalizedApiError(err, lang, t.error_generic));
    } finally {
      setFeedDownloadBusy(false);
    }
  };

  const title = view === "day" ? formatDayTitle(anchor, lang) : formatWeekTitle(weekDays, lang);
  const todayKey = localDayKey(new Date());
  const isToday = view === "day" && localDayKey(anchor) === todayKey;

  const handleImportIcs = async (ics: string) => {
    const response = await apiClient.importIcs(ics);
    await load();
    return response;
  };

  const handleImportSchedule = async (rows: ScheduleCsvRow[]): Promise<number> => {
    let created = 0;
    for (const row of rows) {
      await apiClient.createPersonalEvent({
        title: row.title,
        starts_at: row.starts_at,
        ends_at: row.ends_at,
        all_day: false,
      });
      created += 1;
    }
    await load();
    return created;
  };

  const allSourcesLabel = t.filter_all;
  const hasAnything = items.length > 0 || sources.length > 0 || classrooms.length > 0;

  return (
    <div className="space-y-3 sm:space-y-4">
      {/* Paper heading: the screen toolbar is hidden, the date range is not */}
      <div
        id="my-calendar-print-header"
        className="hidden break-inside-avoid border-b border-zinc-300 pb-2 print:block"
      >
        <p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-zinc-500">
          {t.my_calendar}
        </p>
        <p className="mt-0.5 text-[13px] font-extrabold capitalize tracking-tight text-black">{title}</p>
        <p className="mt-0.5 text-[10px] font-bold text-zinc-600">
          {view === "day" ? t.day : t.week}
        </p>
      </div>

      {/* Page heading */}
      <div className="flex items-start justify-between gap-3 print:hidden">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-lg font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 sm:text-xl">
            <CalendarDays className="h-5 w-5 shrink-0 text-zinc-400 dark:text-zinc-500" />
            {t.my_calendar}
          </h1>
          <p className="mt-0.5 hidden text-xs text-zinc-500 dark:text-zinc-400 sm:block">
            {t.my_calendar_subtitle}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            id="calendar-download-quick"
            type="button"
            onClick={() => void handleQuickFeedDownload()}
            disabled={feedDownloadBusy}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-2.5 text-xs font-bold text-zinc-700 transition hover:bg-zinc-100 disabled:opacity-60 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700 sm:px-3 print:hidden"
            title={t.calendar_download}
            aria-label={t.calendar_download}
          >
            <Download className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">{t.calendar_download}</span>
          </button>
          <button
            id="ics-import-open"
            type="button"
            onClick={() => setIcsOpen(true)}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-2.5 text-xs font-bold text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700 sm:px-3 print:hidden"
            title={t.ics_import_title}
            aria-label={t.ics_import_title}
          >
            <CalendarPlus className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">{t.ics_import_short}</span>
          </button>
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-2.5 text-xs font-bold text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700 sm:px-3 print:hidden"
            title={t.schedule_import}
            aria-label={t.schedule_import}
          >
            <Upload className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">{t.schedule_import}</span>
          </button>
          <button
            id="print-my-calendar-btn"
            type="button"
            onClick={() => window.print()}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-2.5 text-xs font-bold text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700 sm:min-h-10 sm:px-3 print:hidden"
            title={t.print_schedule}
            aria-label={t.print_schedule}
          >
            <Printer className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t.print_schedule}</span>
          </button>
          <button
            type="button"
            onClick={() => openEditor(anchor, new Date().getHours())}
            className="hidden min-h-10 items-center gap-1.5 rounded-full bg-zinc-900 px-3.5 text-xs font-bold text-white shadow-sm transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 sm:inline-flex print:hidden"
          >
            <Plus className="h-3.5 w-3.5" />
            {t.add_event}
          </button>
        </div>
      </div>

      {/* Period bar */}
      <div className="space-y-2 rounded-[24px] border border-zinc-200 bg-white p-2 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 sm:p-3 print:hidden">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setAnchor((current) => shiftAnchor(current, view, -1))}
              className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-900 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700 sm:h-10 sm:w-10 sm:rounded-full"
              aria-label={t.previous}
              title={t.previous}
            >
              {isRtl ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={() => setAnchor(new Date())}
              disabled={isToday && view === "day"}
              className="inline-flex min-h-11 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-xs font-bold text-zinc-900 transition hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700 sm:min-h-10 sm:rounded-full"
            >
              {t.today}
            </button>
            <button
              type="button"
              onClick={() => setAnchor((current) => shiftAnchor(current, view, 1))}
              className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-zinc-200 bg-zinc-50 text-zinc-900 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700 sm:h-10 sm:w-10 sm:rounded-full"
              aria-label={t.next}
              title={t.next}
            >
              {isRtl ? <ChevronLeft className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
            </button>
          </div>

          <h2 className="min-w-0 flex-1 truncate text-sm font-extrabold capitalize tracking-tight text-zinc-900 dark:text-zinc-50 sm:text-base">
            {title}
          </h2>

          <div
            className="flex w-full items-center gap-0.5 rounded-xl border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-700 dark:bg-zinc-800 sm:w-auto"
            role="group"
            aria-label={t.my_calendar}
          >
            <button
              type="button"
              onClick={() => setView("day")}
              aria-pressed={view === "day"}
              className={`inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 text-[11px] font-bold transition sm:min-h-9 sm:flex-none ${
                view === "day"
                  ? "bg-zinc-900 text-white shadow-sm dark:bg-zinc-100 dark:text-zinc-900"
                  : "text-zinc-600 hover:bg-white dark:text-zinc-300 dark:hover:bg-zinc-700"
              }`}
            >
              <CalendarDays className="h-3.5 w-3.5" />
              {t.day}
            </button>
            <button
              type="button"
              onClick={() => setView("week")}
              aria-pressed={view === "week"}
              className={`inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 text-[11px] font-bold transition sm:min-h-9 sm:flex-none ${
                view === "week"
                  ? "bg-zinc-900 text-white shadow-sm dark:bg-zinc-100 dark:text-zinc-900"
                  : "text-zinc-600 hover:bg-white dark:text-zinc-300 dark:hover:bg-zinc-700"
              }`}
            >
              <CalendarRange className="h-3.5 w-3.5" />
              {t.week}
            </button>
          </div>
        </div>

        {/* Source filters */}
        {hasAnything && (
          <div
            className="no-scrollbar -mx-0.5 flex items-center gap-1.5 overflow-x-auto px-0.5"
            role="group"
            aria-label={t.filter_all}
          >
            <button
              type="button"
              onClick={() => setSourceFilter(new Set())}
              aria-pressed={sourceFilter.size === 0}
              className={`min-h-10 shrink-0 rounded-full border px-3 text-[11px] font-bold transition sm:min-h-9 ${
                sourceFilter.size === 0
                  ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                  : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
              }`}
            >
              {allSourcesLabel}
            </button>
            {sourceChips.map((chip) => {
              const active = sourceFilter.has(chip.key);
              return (
                <button
                  key={chip.key}
                  type="button"
                  onClick={() => toggleSourceFilter(chip.key)}
                  aria-pressed={active}
                  className={`min-h-10 max-w-[180px] shrink-0 truncate rounded-full border px-3 text-[11px] font-bold transition sm:min-h-9 ${
                    active
                      ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                      : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
                  }`}
                >
                  {chip.label}
                </button>
              );
            })}
            {hiddenCount > 0 && (
              <button
                type="button"
                onClick={() => setShowHidden((value) => !value)}
                aria-pressed={showHidden}
                className={`min-h-10 shrink-0 rounded-full border px-3 text-[11px] font-bold transition sm:min-h-9 ${
                  showHidden
                    ? "border-zinc-500 bg-zinc-200 text-zinc-900 dark:border-zinc-400 dark:bg-zinc-700 dark:text-zinc-100"
                    : "border-dashed border-zinc-300 bg-white text-zinc-500 hover:border-zinc-400 dark:border-zinc-600 dark:bg-zinc-900 dark:text-zinc-400"
                }`}
              >
                {t.hidden_items} · {hiddenCount}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Conflicts — the time-management warning block */}
      {conflicts.length > 0 ? (
        <section
          className="rounded-[20px] border border-amber-300 bg-amber-50 px-3 py-2.5 dark:border-amber-700/60 dark:bg-amber-950/30 print:hidden"
          aria-live="polite"
          data-testid="conflicts-panel"
        >
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" />
            <h3 className="text-xs font-extrabold text-amber-900 dark:text-amber-100">
              {t.conflicts_title} · {conflicts.length}
            </h3>
          </div>
          <ul className="mt-1.5 space-y-1">
            {conflicts.slice(0, 3).map((conflict, index) => (
              <li key={`${conflict.first.id}-${conflict.second.id}-${index}`}>
                <button
                  type="button"
                  onClick={() => setSelected(conflict.first)}
                  className="flex w-full items-baseline gap-2 rounded-lg px-1 py-0.5 text-left text-[11px] font-semibold text-amber-900 hover:bg-amber-100/70 dark:text-amber-100 dark:hover:bg-amber-900/30"
                >
                  <span className="shrink-0 font-mono text-[10px] tabular-nums opacity-80">
                    {new Date(conflict.starts_at).toLocaleTimeString(locale, {
                      hour: "2-digit",
                      minute: "2-digit",
                      hour12: false,
                    })}
                  </span>
                  <span className="min-w-0 truncate">
                    {t.conflict_pair
                      .replace("{a}", conflict.first.title)
                      .replace("{b}", conflict.second.title)
                      .replace("{minutes}", String(conflict.minutes))}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {conflicts.length > 3 && (
            <p className="mt-1 px-1 text-[10px] font-bold text-amber-800 dark:text-amber-200">
              +{conflicts.length - 3}
            </p>
          )}
          <p className="mt-1.5 px-1 text-[10px] leading-relaxed text-amber-800/90 dark:text-amber-200/80">
            {t.conflicts_advice}
          </p>
        </section>
      ) : dayItems.length > 1 && view === "day" ? (
        <p className="px-1 text-[10px] font-semibold text-emerald-700 dark:text-emerald-400 print:hidden">
          {t.conflicts_none}
        </p>
      ) : null}

      {/* Counts / next up */}
      {view === "day" && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-[10px] font-semibold text-zinc-500 dark:text-zinc-400 print:hidden">
          <span>
            {t.calendar_today_summary
              .replace("{events}", String(dayItems.length))
              .replace("{conflicts}", String(conflicts.length))}
          </span>
          {upcoming && upcoming.id !== selected?.id && (
            <button
              type="button"
              onClick={() => setSelected(upcoming)}
              className="inline-flex min-w-0 items-center gap-1 text-zinc-600 hover:text-zinc-900 dark:text-zinc-300 dark:hover:text-zinc-100"
            >
              <Sparkles className="h-3 w-3 shrink-0" />
              <span className="truncate">
                {upcoming.title} · {formatTimeRange(upcoming, locale) || t.all_day}
              </span>
            </button>
          )}
        </div>
      )}

      {error && (
        <div
          className="flex items-center justify-between gap-2 rounded-xl bg-rose-50 px-3 py-2 text-[11px] font-bold text-rose-700 dark:bg-rose-950/40 dark:text-rose-200 print:hidden"
          role="alert"
        >
          <span className="min-w-0">{error}</span>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-rose-300 px-2 py-1 dark:border-rose-800"
          >
            <RefreshCw className="h-3 w-3" />
            {t.subscription_sync}
          </button>
        </div>
      )}

      {loading && items.length === 0 ? (
        <div className="space-y-2 rounded-[24px] border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          {Array.from({ length: 5 }, (_, index) => (
            <div
              key={index}
              className="h-11 animate-pulse rounded-xl bg-zinc-100 dark:bg-zinc-800"
            />
          ))}
        </div>
      ) : view === "day" ? (
        <DayTimeline
          date={anchor}
          items={dayItems}
          conflicts={conflicts}
          lang={lang}
          t={t}
          onCreateAt={(date, hour) => openEditor(date, hour)}
          onSelectItem={setSelected}
        />
      ) : (
        <WeekTimeline
          weekDays={weekDays}
          items={visibleItems}
          conflicts={findConflicts(
            visibleItems.filter((item) => weekDays.some((day) => itemOverlapsDay(item, day)))
          )}
          lang={lang}
          t={t}
          onSelectItem={setSelected}
          onCreateAt={(date, hour) => openEditor(date, hour)}
          onOpenDay={(day) => {
            setAnchor(day);
            setView("day");
          }}
        />
      )}

      <div
        id="my-calendar-print-footer"
        className="hidden break-inside-avoid border-t border-zinc-400 pt-2 print:block"
      >
        <div className="flex items-end justify-between gap-6">
          <div className="min-w-0">
            <p className="text-[9px] font-extrabold uppercase tracking-[0.18em] text-zinc-500">
              {t.my_calendar}
            </p>
            <p className="mt-0.5 truncate text-sm font-extrabold text-black">{title}</p>
            <p className="text-[10px] font-semibold text-zinc-600">
              {view === "day" ? t.day : t.week}
            </p>
          </div>
          <div className="shrink-0 text-[10px] font-semibold text-zinc-700">
            <p>{t.print_signature}: ______________________</p>
            <p className="mt-1.5">{t.print_date}: «____» ____________ 20___</p>
          </div>
        </div>
      </div>

      {view === "day" && dayItems.length === 0 && (
        <div className="flex flex-wrap gap-2 print:hidden">
          <button
            type="button"
            onClick={() => openEditor(anchor, new Date().getHours())}
            className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-xl bg-zinc-900 px-3 text-xs font-bold text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
          >
            <Plus className="h-3.5 w-3.5" />
            {t.add_personal_event}
          </button>
        </div>
      )}

      <div className="space-y-3 print:hidden">
        <CalendarFeedCard collapsible />

        <TelegramDigestCard />

        <CalendarSourcesCard
        sources={sources}
        lang={lang}
        t={t}
        busyId={sourceBusy}
        error={sourcesError}
        onAdd={handleAddSource}
        onSync={handleSyncSource}
          onDelete={handleDeleteSource}
        />
      </div>

      <CalendarItemSheet
        item={selected}
        lang={lang}
        t={t}
        busy={busy}
        onClose={() => setSelected(null)}
        onToggleState={(patch) => {
          if (selected) void handleToggleState(selected, patch);
        }}
        onRsvp={(status) => {
          if (selected) void handleRsvp(selected, status);
        }}
        onEdit={(item) => {
          setSelected(null);
          openEditor(new Date(item.starts_at), new Date(item.starts_at).getHours(), item);
        }}
        onDelete={handleDeletePersonalEvent}
        onOpenGroup={(item) => {
          if (item.classroom_id) onOpenClassroom?.(item.classroom_id);
        }}
      />

      <button
        type="button"
        onClick={() => openEditor(anchor, new Date().getHours())}
        className="fixed bottom-[calc(5.5rem+env(safe-area-inset-bottom))] end-4 z-30 inline-flex h-14 items-center gap-2 rounded-2xl bg-zinc-900 px-4 text-xs font-extrabold text-white shadow-[0_12px_30px_-12px_rgba(24,24,27,0.7)] transition active:scale-95 dark:bg-zinc-100 dark:text-zinc-900 sm:hidden print:hidden"
        aria-label={t.add_event}
      >
        <Plus className="h-4 w-4" />
        {t.add_event}
      </button>

      <ScheduleImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImport={handleImportSchedule}
      />

      <IcsImportDialog
        open={icsOpen}
        onClose={() => setIcsOpen(false)}
        onImport={handleImportIcs}
      />

      <PersonalEventEditor
        open={editor !== null}
        initial={editor?.item ?? null}
        defaultDate={editor?.date ?? anchor}
        defaultHour={editor?.hour ?? 10}
        t={t}
        onClose={() => setEditor(null)}
        onSave={handleSavePersonalEvent}
      />

      <ConfirmModal
        id="my-calendar-confirm-modal"
        state={confirmState}
        cancelLabel={t.cancel}
        onClose={() => setConfirmState(null)}
      />
    </div>
  );
};
