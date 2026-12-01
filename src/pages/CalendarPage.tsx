import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "../store/AuthContext.tsx";
import { useThemeLanguage } from "../store/ThemeLanguageContext.tsx";
import type {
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
  getMonthName,
  getWeekDays,
} from "../utils/calendarDate.ts";
import { ConfirmModal, type ConfirmModalState } from "../components/ConfirmModal.tsx";
import { EventViewModal } from "../components/calendar/EventViewModal.tsx";
import { EventEditorModal } from "../components/calendar/EventEditorModal.tsx";
import { localeFor } from "../i18n/languages.ts";
import { MonthGridView } from "../components/calendar/MonthGridView.tsx";
import { WeekGridView } from "../components/calendar/WeekGridView.tsx";
import { WeekAgendaView } from "../components/calendar/WeekAgendaView.tsx";
import { CalendarFeedCard } from "../components/calendar/CalendarFeedCard.tsx";
import { SchedulePhotoBar } from "../components/calendar/SchedulePhotoBar.tsx";
import { SchedulePhotoDialog } from "../components/calendar/SchedulePhotoDialog.tsx";
import { EventListView } from "../components/calendar/EventListView.tsx";
import { EVENT_TYPE_OPTIONS } from "../utils/eventTypes.ts";
import {
  Calendar as CalendarIcon,
  CalendarDays,
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  Layers,
  List,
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
  const [scheduleDialogDate, setScheduleDialogDate] = useState<Date | null>(null);
  const [scheduleDialogImage, setScheduleDialogImage] = useState<ClassScheduleImage | null>(null);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [viewMode, setViewMode] = useState<ViewMode>("grid");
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

  const viewButtonClass = (mode: ViewMode) =>
    `flex items-center gap-1.5 rounded-full px-3 py-2 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
      viewMode === mode
        ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
        : "text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800"
    }`;

  return (
    <div id="calendar-view-container" className="space-y-6 py-2">
      <div className="flex flex-col gap-4 border-b border-zinc-200 pb-5 dark:border-zinc-800 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2.5 text-2xl font-extrabold tracking-tight text-zinc-900 dark:text-zinc-50 sm:text-3xl">
            <CalendarIcon className="h-6 w-6 shrink-0" />
            <span>{t.classroom_events}</span>
          </h1>
          <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            {t.sorted_schedules}{" "}
            <span className="font-bold text-zinc-900 dark:text-zinc-100">
              {currentClassroom.name}
            </span>
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {canManage && (
            <button
              id="open-schedule-photo-btn"
              type="button"
              onClick={() => openScheduleDialog(new Date())}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-full border border-zinc-200 bg-white px-4 py-2.5 text-xs font-bold text-zinc-700 shadow-sm transition-colors hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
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
              className="inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 rounded-full bg-zinc-900 px-4 py-2.5 text-xs font-bold text-white shadow-md shadow-zinc-900/15 transition-colors hover:bg-zinc-800 focus:outline-none dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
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
          className="rounded-2xl border border-red-300 bg-red-50 p-4 text-xs font-semibold text-red-700 dark:bg-red-950/40 dark:text-red-300"
        >
          {pageError}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex max-w-full overflow-x-auto rounded-full border border-zinc-200 bg-white p-1 shadow-sm dark:border-zinc-700 dark:bg-zinc-900">
          <button type="button" onClick={() => setViewMode("grid")} className={viewButtonClass("grid")}>
            <CalendarDays className="h-3.5 w-3.5" />
            <span>{t.month}</span>
          </button>
          <button type="button" onClick={() => setViewMode("week")} className={viewButtonClass("week")}>
            <Layers className="h-3.5 w-3.5" />
            <span>{t.week}</span>
          </button>
          <button type="button" onClick={() => setViewMode("agenda")} className={viewButtonClass("agenda")}>
            <CalendarRange className="h-3.5 w-3.5" />
            <span>{t.agenda}</span>
          </button>
          <button type="button" onClick={() => setViewMode("list")} className={viewButtonClass("list")}>
            <List className="h-3.5 w-3.5" />
            <span>{t.list}</span>
          </button>
        </div>

        {viewMode !== "list" && (
          <div className="flex items-center gap-2 rounded-full border border-zinc-200 bg-white p-1.5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            <button
              type="button"
              onClick={() => {
                if (viewMode === "grid") {
                  setCurrentDate(new Date(currentDate.getFullYear(), currentDate.getMonth() - 1, 1));
                } else {
                  setCurrentDate(
                    new Date(
                      currentDate.getFullYear(),
                      currentDate.getMonth(),
                      currentDate.getDate() - 7
                    )
                  );
                }
              }}
              className="cursor-pointer rounded-full border border-zinc-300 bg-zinc-50 p-1.5 text-zinc-900 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
              title={t.previous}
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (viewMode === "grid") {
                  setCurrentDate(new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1));
                } else {
                  setCurrentDate(
                    new Date(
                      currentDate.getFullYear(),
                      currentDate.getMonth(),
                      currentDate.getDate() + 7
                    )
                  );
                }
              }}
              className="cursor-pointer rounded-full border border-zinc-300 bg-zinc-50 p-1.5 text-zinc-900 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
              title={t.next}
            >
              <ChevronRight className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setCurrentDate(new Date())}
              className="cursor-pointer whitespace-nowrap rounded-full border border-zinc-300 bg-zinc-50 px-3 py-1.5 text-xs font-bold text-zinc-900 transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
            >
              {t.today}
            </button>

            <span className="px-1 text-sm font-extrabold tracking-tight text-zinc-900 tabular-nums dark:text-zinc-100">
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
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t.filter_type}>
        <button
          type="button"
          onClick={() => setTypeFilter("all")}
          aria-pressed={typeFilter === "all"}
          className={`rounded-full border px-3 py-1.5 text-[11px] font-bold transition ${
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
            className={`rounded-full border px-3 py-1.5 text-[11px] font-bold transition ${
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

      {viewMode === "grid" && (
        <MonthGridView
          currentDate={currentDate}
          events={filteredEvents}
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
          onEdit={handleOpenEditForm}
          onDelete={handleDelete}
        />
      )}

      <CalendarFeedCard collapsible />

      <EventViewModal
        event={viewingEvent}
        lang={lang}
        t={t}
        onClose={() => setViewingEvent(null)}
        onRsvp={handleRsvp}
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
