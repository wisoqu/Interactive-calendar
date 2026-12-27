# Схема базы данных

> Файл сгенерирован командой `npm run schema:dump` по **настоящей** схеме:
> скрипт поднимает временную базу, прогоняет все миграции и читает `sqlite_master`.
> Правки вручную будут потеряны при следующем запуске — меняйте миграции, не этот файл.

## Состояние

| Параметр | Значение |
| :--- | :--- |
| Версия схемы | **21** |
| Таблиц | **38** |
| Внешних ключей | **63** |
| Индексов, созданных явно | **58** |
| Журнал SQLite | `wal` |
| Внешние ключи включены | да |

## Как читать схему

- Первичные ключи — `TEXT` с префиксом: `usr_…`, `cr_…`, `ev_…`, `msg_…`.
- Время — ISO 8601 в `TEXT` (`2026-11-28T09:00:00.000Z`), поэтому сравнение строк равно сравнению дат.
- Календарные даты без времени (`birth_date`, `date_at`) — `ГГГГ-ММ-ДД`, длина проверяется в SQL.
- Почти все внешние ключи объявлены с `ON DELETE CASCADE`: удаление класса или человека уносит связанные строки.
- Схема меняется только миграциями из `server/migrations.ts`, применённые версии — в `schema_migrations`.

## Связи

```mermaid
erDiagram
  users ||--o{ birthday_notifications : "recipient_id"
  users ||--o{ birthday_notifications : "birthday_user_id"
  users ||--o{ calendar_feed_tokens : "user_id"
  users ||--o{ calendar_item_state : "user_id"
  users ||--o{ calendar_sources : "user_id"
  classrooms ||--o{ chat_read_state : "classroom_id"
  users ||--o{ chat_read_state : "user_id"
  users ||--o{ class_board_items : "creator_id"
  classrooms ||--o{ class_board_items : "classroom_id"
  class_board_items ||--o{ class_board_links : "to_item_id"
  class_board_items ||--o{ class_board_links : "from_item_id"
  classrooms ||--o{ class_board_links : "classroom_id"
  users ||--o{ class_chat_mutes : "sender_id"
  classrooms ||--o{ class_chat_mutes : "classroom_id"
  users ||--o{ class_chat_mutes : "user_id"
  users ||--o{ class_files : "uploader_id"
  classrooms ||--o{ class_files : "classroom_id"
  users ||--o{ class_message_reactions : "user_id"
  messages ||--o{ class_message_reactions : "message_id"
  users ||--o{ class_schedule_images : "uploader_id"
  classrooms ||--o{ class_schedule_images : "classroom_id"
  users ||--o{ classroom_bans : "banned_by"
  users ||--o{ classroom_bans : "user_id"
  classrooms ||--o{ classroom_bans : "classroom_id"
  users ||--o{ classrooms : "owner_id"
  users ||--o{ direct_message_preferences : "peer_id"
  users ||--o{ direct_message_preferences : "user_id"
  users ||--o{ direct_message_reactions : "user_id"
  direct_messages ||--o{ direct_message_reactions : "message_id"
  users ||--o{ direct_message_read_state : "peer_id"
  users ||--o{ direct_message_read_state : "user_id"
  users ||--o{ direct_messages : "deleted_by"
  users ||--o{ direct_messages : "recipient_id"
  users ||--o{ direct_messages : "sender_id"
  users ||--o{ email_verifications : "user_id"
  classrooms ||--o{ event_cancellations : "classroom_id"
  users ||--o{ event_recipients : "user_id"
  events ||--o{ event_recipients : "event_id"
  users ||--o{ event_reminder_deliveries : "user_id"
  events ||--o{ event_reminder_deliveries : "event_id"
  users ||--o{ event_rsvps : "user_id"
  events ||--o{ event_rsvps : "event_id"
  users ||--o{ events : "creator_id"
  classrooms ||--o{ events : "classroom_id"
  users ||--o{ external_events : "user_id"
  calendar_sources ||--o{ external_events : "source_id"
  users ||--o{ member_notes : "target_user_id"
  users ||--o{ member_notes : "author_id"
  classrooms ||--o{ member_notes : "classroom_id"
  classrooms ||--o{ members : "classroom_id"
  users ||--o{ members : "user_id"
  users ||--o{ messages : "deleted_by"
  users ||--o{ messages : "sender_id"
  classrooms ||--o{ messages : "classroom_id"
  users ||--o{ personal_events : "user_id"
  users ||--o{ personal_reminder_deliveries : "user_id"
  personal_events ||--o{ personal_reminder_deliveries : "event_id"
  users ||--o{ push_subscriptions : "user_id"
  users ||--o{ reset_codes : "user_id"
  users ||--o{ sessions : "user_id"
  users ||--o{ telegram_link_codes : "user_id"
  users ||--o{ telegram_links : "user_id"
  users ||--o{ user_key_dates : "user_id"
```

## Таблицы по доменам

### Люди и вход

Учётные записи, сессии, восстановление пароля, подтверждение почты и важные даты профиля.

| Таблица | Что это | Колонок | Связей |
| :--- | :--- | ---: | ---: |
| [`users`](#users) | Учётная запись: логин, хеш пароля, профиль, приватность дня рождения | 16 | 0 |
| [`sessions`](#sessions) | Активные сессии; в базе только SHA-256 от токена из cookie | 6 | 1 |
| [`reset_codes`](#reset_codes) | Одноразовые коды восстановления пароля (хеш, срок, попытки) | 7 | 1 |
| [`email_verifications`](#email_verifications) | Подтверждение адреса почты и смена почты | 9 | 1 |
| [`user_key_dates`](#user_key_dates) | Важные даты профиля: экзамены, дни рождения близких | 7 | 1 |

### Классы и роли

Группа, её состав, чёрный список, приватные заметки о людях и то, что определяет права на каждом запросе.

| Таблица | Что это | Колонок | Связей |
| :--- | :--- | ---: | ---: |
| [`classrooms`](#classrooms) | Группа/класс: владелец, инвайт-код, лимиты, статус | 12 | 1 |
| [`members`](#members) | Членство и роль (owner/admin/member) — источник прав на каждом запросе | 6 | 2 |
| [`classroom_bans`](#classroom_bans) | Чёрный список класса: кто, кем и когда заблокирован | 4 | 3 |
| [`member_notes`](#member_notes) | Личная заметка автора об участнике; другой человек её не увидит | 7 | 3 |

### События и расписание

Само событие, его адресаты, ответы, отменённые вхождения серий и журнал напоминаний.

| Таблица | Что это | Колонок | Связей |
| :--- | :--- | ---: | ---: |
| [`events`](#events) | Событие: время, тип, аудитория, автор, правила повтора | 18 | 2 |
| [`event_recipients`](#event_recipients) | Точечные адресаты события вместо «весь класс» | 3 | 2 |
| [`event_rsvps`](#event_rsvps) | Ответы участников «буду / не буду» | 4 | 2 |
| [`event_cancellations`](#event_cancellations) | Отменённые вхождения серии, не задевая остальные | 9 | 1 |
| [`event_reminder_deliveries`](#event_reminder_deliveries) | Журнал: кому и когда уже отправлено напоминание | 5 | 2 |

### Личный календарь

Приватные события, скрытые пометки, подписки на внешние `.ics` и токены публичного фида.

| Таблица | Что это | Колонок | Связей |
| :--- | :--- | ---: | ---: |
| [`personal_events`](#personal_events) | Приватные события личного календаря | 14 | 1 |
| [`personal_reminder_deliveries`](#personal_reminder_deliveries) | Журнал напоминаний по личным событиям | 5 | 2 |
| [`calendar_item_state`](#calendar_item_state) | «Скрыть у себя» и локальные пометки поверх чужих событий | 8 | 1 |
| [`calendar_sources`](#calendar_sources) | Подписки на внешние `.ics`; URL не покидает сервер | 11 | 1 |
| [`external_events`](#external_events) | Развёрнутые вхождения из подписок — только чтение | 12 | 2 |
| [`calendar_feed_tokens`](#calendar_feed_tokens) | Токены публичного `.ics`-фида: токен работает как пароль | 4 | 1 |

### Общение

Классный чат, личные сообщения, реакции, отметки о прочтении и режим тишины.

| Таблица | Что это | Колонок | Связей |
| :--- | :--- | ---: | ---: |
| [`messages`](#messages) | Сообщения классного чата | 12 | 3 |
| [`chat_read_state`](#chat_read_state) | До какого сообщения дочитал каждый участник | 3 | 2 |
| [`class_message_reactions`](#class_message_reactions) | Реакции на сообщения чата | 4 | 2 |
| [`class_chat_mutes`](#class_chat_mutes) | «Скрыть этого человека» внутри класса | 4 | 3 |
| [`direct_messages`](#direct_messages) | Личные сообщения между участниками общих классов | 7 | 3 |
| [`direct_message_reactions`](#direct_message_reactions) | Реакции в личной переписке | 4 | 2 |
| [`direct_message_read_state`](#direct_message_read_state) | Отметки о прочтении личных переписок | 3 | 2 |
| [`direct_message_preferences`](#direct_message_preferences) | Блокировки и режим тишины в личных сообщениях | 5 | 2 |

### Файлы и доска

Вложения на диске, скриншоты расписания и карточки доски класса.

| Таблица | Что это | Колонок | Связей |
| :--- | :--- | ---: | ---: |
| [`class_files`](#class_files) | Файлы и ссылки хранилища класса (живут 30 дней) | 13 | 2 |
| [`class_schedule_images`](#class_schedule_images) | Фотография расписания на конкретный день | 8 | 2 |
| [`class_board_items`](#class_board_items) | Карточки доски класса | 14 | 2 |
| [`class_board_links`](#class_board_links) | Связи между карточками доски | 5 | 3 |

### Уведомления

Куда доставлять: push-подписки браузеров, привязанные Telegram-чаты и журнал поздравлений.

| Таблица | Что это | Колонок | Связей |
| :--- | :--- | ---: | ---: |
| [`push_subscriptions`](#push_subscriptions) | Web Push подписки браузеров | 8 | 1 |
| [`telegram_links`](#telegram_links) | Привязанные Telegram-чаты | 9 | 1 |
| [`telegram_link_codes`](#telegram_link_codes) | Одноразовые коды привязки Telegram | 5 | 1 |
| [`birthday_notifications`](#birthday_notifications) | Журнал поздравлений: кто, кому, за какой год, канал | 5 | 2 |

### Служебные

Применённые миграции и настройки уровня приложения.

| Таблица | Что это | Колонок | Связей |
| :--- | :--- | ---: | ---: |
| [`schema_migrations`](#schema_migrations) | Применённые миграции схемы | 3 | 0 |
| [`app_settings`](#app_settings) | Настройки уровня приложения (ключ-значение) | 3 | 0 |

## Колонки

### app_settings

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `key` | TEXT | — | — | PK |
| `value` | TEXT | да | — | — |
| `updated_at` | TEXT | да | — | — |

### birthday_notifications

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `birthday_user_id` | TEXT | да | — | PK |
| `recipient_id` | TEXT | да | — | PK |
| `year` | INTEGER | да | — | PK |
| `channel` | TEXT | да | — | PK |
| `delivered_at` | TEXT | да | — | — |

Связи: `recipient_id` → `users.id` (CASCADE), `birthday_user_id` → `users.id` (CASCADE)

Индексы: `idx_birthday_notifications_recipient` (recipient_id, year)

### calendar_feed_tokens

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `token` | TEXT | — | — | PK |
| `user_id` | TEXT | да | — | — |
| `created_at` | TEXT | да | — | — |
| `last_used_at` | TEXT | — | — | — |

Связи: `user_id` → `users.id` (CASCADE)

### calendar_item_state

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `user_id` | TEXT | да | — | PK |
| `item_type` | TEXT | да | — | PK |
| `item_id` | TEXT | да | — | PK |
| `hidden` | INTEGER | да | 0 | — |
| `pinned` | INTEGER | да | 0 | — |
| `note` | TEXT | — | — | — |
| `last_seen_at` | TEXT | — | — | — |
| `updated_at` | TEXT | да | — | — |

Связи: `user_id` → `users.id` (CASCADE)

Индексы: `idx_calendar_item_state_user` (user_id, item_type)

### calendar_sources

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `user_id` | TEXT | да | — | — |
| `name` | TEXT | да | — | — |
| `url` | TEXT | да | — | — |
| `color` | TEXT | да | 'violet' | — |
| `enabled` | INTEGER | да | 1 | — |
| `last_synced_at` | TEXT | — | — | — |
| `last_sync_status` | TEXT | — | — | — |
| `last_error` | TEXT | — | — | — |
| `created_at` | TEXT | да | — | — |
| `updated_at` | TEXT | да | — | — |

Связи: `user_id` → `users.id` (CASCADE)

Индексы: `idx_calendar_sources_user` (user_id, created_at)

### chat_read_state

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `user_id` | TEXT | да | — | PK |
| `classroom_id` | TEXT | да | — | PK |
| `last_read_at` | TEXT | да | — | — |

Связи: `classroom_id` → `classrooms.id` (CASCADE), `user_id` → `users.id` (CASCADE)

Индексы: `idx_chat_read_state_classroom` (classroom_id)

### class_board_items

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `classroom_id` | TEXT | да | — | — |
| `creator_id` | TEXT | да | — | — |
| `kind` | TEXT | да | 'note' | — |
| `title` | TEXT | да | — | — |
| `body` | TEXT | — | — | — |
| `date_at` | TEXT | — | — | — |
| `color` | TEXT | да | 'zinc' | — |
| `pinned` | INTEGER | да | 0 | — |
| `x` | INTEGER | да | 32 | — |
| `y` | INTEGER | да | 32 | — |
| `z` | INTEGER | да | 1 | — |
| `created_at` | TEXT | да | — | — |
| `updated_at` | TEXT | да | — | — |

Связи: `creator_id` → `users.id` (CASCADE), `classroom_id` → `classrooms.id` (CASCADE)

Индексы: `idx_board_creator` (creator_id), `idx_board_classroom_position` (classroom_id, z), `idx_board_classroom_order` (classroom_id, pinned, date_at, updated_at)

### class_board_links

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `classroom_id` | TEXT | да | — | — |
| `from_item_id` | TEXT | да | — | — |
| `to_item_id` | TEXT | да | — | — |
| `created_at` | TEXT | да | — | — |

Связи: `to_item_id` → `class_board_items.id` (CASCADE), `from_item_id` → `class_board_items.id` (CASCADE), `classroom_id` → `classrooms.id` (CASCADE)

Индексы: `idx_board_links_to` (to_item_id), `idx_board_links_from` (from_item_id), `idx_board_links_classroom` (classroom_id)

### class_chat_mutes

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `user_id` | TEXT | да | — | PK |
| `classroom_id` | TEXT | да | — | PK |
| `sender_id` | TEXT | да | — | PK |
| `created_at` | TEXT | да | — | — |

Связи: `sender_id` → `users.id` (CASCADE), `classroom_id` → `classrooms.id` (CASCADE), `user_id` → `users.id` (CASCADE)

Индексы: `idx_class_chat_mutes_scope` (classroom_id, sender_id)

### class_files

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `classroom_id` | TEXT | да | — | — |
| `uploader_id` | TEXT | да | — | — |
| `kind` | TEXT | да | — | — |
| `title` | TEXT | да | — | — |
| `description` | TEXT | — | — | — |
| `url` | TEXT | — | — | — |
| `file_path` | TEXT | — | — | — |
| `file_name` | TEXT | — | — | — |
| `mime_type` | TEXT | — | — | — |
| `size_bytes` | INTEGER | да | 0 | — |
| `created_at` | TEXT | да | — | — |
| `expires_at` | TEXT | да | — | — |

Связи: `uploader_id` → `users.id` (CASCADE), `classroom_id` → `classrooms.id` (CASCADE)

Индексы: `idx_class_files_expiry` (expires_at), `idx_class_files_classroom` (classroom_id, expires_at, created_at)

### class_message_reactions

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `message_id` | TEXT | да | — | PK |
| `user_id` | TEXT | да | — | PK |
| `reaction` | TEXT | да | — | — |
| `created_at` | TEXT | да | — | — |

Связи: `user_id` → `users.id` (CASCADE), `message_id` → `messages.id` (CASCADE)

Индексы: `idx_class_reactions_message` (message_id)

### class_schedule_images

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `classroom_id` | TEXT | да | — | — |
| `uploader_id` | TEXT | да | — | — |
| `date_at` | TEXT | да | — | — |
| `file_path` | TEXT | да | — | — |
| `mime_type` | TEXT | да | — | — |
| `created_at` | TEXT | да | — | — |
| `expires_at` | TEXT | да | — | — |

Связи: `uploader_id` → `users.id` (CASCADE), `classroom_id` → `classrooms.id` (CASCADE)

Индексы: `idx_schedule_images_expiry` (expires_at), `idx_schedule_images_classroom_date` (classroom_id, date_at)

### classroom_bans

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `classroom_id` | TEXT | да | — | PK |
| `user_id` | TEXT | да | — | PK |
| `banned_by` | TEXT | да | — | — |
| `created_at` | TEXT | да | — | — |

Связи: `banned_by` → `users.id` (CASCADE), `user_id` → `users.id` (CASCADE), `classroom_id` → `classrooms.id` (CASCADE)

Индексы: `idx_classroom_bans_user` (user_id, classroom_id)

### classrooms

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `name` | TEXT | да | — | — |
| `description` | TEXT | — | — | — |
| `owner_id` | TEXT | да | — | — |
| `invite_code` | TEXT | да | — | — |
| `is_closed` | INTEGER | да | 0 | — |
| `max_members` | INTEGER | да | 0 | — |
| `created_at` | TEXT | да | — | — |
| `updated_at` | TEXT | да | — | — |
| `chat_enabled` | INTEGER | да | 1 | — |
| `members_can_create_events` | INTEGER | да | 0 | — |
| `profanity_filter_enabled` | INTEGER | да | 1 | — |

Связи: `owner_id` → `users.id` (CASCADE)

Индексы: `idx_classrooms_owner` (owner_id), `idx_classrooms_invite_code` (invite_code)

### direct_message_preferences

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `user_id` | TEXT | да | — | PK |
| `peer_id` | TEXT | да | — | PK |
| `muted` | INTEGER | да | 0 | — |
| `blocked` | INTEGER | да | 0 | — |
| `updated_at` | TEXT | да | — | — |

Связи: `peer_id` → `users.id` (CASCADE), `user_id` → `users.id` (CASCADE)

Индексы: `idx_direct_message_preferences_peer` (peer_id)

### direct_message_reactions

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `message_id` | TEXT | да | — | PK |
| `user_id` | TEXT | да | — | PK |
| `reaction` | TEXT | да | — | — |
| `created_at` | TEXT | да | — | — |

Связи: `user_id` → `users.id` (CASCADE), `message_id` → `direct_messages.id` (CASCADE)

Индексы: `idx_direct_reactions_message` (message_id)

### direct_message_read_state

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `user_id` | TEXT | да | — | PK |
| `peer_id` | TEXT | да | — | PK |
| `last_read_at` | TEXT | да | — | — |

Связи: `peer_id` → `users.id` (CASCADE), `user_id` → `users.id` (CASCADE)

Индексы: `idx_direct_message_read_state_peer` (peer_id)

### direct_messages

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `sender_id` | TEXT | да | — | — |
| `recipient_id` | TEXT | да | — | — |
| `body` | TEXT | да | — | — |
| `created_at` | TEXT | да | — | — |
| `deleted_at` | TEXT | — | — | — |
| `deleted_by` | TEXT | — | — | — |

Связи: `deleted_by` → `users.id` (SET NULL), `recipient_id` → `users.id` (CASCADE), `sender_id` → `users.id` (CASCADE)

Индексы: `idx_direct_messages_recipient_created` (recipient_id, created_at), `idx_direct_messages_pair_reverse` (recipient_id, sender_id, created_at), `idx_direct_messages_pair_forward` (sender_id, recipient_id, created_at)

### email_verifications

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `user_id` | TEXT | да | — | — |
| `email` | TEXT | да | — | — |
| `code_hash` | TEXT | да | — | — |
| `token_hash` | TEXT | да | — | — |
| `attempts` | INTEGER | да | 0 | — |
| `created_at` | TEXT | да | — | — |
| `expires_at` | TEXT | да | — | — |
| `used_at` | TEXT | — | — | — |

Связи: `user_id` → `users.id` (CASCADE)

Индексы: `idx_email_verifications_user` (user_id, created_at)

### event_cancellations

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `uid` | TEXT | — | — | PK |
| `classroom_id` | TEXT | да | — | — |
| `title` | TEXT | да | — | — |
| `starts_at` | TEXT | да | — | — |
| `ends_at` | TEXT | да | — | — |
| `sequence` | INTEGER | да | — | — |
| `audience` | TEXT | да | 'class' | — |
| `recipient_ids` | TEXT | да | '' | — |
| `canceled_at` | TEXT | да | — | — |

Связи: `classroom_id` → `classrooms.id` (CASCADE)

Индексы: `idx_event_cancellations_classroom` (classroom_id)

### event_recipients

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `event_id` | TEXT | да | — | PK |
| `user_id` | TEXT | да | — | PK |
| `created_at` | TEXT | да | — | — |

Связи: `user_id` → `users.id` (CASCADE), `event_id` → `events.id` (CASCADE)

Индексы: `idx_event_recipients_user` (user_id)

### event_reminder_deliveries

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `event_id` | TEXT | да | — | PK |
| `user_id` | TEXT | да | — | PK |
| `offset_minutes` | INTEGER | да | — | PK |
| `channel` | TEXT | да | — | PK |
| `sent_at` | TEXT | да | — | — |

Связи: `user_id` → `users.id` (CASCADE), `event_id` → `events.id` (CASCADE)

Индексы: `idx_event_reminder_deliveries_event` (event_id)

### event_rsvps

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `event_id` | TEXT | да | — | PK |
| `user_id` | TEXT | да | — | PK |
| `status` | TEXT | да | — | — |
| `updated_at` | TEXT | да | — | — |

Связи: `user_id` → `users.id` (CASCADE), `event_id` → `events.id` (CASCADE)

Индексы: `idx_event_rsvps_event` (event_id)

### events

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `classroom_id` | TEXT | да | — | — |
| `creator_id` | TEXT | да | — | — |
| `title` | TEXT | да | — | — |
| `description` | TEXT | — | — | — |
| `starts_at` | TEXT | да | — | — |
| `ends_at` | TEXT | да | — | — |
| `created_at` | TEXT | да | — | — |
| `updated_at` | TEXT | да | — | — |
| `color` | TEXT | да | 'zinc' | — |
| `event_type` | TEXT | да | 'general' | — |
| `audience` | TEXT | да | 'class' | — |
| `sequence` | INTEGER | да | 0 | — |
| `reminder_minutes` | INTEGER | — | — | — |
| `reminder_channels` | TEXT | да | 'push' | — |
| `series_id` | TEXT | — | — | — |
| `all_day` | INTEGER | да | 0 | — |
| `timezone` | TEXT | — | — | — |

`timezone` — часовой пояс дня события (IANA). Для события на весь день напоминание
отсчитывается от 09:00 в этом поясе; `NULL` означает UTC.

Связи: `creator_id` → `users.id` (CASCADE), `classroom_id` → `classrooms.id` (CASCADE)

Индексы: `idx_events_series` (classroom_id, series_id), `idx_events_reminder` (starts_at, reminder_minutes), `idx_events_creator` (creator_id), `idx_events_classroom_starts` (classroom_id, starts_at)

### external_events

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `source_id` | TEXT | да | — | — |
| `user_id` | TEXT | да | — | — |
| `uid` | TEXT | да | — | — |
| `recurrence_id` | TEXT | да | '' | — |
| `title` | TEXT | да | — | — |
| `description` | TEXT | — | — | — |
| `location` | TEXT | — | — | — |
| `starts_at` | TEXT | да | — | — |
| `ends_at` | TEXT | да | — | — |
| `all_day` | INTEGER | да | 0 | — |
| `updated_at` | TEXT | да | — | — |

Связи: `user_id` → `users.id` (CASCADE), `source_id` → `calendar_sources.id` (CASCADE)

Индексы: `idx_external_events_source` (source_id), `idx_external_events_user_range` (user_id, starts_at)

### member_notes

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `classroom_id` | TEXT | да | — | — |
| `author_id` | TEXT | да | — | — |
| `target_user_id` | TEXT | да | — | — |
| `body` | TEXT | да | — | — |
| `created_at` | TEXT | да | — | — |
| `updated_at` | TEXT | да | — | — |

Связи: `target_user_id` → `users.id` (CASCADE), `author_id` → `users.id` (CASCADE), `classroom_id` → `classrooms.id` (CASCADE)

Индексы: `idx_member_notes_target` (target_user_id), `idx_member_notes_author_target` (author_id, classroom_id, target_user_id) — уникальный

### members

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `user_id` | TEXT | да | — | — |
| `classroom_id` | TEXT | да | — | — |
| `role` | TEXT | да | — | — |
| `created_at` | TEXT | да | — | — |
| `status_label` | TEXT | — | — | — |

Связи: `classroom_id` → `classrooms.id` (CASCADE), `user_id` → `users.id` (CASCADE)

Индексы: `idx_members_user_classroom` (user_id, classroom_id) — уникальный, `idx_members_user` (user_id), `idx_members_classroom` (classroom_id)

### messages

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `classroom_id` | TEXT | да | — | — |
| `sender_id` | TEXT | да | — | — |
| `body` | TEXT | да | — | — |
| `created_at` | TEXT | да | — | — |
| `deleted_at` | TEXT | — | — | — |
| `deleted_by` | TEXT | — | — | — |
| `image_path` | TEXT | — | — | — |
| `image_mime` | TEXT | — | — | — |
| `image_width` | INTEGER | — | — | — |
| `image_height` | INTEGER | — | — | — |
| `image_expires_at` | TEXT | — | — | — |

Связи: `deleted_by` → `users.id` (SET NULL), `sender_id` → `users.id` (CASCADE), `classroom_id` → `classrooms.id` (CASCADE)

Индексы: `idx_messages_image_expiry` (image_expires_at), `idx_messages_sender` (sender_id), `idx_messages_classroom_created` (classroom_id, created_at)

### personal_events

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `user_id` | TEXT | да | — | — |
| `title` | TEXT | да | — | — |
| `description` | TEXT | — | — | — |
| `location` | TEXT | — | — | — |
| `starts_at` | TEXT | да | — | — |
| `ends_at` | TEXT | да | — | — |
| `all_day` | INTEGER | да | 0 | — |
| `color` | TEXT | да | 'zinc' | — |
| `reminder_minutes` | INTEGER | — | — | — |
| `timezone` | TEXT | — | — | — |
| `series_id` | TEXT | — | — | — |
| `created_at` | TEXT | да | — | — |
| `updated_at` | TEXT | да | — | — |

`series_id` связывает годовые вхождения одной личной серии: они остаются обычными
строками, но удаляются одним действием. `timezone` задаёт пояс дня для события
на весь день.

Связи: `user_id` → `users.id` (CASCADE)

Индексы: `idx_personal_events_user_range` (user_id, starts_at), `idx_personal_events_series` (user_id, series_id)

### personal_reminder_deliveries

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `event_id` | TEXT | да | — | PK |
| `user_id` | TEXT | да | — | PK |
| `offset_minutes` | INTEGER | да | — | PK |
| `channel` | TEXT | да | — | PK |
| `sent_at` | TEXT | да | — | — |

Связи: `user_id` → `users.id` (CASCADE), `event_id` → `personal_events.id` (CASCADE)

Индексы: `idx_personal_reminder_deliveries_user` (user_id, sent_at)

### push_subscriptions

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `user_id` | TEXT | да | — | — |
| `endpoint` | TEXT | да | — | — |
| `p256dh` | TEXT | да | — | — |
| `auth` | TEXT | да | — | — |
| `user_agent` | TEXT | — | — | — |
| `created_at` | TEXT | да | — | — |
| `last_used_at` | TEXT | — | — | — |

Связи: `user_id` → `users.id` (CASCADE)

Индексы: `idx_push_subscriptions_user` (user_id)

### reset_codes

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `user_id` | TEXT | да | — | — |
| `code_hash` | TEXT | да | — | — |
| `expires_at` | TEXT | да | — | — |
| `used_at` | TEXT | — | — | — |
| `attempts` | INTEGER | да | 0 | — |
| `created_at` | TEXT | да | — | — |

Связи: `user_id` → `users.id` (CASCADE)

Индексы: `idx_reset_codes_user` (user_id, created_at)

### schema_migrations

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `version` | INTEGER | — | — | PK |
| `name` | TEXT | да | — | — |
| `applied_at` | TEXT | да | — | — |

### sessions

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `session_id` | TEXT | да | — | — |
| `user_id` | TEXT | да | — | — |
| `created_at` | TEXT | да | — | — |
| `expires_at` | TEXT | да | — | — |
| `revoked_at` | TEXT | — | — | — |

Связи: `user_id` → `users.id` (CASCADE)

Индексы: `idx_sessions_expires` (expires_at), `idx_sessions_user` (user_id), `idx_sessions_token` (session_id)

### telegram_link_codes

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `code` | TEXT | — | — | PK |
| `user_id` | TEXT | да | — | — |
| `created_at` | TEXT | да | — | — |
| `expires_at` | TEXT | да | — | — |
| `used_at` | TEXT | — | — | — |

Связи: `user_id` → `users.id` (CASCADE)

Индексы: `idx_telegram_link_codes_user` (user_id, expires_at)

### telegram_links

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `user_id` | TEXT | — | — | PK |
| `chat_id` | TEXT | да | — | — |
| `username` | TEXT | — | — | — |
| `digest_mode` | TEXT | да | 'off' | — |
| `digest_time` | TEXT | да | '19:00' | — |
| `timezone` | TEXT | да | 'UTC' | — |
| `last_digest_on` | TEXT | — | — | — |
| `linked_at` | TEXT | да | — | — |
| `updated_at` | TEXT | да | — | — |

Связи: `user_id` → `users.id` (CASCADE)

Индексы: `idx_telegram_links_due` (digest_mode, digest_time)

### user_key_dates

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `user_id` | TEXT | да | — | — |
| `title` | TEXT | да | — | — |
| `date_at` | TEXT | да | — | — |
| `recurring` | INTEGER | да | 1 | — |
| `created_at` | TEXT | да | — | — |
| `updated_at` | TEXT | да | — | — |

Связи: `user_id` → `users.id` (CASCADE)

Индексы: `idx_user_key_dates_user` (user_id, date_at)

### users

| Колонка | Тип | Обязательна | По умолчанию | Ключ |
| :--- | :--- | :--- | :--- | :--- |
| `id` | TEXT | — | — | PK |
| `username` | TEXT | да | — | — |
| `email` | TEXT | — | — | — |
| `password_hash` | TEXT | да | — | — |
| `created_at` | TEXT | да | — | — |
| `avatar_version` | INTEGER | да | 0 | — |
| `display_name` | TEXT | да | '' | — |
| `last_seen_at` | TEXT | — | — | — |
| `bio` | TEXT | — | — | — |
| `birth_date` | TEXT | — | — | — |
| `onboarding_completed_at` | TEXT | — | — | — |
| `birthday_visible` | INTEGER | да | 1 | — |
| `telegram_username` | TEXT | — | — | — |
| `allow_group_add` | INTEGER | да | 1 | — |
| `email_verified_at` | TEXT | — | — | — |
| `pending_email` | TEXT | — | — | — |

Индексы: `idx_users_pending_email_lower` (LOWER(pending_email)) WHERE pending_email IS NOT NULL — уникальный, `idx_users_last_seen` (last_seen_at), `idx_users_email_lower` (LOWER(email)) WHERE email IS NOT NULL — уникальный, `idx_users_username_lower` (LOWER(username)) — уникальный

## Применённые миграции

| Версия | Название |
| ---: | :--- |
| 1 | initial_schema |
| 2 | user_avatars |
| 3 | classroom_chat |
| 4 | direct_messages |
| 5 | direct_message_preferences |
| 6 | event_colors |
| 7 | user_display_names |
| 8 | presence_reactions_push |
| 9 | event_types_audience_reminders |
| 10 | class_board_storage |
| 11 | profiles_key_dates_and_images |
| 12 | birthday_visibility_and_deliveries |
| 13 | telegram_username |
| 14 | classroom_bans |
| 15 | personal_calendar |
| 16 | event_series |
| 17 | telegram_digest |
| 18 | custom_roles_store_files_and_board_links |
| 19 | email_verification |
| 20 | member_notes |
| 21 | event_all_day |
| 22 | personal_series_and_event_timezone |

Новая миграция — это новый элемент массива `MIGRATIONS` в `server/migrations.ts`; при старте сервер применяет недостающие версии по порядку и записывает их сюда.
