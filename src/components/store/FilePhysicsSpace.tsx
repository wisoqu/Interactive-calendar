import React, { useEffect, useMemo, useRef, useState } from "react";
import Matter from "matter-js";
import type { Body as MatterBody, Engine as MatterEngine } from "matter-js";
import { ArrowUpRight, Download, FileImage, FileText, Link2, Trash2 } from "lucide-react";
import type { Language } from "../../store/ThemeLanguageContext.tsx";
import type { Translations } from "../../i18n/types.ts";
import type { StoreFile } from "../../types.ts";
import { localeFor } from "../../i18n/languages.ts";
import {
  cubeLayoutForStage,
  cubeSpawnPosition,
  throwCubeVelocity,
} from "../../utils/cubePhysics.ts";

// matter-js is a CommonJS module; Node's ESM loader only exposes its default
// export, so use the namespace object instead of named imports.
const { Bodies, Body, Composite, Engine, Sleeping, World } = Matter;

interface FilePhysicsSpaceProps {
  files: StoreFile[];
  canDelete: (entry: StoreFile) => boolean;
  onOpen: (entry: StoreFile) => void;
  onDelete: (entry: StoreFile) => void;
  shakeSignal: number;
  lang: Language;
  t: Translations;
  onVisibleCountChange?: (count: number) => void;
}

interface Cubes {
  body: MatterBody;
}

interface CubeElements {
  outer: HTMLElement;
  inner: HTMLElement | null;
}

interface DragState {
  id: string;
  pointerId: number;
  offsetX: number;
  offsetY: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  lastTime: number;
  moved: boolean;
  vx: number;
  vy: number;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

function kindLabel(entry: StoreFile, t: Translations): string {
  if (entry.kind === "link") return t.store_link;
  return entry.file_name || t.store_add_file;
}

function expiryDays(entry: StoreFile): number {
  const remaining = new Date(entry.expires_at).getTime() - Date.now();
  return Math.max(0, Math.ceil(remaining / 86_400_000));
}

export const FilePhysicsSpace: React.FC<FilePhysicsSpaceProps> = ({
  files,
  canDelete,
  onOpen,
  onDelete,
  shakeSignal,
  lang,
  t,
  onVisibleCountChange,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<MatterEngine | null>(null);
  const wallsRef = useRef<MatterBody[]>([]);
  const bodiesRef = useRef<Map<string, Cubes>>(new Map());
  const elementsRef = useRef<Map<string, CubeElements>>(new Map());
  const dragRef = useRef<DragState | null>(null);
  const suppressClickRef = useRef(0);
  const reducedMotionRef = useRef(false);
  const [stage, setStage] = useState({ width: 0, height: 0 });

  const layout = useMemo(
    () => cubeLayoutForStage(stage.width, stage.height, files.length),
    [stage.width, stage.height, files.length]
  );
  const visibleFiles = useMemo(() => files.slice(0, layout.count), [files, layout.count]);
  const size = layout.size;
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const stageRefSize = useRef(stage);
  stageRefSize.current = stage;

  useEffect(() => {
    onVisibleCountChange?.(visibleFiles.length);
  }, [visibleFiles.length, onVisibleCountChange]);

  // One Matter engine for the lifetime of the view. Sleeping is important:
  // sixty settled tiles should cost almost nothing while the tab stays open.
  useEffect(() => {
    const engine = Engine.create({ enableSleeping: true });
    engine.gravity.y = 1;
    engineRef.current = engine;
    reducedMotionRef.current =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    return () => {
      Engine.clear(engine);
      engineRef.current = null;
      bodiesRef.current.clear();
    };
  }, []);

  // The stage is responsive, so both the walls and the bodies follow its size.
  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const measure = () => {
      const next = {
        width: Math.round(node.clientWidth),
        height: Math.round(node.clientHeight),
      };
      setStage((previous) =>
        previous.width === next.width && previous.height === next.height
          ? previous
          : next
      );
    };
    measure();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(measure);
      observer.observe(node);
    }
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || stage.width < 40 || stage.height < 40) return;

    for (const wall of wallsRef.current) Composite.remove(engine.world, wall);
    // Walls sit just outside the visible stage, so the cube shadow can touch
    // the floor without a visible gap.
    const thickness = 80;
    const walls = [
      Bodies.rectangle(stage.width / 2, stage.height + thickness / 2, stage.width + 240, thickness, {
        isStatic: true,
        label: "floor",
      }),
      // A ceiling matters as much as the floor: otherwise a strong throw sends
      // the tile off-screen and the user waits for gravity to bring it back.
      Bodies.rectangle(stage.width / 2, -thickness / 2, stage.width + 240, thickness, {
        isStatic: true,
        label: "ceiling",
      }),
      Bodies.rectangle(-thickness / 2, stage.height / 2, thickness, stage.height * 3, {
        isStatic: true,
        label: "left",
      }),
      Bodies.rectangle(stage.width + thickness / 2, stage.height / 2, thickness, stage.height * 3, {
        isStatic: true,
        label: "right",
      }),
    ];
    wallsRef.current = walls;
    Composite.add(engine.world, walls);
  }, [stage.width, stage.height]);

  // Add/remove bodies exactly with the list. Existing bodies keep their spot,
  // so deleting one file does not re-drop the whole shelf.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine || stage.width < 40 || stage.height < 40) return;
    const ids = new Set(visibleFiles.map((entry) => entry.id));
    let removed = false;
    for (const [id, cube] of bodiesRef.current) {
      if (ids.has(id)) continue;
      Composite.remove(engine.world, cube.body);
      bodiesRef.current.delete(id);
      elementsRef.current.delete(id);
      removed = true;
    }
    if (removed) {
      for (const cube of bodiesRef.current.values()) {
        Sleeping.set(cube.body, false);
        cube.body.isSleeping = false;
      }
    }

    visibleFiles.forEach((entry, index) => {
      let cube = bodiesRef.current.get(entry.id);
      if (!cube) {
        const spawn = cubeSpawnPosition(index, stage.width, size);
        const body = Bodies.rectangle(spawn.x, spawn.y, size, size, {
          inertia: Infinity,
          restitution: 0.22,
          friction: 0.58,
          frictionAir: 0.012,
          sleepThreshold: 80,
          label: entry.id,
        });
        cube = { body };
        bodiesRef.current.set(entry.id, cube);
        World.add(engine.world, body);
        return;
      }
      const current = cube.body.bounds.max.x - cube.body.bounds.min.x;
      if (Math.abs(current - size) > 1) {
        Body.scale(cube.body, size / current, size / current);
      }
      const half = size / 2;
      Body.setPosition(cube.body, {
        x: clamp(cube.body.position.x, half, Math.max(half, stage.width - half)),
        y: clamp(cube.body.position.y, -size * 2, Math.max(half, stage.height - half)),
      });
    });

    if (reducedMotionRef.current) {
      const gap = 8;
      const cell = size + gap;
      const columns = Math.max(1, Math.floor((stage.width + gap) / cell));
      const rows = Math.ceil(visibleFiles.length / columns);
      const startY = Math.max(size / 2, stage.height - rows * cell + cell / 2);
      visibleFiles.forEach((entry, index) => {
        const cube = bodiesRef.current.get(entry.id);
        if (!cube) return;
        Body.setPosition(cube.body, {
          x: Math.min(stage.width - size / 2, size / 2 + (index % columns) * cell),
          y: Math.min(stage.height - size / 2, startY + Math.floor(index / columns) * cell),
        });
        Body.setVelocity(cube.body, { x: 0, y: 0 });
        Sleeping.set(cube.body, true);
      });
    }
  }, [visibleFiles, stage.width, stage.height, size]);

  useEffect(() => {
    if (!shakeSignal) return;
    for (const cube of bodiesRef.current.values()) {
      Sleeping.set(cube.body, false);
      cube.body.isSleeping = false;
      Body.setStatic(cube.body, false);
      Body.setVelocity(cube.body, {
        x: (Math.random() - 0.5) * 26,
        y: -8 - Math.random() * 12,
      });
      Body.setAngularVelocity(cube.body, 0);
    }
  }, [shakeSignal]);

  // Render loop: Matter owns physics, this only mirrors positions into the DOM.
  useEffect(() => {
    let frame = 0;
    let last = performance.now();
    const draw = (now: number) => {
      frame = window.requestAnimationFrame(draw);
      const delta = clamp(now - last, 0, 50);
      last = now;
      const engine = engineRef.current;
      const node = stageRef.current;
      if (!engine || !node) return;

      if (!reducedMotionRef.current && delta > 0) {
        Engine.update(engine, delta);
      }

      const { width, height } = stageRefSize.current;
      const cubeSize = sizeRef.current;
      const half = cubeSize / 2;
      for (const [id, cube] of bodiesRef.current) {
        const body = cube.body;
        if (body.position.y > height - half) {
          Body.setPosition(body, { x: body.position.x, y: height - half });
          Body.setVelocity(body, { x: body.velocity.x * 0.5, y: 0 });
        } else if (body.position.y < half) {
          Body.setPosition(body, { x: body.position.x, y: half });
          Body.setVelocity(body, {
            x: body.velocity.x,
            y: Math.abs(body.velocity.y) * 0.35,
          });
        }
        if (body.position.x < half) {
          Body.setPosition(body, { x: half, y: body.position.y });
          Body.setVelocity(body, { x: Math.abs(body.velocity.x) * 0.4, y: body.velocity.y });
        } else if (body.position.x > width - half) {
          Body.setPosition(body, { x: width - half, y: body.position.y });
          Body.setVelocity(body, { x: -Math.abs(body.velocity.x) * 0.4, y: body.velocity.y });
        }
        const element = elementsRef.current.get(id);
        if (!element) continue;
        element.outer.style.transform = `translate3d(${body.position.x - half}px, ${
          body.position.y - half
        }px, 0)`;
        element.outer.style.opacity = "1";
        if (element.inner) {
          const speed = Math.hypot(body.velocity.x, body.velocity.y);
          const tilt =
            reducedMotionRef.current || body.isSleeping || speed < 0.25
              ? 0
              : clamp(body.velocity.x * 0.7, -11, 11);
          element.inner.style.transform = `rotate(${tilt}deg)`;
        }
      }
    };
    frame = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(frame);
  }, []);

  // Pointer drag uses a static Matter body, then hands the flick back to the
  // engine on release. The outer tile never rotates, keeping its tap contour.
  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      const drag = dragRef.current;
      const node = stageRef.current;
      if (!drag || event.pointerId !== drag.pointerId || !node) return;
      if (event.cancelable) event.preventDefault();
      const rect = node.getBoundingClientRect();
      const cube = bodiesRef.current.get(drag.id);
      if (!cube) return;
      const cubeSize = sizeRef.current;
      const half = cubeSize / 2;
      const nextX = clamp(event.clientX - rect.left - drag.offsetX, half, Math.max(half, rect.width - half));
      const nextY = clamp(event.clientY - rect.top - drag.offsetY, half, Math.max(half, rect.height - half));
      const now = performance.now();
      const seconds = Math.max(0.008, (now - drag.lastTime) / 1000);
      const velocity = throwCubeVelocity(nextX - drag.lastX, nextY - drag.lastY, seconds);
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 4) {
        drag.moved = true;
      }
      drag.lastX = nextX;
      drag.lastY = nextY;
      drag.lastTime = now;
      drag.vx = velocity.vx;
      drag.vy = velocity.vy;
      Body.setPosition(cube.body, { x: nextX, y: nextY });
    };

    const finish = (event: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      dragRef.current = null;
      const cube = bodiesRef.current.get(drag.id);
      if (cube) {
        Body.setStatic(cube.body, false);
        Sleeping.set(cube.body, false);
        cube.body.isSleeping = false;
        Body.setVelocity(cube.body, {
          x: clamp(drag.vx / 60, -40, 40),
          y: clamp(drag.vy / 60, -40, 40),
        });
      }
      if (drag.moved) suppressClickRef.current = performance.now() + 350;
    };

    const cancel = () => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      const cube = bodiesRef.current.get(drag.id);
      if (cube) {
        Body.setStatic(cube.body, false);
        Sleeping.set(cube.body, false);
      }
    };

    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
    };
  }, []);

  const startDrag = (event: React.PointerEvent<HTMLElement>, id: string) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const node = stageRef.current;
    const cube = bodiesRef.current.get(id);
    if (!node || !cube) return;
    event.stopPropagation();
    const rect = node.getBoundingClientRect();
    const half = sizeRef.current / 2;
    dragRef.current = {
      id,
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left - (cube.body.position.x - half),
      offsetY: event.clientY - rect.top - (cube.body.position.y - half),
      startX: event.clientX,
      startY: event.clientY,
      lastX: cube.body.position.x,
      lastY: cube.body.position.y,
      lastTime: performance.now(),
      moved: false,
      vx: 0,
      vy: 0,
    };
    Sleeping.set(cube.body, false);
    cube.body.isSleeping = false;
    Body.setStatic(cube.body, true);
    Body.setVelocity(cube.body, { x: 0, y: 0 });
  };

  const handleOpen = (entry: StoreFile) => {
    if (performance.now() < suppressClickRef.current) return;
    onOpen(entry);
  };

  const dateFormatter = new Intl.DateTimeFormat(localeFor(lang), { dateStyle: "medium" });

  if (stage.width === 0) {
    return (
      <div
        ref={stageRef}
        data-testid="store-cube-space"
        className="relative h-[430px] overflow-hidden rounded-[28px] border border-zinc-200/80 bg-gradient-to-b from-white via-zinc-50 to-zinc-100 shadow-inner dark:border-zinc-800 dark:from-zinc-900 dark:via-zinc-900 dark:to-zinc-950 sm:h-[540px]"
      />
    );
  }

  return (
    <div
      ref={stageRef}
      data-testid="store-cube-space"
      className="relative h-[430px] overflow-hidden rounded-[28px] border border-zinc-200/80 bg-gradient-to-b from-white via-zinc-50 to-zinc-100 shadow-inner dark:border-zinc-800 dark:from-zinc-900 dark:via-zinc-900 dark:to-zinc-950 sm:h-[540px]"
      aria-label={t.store_cubes_hint}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-60 [background-image:radial-gradient(circle,rgba(113,113,122,0.18)_1px,transparent_1px)] [background-size:24px_24px] dark:opacity-40"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-zinc-200/80 to-transparent dark:from-black/50"
      />
      {visibleFiles.map((entry) => {
        const compact = size < 104;
        const kind = kindLabel(entry, t);
        return (
          <article
            key={entry.id}
            data-file-cube={entry.id}
            role="button"
            tabIndex={0}
            aria-label={`${entry.title} — ${kind}`}
            title={`${entry.title}\n${kind}`}
            onPointerDown={(event) => startDrag(event, entry.id)}
            onClick={() => handleOpen(entry)}
            onKeyDown={(event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onOpen(entry);
              }
            }}
            onDragStart={(event) => event.preventDefault()}
            className="absolute left-0 top-0 touch-none select-none rounded-[18px] outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 focus-visible:ring-offset-2 dark:focus-visible:ring-zinc-100 dark:focus-visible:ring-offset-zinc-900"
            style={{ width: size, height: size, opacity: 0, willChange: "transform" }}
            ref={(element) => {
              if (!element) {
                elementsRef.current.delete(entry.id);
                return;
              }
              elementsRef.current.set(entry.id, {
                outer: element,
                inner: element.querySelector<HTMLElement>("[data-cube-visual]"),
              });
            }}
          >
            <div
              data-cube-visual
              className="store-cube absolute inset-0 overflow-hidden rounded-[18px] border border-zinc-200 bg-white text-zinc-900 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-50"
            >
              {entry.kind === "image" && entry.content_url && (
                <img
                  src={entry.content_url}
                  alt=""
                  draggable={false}
                  loading="lazy"
                  className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-25"
                />
              )}
              <div
                className={`pointer-events-none absolute inset-0 ${
                  entry.kind === "link"
                    ? "bg-gradient-to-br from-violet-50/70 via-white/80 to-white dark:from-violet-950/50 dark:via-zinc-800/80 dark:to-zinc-800"
                    : entry.kind === "image"
                      ? "bg-gradient-to-br from-emerald-50/65 via-white/80 to-white dark:from-emerald-950/40 dark:via-zinc-800/80 dark:to-zinc-800"
                      : "bg-gradient-to-br from-amber-50/65 via-white/85 to-white dark:from-amber-950/35 dark:via-zinc-800/85 dark:to-zinc-800"
                }`}
              />
              <div className="relative flex h-full flex-col justify-between p-2.5">
                <div className="flex items-start justify-between gap-1">
                  <span
                    className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/80 shadow-sm ring-1 ring-zinc-200/80 dark:bg-zinc-900/70 dark:ring-zinc-700 ${
                      entry.kind === "link"
                        ? "text-violet-600 dark:text-violet-300"
                        : entry.kind === "image"
                          ? "text-emerald-600 dark:text-emerald-300"
                          : "text-amber-600 dark:text-amber-300"
                    }`}
                  >
                    {entry.kind === "link" ? (
                      <Link2 className="h-3.5 w-3.5" />
                    ) : entry.kind === "image" ? (
                      <FileImage className="h-3.5 w-3.5" />
                    ) : (
                      <FileText className="h-3.5 w-3.5" />
                    )}
                  </span>
                  {canDelete(entry) && (
                    <button
                      type="button"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation();
                        onDelete(entry);
                      }}
                      onKeyDown={(event) => event.stopPropagation()}
                      className="pointer-events-auto relative flex h-6 w-6 items-center justify-center rounded-full bg-white/80 text-zinc-400 shadow-sm ring-1 ring-zinc-200/70 transition after:absolute after:-inset-2 after:content-[''] hover:bg-red-50 hover:text-red-600 dark:bg-zinc-900/80 dark:text-zinc-400 dark:ring-zinc-700 dark:hover:bg-red-950/50 dark:hover:text-red-300"
                      aria-label={`${t.store_delete}: ${entry.title}`}
                      title={t.store_delete}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>

                <div className="min-w-0">
                  <p
                    className={`store-cube-title font-extrabold leading-tight ${
                      compact ? "line-clamp-3 text-[10px]" : "line-clamp-3 text-xs"
                    }`}
                  >
                    {entry.title}
                  </p>
                  {!compact && (
                    <p className="mt-0.5 truncate text-[9px] font-semibold text-zinc-500 dark:text-zinc-400">
                      {kind}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-1">
                  <span
                    className="truncate text-[8px] font-bold text-amber-700 dark:text-amber-300"
                    title={dateFormatter.format(new Date(entry.expires_at))}
                  >
                    {t.store_expires_in.replace("{n}", String(expiryDays(entry)))}
                  </span>
                  {entry.kind === "link" ? (
                    <ArrowUpRight className="h-3 w-3 shrink-0 text-zinc-500 dark:text-zinc-300" />
                  ) : (
                    <Download className="h-3 w-3 shrink-0 text-zinc-500 dark:text-zinc-300" />
                  )}
                </div>
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
};
