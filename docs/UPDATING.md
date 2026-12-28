# Обновление сервера без потери данных

> [Оглавление документации](README.md) · [README проекта](../README.md) · [Обновление сервера](UPDATING.md)

Актуально для текущей схемы БД — **версия 22**. Штатный способ обновления — `update.sh`; `install.sh` нужен для первичной установки и изменения инфраструктуры, а не для плановых обновлений кода.

## Коротко

```bash
sudo bash /opt/interactive-calendar/update.sh
```

Скрипт сам:

1. создаёт согласованный бэкап `data/` и `.env` через `backup.sh` (контейнер на пару секунд останавливается, WAL сбрасывается на диск);
2. делает `git fetch --prune` и `git pull --ff-only` текущей ветки;
3. спрашивает, настроить ли Telegram-бота, если он ещё не настроен (без терминала или при `CALENDAR_SKIP_TELEGRAM=1` вопрос пропускается, бот остаётся выключенным);
4. пересобирает и перезапускает контейнер (`docker compose up -d --build`);
5. ждёт `/api/health/db` до 120 секунд;
6. печатает применённую версию схемы, путь к бэкапу и готовые команды отката кода и данных;
7. если указан флаг `--upgrade-nginx`, обновляет системный Nginx (см. ниже).

Требования к установке:

* каталог является git-репозиторием (есть `.git`);
* в нём есть `docker-compose.yml` и `.env`;
* нет незакоммиченных изменений отслеживаемых файлов (`git status --porcelain --untracked-files=no` пуст);
* доступен Docker Compose (`docker compose` или `docker-compose`).

Если бэкап не создался, обновление останавливается **до** изменения кода. Если не удались сборка или healthcheck, данные не удаляются, а в выводе остаются логи и команды отката.

## Обновление зависимостей и Nginx

Приложение собирается в контейнере, поэтому обновление npm-пакетов и Node
приезжает вместе с кодом: `update.sh` пересобирает образ из нового
`package-lock.json` и `Dockerfile`. Ничего вручную на хосте делать не нужно.

Другое дело — системный Nginx: он живёт на хосте и на Ubuntu 22.04 остаётся
версией 1.18 (2020 год). Обновление вынесено в отдельный скрипт, потому что это
операция уровня ОС, а не приложения.

```bash
cd /opt/interactive-calendar

# 1. Что сейчас и что будет (ничего не меняет)
sudo bash scripts/nginx-upgrade.sh

# 2. Обновить: бэкап /etc/nginx, репозиторий nginx.org, проверка и откат
sudo bash scripts/nginx-upgrade.sh --apply

# Либо вместе с обычным обновлением приложения:
sudo bash update.sh --upgrade-nginx
```

Первое обновление после выхода этой возможности делается в два шага: флаг
`--upgrade-nginx` умеет только новый `update.sh`, который лежит в репозитории,
а не на диске. Если при запуске со флагом скрипт ответил «Каталог не найден:
--upgrade-nginx», значит ваша копия ещё старая — выполните по порядку:

```bash
cd /opt/interactive-calendar
sudo bash update.sh                         # подтянет новый код (без Nginx)
sudo bash scripts/nginx-upgrade.sh --apply  # обновит системный Nginx
```

Дальше уже достаточно одной команды `sudo bash update.sh --upgrade-nginx`.

`update.sh` меняет файлы, созданные установщиком от root, и управляет Docker,
поэтому работает от root. Если запустить его из обычного аккаунта без `sudo`,
он сам перезапустится через sudo и напечатает об этом строку — но лучше сразу
писать `sudo bash update.sh`.

Если скрипт отвечает «Nginx не установлен — обновлять нечего», значит
установка сделана в режиме прямого HTTP (`--no-ssl --port 80`): сайт отдаёт
сам контейнер, Nginx на хосте нет. Обновлять нечего, и это не ошибка. Переезд
на Nginx с HTTPS описан в `docs/deployment.md`, раздел «Moving a port-80
installation to Nginx and HTTPS».

Скрипт печатает путь к бэкапу `/etc/nginx.backup-<время>`; откат конфигурации —
`sudo cp -a <бэкап> /etc/nginx && sudo nginx -t && sudo systemctl reload nginx`.
Если после установки пакета конфигурация перестаёт проходить `nginx -t`,
скрипт сам возвращает бэкап и пробует вернуть пакет дистрибутива, а приложение
при этом продолжает работать.

Текущие версии рантайма и пакетов, причины выбора и порядок будущих обновлений
описаны в [dependencies.md](dependencies.md).

## Проверка после обновления

```bash
curl -fsS http://127.0.0.1:3000/api/health/db
# {"status":"healthy","database":"sqlite","connection":"ok","schema_version":22}

cd /opt/interactive-calendar
docker compose ps
docker compose logs --tail=120
```

Если сайт опубликован не на стандартном `3000` (например, `--port 80`),
замените порт в `curl` на значение `PUBLIC_PORT` из `.env`:

```bash
curl -fsS "http://127.0.0.1:$(sed -n 's/^PUBLIC_PORT=//p' /opt/interactive-calendar/.env)/api/health/db"
```

Признаки успешного обновления:

* контейнер в состоянии `healthy`;
* `schema_version` равен **22**;
* в логах нет `SQLITE_ERROR`, `Migration failed` или циклических перезапусков;
* существующие пользователи входят, группы и события на месте, история чата и личных сообщений доступна;
* вкладка «Хранилище» открывается и позволяет создать карточку; у старых групп она пустая.

Версия схемы ниже 22 означает, что контейнер работает на старом образе или миграция не выполнилась. Проверьте, что `git log -1` показывает новый коммит, и пересоберите: `docker compose up -d --build`.

## Первое обновление со старой версии

На установке, где `update.sh` ещё нет, обновитесь вручную — обязательно с бэкапом:

```bash
cd /opt/interactive-calendar
bash backup.sh
git pull --ff-only
docker compose up -d --build
curl -fsS http://127.0.0.1:3000/api/health/db
```

Ожидаемый ответ содержит `"schema_version": 19`. После этого `update.sh` появится в каталоге, и все следующие обновления — одна команда.

Если в старой установке нет и `backup.sh`, сделайте архив вручную:

```bash
cd /opt/interactive-calendar
docker compose stop
tar czf ~/calendar-backup-update-$(date +%F_%H%M%S).tgz data .env
docker compose start
```

## `install.sh` и не-git установки

`update.sh` откажется работать, если каталог не является git-репозиторием:

> `… не является git-репозиторием. Обновляйте такую установку через git или переустановите её.`

Варианты:

1. **Предпочтительно** — переустановить код из git в тот же каталог, сохранив `data/` и `.env`.
2. **Если это невозможно** — использовать `install.sh --yes`, но только после ручного бэкапа.

```bash
cd /opt/interactive-calendar
bash backup.sh
bash install.sh --yes
```

Почему `install.sh --yes` не является штатным обновлением:

* он **не делает бэкап** автоматически (в отличие от `update.sh`);
* повторно проходит шаги установки, включая Nginx/HTTPS, и может заново трогать конфигурацию веб-сервера;
* рассчитан на первичную настройку сервера, а не на частые обновления кода.

Использовать установщик для обновления кода имеет смысл только когда менялись `install.sh`, настройки Nginx, `BIND_HOST`/`TRUST_PROXY` или состав переменных `.env`. В этом случае он аккуратно переносит существующие HTTPS-настройки. Существующий `.env` без `--reconfigure-env` не перезаписывается.

## Что меняется в схеме БД

Схема поддерживается версионированными миграциями в `server/migrations.ts`. История хранится в таблице:

```sql
CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
```

Миграции выполняются автоматически при старте приложения, каждая — в транзакции. Повторный запуск не применяет их заново.

| Версия | Что добавляет |
| :--- | :--- |
| 1 | Базовая схема: `users`, `classrooms`, `members`, `events`, `sessions`, `reset_codes` |
| 2 | `users.avatar_version` для сброса кеша аватарок |
| 3 | `classrooms.chat_enabled`, `messages`, `chat_read_state` |
| 4 | `direct_messages`, `direct_message_read_state` — личные сообщения |
| 5 | `direct_message_preferences` (mute/block), `class_chat_mutes` (мьюты в общем чате) |
| 6 | `events.color` — цвет события (`zinc`, `blue`, `emerald`, `amber`, `rose`, `violet`), по умолчанию `zinc` |
| 7 | `users.display_name` — отображаемое имя, отдельное от логина; существующие аккаунты получают значение `username` |
| 8 | `users.last_seen_at`, `classrooms.members_can_create_events`, `class_message_reactions`, `direct_message_reactions`, `push_subscriptions`, `app_settings` — реакции, прочтения, присутствие и Web Push |
| 9 | `events.event_type`, `events.audience`, `events.sequence`, `events.reminder_minutes`, `events.reminder_channels`, таблицы `event_recipients`, `event_rsvps`, `event_reminder_deliveries`, `event_cancellations`, `calendar_feed_tokens` — типы событий, подгруппы, RSVP, напоминания и ICS-подписка |
| 10 | `class_board_items` — общее хранилище группы: карточки `note`/`date`/`event`, дата `YYYY-MM-DD`, цвет, закрепление, координаты `x`/`y` и слой `z`, каскадное удаление вместе с группой |
| 11 | `users.bio`, `users.birth_date`, `users.onboarding_completed_at`, `user_key_dates`, `class_schedule_images` и колонки изображений в `messages` — профиль, ключевые даты, фото чата и расписания |
| 12 | `users.birthday_visible` (по умолчанию `1`) и `birthday_notifications` — видимость дня рождения и идемпотентный журнал доставки push/email-уведомлений |
| 13 | `users.telegram_username` — необязательный ник Telegram для будущего бота |
| 14 | `classroom_bans` — чёрный список группы, независимый от `members` |
| 15 | `personal_events`, `calendar_item_state`, `calendar_sources`, `external_events`, `personal_reminder_deliveries` — личный календарь: собственные события человека, личные пометки (скрыть/важное/заметка), подписки на внешние ICS-календари, их occurrences и журнал личных напоминаний |

Версии 8–15 только добавляют таблицы, колонки и индексы; сообщения, события и настройки групп сохраняются. Дни рождения не материализуются в события: сервер вычисляет их из профиля, а ICS-подписка отдаёт одно ежегодное правило `RRULE:FREQ=YEARLY`. Существующие события получают тип `general`, адресатов `class`, `sequence = 0` и выключенные напоминания. VAPID-ключи при первом запуске генерируются в `app_settings`, если не заданы в `.env`; при восстановлении базы из бэкапа они сохраняются, при полном сбросе — создаются заново (старые push-подписки после этого нужно включить повторно).

Версия 10 создаёт пустую таблицу `class_board_items` и индексы по группе/слою; существующие группы просто получают пустое хранилище. Версия 9 не переписывает существующие события: тип становится `general`, адресаты — `class`, напоминания выключены, а ICS-токены создаются только по запросу пользователя. Версия 6 добавляет только колонку с значением по умолчанию: существующие события автоматически получают `zinc`, названия, время и описания не переписываются. Версия 7 добавляет `display_name` с тем же значением, что и текущий логин, поэтому после обновления никто не «теряет» имя; логин при этом не меняется. Откат кода на предыдущий коммит не требует отката базы — старое приложение просто не читает новые колонки. Полный откат данных нужен только при повреждении файла БД.

## Почему данные не теряются

* SQLite лежит в `./data/calendar_db.sqlite`, а `docker-compose.yml` монтирует **каталог** `./data` в `/app/data`. `git pull` и пересборка образа этот каталог не трогают.
* Аватарки хранятся в `./data/avatars/` — том же постоянном каталоге, поэтому попадают в `backup.sh`.
* Миграции только добавляют таблицы, колонки и индексы. В них нет `DROP TABLE`, `DELETE FROM` или перезаписи пользовательских данных.
* `backup.sh` перед обновлением останавливает контейнер, чтобы WAL-файлы SQLite были согласованы, и складывает `data/` + `.env` в архив с правами `600`.
* `update.sh` не запускает `apt`, не удаляет образы и не выполняет `git clean`.

## Ручной вариант

Если `update.sh` недоступен или нужно выполнить шаги по отдельности:

```bash
cd /opt/interactive-calendar
bash backup.sh
git fetch --prune
git pull --ff-only
docker compose up -d --build

# ждать до 120 секунд
curl -fsS http://127.0.0.1:3000/api/health/db
```

Если `curl` показывает `"schema_version": 19`, приложение стартовало и миграции применились. Если нет:

```bash
docker compose ps
docker compose logs --tail=120
df -h
```

### Если фотографии в чате или расписании не загружаются

Начиная со схемы v11 приложение принимает фото до 2 МБ (чат) и 3 МБ (расписание) в JSON. Старый конфиг Nginx с `client_max_body_size 1M` отклонит такой запрос ещё до приложения. Проверьте и поднимите лимит:

```bash
grep client_max_body_size /etc/nginx/sites-available/interactive-calendar
sudo sed -i 's/client_max_body_size .*/client_max_body_size 8M;/' /etc/nginx/sites-available/interactive-calendar
sudo nginx -t && sudo systemctl reload nginx
```

`update.sh` предупреждает об этом автоматически. Новые установки получают `8M` сразу.

## Откат

Код:

```bash
cd /opt/interactive-calendar
git log --oneline -5
git checkout <предыдущий-коммит>
docker compose up -d --build
curl -fsS http://127.0.0.1:3000/api/health/db
```

Данные (только если база повреждена или нужен полный возврат состояния):

```bash
cd /opt/interactive-calendar
docker compose stop
tar xzf ~/calendar-backup-update-YYYY-MM-DD_HHMMSS.tgz -C /opt/interactive-calendar
docker compose up -d
```

Архив, созданный `update.sh`, называется `~/calendar-backup-update-<дата>_<время>.tgz`; путь всегда печатается в начале и в конце обновления. После распаковки старого архива поверх более новой базы версия схемы откатится вместе с данными — это допустимо только осознанно.

## Диагностика

| Симптом | Что проверить |
| :--- | :--- |
| `В репозитории есть локальные изменения` | `git status`; закоммитьте или уберите правки. `update.sh` не делает `stash` специально, чтобы не потерять их |
| `не является git-репозиторием` | Каталог установлен без `.git`; см. раздел про `install.sh` и не-git установки |
| `Резервная копия не создана` | Свободное место `df -h`, права на `data/`, `docker compose stop` не завис |
| Контейнер не поднялся за 120 секунд | `docker compose logs --tail=200`; чаще всего нехватка ОЗУ при сборке или занятый порт |
| `schema_version` остался прежним | `git log -1`; образ не пересобрался — повторите `docker compose up -d --build` |
| `502 Bad Gateway` после обновления | `docker compose ps`; `BIND_HOST=127.0.0.1`, `TRUST_PROXY=1`, `proxy_pass` в Nginx |
| Письма о сбросе пароля не приходят | SMTP-переменные в `.env` не меняются при обновлении; проверьте `[SMTP ERROR]` в логах |
| CPU около 100%, сверху `apt-check`/`unattended-upgrade` | Это системное обновление Ubuntu/Debian, а не приложение. `update.sh` сам apt не запускает |

Если сервер тормозит, сначала посмотрите, кто именно ест CPU:

```bash
ps -eo pid,ppid,pcpu,pmem,etime,comm,args --sort=-pcpu | head -20
systemctl status apt-daily.service apt-daily-upgrade.service unattended-upgrades
docker stats --no-stream
curl -fsS http://127.0.0.1:3000/api/health/db
```

Не убивайте `apt`, `dpkg` и `unattended-upgrade` через `kill -9`: можно оставить пакеты в сломанном состоянии. Дождитесь завершения, при зависании перезагрузите VPS, затем при необходимости выполните `sudo dpkg --configure -a && sudo apt-get -f install`.

## Чего не делать

* `docker compose down -v` — удалит volume с базой.
* `rm -rf data/` — удалит SQLite и аватарки.
* `git clean -fdx` — удалит игнорируемый каталог `data/`.
* Распаковывать старый архив поверх более новой базы без необходимости.
* Считать `install.sh --yes` заменой `update.sh` для регулярных обновлений.
* Запускать обновление при незакоммиченных локальных правках: `git pull --ff-only` остановится, а `install.sh` может повести себя иначе.
