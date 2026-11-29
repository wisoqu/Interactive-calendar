# Обновление сервера без потери данных

## Если `update.sh` ещё нет (первое обновление со старой версии)

Скрипт появляется в репозитории вместе с этой версией, поэтому на старой установке его ещё нет. Сделайте первое обновление вручную, обязательно с бэкапом:

```bash
cd /opt/interactive-calendar
bash backup.sh
git pull --ff-only
docker compose up -d --build
curl -fsS http://127.0.0.1:3000/api/health/db
```

Ожидаемый ответ содержит `"schema_version":4`. После этого в каталоге появится `update.sh`, и все следующие обновления — одна команда из раздела ниже. Если каталог установки не является git-репозиторием, используйте `install.sh --yes`, предварительно сделав бэкап.

## Коротко

Обновление существующей установки, где `update.sh` уже есть, — одна команда:

```bash
bash /opt/interactive-calendar/update.sh
```

Скрипт сам:

1. создаёт согласованный бэкап `data/` и `.env` (через `backup.sh`);
2. делает `git pull --ff-only` текущей ветки;
3. пересобирает и перезапускает контейнер (`docker compose up -d --build`);
4. ждёт `/api/health/db` до 120 секунд;
5. печатает версию схемы БД и путь к бэкапу.

Если бэкап не создался — обновление останавливается до изменения кода. Если сборка/запуск не удались — данные не удаляются, в выводе остаются логи и команды отката.

## Как это устроено

Раньше схема поддерживалась вручную: `CREATE TABLE IF NOT EXISTS` плюс несколько `ALTER TABLE` в `try/catch`. Для новых таблиц этого хватало, но не было истории применённых изменений. Теперь в `server/migrations.ts` есть упорядоченный список миграций, а в SQLite — таблица:

```sql
CREATE TABLE schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
```

Миграции выполняются автоматически при старте приложения, каждая — в транзакции. Повторный запуск не применяет их заново.

Текущие версии:

| Версия | Что добавляет |
| :--- | :--- |
| 1 | Базовая схема (пользователи, группы, участники, события, сессии, коды сброса) |
| 2 | `users.avatar_version` |
| 3 | `classrooms.chat_enabled`, `messages`, `chat_read_state` |

Проверить применённую версию можно через healthcheck:

```bash
curl -s http://127.0.0.1:3000/api/health/db
# {"status":"healthy","database":"sqlite","connection":"ok","schema_version":4}
```

## Режим регистрации (необязательно)

После обновления можно закрыть свободную регистрацию, не трогая существующих пользователей. В `.env`:

```bash
# open (по умолчанию) | invite | closed
REGISTRATION_MODE=invite
# общий код приглашения; задайте длинную случайную строку
REGISTRATION_INVITE_CODE=change-me-to-a-long-random-value
```

Затем:

```bash
docker compose up -d --force-recreate
```

* `open` — регистрация как раньше;
* `invite` — при регистрации требуется `REGISTRATION_INVITE_CODE`; без настроенного кода регистрация возвращает `403 REGISTRATION_CLOSED`;
* `closed` — новые аккаунты запрещены, вход существующих работает.

Неизвестное значение `REGISTRATION_MODE` трактуется как `closed`, чтобы опечатка не оставила сервер открытым. Это общий код на всю установку; персональные инвайты потребуют отдельной админ-панели.

## Почему данные не теряются

* SQLite лежит в `./data/calendar_db.sqlite`, а `docker-compose.yml` монтирует **каталог** `./data` в `/app/data`. `git pull` и пересборка образа этот каталог не трогают.
* Аватарки хранятся в `./data/avatars/` — том же постоянном каталоге, поэтому попадают в `backup.sh`.
* Миграции только добавляют таблицы/колонки/индексы. В них нет `DROP TABLE`, `DELETE FROM` или перезаписи пользовательских данных.
* `backup.sh` перед обновлением останавливает контейнер, чтобы WAL-файлы SQLite были согласованы, и складывает `data/` + `.env` в архив.

## Ручной вариант (если `update.sh` недоступен)

```bash
cd /opt/interactive-calendar
bash backup.sh
git pull --ff-only
docker compose up -d --build
curl -fsS http://127.0.0.1:3000/api/health/db
```

Если `curl` показывает `"schema_version":4` — приложение стартовало и миграции применились. Если нет — смотрите:

```bash
docker compose logs --tail=120
```

## Откат

Код:

```bash
cd /opt/interactive-calendar
git log --oneline -5
git checkout <предыдущий-коммит>
docker compose up -d --build
```

Данные:

```bash
cd /opt/interactive-calendar
tar xzf ~/calendar-backup-update-YYYY-MM-DD_HHMMSS.tgz -C /opt/interactive-calendar
docker compose up -d
```

Внимание: не используйте `docker compose down -v`, `git clean -fdx` и не распаковывайте старый архив поверх более новой базы без необходимости — это может удалить `data/`.

## Если сервер тормозит и CPU около 100%

Сначала посмотрите, кто именно ест CPU:

```bash
ps -eo pid,ppid,pcpu,pmem,etime,comm,args --sort=-pcpu | head -20
systemctl status apt-daily.service apt-daily-upgrade.service unattended-upgrades
docker stats --no-stream
curl -fsS http://127.0.0.1:3000/api/health/db
```

Если сверху `apt-check`, `apt.systemd.daily install` или `unattended-upgrade`, а `node`/`docker` почти не нагружены — это **системное обновление Ubuntu/Debian**, а не приложение. Оно может занимать единственное ядро VPS десятки минут, особенно сразу после установки или перезагрузки.

Что делать:

1. Не убивайте `apt`, `dpkg` и `unattended-upgrade` через `kill -9`: можно оставить пакеты в сломанном состоянии.
2. Дождитесь завершения и проверьте:
   ```bash
   pgrep -af 'apt|dpkg|unattended'
   ```
3. Если процесс завис и сервер не отвечает, перезагрузите VPS. После загрузки при необходимости:
   ```bash
   sudo dpkg --configure -a
   sudo apt-get -f install
   ```
4. Убедитесь, что приложение тут ни при чём:
   ```bash
   docker stats --no-stream
   docker compose logs --tail=100
   ```
   `update.sh` не вызывает `apt-get` и не запускает обновление пакетов; он только делает бэкап, `git pull`, Docker rebuild и healthcheck.

## Что делать со старой установкой

Ничего вручную запускать не нужно. При первом старте новой версии:

1. `schema_migrations` создастся автоматически;
2. миграция 1 отметит существующую базовую схему;
3. миграции 2 и 3 добавят аватарки и чат;
4. старые пользователи, группы, события и роли останутся на месте.

Если на сервере старая версия была установлена не через git (каталог без `.git`), `update.sh` остановится. В этом случае обновляйте через `install.sh --yes` или переустановите код, предварительно сделав бэкап.
