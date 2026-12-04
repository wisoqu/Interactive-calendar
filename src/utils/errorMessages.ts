import { ApiError } from "../api/client.ts";
import type { Language } from "../store/ThemeLanguageContext.tsx";

const CODE_MESSAGES: Record<string, { ru: string; en: string }> = {
  UNAUTHORIZED: {
    ru: "Требуется авторизация. Пожалуйста, войдите в аккаунт.",
    en: "Authentication required. Please sign in.",
  },
  SESSION_EXPIRED: {
    ru: "Срок действия сессии истек. Войдите снова.",
    en: "Your session has expired. Please sign in again.",
  },
  INVALID_CREDENTIALS: {
    ru: "Неверное имя пользователя или пароль.",
    en: "Invalid username or password.",
  },
  INVALID_USERNAME: {
    ru: "Имя пользователя должно содержать от 3 до 50 допустимых символов.",
    en: "Username must be between 3 and 50 valid characters.",
  },
  INVALID_PASSWORD: {
    ru: "Укажите пароль от 10 до 128 символов.",
    en: "Enter a password between 10 and 128 characters long.",
  },
  PASSWORD_TOO_SHORT: {
    ru: "Пароль должен содержать не менее 10 символов.",
    en: "Password must contain at least 10 characters.",
  },
  PASSWORD_TOO_LONG: {
    ru: "Пароль не должен быть длиннее 128 символов.",
    en: "Password must be at most 128 characters long.",
  },
  PASSWORD_TOO_WEAK: {
    ru: "Пароль слишком простой. Не используйте популярные слова, повторяющиеся символы, последовательности или своё имя пользователя.",
    en: "This password is too easy to guess. Avoid common words, repeated characters, sequences, or your username.",
  },
  INVALID_EMAIL: {
    ru: "Указан некорректный адрес электронной почты.",
    en: "Please enter a valid email address.",
  },
  INVALID_DISPLAY_NAME: {
    ru: "Отображаемое имя должно содержать от 3 до 50 допустимых символов.",
    en: "Display name must be between 3 and 50 valid characters.",
  },
  NO_CHANGES: {
    ru: "Имя пользователя и отображаемое имя не изменились.",
    en: "The username and display name have not changed.",
  },
  USERNAME_TAKEN: {
    ru: "Это имя пользователя уже занято.",
    en: "This username is already taken.",
  },
  EMAIL_TAKEN: {
    ru: "Этот адрес электронной почты уже зарегистрирован.",
    en: "This email address is already registered.",
  },
  SMTP_NOT_CONFIGURED: {
    ru: "Отправка писем (SMTP) не настроена на этом сервере. Обратитесь к администратору.",
    en: "Email delivery (SMTP) is not configured on this server. Please contact the administrator.",
  },
  REGISTRATION_CLOSED: {
    ru: "Регистрация новых пользователей закрыта. Обратитесь к администратору сервера.",
    en: "Registration of new users is closed. Please contact the server administrator.",
  },
  INVALID_INVITE_CODE: {
    ru: "Неверный или отсутствующий код приглашения.",
    en: "Invalid or missing invitation code.",
  },
  INVALID_RESET_INPUT: {
    ru: "Укажите почту, 6-значный код и новый пароль.",
    en: "Enter your email, 6-digit code, and new password.",
  },
  INVALID_RESET_CODE: {
    ru: "Неверный или недействительный код подтверждения.",
    en: "Invalid or expired verification code.",
  },
  RESET_CODE_EXPIRED: {
    ru: "Срок действия кода истек. Запросите новый код.",
    en: "The verification code has expired. Please request a new one.",
  },
  RESET_CODE_LOCKED: {
    ru: "Превышено число попыток ввода кода. Запросите новый код.",
    en: "Too many incorrect attempts. Please request a new verification code.",
  },
  RATE_LIMITED: {
    ru: "Слишком много попыток. Подождите немного и повторите запрос.",
    en: "Too many attempts. Please wait a moment and try again.",
  },
  CSRF_REJECTED: {
    ru: "Запрос отклонен политикой безопасности. Обновите страницу и попробуйте снова.",
    en: "Request rejected by security policy. Please reload the page and try again.",
  },
  CORS_REJECTED: {
    ru: "Запрос к API отклонён: неверный источник. Откройте сайт по его обычному адресу и повторите попытку.",
    en: "The API request was rejected because its origin is not allowed. Open the site at its usual address and try again.",
  },
  INVALID_NAME: {
    ru: "Название группы должно содержать от 2 до 100 символов.",
    en: "Group name must be between 2 and 100 characters.",
  },
  DESCRIPTION_TOO_LONG: {
    ru: "Описание превышает допустимую длину.",
    en: "Description exceeds the maximum allowed length.",
  },
  INVITE_CODE_REQUIRED: {
    ru: "Введите код приглашения.",
    en: "Please enter an invite code.",
  },
  CLASSROOM_NOT_FOUND: {
    ru: "Группа не найдена.",
    en: "Group not found.",
  },
  DM_BLOCKED: {
    ru: "Переписка недоступна: один из участников заблокировал диалог.",
    en: "This conversation is unavailable because one of the participants blocked it.",
  },
  CLASSROOM_CLOSED: {
    ru: "Вступление в эту группу по коду приглашения закрыто владельцем.",
    en: "Joining this group via invite code is currently closed by the owner.",
  },
  CLASSROOM_FULL: {
    ru: "Достигнут максимальный лимит участников группы.",
    en: "This group has reached its maximum member capacity.",
  },
  CLASSROOM_BANNED: {
    ru: "Владелец добавил вас в чёрный список группы. Вступить в неё нельзя, пока блокировку не снимут.",
    en: "The owner blocked you from this group. You cannot re-join until the block is lifted.",
  },
  BAN_NOT_FOUND: {
    ru: "Этого пользователя нет в чёрном списке группы.",
    en: "This person is not on the group blocklist.",
  },
  NOT_A_MEMBER: {
    ru: "Вы не состоите в этой группе.",
    en: "You are not a member of this group.",
  },
  FORBIDDEN: {
    ru: "Недостаточно прав для выполнения этого действия.",
    en: "You do not have permission to perform this action.",
  },
  FORBIDDEN_OWNER_ONLY: {
    ru: "Это действие доступно только владельцу группы.",
    en: "Only the group owner can perform this action.",
  },
  USER_NOT_FOUND: {
    ru: "Пользователь с таким логином не найден.",
    en: "User with this username was not found.",
  },
  ALREADY_MEMBER: {
    ru: "Этот пользователь уже состоит в группе.",
    en: "This user is already a member of the group.",
  },
  MEMBER_NOT_FOUND: {
    ru: "Участник не найден в этой группе.",
    en: "Member was not found in this group.",
  },
  OWNER_IMMUTABLE: {
    ru: "Владельца группы нельзя исключить или изменить его роль.",
    en: "The group owner cannot be removed or demoted.",
  },
  INVALID_ROLE: {
    ru: "Некорректная роль участника.",
    en: "Invalid member role.",
  },
  EVENT_NOT_FOUND: {
    ru: "Событие не найдено.",
    en: "Event not found.",
  },
  INVALID_EVENT_INPUT: {
    ru: "Укажите название события (от 2 до 150 символов), время начала и окончания.",
    en: "Enter an event title (2–150 characters), start time, and end time.",
  },
  INVALID_EVENT_TIME: {
    ru: "Некорректный формат даты или времени события.",
    en: "Invalid event date or time format.",
  },
  INVALID_EVENT_RANGE: {
    ru: "Время окончания события должно быть позже времени начала.",
    en: "Event end time must be after start time.",
  },
  BOARD_ITEM_NOT_FOUND: {
    ru: "Карточка хранилища не найдена. Возможно, её уже удалили.",
    en: "The store card was not found. It may have already been deleted.",
  },
  BOARD_FULL: {
    ru: "В хранилище уже 200 карточек. Удалите ненужные, чтобы добавить новые.",
    en: "The store already has 200 cards. Delete some to add new ones.",
  },
  INVALID_BOARD_ITEM: {
    ru: "Проверьте заголовок (2–140 символов) и описание (до 3000 символов).",
    en: "Check the title (2–140 characters) and description (up to 3000 characters).",
  },
  INVALID_BOARD_KIND: {
    ru: "Тип карточки должен быть note, date или event.",
    en: "The card type must be note, date or event.",
  },
  INVALID_BOARD_DATE: {
    ru: "Укажите существующую дату в формате ГГГГ-ММ-ДД.",
    en: "Enter a valid date in YYYY-MM-DD format.",
  },
  INVALID_BOARD_COLOR: {
    ru: "Выберите один из доступных цветов карточки.",
    en: "Choose one of the available card colours.",
  },
  INVALID_BOARD_LAYER: {
    ru: "Не удалось изменить слой карточки. Обновите хранилище и повторите попытку.",
    en: "Could not change the card layer. Reload the store and try again.",
  },
  INVALID_BOARD_POSITION: {
    ru: "Координаты карточки вышли за допустимые границы доски.",
    en: "The card position is outside the allowed board bounds.",
  },
  INVALID_DATE_RANGE: {
    ru: "Некорректный формат фильтра дат.",
    en: "Invalid date range filter format.",
  },
  INVALID_INPUT: {
    ru: "Проверьте корректность введенных данных.",
    en: "Please check your input and try again.",
  },
  UNKNOWN_FIELD: {
    ru: "Запрос содержит неизвестные поля. Обновите страницу и попробуйте снова.",
    en: "The request contains unknown fields. Reload the page and try again.",
  },
  INVALID_BODY: {
    ru: "Некорректный формат данных запроса.",
    en: "Invalid request payload format.",
  },
  INVALID_CURRENT_PASSWORD: {
    ru: "Неверный текущий пароль.",
    en: "The current password is incorrect.",
  },
  SAME_PASSWORD: {
    ru: "Новый пароль должен отличаться от текущего.",
    en: "The new password must differ from the current one.",
  },
  INVALID_IMAGE: {
    ru: "Не удалось загрузить фото. Используйте PNG или JPEG до 300 КБ.",
    en: "Could not upload the photo. Use a PNG or JPEG up to 300 KB.",
  },
  CHAT_DISABLED: {
    ru: "Общий чат этой группы отключён.",
    en: "Chat is disabled for this group.",
  },
  INVALID_MESSAGE: {
    ru: "Сообщение пустое или слишком длинное.",
    en: "The message is empty or too long.",
  },
  INVALID_CURSOR: {
    ru: "Не удалось загрузить сообщения. Обновите чат.",
    en: "Could not load messages. Refresh the chat.",
  },
  INVALID_JSON: {
    ru: "Некорректный формат данных запроса.",
    en: "Invalid request payload format.",
  },
  NOT_FOUND: {
    ru: "Запрашиваемый ресурс не найден.",
    en: "The requested resource was not found.",
  },
  SERVER_ERROR: {
    ru: "Внутренняя ошибка сервера. Повторите попытку позже.",
    en: "Internal server error. Please try again later.",
  },
};

export function getLocalizedApiError(err: unknown, lang: Language, fallback?: string): string {
  if (err instanceof ApiError) {
    if (err.code === "CLASSROOM_FULL" && typeof err.meta?.max_members === "number") {
      return lang === "ru"
        ? `Достигнут максимальный лимит участников группы (${err.meta.max_members}).`
        : `This group has reached its maximum member capacity (${err.meta.max_members}).`;
    }
    if (err.code && CODE_MESSAGES[err.code]) {
      return lang === "ru" ? CODE_MESSAGES[err.code].ru : CODE_MESSAGES[err.code].en;
    }
    if (err.status === 401) {
      return lang === "ru" ? CODE_MESSAGES.UNAUTHORIZED.ru : CODE_MESSAGES.UNAUTHORIZED.en;
    }
    if (err.status === 403) {
      return lang === "ru" ? CODE_MESSAGES.FORBIDDEN.ru : CODE_MESSAGES.FORBIDDEN.en;
    }
    if (err.status === 404) {
      return lang === "ru"
        ? "Запрашиваемый ресурс не найден."
        : "The requested resource was not found.";
    }
    if (err.status === 429) {
      return lang === "ru" ? CODE_MESSAGES.RATE_LIMITED.ru : CODE_MESSAGES.RATE_LIMITED.en;
    }
    if (err.status >= 500) {
      return lang === "ru" ? CODE_MESSAGES.SERVER_ERROR.ru : CODE_MESSAGES.SERVER_ERROR.en;
    }
    if (lang === "ru" && err.message && !err.message.startsWith("HTTP ")) {
      return err.message;
    }
  }

  if (err instanceof TypeError) {
    return lang === "ru"
      ? "Нет соединения с сервером. Проверьте интернет и повторите попытку."
      : "Cannot reach the server. Check your connection and try again.";
  }

  return (
    fallback ||
    (lang === "ru"
      ? "Произошла ошибка при выполнении запроса."
      : "An error occurred while processing the request.")
  );
}
