#!/usr/bin/env bash
#
# Проверка install.sh без реального Docker/сервера и без обращения к GitHub.
#
# Подменяет docker, apt-get, systemctl, nginx, certbot, curl и getent заглушками,
# а исходный код берёт из временного локального git-зеркала этого репозитория.
# Проверяется, что установщик:
#   1) клонирует проект и собирает .env;
#   2) публикует приложение на 0.0.0.0:3000 без домена (TRUST_PROXY=0);
#   3) настраивает Nginx + Certbot при указанном домене и переводит BIND_HOST
#      на 127.0.0.1 с TRUST_PROXY=1;
#   4) сохраняет существующую конфигурацию при повторном запуске (update);
#   5) корректно проводит интерактивный диалог (SMTP, Telegram, домен, email) через pty;
#   6) оставляет IP-режим при отказе от домена;
#   7) сохраняет данные при бэкапе;
#   8) безопасно экранирует спецсимволы SMTP-пароля и добавляет домен к уже
#      установленному IP-инстансу;
#   9) ждёт освобождения блокировки apt и аккуратно откатывается на IP, если
#      unattended-upgrades не отпускает её;
#  10) исправляет прерванный dpkg (dpkg --configure -a) и продолжает установку.
#
# Запуск: bash tests/install-sim.sh   (или npm run test:install)
set -Eeuo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
pass=0
fail=0
trap 'if [ "$fail" -eq 0 ] && [ "${KEEP_WORK:-0}" != "1" ]; then rm -rf "$WORK"; fi' EXIT

BIN="$WORK/bin"
mkdir -p "$BIN"

check() {
  local desc="$1"
  shift
  if "$@"; then
    echo "  [PASS] $desc"
    pass=$((pass + 1))
  else
    echo "  [FAIL] $desc"
    # Аннотация видна в GitHub Actions и через API, даже если лог недоступен.
    echo "::error title=Installer simulation::${desc}"
    fail=$((fail + 1))
  fi
}

# --- Mock binaries -----------------------------------------------------------
cat > "$BIN/sudo" <<'EOF'
#!/usr/bin/env bash
exec "$@"
EOF

cat > "$BIN/docker" <<'EOF'
#!/usr/bin/env bash
echo "docker $*" >> "$SIM_LOG/docker.log"
case "$1" in
  info) exit 0 ;;
  compose)
    case "$2" in
      version) echo "Docker Compose version v2.29.0"; exit 0 ;;
      up|restart|logs|down) exit 0 ;;
    esac
    exit 0
    ;;
esac
exit 0
EOF

cat > "$BIN/apt-get" <<'EOF'
#!/usr/bin/env bash
apt_log="${APT_LOG:-$SIM_LOG/apt.log}"
echo "apt-get $*" >> "$apt_log"
# Эмуляция прерванного dpkg: установка не идёт, пока не выполнен --configure -a.
if [ "${SIM_DPKG_INTERRUPTED:-0}" = "1" ]; then
  case "$*" in
    *" install "*nginx*)
      if [ ! -f "$SIM_LOG/dpkg_configured" ]; then
        echo "E: dpkg was interrupted, you must manually run 'dpkg --configure -a' to correct the problem." >&2
        exit 100
      fi
      ;;
  esac
fi
# Эмуляция блокировки unattended-upgrades: первые N установок «nginx» падают.
fail_times="${SIM_APT_FAIL_TIMES:-0}"
if [ "$fail_times" -gt 0 ]; then
  case "$*" in
    *"${SIM_APT_FAIL_MATCH:-nginx}"*)
      count_file="${apt_log}.failures"
      count=0
      if [ -f "$count_file" ]; then count="$(cat "$count_file")"; fi
      if [ "$count" -lt "$fail_times" ]; then
        echo $((count + 1)) > "$count_file"
        echo "E: Could not get lock /var/lib/dpkg/lock-frontend. It is held by process 5061 (unattended-upgr)" >&2
        echo "E: Unable to acquire the dpkg frontend lock (/var/lib/dpkg/lock-frontend), is another process using it?" >&2
        exit 100
      fi
      ;;
  esac
fi
exit 0
EOF

cat > "$BIN/dpkg" <<'EOF'
#!/usr/bin/env bash
echo "dpkg $*" >> "$SIM_LOG/dpkg.log"
case "$*" in
  *"--configure"*) touch "$SIM_LOG/dpkg_configured"; exit 0 ;;
esac
exit 0
EOF

cat > "$BIN/systemctl" <<'EOF'
#!/usr/bin/env bash
echo "systemctl $*" >> "$SIM_LOG/systemctl.log"
exit 0
EOF

cat > "$BIN/nginx" <<'EOF'
#!/usr/bin/env bash
echo "nginx $*" >> "$SIM_LOG/nginx.log"
exit 0
EOF

cat > "$BIN/certbot" <<'EOF'
#!/usr/bin/env bash
echo "certbot $*" >> "$SIM_LOG/certbot.log"
exit 0
EOF

cat > "$BIN/ufw" <<'EOF'
#!/usr/bin/env bash
echo "ufw $*" >> "$SIM_LOG/ufw.log"
echo "Status: inactive"
exit 0
EOF

cat > "$BIN/curl" <<'EOF'
#!/usr/bin/env bash
echo "curl $*" >> "$SIM_LOG/curl.log"
for arg in "$@"; do
  case "$arg" in
    *api.ipify.org*) echo "203.0.113.10"; exit 0 ;;
    *get.docker.com*) echo "#!/bin/sh"; exit 0 ;;
    *"/api/health"*) echo '{"status":"healthy","timestamp":"2026-01-01T00:00:00.000Z"}'; exit 0 ;;
  esac
done
exit 0
EOF

cat > "$BIN/getent" <<'EOF'
#!/usr/bin/env bash
if [ "$1" = "ahostsv4" ]; then
  echo "203.0.113.10  STREAM calendar.test"
  exit 0
fi
exec /usr/bin/getent "$@" 2>/dev/null || exit 2
EOF

chmod +x "$BIN"/*
export PATH="$BIN:$PATH"

# Локальное зеркало, чтобы не зависеть от сети и тестировать именно этот коммит.
git clone --quiet --bare "$REPO_ROOT" "$WORK/source.git"
git -C "$WORK/source.git" branch --force sim-source HEAD
SIM_REPO_URL="$WORK/source.git"
SIM_REF="sim-source"

run_installer() {
  local name="$1"
  local dirs_name="${SIM_DIRS_NAME:-$name}"
  shift
  SIM_LOG="$WORK" REPO_URL="$SIM_REPO_URL" INSTALL_LOG_FILE="$WORK/$name.log" \
  NGINX_SITES_AVAILABLE_DIR="$WORK/nginx-$dirs_name/available" \
  NGINX_SITES_ENABLED_DIR="$WORK/nginx-$dirs_name/enabled" \
  NGINX_CONF_D_DIR="$WORK/nginx-$dirs_name/conf.d" \
  LETSENCRYPT_LIVE_DIR="$WORK/le-$dirs_name" \
  HEALTH_WAIT_SECONDS=5 \
  bash "$REPO_ROOT/install.sh" --ref "$SIM_REF" "$@" > "$WORK/$name.out" 2>&1
}

report_installer_failure() {
  local name="$1"
  echo "  [FAIL] installer exited with an error ($name)"
  echo "  --- $name output (tail) ---"
  tail -50 "$WORK/$name.out" || true
  echo "  --- installer log (tail) ---"
  tail -50 "$WORK/$name.log" 2>/dev/null || true
  exit 1
}

echo "Installer simulation (no network, mocked docker/nginx/certbot)"
echo

# --- Scenario 1: domain + HTTPS ---------------------------------------------
echo "1. Fresh install with domain and HTTPS"
if ! run_installer s1 --yes --no-swap --dir "$WORK/app" \
  --domain calendar.test --email admin@calendar.test; then
  report_installer_failure s1
fi
APP="$WORK/app"
ENV_FILE="$APP/.env"
NGINX_CONF="$WORK/nginx-s1/available/interactive-calendar"

check "project cloned (package.json + server.ts)" test -f "$APP/package.json" -a -f "$APP/server.ts"
check "data directory created" test -d "$APP/data"
check ".env is mode 600" test "$(stat -c '%a' "$ENV_FILE")" = "600"
check ".env sets NODE_ENV=production" grep -qx "NODE_ENV=production" "$ENV_FILE"
check ".env sets PORT=3000" grep -qx "PORT=3000" "$ENV_FILE"
check ".env sets PUBLIC_PORT=3000" grep -qx "PUBLIC_PORT=3000" "$ENV_FILE"
check ".env publishes via loopback after HTTPS" grep -qx "BIND_HOST=127.0.0.1" "$ENV_FILE"
check ".env trusts Nginx proxy" grep -qx "TRUST_PROXY=1" "$ENV_FILE"
check ".env keeps container listen address 0.0.0.0" grep -qx "LISTEN_HOST=0.0.0.0" "$ENV_FILE"
check "SMTP left disabled when skipped" grep -qx "SMTP_HOST=" "$ENV_FILE"
check "nginx site config created" test -f "$NGINX_CONF"
check "nginx proxies to the app port" grep -q "proxy_pass http://127.0.0.1:3000;" "$NGINX_CONF"
check "nginx server_name matches domain" grep -q "server_name calendar.test;" "$NGINX_CONF"
check "nginx site enabled" test -L "$WORK/nginx-s1/enabled/interactive-calendar"
check "nginx security drop-in written" test -s "$WORK/nginx-s1/conf.d/interactive-calendar-security.conf"
check "nginx hides its version in all server blocks" \
  grep -qx "server_tokens off;" "$WORK/nginx-s1/conf.d/interactive-calendar-security.conf"
check "nginx template compresses responses" grep -qx "    gzip on;" "$NGINX_CONF"
check "nginx template compresses the JS bundle" \
  grep -q "application/javascript" "$NGINX_CONF"
check "nginx template varies the cache by encoding" grep -qx "    gzip_vary on;" "$NGINX_CONF"
check "nginx template keeps small responses uncompressed" \
  grep -qx "    gzip_min_length 1024;" "$NGINX_CONF"
check "nginx vhost has balanced braces" \
  bash -c '[ "$(tr -cd "{}" < "$1" | fold -w1 | awk "/{/{o++} /}/{c++} END{print o-c}")" = "0" ]' _ "$NGINX_CONF"
check "gzip_types appears exactly once and is terminated" \
  bash -c '[ "$(grep -c "gzip_types" "$1")" = "1" ] && tr "\n" " " < "$1" | grep -q "gzip_types[^;]*;"' _ "$NGINX_CONF"
check "compose build+up was invoked" grep -q "compose up -d --build" "$WORK/docker.log"
check "compose up -d re-run after BIND_HOST change" grep -qx "docker compose up -d" "$WORK/docker.log"
check "certbot requested for the domain" grep -q "certbot --nginx -d calendar.test" "$WORK/certbot.log"
check "certbot received the email" grep -q -- "-m admin@calendar.test" "$WORK/certbot.log"
check "health endpoint polled" grep -q "/api/health/db" "$WORK/curl.log"
check "final URL reported as HTTPS" grep -q "https://calendar.test" "$WORK/s1.out"

# --- Scenario 2: no domain, direct IP access --------------------------------
echo "2. Fresh install without domain (direct IP:3000)"
NGINX_CALLS_BEFORE="$(wc -l < "$WORK/nginx.log" 2>/dev/null || echo 0)"
CERTBOT_CALLS_BEFORE="$(wc -l < "$WORK/certbot.log" 2>/dev/null || echo 0)"
if ! run_installer s2 --yes --no-swap --dir "$WORK/app2"; then
  report_installer_failure s2
fi
APP2="$WORK/app2"
ENV2="$APP2/.env"
check ".env publishes on all interfaces" grep -qx "BIND_HOST=0.0.0.0" "$ENV2"
check ".env does not trust forwarded headers" grep -qx "TRUST_PROXY=0" "$ENV2"
check "no additional nginx invocation in IP mode" test "$(wc -l < "$WORK/nginx.log" 2>/dev/null || echo 0)" = "$NGINX_CALLS_BEFORE"
check "no additional certbot invocation in IP mode" test "$(wc -l < "$WORK/certbot.log" 2>/dev/null || echo 0)" = "$CERTBOT_CALLS_BEFORE"
check "final URL uses server IP and port" grep -q "http://203.0.113.10:3000" "$WORK/s2.out"

# --- Scenario 2b: direct HTTP on port 80 with a custom public port ----------
echo "2b. Direct HTTP on port 80 and custom public port"
if ! run_installer s-http80 --yes --no-swap --dir "$WORK/app-http80" \
  --port 80; then
  report_installer_failure s-http80
fi
ENV_HTTP80="$WORK/app-http80/.env"
check "HTTP 80: container stays on 3000" grep -qx "PORT=3000" "$ENV_HTTP80"
check "HTTP 80: site is published on 80" grep -qx "PUBLIC_PORT=80" "$ENV_HTTP80"
check "HTTP 80: publishes on all interfaces" grep -qx "BIND_HOST=0.0.0.0" "$ENV_HTTP80"
check "HTTP 80: final URL omits the default port" \
  grep -q "http://203.0.113.10" "$WORK/s-http80.out"
check "HTTP 80: final URL is not :3000" \
  bash -c '! grep -q "http://203.0.113.10:3000" "$1"' _ "$WORK/s-http80.out"

if ! run_installer s-http8080 --yes --no-swap --no-ssl --dir "$WORK/app-http8080" \
  --port 8080 --app-port 4000; then
  report_installer_failure s-http8080
fi
ENV_HTTP8080="$WORK/app-http8080/.env"
check "custom ports: internal port is 4000" grep -qx "PORT=4000" "$ENV_HTTP8080"
check "custom ports: public port is 8080" grep -qx "PUBLIC_PORT=8080" "$ENV_HTTP8080"
check "custom ports: final URL uses 8080" \
  grep -q "http://203.0.113.10:8080" "$WORK/s-http8080.out"

# Установка, отдающая сайт прямо с порта 80, переезжает на Nginx только если
# контейнер освободит порт. Без --port установщик обязан отказаться и напечатать
# готовую команду, а с --port — переехать, сохранив .env и данные.
if ! run_installer s-http80m --yes --no-swap --dir "$WORK/app-http80m" --port 80; then
  report_installer_failure s-http80m
fi
check "port 80 install: app is published directly" \
  grep -qx "PUBLIC_PORT=80" "$WORK/app-http80m/.env"

set +e
run_installer s-http80-hint --yes --no-swap --dir "$WORK/app-http80m" \
  --domain calendar3.test --email admin@calendar3.test
HINT_RC=$?
set -e
check "port 80 install: HTTPS is refused while Nginx cannot take port 80" \
  test "$HINT_RC" -eq 2
check "port 80 install: explains why the port must move" \
  grep -q "порты 80/443 занимает Nginx" "$WORK/s-http80-hint.out"
check "port 80 install: prints a ready migration command" \
  grep -q -- "--domain calendar3.test --port 3000" "$WORK/s-http80-hint.out"
check "port 80 install: the printed command carries the email" \
  grep -q -- "--email admin@calendar3.test" "$WORK/s-http80-hint.out"

# Переезд не должен трогать базу: кладём маркер и проверяем его после.
mkdir -p "$WORK/app-http80m/data"
printf 'marker-db\n' > "$WORK/app-http80m/data/calendar_db.sqlite"
if ! run_installer s-http80-go --yes --no-swap --dir "$WORK/app-http80m" \
  --domain calendar3.test --email admin@calendar3.test --port 3000; then
  report_installer_failure s-http80-go
fi
ENV_HTTP80M="$WORK/app-http80m/.env"
check "port 80 install: the database file survives the switch" \
  grep -q "marker-db" "$WORK/app-http80m/data/calendar_db.sqlite"
check "port 80 install: container moves to the free port" \
  grep -qx "PUBLIC_PORT=3000" "$ENV_HTTP80M"
check "port 80 install: loopback only after Nginx takes over" \
  grep -qx "BIND_HOST=127.0.0.1" "$ENV_HTTP80M"
check "port 80 install: proxy trust enabled" grep -qx "TRUST_PROXY=1" "$ENV_HTTP80M"
check "port 80 install: nginx proxies to the new port" \
  grep -q "proxy_pass http://127.0.0.1:3000;" "$WORK/nginx-s-http80-go/available/interactive-calendar"
check "port 80 install: certificate issued for the domain" \
  grep -q "certbot --nginx -d calendar3.test" "$WORK/certbot.log"

# A rerun with --port must not be ignored because .env already exists.
if ! run_installer s-http80-change --yes --no-swap --no-ssl \
  --dir "$WORK/app-http80" --port 8081; then
  report_installer_failure s-http80-change
fi
check "port change: existing .env keeps internal PORT=3000" \
  grep -qx "PORT=3000" "$ENV_HTTP80"
check "port change: PUBLIC_PORT is updated to 8081" \
  grep -qx "PUBLIC_PORT=8081" "$ENV_HTTP80"
check "port change: final URL uses the new port" \
  grep -q "http://203.0.113.10:8081" "$WORK/s-http80-change.out"

# --- Scenario 2d: TLS terminated by an external proxy or tunnel -------------
echo "2d. Behind an external TLS proxy (tunnel): no local Nginx, trusted proxy"
CERTBOT_BEFORE_PROXY="$(wc -l < "$WORK/certbot.log" 2>/dev/null || echo 0)"
if ! run_installer s-proxy --yes --no-swap --dir "$WORK/app-proxy" \
  --behind-proxy --domain tunnel.test --email admin@tunnel.test --port 80; then
  report_installer_failure s-proxy
fi
ENV_PROXY="$WORK/app-proxy/.env"
check "behind proxy: site stays on port 80" grep -qx "PUBLIC_PORT=80" "$ENV_PROXY"
check "behind proxy: publishes on all interfaces for the edge" \
  grep -qx "BIND_HOST=0.0.0.0" "$ENV_PROXY"
check "behind proxy: trusts X-Forwarded-* from the edge" grep -qx "TRUST_PROXY=1" "$ENV_PROXY"
check "behind proxy: public origin is https" \
  grep -qx "PUBLIC_ORIGIN=https://tunnel.test" "$ENV_PROXY"
check "behind proxy: no local nginx vhost is written" \
  test ! -e "$WORK/nginx-s-proxy/available/interactive-calendar"
check "behind proxy: certbot is never called" \
  test "$(wc -l < "$WORK/certbot.log" 2>/dev/null || echo 0)" = "$CERTBOT_BEFORE_PROXY"
check "behind proxy: final URL is the https domain" \
  grep -q "https://tunnel.test" "$WORK/s-proxy.out"
check "behind proxy: warns about direct access bypassing the proxy" \
  grep -q "открыт напрямую" "$WORK/s-proxy.out"

# The same installation must switch back cleanly when the operator decides to
# terminate TLS locally after all.
if ! run_installer s-proxy-off --yes --no-swap --dir "$WORK/app-proxy" \
  --no-ssl --port 8080; then
  report_installer_failure s-proxy-off
fi
check "behind proxy: leaving the mode restores TRUST_PROXY=0" \
  grep -qx "TRUST_PROXY=0" "$ENV_PROXY"

# --- Scenario 3: re-run (update) keeps the HTTPS profile -------------------
echo "3. Re-run on an already configured HTTPS installation"
mkdir -p "$WORK/le-s1/calendar.test"
: > "$WORK/le-s1/calendar.test/fullchain.pem"
# Prove that the existing-HTTPS path recreates the http-scope drop-in; an old
# installation has the vhost and certificate but not this file.
rm -f "$WORK/nginx-s1/conf.d/interactive-calendar-security.conf"
if ! SIM_DIRS_NAME=s1 run_installer s3 --yes --no-swap --dir "$APP"; then
  report_installer_failure s3
fi
check "BIND_HOST stays on loopback" grep -qx "BIND_HOST=127.0.0.1" "$ENV_FILE"
check "TRUST_PROXY stays enabled" grep -qx "TRUST_PROXY=1" "$ENV_FILE"
check "existing SMTP settings preserved" grep -qx "SMTP_HOST=" "$ENV_FILE"
check "existing HTTPS URL detected on update" grep -q "https://calendar.test" "$WORK/s3.out"
check "update path used the existing git repository" grep -q "Обновляем код" "$WORK/s3.out"
check "security drop-in applied to an existing HTTPS install" \
  grep -qx "server_tokens off;" "$WORK/nginx-s1/conf.d/interactive-calendar-security.conf"

# --- Scenario 3b: change the published port on an existing HTTPS install ----
echo "3b. Change PUBLIC_PORT on an existing HTTPS installation"
if ! SIM_DIRS_NAME=s1 run_installer s3b --yes --no-swap --dir "$APP" --port 8080; then
  report_installer_failure s3b
fi
check "port change: .env keeps internal PORT=3000" grep -qx "PORT=3000" "$ENV_FILE"
check "port change: .env publishes on 8080" grep -qx "PUBLIC_PORT=8080" "$ENV_FILE"
check "port change: Nginx proxy follows the new port" \
  grep -q "proxy_pass http://127.0.0.1:8080;" "$NGINX_CONF"
check "port change: HTTPS URL remains the public address" \
  grep -q "https://calendar.test" "$WORK/s3b.out"

# --- Scenario 4: interactive dialog through a real pty -----------------------
echo "4. Interactive Q&A dialog (pty)"
if command -v script >/dev/null 2>&1; then
  DIALOG_CMD="env SIM_LOG='$WORK' REPO_URL='$SIM_REPO_URL' INSTALL_LOG_FILE='$WORK/s4.log' NGINX_SITES_AVAILABLE_DIR='$WORK/nginx-s4/available' NGINX_SITES_ENABLED_DIR='$WORK/nginx-s4/enabled' NGINX_CONF_D_DIR='$WORK/nginx-s4/conf.d' LETSENCRYPT_LIVE_DIR='$WORK/le-s4' HEALTH_WAIT_SECONDS=5 bash '$REPO_ROOT/install.sh' --ref '$SIM_REF' --no-swap"
  # install dir, public port, SMTP yes, host/port/user/pass/from, Telegram yes,
  # token/username/secret(empty -> generated), domain yes, domain, email
  printf '%s\n' "$WORK/app4" "3000" "y" "smtp.gmail.com" "587" "school@example.org" "app-password" "" \
    "y" "123456:AAHtesttoken" "school42_bot" "" \
    "y" "calendar.test" "admin@calendar.test" \
    | script -qec "$DIALOG_CMD" /dev/null > "$WORK/s4.pty" 2>&1 \
    || report_installer_failure s4
  ENV4="$WORK/app4/.env"
  check "dialog: SMTP host saved" grep -qx "SMTP_HOST=smtp.gmail.com" "$ENV4"
  check "dialog: SMTP port saved" grep -qx "SMTP_PORT=587" "$ENV4"
  check "dialog: SMTP login saved" grep -qx "SMTP_USER=school@example.org" "$ENV4"
  check "dialog: SMTP password saved" grep -qx "SMTP_PASS=app-password" "$ENV4"
  check "dialog: secure=false for STARTTLS port 587" grep -qx "SMTP_SECURE=false" "$ENV4"
  check "dialog: sender defaulted from SMTP login" grep -q 'SMTP_FROM="Рабочее пространство <school@example.org>"' "$ENV4"
  check "dialog: HTTPS profile enabled" grep -qx "BIND_HOST=127.0.0.1" "$ENV4"
  check "dialog: proxy trust enabled" grep -qx "TRUST_PROXY=1" "$ENV4"
  check "dialog: certbot got the prompted email" grep -q -- "-m admin@calendar.test" "$WORK/certbot.log"
  check "dialog: Telegram token saved" grep -qx "TELEGRAM_BOT_TOKEN=123456:AAHtesttoken" "$ENV4"
  check "dialog: Telegram bot username saved" grep -qx "TELEGRAM_BOT_USERNAME=school42_bot" "$ENV4"
  check "dialog: Telegram webhook secret generated" \
    grep -qE "^TELEGRAM_WEBHOOK_SECRET=[0-9a-f]{32}$" "$ENV4"
  check "dialog: Telegram webhook registered over HTTPS" grep -q "api.telegram.org" "$WORK/curl.log"
  check "dialog: webhook points at the app URL" \
    grep -q "url=https://calendar.test/api/telegram/webhook" "$WORK/curl.log"
  check "dialog: no literal ANSI escapes in output" bash -c "! grep -q '\\\\033' '$WORK/s4.log'"
  offset_of() { grep -bo "$1" "$WORK/s4.pty" | head -1 | cut -d: -f1; }
  SMTP_Q_OFF="$(offset_of "Настроить отправку писем")"
  SMTP_HOST_OFF="$(offset_of "SMTP-сервер (например")"
  DOMAIN_EXPL_OFF="$(offset_of "Нужны A-запись")"
  DOMAIN_Q_OFF="$(offset_of "Подключить домен и HTTPS")"
  DOMAIN_INPUT_OFF="$(offset_of "Домен (например")"
  CERT_OFF="$(offset_of "Запрашиваю сертификат")"
  check "dialog: SMTP question precedes SMTP host prompt" test -n "$SMTP_Q_OFF" -a -n "$SMTP_HOST_OFF" -a "$SMTP_Q_OFF" -lt "$SMTP_HOST_OFF"
  TELEGRAM_Q_OFF="$(offset_of "Настроить Telegram-бота сейчас?")"
  check "dialog: Telegram offer precedes the domain question" \
    test -n "$TELEGRAM_Q_OFF" -a -n "$DOMAIN_Q_OFF" -a "$TELEGRAM_Q_OFF" -lt "$DOMAIN_Q_OFF"
  check "dialog: Telegram stays optional and explained" \
    grep -q "карточка в интерфейсе не показывается" "$WORK/s4.pty"
  check "dialog: HTTPS explanation precedes the question" test -n "$DOMAIN_EXPL_OFF" -a -n "$DOMAIN_Q_OFF" -a "$DOMAIN_EXPL_OFF" -lt "$DOMAIN_Q_OFF"
  check "dialog: domain question precedes domain input" test -n "$DOMAIN_Q_OFF" -a -n "$DOMAIN_INPUT_OFF" -a "$DOMAIN_Q_OFF" -lt "$DOMAIN_INPUT_OFF"
  check "dialog: certificate requested after domain input" test -n "$DOMAIN_INPUT_OFF" -a -n "$CERT_OFF" -a "$DOMAIN_INPUT_OFF" -lt "$CERT_OFF"
else
  echo "  [SKIP] util-linux 'script' not available — interactive dialog not tested"
fi

# --- Scenario 7: interactive install without a domain -----------------------
echo "5. Interactive dialog: keep IP-only mode"
if command -v script >/dev/null 2>&1; then
  IP_CMD="env SIM_LOG='$WORK' REPO_URL='$SIM_REPO_URL' INSTALL_LOG_FILE='$WORK/s7.log' NGINX_SITES_AVAILABLE_DIR='$WORK/nginx-s7/available' NGINX_SITES_ENABLED_DIR='$WORK/nginx-s7/enabled' NGINX_CONF_D_DIR='$WORK/nginx-s7/conf.d' LETSENCRYPT_LIVE_DIR='$WORK/le-s7' HEALTH_WAIT_SECONDS=5 bash '$REPO_ROOT/install.sh' --ref '$SIM_REF' --no-swap"
  NGINX_CALLS_BEFORE="$(wc -l < "$WORK/nginx.log" 2>/dev/null || echo 0)"
  CERTBOT_CALLS_BEFORE="$(wc -l < "$WORK/certbot.log" 2>/dev/null || echo 0)"
  TG_BEFORE="$(grep -c "api.telegram.org" "$WORK/curl.log" 2>/dev/null || echo 0)"
  # install dir, public port, SMTP no, Telegram no, domain no
  printf '%s\n' "$WORK/app7" "3000" "n" "n" "n" | script -qec "$IP_CMD" /dev/null > "$WORK/s7.pty" 2>&1 || report_installer_failure s7
  ENV7="$WORK/app7/.env"
  check "IP mode: publishes on all interfaces" grep -qx "BIND_HOST=0.0.0.0" "$ENV7"
  check "IP mode: does not trust forwarded headers" grep -qx "TRUST_PROXY=0" "$ENV7"
  check "IP mode: SMTP stays disabled" grep -qx "SMTP_HOST=" "$ENV7"
  check "IP mode: Telegram stays disabled" grep -qx "TELEGRAM_BOT_TOKEN=" "$ENV7"
  check "IP mode: no Telegram webhook call" \
    test "$(grep -c "api.telegram.org" "$WORK/curl.log" 2>/dev/null || echo 0)" = "$TG_BEFORE"
  check "IP mode: says the Telegram card stays hidden" \
    grep -q "карточка Telegram в интерфейсе скрыта" "$WORK/s7.pty"

# --- Scenario 7b: Telegram needs both flags when nothing is interactive -----
echo "5b. Telegram: non-interactive run without --telegram-username fails fast"
set +e
run_installer s-tg-bad --yes --no-swap --no-ssl --dir "$WORK/app-tgbad" --telegram-token "123:abc"
tg_bad_rc=$?
set -e
check "Telegram: non-interactive run without username exits non-zero" [ "$tg_bad_rc" -ne 0 ]
check "Telegram: names the missing flag" \
  grep -q "требуется --telegram-username" "$WORK/s-tg-bad.out"
check "Telegram: writes no partial .env" bash -c '! test -s "$1"' _ "$WORK/app-tgbad/.env"

# --- Scenario 7c: fully non-interactive Telegram setup through flags -------
echo "5c. Telegram: non-interactive setup through flags"
if ! run_installer s-tg-ok --yes --no-swap --no-ssl --dir "$WORK/app-tgok" \
  --telegram-token "123:abc" --telegram-username "@tg_bot" --telegram-secret "s3cret-value"; then
  report_installer_failure s-tg-ok
fi
ENV_TGOK="$WORK/app-tgok/.env"
check "Telegram flags: token saved" grep -qx "TELEGRAM_BOT_TOKEN=123:abc" "$ENV_TGOK"
check "Telegram flags: @ stripped from the username" grep -qx "TELEGRAM_BOT_USERNAME=tg_bot" "$ENV_TGOK"
check "Telegram flags: provided secret kept as is" grep -qx "TELEGRAM_WEBHOOK_SECRET=s3cret-value" "$ENV_TGOK"
check "Telegram flags: HTTP install explains that a webhook needs HTTPS" \
  grep -q "Telegram требует HTTPS" "$WORK/s-tg-ok.out"

# --- Scenario 7d: a re-run keeps an already configured bot -----------------
echo "5d. Telegram: re-run keeps the configured bot"
if ! run_installer s-tg-keep --yes --no-swap --no-ssl --dir "$WORK/app-tgok"; then
  report_installer_failure s-tg-keep
fi
check "Telegram re-run: token preserved" grep -qx "TELEGRAM_BOT_TOKEN=123:abc" "$ENV_TGOK"
check "Telegram re-run: secret preserved" grep -qx "TELEGRAM_WEBHOOK_SECRET=s3cret-value" "$ENV_TGOK"
check "Telegram re-run: no duplicate TELEGRAM_BOT_TOKEN lines" \
  test "$(grep -c '^TELEGRAM_BOT_TOKEN=' "$ENV_TGOK")" = "1"
  check "IP mode: no nginx invocation" test "$(wc -l < "$WORK/nginx.log" 2>/dev/null || echo 0)" = "$NGINX_CALLS_BEFORE"
  check "IP mode: no certbot invocation" test "$(wc -l < "$WORK/certbot.log" 2>/dev/null || echo 0)" = "$CERTBOT_CALLS_BEFORE"
  check "IP mode: summary explains how to enable HTTPS" grep -q "Включить домен и HTTPS" "$WORK/s7.pty"
  check "IP mode: final address uses HTTP" grep -q "http://203.0.113.10:3000" "$WORK/s7.pty"
else
  echo "  [SKIP] util-linux 'script' not available — IP dialog not tested"
fi

# --- Scenario 6: consistent backup -----------------------------------------
echo "6. Backup script"
: > "$WORK/app4/data/calendar_db.sqlite"
if ! SIM_LOG="$WORK" bash "$REPO_ROOT/backup.sh" "$WORK/app4" "$WORK/backup.tgz" > "$WORK/s5.out" 2>&1; then
  echo "  [FAIL] backup script exited with an error"
  tail -30 "$WORK/s5.out" || true
  exit 1
fi
check "backup archive created" test -s "$WORK/backup.tgz"
tar tzf "$WORK/backup.tgz" > "$WORK/backup.list"
check "backup contains SQLite data" grep -qx "data/calendar_db.sqlite" "$WORK/backup.list"
check "backup contains .env" grep -qx "\.env" "$WORK/backup.list"
check "backup archive is mode 600" test "$(stat -c '%a' "$WORK/backup.tgz")" = "600"
LAST_TWO="$(tail -2 "$WORK/docker.log" | tr '\n' '|')"
check "backup stops and restarts the app" grep -q "docker compose stop|docker compose start|" <<< "$LAST_TWO"

if SIM_LOG="$WORK" bash "$REPO_ROOT/backup.sh" "$WORK/app4" /proc/forbidden/backup.tgz > "$WORK/s5fail.out" 2>&1; then
  check "failed backup returns non-zero" false
else
  check "failed backup returns non-zero" true
fi
LAST_TWO="$(tail -2 "$WORK/docker.log" | tr '\n' '|')"
check "app restarted after failed backup" grep -q "docker compose stop|docker compose start|" <<< "$LAST_TWO"

# --- Scenario 7: SMTP password containing Compose-special characters --------
echo "7. SMTP password with \$ and # characters"
if ! run_installer s6 --yes --no-swap --no-ssl --dir "$WORK/app6" \
  --smtp-host smtp.example.org --smtp-port 465 \
  --smtp-user mailer@example.org --smtp-pass 'p@$$w0rd#1'; then
  report_installer_failure s6
fi
ENV6="$WORK/app6/.env"
check "password with \$ is single-quoted for Compose" grep -Fqx "SMTP_PASS='p@\$\$w0rd#1'" "$ENV6"
check "SMTP_SECURE=true inferred for port 465" grep -qx "SMTP_SECURE=true" "$ENV6"
check "SMTP settings survive the quoting" grep -qx "SMTP_USER=mailer@example.org" "$ENV6"
check "no accidental shell expansion in log" bash -c "! grep -q 'SMTP_PASS=p@[0-9]' '$ENV6'"

# --- Scenario 8: add a domain to an existing IP-only installation ----------
echo "8. Add a domain to an existing IP installation (interactive)"
if command -v script >/dev/null 2>&1; then
  ADD_DOMAIN_CMD="env SIM_LOG='$WORK' REPO_URL='$SIM_REPO_URL' INSTALL_LOG_FILE='$WORK/s8.log' NGINX_SITES_AVAILABLE_DIR='$WORK/nginx-s2/available' NGINX_SITES_ENABLED_DIR='$WORK/nginx-s2/enabled' NGINX_CONF_D_DIR='$WORK/nginx-s2/conf.d' LETSENCRYPT_LIVE_DIR='$WORK/le-s2' HEALTH_WAIT_SECONDS=5 bash '$REPO_ROOT/install.sh' --ref '$SIM_REF' --no-swap --dir '$WORK/app2'"
  # keep .env (n), add domain (y), domain, email
  printf '%s\n' "n" "y" "calendar2.test" "admin@calendar2.test" \
    | script -qec "$ADD_DOMAIN_CMD" /dev/null > "$WORK/s8.pty" 2>&1 || report_installer_failure s8
  ENV8="$WORK/app2/.env"
  NGINX_CONF8="$WORK/nginx-s2/available/interactive-calendar"
  check "add domain: existing .env kept (SMTP preserved)" grep -qx "SMTP_HOST=" "$ENV8"
  check "add domain: port switched to loopback" grep -qx "BIND_HOST=127.0.0.1" "$ENV8"
  check "add domain: proxy trust enabled" grep -qx "TRUST_PROXY=1" "$ENV8"
  check "add domain: nginx config written for the new domain" grep -q "server_name calendar2.test;" "$NGINX_CONF8"
  check "add domain: certbot requested as soon as domain was entered" grep -q "certbot --nginx -d calendar2.test" "$WORK/certbot.log"
  check "add domain: certbot got the entered email" grep -q -- "-m admin@calendar2.test" "$WORK/certbot.log"
  check "add domain: final URL is HTTPS" grep -q "https://calendar2.test" "$WORK/s8.pty"
else
  echo "  [SKIP] util-linux 'script' not available — add-domain dialog not tested"
fi

# --- Scenario 9: apt lock disappears after a couple of retries ----------------
echo "9. apt lock: retry until unattended-upgrades releases the lock"
if ! APT_LOG="$WORK/apt-s9.log" SIM_APT_FAIL_TIMES=2 APT_RETRY_DELAY=0 APT_LOCK_TIMEOUT=30 \
  run_installer s9 --yes --no-swap --dir "$WORK/app9" \
  --domain calendar.test --email admin@calendar.test; then
  report_installer_failure s9
fi
check "apt lock: apt waits for the dpkg lock (DPkg::Lock::Timeout)" \
  grep -q "DPkg::Lock::Timeout=30" "$WORK/apt-s9.log"
check "apt lock: install retried after the lock error" \
  [ "$(grep -c 'install -y -qq nginx certbot python3-certbot-nginx' "$WORK/apt-s9.log")" -eq 3 ]
check "apt lock: explains unattended-upgrades" \
  grep -q "Возможно, пакетами занят unattended-upgrades" "$WORK/s9.out"
check "apt lock: HTTPS completed after the retry" \
  grep -q "https://calendar.test" "$WORK/s9.out"
check "apt lock: nginx vhost written" \
  grep -q "server_name calendar.test;" "$WORK/nginx-s9/available/interactive-calendar"

# --- Scenario 10: apt lock never clears --------------------------------------
echo "10. apt lock: give up gracefully and keep the app on IP"
set +e
SIM_APT_FAIL_TIMES=99 APT_RETRY_DELAY=0 APT_LOCK_TIMEOUT=30 \
  run_installer s10 --yes --no-swap --dir "$WORK/app10" \
  --domain calendar.test --email admin@calendar.test
apt_fail_rc=$?
set -e
check "apt lock: installer exits non-zero" [ "$apt_fail_rc" -ne 0 ]
check "apt lock: names unattended-upgrades in the error" \
  grep -q "unattended-upgrades" "$WORK/s10.out"
check "apt lock: says the calendar keeps running" \
  grep -q "Календарь уже работает" "$WORK/s10.out"
check "apt lock: keeps BIND_HOST=0.0.0.0" \
  grep -qx "BIND_HOST=0.0.0.0" "$WORK/app10/.env"
check "apt lock: does not write an nginx vhost" \
  [ ! -f "$WORK/nginx-s10/available/interactive-calendar" ]
check "apt lock: does not request a certificate" \
  bash -c '! grep -q "Запрашиваю сертификат" "$1"' _ "$WORK/s10.out"
check "apt lock: prints the exact retry command" \
  grep -q "install.sh --domain calendar.test" "$WORK/s10.out"
check "apt lock: retry command includes the email" \
  grep -q -- "--email admin@calendar.test" "$WORK/s10.out"
check "apt lock: retry command has no angle-bracket placeholders" \
  bash -c '! grep -q "<email>" "$1"' _ "$WORK/s10.out"

# --- Scenario 11: interrupted dpkg --------------------------------------------
echo "11. interrupted dpkg: repair with dpkg --configure -a and continue"
if ! SIM_DPKG_INTERRUPTED=1 APT_RETRY_DELAY=0 APT_LOG="$WORK/apt-s11.log" \
  run_installer s11 --yes --no-swap --dir "$WORK/app11" \
  --domain calendar.test --email admin@calendar.test; then
  report_installer_failure s11
fi
check "dpkg repair: dpkg --configure -a was executed" \
  grep -q -- "--configure -a" "$WORK/dpkg.log"
check "dpkg repair: explains the interrupted state" \
  grep -q "dpkg was interrupted" "$WORK/s11.out"
check "dpkg repair: continues and installs nginx" \
  grep -q "server_name calendar.test;" "$WORK/nginx-s11/available/interactive-calendar"
check "dpkg repair: HTTPS is configured" \
  grep -q "https://calendar.test" "$WORK/s11.out"
check "dpkg repair: apt install retried after the repair" \
  [ "$(grep -c 'install -y -qq nginx' "$WORK/apt-s11.log")" -eq 2 ]

# --- Scenario 12: обновление системного Nginx ---------------------------------
# Nginx живёт на хосте, а не в контейнере, поэтому обновляется отдельным
# скриптом. Здесь проверяется его логика: версия, бэкап, репозиторий, откат и
# починка включения сайта — всё на заглушках.
echo "12. host Nginx upgrade: version gate, backup, rollback and site repair"
UP="$WORK/nginx-upgrade"
UBIN="$UP/bin"
mkdir -p "$UBIN" "$UP/etc/sites-available" "$UP/etc/sites-enabled" "$UP/etc/conf.d"

cat > "$UBIN/nginx" <<'MOCK'
#!/usr/bin/env bash
echo "nginx $*" >> "$SIM_UPGRADE_LOG/nginx-calls.log"
case "${1:-}" in
  -v) printf 'nginx version: nginx/%s\n' "$(cat "$SIM_NGINX_VERSION" 2>/dev/null || echo 1.18.0)" >&2; exit 0 ;;
  -t)
    # Провал относится только к новой версии: откат возвращает старый пакет,
    # и тот же конфиг снова должен приниматься.
    if [ -f "$SIM_NGINX_T_FAIL" ] && [ "$(cat "$SIM_NGINX_VERSION" 2>/dev/null)" = "1.28.0" ]; then
      echo "nginx: [emerg] unexpected end of file" >&2
      exit 1
    fi
    exit 0
    ;;
  -T)
    if [ -f "$SIM_NGINX_NO_SITE" ]; then
      printf '# configuration file /etc/nginx/nginx.conf:\nhttp { include /etc/nginx/conf.d/*.conf; }\n'
    else
      printf '# configuration file /etc/nginx/nginx.conf:\n# configuration file /etc/nginx/sites-enabled/interactive-calendar:\nserver { listen 80; }\n'
    fi
    exit 0
    ;;
  -s) exit 0 ;;
esac
exit 0
MOCK

cat > "$UBIN/apt-get" <<'MOCK'
#!/usr/bin/env bash
echo "apt-get $*" >> "$SIM_UPGRADE_LOG/apt-calls.log"
case "$*" in
  *install*nginx*)
    if [ "${1:-}" = "install" ] || [[ "$*" == *" install "* ]]; then
      case "$*" in
        *"nginx="*) printf '%s' "$(cat "$SIM_NGINX_OLD_VERSION" 2>/dev/null || echo 1.18.0)" > "$SIM_NGINX_VERSION" ;;
        *) printf '1.28.0' > "$SIM_NGINX_VERSION"; [ -f "$SIM_NGINX_T_FAIL_ON_INSTALL" ] && : > "$SIM_NGINX_T_FAIL" ;;
      esac
    fi
    ;;
esac
exit 0
MOCK

cat > "$UBIN/dpkg-query" <<'MOCK'
#!/usr/bin/env bash
case "$1" in
  -S) echo "nginx: /usr/sbin/nginx" ;;
  -W) printf '1.18.0-0ubuntu1.7' ;;
esac
exit 0
MOCK

cat > "$UBIN/gpg" <<'MOCK'
#!/usr/bin/env bash
cat >/dev/null
printf 'FAKE-ARMORED-KEY'
MOCK

cat > "$UBIN/curl" <<'MOCK'
#!/usr/bin/env bash
target=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "-o" ]; then target="$arg"; fi
  prev="$arg"
done
if [ -n "$target" ]; then printf 'FAKE-KEY' > "$target"; else printf 'FAKE-KEY'; fi
exit 0
MOCK
chmod +x "$UBIN"/*

printf 'server {\n    listen 80;\n    server_name calendar.test;\n    location / { proxy_pass http://127.0.0.1:3000; }\n}\n' \
  > "$UP/etc/sites-available/interactive-calendar"
ln -sf "$UP/etc/sites-available/interactive-calendar" "$UP/etc/sites-enabled/interactive-calendar"

printf '1.18.0' > "$UP/version"
printf '1.18.0' > "$UP/old-version"

upgrade_env() {
  printf '%s\n' \
    "SIM_UPGRADE_LOG=$UP" \
    "SIM_NGINX_VERSION=$UP/version" \
    "SIM_NGINX_OLD_VERSION=$UP/old-version" \
    "SIM_NGINX_T_FAIL=$UP/nginx-t-fail" \
    "SIM_NGINX_T_FAIL_ON_INSTALL=$UP/nginx-t-fail-on-install" \
    "SIM_NGINX_NO_SITE=$UP/nginx-no-site"
}

run_upgrade() {
  local name="$1"
  shift
  env $(upgrade_env) \
    APT_GET="$UBIN/apt-get" DPKG_QUERY="$UBIN/dpkg-query" NGINX_BIN="$UBIN/nginx" \
    CURL_BIN="$UBIN/curl" GPG_BIN="$UBIN/gpg" \
    NGINX_ETC="$UP/etc" BACKUP_ROOT="$UP" \
    NGINX_KEYRING="$UP/keyring.gpg" NGINX_APT_SOURCE="$UP/nginx.list" \
    NGINX_APT_PIN="$UP/pin" SKIP_HTTP_CHECK=1 REQUIRE_ROOT=0 \
    DISTRO_ID=ubuntu DISTRO_CODENAME=jammy \
    bash "$REPO_ROOT/scripts/nginx-upgrade.sh" "$@" > "$UP/out-$name" 2>&1
}

run_upgrade check >/dev/null || true
check "nginx upgrade: check mode leaves apt alone" test ! -f "$UP/apt-calls.log"
check "nginx upgrade: check mode explains the plan" grep -q "План обновления" "$UP/out-check"
check "nginx upgrade: check mode says nothing was changed" grep -q "ничего не изменено" "$UP/out-check"

run_upgrade apply --apply --yes >/dev/null || true
check "nginx upgrade: applies without a terminal" grep -q "Готово: Nginx 1.18.0 → 1.28.0" "$UP/out-apply"
check "nginx upgrade: backs up the whole config directory" \
  bash -c 'ls -d "$1"/nginx.backup-* >/dev/null 2>&1' _ "$UP"
check "nginx upgrade: backup keeps the site vhost" \
  bash -c 'grep -q "server_name calendar.test;" "$1"/nginx.backup-*/sites-available/interactive-calendar' _ "$UP"
check "nginx upgrade: adds the vendor repository" \
  grep -q "nginx.org/packages/ubuntu" "$UP/nginx.list"
check "nginx upgrade: pins the vendor repository" grep -q "Pin: origin nginx.org" "$UP/pin"
check "nginx upgrade: stores the signing key" test -s "$UP/keyring.gpg"
check "nginx upgrade: keeps local config on package upgrade" grep -q -- "--force-confold" "$UP/apt-calls.log"
check "nginx upgrade: validates the config" grep -q -- "-t" "$UP/nginx-calls.log"
check "nginx upgrade: leaves the site file untouched" \
  grep -q "server_name calendar.test;" "$UP/etc/sites-available/interactive-calendar"

# Сайт перестал попадать в конфиг: новый Nginx не читает sites-enabled.
printf '1.18.0' > "$UP/version"
: > "$UP/nginx-no-site"
rm -f "$UP/etc/conf.d/interactive-calendar.conf"
run_upgrade confd --apply --yes >/dev/null || true
check "nginx upgrade: copies the vhost into conf.d when sites-enabled is ignored" \
  grep -q "server_name calendar.test;" "$UP/etc/conf.d/interactive-calendar.conf"
check "nginx upgrade: removes the duplicate sites-enabled link" \
  test ! -e "$UP/etc/sites-enabled/interactive-calendar"
check "nginx upgrade: reports the repaired include" grep -q "скопирован в conf.d" "$UP/out-confd"
rm -f "$UP/nginx-no-site"

# Конфиг после обновления не принимается: бэкап возвращается, пакет откатывается.
printf '1.18.0' > "$UP/version"
: > "$UP/nginx-t-fail-on-install"
rm -f "$UP/apt-calls.log"
set +e
run_upgrade rollback --apply --yes
upgrade_rc=$?
set -e
check "nginx upgrade: failed config fails the run" test "$upgrade_rc" -ne 0
check "nginx upgrade: failed config is rolled back" \
  grep -q "Конфигурация возвращена из бэкапа" "$UP/out-rollback"
check "nginx upgrade: reports the rollback result" grep -q "Вернулся на Nginx 1.18.0" "$UP/out-rollback"
check "nginx upgrade: restores the site file after rollback" \
  grep -q "server_name calendar.test;" "$UP/etc/sites-available/interactive-calendar"
check "nginx upgrade: tries the distribution package back" \
  grep -q "nginx=1.18.0" "$UP/apt-calls.log"
rm -f "$UP/nginx-t-fail" "$UP/nginx-t-fail-on-install"

# Уже свежая версия: ничего не трогаем.
printf '1.28.0' > "$UP/version"
rm -f "$UP/apt-calls.log"
run_upgrade fresh --apply --yes >/dev/null || true
check "nginx upgrade: a fresh version is left alone" test ! -f "$UP/apt-calls.log"
check "nginx upgrade: says the version is fresh" grep -q "уже свежая" "$UP/out-fresh"

check "install.sh offers the stable Nginx switch" \
  grep -q -- "--nginx-stable" "$REPO_ROOT/install.sh"
check "install.sh reuses the shared Nginx upgrade script" \
  grep -q "scripts/nginx-upgrade.sh" "$REPO_ROOT/install.sh"

check "update.sh can upgrade the host Nginx on demand" \
  grep -q -- "--upgrade-nginx" "$REPO_ROOT/update.sh"
check "update.sh keeps the positional directory when a flag is used" \
  grep -q "ARGS\[0\]" "$REPO_ROOT/update.sh"

check "compose drops new privileges inside the app container" \
  grep -q "no-new-privileges:true" "$REPO_ROOT/docker-compose.yml"
check "compose maps PUBLIC_PORT to the internal PORT" \
  grep -q 'PUBLIC_PORT.*:.*PORT' "$REPO_ROOT/docker-compose.yml"
check "update.sh uses a private mktemp health file" \
  grep -q 'mktemp "${TMPDIR:-/tmp}/ic-update-health.XXXXXX"' "$REPO_ROOT/update.sh"
check "update.sh offers the optional Telegram bot" \
  grep -q "Настроить Telegram-бота сейчас?" "$REPO_ROOT/update.sh"
check "update.sh only asks when a terminal is attached" \
  grep -q '\[ -t 0 \]' "$REPO_ROOT/update.sh"
check "update.sh honours CALENDAR_SKIP_TELEGRAM" \
  grep -q "CALENDAR_SKIP_TELEGRAM" "$REPO_ROOT/update.sh"
check "update.sh registers the Telegram webhook after a healthy start" \
  grep -q "setWebhook" "$REPO_ROOT/update.sh"

# Обычный аккаунт без sudo получал «sed: can't read .env: Permission denied»:
# .env и репозиторий принадлежат root. Скрипт должен сам подниматься через sudo.
mkdir -p "$UP/bin"
cat > "$UP/bin/sudo" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$@" > "$SUDO_STUB_LOG"
STUB
chmod +x "$UP/bin/sudo"
if [ "$(id -u)" -ne 0 ]; then
  SUDO_STUB_LOG="$UP/sudo-args.log" PATH="$UP/bin:$PATH" \
    bash "$REPO_ROOT/update.sh" --upgrade-nginx --backup-file "$UP/backup.tgz" \
    > "$UP/out-elevate" 2>&1 || true
  check "update.sh re-runs itself through sudo for a regular user" \
    grep -q "перезапускаю через sudo" "$UP/out-elevate"
  check "update.sh hands the flags to the elevated run" \
    grep -qx -- "--upgrade-nginx" "$UP/sudo-args.log"
  check "update.sh keeps the requested backup path after elevation" \
    grep -q -- "backup.tgz" "$UP/sudo-args.log"
  check "update.sh never reads .env before it has root" \
    bash -c '! grep -q "Permission denied" "$1"' _ "$UP/out-elevate"
else
  check "update.sh re-runs itself through sudo for a regular user" \
    grep -q "exec sudo bash" "$REPO_ROOT/update.sh"
fi
check "update.sh explains what to do when .env is unreadable" \
  grep -q "Нет прав на чтение" "$REPO_ROOT/update.sh"
check "update.sh restores the archive owner after sudo" \
  grep -q "chown \"\$SUDO_USER\"" "$REPO_ROOT/update.sh"
check "install.sh prints the sudo form of the update command" \
  grep -q "sudo bash \${INSTALL_DIR}/update.sh" "$REPO_ROOT/install.sh"
check "printed commands contain no copy-paste-unsafe placeholders" \
  bash -c '! grep -qE -- "--domain <|--email <" "$1"' _ "$REPO_ROOT/install.sh"
check "IP-only summary contains no angle-bracket placeholders" \
  bash -c '! grep -qE "<(домен|email|ваш)" "$1"' _ "$WORK/s7.pty"

echo
if [ "$fail" -eq 0 ]; then
  echo "ALL $pass INSTALLER SIMULATION CHECKS PASSED"
  exit 0
fi
echo "$fail INSTALLER SIMULATION CHECK(S) FAILED (outputs in $WORK)"
echo "--- s1 output (tail) ---"
tail -40 "$WORK/s1.out" || true
echo "--- s2 output (tail) ---"
tail -30 "$WORK/s2.out" || true
echo "--- s3 output (tail) ---"
tail -30 "$WORK/s3.out" || true
exit 1
