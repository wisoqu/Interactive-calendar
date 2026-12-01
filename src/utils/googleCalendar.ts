export interface GoogleCalendarEventLike {
  title: string;
  description?: string | null;
  starts_at: string;
  ends_at: string;
}

function toGoogleDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/**
 * Instant, file-free "Add to Google Calendar" link for one event.
 *
 * Google accepts UTC timestamps in the compact `YYYYMMDDTHHMMSSZ` form and
 * expands them into the viewer's own time zone. The subscribe feed remains the
 * right choice for "all events forever"; this deep link is for a single event.
 */
export function googleCalendarEventUrl(event: GoogleCalendarEventLike): string {
  const start = toGoogleDate(event.starts_at);
  const end = toGoogleDate(event.ends_at);
  if (!event.title || !start || !end) return "";
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: event.title,
    dates: `${start}/${end}`,
  });
  if (event.description) params.set("details", event.description);
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}
