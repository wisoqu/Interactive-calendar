# Security Model & Audit — Interactive Calendar

> [Оглавление документации](README.md) · [README проекта](../README.md) · [API](api.md) · [Развёртывание](deployment.md)

Документ фиксирует модель безопасности приложения и результат аудита от 28 ноября 2026 года по отчёту внешнего тестирования `soqu.duckdns.org`. Схема БД при тех изменениях не менялась (v7); текущая версия — **v14** (реакции, прочтения, присутствие, Web Push, типы событий, адресные подгруппы, напоминания, ICS-подписка, общее хранилище, профиль, ключевые даты, фотографии с истечением срока, видимость дня рождения с журналом доставки, ник Telegram и чёрный список группы), миграция применяется автоматически при старте.

## 1. Что проверено и изменено

| Область | Решение в коде | Как проверить |
| :--- | :--- | :--- |
| **CORS / Origin** | API принципиально same-origin. Заголовок `Access-Control-Allow-Origin` не выдаётся никогда. Любой `/api/*`, `/auth/*`, `/classrooms/*`, `/dm/*`, `/health*` с чужим `Origin` получает `403 CORS_REJECTED`, включая GET и preflight `OPTIONS`. Same-origin `OPTIONS` → `204` с `Allow`, но без CORS-разрешений. | `curl -i -X OPTIONS -H 'Origin: https://evil.example' http://127.0.0.1:3000/api/auth/me` |
| **CSRF** | `Origin` проверяется на каждом API-запросе; при его отсутствии для `POST/PATCH/PUT/DELETE` проверяется `Referer` (`403 CSRF_REJECTED`). Раньше `X-Forwarded-Host` принимался без проверки — теперь источником истины служит только `Host` + схема соединения. | Тест «Same-origin policy…» в `tests/verify.ts` |
| **Сессионная cookie** | `HttpOnly; SameSite=Strict; Path=/`, `Secure` при HTTPS (напрямую или через доверенный `TRUST_PROXY=1`). Срок жизни 7 дней, в `sessions` хранится только `sha256$…` дайджест токена, а не сам cookie; logout/смена пароля/сброс пароля отзывают сессии. | `curl -i -X POST …/api/auth/login` |
| **Брутфорс и credential stuffing** | Три независимых окна на 15 минут: `IP + username` — 20 попыток; все попытки с IP — 600; неуспешные пароли с IP — 200. После исчерпания бюджета ошибок IP получает `429 RATE_LIMITED` с `Retry-After`, но **только за неверные пароли**: правильный пароль по-прежнему проходит, чтобы одна школа за общим NAT не блокировала всех. | Тест «Sliding-window rate limiter…» |
| **Перечисление логинов** | Для несуществующего пользователя выполняется PBKDF2-проверка по фиктивному хешу, поэтому задержка ответа не отличается от неверного пароля существующего аккаунта. Текст ошибки единый. | `tests/verify.ts`, ручной замер |
| **Валидация входных данных** | Явные allowlist-поля, `400 UNKNOWN_FIELD` для лишних ключей, строгий JSON (`strict: true`), ограничение тела 256 КБ; все значения уходят в SQLite только через prepared statements. | `npm test` |
| **Удаление аккаунта** | Самоудаление доступно только владельцу сессии: `DELETE /api/auth/me` требует текущий пароль (PBKDF2-проверка), удаляет строку `users` одной транзакцией и полагается на `ON DELETE CASCADE` для профиля, сессий, участия, сообщений, реакций и подписок. Группы, где пользователь владелец, удаляются вместе с ним. Файлы аватара и загруженные фото стираются с диска best-effort, cookie сессии очищается, старые учётные данные больше не проходят вход. | Тест «Account deletion…» в `tests/verify.ts` |
| **IDOR / приватность** | Аватар доступен только владельцу и пользователям, состоящим с ним в одной группе. Чужой/несуществующий `user_id` одинаково возвращает `404 AVATAR_NOT_FOUND`. Группы, события, чат и ЛС проверяют членство/роль на сервере. | Тест «Avatar upload…» |
| **Публичная ICS-подписка** | Ссылка `/ics/:token.ics` — это bearer-секрет из 24 случайных байт (`base64url`), привязанный к одному пользователю. Неизвестный токен и пользователь без групп дают одинаковый `404`; ответ `Cache-Control: no-store`; ссылку можно обновить или удалить, старый токен сразу перестаёт работать. В фид попадают только события групп пользователя и адресованные ему подгруппы. | Тест «ICS feed keeps stable UIDs…» |
| **Утечка исходников** | Production-сервер отдаёт только `dist`: `server.cjs`, `server.cjs.map`, любые `*.map`, dotfiles, `config.json`/`package.json`/Docker-файлы и traversal-варианты (`/assets/../server.cjs`, `%2e%2e`) возвращают `404`. Node-бандл теперь собирается без source map. | `curl -i http://127.0.0.1:3000/server.cjs` |
| **DDoS / размер запроса** | Express JSON — 256 КБ; Node — `headersTimeout` 15 с, `requestTimeout` 60 с, не более 100 заголовков; Nginx в `install.sh` — `client_max_body_size 8M`, таймауты тела/заголовков 15 с. Rate-limit-хранилища ограничены 20 000 ключами и периодически чистятся. | `tests/install-sim.sh`, `tests/verify.ts` |
| **Заголовки** | `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-origin`, `X-Permitted-Cross-Domain-Policies: none`, HSTS только по HTTPS. CSP в production: `script-src 'self'`, `frame-ancestors 'self'`, `base-uri 'self'`, `object-src 'none'`, `form-action 'self'` (шрифты и стили не ограничиваются, inline-обработчиков в `index.html` нет). API-ответы — `Cache-Control: no-store`. | `curl -I …/api/health` |
| **Прокси и IP** | `TRUST_PROXY` по умолчанию **0**. `install.sh` включает `1` только для профиля с Nginx. Прямой доступ `IP:3000` больше не позволяет подменить `X-Forwarded-For` и обойти per-IP лимиты. | Тест «HSTS and Secure cookies…» |

## 2. Остаточные риски и эксплуатационные требования

1. **Распределённый ботнет.** In-memory лимиты защищают один IP и один аккаунт, но не тысячи разных IP. Для публичного сервиса нужен внешний WAF/CDN или `limit_req` на уровне Nginx; капча в приложение не встроена осознанно (лишняя зависимость и ухудшение UX для школьной сети).
2. **Счётчики сбрасываются при перезапуске контейнера.** Это приемлемо для одного инстанса; для кластера нужен Redis или аналог.
3. **Nginx/Certbot.** TLS-терминация, `client_max_body_size`, таймауты и `server_tokens off` задаются установщиком. На уже установленном сервере старый конфиг Nginx не обновится от `update.sh` — при необходимости примените конфиг из README вручную и выполните `nginx -t`.
4. **Бэкапы.** `backup.sh`/`update.sh` архивируют `data/` и `.env`, включая SMTP-пароль. Храните архивы с правами `600` и вне публичного каталога.
5. **SMTP.** Письма используются только для сброса пароля; SMTP-доступ должен быть отдельным app-password, а не основным паролем почты.

## 3. Быстрая проверка после обновления

```bash
curl -fsS http://127.0.0.1:3000/api/health/db     # schema_version: 14
curl -sI http://127.0.0.1:3000/api/health         # Cache-Control: no-store, security headers
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/server.cjs        # 404
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/server.cjs.map    # 404
curl -s -o /dev/null -w '%{http_code}\n' -X OPTIONS \
  -H 'Origin: https://evil.example' http://127.0.0.1:3000/api/auth/me             # 403
```

Полный набор: `npm run check` — TypeScript, **52** прикладных и **18** DOM-проверок фронтенда, **89** проверок установщика и production-сборка.
