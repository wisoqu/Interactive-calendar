import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import type { BoardItem } from "../src/types.ts";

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
  const { ThemeLanguageProvider } = await import("../src/store/ThemeLanguageContext.tsx");
  const { PresenceDot } = await import("../src/components/PresenceDot.tsx");
  const { ReactionBar } = await import("../src/components/chat/ReactionBar.tsx");
  const { ReadReceipt } = await import("../src/components/chat/ReadReceipt.tsx");
  const { NotificationWindow } = await import("../src/components/NotificationWindow.tsx");
  const { WeekGridView } = await import("../src/components/calendar/WeekGridView.tsx");
  const { MonthGridView } = await import("../src/components/calendar/MonthGridView.tsx");
  const { WeekAgendaView } = await import("../src/components/calendar/WeekAgendaView.tsx");
  const { EventViewModal } = await import("../src/components/calendar/EventViewModal.tsx");
  const { BoardItemEditor } = await import("../src/components/board/BoardItemEditor.tsx");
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
    assert.equal(short.style.height, "56px");
    assert.equal(long.style.height, "112px", "a two-hour event is twice as tall");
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

  assert.equal(passed, 11);
  console.log("\nALL 11 FRONTEND DOM CHECKS PASSED SUCCESSFULLY!");
  dom.window.close();
}

main().catch((error) => {
  console.error("FRONTEND DOM CHECKS FAILED:", error);
  process.exitCode = 1;
});
