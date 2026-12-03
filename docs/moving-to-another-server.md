# Перенос приложения на другой сервер

> [Оглавление документации](README.md) · [Обновление сервера](UPDATING.md) · [Развёртывание](deployment.md)

Перенос — это **остановка, согласованный архив, распаковка на новом сервере**. Копировать один файл
`data/calendar_db.sqlite` на работающем контейнере нельзя: рядом лежат `-wal` и `-shm`, и без остановки
архив может не содержать последних записей.

## 0. Что должно совпасть

* Домен и HTTPS: при смене домена умирают cookie-сессии, Web Push-подписки и старые ICS-ссылки.
* Переменные `.env`: `APP_SECRET`, `VAPID_*`, настройки SMTP и `TRUST_PROXY`/`BIND_HOST`.
* Версия кода: на новом сервере тот же коммит, что и на старом (`git rev-parse HEAD`).
* Каталоги `data/` **и** `data/uploads`, `data/avatars` — они входят в архив, если архивировать весь `data`.
* SQLite не любит NFS и два контейнера на одном файле. Один сервер — один контейнер.

## 1. Подготовка нового сервера

```bash
# те же шаги, что в README: docker, compose, git, /opt/interactive-calendar
cd /opt/interactive-calendar
git fetch --all && git checkout <тот же коммит>
cp .env.example .env && nano .env      # те же секреты, что на старом сервере
```

Код можно развернуть заранее: до переноса данных приложение просто создаст пустую базу в `data/`.
Затем её нужно будет заменить архивом.

## 2. Согласованный архив на старом сервере

```bash
cd /opt/interactive-calendar
docker compose stop
tar czf /root/calendar-move-$(date +%F_%H%M).tgz data .env
chmod 600 /root/calendar-move-*.tgz
sha256sum /root/calendar-move-*.tgz
gpg -c /root/calendar-move-*.tgz            # пароль передайте отдельным каналом
```

`docker compose stop` сбрасывает WAL на диск. Не используйте `cp data/calendar_db.sqlite` и не запускайте
`docker compose down -v`.

## 3. Перенос

```bash
scp /root/calendar-move-*.tgz.gpg root@new-server:/root/
# на новом сервере
gpg -d /root/calendar-move-*.tgz.gpg > /root/calendar-move.tgz
sha256sum /root/calendar-move.tgz            # сверить с выводом на старом сервере
tar xzf /root/calendar-move.tgz -C /opt/interactive-calendar
chmod 600 /opt/interactive-calendar/.env
docker compose up -d --build
```

## 4. Проверки

```bash
curl -fsS http://127.0.0.1:3000/api/health/db
# {"status":"healthy","database":"sqlite","connection":"ok","schema_version":17}

sqlite3 /opt/interactive-calendar/data/calendar_db.sqlite 'PRAGMA integrity_check;'
# ok

docker compose logs --tail=100
```

Дальше — по списку:

1. вход существующим аккаунтом (сессии переживают перенос, если домен и `APP_SECRET` те же);
2. аватарки и фото в чате открываются (значит, `uploads/` и `avatars/` на месте);
3. группа открывается, события и чат на месте;
4. личный календарь показывает события, свои события и подписки;
5. тестовая push-подписка приходит;
6. `/ics/<secret>.ics` открывается в браузере.

## 5. Переключение домена

* Уменьшите DNS TTL до **300** секунд за сутки до переезда.
* За Nginx задайте `BIND_HOST=127.0.0.1` и `TRUST_PROXY=1`, иначе cookie `Secure` и rate limit по IP
  будут работать неправильно.
* Сертификат выпустите на новом сервере до переключения DNS (HTTP-01 требует, чтобы домен уже смотрел
  на него; используйте DNS-01 или временный самоподписанный для проверки).
* После переключения старый сервер держите **1–2 недели** остановленным как точку откатa.

## 6. Откат

```bash
# на новом сервере
docker compose stop
cd /opt/interactive-calendar && git checkout <предыдущий коммит>
docker compose up -d --build
```

Если повреждён сам файл базы — разверните архив из шага 2 на любой из серверов. Миграции только
добавляют таблицы и колонки, поэтому код предыдущей версии читает базу новой версии без отката схемы.
