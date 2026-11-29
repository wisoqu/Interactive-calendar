import React, { createContext, useContext, useState, useEffect } from "react";

export type Language = "ru" | "en";
export type Theme = "light" | "dark";

export interface Translations {
  app_title: string;
  group: string;
  choose_group: string;
  overview: string;
  calendar_app: string;
  members_roster: string;
  settings_config: string;
  logout: string;
  footer_text: string;
  syncing_session: string;
  you: string;
  cancel: string;
  save: string;
  active: string;
  toggle_theme: string;

  // Account modal
  account_title: string;
  account_desc: string;
  profile_photo: string;
  change_photo: string;
  avatar_hint: string;
  username_label: string;
  username_help: string;
  current_password: string;
  confirm_new_password: string;
  change_username: string;
  change_password: string;
  saving: string;
  username_updated: string;
  password_updated: string;
  avatar_updated: string;
  password_mismatch: string;
  choose_image_error: string;
  current_password_required: string;
  new_password_hint: string;
  account_security_note: string;
  close: string;

  // Classroom chat
  chat_title: string;
  chat_subtitle: string;
  chat_members: string;
  chat_empty: string;
  chat_empty_desc: string;
  chat_placeholder: string;
  chat_send: string;
  chat_disabled_title: string;
  chat_disabled_desc: string;
  chat_enable: string;
  chat_disable: string;
  chat_enabled_label: string;
  chat_disabled_label: string;
  chat_loading: string;
  chat_load_earlier: string;
  chat_you: string;
  chat_error: string;
  chat_open: string;
  chat_tab_class: string;
  chat_tab_direct: string;
  chat_direct_title: string;
  chat_direct_desc: string;
  chat_direct_empty_title: string;
  chat_direct_empty_desc: string;
  chat_direct_start: string;
  chat_direct_back: string;
  chat_direct_you: string;
  chat_direct_error: string;
  chat_direct_no_messages: string;
  chat_contact_hint: string;

  // Avatar cropper
  crop_title: string;
  crop_hint: string;
  crop_zoom: string;
  crop_reset: string;
  crop_apply: string;

  // AuthPage
  login_title: string;
  register_title: string;
  forgot_title: string;
  confirm_title: string;
  username: string;
  password: string;
  new_password: string;
  email: string;
  email_recovery_help: string;
  username_placeholder: string;
  password_placeholder: string;
  forgot_password: string;
  log_in: string;
  logging_in: string;
  dont_have_account: string;
  sign_up: string;
  registration_closed_notice: string;
  registration_closed_help: string;
  invite_code: string;
  invite_code_help: string;
  already_registered: string;
  creating_account: string;
  note_recovery: string;
  registered_email: string;
  enter_recovery_email: string;
  back: string;
  send_code: string;
  sending_code: string;
  verification_code_label: string;
  verification_placeholder: string;
  new_password_placeholder: string;
  resetting: string;
  confirm_reset: string;

  // HomePage
  welcome_title: string;
  welcome_desc: string;
  registered_classrooms: string;
  no_classrooms: string;
  no_classrooms_desc: string;
  code: string;
  no_desc: string;
  owner: string;
  open: string;
  join_by_code: string;
  enroll_btn: string;
  create_classroom: string;
  classroom_name: string;
  classroom_desc_label: string;
  classroom_desc_placeholder: string;
  establish_btn: string;

  // CalendarPage
  classroom_events: string;
  sorted_schedules: string;
  add_event: string;
  edit_event_title: string;
  create_event_title: string;
  event_title_label: string;
  event_title_placeholder: string;
  event_desc_label: string;
  event_desc_placeholder: string;
  starts_at: string;
  ends_at: string;
  publish_event: string;
  save_changes: string;
  querying: string;
  event_logs_empty: string;
  no_events_desc: string;
  by: string;
  edit_event_tooltip: string;
  delete_event_tooltip: string;

  // MembersPage
  members_roster_title: string;
  manage_roles_desc: string;
  enrolled_participants: string;
  loading_roster: string;
  force_add: string;
  roster_admin_title: string;
  existing_username: string;
  enter_username_placeholder: string;
  assigned_role: string;
  member_role: string;
  admin_role: string;
  instruct_enrollment: string;
  roster_control_policies: string;
  policy_one: string;
  policy_two: string;
  policy_three: string;

  // SettingsPage
  no_classroom_selected: string;
  pick_classroom_desc: string;
  settings_restricted: string;
  only_owner_restricted: string;
  settings_desc: string;
  group_configs: string;
  save_configs: string;
  active_share_code: string;
  distribute_desc: string;
  entering_code_desc: string;
  danger_zone: string;
  danger_desc: string;
  terminate_btn: string;
}

export const translationDict: Record<Language, Translations> = {
  ru: {
    app_title: "Рабочее пространство",
    group: "Группа",
    choose_group: "Выберите группу",
    overview: "Обзор",
    calendar_app: "Календарь",
    members_roster: "Участники",
    settings_config: "Настройки",
    logout: "Выйти",
    footer_text: "Совместное планирование в одном пространстве",
    syncing_session: "Загрузка...",
    you: "вы",
    cancel: "Отмена",
    save: "Сохранить",
    active: "групп",
    toggle_theme: "Переключить тему оформления",

    // Account modal
    account_title: "Аккаунт",
    account_desc: "Фото профиля, имя пользователя и пароль.",
    profile_photo: "Фото профиля",
    change_photo: "Изменить фото",
    avatar_hint: "PNG или JPEG до 5 МБ. После выбора кадр можно обрезать.",
    username_label: "Имя пользователя",
    username_help: "Это имя видят участники ваших групп. Оно должно быть уникальным.",
    current_password: "Текущий пароль",
    confirm_new_password: "Повторите новый пароль",
    change_username: "Сохранить имя",
    change_password: "Сменить пароль",
    saving: "Сохранение...",
    username_updated: "Имя пользователя обновлено.",
    password_updated: "Пароль обновлён. Остальные сессии завершены.",
    avatar_updated: "Фото профиля обновлено.",
    password_mismatch: "Новые пароли не совпадают.",
    choose_image_error: "Выберите изображение PNG или JPEG до 5 МБ.",
    current_password_required: "Введите текущий пароль.",
    new_password_hint: "От 6 до 128 символов.",
    account_security_note: "Для изменения имени и пароля нужен текущий пароль. После смены пароля все другие сессии будут завершены.",
    close: "Закрыть",

    // Classroom chat
    chat_title: "Сообщения",
    chat_subtitle: "Общий чат и личные сообщения",
    chat_members: "Участники",
    chat_empty: "Сообщений пока нет. Начните разговор первым.",
    chat_empty_desc: "Напишите первое сообщение — его увидят все участники группы.",
    chat_placeholder: "Написать сообщение...",
    chat_send: "Отправить",
    chat_disabled_title: "Чат отключён",
    chat_disabled_desc: "Владелец или администратор группы отключил общий чат. История сохранится, если чат снова включат.",
    chat_enable: "Включить чат",
    chat_disable: "Отключить чат",
    chat_enabled_label: "Чат включён",
    chat_disabled_label: "Чат отключён",
    chat_loading: "Загрузка сообщений...",
    chat_load_earlier: "Загрузить более ранние",
    chat_you: "Вы",
    chat_error: "Не удалось загрузить чат.",
    chat_open: "Открыть сообщения",
    chat_tab_class: "Группа",
    chat_tab_direct: "Личные",
    chat_direct_title: "Личные сообщения",
    chat_direct_desc: "Выберите участника группы, чтобы написать лично.",
    chat_direct_empty_title: "Пока нет личных сообщений",
    chat_direct_empty_desc: "Начните диалог с участником вашей группы.",
    chat_direct_start: "Написать",
    chat_direct_back: "К списку чатов",
    chat_direct_you: "Вы",
    chat_direct_error: "Не удалось загрузить личные сообщения.",
    chat_direct_no_messages: "Личных сообщений пока нет. Напишите первым.",
    chat_contact_hint: "Нажмите на участника, чтобы написать лично.",

    // Avatar cropper
    crop_title: "Фото профиля",
    crop_hint: "Перетащите фото, чтобы выбрать кадр, и настройте масштаб.",
    crop_zoom: "Масштаб",
    crop_reset: "Сбросить",
    crop_apply: "Применить",

    // AuthPage
    login_title: "Войдите, чтобы открыть календарь и сообщения команды",
    register_title: "Регистрация нового пользователя",
    forgot_title: "Восстановление пароля по электронной почте",
    confirm_title: "Введите код из письма и задайте новый пароль",
    username: "Имя пользователя",
    password: "Пароль",
    new_password: "Новый пароль",
    email: "Электронная почта (необязательно)",
    email_recovery_help: "Нужна для восстановления пароля",
    username_placeholder: "Введите логин",
    password_placeholder: "Введите пароль",
    forgot_password: "Забыли пароль?",
    log_in: "Войти",
    logging_in: "Вход...",
    dont_have_account: "Нет аккаунта?",
    sign_up: "Зарегистрироваться",
    registration_closed_notice: "Регистрация новых пользователей закрыта.",
    registration_closed_help: "Попросите администратора сервера создать аккаунт или включить регистрацию.",
    invite_code: "Код приглашения",
    invite_code_help: "Общий код выдаёт администратор сервера.",
    already_registered: "Уже есть аккаунт?",
    creating_account: "Регистрация...",
    note_recovery: "Укажите адрес электронной почты, привязанный к вашему аккаунту. Мы отправим на него одноразовый 6-значный код подтверждения.",
    registered_email: "Электронная почта",
    enter_recovery_email: "name@example.com",
    back: "Назад",
    send_code: "Отправить код",
    sending_code: "Отправка...",
    verification_code_label: "6-значный код из письма",
    verification_placeholder: "000000",
    new_password_placeholder: "Не менее 6 символов",
    resetting: "Сохранение...",
    confirm_reset: "Сменить пароль",

    // HomePage
    welcome_title: "Общие календари и рабочие группы",
    welcome_desc: "Собирайте встречи, сроки и события в общем календаре, обсуждайте детали в чате и приглашайте участников по коду.",
    registered_classrooms: "Мои группы",
    no_classrooms: "Вы пока не состоите ни в одной группе",
    no_classrooms_desc: "Присоединитесь к существующей группе по коду приглашения или создайте новую.",
    code: "Код",
    no_desc: "Описание не указано.",
    owner: "Владелец",
    open: "Открыть",
    join_by_code: "Вступить по коду",
    enroll_btn: "Присоединиться",
    create_classroom: "Новая группа",
    classroom_name: "Название группы *",
    classroom_desc_label: "Описание (необязательно)",
    classroom_desc_placeholder: "Например: Проектная команда — встречи и сроки",
    establish_btn: "Создать группу",

    // CalendarPage
    classroom_events: "Календарь событий",
    sorted_schedules: "Мероприятия и важные даты:",
    add_event: "Добавить событие",
    edit_event_title: "Редактирование события",
    create_event_title: "Новое событие",
    event_title_label: "Название события *",
    event_title_placeholder: "Например: Планирование спринта",
    event_desc_label: "Описание и детали",
    event_desc_placeholder: "Кабинет, список тем для подготовки, комментарии...",
    starts_at: "Начало *",
    ends_at: "Окончание *",
    publish_event: "Создать событие",
    save_changes: "Сохранить изменения",
    querying: "Загрузка расписания...",
    event_logs_empty: "Событий пока нет",
    no_events_desc: "В этой группе еще не запланировано ни одного события.",
    by: "Добавил",
    edit_event_tooltip: "Редактировать событие",
    delete_event_tooltip: "Удалить событие",

    // MembersPage
    members_roster_title: "Участники группы",
    manage_roles_desc: "Состав группы и роли:",
    enrolled_participants: "Список участников",
    loading_roster: "Загрузка списка участников...",
    force_add: "Добавить по логину",
    roster_admin_title: "Управление составом",
    existing_username: "Логин зарегистрированного пользователя *",
    enter_username_placeholder: "Введите имя пользователя",
    assigned_role: "Роль в группе",
    member_role: "Участник",
    admin_role: "Администратор",
    instruct_enrollment: "Добавить в группу",
    roster_control_policies: "Правила разграничения прав",
    policy_one: "Назначать и снимать администраторов может только владелец группы.",
    policy_two: "Администраторы управляют событиями и могут исключать обычных участников.",
    policy_three: "Владелец не может покинуть собственную группу — при необходимости группа удаляется в настройках.",

    // SettingsPage
    no_classroom_selected: "Группа не выбрана",
    pick_classroom_desc: "Выберите группу в верхнем меню или на вкладке «Обзор».",
    settings_restricted: "Доступ ограничен",
    only_owner_restricted: "Изменять настройки группы и удалять её может только владелец ({owner}).",
    settings_desc: "Основные параметры группы, код приглашения и правила вступления.",
    group_configs: "Основные параметры",
    save_configs: "Сохранить настройки",
    active_share_code: "Код приглашения",
    distribute_desc: "Сообщите этот код участникам группы",
    entering_code_desc: "По этому коду зарегистрированные пользователи могут вступить в группу с ролью «Участник».",
    danger_zone: "Удаление группы",
    danger_desc: "При удалении группы все её события и список участников удаляются безвозвратно.",
    terminate_btn: "Удалить группу"
  },
  en: {
    app_title: "Workspace",
    group: "Group",
    choose_group: "Select group",
    overview: "Overview",
    calendar_app: "Calendar",
    members_roster: "Members",
    settings_config: "Settings",
    logout: "Log out",
    footer_text: "Collaborative planning in one workspace",
    syncing_session: "Loading...",
    you: "you",
    cancel: "Cancel",
    save: "Save",
    active: "groups",
    toggle_theme: "Toggle color theme",

    // Account modal
    account_title: "Account",
    account_desc: "Profile photo, username, and password.",
    profile_photo: "Profile photo",
    change_photo: "Change photo",
    avatar_hint: "PNG or JPEG up to 5 MB. Crop the frame after choosing a photo.",
    username_label: "Username",
    username_help: "This is the name other members of your groups see. It must be unique.",
    current_password: "Current password",
    confirm_new_password: "Repeat new password",
    change_username: "Save username",
    change_password: "Change password",
    saving: "Saving...",
    username_updated: "Username updated.",
    password_updated: "Password updated. Other sessions have been signed out.",
    avatar_updated: "Profile photo updated.",
    password_mismatch: "The new passwords do not match.",
    choose_image_error: "Choose a PNG or JPEG image up to 5 MB.",
    current_password_required: "Enter your current password.",
    new_password_hint: "6 to 128 characters.",
    account_security_note: "Changing your username or password requires your current password. Changing the password signs out all other sessions.",
    close: "Close",

    // Classroom chat
    chat_title: "Messages",
    chat_subtitle: "Group chat and direct messages",
    chat_members: "Members",
    chat_empty: "No messages yet. Start the conversation.",
    chat_empty_desc: "Write the first message — everyone in the group will see it.",
    chat_placeholder: "Write a message...",
    chat_send: "Send",
    chat_disabled_title: "Chat is disabled",
    chat_disabled_desc: "The group owner or an admin disabled the group chat. History is kept if chat is enabled again.",
    chat_enable: "Enable chat",
    chat_disable: "Disable chat",
    chat_enabled_label: "Chat enabled",
    chat_disabled_label: "Chat disabled",
    chat_loading: "Loading messages...",
    chat_load_earlier: "Load earlier messages",
    chat_you: "You",
    chat_error: "Could not load the chat.",
    chat_open: "Open messages",
    chat_tab_class: "Group",
    chat_tab_direct: "Direct",
    chat_direct_title: "Direct messages",
    chat_direct_desc: "Pick a group member to start a private conversation.",
    chat_direct_empty_title: "No direct messages yet",
    chat_direct_empty_desc: "Start a conversation with someone from your class.",
    chat_direct_start: "Message",
    chat_direct_back: "Back to conversations",
    chat_direct_you: "You",
    chat_direct_error: "Could not load direct messages.",
    chat_direct_no_messages: "No direct messages yet. Say hello first.",
    chat_contact_hint: "Tap a member to send a direct message.",

    // Avatar cropper
    crop_title: "Profile photo",
    crop_hint: "Drag the photo to choose the frame, then adjust the zoom.",
    crop_zoom: "Zoom",
    crop_reset: "Reset",
    crop_apply: "Apply",

    // AuthPage
    login_title: "Sign in to open your calendar and team messages",
    register_title: "Create a new account",
    forgot_title: "Reset your password via email",
    confirm_title: "Enter the verification code and choose a new password",
    username: "Username",
    password: "Password",
    new_password: "New password",
    email: "Email address (optional)",
    email_recovery_help: "Used for password recovery",
    username_placeholder: "Enter username",
    password_placeholder: "Enter password",
    forgot_password: "Forgot password?",
    log_in: "Sign in",
    logging_in: "Signing in...",
    dont_have_account: "No account yet?",
    sign_up: "Create account",
    registration_closed_notice: "Registration of new users is closed.",
    registration_closed_help: "Ask the server administrator to create an account or enable registration.",
    invite_code: "Invitation code",
    invite_code_help: "The shared code is issued by the server administrator.",
    already_registered: "Already have an account?",
    creating_account: "Creating account...",
    note_recovery: "Enter the email address linked to your account. We will send a one-time 6-digit verification code.",
    registered_email: "Email address",
    enter_recovery_email: "name@example.com",
    back: "Back",
    send_code: "Send code",
    sending_code: "Sending...",
    verification_code_label: "6-digit verification code",
    verification_placeholder: "000000",
    new_password_placeholder: "At least 6 characters",
    resetting: "Saving...",
    confirm_reset: "Update password",

    // HomePage
    welcome_title: "Shared Calendars & Working Groups",
    welcome_desc: "Keep meetings, deadlines, and events in one shared calendar, discuss details in chat, and invite people with a code.",
    registered_classrooms: "My Groups",
    no_classrooms: "No groups yet",
    no_classrooms_desc: "Join an existing group with an invite code or create a new one.",
    code: "Code",
    no_desc: "No description provided.",
    owner: "Owner",
    open: "Open",
    join_by_code: "Join by code",
    enroll_btn: "Join group",
    create_classroom: "New group",
    classroom_name: "Group name *",
    classroom_desc_label: "Description (optional)",
    classroom_desc_placeholder: "e.g. Product team — meetings and deadlines",
    establish_btn: "Create group",

    // CalendarPage
    classroom_events: "Event Calendar",
    sorted_schedules: "Schedule and upcoming dates for",
    add_event: "Add event",
    edit_event_title: "Edit event",
    create_event_title: "New event",
    event_title_label: "Event title *",
    event_title_placeholder: "e.g. Sprint planning",
    event_desc_label: "Description & notes",
    event_desc_placeholder: "Room number, preparation topics, notes...",
    starts_at: "Starts at *",
    ends_at: "Ends at *",
    publish_event: "Create event",
    save_changes: "Save changes",
    querying: "Loading schedule...",
    event_logs_empty: "No events scheduled",
    no_events_desc: "There are no scheduled events in this group yet.",
    by: "Added by",
    edit_event_tooltip: "Edit event",
    delete_event_tooltip: "Delete event",

    // MembersPage
    members_roster_title: "Group Members",
    manage_roles_desc: "Participants and roles for",
    enrolled_participants: "Member list",
    loading_roster: "Loading members...",
    force_add: "Add by username",
    roster_admin_title: "Manage members",
    existing_username: "Registered username *",
    enter_username_placeholder: "Enter username",
    assigned_role: "Role in group",
    member_role: "Member",
    admin_role: "Admin",
    instruct_enrollment: "Add to group",
    roster_control_policies: "Access rules",
    policy_one: "Only the group Owner can promote or demote Admins.",
    policy_two: "Admins can manage events and remove regular members.",
    policy_three: "The Owner cannot leave their own group; delete the group in Settings if needed.",

    // SettingsPage
    no_classroom_selected: "No group selected",
    pick_classroom_desc: "Select a group from the top switcher or Overview tab.",
    settings_restricted: "Owner access only",
    only_owner_restricted: "Only the group Owner ({owner}) can modify settings or delete the group.",
    settings_desc: "Configure group details, invite code access, and member limits.",
    group_configs: "General settings",
    save_configs: "Save settings",
    active_share_code: "Invite code",
    distribute_desc: "Share this code with group members",
    entering_code_desc: "Registered users can enter this code on the Overview page to join as a Member.",
    danger_zone: "Delete group",
    danger_desc: "Deleting a group permanently removes all of its events and member records.",
    terminate_btn: "Delete group"
  }
};

interface ThemeLanguageContextType {
  lang: Language;
  setLang: (lang: Language) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  t: Translations;
}

const ThemeLanguageContext = createContext<ThemeLanguageContextType | undefined>(undefined);

function safeGetStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota / sandbox restrictions in cross-origin iframes
  }
}

export const ThemeLanguageProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [lang, setLangState] = useState<Language>(() => {
    const saved = safeGetStorage("preferred_lang");
    return saved === "en" || saved === "ru" ? saved : "ru";
  });

  const [theme, setThemeState] = useState<Theme>(() => {
    const saved = safeGetStorage("preferred_theme");
    return saved === "dark" || saved === "light" ? saved : "light";
  });

  const setLang = (newLang: Language) => {
    setLangState(newLang);
    safeSetStorage("preferred_lang", newLang);
  };

  const setTheme = (newTheme: Theme) => {
    setThemeState(newTheme);
    safeSetStorage("preferred_theme", newTheme);
  };

  useEffect(() => {
    window.document.documentElement.lang = lang;
  }, [lang]);

  useEffect(() => {
    const root = window.document.documentElement;
    if (theme === "dark") {
      root.classList.add("dark");
    } else {
      root.classList.remove("dark");
    }
  }, [theme]);

  const t = translationDict[lang];

  return (
    <ThemeLanguageContext.Provider value={{ lang, setLang, theme, setTheme, t }}>
      {children}
    </ThemeLanguageContext.Provider>
  );
};

export const useThemeLanguage = () => {
  const context = useContext(ThemeLanguageContext);
  if (!context) {
    throw new Error("useThemeLanguage must be used within a ThemeLanguageProvider");
  }
  return context;
};
