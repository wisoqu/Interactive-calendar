import React, { useCallback, useEffect, useRef, useState } from "react";
import { AuthProvider, useAuth } from "./store/AuthContext.tsx";
import { ThemeLanguageProvider, useThemeLanguage } from "./store/ThemeLanguageContext.tsx";
import { AuthPage } from "./pages/AuthPage.tsx";
import { HomePage } from "./pages/HomePage.tsx";
import { MyCalendarPage } from "./pages/MyCalendarPage.tsx";
import { CalendarPage } from "./pages/CalendarPage.tsx";
import { MembersPage } from "./pages/MembersPage.tsx";
import { StorePage } from "./pages/StorePage.tsx";
import { SettingsPage } from "./pages/SettingsPage.tsx";
import { ChatPanel } from "./components/ChatPanel.tsx";
import { NotificationWindow, type NotificationPayload } from "./components/NotificationWindow.tsx";
import { LanguagePickerButton } from "./components/LanguagePicker.tsx";
import { AccountModal } from "./components/AccountModal.tsx";
import { EmailLinkVerifier, EmailPendingBanner } from "./components/EmailVerificationBanner.tsx";
import { OnboardingModal } from "./components/OnboardingModal.tsx";
import { Avatar } from "./components/Avatar.tsx";
import { displayNameOf } from "./utils/displayName.ts";
import type { Classroom } from "./types.ts";
import { apiClient } from "./api/client.ts";
import { registerServiceWorker } from "./utils/push.ts";
import {
  Archive,
  Calendar,
  ChevronDown,
  LogOut,
  MessageSquare,
  Moon,
  Settings as SettingsIcon,
  Sun,
  UserRound,
  Users,
} from "lucide-react";

type ActiveTab = "my" | "groups" | "calendar" | "store" | "members" | "settings";

const CLASSROOM_TABS = new Set<ActiveTab>(["calendar", "store", "members", "settings"]);

/**
 * The personal calendar is the landing screen (`#/my`). Groups moved to
 * `#/groups` and stay reachable from the switcher and the brand header; a
 * classroom keeps its own deep links for existing bookmarks and push links.
 */
function parseHashRoute(): { tab: ActiveTab; classroomId: string | null } {
  const hash = window.location.hash || "";
  if (/^#\/my(?:\?|$)/.test(hash)) return { tab: "my", classroomId: null };
  if (/^#\/groups(?:\?|$)/.test(hash)) return { tab: "groups", classroomId: null };
  const match = hash.match(/^#\/classroom\/([^/]+)\/(calendar|store|members|settings)$/);
  if (match) {
    return {
      classroomId: decodeURIComponent(match[1]),
      tab: match[2] as ActiveTab,
    };
  }
  return { tab: "my", classroomId: null };
}

function parseDmPeerFromHash(): string | null {
  const query = (window.location.hash || "").split("?")[1];
  if (!query) return null;
  const peer = new URLSearchParams(query).get("dm");
  return peer || null;
}

function buildHashRoute(tab: ActiveTab, classroomId: string | null): string {
  if (tab === "my") return "#/my";
  if (tab === "groups") return "#/groups";
  if (classroomId) {
    return `#/classroom/${encodeURIComponent(classroomId)}/${tab}`;
  }
  return "#/groups";
}

const ClassroomDashboard: React.FC = () => {
  const { user, classrooms, classroomsLoaded, currentClassroom, selectClassroom, logout } = useAuth();
  const { lang, theme, setTheme, t } = useThemeLanguage();
  const [activeTab, setActiveTab] = useState<ActiveTab>(() => parseHashRoute().tab);
  const [classDropdownOpen, setClassDropdownOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(() => parseDmPeerFromHash() !== null);
  const [focusPeerId, setFocusPeerId] = useState<string | null>(parseDmPeerFromHash);
  const [unreadCount, setUnreadCount] = useState(0);
  const [focusEventId, setFocusEventId] = useState<string | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const handleUnreadChange = useCallback((count: number) => setUnreadCount(count), []);
  const closeChat = useCallback(() => {
    setChatOpen(false);
    setFocusPeerId(null);
  }, []);
  const closeAccount = useCallback(() => setAccountOpen(false), []);

  // iOS keeps fixed elements at the layout viewport when the keyboard opens.
  // Publish the visual viewport height so full-height panels can shrink with it.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const apply = () => {
      document.documentElement.style.setProperty(
        "--visual-viewport-height",
        `${Math.round(viewport.height)}px`
      );
    };
    apply();
    viewport.addEventListener("resize", apply);
    viewport.addEventListener("scroll", apply);
    return () => {
      viewport.removeEventListener("resize", apply);
      viewport.removeEventListener("scroll", apply);
      document.documentElement.style.removeProperty("--visual-viewport-height");
    };
  }, []);

  // Keep the active section visible when the tab strip overflows on a phone.
  useEffect(() => {
    const tab = document.getElementById(`tab-${activeTab}`);
    tab?.scrollIntoView({ block: "nearest", inline: "center", behavior: "smooth" });
  }, [activeTab, currentClassroom?.id]);

  // Presence heartbeat: keeps "online / last seen" fresh even when the user is
  // reading the timetable and never opens the chat.
  useEffect(() => {
    if (!user) return;
    let active = true;
    const beat = () => {
      if (!active || document.visibilityState !== "visible") return;
      void apiClient.heartbeat().catch(() => undefined);
    };
    beat();
    const interval = window.setInterval(beat, 45_000);
    document.addEventListener("visibilitychange", beat);
    return () => {
      active = false;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", beat);
    };
  }, [user?.id]);

  useEffect(() => {
    void registerServiceWorker();
  }, []);

  const openNotification = useCallback(
    (payload: NotificationPayload) => {
      // Event pushes land on the personal calendar and open the card there:
      // one screen for class events, personal plans and imports.
      if (payload.event_id) {
        setFocusEventId(payload.event_id);
        setActiveTab("my");
        return;
      }
      if (payload.classroom_id) {
        const match = classrooms.find((classroom) => classroom.id === payload.classroom_id);
        if (match) {
          selectClassroom(match);
          setActiveTab("calendar");
        }
      }
      setFocusPeerId(payload.peer_id || null);
      setChatOpen(true);
    },
    [classrooms, selectClassroom]
  );

  // Close classroom dropdown on Escape or outside click
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setClassDropdownOpen(false);
      }
    };
    const handleMouseDown = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setClassDropdownOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleMouseDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleMouseDown);
    };
  }, []);

  // Respond to browser Back / Forward hash navigation
  useEffect(() => {
    const handleHashChange = () => {
      const parsed = parseHashRoute();
      setActiveTab(parsed.tab);
      if (parsed.classroomId) {
        const match = classrooms.find((c) => c.id === parsed.classroomId);
        if (match && match.id !== currentClassroom?.id) {
          selectClassroom(match);
        }
      }
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, [classrooms, currentClassroom?.id, selectClassroom]);

  // If a deep link points to a classroom the user cannot open (or none is left),
  // fall back to the groups screen instead of keeping an unusable hash.
  useEffect(() => {
    if (classroomsLoaded && !currentClassroom && CLASSROOM_TABS.has(activeTab)) {
      setActiveTab("groups");
    }
  }, [classroomsLoaded, currentClassroom, activeTab]);

  // Keep URL hash synchronized with current tab & classroom.
  // Wait for the classroom list: rewriting the hash too early would destroy a
  // deep link such as #/classroom/cr_x/calendar before it can be resolved.
  useEffect(() => {
    if (!classroomsLoaded) return;
    const targetHash = buildHashRoute(activeTab, currentClassroom?.id ?? null);
    // Keep a deep-link query such as `#/my?event=ev_1` intact on first paint.
    if (
      window.location.hash !== targetHash &&
      !window.location.hash.startsWith(`${targetHash}?`)
    ) {
      window.history.pushState(null, "", targetHash);
    }
  }, [activeTab, currentClassroom?.id, classroomsLoaded]);

  // Reset tab if current classroom changes and user is no longer owner on Settings tab
  useEffect(() => {
    if (activeTab === "settings" && currentClassroom && currentClassroom.user_role !== "owner") {
      setActiveTab("calendar");
    }
  }, [activeTab, currentClassroom]);

  const handleSelectClassroom = (classroom: Classroom | null) => {
    selectClassroom(classroom);
    setClassDropdownOpen(false);
    if (classroom) {
      setActiveTab("calendar");
    } else {
      setActiveTab("groups");
    }
  };

  const isOwner = currentClassroom?.user_role === "owner";

  const getRoleLabel = (role: Classroom["user_role"]) => {
    if (role === "owner") return t.owner;
    if (role === "admin") return t.admin_role;
    return t.member_role;
  };

  return (
    <div
      id="workspace-app"
      className="min-h-screen bg-zinc-50 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 flex flex-col font-sans transition-colors duration-150"
    >
      {/* Top Navigation Header */}
      <header
        id="app-header-nav"
        style={{ paddingTop: "env(safe-area-inset-top)" }}
        className="sticky top-0 z-40 border-b border-zinc-200/70 bg-white/80 backdrop-blur-xl transition-colors duration-150 dark:border-zinc-800/80 dark:bg-zinc-900/80"
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 py-1.5 sm:h-16 sm:flex-nowrap sm:gap-4 sm:py-0">
            {/* Brand Wordmark */}
            <button
              type="button"
              onClick={() => setActiveTab("my")}
              className="flex items-center gap-3 cursor-pointer text-left focus:outline-none whitespace-nowrap shrink-0"
            >
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-zinc-900 text-white shadow-md shadow-zinc-900/20 dark:bg-zinc-100 dark:text-zinc-900 sm:h-9 sm:w-9">
                <Calendar className="h-4 w-4" />
              </div>
              <span className="font-extrabold text-sm tracking-tight text-zinc-900 dark:text-zinc-50 hidden sm:inline">
                {t.app_title}
              </span>
            </button>

            {/* Classroom Switcher */}
            {user && classrooms.length > 0 && (
              <div className="relative min-w-0 max-w-[46vw] sm:max-w-none" ref={dropdownRef}>
                <button
                  id="classroom-switcher-btn"
                  type="button"
                  onClick={() => setClassDropdownOpen((prev) => !prev)}
                  className="inline-flex min-h-11 items-center gap-2 rounded-full border border-zinc-200 bg-zinc-50/80 px-3 py-1.5 text-xs font-bold text-zinc-900 shadow-sm transition-colors hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800/80 dark:text-zinc-100 dark:hover:bg-zinc-700 cursor-pointer whitespace-nowrap"
                >
                  <span className="hidden text-zinc-500 dark:text-zinc-400 sm:inline">{t.group}:</span>
                  <span
                    dir="auto"
                    title={currentClassroom?.name}
                    className="min-w-0 max-w-[105px] truncate font-extrabold sm:max-w-[200px]"
                  >
                    {currentClassroom ? currentClassroom.name : t.choose_group}
                  </span>
                  <ChevronDown className="h-3.5 w-3.5 text-zinc-600 dark:text-zinc-400 shrink-0" />
                </button>

                {classDropdownOpen && (
                  <div
                    id="classroom-dropdown-menu"
                    className="absolute left-0 z-50 mt-2 w-[calc(100vw-2rem)] max-w-64 rounded-2xl border border-zinc-200 bg-white p-1.5 shadow-xl shadow-zinc-900/10 dark:border-zinc-700 dark:bg-zinc-900"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setClassDropdownOpen(false);
                        setActiveTab("my");
                      }}
                      className="flex min-h-11 w-full items-center px-4 py-2.5 text-left text-xs font-bold text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800 cursor-pointer"
                    >
                      {t.my_calendar}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setClassDropdownOpen(false);
                        setActiveTab("groups");
                      }}
                      className="flex min-h-11 w-full items-center px-4 py-2.5 text-left text-xs font-bold text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800 cursor-pointer"
                    >
                      {t.groups}
                    </button>
                    <div className="border-t border-zinc-200 dark:border-zinc-800 my-1" />
                    {classrooms.map((cr) => {
                      const isSelected = currentClassroom?.id === cr.id;
                      return (
                        <button
                          key={cr.id}
                          type="button"
                          onClick={() => handleSelectClassroom(cr)}
                          className={`flex min-h-11 w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-xs cursor-pointer transition-colors ${
                            isSelected
                              ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 font-bold"
                              : "text-zinc-700 dark:text-zinc-300 font-medium hover:bg-zinc-100 dark:hover:bg-zinc-800"
                          }`}
                        >
                          <span dir="auto" className="min-w-0 flex-1 whitespace-normal break-words">{cr.name}</span>
                          <span
                            className={`text-[11px] shrink-0 ${
                              isSelected
                                ? "text-zinc-300 dark:text-zinc-600"
                                : "text-zinc-400 dark:text-zinc-500"
                            }`}
                          >
                            {getRoleLabel(cr.user_role)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Right Controls: Theme, Language, User, Logout */}
            <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
              <button
                id="theme-toggle-btn"
                type="button"
                onClick={() => setTheme(theme === "light" ? "dark" : "light")}
                className="inline-flex h-11 w-11 items-center justify-center rounded-full border border-zinc-200 bg-zinc-50 text-zinc-900 transition-colors hover:bg-zinc-200 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700 sm:h-9 sm:w-9"
                title={t.toggle_theme}
                aria-label={t.toggle_theme}
              >
                {theme === "light" ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
              </button>

              <div className="hidden sm:block">
                <LanguagePickerButton
                  id="lang-toggle-btn"
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full border border-zinc-200 bg-zinc-50 px-2.5 text-xs font-bold text-zinc-900 transition-colors hover:bg-zinc-200 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
                />
              </div>

              {currentClassroom && (
                <div className="relative hidden sm:block">
                  <button
                    id="chat-toggle-header"
                    type="button"
                    onClick={() => setChatOpen(true)}
                    className="relative inline-flex h-9 w-9 items-center justify-center rounded-full border border-zinc-200 bg-zinc-50 text-zinc-900 transition-colors hover:bg-zinc-200 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700"
                    title={t.chat_open}
                    aria-label={t.chat_open}
                  >
                    <MessageSquare className="h-4 w-4" />
                    {unreadCount > 0 && (
                      <span className="absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full border border-white bg-red-600 px-1 text-[9px] font-extrabold leading-none text-white dark:border-zinc-900">
                        {unreadCount > 99 ? "99+" : unreadCount}
                      </span>
                    )}
                  </button>
                </div>
              )}

              {user && (
                <button
                  id="account-btn"
                  type="button"
                  onClick={() => setAccountOpen(true)}
                  className="flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-full border border-zinc-200 bg-zinc-100 px-1.5 text-xs font-semibold text-zinc-700 transition-colors hover:bg-zinc-200 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700 sm:h-9 sm:min-w-0 sm:px-2"
                  title={t.account_title}
                  aria-label={t.account_title}
                >
                  <Avatar username={displayNameOf(user)} url={user.avatar_url} size="xs" />
                  <span className="hidden max-w-[120px] truncate md:inline">{displayNameOf(user)}</span>
                </button>
              )}

              <div className="hidden sm:block">
                <button
                  id="logout-btn"
                  type="button"
                  onClick={logout}
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full bg-zinc-900 px-3.5 text-xs font-bold text-white shadow-sm transition-colors hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200"
                  title={t.logout}
                  aria-label={t.logout}
                >
                  <LogOut className="h-3.5 w-3.5" />
                  {t.logout}
                </button>
              </div>
            </div>
          </div>
        </div>
      </header>

      {user?.pending_email && (
        <EmailPendingBanner
          email={user.pending_email}
          onOpenAccount={() => setAccountOpen(true)}
        />
      )}

      {/* Primary navigation: personal calendar first, groups second.
          Kept as its own strip so the header stays compact on a 360 px phone. */}
      <div
        id="app-primary-nav"
        className="hidden border-b border-zinc-200 bg-white transition-colors duration-150 dark:border-zinc-800 dark:bg-zinc-900 sm:block print:hidden"
      >
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <nav
            className="no-scrollbar flex items-center gap-1.5 overflow-x-auto py-1.5"
            aria-label={t.my_calendar}
          >
            <button
              id="nav-my-calendar"
              type="button"
              onClick={() => setActiveTab("my")}
              aria-current={activeTab === "my" && !accountOpen && !chatOpen ? "page" : undefined}
              className={`inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-full px-3 text-[11px] font-bold transition ${
                activeTab === "my"
                  ? "bg-zinc-900 text-white shadow-sm dark:bg-zinc-100 dark:text-zinc-900"
                  : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
              }`}
            >
              <Calendar className="h-3.5 w-3.5" />
              {t.my_calendar}
            </button>
            <button
              id="nav-groups"
              type="button"
              onClick={() => setActiveTab("groups")}
              aria-current={activeTab === "groups" ? "page" : undefined}
              className={`inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-full px-3 text-[11px] font-bold transition ${
                activeTab === "groups"
                  ? "bg-zinc-900 text-white shadow-sm dark:bg-zinc-100 dark:text-zinc-900"
                  : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              {t.groups}
            </button>
          </nav>
        </div>
      </div>

      {/* Classroom Section Tabs — only while a classroom screen is open, so the
          personal calendar keeps a single compact header on a phone. */}
      {currentClassroom && CLASSROOM_TABS.has(activeTab) && (
        <div
          id="app-classroom-tabs"
          className="bg-white dark:bg-zinc-900 border-b border-zinc-200 dark:border-zinc-800 transition-colors duration-150 print:hidden"
        >
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <nav className="no-scrollbar -mb-px flex snap-x space-x-6 overflow-x-auto" aria-label="Tabs" id="classroom-tabs-nav">
              <button
                id="tab-calendar"
                type="button"
                onClick={() => setActiveTab("calendar")}
                className={`flex min-h-11 snap-start items-center gap-2 px-1 py-3.5 border-b-2 font-bold text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeTab === "calendar"
                    ? "border-zinc-900 dark:border-zinc-100 text-zinc-900 dark:text-zinc-100"
                    : "border-transparent text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                }`}
              >
                <Calendar className="h-4 w-4" />
                <span>{t.calendar_app}</span>
              </button>

              <button
                id="tab-store"
                type="button"
                onClick={() => setActiveTab("store")}
                className={`flex min-h-11 snap-start items-center gap-2 px-1 py-3.5 border-b-2 font-bold text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeTab === "store"
                    ? "border-zinc-900 dark:border-zinc-100 text-zinc-900 dark:text-zinc-100"
                    : "border-transparent text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                }`}
              >
                <Archive className="h-4 w-4" />
                <span>{t.board_title}</span>
              </button>

              <button
                id="tab-members"
                type="button"
                onClick={() => setActiveTab("members")}
                className={`flex min-h-11 snap-start items-center gap-2 px-1 py-3.5 border-b-2 font-bold text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  activeTab === "members"
                    ? "border-zinc-900 dark:border-zinc-100 text-zinc-900 dark:text-zinc-100"
                    : "border-transparent text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                }`}
              >
                <Users className="h-4 w-4" />
                <span>{t.members_roster}</span>
              </button>

              {isOwner && (
                <button
                  id="tab-settings"
                  type="button"
                  onClick={() => setActiveTab("settings")}
                  className={`flex min-h-11 snap-start items-center gap-2 px-1 py-3.5 border-b-2 font-bold text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    activeTab === "settings"
                      ? "border-zinc-900 dark:border-zinc-100 text-zinc-900 dark:text-zinc-100"
                      : "border-transparent text-zinc-500 dark:text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                  }`}
                >
                  <SettingsIcon className="h-4 w-4" />
                  <span>{t.settings_config}</span>
                </button>
              )}
            </nav>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="w-full max-w-7xl flex-1 mx-auto px-4 pt-4 pb-[calc(5.25rem+env(safe-area-inset-bottom))] sm:px-6 sm:py-8 lg:px-8">
        {activeTab === "my" ? (
          <MyCalendarPage
            focusEventId={focusEventId}
            onFocusConsumed={() => setFocusEventId(null)}
            onOpenClassroom={(classroomId) => {
              const match = classrooms.find((classroom) => classroom.id === classroomId);
              if (match) {
                selectClassroom(match);
                setActiveTab("calendar");
              }
            }}
          />
        ) : activeTab === "groups" || !currentClassroom ? (
          <HomePage
            onOpenCalendar={() => setActiveTab("calendar")}
            onOpenMyCalendar={() => setActiveTab("my")}
          />
        ) : activeTab === "calendar" ? (
          <CalendarPage />
        ) : activeTab === "store" ? (
          <StorePage key={currentClassroom.id} />
        ) : activeTab === "members" ? (
          <MembersPage />
        ) : activeTab === "settings" ? (
          <SettingsPage key={currentClassroom.id} />
        ) : null}
      </main>

      {/* Quiet Footer */}
      <footer className="mt-auto hidden border-t border-zinc-200 bg-white pt-4 pb-[calc(1rem+env(safe-area-inset-bottom))] text-center text-xs text-zinc-500 transition-colors duration-150 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 sm:block">
        <div>{t.footer_text}</div>
      </footer>

      {/* Android/phone bottom navigation: thumb-reachable primary destinations. */}
      <nav
        id="mobile-bottom-nav"
        aria-label={t.main_navigation}
        className="fixed inset-x-0 bottom-0 z-40 border-t border-zinc-200 bg-white/95 pb-[env(safe-area-inset-bottom)] print:hidden shadow-[0_-8px_30px_-20px_rgba(24,24,27,0.45)] backdrop-blur-xl dark:border-zinc-800 dark:bg-zinc-900/95 sm:hidden"
      >
        <div className={`mx-auto grid max-w-md ${currentClassroom ? "grid-cols-4" : "grid-cols-3"}`}>
          <button
            type="button"
            onClick={() => setActiveTab("my")}
            aria-current={activeTab === "my" && !accountOpen && !chatOpen ? "page" : undefined}
            className={`flex min-h-[56px] flex-col items-center justify-center gap-0.5 text-[10px] font-bold transition ${
              activeTab === "my"
                ? "text-zinc-900 dark:text-white"
                : "text-zinc-500 dark:text-zinc-400"
            }`}
          >
            <Calendar className="h-5 w-5" />
            <span className="max-w-full truncate px-0.5">{t.my_calendar}</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("groups")}
            aria-current={activeTab !== "my" && !chatOpen && !accountOpen ? "page" : undefined}
            className={`flex min-h-[56px] flex-col items-center justify-center gap-0.5 text-[10px] font-bold transition ${
              activeTab !== "my" && !chatOpen && !accountOpen
                ? "text-zinc-900 dark:text-white"
                : "text-zinc-500 dark:text-zinc-400"
            }`}
          >
            <Users className="h-5 w-5" />
            <span className="max-w-full truncate px-0.5">{t.groups}</span>
          </button>
          {currentClassroom && (
            <button
              type="button"
              onClick={() => setChatOpen(true)}
              aria-current={chatOpen ? "page" : undefined}
              className={`relative flex min-h-[56px] flex-col items-center justify-center gap-0.5 text-[10px] font-bold transition ${
                chatOpen ? "text-zinc-900 dark:text-white" : "text-zinc-500 dark:text-zinc-400"
              }`}
            >
              <MessageSquare className="h-5 w-5" />
              <span className="max-w-full truncate px-0.5">{t.chat_title}</span>
              {unreadCount > 0 && (
                <span className="absolute end-[calc(50%-18px)] top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[9px] font-extrabold leading-none text-white">
                  {unreadCount > 99 ? "99+" : unreadCount}
                </span>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => setAccountOpen(true)}
            aria-current={accountOpen ? "page" : undefined}
            className={`flex min-h-[56px] flex-col items-center justify-center gap-0.5 text-[10px] font-bold transition ${
              accountOpen ? "text-zinc-900 dark:text-white" : "text-zinc-500 dark:text-zinc-400"
            }`}
          >
            <UserRound className="h-5 w-5" />
            <span className="max-w-full truncate px-0.5">{t.account_title}</span>
          </button>
        </div>
      </nav>

      <NotificationWindow onOpen={openNotification} />

      <ChatPanel
        open={chatOpen}
        onClose={closeChat}
        onUnreadChange={handleUnreadChange}
        focusPeerId={focusPeerId}
        onFocusConsumed={() => setFocusPeerId(null)}
      />

      {user && (
        <AccountModal open={accountOpen} user={user} onClose={closeAccount} />
      )}

      {user?.onboarding_completed === false && <OnboardingModal />}
    </div>
  );
};

const AuthGate: React.FC = () => {
  const { user, loading, refreshUser } = useAuth();
  const { t } = useThemeLanguage();
  // A confirmation link works whether or not this browser is signed in.
  const handleVerified = useCallback(() => {
    if (user) void refreshUser();
  }, [user, refreshUser]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-zinc-50 dark:bg-zinc-950 transition-colors duration-150">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-zinc-900 dark:border-zinc-100 border-t-transparent" />
          <p className="text-xs font-semibold text-zinc-500 dark:text-zinc-400">{t.syncing_session}</p>
        </div>
      </div>
    );
  }

  return (
    <>
      <EmailLinkVerifier onVerified={handleVerified} />
      {user ? <ClassroomDashboard /> : <AuthPage />}
    </>
  );
};

export default function App() {
  return (
    <ThemeLanguageProvider>
      <AuthProvider>
        <AuthGate />
      </AuthProvider>
    </ThemeLanguageProvider>
  );
}
