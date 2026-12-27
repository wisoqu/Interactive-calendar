import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import type { BoardItem, CalendarEvent, ClassMember, ClassScheduleImage, CalendarItem } from "../src/types.ts";
import fs from "node:fs";
import path from "node:path";

/**
 * Focused DOM tests for the pieces that are easy to regress visually:
 * presence labels, the six-reaction picker, read receipts and proportional
 * calendar heights. They run in jsdom, so no browser download is required.
 */
async function main() {
  const dom = new JSDOM("<!doctype html><html><body><div id=\"root\"></div></body></html>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  const { window } = dom;
  const globals = globalThis as unknown as Record<string, unknown>;
  const define = (key: string, value: unknown) =>
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  define("window", window);
  define("document", window.document);
  define("navigator", window.navigator);
  define("localStorage", window.localStorage);
  define("HTMLElement", window.HTMLElement);
  define("Node", window.Node);
  define("getComputedStyle", window.getComputedStyle);
  define("requestAnimationFrame", (callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(Date.now()), 0));
  define("cancelAnimationFrame", (id: number) => window.clearTimeout(id));
  define("IS_REACT_ACT_ENVIRONMENT", true);

  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { act } = await import("react");
  const { ThemeLanguageProvider, useThemeLanguage } = await import(
    "../src/store/ThemeLanguageContext.tsx"
  );
  const { PresenceDot } = await import("../src/components/PresenceDot.tsx");
  const { ReactionBar } = await import("../src/components/chat/ReactionBar.tsx");
  const { ReadReceipt } = await import("../src/components/chat/ReadReceipt.tsx");
  const { NotificationWindow } = await import("../src/components/NotificationWindow.tsx");
  const { WeekGridView } = await import("../src/components/calendar/WeekGridView.tsx");
  const { MonthGridView } = await import("../src/components/calendar/MonthGridView.tsx");
  const { WeekAgendaView } = await import("../src/components/calendar/WeekAgendaView.tsx");
  const { EventViewModal } = await import("../src/components/calendar/EventViewModal.tsx");
  const { DayTimeline } = await import("../src/components/calendar/DayTimeline.tsx");
  const { WeekTimeline } = await import("../src/components/calendar/WeekTimeline.tsx");
  const { CalendarItemSheet } = await import("../src/components/calendar/CalendarItemSheet.tsx");
  const { DayEventsSheet } = await import("../src/components/calendar/DayEventsSheet.tsx");
  const { findConflicts } = await import("../src/utils/myCalendar.ts");
  const { BoardItemEditor } = await import("../src/components/board/BoardItemEditor.tsx");
  const { SchedulePhotoBar } = await import("../src/components/calendar/SchedulePhotoBar.tsx");
  const { SchedulePhotoDialog } = await import("../src/components/calendar/SchedulePhotoDialog.tsx");
  const { googleCalendarUrlFor } = await import("../src/components/calendar/CalendarFeedCard.tsx");
  const { googleCalendarEventUrl } = await import("../src/utils/googleCalendar.ts");
  const { remainingRetention, dataUrlByteSize } = await import("../src/utils/imageUpload.ts");
  const { CardBody } = await import("../src/pages/StorePage.tsx");
  const {
    clampBoardPosition,
    filterBoardItems,
    formatBoardDate,
    boardDateTone,
    sortBoardItems,
  } = await import("../src/utils/board.ts");

  const en = (await import("../src/i18n/en.ts")).en;
  let passed = 0;
  const step = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    passed += 1;
    console.log(`  [PASS] ${name}`);
  };
  const container = window.document.getElementById("root") as HTMLElement;
  const render = async (node: React.ReactElement) => {
    const root = createRoot(container);
    await act(async () => {
      root.render(<ThemeLanguageProvider>{node}</ThemeLanguageProvider>);
    });
    return {
      container,
      unmount: async () => {
        await act(async () => root.unmount());
      },
    };
  };

  console.log("Running frontend DOM checks...\n");

  await step("Presence dot renders online and last-seen labels", async () => {
    const view = await render(
      <PresenceDot lastSeenAt={new Date().toISOString()} withLabel />
    );
    assert.match(container.textContent || "", /Online/);
    await view.unmount();

    const old = new Date(Date.now() - 5 * 60_000).toISOString();
    const view2 = await render(<PresenceDot lastSeenAt={old} withLabel />);
    assert.match(container.textContent || "", /Last seen 5 min ago/);
    await view2.unmount();
  });

  await step("Reaction bar offers exactly six reactions and reports toggles", async () => {
    const toggled: string[] = [];
    const view = await render(
      <ReactionBar
        reactions={[
          {
            reaction: "heart",
            count: 2,
            me: true,
            users: [{ user_id: "u1", display_name: "Alice" }],
          },
        ]}
        mine={false}
        onToggle={(code) => toggled.push(code)}
        t={en}
      />
    );
    assert.match(container.textContent || "", /❤️/);
    assert.match(container.textContent || "", /2/);

    const pickerButton = container.querySelector('button[aria-label="Add reaction"]') as HTMLButtonElement;
    assert.ok(pickerButton, "picker button exists");
    await act(async () => {
      pickerButton.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    const menuItems = container.querySelectorAll('[role="menuitem"]');
    assert.equal(menuItems.length, 6, "exactly six fixed reactions");
    await act(async () => {
      (menuItems[5] as HTMLButtonElement).dispatchEvent(
        new window.MouseEvent("click", { bubbles: true })
      );
    });
    assert.deepEqual(toggled, ["party"]);
    await view.unmount();
  });

  await step("Read receipts show sent / partial / all states", async () => {
    const view = await render(
      <ReadReceipt
        readBy={[
          {
            user_id: "u2",
            display_name: "Bob",
            avatar_url: null,
            read_at: new Date().toISOString(),
          },
        ]}
        total={3}
        createdAt={new Date().toISOString()}
        lang="en"
        t={en}
      />
    );
    assert.match(container.textContent || "", /Read by 1 of 3/);
    await view.unmount();

    const viewAll = await render(
      <ReadReceipt readBy={[]} total={1} createdAt={new Date().toISOString()} lang="en" t={en} />
    );
    assert.match(container.textContent || "", /Sent/);
    await viewAll.unmount();
  });

  await step("Notification window stays hidden until there is something to show", async () => {
    window.localStorage.setItem(
      "ic-notification-window",
      JSON.stringify({ x: 20, y: 20, width: 320, height: 240, minimized: false, hidden: true })
    );
    const view = await render(<NotificationWindow onOpen={() => undefined} />);
    assert.equal(container.querySelector("#notification-window"), null);
    assert.equal(container.querySelector("#notification-window-restore"), null);
    await view.unmount();
  });

  await step("Week view gives events height proportional to duration", async () => {
    const day = new Date(2026, 2, 2);
    const event = (id: string, startHour: number, endHour: number) => ({
      id,
      classroom_id: "c1",
      creator_id: "u1",
      creator_username: "u1",
      title: id,
      starts_at: new Date(day.getFullYear(), day.getMonth(), day.getDate(), startHour).toISOString(),
      ends_at: new Date(day.getFullYear(), day.getMonth(), day.getDate(), endHour).toISOString(),
      created_at: "",
      updated_at: "",
    });
    const view = await render(
      <WeekGridView
        weekDays={[day]}
        events={[event("short", 9, 10), event("long", 10, 12)]}
        canManage={false}
        lang="en"
        t={en}
        onCreateForDateHour={() => undefined}
        onSelectEvent={() => undefined}
      />
    );
    const buttons = Array.from(container.querySelectorAll("button[title]")) as HTMLButtonElement[];
    const short = buttons.find((button) => button.getAttribute("title")?.startsWith("short"));
    const long = buttons.find((button) => button.getAttribute("title")?.startsWith("long"));
    assert.ok(short && long);
    // Heights are expressed as multiples of the CSS `--hour-height` variable so
    // the same grid can shrink on paper without changing the event text size.
    assert.match(short.style.height, /--hour-height\) \* 1\)/);
    assert.match(long.style.height, /--hour-height\) \* 2\)/, "a two-hour event is twice as tall");
    await view.unmount();
  });

  await step("Month view sizes event chips by duration", async () => {
    const day = new Date(2026, 2, 2);
    const event = {
      id: "month-event",
      classroom_id: "c1",
      creator_id: "u1",
      creator_username: "u1",
      title: "Month event",
      starts_at: new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9).toISOString(),
      ends_at: new Date(day.getFullYear(), day.getMonth(), day.getDate(), 11).toISOString(),
      created_at: "",
      updated_at: "",
    };
    const view = await render(
      <MonthGridView
        currentDate={day}
        events={[event]}
        canManage={false}
        lang="en"
        t={en}
        onCreateForDate={() => undefined}
        onSelectEvent={() => undefined}
      />
    );
    const chip = container.querySelector('button[title^="Month event"]') as HTMLButtonElement;
    assert.ok(chip, "event chip rendered");
    assert.equal(chip.style.minHeight, "60px", "120 minutes × 0.5 px stays visible");
    await view.unmount();
  });

  await step("Month birthdays are compact badges that open a names popup", async () => {
    const day = new Date(2026, 2, 2);
    const birthday: import("../src/types.ts").BirthdayOccurrence = {
      user_id: "birthday-user",
      display_name: "Анна",
      username: "anna",
      date_at: "2026-03-02",
      month_day: "03-02",
    };
    const view = await render(
      <MonthGridView
        currentDate={day}
        events={[]}
        birthdays={[birthday]}
        canManage={false}
        lang="en"
        t={en}
        onCreateForDate={() => undefined}
        onSelectEvent={() => undefined}
      />
    );
    const badge = container.querySelector(
      '[data-birthday-badge="2026-03-02"]'
    ) as HTMLButtonElement;
    assert.ok(badge, "the date number gets a small birthday badge");
    assert.match(badge.textContent || "", /1/, "the badge shows how many birthdays");
    assert.doesNotMatch(
      container.querySelector("#month-grid")?.textContent || "",
      /Анна/,
      "names no longer take a full chip inside the month cell"
    );
    await act(async () => {
      badge.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    const popover = container.querySelector("#birthday-popover");
    assert.ok(popover, "tapping the badge opens a compact popup");
    assert.match(popover?.textContent || "", /Анна/);
    assert.match(popover?.textContent || "", /Birthday/);
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    });
    assert.equal(container.querySelector("#birthday-popover"), null);
    await view.unmount();
  });

  await step("Phone month grid fits seven columns and opens a day sheet", async () => {
    const originalMatchMedia = window.matchMedia;
    const query = "(max-width: 767px)";
    const media = {
      matches: true,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    };
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: () => media,
    });

    const day = new Date(2026, 2, 2);
    const event = {
      id: "phone-month-event",
      classroom_id: "c1",
      creator_id: "u1",
      creator_username: "u1",
      title: "Phone month event",
      starts_at: new Date(2026, 2, 2, 9).toISOString(),
      ends_at: new Date(2026, 2, 2, 11).toISOString(),
      created_at: "",
      updated_at: "",
    };
    const view = await render(
      <MonthGridView
        currentDate={day}
        events={[event]}
        canManage
        lang="en"
        t={en}
        onCreateForDate={() => undefined}
        onSelectEvent={() => undefined}
      />
    );
    const mobileGrid = container.querySelector("#month-grid-mobile");
    assert.ok(mobileGrid, "phone month grid is rendered");
    // The desktop grid is still mounted, but hidden: beforeprint must have a
    // full month grid to print even when the window is phone-sized.
    const printGrid = container.querySelector("#month-grid");
    assert.ok(printGrid, "desktop month grid is mounted for printing");
    assert.ok(
      printGrid?.parentElement?.classList.contains("hidden"),
      "desktop month grid stays hidden on a phone"
    );
    const dayButtons = Array.from(
      mobileGrid?.querySelectorAll(":scope > div:last-child > button") || []
    );
    assert.equal(dayButtons.length, 42, "six weeks stay inside the viewport");
    const secondDay = dayButtons.find((button) =>
      (button.getAttribute("aria-label") || "").startsWith("Monday, March 2")
    );
    assert.ok(secondDay, "day cell carries an accessible date label");
    await act(async () => {
      secondDay.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    const sheet = container.querySelector("#day-events-sheet");
    assert.ok(sheet, "tapping a day opens the translucent day sheet");
    assert.match(sheet?.textContent || "", /Phone month event/);
    assert.equal(document.body.style.overflow, "hidden", "sheet locks background scroll");
    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    });
    assert.equal(container.querySelector("#day-events-sheet"), null);
    assert.equal(document.body.style.overflow, "", "scroll lock is restored");
    await view.unmount();
    window.matchMedia = originalMatchMedia;
  });

  await step("Phone week view replaces the clipped time grid with a day agenda", async () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: () => ({
        matches: true,
        media: "",
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
    const monday = new Date(2026, 2, 2);
    const tuesday = new Date(2026, 2, 3);
    const day = (offset: number) => new Date(2026, 2, 2 + offset);
    const event = {
      id: "phone-week-event",
      classroom_id: "c1",
      creator_id: "u1",
      creator_username: "u1",
      title: "Tuesday phone event",
      starts_at: new Date(2026, 2, 3, 9).toISOString(),
      ends_at: new Date(2026, 2, 3, 10).toISOString(),
      created_at: "",
      updated_at: "",
    };
    const view = await render(
      <WeekGridView
        weekDays={[monday, tuesday, ...Array.from({ length: 5 }, (_, index) => day(index + 2))]}
        events={[event]}
        canManage
        lang="en"
        t={en}
        onCreateForDateHour={() => undefined}
        onSelectEvent={() => undefined}
      />
    );
    assert.ok(container.querySelector("#week-grid-mobile"));
    const printWeekGrid = container.querySelector("#week-grid");
    assert.ok(printWeekGrid, "desktop week grid is mounted for printing");
    assert.ok(
      printWeekGrid?.parentElement?.classList.contains("hidden"),
      "desktop week grid stays hidden on a phone"
    );
    const tabs = Array.from(container.querySelectorAll('#week-grid-mobile [role="tab"]'));
    assert.equal(tabs.length, 7);
    const tuesdayTab = tabs[1] as HTMLElement;
    await act(async () => {
      tuesdayTab.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.match(container.textContent || "", /Tuesday phone event/);
    assert.match(container.textContent || "", /Tuesday/);
    await view.unmount();
    window.matchMedia = originalMatchMedia;
  });

  await step("Printing is landscape, marginless and prints the grid only", () => {
    const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");
    const css = read("src/index.css");
    const pageStart = css.indexOf("\n@page {");
    assert.ok(pageStart >= 0, "the print stylesheet declares a page box");
    const pageRule = css.slice(pageStart, css.indexOf("}", pageStart) + 1);
    assert.match(pageRule, /size:\s*A4 landscape/, "the calendar prints in landscape");
    assert.match(pageRule, /margin:\s*0/, "a zero page margin suppresses browser headers/footers");
    assert.doesNotMatch(css, /size:\s*A4 portrait/, "no portrait rule remains");
    assert.match(
      css,
      /body\s*\{[\s\S]*?padding:\s*6mm 8mm !important/,
      "body padding restores a printable margin after the page margin is zeroed"
    );

    // "удали все знаки и обозначения, оставь только сетку календаря"
    assert.match(
      css,
      /#classroom-print-header,\s*#my-calendar-print-header,\s*#classroom-print-footer,\s*#my-calendar-print-footer\s*\{[\s\S]*?display:\s*none !important/,
      "paper carries no heading, signature or date block"
    );
    const calendar = read("src/pages/CalendarPage.tsx");
    const personal = read("src/pages/MyCalendarPage.tsx");
    assert.doesNotMatch(calendar, /classroom-print-(header|footer)/, "the class sheet is the grid alone");
    assert.doesNotMatch(personal, /my-calendar-print-(header|footer)/, "the personal sheet is the grid alone");
    assert.doesNotMatch(calendar + personal, /print_signature|print_date/, "no signature/date lines remain");

    // One sheet: a month is six fixed rows, the timelines shrink their hour.
    assert.match(
      css,
      /#month-grid \[class\*="min-h-\[112px\]\"\][\s\S]*?height:\s*30mm !important;[\s\S]*?max-height:\s*30mm !important;/,
      "six month rows are pinned to the sheet and a busy day clips its own cell"
    );
    assert.match(css, /--hour-height:\s*var\(--print-hour-height, 36px\)/, "the week grid prints on the fitted hour");
    assert.match(css, /--hour-height:\s*var\(--print-hour-height, 30px\)/, "the day grid prints on the fitted hour");
    for (const view of ["DayTimeline", "WeekTimeline", "WeekGridView"]) {
      assert.match(
        read(`src/components/calendar/${view}.tsx`),
        /printHourHeightVars\(maxHour - minHour \+ 1/,
        `${view} hands the printer a height that fits one sheet`
      );
    }
    const layout = read("src/utils/weekLayout.ts");
    assert.match(layout, /PRINT_SHEET_MM = 194/, "the paper budget is a landscape sheet minus its padding");
    assert.match(layout, /"--print-hour-height"/, "the fitted hour travels as an inert print-only variable");

    assert.match(
      css,
      /\.print\\:hidden\s*\{[\s\S]*?display:\s*none !important/,
      "print:hidden wins over a display utility on the same element"
    );
    assert.match(css, /#root\s*\{[\s\S]*?min-height:\s*0 !important/, "the app shell does not force a blank second page");
    assert.match(
      css,
      /\[data-testid="day-timeline"\] \[data-testid="day-item"\][\s\S]*?padding-top:\s*1px !important/,
      "a one-hour event keeps its title and time inside the printed card"
    );

    const day = read("src/components/calendar/DayTimeline.tsx");
    assert.match(day, /<p[^>]*print:hidden[^>]*>\s*\{t\.no_events_day_hint\}/, "the empty-day hint is a screen-only action");

    assert.match(calendar, /id="print-calendar-btn"/);
    assert.match(calendar, /filter=\{listFilter\}/, "the printed list heading and visible filter share one state");
    assert.match(personal, /id="print-my-calendar-btn"/, "personal calendar can print from a phone");
    assert.match(personal, /aria-label=\{t\.print_schedule\}/, "the print control keeps an accessible name");
    assert.match(personal, /dayItems\.length === 0[\s\S]{0,120}print:hidden/, "empty-day actions are not printed");
  });

  await step("Week agenda groups events by day and shows type/audience badges", async () => {
    const monday = new Date(2026, 2, 2);
    const tuesday = new Date(2026, 2, 3);
    const event = {
      id: "agenda-event",
      classroom_id: "c1",
      creator_id: "u1",
      creator_username: "u1",
      title: "Project deadline",
      starts_at: new Date(2026, 2, 2, 9).toISOString(),
      ends_at: new Date(2026, 2, 2, 10).toISOString(),
      color: "amber" as const,
      event_type: "deadline" as const,
      audience: "subgroup" as const,
      recipient_ids: ["u2"],
      going_count: 3,
      created_at: "",
      updated_at: "",
    };
    const view = await render(
      <WeekAgendaView
        weekDays={[monday, tuesday]}
        events={[event]}
        canManage
        lang="en"
        t={en}
        onCreateForDate={() => undefined}
        onSelectEvent={() => undefined}
      />
    );
    const text = container.textContent || "";
    assert.match(text, /Project deadline/);
    assert.match(text, /Deadline/, "event type badge");
    assert.match(text, /Selected members/, "subgroup badge");
    assert.match(text, /3 going/, "RSVP count");
    assert.equal(container.querySelectorAll("#week-agenda section").length, 2);
    assert.match(text, /No events/, "empty day keeps a friendly placeholder");
    assert.equal(
      Array.from(container.querySelectorAll("button")).filter((button) =>
        (button.textContent || "").trim().startsWith("+")
      ).length,
      2,
      "each day has its own add button"
    );
    await view.unmount();
  });

  await step("Event details expose RSVP going / not going actions", async () => {
    const calls: Array<string | null> = [];
    const event = {
      id: "rsvp-event",
      classroom_id: "c1",
      creator_id: "u1",
      creator_username: "u1",
      creator_display_name: "Teacher",
      title: "Meeting",
      starts_at: new Date(2026, 2, 2, 9).toISOString(),
      ends_at: new Date(2026, 2, 2, 10).toISOString(),
      color: "blue" as const,
      event_type: "meeting" as const,
      audience: "class" as const,
      reminder_minutes: 30,
      going_count: 1,
      not_going_count: 2,
      my_rsvp: null,
      created_at: "",
      updated_at: "",
    };
    const view = await render(
      <EventViewModal
        event={event}
        lang="en"
        t={en}
        onClose={() => undefined}
        onRsvp={async (status) => {
          calls.push(status);
        }}
      />
    );
    const googleLink = container.querySelector("#event-google-link") as HTMLAnchorElement | null;
    assert.ok(googleLink, "event details offer a Google Calendar deep link");
    assert.match(googleLink.href, /action=TEMPLATE/);
    assert.match(googleLink.href, /dates=\d{8}T\d{6}Z%2F\d{8}T\d{6}Z/);
    assert.equal(googleLink.target, "_blank");

    const buttons = Array.from(container.querySelectorAll("button"));
    const going = buttons.find((button) => (button.textContent || "").includes("I'm going"));
    const notGoing = buttons.find((button) => (button.textContent || "").includes("Can't go"));
    assert.ok(going && notGoing);
    await act(async () => {
      going.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      notGoing.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.deepEqual(calls, ["going", "not_going"]);
    assert.match(container.textContent || "", /1 going/);
    assert.match(container.textContent || "", /2 can't go/);
    await view.unmount();
  });

  await step("Store ordering, filters, drag bounds and date helpers", () => {
    const base = {
      classroom_id: "cr1",
      creator_id: "u1",
      creator_username: "alice",
      creator_display_name: "Alice",
      color: "zinc" as const,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    };
    const items: BoardItem[] = [
      {
        ...base,
        id: "note-old",
        kind: "note",
        title: "Old note",
        pinned: false,
        body: null,
        date_at: null,
        x: 0,
        y: 0,
        z: 1,
        updated_at: "2026-01-01T00:00:00.000Z",
      },
      {
        ...base,
        id: "date-late",
        kind: "date",
        title: "Late date",
        pinned: false,
        body: null,
        date_at: "2026-12-20",
        x: 0,
        y: 0,
        z: 2,
        updated_at: "2026-01-02T00:00:00.000Z",
      },
      {
        ...base,
        id: "pinned-note",
        kind: "note",
        title: "Pinned note",
        pinned: true,
        body: null,
        date_at: null,
        x: 0,
        y: 0,
        z: 3,
        updated_at: "2026-01-03T00:00:00.000Z",
      },
      {
        ...base,
        id: "date-soon",
        kind: "date",
        title: "Soon date",
        pinned: false,
        body: null,
        date_at: "2026-12-01",
        x: 0,
        y: 0,
        z: 4,
        updated_at: "2026-01-04T00:00:00.000Z",
      },
    ];

    assert.deepEqual(
      sortBoardItems(items).map((item) => item.id),
      ["pinned-note", "date-soon", "date-late", "note-old"]
    );
    assert.deepEqual(
      filterBoardItems(items, "pinned").map((item) => item.id),
      ["pinned-note"]
    );
    assert.deepEqual(
      filterBoardItems(items, "date").map((item) => item.id),
      ["date-late", "date-soon"]
    );
    assert.equal(filterBoardItems(items, "all").length, 4);
    assert.equal(filterBoardItems(items, "note").length, 2);

    assert.deepEqual(clampBoardPosition(-25, 900, 800, 600), { x: 0, y: 366 });
    assert.deepEqual(clampBoardPosition(999, -20, 800, 600), { x: 564, y: 0 });
    assert.deepEqual(clampBoardPosition(10.6, 20.2, 400, 300), { x: 11, y: 20 });
    assert.deepEqual(clampBoardPosition(50, 60, 100, 100), { x: 0, y: 0 });

    assert.match(formatBoardDate("2026-12-01", "en"), /2026/);
    assert.match(formatBoardDate("2026-12-01", "ru"), /2026/);
    assert.equal(formatBoardDate(null, "en"), "");
    const today = new Date();
    const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(
      today.getDate()
    ).padStart(2, "0")}`;
    assert.equal(boardDateTone(todayKey), "today");
    assert.equal(boardDateTone("2000-01-01"), "past");
    assert.equal(boardDateTone("2999-01-01"), "future");
    assert.equal(boardDateTone(null), "none");
  });

  await step("Store card shows kind, date, author and guarded actions", async () => {
    let pinCalls = 0;
    let frontCalls = 0;
    let deleteCalls = 0;
    let editCalls = 0;
    let toggleCalls = 0;
    const item: BoardItem = {
      id: "bi_demo",
      classroom_id: "cr1",
      creator_id: "u1",
      creator_username: "alice",
      creator_display_name: "Alice",
      kind: "date",
      title: "History exam",
      body: "Room 204, bring a pen",
      date_at: "2026-12-01",
      color: "amber",
      pinned: true,
      x: 20,
      y: 30,
      z: 2,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    };
    const handlers = {
      onMenuToggle: () => {
        toggleCalls += 1;
      },
      onPin: () => {
        pinCalls += 1;
      },
      onFront: () => {
        frontCalls += 1;
      },
      onUp: () => undefined,
      onDown: () => undefined,
      onEdit: () => {
        editCalls += 1;
      },
      onDelete: () => {
        deleteCalls += 1;
      },
    };
    const view = await render(
      <CardBody
        item={item}
        t={en}
        canEdit
        menuOpen
        onMenuToggle={handlers.onMenuToggle}
        onPin={handlers.onPin}
        onFront={handlers.onFront}
        onUp={handlers.onUp}
        onDown={handlers.onDown}
        onEdit={handlers.onEdit}
        onDelete={handlers.onDelete}
      />
    );
    assert.match(container.textContent || "", /History exam/);
    assert.match(container.textContent || "", /Room 204, bring a pen/);
    assert.match(container.textContent || "", /Added by Alice/);
    assert.match(container.textContent || "", /Pinned/);
    assert.match(container.textContent || "", /2026/);

    const click = async (label: string) => {
      const button = Array.from(container.querySelectorAll("button")).find(
        (node) => (node.textContent || "").trim() === label
      );
      assert.ok(button, `button ${label} exists`);
      await act(async () => {
        button!.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      });
    };
    await click("Unpin");
    await click("Bring to front");
    await click("Edit card");
    await click("Delete");
    assert.deepEqual(
      { pinCalls, frontCalls, editCalls, deleteCalls, toggleCalls },
      { pinCalls: 1, frontCalls: 1, editCalls: 1, deleteCalls: 1, toggleCalls: 0 }
    );

    const menuButton = container.querySelector("#board-menu-btn-bi_demo");
    assert.ok(menuButton);
    await act(async () => {
      menuButton!.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.equal(toggleCalls, 1);
    await view.unmount();

    const readOnly = await render(
      <CardBody
        item={item}
        t={en}
        canEdit={false}
        menuOpen={false}
        onMenuToggle={handlers.onMenuToggle}
        onPin={handlers.onPin}
        onFront={handlers.onFront}
        onUp={handlers.onUp}
        onDown={handlers.onDown}
        onEdit={handlers.onEdit}
        onDelete={handlers.onDelete}
      />
    );
    assert.equal(container.querySelector("#board-menu-btn-bi_demo"), null);
    assert.match(container.textContent || "", /History exam/);
    await readOnly.unmount();
  });

  await step("Store editor requires a title, adds date for dated kinds, submits payload", async () => {
    const saved: Array<Record<string, unknown>> = [];
    const view = await render(
      <BoardItemEditor
        item={null}
        saving={false}
        onClose={() => undefined}
        onSave={async (payload) => {
          saved.push(payload as unknown as Record<string, unknown>);
        }}
      />
    );
    const saveButton = container.querySelector("#board-save-btn") as HTMLButtonElement;
    assert.ok(saveButton);
    assert.equal(saveButton.disabled, true, "empty title cannot be saved");
    assert.equal(container.querySelector("#board-date-input"), null);

    const titleInput = container.querySelector("#board-title-input") as HTMLInputElement;
    const valueSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    await act(async () => {
      valueSetter.call(titleInput, "History exam");
      titleInput.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    assert.equal(saveButton.disabled, false);

    const dateKind = Array.from(container.querySelectorAll("button")).find(
      (button) => (button.textContent || "").trim() === "Date"
    );
    assert.ok(dateKind);
    await act(async () => {
      dateKind!.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    const dateInput = container.querySelector("#board-date-input") as HTMLInputElement;
    assert.ok(dateInput, "dated kind reveals a date input");
    assert.match(dateInput.value, /^\d{4}-\d{2}-\d{2}$/);

    const bodyInput = container.querySelector("#board-body-input") as HTMLTextAreaElement;
    const textareaSetter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value"
    )!.set!;
    await act(async () => {
      textareaSetter.call(bodyInput, "Room 204");
      bodyInput.dispatchEvent(new window.Event("input", { bubbles: true }));
    });

    await act(async () => {
      saveButton.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.equal(saved.length, 1);
    assert.equal(saved[0].title, "History exam");
    assert.equal(saved[0].kind, "date");
    assert.equal(saved[0].body, "Room 204");
    assert.match(String(saved[0].date_at), /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(saved[0].pinned, false);
    await view.unmount();
  });

  await step("Schedule bubbles show day photos, add actions and mobile scrolling", async () => {
    const monday = new Date(2027, 2, 2);
    const tuesday = new Date(2027, 2, 3);
    const viewed: string[] = [];
    const added: string[] = [];
    const image: ClassScheduleImage = {
      id: "sch_test",
      classroom_id: "c1",
      date_at: "2027-03-02",
      uploader_id: "u1",
      uploader_username: "teacher",
      uploader_display_name: "Teacher",
      image_url: "/api/classrooms/c1/schedule/sch_test/image",
      expires_at: "2027-03-03T00:00:00.000Z",
      created_at: "2027-03-02T08:00:00.000Z",
    };
    const view = await render(
      <SchedulePhotoBar
        days={[monday, tuesday]}
        images={[image]}
        canManage
        lang="en"
        t={en}
        onAdd={(day) => added.push(String(day.getDate()))}
        onView={(item) => viewed.push(item.id)}
        onDelete={() => undefined}
      />
    );
    assert.ok(container.querySelector("#schedule-photo-bar"));
    assert.ok(container.querySelector("#schedule-day-2027-03-02"));
    const thumb = container.querySelector("#schedule-day-2027-03-02 img") as HTMLImageElement;
    assert.equal(thumb.getAttribute("src"), image.image_url);
    const viewButton = thumb.closest("button") as HTMLButtonElement;
    await act(async () => {
      viewButton.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.deepEqual(viewed, ["sch_test"]);
    const addButton = container.querySelector("#schedule-day-2027-03-03 button") as HTMLButtonElement;
    assert.ok(addButton);
    await act(async () => {
      addButton.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.deepEqual(added, ["3"]);
    assert.match(
      container.querySelector("#schedule-photo-bar > div:last-child")?.className || "",
      /overflow-x-auto/,
      "the seven bubbles scroll horizontally on phones"
    );
    await view.unmount();

    const dialog = await render(
      <SchedulePhotoDialog
        open
        date={monday}
        image={null}
        canManage
        t={en}
        busy={false}
        error={null}
        onClose={() => undefined}
        onUpload={async () => undefined}
        onDelete={async () => undefined}
      />
    );
    assert.ok(container.querySelector("#schedule-photo-dialog"));
    assert.ok(container.querySelector("#schedule-photo-input"));
    assert.match(container.textContent || "", /No schedule photo for this day/);
    await dialog.unmount();
  });

  await step("Photo countdown, cheap byte estimate and Google Calendar deep link", () => {
    const soon = new Date(Date.now() + (3 * 24 * 60 + 2 * 60) * 60_000).toISOString();
    const remaining = remainingRetention(soon);
    assert.equal(remaining.expired, false);
    assert.equal(remaining.days, 3);
    assert.equal(remaining.hours, 2);
    assert.equal(remainingRetention(new Date(Date.now() - 1000).toISOString()).expired, true);
    assert.equal(remainingRetention(null).expired, true);

    assert.equal(dataUrlByteSize("data:image/png;base64,AAAA"), 3);
    assert.equal(dataUrlByteSize("data:image/png;base64,AAA="), 2);

    const google = googleCalendarUrlFor("https://example.com/ics/feed.ics");
    assert.match(google, /^https:\/\/calendar\.google\.com\/calendar\/render\?cid=/);
    assert.match(google, /webcal%3A%2F%2Fexample\.com%2Fics%2Ffeed\.ics/);
    assert.equal(googleCalendarUrlFor(""), "");

    const eventUrl = googleCalendarEventUrl({
      title: "Физика: зачёт",
      description: "Кабинет 302",
      starts_at: "2027-03-02T09:00:00.000Z",
      ends_at: "2027-03-02T10:30:00.000Z",
    });
    const parsed = new URL(eventUrl);
    assert.equal(parsed.origin + parsed.pathname, "https://calendar.google.com/calendar/render");
    assert.equal(parsed.searchParams.get("action"), "TEMPLATE");
    assert.equal(parsed.searchParams.get("text"), "Физика: зачёт");
    assert.equal(parsed.searchParams.get("dates"), "20270302T090000Z/20270302T103000Z");
    assert.equal(parsed.searchParams.get("details"), "Кабинет 302");
    assert.equal(
      googleCalendarEventUrl({
        title: "Broken",
        starts_at: "not-a-date",
        ends_at: "2027-03-02T10:30:00.000Z",
      }),
      ""
    );
  });

  await step("Fullscreen profile, onboarding and chat photo guardrails are wired", () => {
    const root = process.cwd();
    const account = fs.readFileSync(path.join(root, "src/components/AccountModal.tsx"), "utf8");
    assert.match(account, /h-\[100dvh\]/, "profile dialog fills the phone viewport");
    assert.match(account, /account-bio-input/);
    assert.match(account, /account-birth-date-input/);
    assert.match(account, /KeyDatesEditor/);
    assert.match(account, /account-modal-close/);
    assert.match(account, /account-unsaved-overlay/, "unsaved profile changes prompt before closing");
    assert.match(account, /account-save-before-close/);
    assert.match(account, /account-birthday-visible/, "birthday visibility is configurable");
    assert.match(account, /account-telegram-input/, "Telegram handle is editable in the profile");
    assert.match(account, /account-email-input/, "the profile shows and edits the account email");
    assert.match(account, /email: cleanEmail \|\| null/, "email changes are sent to PATCH /auth/me");
    assert.match(account, /email_taken/, "a taken email is reported on its own field");
    assert.match(account, /usernameChanged \|\| emailChanged/, "email changes ask for the current password");
    assert.match(account, /backdrop-blur/, "profile dialog keeps the translucent surface");

    const onboarding = fs.readFileSync(path.join(root, "src/components/OnboardingModal.tsx"), "utf8");
    assert.match(onboarding, /id="onboarding-modal"/);
    assert.match(onboarding, /id="onboarding-bio"/);
    assert.match(onboarding, /id="onboarding-birth-date"/);
    assert.match(onboarding, /id="onboarding-telegram"/);
    assert.match(onboarding, /id="onboarding-skip"/);
    assert.match(onboarding, /onboarding-finish/);
    assert.match(onboarding, /#\/classroom\/\$\{encodeURIComponent\(target\.id\)\}\/calendar/);
    assert.match(onboarding, /min-h-\[44px\]/, "onboarding buttons keep thumb-sized targets");

    const editor = fs.readFileSync(path.join(root, "src/components/calendar/EventEditorModal.tsx"), "utf8");
    assert.match(editor, /id="editor-google-link"/);
    assert.match(editor, /googleCalendarEventUrl/);

    const css = fs.readFileSync(path.join(root, "src/index.css"), "utf8");
    assert.match(css, /font-size: 16px !important/, "phone inputs avoid iOS auto-zoom");

    const authPage = fs.readFileSync(path.join(root, "src/pages/AuthPage.tsx"), "utf8");
    assert.match(authPage, /const registered = await apiClient\.register/);
    assert.match(authPage, /id="register-telegram"/);
    assert.match(authPage, /cleanTelegram/);
    assert.match(authPage, /applyUser\(registered\)/);
    assert.match(authPage, /PASSWORD_TOO_WEAK/, "registration shows a weak-password reason");
    assert.match(authPage, /PASSWORD_POLICY_CODES/, "all new-password errors are field-level");
    assert.match(authPage, /password\.length < MIN_NEW_PASSWORD_LENGTH/);

    const chat = fs.readFileSync(path.join(root, "src/components/ChatPanel.tsx"), "utf8");
    assert.match(chat, /id="chat-attach-photo"/);
    assert.match(chat, /id="chat-photo-input"/);
    assert.match(chat, /chat_photo_expires/);
    assert.match(chat, /\?download=1/);
    assert.match(chat, /h-\[44px\]/, "photo/send controls keep a thumb-sized target");
    assert.match(chat, /onPaste=\{handleComposerPaste\}/, "Ctrl+V attaches a photo");
    assert.match(chat, /onDoubleClick=/, "double-click attaches a photo");
    assert.match(chat, /imageFileFromTransfer/);

    const scheduleDialog = fs.readFileSync(
      path.join(root, "src/components/calendar/SchedulePhotoDialog.tsx"),
      "utf8"
    );
    assert.match(scheduleDialog, /onPaste=\{handlePaste\}/);
    assert.match(scheduleDialog, /onDoubleClick=/);
    assert.match(scheduleDialog, /imageFileFromTransfer/);

    const calendar = fs.readFileSync(path.join(root, "src/pages/CalendarPage.tsx"), "utf8");
    assert.match(calendar, /SchedulePhotoBar/);
    assert.match(calendar, /SchedulePhotoDialog/);
    assert.match(calendar, /open-schedule-photo-btn/);
    assert.match(calendar, /BirthdayStrip/);
    assert.match(
      calendar,
      /viewMode === "list" && <BirthdayStrip birthdays=\{birthdays\}/,
      "the big birthday strip is reserved for the plain list"
    );
    const authContext = fs.readFileSync(path.join(root, "src/store/AuthContext.tsx"), "utf8");
    assert.match(authContext, /birthday_visible: data\.birthday_visible/);
    assert.match(authContext, /telegram_username: data\.telegram_username/);

    const birthdayStrip = fs.readFileSync(
      path.join(root, "src/components/calendar/BirthdayStrip.tsx"),
      "utf8"
    );
    assert.match(birthdayStrip, /id="birthday-strip"/);
    assert.match(birthdayStrip, /birthday-chip-/);
  });

  await step("Neutral calendar palette, @ prefixed Telegram field and denylist controls stay wired", () => {
    const root = process.cwd();
    const calendar = fs.readFileSync(path.join(root, "src/pages/CalendarPage.tsx"), "utf8");
    assert.doesNotMatch(calendar, /(?:amber|orange)-\d/, "calendar has no orange accent classes");
    assert.match(calendar, /border-b border-zinc-200/, "calendar uses the plain previous header");

    const members = fs.readFileSync(path.join(root, "src/pages/MembersPage.tsx"), "utf8");
    assert.match(members, /id="members-blacklist-card"/);
    assert.match(members, /id="blacklist-username"/);
    assert.match(members, /id="blacklist-submit"/);

    const account = fs.readFileSync(path.join(root, "src/components/AccountModal.tsx"), "utf8");
    assert.match(account, /TELEGRAM_USERNAME_PATTERN|isValidTelegramUsername/, "Telegram validation is shared");
    assert.match(account, /stripTelegramAt/, "the @ prefix is normalised before saving");

    const onboarding = fs.readFileSync(
      path.join(root, "src/components/OnboardingModal.tsx"),
      "utf8"
    );
    assert.match(onboarding, /role=\{telegramError \? "alert"/, "Telegram errors are announced");
    assert.match(onboarding, /isValidTelegramUsername/);

    const avatar = fs.readFileSync(path.join(root, "src/components/Avatar.tsx"), "utf8");
    assert.match(avatar, /<img/);

    const myPage = fs.readFileSync(path.join(root, "src/pages/MyCalendarPage.tsx"), "utf8");
    assert.match(myPage, /CalendarFeedCard/, "the feed card lives on the personal calendar");
    assert.match(myPage, /TelegramDigestCard/, "the Telegram digest card lives on the personal calendar");
    const telegramCard = fs.readFileSync(
      path.join(root, "src/components/calendar/TelegramDigestCard.tsx"),
      "utf8"
    );
    assert.match(telegramCard, /id="telegram-connect-btn"/);
    assert.match(telegramCard, /id="telegram-unlink-btn"/);
    assert.match(telegramCard, /getTelegramLink/);
    assert.match(
      telegramCard,
      /if \(!status\) return null/,
      "the card hides itself until the server reports the bot state"
    );
    assert.match(
      telegramCard,
      /!status\.configured && !status\.linked/,
      "an unconfigured bot renders nothing instead of a disabled feature"
    );
    assert.match(myPage, /ScheduleImportDialog/);
    const importDialog = fs.readFileSync(
      path.join(root, "src/components/calendar/ScheduleImportDialog.tsx"),
      "utf8"
    );
    assert.match(importDialog, /id="schedule-import-confirm"/, "import needs an explicit confirmation");
    assert.match(importDialog, /parseScheduleCsv/, "the preview is parsed before writing");

    // Regression: a white card in dark mode turned its white text invisible.
    const list = fs.readFileSync(
      path.join(root, "src/components/calendar/EventListView.tsx"),
      "utf8"
    );
    const surfaceLines = list
      .split("\n")
      .filter((line) => /\bbg-white\b/.test(line) && !/hover:bg-white/.test(line));
    assert.ok(surfaceLines.length > 0, "the event card has a surface");
    for (const line of surfaceLines) {
      assert.match(line, /dark:bg-zinc-[89]|dark:bg-white|bg-white\//, "every white surface has a dark variant");
    }
  });

  await step("Account deletion exposes a confirmed, password-gated danger zone", () => {
    const root = process.cwd();
    const account = fs.readFileSync(path.join(root, "src/components/AccountModal.tsx"), "utf8");
    assert.match(account, /id="account-danger-zone"/);
    assert.match(account, /id="account-delete-password"/);
    assert.match(account, /type="password"/);
    assert.match(account, /id="account-delete-btn"/);
    assert.match(account, /account-delete-confirm/);
    assert.match(account, /await apiClient\.deleteAccount\(deletePassword\)/);
    assert.match(account, /await logout\(\)/, "the local session is cleared after deletion");
    assert.match(account, /min-h-11/, "the destructive button keeps a thumb-sized target");

    const client = fs.readFileSync(path.join(root, "src/api/client.ts"), "utf8");
    assert.match(client, /async deleteAccount\(password: string\)/);
    assert.match(client, /"\/auth\/me", \{\s*method: "DELETE"/);

    const confirm = fs.readFileSync(path.join(root, "src/components/ConfirmModal.tsx"), "utf8");
    assert.match(confirm, /z-\[120\]/, "the confirm layer sits above the account modal");
  });


  await step("Personal day timeline stacks overlaps, marks conflicts and shows all-day items", async () => {
    const day = new Date(2026, 4, 12);
    const item = (overrides: Partial<CalendarItem>): CalendarItem => ({
      kind: "class",
      id: "i1",
      title: "Урок",
      starts_at: new Date(2026, 4, 12, 9, 0, 0).toISOString(),
      ends_at: new Date(2026, 4, 12, 10, 0, 0).toISOString(),
      all_day: false,
      color: "blue",
      source_name: "10 А",
      hidden: false,
      pinned: false,
      editable: false,
      can_rsvp: true,
      ...overrides,
    });
    const first = item({ id: "first", title: "Алгебра" });
    const second = item({
      id: "second",
      kind: "personal",
      title: "Врач",
      color: "emerald",
      starts_at: new Date(2026, 4, 12, 9, 30, 0).toISOString(),
      ends_at: new Date(2026, 4, 12, 10, 30, 0).toISOString(),
    });
    const allDay = item({
      id: "all-day",
      title: "День открытых дверей",
      all_day: true,
      starts_at: "2026-05-12T00:00:00.000Z",
      ends_at: "2026-05-13T00:00:00.000Z",
    });

    const view = await render(
      <DayTimeline
        date={day}
        items={[first, second, allDay]}
        conflicts={findConflicts([first, second])}
        lang="en"
        t={en}
        onSelectItem={() => undefined}
      />
    );
    const rendered = container.querySelectorAll('[data-testid="day-item"]');
    assert.equal(rendered.length, 2, "both overlapping events are rendered side by side");
    const widths = Array.from(rendered).map(
      (node) => (node as HTMLElement).style.width
    );
    assert.equal(widths.every((width) => width.includes("50%")), true, "two lanes split the day width");
    assert.equal(
      Array.from(rendered).every((node) => node.className.includes("ring-1")),
      true,
      "overlapping events are highlighted as a conflict"
    );
    assert.equal(
      container.querySelectorAll('[data-testid="allday-item"]').length,
      1,
      "all-day items get their own strip"
    );
    assert.match(container.textContent || "", /09:00/, "hour gutter keeps the day readable");
    await view.unmount();
  });

  await step("Personal week view is an hour grid that scrolls sideways on a phone", async () => {
    const weekDays = Array.from({ length: 7 }, (_, index) => new Date(2026, 4, 11 + index));
    const busyDay = weekDays[2];
    const items: CalendarItem[] = Array.from({ length: 6 }, (_, index) => ({
      kind: "class",
      id: `busy-${index}`,
      title: `Событие ${index + 1}`,
      starts_at: new Date(
        busyDay.getFullYear(),
        busyDay.getMonth(),
        busyDay.getDate(),
        9 + index,
        0,
        0
      ).toISOString(),
      ends_at: new Date(
        busyDay.getFullYear(),
        busyDay.getMonth(),
        busyDay.getDate(),
        10 + index,
        0,
        0
      ).toISOString(),
      all_day: false,
      color: "blue",
      source_name: "Группа",
      hidden: false,
      pinned: false,
      editable: false,
      can_rsvp: true,
    }));

    const view = await render(
      <WeekTimeline
        weekDays={weekDays}
        items={items}
        conflicts={[]}
        lang="en"
        t={en}
        onSelectItem={() => undefined}
        onOpenDay={() => undefined}
      />
    );
    assert.equal(container.querySelectorAll('[data-testid="week-column"]').length, 7);
    assert.equal(
      container.querySelectorAll('[data-testid="week-item"]').length,
      6,
      "the week keeps every timed item on its hour grid"
    );
    const scroller = container.querySelector('[data-testid="week-timeline"] > div') as HTMLElement;
    assert.ok(scroller.className.includes("overflow-x-auto"), "a phone scrolls the week sideways");
    const gridColumns = Array.from(
      container.querySelectorAll('[data-testid="week-column"]')
    ) as HTMLElement[];
    assert.equal(
      gridColumns.every((column) => column.style.height !== ""),
      true,
      "every day column is a full hour grid, not a chip list"
    );
    // 09:00 is rendered by the pinned time gutter.
    assert.match(container.textContent || "", /09/);
    await view.unmount();
  });

  await step("Event card exposes going, important, hide and a private note", async () => {
    const rsvp: Array<string | null> = [];
    const state: Array<{ hidden?: boolean; pinned?: boolean; note?: string | null }> = [];
    const item: CalendarItem = {
      kind: "class",
      id: "ev_card",
      title: "Контрольная",
      starts_at: new Date(2026, 4, 12, 9, 0, 0).toISOString(),
      ends_at: new Date(2026, 4, 12, 10, 0, 0).toISOString(),
      all_day: false,
      color: "rose",
      source_name: "10 А",
      classroom_id: "cr_1",
      classroom_name: "10 А",
      creator_name: "Учитель",
      my_rsvp: null,
      going_count: 3,
      not_going_count: 1,
      hidden: false,
      pinned: false,
      note: null,
      editable: false,
      can_rsvp: true,
    };

    const view = await render(
      <CalendarItemSheet
        item={item}
        lang="en"
        t={en}
        onClose={() => undefined}
        onToggleState={(patch) => state.push(patch)}
        onRsvp={(status) => rsvp.push(status)}
      />
    );
    const buttons = Array.from(container.querySelectorAll("button"));
    const going = buttons.find((button) => (button.textContent || "").trim() === "Going");
    const notGoing = buttons.find((button) => (button.textContent || "").trim() === "Not going");
    assert.ok(going && notGoing, "both RSVP actions are present");
    await act(async () => {
      going!.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.deepEqual(rsvp, ["going"]);

    const noteField = container.querySelector("textarea") as HTMLTextAreaElement;
    assert.ok(noteField, "private note field exists");
    const noteSetter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value"
    )!.set!;
    await act(async () => {
      noteSetter.call(noteField, "Взять линейку");
      noteField.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    const save = Array.from(container.querySelectorAll("button")).find(
      (button) => (button.textContent || "").trim() === "Save"
    );
    assert.ok(save);
    await act(async () => {
      save!.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.deepEqual(state, [{ note: "Взять линейку" }]);

    const hideButton = Array.from(container.querySelectorAll("button")).find(
      (button) => (button.textContent || "").trim() === "Hide"
    );
    assert.ok(hideButton);
    await act(async () => {
      hideButton!.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.deepEqual(state[1], { hidden: true });
    await view.unmount();
  });


  await step("A repeated celebration can be dropped whole from its card", async () => {
    const deleted: string[] = [];
    const single: string[] = [];
    const makeItem = (seriesId: string | null): CalendarItem => ({
      kind: "personal",
      id: "pe_birthday",
      title: "День рождения",
      starts_at: new Date(2027, 3, 18, 0, 0, 0).toISOString(),
      ends_at: new Date(2027, 3, 19, 0, 0, 0).toISOString(),
      all_day: true,
      color: "amber",
      source_name: "",
      hidden: false,
      pinned: false,
      note: null,
      editable: true,
      can_rsvp: false,
      series_id: seriesId,
    });

    const oneOff = await render(
      <CalendarItemSheet
        item={makeItem(null)}
        lang="en"
        t={en}
        onClose={() => undefined}
        onToggleState={() => undefined}
        onRsvp={() => undefined}
        onEdit={() => undefined}
        onDelete={(item) => single.push(item.id)}
        onDeleteSeries={(item) => deleted.push(item.id)}
      />
    );
    assert.equal(
      Array.from(container.querySelectorAll("button")).some(
        (button) => (button.textContent || "").trim() === "Delete the whole series"
      ),
      false,
      "a one-off event offers no series action"
    );
    await oneOff.unmount();

    const repeated = await render(
      <CalendarItemSheet
        item={makeItem("ps_1")}
        lang="en"
        t={en}
        onClose={() => undefined}
        onToggleState={() => undefined}
        onRsvp={() => undefined}
        onEdit={() => undefined}
        onDelete={(item) => single.push(item.id)}
        onDeleteSeries={(item) => deleted.push(item.id)}
      />
    );
    const seriesButton = Array.from(container.querySelectorAll("button")).find(
      (button) => (button.textContent || "").trim() === "Delete the whole series"
    );
    assert.ok(seriesButton, "a repeated event offers the whole-series action");
    await act(async () => {
      seriesButton!.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.deepEqual(deleted, ["pe_birthday"], "the series action is the one that fires");
    assert.deepEqual(single, [], "a single occurrence is not removed by accident");
    await repeated.unmount();
  });

  await step("The day sheet keeps whole-day items in their own band", async () => {
    const day = new Date(2026, 4, 12);
    const items: CalendarEvent[] = [
      {
        id: "ev_timed",
        classroom_id: "cr_1",
        creator_id: "u1",
        creator_username: "teacher",
        title: "Контрольная",
        starts_at: new Date(2026, 4, 12, 9, 0, 0).toISOString(),
        ends_at: new Date(2026, 4, 12, 10, 0, 0).toISOString(),
        all_day: false,
        color: "blue",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      {
        id: "ev_allday",
        classroom_id: "cr_1",
        creator_id: "u1",
        creator_username: "teacher",
        title: "День здоровья",
        starts_at: new Date(Date.UTC(2026, 4, 12)).toISOString(),
        ends_at: new Date(Date.UTC(2026, 4, 13)).toISOString(),
        all_day: true,
        color: "emerald",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ];
    const selected: string[] = [];
    const view = await render(
      <DayEventsSheet
        date={day}
        events={items}
        birthdays={[
          {
            user_id: "u2",
            display_name: "Анна",
            date_at: "05-12",
            classroom_id: "cr_1",
          } as never,
        ]}
        canManage={false}
        lang="en"
        t={en}
        onCreate={() => undefined}
        onSelectEvent={(event) => selected.push(event.id)}
        onClose={() => undefined}
      />
    );
    const band = container.querySelector('[data-testid="day-sheet-all-day"]');
    assert.ok(band, "whole-day items get their own band");
    assert.match(band!.textContent || "", /День здоровья/);
    assert.match(band!.textContent || "", /all day/i, "the band is labelled as a whole day");
    const bandTitle = band!.querySelector("button") as HTMLElement;
    assert.equal(
      bandTitle.querySelector("span[class*='font-mono']"),
      null,
      "a whole-day item shows no clock"
    );
    const timed = Array.from(container.querySelectorAll("button")).filter(
      (button) => (button.textContent || "").includes("Контрольная")
    );
    assert.equal(timed.length, 1, "a timed event stays in the hour list");
    assert.ok(
      (timed[0].textContent || "").match(/09:00/),
      "the timed event keeps its clock"
    );
    assert.equal(
      (container.textContent || "").indexOf("День здоровья") <
        (container.textContent || "").indexOf("Контрольная"),
      true,
      "the whole-day band comes before the hour list"
    );
    assert.ok(
      (container.textContent || "").indexOf("Анна") <
        (container.textContent || "").indexOf("Контрольная"),
      "birthdays keep their own place above the hour list"
    );
    await act(async () => {
      bandTitle.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.deepEqual(selected, ["ev_allday"], "tapping the band opens the event");
    await view.unmount();
  });

  await step("Dark event surfaces, one-tap ICS download and phone bottom navigation", async () => {
    const read = (file: string) =>
      fs.readFileSync(path.join(process.cwd(), file), "utf8");

    const colors = read("src/utils/eventColors.ts");
    for (const tone of ["blue", "emerald", "amber", "rose", "violet"]) {
      assert.match(
        colors,
        new RegExp(
          `block: "bg-${tone}-200 ring-1 ring-inset ring-${tone}-400 dark:bg-${tone}-800 dark:ring-${tone}-500/70"`
        ),
        `${tone} events get an opaque dark fill and a visible ring`
      );
    }
    assert.match(
      colors,
      /block: "bg-zinc-200 ring-1 ring-inset ring-zinc-400 dark:bg-zinc-700 dark:ring-zinc-500\/70"/
    );

    for (const view of ["DayTimeline", "WeekTimeline", "MonthGridView", "WeekGridView"]) {
      const source = read(`src/components/calendar/${view}.tsx`);
      assert.match(source, /\.block/, `${view} uses the high-contrast event surface`);
      assert.match(source, /dark:text-white/, `${view} uses white event text in dark mode`);
      const blockLines = source
        .split("\n")
        .filter((line) => /color(?:Style)?\.block/.test(line) && /text-zinc-900/.test(line));
      for (const line of blockLines) {
        assert.match(line, /dark:text-white/, `${view} keeps event text white on its dark fill`);
      }
    }

    const feedCard = read("src/components/calendar/CalendarFeedCard.tsx");
    assert.match(feedCard, /calendar-download-link/);
    assert.match(feedCard, /download=\"interactive-calendar\.ics\"/);
    assert.match(feedCard, /download=1/);

    const personalPage = read("src/pages/MyCalendarPage.tsx");
    assert.match(personalPage, /id="calendar-download-quick"/, "personal calendar header has a one-tap download");
    assert.match(personalPage, /createCalendarFeed\(false\)/, "the download creates the feed when it does not exist yet");
    assert.match(personalPage, /download=1/);

    // A calm header: secondary actions live in one icon capsule, one button is primary.
    assert.match(
      personalPage,
      /id="my-calendar-tools"[\s\S]{0,2600}?id="print-my-calendar-btn"/,
      "download, imports and print share one quiet tool capsule"
    );
    assert.match(personalPage, /id="my-calendar-tools"[\s\S]{0,900}?id="ics-import-open"/);
    assert.match(personalPage, /id="schedule-import-open"/);
    for (const id of ["calendar-download-quick", "ics-import-open", "schedule-import-open", "print-my-calendar-btn"]) {
      assert.match(
        personalPage,
        new RegExp(`id="${id}"[\\s\\S]{0,700}?aria-label=\\{t\\.[a-z_]+\\}`),
        `${id} is an icon with an accessible name`
      );
    }
    assert.doesNotMatch(
      personalPage,
      /<span className="hidden (?:sm|lg):inline">\{t\.(?:calendar_download|ics_import_short|schedule_import|print_schedule)\}/,
      "no row of labelled secondary pills above the calendar"
    );

    const sourcesCard = read("src/components/calendar/CalendarSourcesCard.tsx");
    assert.match(sourcesCard, /useState\(false\)/, "subscriptions start collapsed instead of showing an empty form");
    assert.doesNotMatch(sourcesCard, /useState\(sources\.length === 0\)/);

    const app = read("src/App.tsx");
    assert.match(app, /id="mobile-bottom-nav"/, "phone navigation is thumb reachable");
    assert.match(app, /pb-\[calc\(5\.25rem\+env\(safe-area-inset-bottom\)\)\]/, "content clears the bottom bar");
    assert.match(app, /id="chat-toggle-header"[\s\S]{0,400}hidden sm:block|hidden sm:block[\s\S]{0,400}id="chat-toggle-header"/);

    const account = read("src/components/AccountModal.tsx");
    assert.match(account, /id="account-mobile-controls"/, "language and logout moved into the account sheet on phones");
    const css = read("src/index.css");
    assert.match(css, /font-size: 16px !important/, "Android focus zoom is prevented");
    assert.match(css, /touch-action: manipulation/);
    assert.match(css, /html\.dark,\s*html\.dark body/, "root surfaces switch with the theme");
    const provider = read("src/store/ThemeLanguageContext.tsx");
    assert.match(provider, /prefers-color-scheme: dark/, "first visit follows the system theme");
    const indexHtml = read("index.html");
    assert.match(indexHtml, /<script src="\/theme-init\.js"><\/script>/, "theme boots before first paint");
    assert.doesNotMatch(indexHtml, /<script>\s*\(function \(\) \{\s*try \{\s*var saved/, "CSP-safe external boot script");
    const themeBoot = read("public/theme-init.js");
    assert.match(themeBoot, /preferred_theme/);
    assert.match(themeBoot, /classList\.add\("dark"\)/);

    localStorage.setItem("preferred_theme", "dark");
    const themeHost = document.createElement("div");
    document.body.appendChild(themeHost);
    const ThemeProbe: React.FC = () => {
      const { theme, setTheme } = useThemeLanguage();
      return (
        <button type="button" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
          {theme}
        </button>
      );
    };
    const themeRoot = createRoot(themeHost);
    await act(async () => {
      themeRoot.render(
        <ThemeLanguageProvider>
          <ThemeProbe />
        </ThemeLanguageProvider>
      );
    });
    assert.equal(document.documentElement.classList.contains("dark"), true, "dark class reaches html");
    assert.equal(document.documentElement.style.colorScheme, "dark");
    const toggle = themeHost.querySelector("button")!;
    await act(async () => {
      toggle.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.equal(document.documentElement.classList.contains("dark"), false, "light toggle removes dark");
    assert.equal(document.documentElement.style.colorScheme, "light");
    await act(async () => {
      themeRoot.unmount();
    });
    themeHost.remove();
    localStorage.removeItem("preferred_theme");
  });

  await step("Schedule photo strip drops past days and unmanageable empty days", async () => {
    const { formatLocalDatePart } = await import("../src/utils/calendarDate.ts");
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const yesterday = new Date(today.getTime() - 86_400_000);
    const tomorrow = new Date(today.getTime() + 86_400_000);
    const image: ClassScheduleImage = {
      id: "sch_today",
      classroom_id: "c1",
      date_at: formatLocalDatePart(today),
      uploader_id: "u1",
      uploader_username: "teacher",
      uploader_display_name: "Teacher",
      image_url: "/api/classrooms/c1/schedule/sch_today/image",
      expires_at: new Date(today.getTime() + 86_400_000).toISOString(),
      created_at: today.toISOString(),
    };

    const reader = await render(
      <SchedulePhotoBar
        days={[yesterday, today, tomorrow]}
        images={[image]}
        canManage={false}
        lang="en"
        t={en}
        onAdd={() => undefined}
        onView={() => undefined}
        onDelete={() => undefined}
      />
    );
    assert.ok(container.querySelector(`#schedule-day-${formatLocalDatePart(today)}`));
    assert.equal(
      container.querySelector(`#schedule-day-${formatLocalDatePart(yesterday)}`),
      null,
      "a past day is never printed as an empty tab"
    );
    assert.equal(
      container.querySelector(`#schedule-day-${formatLocalDatePart(tomorrow)}`),
      null,
      "a member cannot attach a photo, so an empty future day is hidden"
    );
    await reader.unmount();

    const manager = await render(
      <SchedulePhotoBar
        days={[yesterday, today]}
        images={[]}
        canManage
        lang="en"
        t={en}
        onAdd={() => undefined}
        onView={() => undefined}
        onDelete={() => undefined}
      />
    );
    assert.ok(container.querySelector(`#schedule-day-${formatLocalDatePart(today)}`));
    assert.equal(container.querySelector(`#schedule-day-${formatLocalDatePart(yesterday)}`), null);
    await manager.unmount();

    const empty = await render(
      <SchedulePhotoBar
        days={[yesterday]}
        images={[]}
        canManage
        lang="en"
        t={en}
        onAdd={() => undefined}
        onView={() => undefined}
        onDelete={() => undefined}
      />
    );
    assert.equal(container.querySelector("#schedule-photo-bar"), null, "an all-past strip is removed");
    await empty.unmount();
  });

  await step("Google Calendar import dialog explains ICS download, paste and drop", async () => {
    const { IcsImportDialog, GOOGLE_CALENDAR_EXPORT_URL } = await import(
      "../src/components/calendar/IcsImportDialog.tsx"
    );
    const view = await render(
      <IcsImportDialog open onClose={() => undefined} onImport={async () => ({ imported: 1, skipped: 0, total: 1 })} />
    );
    const link = container.querySelector("#ics-google-export-link") as HTMLAnchorElement;
    assert.equal(link.getAttribute("href"), GOOGLE_CALENDAR_EXPORT_URL);
    assert.equal(link.getAttribute("target"), "_blank");
    assert.ok(container.querySelector("#ics-paste-field"), "the ICS text can be pasted");
    assert.ok(container.querySelector('[data-testid="ics-drop-zone"]'), "the file can be dropped");
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    assert.match(input.getAttribute("accept") || "", /\.ics/);
    const paste = container.querySelector("#ics-paste-field") as HTMLTextAreaElement;
    assert.match(paste.getAttribute("placeholder") || "", /BEGIN:VCALENDAR/);
    await view.unmount();
  });

  await step("Board links expose a touch handle and a drawn connection layer", () => {
    const store = fs.readFileSync(path.join(process.cwd(), "src/pages/StorePage.tsx"), "utf8");
    assert.match(store, /data-board-link-handle/);
    assert.match(store, /onPointerDown=\{\(event\) => handleLinkPointerDown\(event, item\)\}/);
    assert.match(store, /<svg[\s\S]*?classBoardLinks|<svg[\s\S]*?links\.map/);
    assert.match(store, /touch-none/, "the handle works with a finger");
    const files = fs.readFileSync(
      path.join(process.cwd(), "src/components/store/FileWorkspace.tsx"),
      "utf8"
    );
    assert.match(files, /data-testid="store-drop-zone"/);
    assert.match(files, /expires_in/);
    assert.match(files, /text\/uri-list/, "dragging a link from a browser creates no File");
  });

  await step("Paste accepts links, image names and exposes a mobile clipboard button", async () => {
    const { extractClipboardUrl, clipboardFileName, normalizeClipboardFile } = await import(
      "../src/utils/clipboard.ts"
    );
    assert.equal(
      extractClipboardUrl("Ссылка: https://example.com/page)."),
      "https://example.com/page",
      "trailing sentence punctuation is not part of the link"
    );
    assert.equal(
      extractClipboardUrl('<a href="https://ya.ru/schedule?day=2">Яндекс</a>'),
      "https://ya.ru/schedule?day=2",
      "links inside rich HTML are understood"
    );
    assert.equal(extractClipboardUrl("просто текст без ссылки"), null);
    assert.match(clipboardFileName("", "image/webp", 2), /^clipboard-\d+-2\.webp$/);
    const unnamed = normalizeClipboardFile(
      new File([new Uint8Array([1, 2, 3])], "image", { type: "image/png" }),
      0
    );
    assert.match(unnamed.name, /\.png$/, "a clipboard image gets an extension for the server");

    const files = fs.readFileSync(
      path.join(process.cwd(), "src/components/store/FileWorkspace.tsx"),
      "utf8"
    );
    assert.match(files, /id="store-paste-button"/, "phones get an explicit paste action");
    assert.match(files, /addEventListener\("paste"/, "Ctrl+V and ⌘V work outside form fields");
    assert.match(files, /navigator\.clipboard/);
    assert.match(files, /clipboard\?\.read/, "images can be read from the clipboard");
    assert.match(files, /store-paste-input/, "permission-denied browsers get a manual field");
    assert.match(files, /<FilePhysicsSpace/, "the cube playground replaces the plain list");
    assert.match(files, /id="store-layout-list"/, "the list stays available for large storage");
    assert.ok(
      files.indexOf('id="store-layout-cubes"') < files.indexOf('{layout === "cubes" ? ('),
      "the cube/list switch sits outside the cube branch, so it survives list mode"
    );
  });

  await step("Physics cubes keep a fixed contour and expose open/delete actions", async () => {
    const { FilePhysicsSpace } = await import("../src/components/store/FilePhysicsSpace.tsx");
    const widthDescriptor = Object.getOwnPropertyDescriptor(
      window.HTMLElement.prototype,
      "clientWidth"
    );
    const heightDescriptor = Object.getOwnPropertyDescriptor(
      window.HTMLElement.prototype,
      "clientHeight"
    );
    Object.defineProperty(window.HTMLElement.prototype, "clientWidth", {
      configurable: true,
      get() {
        return (this as HTMLElement).getAttribute("data-testid") === "store-cube-space" ? 820 : 0;
      },
    });
    Object.defineProperty(window.HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get() {
        return (this as HTMLElement).getAttribute("data-testid") === "store-cube-space" ? 540 : 0;
      },
    });
    const stamp = new Date().toISOString();
    const twoFiles: import("../src/types.ts").StoreFile[] = [
      {
        id: "cube-link",
        classroom_id: "class-1",
        uploader_id: "u1",
        uploader_username: "owner",
        uploader_display_name: "Owner",
        kind: "link",
        title: "Расписание",
        url: "https://example.com/schedule",
        size_bytes: 0,
        created_at: stamp,
        expires_at: stamp,
      },
      {
        id: "cube-image",
        classroom_id: "class-1",
        uploader_id: "u1",
        uploader_username: "owner",
        uploader_display_name: "Owner",
        kind: "image",
        title: "Фото доски",
        file_name: "board.png",
        mime_type: "image/png",
        size_bytes: 1024,
        content_url: "/api/classrooms/class-1/files/cube-image/content",
        created_at: stamp,
        expires_at: stamp,
      },
    ];
    let opened = "";
    let deleted = "";
    const view = await render(
      <FilePhysicsSpace
        files={twoFiles}
        canDelete={() => true}
        onOpen={(entry) => {
          opened = entry.id;
        }}
        onDelete={(entry) => {
          deleted = entry.id;
        }}
        shakeSignal={0}
        lang="en"
        t={en}
      />
    );
    assert.ok(container.querySelector('[data-testid="store-cube-space"]'));
    const cubes = Array.from(container.querySelectorAll("[data-file-cube]"));
    assert.equal(cubes.length, 2, "every stored item gets a cube");
    assert.ok(cubes[0].querySelector("[data-cube-visual]"), "the cube has a fixed visual shell");
    assert.equal(cubes[0].getAttribute("role"), "button", "the whole cube is tappable");
    assert.equal(cubes[0].getAttribute("tabindex"), "0");
    const deleteButton = cubes[1].querySelector("button[aria-label]") as HTMLButtonElement;
    assert.ok(deleteButton, "the delete action is not lost behind the physics tile");
    await act(async () => {
      deleteButton.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.equal(deleted, "cube-image");
    assert.equal(opened, "", "deleting does not also open the file");
    await act(async () => {
      cubes[0].dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.equal(opened, "cube-link");
    await view.unmount();
    if (widthDescriptor) {
      Object.defineProperty(window.HTMLElement.prototype, "clientWidth", widthDescriptor);
    } else {
      delete (window.HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth;
    }
    if (heightDescriptor) {
      Object.defineProperty(window.HTMLElement.prototype, "clientHeight", heightDescriptor);
    } else {
      delete (window.HTMLElement.prototype as unknown as Record<string, unknown>).clientHeight;
    }
  });

  await step("Cube helpers spread spawns, shrink crowded floors and cap throws", async () => {
    const {
      CUBE_MAX_VISIBLE,
      cubeLayoutForStage,
      cubeSpawnPosition,
      throwCubeVelocity,
    } = await import("../src/utils/cubePhysics.ts");
    assert.equal(CUBE_MAX_VISIBLE, 60);
    assert.deepEqual(cubeLayoutForStage(820, 540, 8), { size: 136, count: 8 });
    assert.equal(cubeLayoutForStage(320, 430, 8).size, 104, "phones use smaller tiles");
    assert.deepEqual(cubeLayoutForStage(820, 540, 60), { size: 78, count: 60 });
    const phoneLayout = cubeLayoutForStage(390, 430, 60);
    assert.equal(phoneLayout.size, 72);
    assert.equal(phoneLayout.count, 25, "a phone only shows what fits on its floor");
    assert.equal(cubeLayoutForStage(320, 430, 60).count, 20);
    assert.ok(phoneLayout.count < 60, "the rest stays in list mode");
    const spawn = cubeSpawnPosition(1, 820, 136);
    assert.ok(spawn.x >= 68 && spawn.x <= 752, "the first row starts inside the side walls");
    assert.ok(spawn.y >= 68, "cubes spawn below the ceiling instead of outside the stage");
    const physics = fs.readFileSync(
      path.join(process.cwd(), "src/components/store/FilePhysicsSpace.tsx"),
      "utf8"
    );
    assert.match(physics, /label: "ceiling"/, "thrown cubes hit a ceiling instead of flying away");
    assert.match(physics, /body\.position\.y < half/, "a safety clamp catches tunnelling through the ceiling");
    const throwVelocity = throwCubeVelocity(5000, -5000, 0.01);
    assert.equal(throwVelocity.vx, 2400);
    assert.equal(throwVelocity.vy, -2400);
    assert.deepEqual(throwCubeVelocity(0, 0, 0), { vx: 0, vy: 0 });
  });


  await step("Email verification panel confirms a code and reports failures", async () => {
    const { EmailVerifyPanel } = await import("../src/components/EmailVerifyPanel.tsx");
    const verifiedCalls: string[] = [];
    let verifiedDone = 0;
    const view = await render(
      <EmailVerifyPanel
        pendingEmail="new@example.com"
        verifyCode={async (code) => {
          verifiedCalls.push(code);
          if (code !== "424242") {
            const { ApiError } = await import("../src/api/client.ts");
            throw new ApiError("wrong", 400, "INVALID_EMAIL_CODE");
          }
          return { verified: true };
        }}
        resendCode={async () => undefined}
        cancelVerification={async () => undefined}
        onVerified={() => {
          verifiedDone += 1;
        }}
      />
    );
    const panel = container.querySelector('[data-testid="email-verify-panel"]');
    assert.ok(panel, "the panel is rendered for a pending address");
    assert.match(panel!.textContent || "", /new@example\.com/, "the letter address is shown");
    // The letter was just sent, so resending starts in its cooldown state.
    const resendButton = Array.from(panel!.querySelectorAll("button")).find((button) =>
      /Send again/i.test(button.textContent || "")
    ) as HTMLButtonElement;
    assert.ok(resendButton, "a resend button is offered");
    assert.equal(resendButton.disabled, true, "resending is throttled right after the letter");

    const input = container.querySelector("#account-email-code") as HTMLInputElement;
    const setValue = (value: string) =>
      act(async () => {
        const setter = Object.getOwnPropertyDescriptor(
          window.HTMLInputElement.prototype,
          "value"
        )!.set!;
        setter.call(input, value);
        input.dispatchEvent(new window.Event("input", { bubbles: true }));
      });
    const confirmButton = Array.from(panel!.querySelectorAll("button")).find((button) =>
      /^Confirm$/i.test((button.textContent || "").trim())
    ) as HTMLButtonElement;
    assert.ok(confirmButton, "the panel offers a confirm button");
    // Not a nested form: the panel lives inside the profile form, so confirming
    // must never submit the surrounding profile form.
    assert.equal(
      container.querySelector("#account-email-code")!.closest("form"),
      null,
      "the panel must not nest a form inside the profile form"
    );
    const submit = () =>
      act(async () => {
        confirmButton.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
      });

    await setValue("000000");
    await submit();
    assert.match(container.textContent || "", /Wrong code/i, "a wrong code is explained inline");
    assert.equal(verifiedDone, 0, "a failed confirmation does not refresh the account");

    await setValue("424242");
    await submit();
    assert.deepEqual(verifiedCalls, ["000000", "424242"], "only digits reach the API");
    assert.equal(verifiedDone, 1, "a correct code refreshes the account");
    assert.match(container.textContent || "", /Address confirmed/i);
    await view.unmount();
  });

  await step("Pending email banner points at the account dialog and can be dismissed", async () => {
    const { EmailPendingBanner } = await import("../src/components/EmailVerificationBanner.tsx");
    let opened = 0;
    const view = await render(
      <EmailPendingBanner email="waiting@example.com" onOpenAccount={() => (opened += 1)} />
    );
    const banner = container.querySelector('[data-testid="email-pending-banner"]');
    assert.ok(banner, "a pending address shows a reminder");
    assert.match(banner!.textContent || "", /waiting@example\.com/);
    const openButton = Array.from(banner!.querySelectorAll("button")).find((button) =>
      /^Confirm$/i.test((button.textContent || "").trim())
    ) as HTMLButtonElement;
    assert.ok(openButton, "the reminder offers a confirm action");
    await act(async () => {
      openButton.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.equal(opened, 1, "the action opens the account dialog");
    const dismiss = banner!.querySelector('button[aria-label="Close"]') as HTMLButtonElement;
    assert.ok(dismiss, "the reminder can be closed");
    await act(async () => {
      dismiss.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.equal(container.querySelector('[data-testid="email-pending-banner"]'), null);
    await view.unmount();
  });

  await step("Calendar subscriptions stay collapsed until the page asks for them", async () => {
    const { CalendarSourcesCard } = await import("../src/components/calendar/CalendarSourcesCard.tsx");
    const view = await render(
      <CalendarSourcesCard
        sources={[]}
        lang="en"
        t={en}
        onAdd={async () => undefined}
        onSync={async () => undefined}
        onDelete={async () => undefined}
      />
    );
    assert.equal(
      container.querySelector("#ics-url"),
      null,
      "an empty subscription form no longer greets every visit"
    );
    const toggle = container.querySelector('button[aria-expanded="false"]');
    assert.ok(toggle, "the block still advertises itself with one calm line");
    await act(async () => {
      (toggle as HTMLElement).dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.ok(container.querySelector("#ics-url"), "one tap opens the form");
    await view.unmount();
  });


  await step("Member hover card is read-only, clamped to the viewport and absent on leave", async () => {
    const { MemberHoverCard } = await import("../src/components/profile/MemberHoverCard.tsx");
    const { en } = await import("../src/i18n/en.ts");
    const now = new Date(2026, 11, 25, 12, 0, 0);
    const member: ClassMember = {
      id: "mem_1",
      user_id: "usr_1",
      username: "ada",
      display_name: "Ada Lovelace",
      avatar_url: null,
      bio: "Analyical engines",
      birthday: "12-25",
      role: "admin",
      status_label: "В читальном зале",
      last_seen_at: new Date(now.getTime() - 4 * 60_000).toISOString(),
      created_at: "2026-02-01T10:00:00.000Z",
    };

    // No anchor means no card: the tooltip disappears the moment the pointer leaves.
    const empty = await render(
      <MemberHoverCard member={member} anchor={null} roleLabel="Admin" t={en} now={now} />
    );
    assert.equal(empty.container.querySelector('[data-testid="member-hover-card"]'), null);
    await empty.unmount();

    const view = await render(
      <MemberHoverCard
        member={member}
        anchor={{ top: 100, bottom: 140, left: 5000 }}
        roleLabel="Admin"
        t={en}
        now={now}
      />
    );
    const card = view.container.querySelector('[data-testid="member-hover-card"]');
    assert.ok(card, "hovering an avatar shows the tooltip");
    assert.equal(card!.getAttribute("role"), "tooltip");
    const text = (card!.textContent || "").replace(/\s+/g, " ");
    assert.match(text, /Ada Lovelace/);
    assert.match(text, /@ada/);
    assert.match(text, /Admin/);
    assert.match(text, /В читальном зале/, "the custom status travels with the card");
    assert.match(text, /Last seen 4 min ago/);
    assert.match(text, /Birthday/, "a birthday today is called out");
    assert.match(text, /Open profile/);
    assert.ok(!/Analyical|bio/i.test(text), "the tooltip stays short: no bio");

    // Fast, keyboard-reachable and never in the way of the click that follows.
    assert.match(card!.className, /pointer-events-none/);
    assert.ok(card!.className.includes("hidden") && card!.className.includes("sm:block"));

    const style = (card as HTMLElement).style;
    assert.equal(style.position, "fixed");
    assert.equal(style.top, "148px", "the card sits just under the avatar");
    assert.ok(
      Number.parseInt(style.left, 10) <= window.innerWidth - 260 - 12,
      "a card near the right edge is pulled back on screen"
    );
    await view.unmount();
  });

  await step("Member profile modal shows the facts and saves only a changed private note", async () => {
    const { MemberProfileModal } = await import("../src/components/profile/MemberProfileModal.tsx");
    const { en } = await import("../src/i18n/en.ts");
    const now = new Date(2026, 11, 25, 12, 0, 0);
    const member: ClassMember = {
      id: "mem_2",
      user_id: "usr_2",
      username: "grace",
      display_name: "Grace Hopper",
      avatar_url: null,
      bio: "  Compilers, mostly.\nAsk me about nanoseconds.  ",
      birthday: "12-25",
      role: "member",
      status_label: null,
      last_seen_at: null,
      created_at: "2026-03-04T10:00:00.000Z",
    };

    const saved: string[] = [];
    let deleted = 0;
    let closed = 0;
    const view = await render(
      <MemberProfileModal
        member={member}
        roleLabel="Member"
        t={en}
        lang="en"
        isSelf={false}
        note="Просила помочь с проектом"
        onSaveNote={(text) => saved.push(text)}
        onDeleteNote={() => {
          deleted += 1;
        }}
        onClose={() => {
          closed += 1;
        }}
        now={now}
      />
    );

    const modal = view.container.querySelector('[data-testid="member-profile-modal"]');
    assert.ok(modal, "clicking the avatar opens the profile");
    assert.equal(modal!.getAttribute("role"), "dialog");
    assert.equal(modal!.getAttribute("aria-modal"), "true");
    const text = (modal!.textContent || "").replace(/\s+/g, " ");
    assert.match(text, /Grace Hopper/);
    assert.match(text, /@grace/);
    assert.match(text, /Member/);
    assert.match(text, /Offline/, "a member who never showed up is honest about it");
    assert.match(text, /Joined/, "the card says when the member joined");
    assert.match(text, /Mar 4, 2026/, "the join date follows the interface language");
    assert.match(text, /Compilers, mostly\. Ask me about nanoseconds\./, "bio is trimmed");
    assert.match(text, /My notes/, "the note section belongs to the author");
    assert.match(
      text,
      /only you can see this/i,
      "the field promises that the member the note is about never sees it"
    );

    const field = modal!.querySelector('[data-testid="member-note-input"]') as HTMLTextAreaElement;
    const save = modal!.querySelector('[data-testid="member-note-save"]') as HTMLButtonElement;
    assert.ok(field && save);
    assert.equal(field.value, "Просила помочь с проектом", "the stored note is loaded into the field");
    assert.equal(save.disabled, true, "nothing to save until the text changes");

    const setter = Object.getOwnPropertyDescriptor(
      window.HTMLTextAreaElement.prototype,
      "value"
    )!.set!;
    await act(async () => {
      setter.call(field, "   Просила помочь с проектом и с отчётом   ");
      field.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    assert.equal(save.disabled, false, "a real edit enables the save button");
    await act(async () => {
      save.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.deepEqual(saved, ["Просила помочь с проектом и с отчётом"], "the note is trimmed");

    const remove = Array.from(modal!.querySelectorAll("button")).find(
      (button) => (button.textContent || "").trim() === "Delete"
    );
    assert.ok(remove, "an existing note can be deleted");
    await act(async () => {
      remove!.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.equal(deleted, 1);

    await act(async () => {
      window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    });
    assert.equal(closed, 1, "Escape closes the profile");
    await view.unmount();

    // Your own card has no private notes: there is nobody to hide them from.
    const selfView = await render(
      <MemberProfileModal
        member={{ ...member, username: "me", display_name: "Me" }}
        roleLabel="Owner"
        t={en}
        lang="en"
        isSelf
        note={null}
        onSaveNote={() => saved.push("never")}
        onDeleteNote={() => undefined}
        onClose={() => undefined}
        now={now}
      />
    );
    const selfModal = selfView.container.querySelector('[data-testid="member-profile-modal"]');
    assert.ok(selfModal);
    assert.equal(selfModal!.querySelector('[data-testid="member-note-input"]'), null);
    assert.doesNotMatch(selfModal!.textContent || "", /Private notes/);
    assert.match(
      (selfModal!.textContent || "").replace(/\s+/g, " "),
      /\(you\)/i,
      "your own card is marked as yours"
    );
    assert.deepEqual(saved, ["Просила помочь с проектом и с отчётом"], "no phantom save");
    await selfView.unmount();
  });

  await step("Member avatars wire mouse, keyboard focus and click to the profile", async () => {
    const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");
    const page = read("src/pages/MembersPage.tsx");
    const start = page.indexOf("id={`member-avatar-");
    assert.ok(start > 0, "the avatar is a real focusable control");
    const block = page.slice(page.lastIndexOf("<button", start), start + 900);
    assert.match(block, /type="button"/);
    assert.match(block, /aria-label=/, "a screen reader can name the profile action");
    for (const handler of ["onMouseEnter", "onMouseLeave", "onFocus", "onBlur", "onClick"]) {
      assert.ok(block.includes(handler), `the avatar handles ${handler}`);
    }
    assert.match(block, /setHovered\(\{ member: m, anchor: anchorOf\(node\) \}\)/);
    assert.match(block, /openMemberProfile\(m\)/);
    assert.ok(page.includes("<MemberHoverCard"), "the page renders the tooltip");
    assert.ok(page.includes("<MemberProfileModal"), "the page renders the profile dialog");

    // The private-note field lives in one place only and never leaves the modal.
    const noteOwners = ["src/pages/MembersPage.tsx", "src/components/profile/MemberProfileModal.tsx"]
      .map((file) => [file, read(file)] as const)
      .filter(([, source]) => source.includes("member-note-input"));
    assert.deepEqual(
      noteOwners.map(([file]) => file),
      ["src/components/profile/MemberProfileModal.tsx"],
      "notes are edited only inside the profile dialog"
    );
  });


  await step("Event editor builds an all-day celebration repeating every year", async () => {
    const { EventEditorModal } = await import("../src/components/calendar/EventEditorModal.tsx");
    const { en } = await import("../src/i18n/en.ts");
    const saved: Array<{
      title: string;
      startsAtIso: string;
      endsAtIso: string;
      allDay: boolean;
      recurrence?: { frequency?: string; until: string; weekdays: number[]; timezone: string };
    }> = [];
    const view = await render(
      <EventEditorModal
        open
        editingEventId={null}
        initialTitle="День рождения группы"
        initialDesc=""
        initialStartsAt="2026-03-14T10:00"
        initialEndsAt="2026-03-14T11:00"
        initialColor="zinc"
        initialEventType="general"
        initialAudience="class"
        initialRecipientIds={[]}
        initialReminderMinutes={null}
        initialReminderChannels={["push"]}
        members={[]}
        existingEvents={[]}
        lang="en"
        t={en}
        onClose={() => undefined}
        onSave={async (payload) => {
          saved.push(payload as never);
        }}
      />
    );
    const body = view.container;
    assert.ok(body.querySelector("#event-start-time-btn"), "a timed event keeps its clock");

    const allDay = body.querySelector("#event-all-day") as HTMLInputElement;
    assert.ok(allDay, "the editor offers an all-day switch");
    await act(async () => {
      allDay.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    assert.equal(
      body.querySelector("#event-start-time-btn"),
      null,
      "an all-day event hides the clock"
    );
    assert.equal(body.querySelector("#event-duration-30"), null, "quick durations are meaningless");
    assert.ok(body.querySelector("#event-start-input"), "the date stays editable");

    const yearly = body.querySelector("#event-repeat-yearly") as HTMLInputElement;
    assert.ok(yearly, "a yearly repeat is offered next to the weekly one");
    await act(async () => {
      yearly.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    const until = body.querySelector("#event-repeat-until") as HTMLInputElement;
    assert.ok(until);
    const dateSetter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      "value"
    )!.set!;
    await act(async () => {
      dateSetter.call(until, "2030-03-14");
      until.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    assert.equal(
      body.querySelector('[aria-label="Weekdays"], [data-testid="repeat-weekdays"]'),
      null,
      "a yearly rule asks for no weekdays"
    );

    const form = body.querySelector("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    });
    assert.equal(saved.length, 1, "the form submits");
    assert.equal(saved[0].allDay, true);
    assert.equal(saved[0].startsAtIso, "2026-03-14T00:00:00.000Z", "an all-day start is UTC midnight");
    assert.equal(saved[0].endsAtIso, "2026-03-15T00:00:00.000Z", "the end is the next midnight");
    assert.equal(saved[0].recurrence?.frequency, "yearly");
    assert.equal(saved[0].recurrence?.until, "2030-03-14");
    assert.equal(saved[0].recurrence?.timezone, "UTC", "an all-day series ignores the local zone");
    await view.unmount();

    // The weekly path is unchanged: it still insists on a weekday.
    const secondSaved: unknown[] = [];
    const weeklyView = await render(
      <EventEditorModal
        open
        editingEventId={null}
        initialTitle="Занятие"
        initialDesc=""
        initialStartsAt="2026-03-16T10:00"
        initialEndsAt="2026-03-16T11:00"
        initialColor="zinc"
        initialEventType="general"
        initialAudience="class"
        initialRecipientIds={[]}
        initialReminderMinutes={null}
        initialReminderChannels={["push"]}
        members={[]}
        existingEvents={[]}
        lang="en"
        t={en}
        onClose={() => undefined}
        onSave={async (payload) => {
          secondSaved.push(payload);
        }}
      />
    );
    const weeklyBody = weeklyView.container;
    const weekly = weeklyBody.querySelector("#event-repeat-weekly") as HTMLInputElement;
    await act(async () => {
      weekly.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    const weeklyUntil = weeklyBody.querySelector("#event-repeat-until") as HTMLInputElement;
    await act(async () => {
      dateSetter.call(weeklyUntil, "2026-04-30");
      weeklyUntil.dispatchEvent(new window.Event("input", { bubbles: true }));
    });

    // The editor pre-selects the weekday of the first lesson; clearing it must
    // bring back the old "pick a weekday" complaint instead of a silent series.
    const pressedDay = weeklyBody.querySelector(
      '#event-recurrence-card button[aria-pressed="true"]'
    ) as HTMLButtonElement;
    assert.ok(pressedDay, "the anchor weekday is preselected");
    await act(async () => {
      pressedDay.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    const weeklyForm = weeklyBody.querySelector("form") as HTMLFormElement;
    await act(async () => {
      weeklyForm.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    });
    assert.equal(secondSaved.length, 0, "a weekly series without weekdays is refused");
    assert.ok(
      weeklyBody.querySelector("#event-modal-error-panel"),
      "the editor explains what is missing"
    );

    await act(async () => {
      pressedDay.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    await act(async () => {
      weeklyForm.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    });
    assert.equal(secondSaved.length, 1);
    const weeklyPayload = secondSaved[0] as {
      allDay: boolean;
      recurrence?: { frequency?: string; weekdays: number[] };
    };
    assert.equal(weeklyPayload.allDay, false, "a timed lesson stays timed");
    assert.equal(weeklyPayload.recurrence?.frequency, "weekly");
    assert.deepEqual(weeklyPayload.recurrence?.weekdays, [1], "Monday is repeated");
    await weeklyView.unmount();
  });


  await step("All-day events sit in their own band instead of a 24-hour block", async () => {
    const { en } = await import("../src/i18n/en.ts");
    const { EventListView } = await import("../src/components/calendar/EventListView.tsx");
    const monday = new Date(2026, 2, 9);
    const weekDays = Array.from({ length: 7 }, (_, index) => new Date(2026, 2, 9 + index));
    const allDayEvent: CalendarEvent = {
      id: "ev_all_day",
      classroom_id: "c1",
      creator_id: "u1",
      creator_username: "u1",
      title: "День рождения группы",
      starts_at: "2026-03-14T00:00:00.000Z",
      ends_at: "2026-03-15T00:00:00.000Z",
      all_day: true,
      created_at: "",
      updated_at: "",
    };
    const timedEvent: CalendarEvent = {
      id: "ev_timed",
      classroom_id: "c1",
      creator_id: "u1",
      creator_username: "u1",
      title: "Урок",
      starts_at: new Date(2026, 2, 10, 9).toISOString(),
      ends_at: new Date(2026, 2, 10, 10).toISOString(),
      created_at: "",
      updated_at: "",
    };

    const view = await render(
      <WeekGridView
        weekDays={weekDays}
        events={[allDayEvent, timedEvent]}
        canManage
        lang="en"
        t={en}
        onCreateForDateHour={() => undefined}
        onSelectEvent={() => undefined}
      />
    );
    const band = container.querySelector("#week-grid-all-day");
    assert.ok(band, "a week with an all-day item gets the band");
    assert.match(band!.textContent || "", /День рождения группы/);
    assert.match(band!.textContent || "", /all day/i);
    assert.match(container.textContent || "", /Урок/, "timed events stay in the grid");
    await view.unmount();

    const withoutAllDay = await render(
      <WeekGridView
        weekDays={weekDays}
        events={[timedEvent]}
        canManage
        lang="en"
        t={en}
        onCreateForDateHour={() => undefined}
        onSelectEvent={() => undefined}
      />
    );
    assert.equal(
      container.querySelector("#week-grid-all-day"),
      null,
      "an ordinary week keeps the band out of the way"
    );
    await withoutAllDay.unmount();

    const month = await render(
      <MonthGridView
        currentDate={monday}
        events={[allDayEvent, timedEvent]}
        canManage
        lang="en"
        t={en}
        onCreateForDate={() => undefined}
        onSelectEvent={() => undefined}
      />
    );
    const monthText = (container.querySelector("#month-grid")?.textContent || "").replace(
      /\s+/g,
      " "
    );
    assert.match(monthText, /День рождения группы/);
    assert.match(monthText, /all day/, "the month chip says all day, not 00:00");
    assert.doesNotMatch(monthText, /00:00/, "no midnight time leaks into the month view");
    await month.unmount();

    const list = await render(
      <EventListView
        events={[allDayEvent, timedEvent]}
        loading={false}
        canManage
        lang="en"
        t={en}
        filter="all"
        onFilterChange={() => undefined}
        onEdit={() => undefined}
        onDelete={() => undefined}
      />
    );
    const listText = (container.textContent || "").replace(/\s+/g, " ");
    assert.match(listText, /День рождения группы/);
    assert.match(listText, /all day/, "the list labels an all-day item as such");
    await list.unmount();
  });


  await step("Personal editor can repeat an all-day celebration every year", async () => {
    const { PersonalEventEditor } = await import("../src/components/calendar/PersonalEventEditor.tsx");
    const { en } = await import("../src/i18n/en.ts");
    const saved: Array<{
      title: string;
      all_day?: boolean;
      starts_at: string;
      ends_at: string;
      recurrence?: { frequency?: string; until: string; timezone: string };
    }> = [];
    const view = await render(
      <PersonalEventEditor
        open
        initial={null}
        defaultDate={new Date(2026, 5, 12)}
        defaultHour={10}
        t={en}
        onClose={() => undefined}
        onSave={async (payload) => {
          saved.push(payload as never);
        }}
      />
    );
    const body = view.container;
    const yearly = body.querySelector("#personal-repeat-yearly") as HTMLInputElement;
    assert.ok(yearly, "a personal event can be repeated yearly");
    await act(async () => {
      yearly.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    const until = body.querySelector("#personal-repeat-until") as HTMLInputElement;
    assert.ok(until, "the yearly repeat asks until when");
    assert.equal(until.value, "2031-06-12", "five years ahead by default");

    const setValue = (element: HTMLElement, value: string) =>
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(
        element,
        value
      );
    await act(async () => {
      setValue(body.querySelector("#pe-title") as HTMLElement, "Годовщина");
      (body.querySelector("#pe-title") as HTMLElement).dispatchEvent(
        new window.Event("input", { bubbles: true })
      );
      setValue(body.querySelector("#pe-date") as HTMLElement, "2026-06-12");
      (body.querySelector("#pe-date") as HTMLElement).dispatchEvent(
        new window.Event("input", { bubbles: true })
      );
    });
    // turn the event into an all-day one: the yearly payload must survive it
    const allDayBox = Array.from(body.querySelectorAll('input[type="checkbox"]')).find((node) =>
      /all day/i.test(node.parentElement?.textContent || "")
    ) as HTMLInputElement;
    assert.ok(allDayBox, "the all-day switch is present");
    await act(async () => {
      allDayBox.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    const form = body.querySelector("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    });
    assert.equal(saved.length, 1, "the form saved");
    assert.equal(saved[0].all_day, true);
    assert.equal(saved[0].starts_at, "2026-06-12T00:00:00.000Z");
    assert.equal(saved[0].ends_at, "2026-06-13T00:00:00.000Z");
    assert.equal(saved[0].recurrence?.frequency, "yearly");
    assert.equal(saved[0].recurrence?.until, "2031-06-12");
    assert.equal(saved[0].recurrence?.timezone, "UTC", "an all-day repeat ignores the zone");
    await view.unmount();

    // Editing an existing occurrence must not offer "repeat" again: the series
    // is already materialised and this dialog edits one day.
    const editView = await render(
      <PersonalEventEditor
        open
        initial={{
          kind: "personal",
          id: "pe_1",
          title: "Годовщина",
          description: null,
          location: null,
          starts_at: "2026-06-12T00:00:00.000Z",
          ends_at: "2026-06-13T00:00:00.000Z",
          all_day: true,
          color: "zinc",
          source_name: "Personal",
          classroom_id: null,
          classroom_name: null,
          creator_name: null,
          my_rsvp: null,
          going_count: 0,
          not_going_count: 0,
          hidden: false,
          pinned: false,
          note: null,
          editable: true,
          can_rsvp: false,
        }}
        t={en}
        onClose={() => undefined}
        onSave={async () => undefined}
      />
    );
    assert.equal(
      editView.container.querySelector("#personal-repeat-yearly"),
      null,
      "an existing occurrence is edited without a repeat control"
    );
    await editView.unmount();
  });

  assert.equal(passed, 41);
  console.log("\nALL 41 FRONTEND DOM CHECKS PASSED SUCCESSFULLY!");
  dom.window.close();
}

main()
  .then(() => {
    process.exit(0);
  })
  .catch((error) => {
    console.error("FRONTEND DOM CHECKS FAILED:", error);
    process.exit(1);
  });
