import type { CalendarEvent } from "../types.ts";

export const HOUR_HEIGHT = 56;
export const MIN_EVENT_HEIGHT = 22;

export interface PositionedEvent {
  ev: CalendarEvent;
  top: number;
  height: number;
  lane: number;
  lanes: number;
  startsHere: boolean;
  endsHere: boolean;
}

interface Segment {
  ev: CalendarEvent;
  start: number;
  end: number;
}

export function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function segmentForDay(ev: CalendarEvent, day: Date): Segment | null {
  const dayStart = startOfLocalDay(day);
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
  const evStart = new Date(ev.starts_at);
  const evEnd = new Date(ev.ends_at);
  if (!Number.isFinite(evStart.getTime()) || !Number.isFinite(evEnd.getTime())) return null;
  const start = Math.max(dayStart.getTime(), evStart.getTime());
  const end = Math.min(dayEnd.getTime(), evEnd.getTime());
  if (end <= start) return null;
  return { ev, start, end };
}

/**
 * Greedy lane layout for overlapping events. Events in a cluster share the day
 * width equally, so a double-booked slot remains readable instead of stacking.
 */
export function layoutDay(
  dayEvents: CalendarEvent[],
  day: Date,
  minHour: number,
  maxHour: number
): PositionedEvent[] {
  const items = dayEvents
    .map((ev) => segmentForDay(ev, day))
    .filter((item): item is Segment => Boolean(item))
    .sort((a, b) => a.start - b.start || b.end - a.end);

  const minMs = startOfLocalDay(day).getTime() + minHour * 3_600_000;
  const maxMs = startOfLocalDay(day).getTime() + (maxHour + 1) * 3_600_000;

  const clusters: Array<{ items: Segment[]; laneEnds: number[]; maxLanes: number }> = [];
  for (const item of items) {
    const active = clusters[clusters.length - 1];
    if (!active || item.start >= Math.max(...active.laneEnds)) {
      clusters.push({ items: [item], laneEnds: [item.end], maxLanes: 1 });
      continue;
    }
    const lane = active.laneEnds.findIndex((end) => end <= item.start);
    if (lane === -1) active.laneEnds.push(item.end);
    else active.laneEnds[lane] = item.end;
    active.items.push(item);
    active.maxLanes = Math.max(active.maxLanes, active.laneEnds.length);
  }

  const positioned: PositionedEvent[] = [];
  for (const cluster of clusters) {
    const laneEnds: number[] = [];
    for (const item of cluster.items) {
      let lane = laneEnds.findIndex((end) => end <= item.start);
      if (lane === -1) {
        lane = laneEnds.length;
        laneEnds.push(item.end);
      } else {
        laneEnds[lane] = item.end;
      }
      const clippedStart = Math.max(item.start, minMs);
      const clippedEnd = Math.min(item.end, maxMs);
      const top = ((clippedStart - minMs) / 3_600_000) * HOUR_HEIGHT;
      const height = Math.max(
        MIN_EVENT_HEIGHT,
        ((clippedEnd - clippedStart) / 3_600_000) * HOUR_HEIGHT
      );
      positioned.push({
        ev: item.ev,
        top,
        height,
        lane,
        lanes: cluster.maxLanes,
        startsHere: new Date(item.ev.starts_at).getTime() === item.start,
        endsHere: new Date(item.ev.ends_at).getTime() === item.end,
      });
    }
  }
  return positioned;
}
