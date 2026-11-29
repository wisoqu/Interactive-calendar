import React, { useCallback, useEffect, useRef, useState } from "react";
import { useThemeLanguage } from "../../store/ThemeLanguageContext.tsx";
import {
  angleToHour12,
  angleToHour24,
  angleToMinute,
  formatClockTime,
  hour12ForHour,
  hourToAngle,
  hourToAngle24,
  minuteToAngle,
  periodForHour,
  pointToClockAngle,
} from "../../utils/clock.ts";

interface AnalogClockPickerProps {
  hour: number;
  minute: number;
  onChange: (hour: number, minute: number) => void;
  idPrefix?: string;
}

const FACE_SIZE = 248;
const NUMBER_RADIUS = 92;
const HOUR_HAND_LENGTH = 62;
const MINUTE_HAND_LENGTH = 88;

function clampNumber(value: number, min: number, max: number): number {
  if (value < min) return max;
  if (value > max) return min;
  return value;
}

export const AnalogClockPicker: React.FC<AnalogClockPickerProps> = ({
  hour,
  minute,
  onChange,
  idPrefix = "clock",
}) => {
  const { t, lang } = useThemeLanguage();
  const use24Hour = lang === "ru";
  const faceRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const [mode, setMode] = useState<"hour" | "minute">("hour");
  const [dragging, setDragging] = useState(false);
  const minuteModeTimerRef = useRef<number | null>(null);

  const period = periodForHour(hour);
  const hour12 = hour12ForHour(hour);
  const hour24 = ((hour % 24) + 24) % 24;
  const displayTime = formatClockTime(use24Hour ? hour : hour12, minute);
  const hourAngle = use24Hour ? hourToAngle24(hour, minute) : hourToAngle(hour, minute);
  const minuteAngle = minuteToAngle(minute);

  const setHourPart = useCallback(
    (nextHour12: number, nextPeriod: "AM" | "PM" = period) => {
      const normalized = nextHour12 === 0 || nextHour12 === 12 ? 0 : nextHour12;
      const next = (normalized % 12) + (nextPeriod === "PM" ? 12 : 0);
      onChange(next, minute);
    },
    [minute, onChange, period]
  );

  const setHour24 = useCallback(
    (nextHour: number) => {
      onChange(((nextHour % 24) + 24) % 24, minute);
    },
    [minute, onChange]
  );

  const valueFromPoint = useCallback(
    (clientX: number, clientY: number) => {
      const face = faceRef.current;
      if (!face) return;
      const rect = face.getBoundingClientRect();
      const angle = pointToClockAngle(
        { x: clientX, y: clientY },
        { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      );

      if (mode === "hour") {
        if (use24Hour) setHour24(angleToHour24(angle));
        else setHourPart(angleToHour12(angle));
      } else {
        onChange(hour, angleToMinute(angle));
      }
    },
    [hour, mode, onChange, setHour24, setHourPart, use24Hour]
  );

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== undefined && event.button !== 0 && event.pointerType === "mouse") return;
    event.preventDefault();
    draggingRef.current = true;
    setDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    valueFromPoint(event.clientX, event.clientY);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    event.preventDefault();
    valueFromPoint(event.clientX, event.clientY);
  };

  const finishDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (mode === "hour") {
      // Natural flow: after the hour hand lands, the minute hand becomes active.
      if (minuteModeTimerRef.current !== null) {
        window.clearTimeout(minuteModeTimerRef.current);
      }
      minuteModeTimerRef.current = window.setTimeout(() => {
        minuteModeTimerRef.current = null;
        setMode("minute");
      }, 180);
    }
  };

  useEffect(() => {
    const stop = () => {
      draggingRef.current = false;
      setDragging(false);
    };
    window.addEventListener("pointercancel", stop);
    return () => {
      window.removeEventListener("pointercancel", stop);
      if (minuteModeTimerRef.current !== null) {
        window.clearTimeout(minuteModeTimerRef.current);
        minuteModeTimerRef.current = null;
      }
    };
  }, []);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 5 : 1;
    let handled = true;

    if (mode === "hour") {
      if (use24Hour) {
        if (event.key === "ArrowUp" || event.key === "ArrowRight") setHour24((hour24 + 1) % 24);
        else if (event.key === "ArrowDown" || event.key === "ArrowLeft") setHour24((hour24 + 23) % 24);
        else if (event.key === "Home") setHour24(0);
        else if (event.key === "End") setHour24(12);
        else handled = false;
      } else if (event.key === "ArrowUp" || event.key === "ArrowRight") {
        setHourPart(clampNumber(hour12 + 1, 1, 12));
      } else if (event.key === "ArrowDown" || event.key === "ArrowLeft") {
        setHourPart(clampNumber(hour12 - 1, 1, 12));
      } else if (event.key === "Home") setHourPart(12);
      else if (event.key === "End") setHourPart(6);
      else handled = false;
    } else {
      if (event.key === "ArrowUp" || event.key === "ArrowRight") onChange(hour, clampNumber(minute + step, 0, 59));
      else if (event.key === "ArrowDown" || event.key === "ArrowLeft") onChange(hour, clampNumber(minute - step, 0, 59));
      else if (event.key === "PageUp") onChange(hour, clampNumber(minute + 5, 0, 59));
      else if (event.key === "PageDown") onChange(hour, clampNumber(minute - 5, 0, 59));
      else if (event.key === "Home") onChange(hour, 0);
      else if (event.key === "End") onChange(hour, 55);
      else handled = false;
    }

    if (handled) event.preventDefault();
  };

  const hourNumbers = use24Hour
    ? Array.from({ length: 24 }, (_, index) => (index === 0 ? 24 : index))
    : Array.from({ length: 12 }, (_, index) => index + 1);
  const minuteNumbers = Array.from({ length: 12 }, (_, index) => index * 5);
  const selectedHour = use24Hour ? (hour24 === 0 ? 24 : hour24) : hour12;

  return (
    <div className="flex flex-col items-center gap-4">
      <div className="flex items-center gap-2 rounded-full bg-zinc-100 p-1 dark:bg-zinc-800">
        <button
          type="button"
          id={`${idPrefix}-mode-hours`}
          onClick={() => setMode("hour")}
          aria-pressed={mode === "hour"}
          className={`rounded-full px-3.5 py-1.5 text-[11px] font-extrabold transition ${
            mode === "hour"
              ? "bg-zinc-900 text-white shadow-sm dark:bg-zinc-100 dark:text-zinc-900"
              : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
          }`}
        >
          {t.clock_hours}
        </button>
        <button
          type="button"
          id={`${idPrefix}-mode-minutes`}
          onClick={() => setMode("minute")}
          aria-pressed={mode === "minute"}
          className={`rounded-full px-3.5 py-1.5 text-[11px] font-extrabold transition ${
            mode === "minute"
              ? "bg-zinc-900 text-white shadow-sm dark:bg-zinc-100 dark:text-zinc-900"
              : "text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
          }`}
        >
          {t.clock_minutes}
        </button>
      </div>

      <div className="flex items-center gap-2" aria-live="polite">
        <span
          id={`${idPrefix}-digital`}
          className="font-mono text-3xl font-extrabold tracking-tight tabular-nums text-zinc-900 dark:text-zinc-50"
        >
          {displayTime}
        </span>
        {!use24Hour && (
          <div className="flex flex-col overflow-hidden rounded-lg border border-zinc-200 text-[10px] font-extrabold dark:border-zinc-700">
            {(["AM", "PM"] as const).map((item) => (
              <button
                key={item}
                type="button"
                id={`${idPrefix}-period-${item.toLowerCase()}`}
                onClick={() => {
                  const nextHour12 = hour % 12 === 0 ? 12 : hour % 12;
                  setHourPart(nextHour12, item);
                }}
                aria-pressed={period === item}
                className={`px-1.5 py-0.5 transition ${
                  period === item
                    ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                    : "bg-white text-zinc-500 hover:text-zinc-900 dark:bg-zinc-800 dark:text-zinc-400"
                }`}
              >
                {item}
              </button>
            ))}
          </div>
        )}
      </div>

      <div
        ref={faceRef}
        id={`${idPrefix}-face`}
        role="slider"
        tabIndex={0}
        aria-label={mode === "hour" ? t.clock_hours : t.clock_minutes}
        aria-valuemin={mode === "hour" ? (use24Hour ? 0 : 1) : 0}
        aria-valuemax={mode === "hour" ? (use24Hour ? 23 : 12) : 59}
        aria-valuenow={mode === "hour" ? (use24Hour ? hour24 : hour12) : minute}
        aria-valuetext={use24Hour ? displayTime : `${displayTime} ${period}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        onKeyDown={handleKeyDown}
        style={{ width: FACE_SIZE, height: FACE_SIZE }}
        className={`relative shrink-0 touch-none select-none rounded-full border border-zinc-200/90 bg-[radial-gradient(circle_at_30%_20%,rgba(255,255,255,0.95),rgba(244,244,245,0.9))] shadow-[0_18px_45px_-22px_rgba(24,24,27,0.5),inset_0_1px_0_rgba(255,255,255,0.9)] outline-none ring-offset-2 transition focus-visible:ring-2 focus-visible:ring-zinc-900/30 dark:border-zinc-700 dark:bg-[radial-gradient(circle_at_30%_20%,rgba(63,63,70,0.95),rgba(24,24,27,0.95))] dark:focus-visible:ring-white/30 ${
          dragging ? "cursor-grabbing" : "cursor-grab"
        }`}
      >
        {Array.from({ length: 60 }, (_, index) => (
          <span
            key={index}
            aria-hidden="true"
            className={`pointer-events-none absolute left-1/2 top-1/2 rounded-full ${
              index % 5 === 0
                ? "h-2.5 w-[2px] bg-zinc-400 dark:bg-zinc-500"
                : "h-1 w-px bg-zinc-300 dark:bg-zinc-600"
            }`}
            style={{
              transform: `translate(-50%, -50%) rotate(${index * 6}deg) translateY(-${FACE_SIZE / 2 - 8}px)`,
              transformOrigin: "50% 50%",
            }}
          />
        ))}

        {(mode === "hour" ? hourNumbers : minuteNumbers).map((value, index) => {
          const angle = (index * (mode === "hour" && use24Hour ? 15 : 30) * Math.PI) / 180;
          const x = Math.sin(angle) * NUMBER_RADIUS;
          const y = -Math.cos(angle) * NUMBER_RADIUS;
          const selected = mode === "hour" ? value === selectedHour : value === minute;
          return (
            <button
              key={value}
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              onClick={(event) => {
                event.stopPropagation();
                if (mode === "hour") {
                  if (use24Hour) setHour24(value === 24 ? 0 : value);
                  else setHourPart(value);
                } else onChange(hour, value);
              }}
              className={`pointer-events-auto absolute flex -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full font-mono font-extrabold tabular-nums transition ${
                use24Hour ? "h-6 w-6 text-[9px]" : "h-7 w-7 text-[12px]"
              } ${
                selected
                  ? "bg-zinc-900 text-white shadow-md dark:bg-zinc-100 dark:text-zinc-900"
                  : "text-zinc-600 hover:bg-zinc-900/5 dark:text-zinc-300 dark:hover:bg-white/10"
              }`}
              style={{ left: `calc(50% + ${x}px)`, top: `calc(50% + ${y}px)` }}
            >
              {mode === "hour" ? value : String(value).padStart(2, "0")}
            </button>
          );
        })}

        <span
          aria-hidden="true"
          id={`${idPrefix}-hour-hand`}
          className={`pointer-events-none absolute left-1/2 top-1/2 rounded-full ${
            mode === "hour" ? "bg-zinc-900 dark:bg-zinc-100" : "bg-zinc-500/70 dark:bg-zinc-400/70"
          }`}
          style={{
            width: mode === "hour" ? 5 : 4,
            height: HOUR_HAND_LENGTH,
            transform: `translate(-50%, -100%) rotate(${hourAngle}deg)`,
            transformOrigin: "50% 100%",
            transition: dragging && mode === "hour" ? "none" : "transform 200ms cubic-bezier(0.22, 1, 0.36, 1)",
            zIndex: 2,
          }}
        />

        <span
          aria-hidden="true"
          id={`${idPrefix}-minute-hand`}
          className={`pointer-events-none absolute left-1/2 top-1/2 rounded-full ${
            mode === "minute" ? "bg-zinc-900 dark:bg-zinc-100" : "bg-zinc-500/70 dark:bg-zinc-400/70"
          }`}
          style={{
            width: mode === "minute" ? 4 : 3,
            height: MINUTE_HAND_LENGTH,
            transform: `translate(-50%, -100%) rotate(${minuteAngle}deg)`,
            transformOrigin: "50% 100%",
            transition: dragging && mode === "minute" ? "none" : "transform 200ms cubic-bezier(0.22, 1, 0.36, 1)",
            zIndex: 3,
          }}
        />

        <span
          aria-hidden="true"
          className="pointer-events-none absolute left-1/2 top-1/2 z-[4] h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-zinc-900 shadow-sm dark:border-zinc-800 dark:bg-zinc-100"
        />
      </div>

      <p className="text-center text-[10px] font-medium leading-relaxed text-zinc-500 dark:text-zinc-400">
        {t.clock_hint}
      </p>
    </div>
  );
};
