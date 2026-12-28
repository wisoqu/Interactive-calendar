#!/usr/bin/env bash
#
# One-command in-place update for an existing git-based installation.
#
#   bash update.sh
#   bash update.sh /opt/interactive-calendar
#
# The script creates a consistent backup of data/ and .env first, then pulls the
# current branch, rebuilds the container, waits for the database healthcheck and
# prints the applied schema version. If any step fails, the previous database is
# still available in the archive printed at the start.
#
set -Eeuo pipefail

# Флаги разбираются до каталога: `bash update.sh /opt/app --upgrade-nginx`
# работает так же, как `bash update.sh --upgrade-nginx /opt/app`.
UPGRADE_NGINX="${CALENDAR_UPGRADE_NGINX:-0}"
SKIP_TELEGRAM="${CALENDAR_SKIP_TELEGRAM:-0}"
BACKUP_FILE="${BACKUP_FILE:-}"
ARGS=()
NEED_ARG=""
for arg in "$@"; do
  if [ -n "$NEED_ARG" ]; then
    case "$NEED_ARG" in
      --backup-file) BACKUP_FILE="$arg" ;;
    esac
    NEED_ARG=""
    continue
  fi
  case "$arg" in
    --upgrade-nginx) UPGRADE_NGINX=1 ;;
    --skip-telegram) SKIP_TELEGRAM=1 ;;
    --backup-file) NEED_ARG="--backup-file" ;;
    --help|-h)
      cat <<'USAGE'
Обновление календаря.

  bash update.sh [каталог] [--upgrade-nginx] [--backup-file ПУТЬ] [--skip-telegram]

  --upgrade-nginx   дополнительно обновить системный Nginx до стабильной
                    ветки nginx.org (с бэкапом конфигурации и откатом)
  --backup-file     куда положить архив с data/ и .env
  --skip-telegram   не предлагать настройку Telegram-бота
USAGE
      exit 0
      ;;
    --*) printf 'Неизвестный флаг: %s\n' "$arg" >&2; exit 2 ;;
    *) ARGS+=("$arg") ;;
  esac
done

PROJECT_DIR="${ARGS[0]:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)}"

# Архив кладём в домашний каталог того, кто запустил скрипт: после sudo это
# /root, а оператор ищет бэкап у себя.
OPERATOR_HOME="$HOME"
if [ "$(id -u)" -eq 0 ] && [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ]; then
  OPERATOR_HOME="$(getent passwd "$SUDO_USER" 2>/dev/null | cut -d: -f6 || true)"
  OPERATOR_HOME="${OPERATOR_HOME:-$HOME}"
fi
BACKUP_FILE="${BACKUP_FILE:-$OPERATOR_HOME/calendar-backup-update-$(date +%Y-%m-%d_%H%M%S).tgz}"

HEALTH_TMP=""
cleanup() { [ -z "$HEALTH_TMP" ] || rm -f "$HEALTH_TMP"; }
trap cleanup EXIT

log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
ok() { printf '\033[1;32m  ✓\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m  !\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m  ✗ %s\033[0m\n' "$*" >&2; exit 1; }

# Обновление меняет файлы, созданные установщиком от root (репозиторий, .env),
# и управляет Docker. Из обычного аккаунта скрипт сам поднимается через sudo:
# иначе он падает на первом же чтении .env с «Permission denied».
if [ "$(id -u)" -ne 0 ]; then
  if ! command -v sudo >/dev/null 2>&1; then
    fail "Нужны права root, а sudo не установлен: запустите скрипт от root."
  fi
  SELF="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
  RERUN_ARGS=("${ARGS[@]}")
  if [ "$UPGRADE_NGINX" = "1" ]; then RERUN_ARGS+=(--upgrade-nginx); fi
  if [ "$SKIP_TELEGRAM" = "1" ]; then RERUN_ARGS+=(--skip-telegram); fi
  # Путь к архиву передаём всегда: иначе после sudo он окажется в /root.
  if [ -n "$BACKUP_FILE" ]; then RERUN_ARGS+=(--backup-file "$BACKUP_FILE"); fi
  log "Для обновления нужны права root — перезапускаю через sudo."
  exec sudo bash "$SELF" "${RERUN_ARGS[@]}"
fi
rollback_hint() {
  printf 'Откат кода:  git checkout %s && %s up -d --build\n' "$PREVIOUS_COMMIT" "${COMPOSE[*]}" >&2
  printf 'Откат данных: tar xzf "%s" -C "%s" && %s up -d\n' "$BACKUP_FILE" "$PROJECT_DIR" "${COMPOSE[*]}" >&2
}

# --- Необязательный Telegram-бот: помощники ----------------------------------
# update.sh запускается и вручную, и из cron, поэтому все вопросы задаются
# только при наличии терминала ([ -t 0 ]), а CALENDAR_SKIP_TELEGRAM=1 их глушит.
ENV_FILE="$PROJECT_DIR/.env"

read_env() {
  local key="$1"
  sed -n "s/^${key}=//p" "$ENV_FILE" 2>/dev/null | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"
}

set_env_key() {
  local key="$1"
  local value="$2"
  local tmp_file
  tmp_file="$(mktemp)"
  awk -v k="$key" -v v="$value" '
    BEGIN { replaced = 0 }
    $0 ~ ("^" k "=") { print k "=" v; replaced = 1; next }
    { print }
    END { if (!replaced) print k "=" v }
  ' "$ENV_FILE" > "$tmp_file"
  mv "$tmp_file" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
}

prompt_text() {
  local prompt_string="$1"
  local var_name="$2"
  local input_val=""
  printf '%b' "$prompt_string"
  if ! IFS= read -r input_val; then
    printf '\n'
    return 1
  fi
  printf -v "$var_name" '%s' "$input_val"
}

prompt_secret() {
  local prompt_string="$1"
  local var_name="$2"
  local input_val=""
  printf '%b' "$prompt_string"
  if ! IFS= read -rs input_val; then
    printf '\n'
    return 1
  fi
  printf '\n'
  printf -v "$var_name" '%s' "$input_val"
}

ask_yes_no() {
  local prompt_string="$1"
  local default_val="${2:-N}"
  local answer=""
  prompt_text "$prompt_string" answer || return 1
  if [ -z "$answer" ]; then
    answer="$default_val"
  fi
  [[ "$answer" =~ ^[YyДд] ]]
}

generate_webhook_secret() {
  local out=""
  out="$(LC_ALL=C tr -dc 'a-f0-9' < /dev/urandom 2>/dev/null | head -c 32 || true)"
  if [ -z "$out" ]; then
    out="$(date +%s)$$"
  fi
  printf '%s' "$out"
}

[ -d "$PROJECT_DIR" ] || fail "Каталог не найден: $PROJECT_DIR"
cd "$PROJECT_DIR"

# Сетевые пакеты (Nginx) ставятся от root; сам update.sh часто запускают из
# обычного аккаунта с sudo, поэтому команду поднимаем так же, как install.sh.
SUDO_FOR_NGINX=()
if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then
  SUDO_FOR_NGINX=(sudo)
fi

[ -f docker-compose.yml ] || fail "В $PROJECT_DIR нет docker-compose.yml"
[ -f .env ] || fail "В $PROJECT_DIR нет .env (запустите install.sh)"
command -v git >/dev/null 2>&1 || fail "git не установлен"

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  fail "$PROJECT_DIR не является git-репозиторием. Обновляйте такую установку через git или переустановите её."
fi

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  fail "В репозитории есть локальные изменения. Закоммитьте/уберите их перед обновлением, чтобы не потерять."
fi

if docker compose version >/dev/null 2>&1; then
  COMPOSE=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE=(docker-compose)
else
  fail "Docker Compose не найден."
fi

[ -r .env ] || fail "Нет прав на чтение $PROJECT_DIR/.env. Запустите: sudo bash update.sh"
PUBLIC_PORT="$(sed -n 's/^PUBLIC_PORT=\([0-9][0-9]*\)$/\1/p' .env 2>/dev/null | tail -n 1)"
if [ -z "$PUBLIC_PORT" ]; then
  # Compatibility with .env files created before PUBLIC_PORT existed.
  PUBLIC_PORT="$(sed -n 's/^PORT=\([0-9][0-9]*\)$/\1/p' .env 2>/dev/null | tail -n 1)"
fi
PUBLIC_PORT="${PUBLIC_PORT:-3000}"

# A previous installation may still be finishing Ubuntu's daily apt job. That
# job is not started by the application and it is not safe to kill dpkg, but the
# operator should know why the server is slow before a rebuild starts.
if command -v pgrep >/dev/null 2>&1; then
  HOST_APT_PROCESSES="$(pgrep -af 'apt-check|apt-get|apt\.systemd\.daily|unattended-upgrade|dpkg' | head -n 5 || true)"
  if [ -n "$HOST_APT_PROCESSES" ]; then
    warn "На хосте работает системное обновление пакетов (это не приложение):"
    printf '%s\n' "$HOST_APT_PROCESSES" | sed 's/^/    /'
    warn "Оно может временно занимать CPU. update.sh сам apt не запускает; можно подождать."
  fi
fi

PREVIOUS_COMMIT="$(git rev-parse HEAD)"
log "Текущая версия: ${PREVIOUS_COMMIT:0:10}"
log "Создаю резервную копию перед обновлением..."
if ! bash "$PROJECT_DIR/backup.sh" "$PROJECT_DIR" "$BACKUP_FILE"; then
  fail "Резервная копия не создана — обновление остановлено, код и данные не изменены."
fi
ok "Резервная копия: $BACKUP_FILE"
# После sudo архив создан от root; возвращаем его владельцу, чтобы оператор
# мог распаковать бэкап без sudo.
if [ "$(id -u)" -eq 0 ] && [ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != "root" ]; then
  chown "$SUDO_USER": "$BACKUP_FILE" 2>/dev/null || true
fi

log "Загружаю обновления из git..."
git fetch --prune
if ! git pull --ff-only; then
  fail "git pull завершился ошибкой. Код не изменён; бэкап остаётся в $BACKUP_FILE."
fi
ok "Код обновлён: $(git rev-parse --short HEAD)"

# Необязательный мастер Telegram: спрашиваем только когда бот ещё не настроен.
TELEGRAM_TOKEN_VALUE="$(read_env TELEGRAM_BOT_TOKEN)"
TELEGRAM_USERNAME_VALUE="$(read_env TELEGRAM_BOT_USERNAME)"
TELEGRAM_SECRET_VALUE="$(read_env TELEGRAM_WEBHOOK_SECRET)"

if [ -z "$TELEGRAM_TOKEN_VALUE" ] && [ -t 0 ] && [ "$SKIP_TELEGRAM" != "1" ]; then
  echo ""
  log "Telegram-бот не настроен"
  echo "  Это необязательно: без бота карточка Telegram в интерфейсе не показывается,"
  echo "  а календарь, чат и уведомления работают как обычно."
  if ask_yes_no "  Настроить Telegram-бота сейчас? [y/N]: " "N"; then
    tg_token=""
    while [ -z "$tg_token" ]; do
      prompt_secret "  Токен бота из @BotFather (ввод скрыт): " tg_token || fail "Ввод прерван."
      [ -n "$tg_token" ] || warn "  Токен не может быть пустым."
    done
    tg_username=""
    while [ -z "$tg_username" ]; do
      prompt_text "  Username бота без @ (например school42_bot): " tg_username || fail "Ввод прерван."
      tg_username="${tg_username#@}"
      [ -n "$tg_username" ] || warn "  Username не может быть пустым."
    done
    tg_secret="$(generate_webhook_secret)"
    set_env_key "TELEGRAM_BOT_TOKEN" "$tg_token"
    set_env_key "TELEGRAM_BOT_USERNAME" "$tg_username"
    set_env_key "TELEGRAM_WEBHOOK_SECRET" "$tg_secret"
    TELEGRAM_TOKEN_VALUE="$tg_token"
    TELEGRAM_USERNAME_VALUE="$tg_username"
    TELEGRAM_SECRET_VALUE="$tg_secret"
    ok "Параметры Telegram записаны в .env — бот включится после пересборки."
  else
    ok "Telegram оставлен выключенным."
  fi
fi

log "Пересобираю и запускаю контейнер..."
if ! "${COMPOSE[@]}" up -d --build; then
  "${COMPOSE[@]}" logs --tail=100 || true
  rollback_hint
  fail "Сборка/запуск контейнера не удались. Код обновлён, данные не удалены; бэкап: $BACKUP_FILE"
fi

log "Ожидаю готовность базы данных..."
# mktemp creates a private 0600 file and avoids a predictable /tmp path that a
# local user could pre-create as a symlink when update.sh runs through sudo.
HEALTH_TMP="$(mktemp "${TMPDIR:-/tmp}/ic-update-health.XXXXXX")"
READY=0
for _ in $(seq 1 120); do
  if curl -fsS --max-time 3 "http://127.0.0.1:${PUBLIC_PORT}/api/health/db" >"$HEALTH_TMP" 2>/dev/null; then
    READY=1
    break
  fi
  sleep 1
done

if [ "$READY" != "1" ]; then
  "${COMPOSE[@]}" logs --tail=100 || true
  rollback_hint
  fail "Приложение не поднялось за 120 секунд. Данные не удалены. Последний бэкап: $BACKUP_FILE"
fi

SCHEMA_VERSION="$(sed -n 's/.*"schema_version":[[:space:]]*\([0-9][0-9]*\).*/\1/p' "$HEALTH_TMP" | head -n 1)"
rm -f "$HEALTH_TMP"
HEALTH_TMP=""

ok "Приложение здорово. Версия схемы БД: ${SCHEMA_VERSION:-неизвестна}"

# Вебхук Telegram: адрес берём из PUBLIC_ORIGIN, иначе из Nginx с сертификатом.
if [ -n "$TELEGRAM_TOKEN_VALUE" ]; then
  TELEGRAM_ORIGIN="$(read_env PUBLIC_ORIGIN)"
  if [ -z "$TELEGRAM_ORIGIN" ]; then
    TELEGRAM_NGINX="/etc/nginx/sites-available/interactive-calendar"
    if [ -r "$TELEGRAM_NGINX" ]; then
      TELEGRAM_SITE="$(awk '/^[[:space:]]*server_name/ {print $2; exit}' "$TELEGRAM_NGINX" | tr -d ';' || true)"
      if [ -n "$TELEGRAM_SITE" ] && [ -d "/etc/letsencrypt/live/$TELEGRAM_SITE" ]; then
        TELEGRAM_ORIGIN="https://$TELEGRAM_SITE"
      fi
    fi
  fi
  if [[ "$TELEGRAM_ORIGIN" == https://* ]]; then
    if curl -fsS --max-time 20 "https://api.telegram.org/bot${TELEGRAM_TOKEN_VALUE}/setWebhook" \
        -d "url=${TELEGRAM_ORIGIN%/}/api/telegram/webhook" \
        -d "secret_token=${TELEGRAM_SECRET_VALUE}" >/dev/null 2>&1; then
      ok "Вебхук Telegram обновлён: ${TELEGRAM_ORIGIN%/}/api/telegram/webhook"
    else
      warn "Не удалось обновить вебхук Telegram — проверьте сеть и токен бота."
    fi
  else
    warn "Вебхук Telegram не обновлён: нужен HTTPS (PUBLIC_ORIGIN или Nginx с сертификатом)."
  fi
fi

# Nginx живёт на хосте, а не в контейнере, поэтому обновляется отдельно и
# только по явной просьбе: подмена пакета — операция уровня ОС, её не стоит
# делать молча при каждом обновлении приложения.
if [ "$UPGRADE_NGINX" = "1" ]; then
  log "Обновляю системный Nginx до стабильной ветки nginx.org..."
  NGINX_UPGRADE_ARGS=(--apply --yes)
  NGINX_SITE_DOMAIN="$(awk '/^[[:space:]]*server_name/ {print $2; exit}' \
    /etc/nginx/sites-available/interactive-calendar 2>/dev/null | tr -d ';' || true)"
  if [ -n "$NGINX_SITE_DOMAIN" ]; then
    NGINX_UPGRADE_ARGS+=(--domain "$NGINX_SITE_DOMAIN")
  fi
  if SITE_DOMAIN="$NGINX_SITE_DOMAIN" ASSUME_YES=1 \
      "${SUDO_FOR_NGINX[@]}" bash "$PROJECT_DIR/scripts/nginx-upgrade.sh" "${NGINX_UPGRADE_ARGS[@]}"; then
    ok "Nginx обновлён."
  else
    warn "Обновление Nginx не завершилось. Приложение уже обновлено и работает;"
    warn "конфигурация Nginx возвращена из бэкапа. Подробности выше."
    warn "Повторить отдельно: sudo bash $PROJECT_DIR/scripts/nginx-upgrade.sh --apply"
  fi
else
  if command -v nginx >/dev/null 2>&1; then
    NGINX_HOST_VERSION="$(nginx -v 2>&1 | sed -n 's#.*nginx/\([0-9][0-9.]*\).*#\1#p' | head -n 1)"
    case "$NGINX_HOST_VERSION" in
      1.1[0-9].*|1.2[0-3].*)
        warn "Системный Nginx ${NGINX_HOST_VERSION} старше стабильной ветки nginx.org."
        echo "    Обновить одной командой: sudo bash $PROJECT_DIR/scripts/nginx-upgrade.sh --apply"
        echo "    Или вместе со следующим обновлением: bash update.sh --upgrade-nginx"
        ;;
    esac
  fi
fi

# Photos in chat/schedule are sent as JSON data URLs, so the old 1M Nginx body
# cap from earlier releases would reject real phone photos even though the app
# itself now accepts them. New installs get 8M from install.sh; patch old hosts.
NGINX_CONF="/etc/nginx/sites-available/interactive-calendar"
if [ -r "$NGINX_CONF" ] && ! grep -Eq 'client_max_body_size[[:space:]]+8M;' "$NGINX_CONF"; then
  warn "Старый конфиг Nginx ограничивает загрузку фотографий (ожидается 8M)."
  echo "    Выполните один раз:"
  echo "      sudo sed -i 's/client_max_body_size .*/client_max_body_size 8M;/' $NGINX_CONF"
  echo "      sudo nginx -t && sudo systemctl reload nginx"
fi

echo ""
echo "Обновление завершено. Бэкап до обновления: $BACKUP_FILE"
echo "Откат кода:  git checkout $PREVIOUS_COMMIT && ${COMPOSE[*]} up -d --build"
echo "Откат данных: tar xzf \"$BACKUP_FILE\" -C \"$PROJECT_DIR\" && ${COMPOSE[*]} up -d"
