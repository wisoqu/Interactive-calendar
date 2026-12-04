# Проверка отчёта об уязвимостях и мелкие исправления — 04.12.2026

> [Оглавление документации](README.md) · [Модель безопасности](security.md) · [README проекта](../README.md)

## 1. Что было на входе

Присланный отчёт `wisoqu-security-audit-2026-12-04.md` описывает **другой проект** —
`wisoqu/Beta-schedule-version` (`https://wisoqu.duckdns.org/`, коммит `99cba70`).
В отчёте он сравнивается с этим репозиторием (`soqu.duckdns.org`, Interactive Calendar
v17). Поэтому HIGH/ MEDIUM-находки про `scryptSync`, `sessionStorage`, HSTS/CSP и
`X-Forwarded-Host` относятся к бета-прототипу, а не к текущему коду: в
Interactive Calendar эти механизмы уже реализованы и покрыты тестами.

В этом репозитории (ветка `arena/94f911c1-interactive-calendar`, база `2097e33`)
проверены все пункты отчёта, применимые к v17, и закрыты остававшиеся мелкие
замечания. Регистрация не закрывалась, `REGISTRATION_MODE` и бизнес-логика не
менялись.

## 2. Сверка отчёта с текущим кодом

| Пункт отчёта | Статус в Interactive Calendar | Действие |
| :--- | :--- | :--- |
| HIGH-1: нет HSTS, CSP, `X-Frame-Options`, `Permissions-Policy`, COOP/CORP | Уже есть в `server/middleware.ts` (HSTS только по HTTPS, CSP `script-src 'self'` в production, COOP/CORP, `nosniff`, `SAMEORIGIN`) | Проверено тестами |
| HIGH-2: синхронный `scryptSync` блокирует event loop | Используется асинхронный `PBKDF2-SHA256` 600 000 итераций; глобальные лимитеры стоят **до** `express.json` | Не требуется |
| HIGH-3: Bearer-токен в `sessionStorage` | Токен не возвращается в JSON; только `HttpOnly; SameSite=Strict` cookie, в БД — SHA-256 дайджест | Не требуется |
| MEDIUM-1: доверие `X-Forwarded-Host` | `originPolicyMiddleware` сравнивает только `Origin` с `Host` + схемой; `X-Forwarded-Host` не читается | Проверено тестами |
| MEDIUM-2: брутфорс только per-IP | Есть `IP + username` (20/15 мин), все попытки с IP (600/15 мин) и неуспешные пароли (200/15 мин) | Не требуется |
| MEDIUM-3: JSON 5 МБ + `inflate: true` | 256 КБ, `strict: true`, `inflate: false`; 6 МБ только для двух фото-маршрутов | Не требуется |
| MEDIUM-4: нет `Cache-Control: no-store` | API и `/health` получают `no-store`; `/ics` — тоже | Не требуется |
| MEDIUM-5: нет timeout'ов Node | `headersTimeout=15s`, `requestTimeout=60s`, `keepAliveTimeout=5s`, `maxHeadersCount=100` | Не требуется |
| LOW-1: неограниченный `Map` попыток | Лимитеры ограничены 20 000 ключами и чистятся | Не требуется |
| LOW-2: `/api/health/db` раскрывает `schema_version` | Остаётся публичным: используется `install.sh`, `update.sh` и Docker healthcheck | Осознанно оставлено, описано в `security.md` |
| LOW-3/L1: logout-cookie без `Secure` | `getCookieOptions` выставляет `Secure` при HTTPS | Не требуется |
| LOW-3/L2: ICS 404-oracle | Неизвестный токен и пользователь без групп отдают одинаковый `404 Not Found` | Не требуется |
| LOW-3/L3: `Server: nginx/1.24.0` на HTTP | `server_tokens off` был только в vhost, Certbot создаёт отдельный 443-блок | **Исправлено drop-in'ом в http-контексте** |
| LOW-3/L4: SPA-fallback вместо `security.txt` | `/.well-known/security.txt` не существовал | **Исправлено отдельным публичным маршрутом** |
| LOW-3/L5: `express.static` без `dotfiles: deny` | `dotfiles: deny` уже включён; есть guard для `server.cjs`, `*.map`, traversal | Проверено тестами |
| Nginx `limit_req`/`limit_conn` | В приложении есть многоуровневые лимиты, но Nginx-слоя нет | Оставлено как WAF-рекомендация; пример ниже |

## 3. Что исправлено в этом репозитории

1. **Версия Nginx на HTTP и HTTPS.** `install.sh` теперь создаёт
   `/etc/nginx/conf.d/interactive-calendar-security.conf` с `server_tokens off;`.
   Директива находится в http-контексте, поэтому наследуется и 443-блоком,
   который Certbot добавляет позже. Drop-in также ставится при повторном запуске
   уже настроенной HTTPS-установки.
2. **`security.txt`.** `GET /security.txt` и `GET /.well-known/security.txt`
   отдают RFC 9116-контакт (GitHub Security Advisories), `Expires`,
   `Preferred-Languages`; SPA-fallback больше не подменяет этот файл.
3. **Утечки в логи.** Адрес получателя больше не пишется в `[SMTP]`,
   `[SMTP NOT CONFIGURED]` и `[DEV OTP]`; OTP в dev-режиме печатается только при
   `NODE_ENV=development` и без email. Логи production больше не содержат PII
   сброса пароля.
4. **Предсказуемый `/tmp` в `update.sh`.** Healthcheck пишется в `mktemp`-файл
   (0600) и удаляется по `EXIT`-trap. Раньше фиксированный
   `/tmp/ic-update-health.json` можно было заранее подменить symlink'ом при
   запуске `update.sh` через sudo.
5. **Контейнер.** В `docker-compose.yml` добавлен
   `security_opt: ["no-new-privileges:true"]`: процесс не может получить новые
   привилегии через setuid.
6. **CI и зависимости.** У workflow явно `permissions: contents: read`;
   добавлен `.github/dependabot.yml` для npm и GitHub Actions; добавлен
   `SECURITY.md` с приватным каналом сообщений.

## 4. Проверка на утечки и целостность

Проверено:

- `npm audit` и `npm audit --omit=dev` — **0 уязвимостей**;
- в индексе git нет `.env`, SQLite, `data/`; `.env` и `data/` в `.gitignore`,
  `.dockerignore` не пускает `.env` в образ;
- regex-поиск приватных ключей, AWS/GCP/GitHub/Slack-токенов и `SMTP_PASS=...` по
  отслеживаемым файлам — совпадений нет (только шаблон `SMTP_PASS=` в
  `.env.example` и тестовые значения в installer-simulation);
- production-сборка не содержит source map серверного бандла; `server.cjs`,
  `*.map`, dotfiles и traversal-варианты отдают `404`;
- `X-Powered-By` отключён; `Server: nginx/<version>` больше не раскрывается новым
  drop-in'ом (на уже установленном сервере нужен повторный `install.sh` или
  ручное применение drop-in);
- пароли, session-токены и OTP не логируются в production; ICS-токен остаётся
  bearer-секретом в URL, поэтому Nginx access log для `/ics/` стоит отключить
  отдельно (остаточный риск);
- `git diff --check` — без ошибок; TypeScript, тесты, installer-simulation и
  production-сборка — зелёные.

## 5. Тесты

| Проверка | Результат |
| :--- | :--- |
| `npm run lint` / `tsc --noEmit` | 0 ошибок |
| `npm test` | **67** API/unit + **22** DOM — все PASS |
| `npm run test:install` | **94** проверки установщика — все PASS |
| `npm run build` | Vite + esbuild, exit 0 |
| `npm run check` | все стадии зелёные |
| CI | TypeScript/tests/installer + Docker smoke — PASS |

Добавлены проверки: `security.txt`-маршруты (оба URL, `Contact`, `Expires`,
`text/plain`, cache), `server_tokens` drop-in для свежей и существующей
HTTPS-установки, `no-new-privileges` в Compose, `mktemp` в `update.sh`.

## 6. Остаточные риски

1. **Бета-репозиторий не изменялся.** Аудит описывает `Beta-schedule-version`;
   в текущем workspace доступен `Interactive-calendar`. Чтобы закрыть HIGH-1/2/3
   именно в бете, нужен отдельный checkout/PR в `wisoqu/Beta-schedule-version`;
   здесь перенесены только применимые к v17 остаточные исправления.
2. **Nginx `limit_req`/`limit_conn`.** Не включены автоматически, потому что
   синтаксис Nginx в песочнице не проверяется (нет `nginx -t`/Docker). Для
   публичного сервера рекомендуется добавить перед приложением:

   ```nginx
   # /etc/nginx/conf.d/interactive-calendar-rate.conf (http context)
   limit_req_zone $binary_remote_addr zone=ic_auth:10m rate=120r/m;
   limit_conn_zone $binary_remote_addr zone=ic_conn:10m;
   limit_req_status 429;
   limit_conn_status 429;
   ```

   и в `server {}`:

   ```nginx
   limit_conn ic_conn 200;

   location ~ ^/(?:api/)?auth/(?:login|register|password-reset/(?:request|confirm))/?$ {
       limit_req zone=ic_auth burst=40 nodelay;
       proxy_pass http://127.0.0.1:3000;
       proxy_set_header Host $http_host;
       proxy_set_header X-Real-IP $remote_addr;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
       proxy_set_header X-Forwarded-Proto $scheme;
   }
   ```

   Значения подобраны под школьный NAT; после правки обязательно
   `sudo nginx -t && sudo systemctl reload nginx`. Внешний WAF/CDN всё равно
   предпочтителен против ботнета.
3. **`/api/health/db`** отдаёт `schema_version` — оставлено для install/update и
   healthcheck; риск только fingerprinting.
4. **Бэкапы** содержат `.env` с SMTP-паролем; архив `600`, но при выносе с
   сервера его нужно шифровать (`age`/`gpg`).
5. **Регистрация открыта** по явному требованию; `REGISTRATION_MODE` не
   менялся.

## 7. Как перепроверить

```bash
cd /home/user/Interactive-calendar
npm run check

curl -fsS http://127.0.0.1:3000/security.txt
curl -fsS http://127.0.0.1:3000/.well-known/security.txt
curl -sI http://127.0.0.1:3000/api/health | grep -iE 'x-frame|content-security|cache-control'
sudo nginx -T | grep -i server_tokens

docker compose config | grep -A2 no-new-privileges
grep -n 'mktemp' update.sh
```

На реальном сервере после обновления кода повторно запустите `install.sh`
(или примените drop-in вручную), чтобы `server_tokens off` появился в
http-контексте; затем проверьте `curl -sI https://<домен>/`.
