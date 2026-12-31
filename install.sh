#!/usr/bin/env bash
#
# Установщик «Рабочее пространство» (Production).
#
# Одна команда на чистом Ubuntu/Debian:
#   bash <(curl -Ls https://raw.githubusercontent.com/wisoqu/Interactive-calendar/main/install.sh)
#
# Полностью неинтерактивный режим (для автоматизации/тестов):
#   bash install.sh --yes --dir /opt/interactive-calendar \
#     --domain calendar.example.ru --email admin@example.ru
#
# Прямой HTTP на порту 80, без Nginx (контейнер остаётся на 3000):
#   bash install.sh --yes --no-ssl --port 80
#
# Сразу со свежим Nginx из официального репозитория nginx.org:
#   bash install.sh --yes --domain calendar.example.ru --email admin@example.ru --nginx-stable
#
# Требуется bash 4+ (ассоциативные изменения строк, массивы). Даём понятную ошибку
# вместо синтаксической, если скрипт случайно запустили через sh.
if [ -z "${BASH_VERSION:-}" ]; then
  echo "Ошибка: установщик требует bash. Запустите: bash install.sh" >&2
  exit 1
fi

set -Eeuo pipefail

export DEBIAN_FRONTEND=noninteractive

# ------------------------------------------------------------------------------
# Оформление и журналирование
# ------------------------------------------------------------------------------
if [ -t 1 ]; then
  GREEN='\033[0;32m'; YELLOW='\033[1;33m'; CYAN='\033[0;36m'
  RED='\033[0;31m'; BOLD='\033[1m'; NC='\033[0m'
else
  GREEN=''; YELLOW=''; CYAN=''; RED=''; BOLD=''; NC=''
fi

log_info() { printf '%b\n' "${GREEN}$*${NC}"; }
log_step() { printf '%b\n' "${GREEN}$*${NC}"; }
log_ok()   { printf '%b\n' "${GREEN}  ✓ $*${NC}"; }
log_warn() { printf '%b\n' "${YELLOW}  ! $*${NC}"; }
log_err()  { printf '%b\n' "${RED}$*${NC}" >&2; }

# ------------------------------------------------------------------------------
# Значения по умолчанию (можно переопределить флагами или переменными окружения)
# ------------------------------------------------------------------------------
REPO_URL="${REPO_URL:-https://github.com/wisoqu/Interactive-calendar.git}"
INSTALL_REF="${INSTALL_REF:-main}"
DEFAULT_INSTALL_DIR="${INSTALL_DIR:-/opt/interactive-calendar}"
APP_PORT="${APP_PORT:-3000}"
PUBLIC_PORT="${PUBLIC_PORT:-}"
APP_PORT_FLAG=0
PUBLIC_PORT_FLAG=0
[ -n "$PUBLIC_PORT" ] && PUBLIC_PORT_FLAG=1
HEALTH_WAIT_SECONDS="${HEALTH_WAIT_SECONDS:-90}"

INSTALL_DIR="${INSTALL_DIR:-}"
DOMAIN_NAME="${DOMAIN:-}"
CERT_EMAIL="${CERT_EMAIL:-}"
ASSUME_YES="${ASSUME_YES:-0}"
CONFIGURE_SWAP="${CONFIGURE_SWAP:-ask}"
SKIP_SSL="${SKIP_SSL:-0}"
# TLS завершает внешний прокси/туннель (Cloudflare, nginx на другом хосте,
# cloudflared, provider-прокси): локальные Nginx и certbot не нужны, но
# приложение должно доверять X-Forwarded-* и знать свой https-адрес.
BEHIND_PROXY="${BEHIND_PROXY:-0}"
RECONFIGURE_ENV="${RECONFIGURE_ENV:-ask}"
# Стабильная ветка nginx.org вместо пакета дистрибутива (1.18 на Ubuntu 22.04).
# По умолчанию выключено: сначала ставим то, что даёт apt, и только по флагу
# подключаем вендорский репозиторий.
NGINX_STABLE="${NGINX_STABLE:-0}"

SMTP_HOST_IN="${SMTP_HOST:-}"
SMTP_PORT_IN="${SMTP_PORT:-}"
SMTP_USER_IN="${SMTP_USER:-}"
SMTP_PASS_IN="${SMTP_PASS:-}"
SMTP_FROM_IN="${SMTP_FROM:-}"

TELEGRAM_TOKEN_IN="${TELEGRAM_BOT_TOKEN:-}"
TELEGRAM_USERNAME_IN="${TELEGRAM_BOT_USERNAME:-}"
TELEGRAM_SECRET_IN="${TELEGRAM_WEBHOOK_SECRET:-}"

# Каталоги Nginx можно переопределить (используется тестовым стендом).
NGINX_SITES_AVAILABLE_DIR="${NGINX_SITES_AVAILABLE_DIR:-/etc/nginx/sites-available}"
NGINX_SITES_ENABLED_DIR="${NGINX_SITES_ENABLED_DIR:-/etc/nginx/sites-enabled}"
NGINX_CONF_D_DIR="${NGINX_CONF_D_DIR:-/etc/nginx/conf.d}"
LETSENCRYPT_LIVE_DIR="${LETSENCRYPT_LIVE_DIR:-/etc/letsencrypt/live}"

SUDO=()
COMPOSE=()
INSTALL_LOG_FILE="${INSTALL_LOG_FILE:-}"

usage() {
  cat <<'USAGE'
Использование: bash install.sh [параметры]

Параметры:
  -y, --yes                 Не задавать вопросов, использовать значения по умолчанию
      --dir ПУТЬ            Каталог установки (по умолчанию /opt/interactive-calendar)
      --domain ДОМЕН        Домен для Nginx + Let's Encrypt (например, calendar.school42.ru)
      --email АДРЕС         Email для Let's Encrypt (например, admin@school42.ru; можно пропустить)
      --port ПОРТ           Порт, на котором сайт доступен снаружи (по умолчанию 3000)
      --app-port ПОРТ       Внутренний порт контейнера (по умолчанию 3000)
      --ref ВЕТКА           Ветка или тег репозитория (по умолчанию main)
      --no-ssl              Не настраивать домен, Nginx и HTTPS (прямой HTTP)
      --behind-proxy        TLS завершает внешний прокси или туннель: без Nginx
                            и certbot, но с доверием X-Forwarded-* и https-адресом
      --nginx-stable        Обновить Nginx до стабильной ветки nginx.org
      --no-swap             Не предлагать создание файла подкачки
      --smtp-host ХОСТ      SMTP-сервер для писем восстановления пароля
      --smtp-port ПОРТ      Порт SMTP (по умолчанию 587, либо 465 для SSL)
      --smtp-user ЛОГИН     Логин почты
      --smtp-pass ПАРОЛЬ    Пароль приложения SMTP
      --smtp-from СТРОКА    Отправитель писем
      --telegram-token ТОКЕН    Токен Telegram-бота из @BotFather
      --telegram-username НИК   Username бота без @ (например school42_bot)
      --telegram-secret СЕКРЕТ  Секрет вебхука (по умолчанию генерируется)
      --reconfigure-env     Перезаписать существующий .env
  -h, --help                Показать эту справку

Примеры:
  bash install.sh
  bash install.sh --yes --domain calendar.school42.ru --email admin@school42.ru
  bash install.sh --yes --no-ssl --port 80
  bash install.sh --telegram-token 123456:AA... --telegram-username school42_bot
USAGE
}

need_arg() {
  if [ $# -lt 2 ] || [ -z "$2" ]; then
    log_err "Параметру $1 требуется значение."
    exit 2
  fi
}

while [ $# -gt 0 ]; do
  case "$1" in
    -y|--yes) ASSUME_YES=1; shift ;;
    --dir) need_arg "$@"; INSTALL_DIR="$2"; shift 2 ;;
    --domain) need_arg "$@"; DOMAIN_NAME="$2"; shift 2 ;;
    --email) need_arg "$@"; CERT_EMAIL="$2"; shift 2 ;;
    --port) need_arg "$@"; PUBLIC_PORT="$2"; PUBLIC_PORT_FLAG=1; shift 2 ;;
    --app-port) need_arg "$@"; APP_PORT="$2"; APP_PORT_FLAG=1; shift 2 ;;
    --ref) need_arg "$@"; INSTALL_REF="$2"; shift 2 ;;
    --no-ssl) SKIP_SSL=1; shift ;;
    --behind-proxy) BEHIND_PROXY=1; shift ;;
    --nginx-stable) NGINX_STABLE=1; shift ;;
    --no-swap) CONFIGURE_SWAP=0; shift ;;
    --reconfigure-env) RECONFIGURE_ENV=1; shift ;;
    --smtp-host) need_arg "$@"; SMTP_HOST_IN="$2"; shift 2 ;;
    --smtp-port) need_arg "$@"; SMTP_PORT_IN="$2"; shift 2 ;;
    --smtp-user) need_arg "$@"; SMTP_USER_IN="$2"; shift 2 ;;
    --smtp-pass) need_arg "$@"; SMTP_PASS_IN="$2"; shift 2 ;;
    --smtp-from) need_arg "$@"; SMTP_FROM_IN="$2"; shift 2 ;;
    --telegram-token) need_arg "$@"; TELEGRAM_TOKEN_IN="$2"; shift 2 ;;
    --telegram-username) need_arg "$@"; TELEGRAM_USERNAME_IN="$2"; shift 2 ;;
    --telegram-secret) need_arg "$@"; TELEGRAM_SECRET_IN="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) log_err "Неизвестный параметр: $1"; echo; usage; exit 2 ;;
  esac
done

if [ -z "$PUBLIC_PORT" ]; then
  PUBLIC_PORT="$APP_PORT"
fi

# --behind-proxy: сертификатом и портами 80/443 занимается внешний прокси,
# поэтому локальный Nginx и certbot не запускаются вообще.
if [ "$BEHIND_PROXY" = "1" ]; then
  SKIP_SSL=1
fi

# ------------------------------------------------------------------------------
# Журнал установки + понятное сообщение при ошибке
# ------------------------------------------------------------------------------
if [ -z "$INSTALL_LOG_FILE" ]; then
  if [ -w /var/log ] || [ "$(id -u)" = "0" ]; then
    INSTALL_LOG_FILE="/var/log/interactive-calendar-install.log"
  else
    INSTALL_LOG_FILE="${HOME:-/tmp}/interactive-calendar-install.log"
  fi
fi

# Дублируем весь вывод в журнал; вопросы печатаются в этот же поток (см. prompt_input).
exec > >(tee -a "$INSTALL_LOG_FILE") 2>&1

on_error() {
  local exit_code=$?
  echo
  log_err "==============================================================="
  log_err " Установка прервана (код ${exit_code})."
  log_err " Команда: ${BASH_COMMAND}"
  log_err " Журнал:  ${INSTALL_LOG_FILE}"
  if [ -n "${INSTALL_DIR:-}" ] && [ -d "${INSTALL_DIR:-}" ]; then
    log_err " Логи:    cd ${INSTALL_DIR} && docker compose logs --tail=100"
    log_err " Git:     cd ${INSTALL_DIR} && git status"
  fi
  log_err "==============================================================="
  exit "$exit_code"
}
trap on_error ERR

# ------------------------------------------------------------------------------
# Ввод с терминала.
#
# Вопросы печатаются в stdout (тот же поток, что и остальной вывод установщика,
# включая tee в журнал) — так строки не перемешиваются. Читаем при этом из
# /dev/tty (fd 3), потому что при `curl | bash` stdin занят текстом скрипта.
# ------------------------------------------------------------------------------
HAS_TTY=0
if [ "$ASSUME_YES" != "1" ]; then
  if { exec 3<>/dev/tty; } 2>/dev/null; then
    HAS_TTY=1
  fi
fi

if [ "$ASSUME_YES" != "1" ] && [ "$HAS_TTY" != "1" ]; then
  log_err "Нет доступного терминала для интерактивных вопросов."
  log_err "Запустите установщик с --yes и параметрами, например:"
  log_err "  bash install.sh --yes --domain calendar.example.ru --email admin@example.ru"
  exit 2
fi

prompt_input() {
  local prompt_text="$1"
  local var_name="$2"
  local default_val="${3:-}"
  local input_val=""

  if [ "$ASSUME_YES" = "1" ]; then
    printf -v "$var_name" '%s' "$default_val"
    return 0
  fi

  printf "%b" "$prompt_text"
  if ! IFS= read -r input_val <&3; then
    printf "\n"
    log_err "Ввод с терминала прерван."
    exit 2
  fi

  if [ -z "$input_val" ] && [ -n "$default_val" ]; then
    input_val="$default_val"
  fi
  printf -v "$var_name" '%s' "$input_val"
}

prompt_secret() {
  local prompt_text="$1"
  local var_name="$2"
  local input_val=""

  if [ "$ASSUME_YES" = "1" ]; then
    printf -v "$var_name" ''
    return 0
  fi

  printf "%b" "$prompt_text"
  if ! IFS= read -rs input_val <&3; then
    printf "\n"
    log_err "Ввод с терминала прерван."
    exit 2
  fi
  printf "\n"
  printf -v "$var_name" '%s' "$input_val"
}

ask_yes_no() {
  local prompt_text="$1"
  local default_val="${2:-Y}"
  local answer=""
  prompt_input "$prompt_text" answer "$default_val"
  [[ "$answer" =~ ^[YyДд] ]]
}

# ------------------------------------------------------------------------------
# Вспомогательные функции .env, домена и валидации
# ------------------------------------------------------------------------------
format_env_val() {
  local val="$1"
  if [ -z "$val" ]; then
    printf ''
  elif [[ "$val" =~ ^[a-zA-Z0-9._@:/+-]+$ ]]; then
    printf '%s' "$val"
  elif [[ "$val" == *'$'* || "$val" == *'`'* ]] && [[ "$val" != *"'"* ]]; then
    # Single quotes stop Docker Compose from interpolating $VAR in env_file.
    printf "'%s'" "$val"
  else
    val="${val//\\/\\\\}"
    val="${val//\"/\\\"}"
    printf '"%s"' "$val"
  fi
}

normalize_domain() {
  local raw="$1"
  raw="${raw#"${raw%%[![:space:]]*}"}"
  raw="${raw%"${raw##*[![:space:]]}"}"
  raw="${raw#http://}"
  raw="${raw#https://}"
  raw="${raw%%/*}"
  raw="${raw%%:*}"
  raw="${raw,,}"
  printf '%s' "$raw"
}

is_valid_domain() {
  [[ "$1" =~ ^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$ ]]
}

is_valid_email() {
  [[ "$1" =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]]
}

# Port 80 is the default HTTP port and is conventionally omitted in URLs.
format_http_url() {
  local host="$1"
  local port="$2"
  if [ "$port" = "80" ]; then
    printf 'http://%s' "$host"
  else
    printf 'http://%s:%s' "$host" "$port"
  fi
}

# Direct HTTP mode publishes the app on BIND_HOST=0.0.0.0:PUBLIC_PORT.
# Nginx/HTTPS mode publishes on loopback and must not be opened to the internet.
open_direct_http_port() {
  local port="$1"
  if command -v ufw >/dev/null 2>&1 && "${SUDO[@]}" ufw status 2>/dev/null | grep -q "Status: active"; then
    "${SUDO[@]}" ufw allow "${port}/tcp" >/dev/null 2>&1 || true
    log_ok "В UFW открыт порт ${port}/tcp."
  fi
  if command -v firewall-cmd >/dev/null 2>&1 && "${SUDO[@]}" firewall-cmd --state >/dev/null 2>&1; then
    "${SUDO[@]}" firewall-cmd --permanent --add-port="${port}/tcp" >/dev/null 2>&1 || true
    "${SUDO[@]}" firewall-cmd --reload >/dev/null 2>&1 || true
    log_ok "В firewalld открыт порт ${port}/tcp."
  fi
}

# apt может быть заблокирован unattended-upgrades сразу после загрузки VPS.
# DPkg::Lock::Timeout заставляет сам apt ждать освобождения блокировки, а не
# падать через секунду; повторные попытки страхуют от таймаутов и сетевых сбоев.
APT_LOCK_TIMEOUT="${APT_LOCK_TIMEOUT:-300}"
APT_RETRY_DELAY="${APT_RETRY_DELAY:-10}"

apt_get() {
  "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive apt-get \
    -o "DPkg::Lock::Timeout=${APT_LOCK_TIMEOUT}" \
    -o "Acquire::Retries=3" "$@"
}

apt_update() {
  local attempt
  for attempt in 1 2 3; do
    if apt_get update -qq; then
      return 0
    fi
    log_warn "apt-get update не удался (попытка ${attempt}/3), ждём ${APT_RETRY_DELAY} секунд..."
    sleep "$APT_RETRY_DELAY"
  done
  return 1
}

DPKG_REPAIRED=0

# Прерванное обновление (reboot/OOM/ручной Ctrl+C) оставляет dpkg в состоянии
# «dpkg was interrupted». Лечится ровно одной командой: dpkg --configure -a.
repair_dpkg() {
  [ "$DPKG_REPAIRED" = "1" ] && return 0
  DPKG_REPAIRED=1
  log_warn "Обнаружена незавершённая операция dpkg (dpkg was interrupted)."
  log_warn "Исправляю: dpkg --configure -a (обычно занимает меньше минуты)..."
  local attempt
  for attempt in 1 2 3; do
    if "${SUDO[@]}" env DEBIAN_FRONTEND=noninteractive dpkg \
      --force-confdef --force-confold --configure -a </dev/null; then
      log_ok "Состояние dpkg исправлено, повторяю установку пакетов."
      return 0
    fi
    log_warn "dpkg --configure -a не удался (попытка ${attempt}/3), ждём ${APT_RETRY_DELAY} секунд..."
    sleep "$APT_RETRY_DELAY"
  done
  log_err "Не удалось исправить dpkg автоматически. Выполните вручную: sudo dpkg --configure -a"
  return 1
}

apt_install() {
  local attempt delay="$APT_RETRY_DELAY" output
  for attempt in 1 2 3 4; do
    if output="$(apt_get install -y -qq "$@" 2>&1)"; then
      if [ -n "$output" ]; then printf '%s\n' "$output" >&2; fi
      return 0
    fi
    if [ -n "$output" ]; then printf '%s\n' "$output" >&2; fi
    if printf '%s' "$output" | grep -qiE "dpkg was interrupted|dpkg --configure -a"; then
      repair_dpkg || true
      continue
    fi
    if [ "$attempt" -lt 4 ]; then
      log_warn "apt-get install не удался (попытка ${attempt}/4)."
      log_warn "Возможно, пакетами занят unattended-upgrades — ждём ${delay} секунд..."
      sleep "$delay"
      delay=$(( delay * 2 ))
    fi
  done
  return 1
}

read_env_value() {
  local file="$1"
  local key="$2"
  [ -f "$file" ] || return 0
  awk -F= -v k="$key" '
    $1 == k {
      sub(/^[^=]*=/, "");
      gsub(/^"|"$/, "");
      print;
      exit
    }
  ' "$file"
}

set_env_key() {
  local file="$1"
  local key="$2"
  local value="$3"
  local tmp_file
  tmp_file="$(mktemp)"
  if [ -f "$file" ]; then
    awk -v k="$key" -v v="$value" '
      BEGIN { replaced = 0 }
      $0 ~ ("^" k "=") { print k "=" v; replaced = 1; next }
      { print }
      END { if (!replaced) print k "=" v }
    ' "$file" > "$tmp_file"
  else
    printf '%s=%s\n' "$key" "$value" > "$tmp_file"
  fi
  mv "$tmp_file" "$file"
  chmod 600 "$file"
}

# Случайный секрет вебхука Telegram без внешних зависимостей.
generate_webhook_secret() {
  local out=""
  out="$(LC_ALL=C tr -dc 'a-f0-9' < /dev/urandom 2>/dev/null | head -c 32 || true)"
  if [ -z "$out" ]; then
    out="$(date +%s)$$"
  fi
  printf '%s' "$out"
}

# Добавляет ключ только если его ещё нет (не перетирает существующую настройку).
ensure_env_key() {
  local file="$1"
  local key="$2"
  local value="$3"
  if ! grep -q "^${key}=" "$file" 2>/dev/null; then
    set_env_key "$file" "$key" "$value"
  fi
}

# ------------------------------------------------------------------------------
# Баннер и проверка прав
# ------------------------------------------------------------------------------
echo
log_info "================================================================="
log_info "${BOLD}   Установщик «Рабочее пространство» (Production)   ${NC}"
log_info "================================================================="
echo "  Журнал установки: ${INSTALL_LOG_FILE}"
echo ""

if [ "$(id -u)" -ne 0 ]; then
  if command -v sudo >/dev/null 2>&1; then
    SUDO=(sudo)
    log_warn "Скрипт запущен не от root — системные команды выполняются через sudo."
  else
    log_err "Ошибка: запустите скрипт от имени root или установите пакет sudo."
    exit 1
  fi
fi

update_nginx_proxy_port() {
  local conf="$1"
  local port="$2"
  [ -f "$conf" ] || return 0
  if grep -q "proxy_pass http://127.0.0.1:${port};" "$conf"; then
    return 0
  fi
  # Existing installations keep their vhost, but a changed PUBLIC_PORT must
  # also update the upstream, otherwise Nginx would keep proxying to the old
  # container port.
  "${SUDO[@]}" sed -i -E \
    "s#proxy_pass http://127\\.0\\.0\\.1:[0-9]+;#proxy_pass http://127.0.0.1:${port};#" \
    "$conf"
  log_ok "Nginx направлен на новый порт ${port}."
}

# Certbot creates the 443 server block separately from the HTTP vhost written
# below, so `server_tokens off;` inside one server block would not hide the
# version on the HTTPS side. This drop-in lives in the http context and is
# inherited by every server block, including the one Certbot adds later.
write_nginx_security_conf() {
  local security_conf="${NGINX_CONF_D_DIR}/interactive-calendar-security.conf"
  "${SUDO[@]}" mkdir -p "$NGINX_CONF_D_DIR"
  "${SUDO[@]}" tee "$security_conf" >/dev/null <<'EOF'
# Managed by Interactive Calendar install.sh. Do not edit by hand.
# Hide the Nginx version on HTTP *and* HTTPS error pages. Certbot creates the
# TLS server block after this file, so keeping the directive at http scope is
# what makes it apply to both.
server_tokens off;
EOF
}

is_valid_port() {
  [[ "$1" =~ ^[0-9]+$ ]] && [ "$1" -ge 1 ] && [ "$1" -le 65535 ]
}

require_valid_port() {
  local label="$1"
  local value="$2"
  if ! is_valid_port "$value"; then
    log_err "Ошибка: некорректный ${label} «${value}» (ожидается 1–65535)."
    exit 2
  fi
}

require_internal_port() {
  require_valid_port "порт контейнера" "$APP_PORT"
  if [ "$APP_PORT" -lt 1024 ]; then
    log_err "Ошибка: внутренний порт контейнера не может быть ниже 1024 (${APP_PORT})."
    log_err "Оставьте PORT=3000 и публикуйте сайт на 80 через --port 80."
    exit 2
  fi
}

require_internal_port
require_valid_port "порт сайта" "$PUBLIC_PORT"
ensure_public_port_is_not_nginx() {
  if [ "$SKIP_SSL" != "1" ] && [ "$BEHIND_PROXY" != "1" ] && [ -n "$DOMAIN_NAME" ] && { [ "$PUBLIC_PORT" = "80" ] || [ "$PUBLIC_PORT" = "443" ]; }; then
    log_err "Ошибка: для HTTPS порты 80/443 занимает Nginx."
    log_err "Оставьте --port 3000 (или другой свободный порт) и используйте домен;"
    log_err "прямой HTTP на порту 80 настраивается так: --no-ssl --port 80."
    # Установка, которая сейчас отдаёт сайт прямо с порта 80, переезжает на
    # Nginx так: контейнер уходит на свободный порт, Nginx занимает 80/443.
    EMAIL_HINT=""
    if [ -n "${CERT_EMAIL:-}" ]; then EMAIL_HINT=" --email ${CERT_EMAIL}"; fi
    log_err "Готовая команда перехода на Nginx и HTTPS (данные и .env сохраняются):"
    echo -e "    ${BOLD}sudo bash ${INSTALL_DIR:-$DEFAULT_INSTALL_DIR}/install.sh --yes --domain ${DOMAIN_NAME} --port 3000${EMAIL_HINT}${NC}"
    exit 2
  fi
}
ensure_public_port_is_not_nginx

if [ -n "$DOMAIN_NAME" ]; then
  DOMAIN_NAME="$(normalize_domain "$DOMAIN_NAME")"
  if ! is_valid_domain "$DOMAIN_NAME"; then
    log_err "Ошибка: некорректное доменное имя «${DOMAIN_NAME}»."
    exit 2
  fi
fi

# ------------------------------------------------------------------------------
# Шаг 1. Проверка ресурсов: ОЗУ и SWAP для бюджетных VPS
# ------------------------------------------------------------------------------
log_step "[1/6] Проверка ресурсов сервера..."
if [ -f /proc/meminfo ]; then
  TOTAL_RAM_MB=$(awk '/MemTotal/ {printf "%d", $2/1024}' /proc/meminfo)
  TOTAL_SWAP_MB=$(awk '/SwapTotal/ {printf "%d", $2/1024}' /proc/meminfo)
  printf '%b\n' "  Обнаружено ОЗУ: ${BOLD}${TOTAL_RAM_MB} МБ${NC} | SWAP (подкачка): ${BOLD}${TOTAL_SWAP_MB} МБ${NC}"

  if [ "$TOTAL_RAM_MB" -lt 1800 ] && [ "$TOTAL_SWAP_MB" -lt 512 ] && [ "$CONFIGURE_SWAP" != "0" ]; then
    log_warn "На сервере менее 2 ГБ ОЗУ и не настроен SWAP."
    echo "  Для быстрой и безошибочной сборки проекта на недорогом VPS рекомендуется добавить 2 ГБ SWAP."
    if [ "$CONFIGURE_SWAP" = "1" ] || ask_yes_no "  ${YELLOW}Создать файл подкачки (swap) на 2 ГБ? [Y/n]: ${NC}" "Y"; then
      if [ ! -f /swapfile ]; then
        echo "  Создание /swapfile (2 ГБ)..."
        if "${SUDO[@]}" fallocate -l 2G /swapfile 2>/dev/null || "${SUDO[@]}" dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none; then
          "${SUDO[@]}" chmod 600 /swapfile
          if "${SUDO[@]}" mkswap /swapfile >/dev/null 2>&1 && "${SUDO[@]}" swapon /swapfile >/dev/null 2>&1; then
            if ! grep -q '^/swapfile' /etc/fstab 2>/dev/null; then
              echo '/swapfile none swap sw 0 0' | "${SUDO[@]}" tee -a /etc/fstab >/dev/null
            fi
            log_ok "Файл подкачки SWAP (2 ГБ) подключен."
          else
            "${SUDO[@]}" rm -f /swapfile || true
            log_warn "Хостинг не разрешает создание SWAP. Продолжаем без него."
          fi
        else
          log_warn "Не удалось создать /swapfile. Продолжаем без SWAP."
        fi
      else
        log_warn "Файл /swapfile уже существует, пропускаем создание."
      fi
    fi
  fi
fi
echo ""

# ------------------------------------------------------------------------------
# Шаг 2. Системные пакеты: git, curl, Docker, Docker Compose
# ------------------------------------------------------------------------------
log_step "[2/6] Проверка системных пакетов (Git, Docker, Docker Compose)..."

if ! command -v git >/dev/null 2>&1 || ! command -v curl >/dev/null 2>&1; then
  if command -v apt-get >/dev/null 2>&1; then
    echo "  Устанавливаем базовые утилиты (git, curl, ca-certificates)..."
    apt_update || true
    apt_install git curl ca-certificates
  else
    log_err "Ошибка: установите пакеты git и curl вручную и повторите запуск."
    exit 1
  fi
fi

if ! command -v docker >/dev/null 2>&1; then
  log_warn "Docker не установлен на этом сервере."
  if [ "$ASSUME_YES" = "1" ] || ask_yes_no "  ${YELLOW}Docker не установлен. Установить его автоматически? [Y/n]: ${NC}" "Y"; then
    if ! curl -fsSL https://get.docker.com | "${SUDO[@]}" sh; then
      log_err "Не удалось установить Docker через get.docker.com."
      log_err "Установите Docker вручную: https://docs.docker.com/engine/install/"
      exit 1
    fi
    if command -v systemctl >/dev/null 2>&1; then
      "${SUDO[@]}" systemctl enable --now docker || true
    fi
    log_ok "Docker установлен."
  else
    log_err "Установка прервана: для работы приложения необходим Docker."
    exit 1
  fi
else
  if command -v systemctl >/dev/null 2>&1; then
    "${SUDO[@]}" systemctl enable --now docker >/dev/null 2>&1 || true
  fi
fi

DOCKER=()
if ! docker info >/dev/null 2>&1; then
  DOCKER=("${SUDO[@]}")
fi

if "${DOCKER[@]}" docker compose version >/dev/null 2>&1; then
  COMPOSE=("${DOCKER[@]}" docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE=("${DOCKER[@]}" docker-compose)
else
  if command -v apt-get >/dev/null 2>&1; then
    echo "  Устанавливаем плагин Docker Compose..."
    apt_update || true
    if apt_install docker-compose-plugin >/dev/null 2>&1 \
      && "${DOCKER[@]}" docker compose version >/dev/null 2>&1; then
      COMPOSE=("${DOCKER[@]}" docker compose)
    elif apt_install docker-compose-v2 >/dev/null 2>&1 \
      && "${DOCKER[@]}" docker compose version >/dev/null 2>&1; then
      COMPOSE=("${DOCKER[@]}" docker compose)
    elif apt_install docker-compose >/dev/null 2>&1 \
      && command -v docker-compose >/dev/null 2>&1; then
      COMPOSE=("${DOCKER[@]}" docker-compose)
    else
      log_err "Ошибка: не удалось установить Docker Compose. Установите docker-compose-plugin вручную."
      exit 1
    fi
  else
    log_err "Ошибка: плагин Docker Compose не найден. Установите docker-compose-plugin."
    exit 1
  fi
fi
log_ok "Инструменты готовы (${COMPOSE[*]})."
echo ""

# ------------------------------------------------------------------------------
# Шаг 3. Каталог установки и загрузка исходного кода
# ------------------------------------------------------------------------------
log_step "[3/6] Загрузка приложения..."

if [ -z "$INSTALL_DIR" ]; then
  prompt_input "${YELLOW}  Папка установки [Enter = ${DEFAULT_INSTALL_DIR}]: ${NC}" INSTALL_DIR "$DEFAULT_INSTALL_DIR"
fi
if [ -z "$INSTALL_DIR" ]; then
  INSTALL_DIR="$DEFAULT_INSTALL_DIR"
fi

if [ -d "$INSTALL_DIR/.git" ]; then
  echo "  Каталог ${INSTALL_DIR} уже содержит репозиторий. Обновляем код (ref: ${INSTALL_REF})..."
  if [ -n "${SUDO[*]}" ]; then
    "${SUDO[@]}" chown -R "$(id -u):$(id -g)" "$INSTALL_DIR"
  fi
  git -c "safe.directory=$INSTALL_DIR" -C "$INSTALL_DIR" fetch --prune origin "$INSTALL_REF"
  git -c "safe.directory=$INSTALL_DIR" -C "$INSTALL_DIR" checkout "$INSTALL_REF"
  git -c "safe.directory=$INSTALL_DIR" -C "$INSTALL_DIR" pull --ff-only origin "$INSTALL_REF"
elif [ -d "$INSTALL_DIR" ] && [ -n "$(ls -A "$INSTALL_DIR" 2>/dev/null)" ]; then
  if [ ! -f "$INSTALL_DIR/package.json" ] || [ ! -f "$INSTALL_DIR/server.ts" ]; then
    log_err "Каталог ${INSTALL_DIR} не пуст и не похож на проект Interactive Calendar."
    log_err "Укажите другой каталог через --dir или очистите его вручную."
    exit 1
  fi
  log_warn "Каталог ${INSTALL_DIR} уже существует — используем текущие файлы (git-обновление пропущено)."
else
  "${SUDO[@]}" mkdir -p "$(dirname "$INSTALL_DIR")"
  "${SUDO[@]}" git clone --branch "$INSTALL_REF" --single-branch "$REPO_URL" "$INSTALL_DIR"
fi

if [ -n "${SUDO[*]}" ]; then
  "${SUDO[@]}" chown -R "$(id -u):$(id -g)" "$INSTALL_DIR"
fi

cd "$INSTALL_DIR"
mkdir -p "$INSTALL_DIR/data"
log_ok "Исходный код подготовлен в ${INSTALL_DIR}."
echo ""

# ------------------------------------------------------------------------------
# Шаг 4. Настройка .env и почты SMTP
# ------------------------------------------------------------------------------
log_step "[4/6] Настройка параметров окружения и почты (SMTP)..."

ENV_FILE="$INSTALL_DIR/.env"

if [ -f "$ENV_FILE" ]; then
  EXISTING_PORT="$(read_env_value "$ENV_FILE" PORT)"
  if [ "$APP_PORT_FLAG" != "1" ] && is_valid_port "$EXISTING_PORT"; then
    APP_PORT="$EXISTING_PORT"
  fi
  EXISTING_PUBLIC_PORT="$(read_env_value "$ENV_FILE" PUBLIC_PORT)"
  if [ "$PUBLIC_PORT_FLAG" != "1" ]; then
    if is_valid_port "$EXISTING_PUBLIC_PORT"; then
      PUBLIC_PORT="$EXISTING_PUBLIC_PORT"
    elif [ "$APP_PORT_FLAG" != "1" ]; then
      # Old .env files only had PORT; keep the previous public address.
      PUBLIC_PORT="$APP_PORT"
    fi
  fi
  SMTP_USER_SAVED="$(read_env_value "$ENV_FILE" SMTP_USER)"
fi
SMTP_USER_SAVED="${SMTP_USER_SAVED:-$SMTP_USER_IN}"

# Если SMTP-параметры переданы флагами, файл .env нужно пересобрать.
if [ -n "$SMTP_HOST_IN$SMTP_USER_IN$SMTP_PASS_IN" ]; then
  RECONFIGURE_ENV=1
fi

CONFIGURE_ENV="Y"
if [ -f "$ENV_FILE" ] && [ "$RECONFIGURE_ENV" != "1" ]; then
  if [ "$ASSUME_YES" = "1" ]; then
    CONFIGURE_ENV="N"
  elif ! ask_yes_no "${YELLOW}  Файл .env уже существует. Перенастроить его заново? [y/N]: ${NC}" "N"; then
    CONFIGURE_ENV="N"
  fi
fi

if [ "$CONFIGURE_ENV" = "N" ]; then
  echo "  Сохранена текущая конфигурация .env."
fi

# Порт сайта — это порт на хосте, который открывает пользователь. Внутри
# контейнера Node всегда слушает APP_PORT (по умолчанию 3000), поэтому даже
# публикация на 80 не требует запускать приложение от root.
if [ "$CONFIGURE_ENV" = "Y" ] && [ "$PUBLIC_PORT_FLAG" != "1" ] && [ "$ASSUME_YES" != "1" ]; then
  echo "  --- Порт сайта ---"
  echo "  Снаружи сайт будет доступен на этом порту; контейнер слушает ${APP_PORT}."
  while true; do
    port_input=""
    prompt_input "  Порт сайта [Enter = ${PUBLIC_PORT}]: " port_input "$PUBLIC_PORT"
    if is_valid_port "$port_input"; then
      PUBLIC_PORT="$port_input"
      break
    fi
    log_err "  Введите корректный номер порта (от 1 до 65535)."
  done
fi
require_internal_port
require_valid_port "порт сайта" "$PUBLIC_PORT"
ensure_public_port_is_not_nginx

SMTP_HOST_VALUE=""
SMTP_PORT_VALUE="587"
SMTP_USER_VALUE=""
SMTP_PASS_VALUE=""
SMTP_FROM_VALUE=""
SMTP_SECURE_VALUE="false"

# Telegram is optional: without a token the bot stays off, the frontend hides
# its card entirely and the webhook endpoint answers 503.
TELEGRAM_TOKEN_VALUE="${TELEGRAM_TOKEN_IN:-$(read_env_value "$ENV_FILE" TELEGRAM_BOT_TOKEN)}"
TELEGRAM_USERNAME_VALUE="${TELEGRAM_USERNAME_IN:-$(read_env_value "$ENV_FILE" TELEGRAM_BOT_USERNAME)}"
TELEGRAM_SECRET_VALUE="${TELEGRAM_SECRET_IN:-$(read_env_value "$ENV_FILE" TELEGRAM_WEBHOOK_SECRET)}"

if [ "$CONFIGURE_ENV" = "Y" ]; then
  echo "  --- Отправка писем (сброс пароля по email) ---"
  echo "  Необязательно: без SMTP календарь работает, но коды сброса пароля не отправляются."
  echo "  Нужен «пароль приложения» почтового сервиса, а не обычный пароль."

  SMTP_WANTED=0
  if [ -n "$SMTP_HOST_IN$SMTP_USER_IN$SMTP_PASS_IN" ]; then
    SMTP_WANTED=1
  elif [ "$ASSUME_YES" != "1" ] && ask_yes_no "  Настроить отправку писем сейчас? [y/N]: " "N"; then
    SMTP_WANTED=1
  fi

  if [ "$SMTP_WANTED" = "1" ]; then
    echo "  Подсказка: Gmail — smtp.gmail.com:587, Яндекс — smtp.yandex.ru:465, Mail.ru — smtp.mail.ru:465."
    echo ""

    smtp_host="$SMTP_HOST_IN"
    while [ -z "$smtp_host" ]; do
      if [ "$ASSUME_YES" = "1" ]; then
        log_err "  В неинтерактивном режиме с SMTP требуется --smtp-host."
        exit 2
      fi
      prompt_input "  SMTP-сервер (например, smtp.yandex.ru): " smtp_host ""
      if [ -z "$smtp_host" ]; then
        log_err "  SMTP-сервер не может быть пустым."
      fi
    done
    SMTP_HOST_VALUE="$smtp_host"

    default_smtp_port="${SMTP_PORT_IN:-587}"
    if [ -z "${SMTP_PORT_IN:-}" ] && { [[ "$smtp_host" == *yandex* ]] || [[ "$smtp_host" == *mail.ru* ]]; }; then
      default_smtp_port="465"
    fi

    while true; do
      smtp_port="$default_smtp_port"
      if [ -z "${SMTP_PORT_IN:-}" ] && [ "$ASSUME_YES" != "1" ]; then
        prompt_input "  Порт SMTP [Enter = ${default_smtp_port}]: " smtp_port "$default_smtp_port"
      fi
      if [[ "$smtp_port" =~ ^[0-9]+$ ]] && [ "$smtp_port" -ge 1 ] && [ "$smtp_port" -le 65535 ]; then
        break
      fi
      log_err "  Введите корректный номер порта (от 1 до 65535)."
      SMTP_PORT_IN=""
      default_smtp_port="587"
    done
    SMTP_PORT_VALUE="$smtp_port"

    smtp_user="$SMTP_USER_IN"
    while [ -z "$smtp_user" ]; do
      prompt_input "  Логин почты (например, school42@gmail.com): " smtp_user ""
      if [ "$ASSUME_YES" = "1" ] && [ -z "$smtp_user" ]; then
        log_err "  В неинтерактивном режиме с SMTP_HOST требуется --smtp-user."
        exit 2
      fi
    done
    SMTP_USER_VALUE="$smtp_user"
    SMTP_USER_SAVED="$smtp_user"

    smtp_pass="$SMTP_PASS_IN"
    while [ -z "$smtp_pass" ]; do
      prompt_secret "  Пароль приложения SMTP (ввод скрыт): " smtp_pass
      if [ "$ASSUME_YES" = "1" ] && [ -z "$smtp_pass" ]; then
        log_err "  В неинтерактивном режиме с SMTP_HOST требуется --smtp-pass."
        exit 2
      fi
    done
    SMTP_PASS_VALUE="$smtp_pass"

    default_from="Рабочее пространство <${smtp_user}>"
    smtp_from="$SMTP_FROM_IN"
    if [ -z "$smtp_from" ]; then
      prompt_input "  Отправитель письма [Enter = ${default_from}]: " smtp_from "$default_from"
    fi
    if [ -z "$smtp_from" ]; then
      smtp_from="$default_from"
    fi
    SMTP_FROM_VALUE="$smtp_from"

    if [ "$SMTP_PORT_VALUE" = "465" ]; then
      SMTP_SECURE_VALUE="true"
    fi
    log_ok "Параметры почты сохранены."
  else
    SMTP_FROM_VALUE="Рабочее пространство <no-reply@example.com>"
    echo "  Почта не настроена — сброс пароля по email будет недоступен."
  fi

  echo ""
  echo "  --- Telegram-бот (необязательно) ---"
  echo "  Бот присылает дайджест того, что участник и так видит в своём календаре."
  echo "  Нужны токен из @BotFather и username бота. Пока бот не настроен, его"
  echo "  карточка в интерфейсе не показывается и данные никуда не уходят."

  TELEGRAM_WANTED=0
  TELEGRAM_TOKEN_WAS_EMPTY=0
  if [ -z "$TELEGRAM_TOKEN_VALUE" ]; then
    TELEGRAM_TOKEN_WAS_EMPTY=1
  fi
  if [ -n "$TELEGRAM_TOKEN_VALUE" ]; then
    # Re-run (or flags): keep what the operator already configured instead of
    # asking for the same token again.
    TELEGRAM_WANTED=1
    echo "  Telegram уже настроен — оставляю параметры из .env."
  elif [ "$ASSUME_YES" != "1" ] && ask_yes_no "  Настроить Telegram-бота сейчас? [y/N]: " "N"; then
    TELEGRAM_WANTED=1
  fi

  if [ "$TELEGRAM_WANTED" = "1" ]; then
    tg_token="$TELEGRAM_TOKEN_VALUE"
    while [ -z "$tg_token" ]; do
      if [ "$ASSUME_YES" = "1" ]; then
        log_err "  В неинтерактивном режиме с Telegram требуется --telegram-token."
        exit 2
      fi
      prompt_secret "  Токен бота из @BotFather (ввод скрыт): " tg_token
      if [ -z "$tg_token" ]; then
        log_err "  Токен не может быть пустым."
      fi
    done
    TELEGRAM_TOKEN_VALUE="$tg_token"

    tg_username="$TELEGRAM_USERNAME_VALUE"
    while [ -z "$tg_username" ]; do
      if [ "$ASSUME_YES" = "1" ]; then
        # Never spin on an unanswerable prompt: a non-interactive run needs the
        # flag instead of a hanging loop.
        log_err "  В неинтерактивном режиме с Telegram требуется --telegram-username."
        exit 2
      fi
      prompt_input "  Username бота без @ (например school42_bot): " tg_username ""
      tg_username="${tg_username#@}"
      if [ -z "$tg_username" ]; then
        log_err "  Username не может быть пустым."
      fi
    done
    # Flags may arrive as "@bot"; the stored handle must be bare so that
    # t.me/<username>?start=... stays a valid deep link.
    TELEGRAM_USERNAME_VALUE="${tg_username#@}"

    # Ask for the webhook secret only when the token is brand new; an existing
    # installation keeps its secret untouched.
    if [ "$TELEGRAM_TOKEN_WAS_EMPTY" = "1" ] && [ -z "$TELEGRAM_SECRET_VALUE" ] && [ "$ASSUME_YES" != "1" ]; then
      prompt_input "  Секрет вебхука [Enter = сгенерировать]: " TELEGRAM_SECRET_VALUE ""
    fi
    if [ -z "$TELEGRAM_SECRET_VALUE" ]; then
      TELEGRAM_SECRET_VALUE="$(generate_webhook_secret)"
    fi
    log_ok "Параметры Telegram сохранены."
  else
    echo "  Telegram-бот не настроен — карточка Telegram в интерфейсе скрыта."
  fi

  {
    echo "NODE_ENV=production"
    echo "PORT=${APP_PORT}"
    echo "PUBLIC_PORT=${PUBLIC_PORT}"
    echo "BIND_HOST=0.0.0.0"
    echo "LISTEN_HOST=0.0.0.0"
    if [ "$BEHIND_PROXY" = "1" ]; then
      echo "TRUST_PROXY=1"
      if [ -n "$DOMAIN_NAME" ]; then
        echo "PUBLIC_ORIGIN=https://${DOMAIN_NAME}"
      fi
    else
      echo "TRUST_PROXY=0"
    fi
    echo "SQLITE_DB_PATH=/app/data/calendar_db.sqlite"
    echo "SMTP_HOST=$(format_env_val "$SMTP_HOST_VALUE")"
    echo "SMTP_PORT=${SMTP_PORT_VALUE}"
    echo "SMTP_USER=$(format_env_val "$SMTP_USER_VALUE")"
    echo "SMTP_PASS=$(format_env_val "$SMTP_PASS_VALUE")"
    echo "SMTP_FROM=$(format_env_val "$SMTP_FROM_VALUE")"
    echo "SMTP_SECURE=${SMTP_SECURE_VALUE}"
    echo "TELEGRAM_BOT_TOKEN=$(format_env_val "$TELEGRAM_TOKEN_VALUE")"
    echo "TELEGRAM_BOT_USERNAME=$(format_env_val "$TELEGRAM_USERNAME_VALUE")"
    echo "TELEGRAM_WEBHOOK_SECRET=$(format_env_val "$TELEGRAM_SECRET_VALUE")"
  } > "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  log_ok "Файл .env сформирован."
else
  # Существующий .env: сохраняем порт, SMTP и настройки прокси нетронутыми,
  # добавляя только отсутствующие ключи (важно при обновлении уже настроенного сервера).
  ensure_env_key "$ENV_FILE" "NODE_ENV" "production"
  if [ "$APP_PORT_FLAG" = "1" ]; then
    set_env_key "$ENV_FILE" "PORT" "$APP_PORT"
  fi
  if [ "$PUBLIC_PORT_FLAG" = "1" ]; then
    set_env_key "$ENV_FILE" "PUBLIC_PORT" "$PUBLIC_PORT"
  fi
  ensure_env_key "$ENV_FILE" "PORT" "$APP_PORT"
  ensure_env_key "$ENV_FILE" "PUBLIC_PORT" "$PUBLIC_PORT"
  ensure_env_key "$ENV_FILE" "BIND_HOST" "0.0.0.0"
  ensure_env_key "$ENV_FILE" "LISTEN_HOST" "0.0.0.0"
  ensure_env_key "$ENV_FILE" "TRUST_PROXY" "0"
  ensure_env_key "$ENV_FILE" "SQLITE_DB_PATH" "/app/data/calendar_db.sqlite"
  # Surfacing the keys makes the optional bot discoverable on old installs
  # without ever overwriting a token the operator already provided.
  ensure_env_key "$ENV_FILE" "TELEGRAM_BOT_TOKEN" ""
  ensure_env_key "$ENV_FILE" "TELEGRAM_BOT_USERNAME" ""
  ensure_env_key "$ENV_FILE" "TELEGRAM_WEBHOOK_SECRET" ""
  # Explicit flags always win, so a bot can be added to a running server
  # without re-running the whole questionnaire.
  if [ -n "$TELEGRAM_TOKEN_IN" ]; then
    set_env_key "$ENV_FILE" "TELEGRAM_BOT_TOKEN" "$TELEGRAM_TOKEN_VALUE"
    set_env_key "$ENV_FILE" "TELEGRAM_BOT_USERNAME" "$TELEGRAM_USERNAME_VALUE"
    if [ -n "$TELEGRAM_SECRET_VALUE" ]; then
      set_env_key "$ENV_FILE" "TELEGRAM_WEBHOOK_SECRET" "$TELEGRAM_SECRET_VALUE"
    fi
    log_ok "Параметры Telegram записаны в .env."
  fi
  if [ "$SKIP_SSL" = "1" ]; then
    # Switching an existing installation from Nginx/HTTPS to direct HTTP:
    # the app must be published on all interfaces and must not trust proxy
    # headers. Nginx, if still running, remains the operator's responsibility.
    set_env_key "$ENV_FILE" "BIND_HOST" "0.0.0.0"
    if [ "$BEHIND_PROXY" = "1" ]; then
      # TLS terminates upstream: the app is published on all interfaces, but it
      # must trust X-Forwarded-* to keep real client IPs, Secure cookies and
      # same-origin checks correct behind that proxy.
      set_env_key "$ENV_FILE" "TRUST_PROXY" "1"
      if [ -n "$DOMAIN_NAME" ]; then
        set_env_key "$ENV_FILE" "PUBLIC_ORIGIN" "https://${DOMAIN_NAME}"
      fi
    else
      set_env_key "$ENV_FILE" "TRUST_PROXY" "0"
    fi
    if [ -e "${NGINX_SITES_ENABLED_DIR}/interactive-calendar" ] && [ "$PUBLIC_PORT" = "80" ]; then
      log_warn "Найден включённый Nginx-сайт. Порт 80 уже занят Nginx."
      log_warn "Остановите/удалите его или выберите другой --port."
    fi
  fi
  log_ok "Существующий .env сохранён (перезапись не выполняется)."
fi

# Перечитываем порт (на случай, если .env уже существовал)
ENV_PORT="$(read_env_value "$ENV_FILE" PORT)"
if is_valid_port "$ENV_PORT"; then
  APP_PORT="$ENV_PORT"
fi
ENV_PUBLIC_PORT="$(read_env_value "$ENV_FILE" PUBLIC_PORT)"
if is_valid_port "$ENV_PUBLIC_PORT"; then
  PUBLIC_PORT="$ENV_PUBLIC_PORT"
fi
require_internal_port
require_valid_port "порт сайта" "$PUBLIC_PORT"
echo ""

# ------------------------------------------------------------------------------
# Шаг 5. Сборка и запуск контейнера + проверка готовности
# ------------------------------------------------------------------------------
log_step "[5/6] Сборка и запуск контейнера приложения..."
"${COMPOSE[@]}" up -d --build

wait_for_health() {
  local seconds="${1:-$HEALTH_WAIT_SECONDS}"
  local i=0
  printf "  Ожидание готовности /api/health/db"
  while [ "$i" -lt "$seconds" ]; do
    if curl -fsS --max-time 3 "http://127.0.0.1:${PUBLIC_PORT}/api/health/db" >/dev/null 2>&1; then
      echo ""
      return 0
    fi
    printf "."
    sleep 1
    i=$((i + 1))
  done
  echo ""
  return 1
}

if wait_for_health "$HEALTH_WAIT_SECONDS"; then
  log_ok "Сервер и база данных SQLite успешно запущены на порту ${PUBLIC_PORT}."
else
  log_err "Приложение не ответило на /api/health/db за ${HEALTH_WAIT_SECONDS} секунд."
  echo "  Последние строки логов контейнера:"
  "${COMPOSE[@]}" logs --tail=80 || true
  exit 1
fi
echo ""

# ------------------------------------------------------------------------------
# Шаг 6. Домен, Nginx и бесплатный HTTPS (Let's Encrypt)
# ------------------------------------------------------------------------------
log_step "[6/6] Домен и HTTPS (Let's Encrypt)"

FINAL_URL=""
HTTPS_FAILED=0
FAILED_DOMAIN=""
HTTPS_ALREADY=0
EXISTING_DOMAIN=""
NGINX_CONF="${NGINX_SITES_AVAILABLE_DIR}/interactive-calendar"
NGINX_LINK="${NGINX_SITES_ENABLED_DIR}/interactive-calendar"
if [ -f "$NGINX_CONF" ]; then
  EXISTING_DOMAIN="$(awk '/^[[:space:]]*server_name/ {print $2; exit}' "$NGINX_CONF" | tr -d ';' || true)"
fi
EXISTING_CERT=0
if [ -n "$EXISTING_DOMAIN" ] && "${SUDO[@]}" test -f "${LETSENCRYPT_LIVE_DIR}/${EXISTING_DOMAIN}/fullchain.pem" 2>/dev/null; then
  EXISTING_CERT=1
fi

if [ "$SKIP_SSL" = "1" ] && [ "$BEHIND_PROXY" = "1" ]; then
  echo "  TLS завершает внешний прокси или туннель: Nginx и certbot не используются."
  set_env_key "$ENV_FILE" "TRUST_PROXY" "1"
  if [ -n "$DOMAIN_NAME" ]; then
    set_env_key "$ENV_FILE" "PUBLIC_ORIGIN" "https://${DOMAIN_NAME}"
    log_ok "Публичный адрес https://${DOMAIN_NAME} записан в PUBLIC_ORIGIN и .env."
    if [ -z "$(read_env_value "$ENV_FILE" ALLOWED_ORIGINS)" ]; then
      log_warn "Если прокси переписывает Host, добавьте ALLOWED_ORIGINS=https://${DOMAIN_NAME} в .env."
    fi
  else
    log_warn "Домен не указан: задайте PUBLIC_ORIGIN=https://ваш-домен в .env вручную,"
    log_warn "иначе ссылки в письмах и ICS-подписке получат http://."
  fi
  log_warn "Порт ${PUBLIC_PORT} открыт напрямую: доступ в обход прокси не шифруется."
  log_warn "Если провайдер публикует адреса прокси, ограничьте порт файрволом."
elif [ "$SKIP_SSL" = "1" ]; then
  echo "  Настройка домена и HTTPS пропущена (--no-ssl): календарь работает по IP."
elif [ -n "$DOMAIN_NAME" ]; then
  echo "  Домен: ${DOMAIN_NAME}"
elif [ "$EXISTING_CERT" = "1" ]; then
  DOMAIN_NAME="$EXISTING_DOMAIN"
  HTTPS_ALREADY=1
  log_ok "HTTPS уже настроен для https://${DOMAIN_NAME} — сохраняем конфигурацию."
  echo "  Чтобы сменить домен: bash ${INSTALL_DIR}/install.sh --domain новый.домен"
elif [ "$PUBLIC_PORT" = "80" ]; then
  log_warn "Порт 80 уже выбран для прямого HTTP; домен и HTTPS пропущены."
  log_warn "Для Nginx/HTTPS перезапустите установщик с --port 3000 (или другим свободным портом)."
elif [ -n "$EXISTING_DOMAIN" ]; then
  echo "  Ранее для ${EXISTING_DOMAIN} уже настраивался Nginx, но сертификат не выпущен."
  if [ "$ASSUME_YES" = "1" ] || ask_yes_no "  Повторить выпуск сертификата Let's Encrypt? [Y/n]: " "Y"; then
    DOMAIN_NAME="$EXISTING_DOMAIN"
  else
    FINAL_URL="http://${EXISTING_DOMAIN}"
  fi
else
  echo "  Календарь уже запущен по адресу $(format_http_url "<IP-сервера>" "$PUBLIC_PORT")."
  echo "  Можно подключить домен: Nginx на 80/443 и бесплатный сертификат Let's Encrypt."
  echo "  Нужны A-запись домена на этот сервер и открытые порты 80 и 443."
  if [ "$ASSUME_YES" = "1" ]; then
    echo "  Домен не указан (--yes без --domain): оставляем доступ по IP."
    echo "  Включить HTTPS позже: bash ${INSTALL_DIR}/install.sh"
    echo "  (установщик спросит домен и email для Let's Encrypt)"
  elif ask_yes_no "  Подключить домен и HTTPS сейчас? [y/N]: " "N"; then
    while true; do
      prompt_input "  Домен (например, calendar.school42.ru): " RAW_DOMAIN ""
      NORMALIZED_DOMAIN="$(normalize_domain "$RAW_DOMAIN")"
      if is_valid_domain "$NORMALIZED_DOMAIN"; then
        DOMAIN_NAME="$NORMALIZED_DOMAIN"
        break
      fi
      log_err "  Некорректное доменное имя «${RAW_DOMAIN}». Пример: calendar.school42.ru"
    done
    echo "  Домен принят: ${DOMAIN_NAME}"
  else
    echo "  Оставляем доступ по IP. Включить HTTPS позже:"
    echo "    bash ${INSTALL_DIR}/install.sh"
    echo "  (установщик спросит домен и email для Let's Encrypt)"
  fi
fi

if [ -n "$DOMAIN_NAME" ] && [ "$SKIP_SSL" != "1" ] && [ "$HTTPS_ALREADY" != "1" ]; then
  if ! command -v apt-get >/dev/null 2>&1; then
    log_warn "Автонастройка Nginx поддерживается на системах с apt (Ubuntu/Debian)."
    log_warn "Руководство по ручной настройке: docs/deployment.md"
    DOMAIN_NAME=""
  fi
fi

if [ -n "$DOMAIN_NAME" ] && [ "$SKIP_SSL" != "1" ] && [ "$HTTPS_ALREADY" != "1" ]; then
  # --- Email для Let's Encrypt ---
  if [ -z "$CERT_EMAIL" ]; then
    default_cert_email="${CERT_EMAIL:-$SMTP_USER_SAVED}"
    if [ -n "$default_cert_email" ]; then
      email_hint="  Email для Let's Encrypt [Enter = ${default_cert_email}, «-» — без email]: "
    else
      email_hint="  Email для Let's Encrypt (Enter — без email): "
    fi
    prompt_input "$email_hint" CERT_EMAIL "$default_cert_email"
    if [ "$CERT_EMAIL" = "-" ]; then
      CERT_EMAIL=""
    fi
  fi
  if [ -n "$CERT_EMAIL" ] && ! is_valid_email "$CERT_EMAIL"; then
    log_warn "Email «${CERT_EMAIL}» выглядит некорректно — сертификат будет запрошен без email."
    CERT_EMAIL=""
  fi

  # --- Проверка DNS: предупреждаем, но не блокируем (DNS может обновляться) ---
  SERVER_PUBLIC_IP="$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || true)"
  if [ -z "$SERVER_PUBLIC_IP" ]; then
    SERVER_PUBLIC_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
  fi
  DOMAIN_IPS=""
  if command -v getent >/dev/null 2>&1; then
    DOMAIN_IPS="$(getent ahostsv4 "$DOMAIN_NAME" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ' || true)"
  fi
  if [ -n "$SERVER_PUBLIC_IP" ] && [ -n "$DOMAIN_IPS" ]; then
    if ! printf '%s' "$DOMAIN_IPS" | grep -qw "$SERVER_PUBLIC_IP"; then
      log_warn "DNS-запись ${DOMAIN_NAME} указывает на [${DOMAIN_IPS% }], а IP этого сервера — ${SERVER_PUBLIC_IP}."
      log_warn "Если используется Cloudflare/прокси или DNS ещё не обновился, выпуск сертификата может не удаться."
      if [ "$ASSUME_YES" != "1" ] && ! ask_yes_no "  Продолжить настройку HTTPS? [Y/n]: " "Y"; then
        DOMAIN_NAME=""
      fi
    fi
  elif [ -z "$DOMAIN_IPS" ]; then
    log_warn "Не удалось разрешить домен ${DOMAIN_NAME} (DNS ещё не настроен?). Продолжаем — Certbot сообщит подробности."
  fi
fi

ensure_public_port_is_not_nginx

if [ -n "$DOMAIN_NAME" ] && [ "$SKIP_SSL" != "1" ] && [ "$HTTPS_ALREADY" != "1" ]; then
  echo "  Устанавливаю Nginx и Certbot..."
  echo "  Если apt занят обновлениями (unattended-upgrades), подождём до ${APT_LOCK_TIMEOUT} секунд."
  apt_update || true
  if ! apt_install nginx certbot python3-certbot-nginx; then
    log_err "Не удалось установить Nginx/Certbot (пакеты nginx, certbot, python3-certbot-nginx)."
    log_err "Причины: незавершённая операция dpkg или блокировка /var/lib/dpkg/lock-frontend (unattended-upgrades)."
    echo "  Подождите 1–2 минуты и запустите установщик снова — он продолжит с этого места."
    echo "  Если ошибка повторяется, выполните вручную:"
    echo "    sudo dpkg --configure -a && sudo apt-get -f install"
    echo "  Календарь уже работает; база данных и HTTPS-настройки не изменены."
    HTTPS_FAILED=1
    FAILED_DOMAIN="$DOMAIN_NAME"
    DOMAIN_NAME=""
  fi
fi

if [ -n "$DOMAIN_NAME" ] && [ "$SKIP_SSL" != "1" ] && [ "$HTTPS_ALREADY" != "1" ]; then
  if command -v systemctl >/dev/null 2>&1; then
    "${SUDO[@]}" systemctl enable --now nginx >/dev/null 2>&1 || true
  fi

  NGINX_CONF="${NGINX_SITES_AVAILABLE_DIR}/interactive-calendar"
  NGINX_LINK="${NGINX_SITES_ENABLED_DIR}/interactive-calendar"
  # На VPS с отключённым IPv6 директива listen [::]:80 ломает запуск Nginx.
  NGINX_IPV6_LISTEN=""
  if [ -s /proc/net/if_inet6 ]; then
    NGINX_IPV6_LISTEN="    listen [::]:80;"
  fi
  "${SUDO[@]}" mkdir -p "$NGINX_SITES_AVAILABLE_DIR" "$NGINX_SITES_ENABLED_DIR"
  write_nginx_security_conf
  "${SUDO[@]}" tee "$NGINX_CONF" >/dev/null <<EOF
server {
    listen 80;
${NGINX_IPV6_LISTEN}
    server_name ${DOMAIN_NAME};

    server_tokens off;
    client_max_body_size 8M;
    client_body_timeout 15s;
    client_header_timeout 15s;
    send_timeout 30s;

    # The bundle is ~1 MB of JavaScript and compresses to a quarter of that.
    # texts/JSON/JS/CSS are compressed; images and fonts already are. The byte
    # range matters: without it a cold visit downloads half a megabyte more.
    gzip on;
    gzip_vary on;
    gzip_comp_level 5;
    gzip_min_length 1024;
    gzip_proxied any;
    gzip_types text/plain text/css text/javascript application/javascript application/json
               application/manifest+json image/svg+xml application/xml;

    location / {
        proxy_pass http://127.0.0.1:${PUBLIC_PORT};
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection 'upgrade';
        # Preserve the public port too: the same-origin check compares the full
        # scheme + Host (including a non-standard :port) with the Origin header.
        proxy_set_header Host \$http_host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 60s;
        proxy_cache_bypass \$http_upgrade;
    }
}
EOF

  "${SUDO[@]}" ln -sf "$NGINX_CONF" "$NGINX_LINK"

  if ! "${SUDO[@]}" nginx -t; then
    log_err "Конфигурация Nginx содержит ошибку. Проверьте ${NGINX_CONF}."
    "${SUDO[@]}" rm -f "$NGINX_LINK" || true
    exit 1
  fi
  if command -v systemctl >/dev/null 2>&1; then
    "${SUDO[@]}" systemctl reload-or-restart nginx
  else
    "${SUDO[@]}" nginx -s reload
  fi

  # Публикуем порт приложения только на loopback: снаружи доступен лишь Nginx (80/443).
  set_env_key "$ENV_FILE" "BIND_HOST" "127.0.0.1"
  set_env_key "$ENV_FILE" "TRUST_PROXY" "1"
  "${COMPOSE[@]}" up -d
  if ! wait_for_health 60; then
    log_err "Приложение не поднялось после переключения BIND_HOST=127.0.0.1."
    "${COMPOSE[@]}" logs --tail=80 || true
    exit 1
  fi

  if command -v ufw >/dev/null 2>&1 && "${SUDO[@]}" ufw status 2>/dev/null | grep -q "Status: active"; then
    "${SUDO[@]}" ufw allow 'Nginx Full' >/dev/null 2>&1 || true
    log_ok "В UFW открыт профиль Nginx Full (80/443)."
  fi
  if command -v firewall-cmd >/dev/null 2>&1 && "${SUDO[@]}" firewall-cmd --state >/dev/null 2>&1; then
    "${SUDO[@]}" firewall-cmd --permanent --add-service=http >/dev/null 2>&1 || true
    "${SUDO[@]}" firewall-cmd --permanent --add-service=https >/dev/null 2>&1 || true
    "${SUDO[@]}" firewall-cmd --reload >/dev/null 2>&1 || true
    log_ok "В firewalld открыты http/https."
  fi

  echo "  Запрашиваю сертификат Let's Encrypt для ${DOMAIN_NAME}..."
  CERTBOT_ARGS=(--nginx -d "$DOMAIN_NAME" --non-interactive --agree-tos --redirect)
  if [ -n "$CERT_EMAIL" ]; then
    CERTBOT_ARGS+=(-m "$CERT_EMAIL")
  else
    CERTBOT_ARGS+=(--register-unsafely-without-email)
  fi

  CERT_OK=0
  for attempt in 1 2; do
    if "${SUDO[@]}" certbot "${CERTBOT_ARGS[@]}"; then
      CERT_OK=1
      break
    fi
    if [ "$attempt" -lt 2 ]; then
      log_warn "Первая попытка выпуска сертификата не удалась. Повтор через 10 секунд (DNS/порты 80,443)..."
      sleep 10
    fi
  done

  if [ "$CERT_OK" = "1" ]; then
    FINAL_URL="https://${DOMAIN_NAME}"
    log_ok "HTTPS (порт 443) настроен для ${FINAL_URL}."

    # Nginx из репозитория дистрибутива может быть очень старым (Ubuntu 22.04
    # ставит 1.18). Обновление — отдельный скрипт с бэкапом и откатом; здесь
    # либо запускаем его по флагу, либо просто подсказываем команду.
    NGINX_UPGRADE_SCRIPT="${INSTALL_DIR}/scripts/nginx-upgrade.sh"
    if [ -f "$NGINX_UPGRADE_SCRIPT" ]; then
      if [ "$NGINX_STABLE" = "1" ]; then
        if "${SUDO[@]}" env SITE_DOMAIN="$DOMAIN_NAME" ASSUME_YES=1 \
            bash "$NGINX_UPGRADE_SCRIPT" --apply --yes; then
          log_ok "Nginx обновлён до стабильной ветки nginx.org."
        else
          log_warn "Обновление Nginx не удалось; HTTPS уже работает на прежней версии."
        fi
      else
        NGINX_HINT="$("${SUDO[@]}" bash "$NGINX_UPGRADE_SCRIPT" --check 2>/dev/null \
          | sed -n 's/.*Текущий Nginx: //p' | head -n 1)"
        if [ -n "$NGINX_HINT" ]; then
          case "$NGINX_HINT" in
            1.1[0-9].*|1.2[0-3].*)
              log_warn "Системный Nginx ${NGINX_HINT} — старее стабильной ветки nginx.org."
              echo "    Обновить: sudo bash ${NGINX_UPGRADE_SCRIPT} --apply"
              echo "    Или сразу при установке: --nginx-stable"
              ;;
          esac
        fi
      fi
    fi
    # Проверяем цепочку Nginx -> приложение локально через SNI (без зависимости от DNS).
    if curl -fsS --max-time 10 --resolve "${DOMAIN_NAME}:443:127.0.0.1" \
      "https://${DOMAIN_NAME}/api/health" >/dev/null 2>&1; then
      log_ok "Проверка HTTPS и проксирования через Nginx пройдена."
    else
      log_warn "Сертификат выпущен, но локальная проверка https://${DOMAIN_NAME}/api/health не прошла."
      log_warn "Проверьте: sudo nginx -t && sudo systemctl status nginx && curl -I https://${DOMAIN_NAME}"
    fi
  else
    FINAL_URL="http://${DOMAIN_NAME}"
    log_warn "Nginx настроен, но выпустить SSL-сертификат не удалось."
    log_warn "Проверьте, что A-запись ${DOMAIN_NAME} указывает на этот сервер и открыты порты 80/443,"
    log_warn "после чего выполните: sudo certbot --nginx -d ${DOMAIN_NAME}"
  fi
fi

if [ "$HTTPS_ALREADY" = "1" ]; then
  FINAL_URL="https://${DOMAIN_NAME}"
  # An existing installation keeps its vhost, but the http-scope security
  # snippet still needs to be added (older releases did not create it).
  write_nginx_security_conf
  update_nginx_proxy_port "$NGINX_CONF" "$PUBLIC_PORT"
  if "${SUDO[@]}" nginx -t >/dev/null 2>&1; then
    if command -v systemctl >/dev/null 2>&1; then
      "${SUDO[@]}" systemctl reload nginx >/dev/null 2>&1 || true
    else
      "${SUDO[@]}" nginx -s reload >/dev/null 2>&1 || true
    fi
  else
    log_warn "Nginx не принял новый security-конфиг; проверьте ${NGINX_CONF_D_DIR}."
  fi
  # На всякий случай сохраняем приватную публикацию порта и доверие к Nginx.
  if [ "$(read_env_value "$ENV_FILE" BIND_HOST)" != "127.0.0.1" ] || [ "$(read_env_value "$ENV_FILE" TRUST_PROXY)" != "1" ]; then
    set_env_key "$ENV_FILE" "BIND_HOST" "127.0.0.1"
    set_env_key "$ENV_FILE" "TRUST_PROXY" "1"
    "${COMPOSE[@]}" up -d
    if ! wait_for_health 60; then
      log_warn "Приложение не ответило после перезапуска — проверьте docker compose logs."
    fi
  fi
fi

if [ "$(read_env_value "$ENV_FILE" BIND_HOST)" = "0.0.0.0" ]; then
  open_direct_http_port "$PUBLIC_PORT"
fi

if [ -z "$FINAL_URL" ]; then
  SERVER_IP="$(curl -fsS --max-time 5 https://api.ipify.org 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}' || echo "localhost")"
  if [ "$SKIP_SSL" = "1" ] && [ "$BEHIND_PROXY" = "1" ] && [ -n "$DOMAIN_NAME" ]; then
    FINAL_URL="https://${DOMAIN_NAME}"
  elif [ "$SKIP_SSL" = "1" ]; then
    FINAL_URL="$(format_http_url "$SERVER_IP" "$PUBLIC_PORT")"
  elif [ -n "$EXISTING_DOMAIN" ]; then
    if [ "$EXISTING_CERT" = "1" ]; then
      FINAL_URL="https://${EXISTING_DOMAIN}"
    else
      FINAL_URL="http://${EXISTING_DOMAIN}"
    fi
  else
    FINAL_URL="$(format_http_url "$SERVER_IP" "$PUBLIC_PORT")"
    if [ "$(read_env_value "$ENV_FILE" BIND_HOST)" = "127.0.0.1" ]; then
      log_warn "Порт приложения привязан к 127.0.0.1, но конфиг Nginx не найден."
      log_warn "Запустите установщик (он спросит домен), чтобы настроить внешний доступ."
    fi
  fi
fi

# ------------------------------------------------------------------------------
# Вебхук Telegram (необязательно)
# ------------------------------------------------------------------------------
# Telegram принимает вебхуки только по HTTPS. Если домен и сертификат уже есть,
# регистрируем адрес сразу; иначе печатаем готовую команду для оператора.
# Ошибка регистрации никогда не считается провалом установки.
if [ -n "${TELEGRAM_TOKEN_VALUE:-}" ]; then
  TELEGRAM_WEBHOOK_URL="${FINAL_URL%/}/api/telegram/webhook"
  log_info "Регистрирую вебхук Telegram..."
  if [[ "$FINAL_URL" != https://* ]]; then
    log_warn "Telegram требует HTTPS — вебхук не зарегистрирован (сейчас ${FINAL_URL})."
    echo "    После настройки домена выполните:"
    echo "      curl -fsS \"https://api.telegram.org/bot${TELEGRAM_TOKEN_VALUE}/setWebhook\" \\"
    echo "        -d \"url=https://ВАШ-ДОМЕН/api/telegram/webhook\" \\"
    echo "        -d \"secret_token=${TELEGRAM_SECRET_VALUE}\""
  elif "${SUDO[@]}" curl -fsS --max-time 20 "https://api.telegram.org/bot${TELEGRAM_TOKEN_VALUE}/setWebhook" \
      -d "url=${TELEGRAM_WEBHOOK_URL}" \
      -d "secret_token=${TELEGRAM_SECRET_VALUE}" >/dev/null 2>&1; then
    log_ok "Вебхук Telegram зарегистрирован: ${TELEGRAM_WEBHOOK_URL}"
  else
    log_warn "Не удалось зарегистрировать вебхук автоматически (проверьте сеть). Повторите:"
    echo "      curl -fsS \"https://api.telegram.org/bot${TELEGRAM_TOKEN_VALUE}/setWebhook\" \\"
    echo "        -d \"url=${TELEGRAM_WEBHOOK_URL}\" -d \"secret_token=${TELEGRAM_SECRET_VALUE}\""
  fi
fi

# ------------------------------------------------------------------------------
# Итог
# ------------------------------------------------------------------------------
echo ""
log_info "================================================================="
if [ "$HTTPS_FAILED" = "1" ]; then
  log_info "${BOLD}✓ Календарь запущен, но HTTPS не настроен.${NC}"
elif [[ "$FINAL_URL" == https://* ]]; then
  log_info "${BOLD}✓ Установка успешно завершена!${NC}"
else
  log_info "${BOLD}✓ Установка завершена — календарь работает!${NC}"
fi
echo ""
echo -e "  Адрес приложения:   ${BOLD}${CYAN}${FINAL_URL}${NC}"
echo -e "  Папка проекта:      ${BOLD}${INSTALL_DIR}${NC}"
echo -e "  База данных SQLite: ${BOLD}${INSTALL_DIR}/data/calendar_db.sqlite${NC}"
echo -e "  Журнал установки:   ${BOLD}${INSTALL_LOG_FILE}${NC}"
echo ""
echo "  Первые шаги: откройте адрес выше и зарегистрируйте аккаунт (например, учителя),"
echo "  затем создайте группу и передайте участникам 6-символьный код приглашения."
echo ""
echo "  Полезные команды:"
echo -e "    • Просмотр логов:   ${YELLOW}cd ${INSTALL_DIR} && ${COMPOSE[*]} logs -f${NC}"
echo -e "    • Перезапуск:       ${YELLOW}cd ${INSTALL_DIR} && ${COMPOSE[*]} restart${NC}"
echo -e "    • Обновление:       ${YELLOW}sudo bash ${INSTALL_DIR}/update.sh${NC}"
echo -e "    • Настройки почты:  ${YELLOW}nano ${INSTALL_DIR}/.env && cd ${INSTALL_DIR} && ${COMPOSE[*]} up -d${NC}"
if [ -z "${TELEGRAM_TOKEN_VALUE:-}" ]; then
  echo -e "    • Telegram-бот:     ${YELLOW}bash ${INSTALL_DIR}/install.sh --telegram-token ТОКЕН --telegram-username ИМЯ${NC}"
else
  echo -e "    • Telegram-бот:     ${YELLOW}nano ${INSTALL_DIR}/.env (TELEGRAM_BOT_TOKEN)${NC}"
fi
echo -e "    • Резервная копия:  ${YELLOW}bash ${INSTALL_DIR}/backup.sh${NC}"
if [ -n "$DOMAIN_NAME" ] && [ "$SKIP_SSL" != "1" ]; then
  echo -e "    • Проверка SSL:     ${YELLOW}sudo certbot renew --dry-run${NC}"
fi
echo ""
if [[ "$FINAL_URL" == http://* ]]; then
  if [ "$HTTPS_FAILED" = "1" ] && [ -n "$FAILED_DOMAIN" ]; then
    echo "  HTTPS не настроен: не удалось установить Nginx/Certbot."
    retry_cmd="bash ${INSTALL_DIR}/install.sh --domain ${FAILED_DOMAIN}"
    if [ -n "$CERT_EMAIL" ]; then
      printf -v retry_email_q '%q' "$CERT_EMAIL"
      retry_cmd+=" --email ${retry_email_q}"
    fi
    echo -e "  Повторите: ${YELLOW}${retry_cmd}${NC}"
  elif [ -n "$DOMAIN_NAME" ] || [ -n "$EXISTING_DOMAIN" ]; then
    echo "  Домен настроен, но HTTPS-сертификат не выпущен."
    echo -e "  Повторите выпуск: ${YELLOW}sudo certbot --nginx -d ${DOMAIN_NAME:-$EXISTING_DOMAIN}${NC}"
  else
    echo "  Доступ по IP без HTTPS."
    echo -e "  Включить домен и HTTPS: ${YELLOW}bash ${INSTALL_DIR}/install.sh --domain calendar.example.ru --email admin@example.ru${NC}"
  fi
fi
log_info "================================================================="

# Пакеты не установились — сообщаем об этом и кодом возврата, хотя приложение работает.
if [ "$HTTPS_FAILED" = "1" ]; then
  exit 1
fi
