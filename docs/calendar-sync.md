# Двусторонняя синхронизация с Google Календарём и Яндекс Календарём

> [Оглавление документации](README.md) · [README проекта](../README.md) · [Личный календарь](personal-calendar.md)

Это проектный документ, а не описание уже работающей интеграции. Сейчас приложение умеет
**читать** внешний календарь по секретной `.ics`-ссылке (обновление раз в 30 минут) и **отдавать**
свои события в персональную `.ics`-подписку. Полноценная двусторонняя синхронизация требует OAuth,
хранения токенов, очереди исходящих изменений и обработки вебхуков. Ниже — полный путь, чтобы
пользователь один раз нажал «Подключить», а дальше события сами приезжали и уезжали.

## Что должно получиться у пользователя

1. В «Моём календаре» → «Интеграции» человек нажимает **«Подключить Google Календарь»** или
   **«Подключить Яндекс Календарь»**.
2. Открывается окно провайдера, человек разрешает доступ и выбирает календарь (по умолчанию —
   основной).
3. Приложение показывает «Синхронизировано только что» и дальше не требует никаких действий:
   * события из внешнего календаря появляются в личном календаре;
   * личные события, созданные или изменённые в приложении, появляются во внешнем календаре;
   * удаление с любой стороны удаляет событие с другой (или помечает его как отменённое).
4. В карточке интеграции видно состояние: «Синхронизировано 2 минуты назад», «Нет доступа —
   переподключить», «Ошибка: календарь только для чтения». Есть кнопки «Синхронизировать сейчас»
   и «Отключить».

Направление по умолчанию — **двустороннее для личных событий**. События класса попадают во внешний
календарь **только для чтения**: внешний сервис не должен переписывать расписание группы. Это
осознанное ограничение приватности и полномочий.

## Почему одной `.ics`-ссылки недостаточно

| Возможность | `.ics`-подписка (сейчас) | OAuth-синхронизация (проект) |
| :--- | :--- | :--- |
| События приезжают к нам | да, раз в 30 минут | да, вебхук + резервный опрос |
| Наши события уезжают наружу | нет, только отдельная ссылка для чтения | да, по одному событию |
| Изменение внешнего события | нет, только новая копия | да, `PATCH`/`PUT` |
| Удаление | нет | да, `DELETE` или `STATUS:CANCELLED` |
| Знает, кто автор изменения | нет | да, через `etag`/`updated` |
| Приватность | секретная ссылка = пароль | токен хранится на сервере, отзывается |

`.ics` остаётся полезен как резервный канал и для Outlook/Apple, где OAuth-интеграция не делается.
Но он не даёт идентичности события и обратной записи, поэтому не может быть основой двусторонней
синхронизации.

## Схема данных (миграция 19)

Новые таблицы не должны менять существующие `personal_events` и `external_events` так, чтобы
сломать импорт `.ics`.

```sql
CREATE TABLE calendar_connections (
  id                TEXT PRIMARY KEY,
  user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider          TEXT NOT NULL CHECK (provider IN ('google', 'yandex')),
  account_email     TEXT NOT NULL,
  calendar_id       TEXT NOT NULL,          -- Google: email/ID, Яндекс: ID календаря
  calendar_name     TEXT NOT NULL,
  direction         TEXT NOT NULL DEFAULT 'both'
                    CHECK (direction IN ('both', 'pull', 'push')),
  access_token_enc  BLOB NOT NULL,          -- AES-256-GCM
  refresh_token_enc BLOB NOT NULL,
  token_expires_at  TEXT NOT NULL,
  sync_cursor       TEXT,                   -- nextSyncToken или CalDAV ctag/sync-token
  channel_id        TEXT,                   -- Google watch channel
  channel_resource  TEXT,
  channel_expires_at TEXT,
  status            TEXT NOT NULL DEFAULT 'active'
                    CHECK (status IN ('active', 'needs_reauth', 'error', 'disabled')),
  last_synced_at    TEXT,
  last_error        TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  UNIQUE (user_id, provider, calendar_id)
);

CREATE TABLE calendar_event_links (
  id                TEXT PRIMARY KEY,
  connection_id     TEXT NOT NULL REFERENCES calendar_connections(id) ON DELETE CASCADE,
  local_kind        TEXT NOT NULL CHECK (local_kind IN ('personal', 'class')),
  local_id          TEXT NOT NULL,
  remote_event_id   TEXT NOT NULL,
  remote_uid        TEXT,
  remote_etag       TEXT,
  remote_updated_at TEXT,
  remote_sequence   INTEGER NOT NULL DEFAULT 0,
  sync_state        TEXT NOT NULL DEFAULT 'synced'
                    CHECK (sync_state IN ('synced', 'pending', 'conflict', 'deleted')),
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  UNIQUE (connection_id, remote_event_id),
  UNIQUE (connection_id, local_kind, local_id)
);

CREATE TABLE calendar_sync_queue (
  id                TEXT PRIMARY KEY,
  connection_id     TEXT NOT NULL REFERENCES calendar_connections(id) ON DELETE CASCADE,
  operation         TEXT NOT NULL CHECK (operation IN ('upsert', 'delete', 'pull')),
  local_kind        TEXT,
  local_id          TEXT,
  attempts          INTEGER NOT NULL DEFAULT 0,
  run_after         TEXT NOT NULL,
  locked_until      TEXT,
  last_error        TEXT,
  created_at        TEXT NOT NULL
);
```

Почему очередь в SQLite, а не Redis: приложение уже работает на одном процессе и SQLite WAL;
отдельная инфраструктура ради 10–20 событий в день не нужна. Воркер забирает строки с
`locked_until < now`, ставит короткий lease, а при падении процесса работа повторяется. Если
приложение когда-нибудь запустится в несколько реплик, ту же таблицу можно оставить, но воркер
должен использовать `UPDATE … WHERE locked_until < now` как атомарный захват.

## OAuth: один раз нажал — дальше без пароля

### Google Календарь

1. В Google Cloud Console создать проект, включить **Google Calendar API**.
2. Настроить OAuth consent screen. Для личного использования достаточно тестовых пользователей; для
   публичного — верификация Google, потому что `calendar.events` — чувствительный scope.
3. Создать OAuth Client ID типа **Web application**.
   Redirect URI: `https://<домен>/api/integrations/google/callback`.
4. Запросить scopes:
   * `https://www.googleapis.com/auth/calendar.events` — чтение и запись событий;
   * `https://www.googleapis.com/auth/calendar.calendarlist.readonly` — список календарей.
5. Использовать **authorization code + PKCE**, состояние (`state`) хранить в HttpOnly-cookie на
   10 минут и проверять при callback. Client secret — только на сервере, в `.env`.

### Яндекс Календарь

1. Создать приложение на `oauth.yandex.ru` («Для доступа к API или отладки»).
2. Redirect URI: `https://<домен>/api/integrations/yandex/callback`.
3. Запросить `calendar:events.read` и `calendar:events.write` (для Яндекс 360) или `calendar:all`
   для полного доступа к календарям пользователя. Для организаций набор может называться
   `calendar:read_all` / `calendar:write_all`.
4. Для личных аккаунтов, где OAuth-приложение недоступно, оставить резервный путь **CalDAV +
   пароль приложения**: `https://caldav.yandex.ru/calendars/<login>/<calendar-id>/`. Он требует
   ручного ввода пароля, поэтому это не «одна кнопка», но закрывает старые аккаунты.

### Обмен и хранение токенов

```
POST /api/integrations/google/start       → 302 на accounts.google.com (PKCE, state)
GET  /api/integrations/google/callback    → обмен code → токены, выбор календаря
GET  /api/integrations/status             → состояние без самих токенов
POST /api/integrations/:id/sync           → поставить pull в очередь
DELETE /api/integrations/:id              → отозвать токен и удалить связь
```

* Access token живёт около часа; за 5 минут до истечения воркер обновляет его refresh-токеном.
* Refresh-токен Google выдаётся только при `access_type=offline` и `prompt=consent`; при повторном
  согласии старый может быть отозван — обрабатывать `invalid_grant` как `needs_reauth`.
* Токены шифровать AES-256-GCM ключом `CALENDAR_TOKEN_KEY` (32 байта, base64 в `.env`), nonce
  хранить рядом с ciphertext. Ключ не попадает в git и в логи. Ротация ключа — перешифровать
  строки при старте.
* В браузер токены не отдаются никогда. Клиент видит только `provider`, `calendar_name`,
  `last_synced_at`, `status`.

## Как забирать события (pull)

### Google: инкрементальный `syncToken`

Первый полный проход:

```
GET https://www.googleapis.com/calendar/v3/calendars/{calendarId}/events
    ?singleEvents=false&showDeleted=true&maxResults=250
Authorization: Bearer <access_token>
```

Пройти все `nextPageToken`, сохранить `nextSyncToken` только с последней страницы. Дальше:

```
GET …/events?syncToken=<nextSyncToken>&maxResults=250
```

Google вернёт только созданные, изменённые и удалённые события. Удалённое приходит как
`status: "cancelled"` — это не «пустой ответ», а команда удалить локальную копию. При `410 Gone`
токен протух: очистить курсор и сделать полный проход заново; это штатная ветка, а не ошибка.
`singleEvents` нельзя менять между полным и инкрементальным проходом, а `timeMin`/`q` с
`syncToken` несовместимы.

### Google: мгновенные уведомления

```
POST …/calendars/{calendarId}/events/watch
{
  "id": "<uuid>",
  "type": "web_hook",
  "address": "https://<домен>/api/webhooks/google-calendar",
  "token": "<случайный секрет>"
}
```

* Канал живёт максимум 7 дней. Продлевать каждые 6 дней отдельной задачей; `channel_expires_at`
  хранить в `calendar_connections`.
* Вебхук приходит без тела события — только `X-Goog-Channel-ID`, `X-Goog-Resource-ID`,
  `X-Goog-Channel-Token`, `X-Goog-Resource-State`. Проверить токен и resource ID, ответить `200`
  за 10 секунд, а синхронизацию поставить в очередь.
* Без вебхука (локальная разработка, закрытый сервер) работает резервный опрос каждые 15 минут.
  Вебхук не обязателен для корректности, только для скорости.

### Яндекс: REST или CalDAV

Для Яндекс 360 с OAuth:

```
GET https://cloud-api.yandex.net/v1/calendar/calendars
GET https://cloud-api.yandex.net/v1/calendar/events?calendar_id=…&from=…&to=…
POST/PATCH/DELETE https://cloud-api.yandex.net/v1/calendar/events/{event_id}
Authorization: OAuth <access_token>
```

Для обычного Яндекс Календаря надёжнее CalDAV:

1. `PROPFIND` на коллекцию календаря — получить `getctag` (или `sync-token`) и список ресурсов.
2. Если `getctag` не изменился — ничего не делать.
3. Если изменился — `REPORT calendar-query` с `getetag` по каждому `.ics` или `DAV:sync-collection`.
4. Для каждого изменённого ресурса сравнить `etag`, скачать `.ics`, распарсить существующим
   `server/ics.ts`.
5. Для записи — `PUT` целого `.ics` с нашим `UID`, для удаления — `DELETE`. `If-Match` с прошлым
   `etag` защищает от перезаписи чужого изменения.

CalDAV-пароль приложения передаётся только по HTTPS и хранится так же зашифрованным, как OAuth-токен.
Универсального вебхука для потребительского Яндекса нет, поэтому опрос раз в 5 минут — нормальный
режим; `getctag` делает его дешёвым.

## Как отправлять события (push)

1. Любая мутация личного события в одной транзакции с записью в БД добавляет строку
   `calendar_sync_queue(operation='upsert')`. Это гарантирует, что при падении процесса изменение
   не потеряется.
2. Воркер берёт job, обновляет access token при необходимости и делает:
   * Google: `events.insert` (с нашим `id` для идемпотентности) или `events.patch`;
   * Яндекс 360: `POST /v1/calendar/events` или `PATCH`;
   * CalDAV: `PUT` `.ics`.
3. В ответ сохранить `remote_event_id`, `etag`, `updated`, `sequence` в `calendar_event_links`.
4. При `404`/`410` у внешнего события — создать заново (`insert`) с тем же `UID`, чтобы не
   плодить дубли.
5. При `409`/`412` (конфликт `etag`) — не перезаписывать вслепую: скачать внешнюю версию,
   сравнить `updated`, отдать конфликт в `sync_state='conflict'`. В интерфейсе предложить
   «оставить моё / взять внешнее / открыть оба».
6. Удаление: `DELETE` внешнего события или `STATUS:CANCELLED` в `.ics`. Локальную связь оставить
   как tombstone, иначе следующий pull воскресит событие.
7. `sendUpdates=none` по умолчанию: синхронизация не должна рассылать приглашения всем участникам.
   Опция «приглашать участников» — отдельный осознанный переключатель.

Для Google можно задать `id` события самим: 5–1024 символа из `[a-v0-9]`. Детерминированный ID
(`ic` + base32hex от локального `UID`) делает повторную отправку идемпотентной даже после сбоя между
запросом и сохранением ответа.

## Слияние и конфликты

* Каноническое время — UTC; часовой пояс события хранится как IANA `TZID`. Для событий «весь день»
  конец эксклюзивный, как в Google и iCalendar.
* Сравнивать не «кто новее по нашим часам», а `remote_updated_at`/`sequence` против локального
  `updated_at` на момент последней синхронизации. Если обе стороны менялись после общего предка —
  это конфликт, а не last-write-wins.
* Повторяющиеся события синхронизировать как **мастер + `RRULE`**, а не как набор развёрнутых
  копий. Исключения (`EXDATE`) и изменённые экземпляры (`RECURRENCE-ID`) хранить отдельными
  связями. Иначе при каждом изменении серии в Google мы получим десятки «новых» событий.
* Отменённые события не удалять физически сразу: хранить tombstone 30 дней, чтобы поздний pull не
  вернул их обратно.
* Классовые события: исходящая проекция только для чтения (в Google — с `transparency: transparent`
  или отдельным календарём «Interactive Calendar»), входящие изменения из внешнего календаря
  игнорируются. Личные события — двусторонние.

## Фоновая работа и отказоустойчивость

* Один интервал `setInterval` на 60 секунд: продлить каналы, обновить истекающие токены, забрать
  до N задач из очереди.
* Экспоненциальный backoff с джиттером: 1 мин → 2 → 5 → 15 → 60, максимум 10 попыток. После
  этого `status='error'` и баннер «Синхронизация остановлена».
* `401` → попытка refresh; `invalid_grant` → `needs_reauth`, письмо/уведомление человеку.
* `403 rateLimitExceeded` и `429` → уважать `Retry-After`, не долбить API.
* Каждый проход писать в журнал: `connection_id`, `direction`, `started_at`, `finished_at`,
  `pulled`, `pushed`, `failed`, `error_code`. Без тел событий и без токенов.
* Healthcheck `/api/health` может отдавать число связей в `error` и возраст последней успешной
  синхронизации; это полезнее, чем «зелёный» статус без данных.

## Интерфейс

На странице «Мой календарь» — блок «Интеграции»:

```
Google Календарь   user@gmail.com / Основной     [Синхронизировано 2 мин назад]
                   ⇅ Двусторонняя   [Синхронизировать] [Отключить]
Яндекс Календарь   Не подключён                  [Подключить]
```

* Первый экран после OAuth — выбор календаря и направления (`both` / `pull` / `push`).
* «Синхронизировать сейчас» ставит задачу и показывает прогресс; не блокирует интерфейс.
* Ошибки формулировать действием: «Доступ отозван. Подключите Google заново», а не `invalid_grant`.
* Для конфликта — отдельный диалог с двумя версиями и датами; по умолчанию ничего не перезаписывать.
* На телефоне те же действия в одну колонку, кнопки не меньше 44 px.

## Безопасность и приватность

* OAuth `state` + PKCE, проверка `redirect_uri`, никаких токенов в query string после callback.
* Шифрование токенов, запрет логировать заголовки `Authorization`, ограничение выборки по `user_id`
  на уровне SQL, как в остальном приложении.
* Вебхук — публичный endpoint: проверить `X-Goog-Channel-Token`, `X-Goog-Resource-ID`, лимит тела,
  всегда `200` на неизвестные каналы (чтобы не давать перебором угадать ID).
* SSRF: URL для CalDAV/ICS не принимается от пользователя произвольно; только известные хосты
  провайдера. Уже существующая проверка приватных адресов в `personalCalendar.ts` остаётся.
* Отключение интеграции удаляет токены и связи, но не удаляет события, созданные человеком: они
  остаются в его календаре. Повторное подключение не должно дублировать события — искать по
  `remote_uid`, а не только по `remote_event_id`.
* Экспорт персональной `.ics`-подписки продолжает работать независимо: это резервный путь.

## Порядок внедрения

| Этап | Что делаем | Критерий готовности |
| :--- | :--- | :--- |
| 1 | Миграция 19, шифрование токенов, OAuth Google/Яндекс, выбор календаря | связь создаётся и отзывается, токены не видны клиенту |
| 2 | Pull Google `syncToken` + CalDAV `getctag`, запись в `external_events` | события появляются без ручной кнопки, `410` восстанавливается |
| 3 | Push личных событий через очередь и связи | создание/правка/удаление в приложении отражаются в Google/Яндексе |
| 4 | Вебхуки Google, продление каналов, резервный опрос | изменение в Google видно меньше чем за минуту |
| 5 | Конфликты, повторяющиеся серии, UI состояния и ошибок | ничья не перезаписывается молча, серия не размножается |
| 6 | Классовые события как read-only проекция | внешний календарь не может изменить расписание группы |

## Что уже есть в коде и что придётся добавить

Уже есть:

* `server/ics.ts` — парсер `.ics`, `RRULE`, `EXDATE`, `TZID`, `STATUS:CANCELLED`;
* `server/personalCalendar.ts` — подписки, SSRF-защита, периодическое обновление;
* `server/migrations.ts` — версионированные миграции (следующая — 19);
* `personal_events`, `external_events`, `calendar_sources` и персональный ICS-фид.

Нужно добавить:

* `server/calendar/tokens.ts` — AES-GCM, refresh, отзыв;
* `server/calendar/google.ts`, `server/calendar/yandex.ts` — OAuth и REST/CalDAV-клиенты;
* `server/calendar/sync.ts` — очередь, pull/push, конфликты, вебхуки;
* `server/routes/integrations.ts` — старт/колбэк/статус/отключение;
* клиентскую карточку «Интеграции» и диалог конфликта;
* тесты: шифрование, `410`/`invalid_grant`, идемпотентная отправка, `etag`-конфликт, повторяющаяся
  серия, вебхук с неверным токеном. В CI — только mock-провайдер, без реальных секретов.

## Переменные окружения

```dotenv
CALENDAR_TOKEN_KEY=<32 байта base64>
PUBLIC_BASE_URL=https://calendar.example.com
GOOGLE_CLIENT_ID=…
GOOGLE_CLIENT_SECRET=…
YANDEX_CLIENT_ID=…
YANDEX_CLIENT_SECRET=…
```

Без `CALENDAR_TOKEN_KEY` приложение должно отказываться запускать синхронизацию, а не хранить
токены открытым текстом. Redirect URI в консолях провайдеров обязан совпадать с
`PUBLIC_BASE_URL` байт в байт, включая схему и отсутствие завершающего слэша.

## Короткий ответ «как включить»

1. Зарегистрировать OAuth-приложения Google и Яндекса, прописать redirect URI и scopes.
2. Добавить миграцию 19 и шифрование токенов.
3. Реализовать OAuth-колбэк и экран выбора календаря.
4. Сделать pull: `syncToken` для Google, `getctag` + `REPORT` для Яндекса.
5. Сделать push через транзакционную очередь и `calendar_event_links`.
6. Подписаться на Google `events.watch`, продлевать канал каждые 6 дней; для Яндекса опрашивать
   `getctag` раз в 5 минут.
7. Разрешать конфликты по `etag`/`updated`, а не молчаливой перезаписью.
8. Показать в интерфейсе одну кнопку «Подключить», статус и «Синхронизировать сейчас».

Пока этого нет, безопасный и честный сценарий — текущая `.ics`-подписка: она читает внешний
календарь и отдаёт наши события по ссылке, но не умеет писать обратно.
