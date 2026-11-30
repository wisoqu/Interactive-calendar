import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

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

  assert.equal(passed, 6);
  console.log("\nALL 6 FRONTEND DOM CHECKS PASSED SUCCESSFULLY!");
  dom.window.close();
}

main().catch((error) => {
  console.error("FRONTEND DOM CHECKS FAILED:", error);
  process.exitCode = 1;
});
