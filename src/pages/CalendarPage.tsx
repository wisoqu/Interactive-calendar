import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../store/AuthContext.tsx";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";
import type {
  BirthdayOccurrence,
  CalendarEvent,
  ClassMember,
  ClassScheduleImage,
  EventAudience,
  EventColor,
  EventType,
  RsvpStatus,
} from "../types.ts";
import { ApiError, apiClient } from "../api/client.ts";
import { getLocalizedApiError } from "../utils/errorMessages.ts";
import {
  formatLocalDatePart,
  formatLocalInput,
  getMonthGridCells,
  getMonthName,
  getWeekDays,
  shiftCalendarPeriod,
} from "../utils/calendarDate.ts";
import { periodDirection } from "../utils/swipe.ts";
import { ConfirmModal, type ConfirmModalState } from "../components/ConfirmModal.tsx";
import { EventViewModal } from "../components/calendar/EventViewModal.tsx";
import { EventEditorModal } from "../components/calendar/EventEditorModal.tsx";
import { isRtlLanguage, localeFor } from "../i18n/languages.ts";
import { MonthGridView } from "../components/calendar/MonthGridView.tsx";
import { WeekGridView } from "../components/calendar/WeekGridView.tsx";
import { WeekAgendaView } from "../components/calendar/WeekAgendaView.tsx";
import { CalendarFeedCard } from "../components/calendar/CalendarFeedCard.tsx";
import { SchedulePhotoBar } from "../components/calendar/SchedulePhotoBar.tsx";
import { BirthdayStrip } from "../components/calendar/BirthdayStrip.tsx";
import { SchedulePhotoDialog } from "../components/calendar/SchedulePhotoDialog.tsx";
import {
  EventListView,
  type EventListFilter,
} from "../components/calendar/EventListView.tsx";
import { EVENT_TYPE_OPTIONS } from "../utils/eventTypes.ts";
import {
  Calendar as CalendarIcon,
  CalendarDays,
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  Layers,
  List,
  Printer,
  Plus,
  ImagePlus,
} from "lucide-react";

interface EditorDraft {
  editingEventId: string | null;
  title: string;
  desc: string;
  startsAt: string;
  endsAt: string;
  color: EventColor;
  eventType: EventType;
  audience: EventAudience;
  recipientIds: string[];
  reminderMinutes: number | null;
  reminderChannels: Array<"push" | "email">;
}

type ViewMode = "grid" | "week" | "agenda" | "list";

function emptyDraft(startsAt: string, endsAt: string): EditorDraft {
  return {
    editingEventId: null,
    title: "",
    desc: "",
    startsAt,
    endsAt,
    color: "zinc",
    eventType: "general",
    audience: "class",
    recipientIds: [],
    reminderMinutes: null,
    reminderChannels: ["push"],
  };
}

export const CalendarPage: React.FC = () => {
  const { currentClassroom, refreshClassrooms } = useAuth();
  const { lang, t } = useThemeLanguage();
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [members, setMembers] = useState<ClassMember[]>([]);
  const [scheduleImages, setScheduleImages] = useState<ClassScheduleImage[]>([]);
  const [birthdays, setBirthdays] = useState<BirthdayOccurrence[]>([]);
  const [scheduleDialogDate, setScheduleDialogDate] = useState<Date | null>(null);
  const [scheduleDialogImage, setScheduleDialogImage] = useState<ClassScheduleImage | null>(null);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [listFilter, setListFilter] = useState<EventListFilter>("upcoming");
  const [typeFilter, setTypeFilter] = useState<EventType | "all">("all");
  const [currentDate, setCurrentDate] = useState(new Date());

  const [editorDraft, setEditorDraft] = useState<EditorDraft | null>(null);
  const [viewingEvent, setViewingEvent] = useState<CalendarEvent | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmModalState | null>(null);

  const fetchEvents = useCallback(
    async (signal?: AbortSignal) => {
      if (!currentClassroom) return;
      setLoading(true);
      setPageError(null);
      try {
        const list = await apiClient.listEvents(currentClassroom.id, { signal });
        if (!signal?.aborted) {
          setEvents(list);
          setViewingEvent((previous) =>
            previous ? list.find((event) => event.id === previous.id) || previous : previous
          );
        }
      } catch (err: unknown) {
        if ((err as { name?: string })?.name === "AbortError") return;
        if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
          await refreshClassrooms();
        }
        setPageError(getLocalizedApiError(err, lang, t.error_generic));
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [currentClassroom?.id, lang, refreshClassrooms]
  );

  useEffect(() => {
    const controller = new AbortController();
    fetchEvents(controller.signal);
    return () => controller.abort();
  }, [fetchEvents]);

  useEffect(() => {
    if (!editorDraft || !currentClassroom) return;
    let active = true;
    apiClient
      .listMembers(currentClassroom.id)
      .then((list) => {
        if (active) setMembers(list);
      })
      .catch(() => {
        if (active) setMembers([]);
      });
    return () => {
      active = false;
    };
  }, [editorDraft !== null, currentClassroom?.id]);

  const canManage =
    currentClassroom?.user_role === "owner" || currentClassroom?.user_role === "admin";
  // Creating is a separate permission: owners can let ordinary members add
  // lessons in classroom settings. Editing/deleting stays owner/admin-only.
  const canCreate = canManage || Boolean(currentClassroom?.members_can_create_events);

  const handleOpenCreateForm = () => {
    const now = new Date();
    now.setMinutes(0, 0, 0);
    const future = new Date(now.getTime() + 60 * 60 * 1000);
    setEditorDraft(
      emptyDraft(formatLocalInput(now.toISOString()), formatLocalInput(future.toISOString()))
    );
  };

  const handleOpenCreateFormForDate = (date: Date, defaultHour = 10) => {
    const target = new Date(date.getFullYear(), date.getMonth(), date.getDate(), defaultHour, 0);
    const future = new Date(target.getTime() + 60 * 60 * 1000);
    setEditorDraft(
      emptyDraft(formatLocalInput(target.toISOString()), formatLocalInput(future.toISOString()))
    );
  };

  const handleOpenEditForm = (ev: CalendarEvent) => {
    setEditorDraft({
      editingEventId: ev.id,
      title: ev.title,
      desc: ev.description || "",
      startsAt: formatLocalInput(ev.starts_at),
      endsAt: formatLocalInput(ev.ends_at),
      color: ev.color ?? "zinc",
      eventType: ev.event_type ?? "general",
      audience: ev.audience ?? "class",
      recipientIds: ev.recipient_ids ?? [],
      reminderMinutes: ev.reminder_minutes ?? null,
      reminderChannels:
        ev.reminder_channels && ev.reminder_channels.length > 0
          ? ev.reminder_channels
          : ["push"],
    });
  };

  const handleSelectEventItem = (ev: CalendarEvent) => {
    if (canManage) {
      handleOpenEditForm(ev);
    } else {
      setViewingEvent(ev);
    }
  };

  const handleSaveEvent = async (payload: {
    title: string;
    description: string;
    startsAtIso: string;
    endsAtIso: string;
    color: EventColor;
    eventType: EventType;
    audience: EventAudience;
    recipientIds: string[];
    reminderMinutes: number | null;
    reminderChannels: Array<"push" | "email">;
    recurrence?: {
      until: string;
      weekdays: number[];
      timezone: string;
    };
  }) => {
    if (!currentClassroom) return;
    const body = {
      title: payload.title,
      description: payload.description,
      starts_at: payload.startsAtIso,
      ends_at: payload.endsAtIso,
      color: payload.color,
      event_type: payload.eventType,
      audience: payload.audience,
      recipient_ids: payload.audience === "subgroup" ? payload.recipientIds : [],
      reminder_minutes: payload.reminderMinutes,
      reminder_channels: payload.reminderChannels,
      ...(payload.recurrence ? { recurrence: payload.recurrence } : {}),
    };
    try {
      if (editorDraft?.editingEventId) {
        await apiClient.updateEvent(currentClassroom.id, editorDraft.editingEventId, body);
      } else {
        await apiClient.createEvent(currentClassroom.id, body);
      }

      setEditorDraft(null);
      await fetchEvents();
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        await refreshClassrooms();
      }
      throw new Error(getLocalizedApiError(err, lang, t.error_generic));
    }
  };

  const handleDelete = (eventId: string) => {
    if (!currentClassroom) return;
    setConfirmState({
      title: t.delete_event_title,
      message: t.delete_event_desc,
      confirmLabel: t.delete,
      onConfirm: async () => {
        setPageError(null);
        try {
          await apiClient.deleteEvent(currentClassroom.id, eventId);
          setEditorDraft(null);
          setViewingEvent(null);
          await fetchEvents();
        } catch (err) {
          if (err instanceof ApiError && err.status === 403) {
            await refreshClassrooms();
          }
          setPageError(getLocalizedApiError(err, lang, t.error_generic));
        }
      },
    });
  };

  const handleDeleteSeries = (eventId: string) => {
    if (!currentClassroom) return;
    setConfirmState({
      title: t.series_delete,
      message: t.series_delete_desc,
      confirmLabel: t.delete,
      onConfirm: async () => {
        setPageError(null);
        try {
          await apiClient.deleteEventSeries(currentClassroom.id, eventId);
          setEditorDraft(null);
          setViewingEvent(null);
          await fetchEvents();
        } catch (err) {
          if (err instanceof ApiError && err.status === 403) {
            await refreshClassrooms();
          }
          setPageError(getLocalizedApiError(err, lang, t.error_generic));
        }
      },
    });
  };

  const handleRsvp = async (status: RsvpStatus | null) => {
    if (!currentClassroom || !viewingEvent) return;
    const result = await apiClient.setEventRsvp(currentClassroom.id, viewingEvent.id, status);
    const updated = {
      ...viewingEvent,
      going_count: result.going_count,
      not_going_count: result.not_going_count,
      my_rsvp: result.my_rsvp,
    };
    setViewingEvent(updated);
    setEvents((previous) =>
      previous.map((event) => (event.id === updated.id ? { ...event, ...updated } : event))
    );
  };

  const weekDays = getWeekDays(currentDate);
  const locale = localeFor(lang);
  const isRtl = isRtlLanguage(lang);

  const birthdayRange = useMemo(() => {
    const cells = getMonthGridCells(currentDate);
    const dates = [...cells.map((cell) => cell.date), ...weekDays];
    const start = dates.reduce((min, date) => (date < min ? date : min), dates[0]);
    const end = dates.reduce((max, date) => (date > max ? date : max), dates[0]);
    return { from: formatLocalDatePart(start), to: formatLocalDatePart(end) };
  }, [currentDate]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    // Never show the previous group's birthdays while the next request is in
    // flight, and never keep a stale month when the range request fails.
    setBirthdays([]);
  }, [currentClassroom?.id]);

  useEffect(() => {
    if (!currentClassroom) return;
    const controller = new AbortController();
    apiClient
      .listBirthdays(currentClassroom.id, birthdayRange.from, birthdayRange.to, controller.signal)
      .then((items) => {
        if (!controller.signal.aborted) setBirthdays(items);
      })
      .catch(() => {
        // Birthdays are supplementary and must not hide the calendar.
        if (!controller.signal.aborted) setBirthdays([]);
      });
    return () => controller.abort();
  }, [currentClassroom?.id, birthdayRange.from, birthdayRange.to]);

  useEffect(() => {
    if (!currentClassroom) return;
    const controller = new AbortController();
    apiClient
      .listScheduleImages(currentClassroom.id, {
        from: formatLocalDatePart(weekDays[0]),
        to: formatLocalDatePart(weekDays[6]),
        signal: controller.signal,
      })
      .then((images) => {
        if (!controller.signal.aborted) setScheduleImages(images);
      })
      .catch(() => {
        // The schedule strip is supplementary; a failure must not hide events.
      });
    return () => controller.abort();
  }, [currentClassroom?.id, currentDate]); // eslint-disable-line react-hooks/exhaustive-deps

  const openScheduleDialog = (date: Date) => {
    setScheduleDialogDate(date);
    setScheduleDialogImage(
      scheduleImages.find((image) => image.date_at === formatLocalDatePart(date)) || null
    );
    setScheduleError(null);
  };

  const saveScheduleImage = async (dateAt: string, dataUrl: string) => {
    if (!currentClassroom) return;
    setScheduleBusy(true);
    setScheduleError(null);
    try {
      const saved = await apiClient.uploadScheduleImage(currentClassroom.id, dateAt, dataUrl);
      setScheduleImages((previous) => [
        ...previous.filter((image) => image.date_at !== saved.date_at),
        saved,
      ]);
      setScheduleDialogImage(saved);
      setScheduleDialogDate(new Date(`${saved.date_at}T00:00:00`));
    } catch (err) {
      setScheduleError(getLocalizedApiError(err, lang, t.error_generic));
      throw err;
    } finally {
      setScheduleBusy(false);
    }
  };

  const deleteScheduleImage = async (image: ClassScheduleImage) => {
    if (!currentClassroom) return;
    setScheduleBusy(true);
    setScheduleError(null);
    try {
      await apiClient.deleteScheduleImage(currentClassroom.id, image.id);
      setScheduleImages((previous) => previous.filter((item) => item.id !== image.id));
      setScheduleDialogImage(null);
    } catch (err) {
      setScheduleError(getLocalizedApiError(err, lang, t.error_generic));
      throw err;
    } finally {
      setScheduleBusy(false);
    }
  };

  const filteredEvents = useMemo(
    () =>
      typeFilter === "all"
        ? events
        : events.filter((event) => (event.event_type || "general") === typeFilter),
    [events, typeFilter]
  );

  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);
  const suppressSwipeClickRef = useRef(false);
  const suppressSwipeTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (suppressSwipeTimerRef.current !== null) {
        window.clearTimeout(suppressSwipeTimerRef.current);
      }
    },
    []
  );

  const shiftPeriod = useCallback(
    (direction: -1 | 1) => {
      if (viewMode === "list") return;
      setCurrentDate((previous) =>
        shiftCalendarPeriod(previous, viewMode === "grid" ? "month" : "week", direction)
      );
    },
    [viewMode]
  );

  const handleCalendarTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    if (event.touches.length !== 1) {
      swipeStartRef.current = null;
      return;
    }
    const target = event.target as HTMLElement;
    if (target.closest("[data-swipe-ignore], input, textarea, select")) {
      swipeStartRef.current = null;
      return;
    }
    swipeStartRef.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
  };

  const handleCalendarTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!start || viewMode === "list") return;
    const target = event.target as HTMLElement;
    if (target.closest("[data-swipe-ignore], input, textarea, select")) return;
    const touch = event.changedTouches[0];
    if (!touch) return;
    const direction = periodDirection(
      touch.clientX - start.x,
      touch.clientY - start.y,
      isRtl
    );
    if (direction === 0) return;
    shiftPeriod(direction);
    // A pan across a day cell can still produce a synthetic click in some
    // browsers. Swallow exactly the click that follows this swipe.
    suppressSwipeClickRef.current = true;
    if (suppressSwipeTimerRef.current !== null) {
      window.clearTimeout(suppressSwipeTimerRef.current);
    }
    suppressSwipeTimerRef.current = window.setTimeout(() => {
      suppressSwipeClickRef.current = false;
      suppressSwipeTimerRef.current = null;
    }, 450);
  };

  if (!currentClassroom) {
    return (
      <div className="rounded-[28px] border border-zinc-200 bg-white p-12 text-center shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <CalendarIcon className="mx-auto h-10 w-10 text-zinc-400 dark:text-zinc-500" />
        <h3 className="mt-4 text-sm font-bold text-zinc-900 dark:text-zinc-100">
          {t.no_classroom_selected}
        </h3>
        <p className="mt-1.5 text-xs text-zinc-500 dark:text-zinc-400">{t.pick_classroom_desc}</p>
      </div>
    );
  }

  const printViewLabel = {
    grid: t.month,
    week: t.week,
    agenda: t.agenda,
    list: t.list,
  }[viewMode];
  const printPeriodLabel =
    viewMode === "grid"
      ? // getMonthName already includes the year.
        getMonthName(currentDate, lang)
      : viewMode === "list"
        ? // The list is not tied to the visible week; label its active filter.
          { upcoming: t.upcoming, all: t.all_events, past: t.past }[listFilter]
        : `${weekDays[0].toLocaleDateString(locale, {
            day: "numeric",
            month: "short",
          })} – ${weekDays[6].toLocaleDateString(locale, {
            day: "numeric",
            month: "short",
            year: "numeric",
          })}`;

  const viewButtonClass = (mode: ViewMode) =>
    `calendar-view-tab flex min-h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl px-2 py-2 text-[11px] font-bold transition-colors sm:min-h-0 sm:rounded-full sm:px-3 sm:text-xs ${
      viewMode === mode
        ? "bg-zinc-900 text-white shadow-sm shadow-zinc-900/25 dark:bg-zinc-100 dark:text-zinc-900 dark:shadow-black/20"
        : "text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
    }`;

  return (
    <div id="calendar-view-container" className="space-y-6 py-2">
      {/* Paper heading: only the selected grid and its date range belong on paper */}
      <div
        id="classroom-print-header"
        className="hidden break-inside-avoid border-b border-zinc-300 pb-2 print:block"
      >
        <p className="text-[10px] font-extrabold uppercase tracking-[0.18em] text-zinc-500">
          {t.classroom_events}
        </p>
        <p className="mt-0.5 text-[13px] font-extrabold tracking-tight text-black">
          {printPeriodLabel} · {printViewLabel}
        </p>
      </div>

      <div className="flex flex-col gap-4 border-b border-zinc-200 pb-5 dark:border-zinc-800 sm:flex-row sm:items-end sm:justify-between print:hidden">
        <div className="flex min-w-0 items-center gap-3">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2.5 text-2xl font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 sm:text-3xl">
              <CalendarIcon className="h-6 w-6 shrink-0" />
              <span>{t.classroom_events}</span>
            </h1>
            <p className="mt-1 line-clamp-2 text-xs text-zinc-500 dark:text-zinc-400">
              {t.sorted_schedules}{" "}
              <span dir="auto" className="font-bold text-zinc-900 dark:text-zinc-100">
                {currentClassroom.name}
              </span>
            </p>
          </div>
        </div>

        <div className="grid w-full shrink-0 grid-cols-1 gap-2 min-[380px]:grid-cols-2 sm:flex sm:w-auto sm:flex-row sm:items-center print:hidden">
          <button
            id="print-calendar-btn"
            type="button"
            onClick={() => window.print()}
            className="inline-flex min-h-11 w-full shrink-0 items-center justify-center gap-2 rounded-full border border-zinc-200 bg-white px-4 py-2.5 text-xs font-bold text-zinc-700 shadow-sm transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700 sm:w-auto print:hidden"
            title={t.print_schedule}
            aria-label={t.print_schedule}
          >
            <Printer className="h-4 w-4" />
            <span>{t.print_schedule}</span>
          </button>
          {canManage && (
            <button
              id="open-schedule-photo-btn"
              type="button"
              onClick={() => openScheduleDialog(new Date())}
              className="inline-flex min-h-11 w-full shrink-0 items-center justify-center gap-2 rounded-full border border-zinc-200 bg-white px-4 py-2.5 text-xs font-bold text-zinc-700 shadow-sm transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700 sm:w-auto"
            >
              <ImagePlus className="h-4 w-4" />
              <span>{t.schedule_add}</span>
            </button>
          )}
          {canCreate && (
            <button
              id="open-create-event-btn"
              type="button"
              onClick={handleOpenCreateForm}
              className="inline-flex min-h-11 w-full shrink-0 cursor-pointer items-center justify-center gap-2 rounded-full bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/15 transition-colors hover:bg-zinc-800 focus:outline-none dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200 sm:w-auto"
            >
              <Plus className="h-4 w-4" />
              <span>{t.add_event}</span>
            </button>
          )}
        </div>
      </div>

      {pageError && (
        <div
          id="calendar-error-panel"
          className="rounded-2xl border border-red-300 bg-red-50 p-4 text-xs font-semibold text-red-700 dark:bg-red-950/40 dark:text-red-300 print:hidden"
        >
          {pageError}
        </div>
      )}

      <div className="space-y-2 print:hidden">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
          <div className="grid w-full grid-cols-4 gap-1 rounded-2xl border border-zinc-200 bg-white p-1 shadow-sm dark:border-zinc-700 dark:bg-zinc-900 sm:inline-flex sm:w-auto sm:max-w-full sm:overflow-x-auto sm:rounded-full">
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              aria-pressed={viewMode === "grid"}
              className={viewButtonClass("grid")}
            >
              <CalendarDays className="hidden h-3.5 w-3.5 sm:block" />
              <span>{t.month}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("week")}
              aria-pressed={viewMode === "week"}
              className={viewButtonClass("week")}
            >
              <Layers className="hidden h-3.5 w-3.5 sm:block" />
              <span>{t.week}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("agenda")}
              aria-pressed={viewMode === "agenda"}
              className={viewButtonClass("agenda")}
            >
              <CalendarRange className="hidden h-3.5 w-3.5 sm:block" />
              <span>{t.agenda}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("list")}
              aria-pressed={viewMode === "list"}
              className={viewButtonClass("list")}
            >
              <List className="hidden h-3.5 w-3.5 sm:block" />
              <span>{t.list}</span>
            </button>
          </div>

          {viewMode !== "list" && (
            <div className="flex w-full items-center gap-1 rounded-2xl border border-zinc-200 bg-white p-1 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 sm:w-auto sm:gap-2 sm:rounded-full sm:p-1.5">
              <button
                id="calendar-prev-btn"
                type="button"
                onClick={() => shiftPeriod(-1)}
                aria-label={t.previous}
                title={t.previous}
                className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-zinc-300 bg-zinc-50 text-zinc-900 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700 sm:rounded-full"
              >
                {isRtl ? <ChevronRight className="h-5 w-5" /> : <ChevronLeft className="h-5 w-5" />}
              </button>
              <span
                aria-live="polite"
                className="min-w-0 flex-1 truncate px-1 text-center text-xs font-extrabold tracking-tight text-zinc-900 tabular-nums dark:text-zinc-100 sm:flex-none sm:px-1 sm:text-sm"
              >
                {viewMode === "grid"
                  ? getMonthName(currentDate, lang)
                  : `${weekDays[0].toLocaleDateString(locale, {
                      month: "short",
                      day: "numeric",
                    })} – ${weekDays[6].toLocaleDateString(locale, {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    })}`}
              </span>
              <button
                id="calendar-next-btn"
                type="button"
                onClick={() => shiftPeriod(1)}
                aria-label={t.next}
                title={t.next}
                className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-zinc-300 bg-zinc-50 text-zinc-900 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700 sm:rounded-full"
              >
                {isRtl ? <ChevronLeft className="h-5 w-5" /> : <ChevronRight className="h-5 w-5" />}
              </button>
              <button
                type="button"
                onClick={() => setCurrentDate(new Date())}
                className="inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center whitespace-nowrap rounded-xl border border-zinc-300 bg-zinc-50 px-3 text-xs font-bold text-zinc-900 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700 sm:rounded-full sm:px-3 sm:py-1.5"
              >
                {t.today}
              </button>
            </div>
          )}
        </div>
        {viewMode !== "list" && (
          <p className="text-center text-[10px] font-semibold text-zinc-400 dark:text-zinc-500 sm:hidden">
            {t.swipe_hint}
          </p>
        )}
      </div>

      <div
        className="no-scrollbar -mx-1 flex items-center gap-1.5 overflow-x-auto px-1 pb-0.5 print:hidden"
        role="group"
        aria-label={t.filter_type}
        data-swipe-ignore
      >
        <button
          type="button"
          onClick={() => setTypeFilter("all")}
          aria-pressed={typeFilter === "all"}
          className={`min-h-10 shrink-0 rounded-full border px-3 py-1.5 text-[11px] font-bold transition ${
            typeFilter === "all"
              ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
              : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
          }`}
        >
          {t.all_types}
        </button>
        {EVENT_TYPE_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            onClick={() => setTypeFilter(option.value)}
            aria-pressed={typeFilter === option.value}
            className={`min-h-10 shrink-0 rounded-full border px-3 py-1.5 text-[11px] font-bold transition ${
              typeFilter === option.value
                ? "border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900"
                : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
            }`}
          >
            {t[option.labelKey]}
          </button>
        ))}
      </div>

      <SchedulePhotoBar
        days={weekDays}
        images={scheduleImages}
        canManage={canManage}
        lang={lang}
        t={t}
        onAdd={openScheduleDialog}
        onView={(image) => {
          setScheduleDialogDate(new Date(`${image.date_at}T00:00:00`));
          setScheduleDialogImage(image);
          setScheduleError(null);
        }}
        onDelete={(image) => {
          setConfirmState({
            title: t.schedule_delete,
            message: t.schedule_upload_hint,
            confirmLabel: t.delete,
            onConfirm: async () => {
              try {
                await deleteScheduleImage(image);
              } catch {
                // scheduleError is rendered by the dialog.
              }
            },
          });
        }}
      />

      {viewMode === "list" && <BirthdayStrip birthdays={birthdays} lang={lang} t={t} />}

      <div
        id="calendar-period-view"
        key={`${viewMode}-${formatLocalDatePart(currentDate)}`}
        className="calendar-period-view"
        onTouchStart={handleCalendarTouchStart}
        onTouchEnd={handleCalendarTouchEnd}
        onTouchCancel={() => {
          swipeStartRef.current = null;
        }}
        onClickCapture={(event) => {
          if (!suppressSwipeClickRef.current) return;
          suppressSwipeClickRef.current = false;
          event.preventDefault();
          event.stopPropagation();
        }}
      >
      {viewMode === "grid" && (
        <MonthGridView
          currentDate={currentDate}
          events={filteredEvents}
          birthdays={birthdays}
          canManage={canCreate}
          lang={lang}
          t={t}
          onCreateForDate={(d) => handleOpenCreateFormForDate(d, 10)}
          onSelectEvent={handleSelectEventItem}
        />
      )}

      {viewMode === "week" && (
        <WeekGridView
          weekDays={weekDays}
          events={filteredEvents}
          birthdays={birthdays}
          canManage={canCreate}
          lang={lang}
          t={t}
          onCreateForDateHour={handleOpenCreateFormForDate}
          onSelectEvent={handleSelectEventItem}
        />
      )}

      {viewMode === "agenda" && (
        <WeekAgendaView
          weekDays={weekDays}
          events={filteredEvents}
          birthdays={birthdays}
          canManage={canCreate}
          lang={lang}
          t={t}
          onCreateForDate={(date) => handleOpenCreateFormForDate(date, 10)}
          onSelectEvent={handleSelectEventItem}
        />
      )}

      {viewMode === "list" && (
        <EventListView
          events={filteredEvents}
          loading={loading}
          canManage={canManage}
          lang={lang}
          t={t}
          filter={listFilter}
          onFilterChange={setListFilter}
          onEdit={handleOpenEditForm}
          onDelete={handleDelete}
        />
      )}

      </div>

      <div
        id="classroom-print-footer"
        className="hidden break-inside-avoid border-t border-zinc-400 pt-2 print:block"
      >
        <div className="flex items-end justify-between gap-6">
          <div className="min-w-0">
            <p className="text-[9px] font-extrabold uppercase tracking-[0.18em] text-zinc-500">
              {t.classroom_events}
            </p>
            <p className="mt-0.5 truncate text-sm font-extrabold text-black">
              {currentClassroom.name}
            </p>
            <p className="text-[10px] font-semibold text-zinc-600">
              {printPeriodLabel} · {printViewLabel}
            </p>
          </div>
          <div className="shrink-0 text-[10px] font-semibold text-zinc-700">
            <p>
              {t.print_signature}: ______________________
            </p>
            <p className="mt-1.5">
              {t.print_date}: «____» ____________ 20___
            </p>
          </div>
        </div>
      </div>

      <CalendarFeedCard collapsible />

      <EventViewModal
        event={viewingEvent}
        lang={lang}
        t={t}
        onClose={() => setViewingEvent(null)}
        onRsvp={handleRsvp}
        onDeleteSeries={canManage ? handleDeleteSeries : undefined}
      />

      <EventEditorModal
        open={editorDraft !== null}
        editingEventId={editorDraft?.editingEventId ?? null}
        initialTitle={editorDraft?.title ?? ""}
        initialDesc={editorDraft?.desc ?? ""}
        initialStartsAt={editorDraft?.startsAt ?? ""}
        initialEndsAt={editorDraft?.endsAt ?? ""}
        initialColor={editorDraft?.color ?? "zinc"}
        initialEventType={editorDraft?.eventType ?? "general"}
        initialAudience={editorDraft?.audience ?? "class"}
        initialRecipientIds={editorDraft?.recipientIds ?? []}
        initialReminderMinutes={editorDraft?.reminderMinutes ?? null}
        initialReminderChannels={editorDraft?.reminderChannels ?? ["push"]}
        members={members}
        existingEvents={events}
        lang={lang}
        t={t}
        onClose={() => setEditorDraft(null)}
        onSave={handleSaveEvent}
        onDelete={handleDelete}
      />

      <SchedulePhotoDialog
        open={scheduleDialogDate !== null}
        date={scheduleDialogDate || new Date()}
        image={scheduleDialogImage}
        canManage={canManage}
        t={t}
        busy={scheduleBusy}
        error={scheduleError}
        onClose={() => {
          setScheduleDialogDate(null);
          setScheduleDialogImage(null);
          setScheduleError(null);
        }}
        onUpload={saveScheduleImage}
        onDelete={async (image) => {
          try {
            await deleteScheduleImage(image);
          } catch {
            // scheduleError is rendered by the dialog.
          }
        }}
      />

      <ConfirmModal
        id="calendar-confirm-modal"
        state={confirmState}
        cancelLabel={t.cancel}
        onClose={() => setConfirmState(null)}
      />
    </div>
  );
};
