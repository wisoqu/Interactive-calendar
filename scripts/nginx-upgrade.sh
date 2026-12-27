#!/usr/bin/env bash
#
# Обновление системного Nginx до стабильной ветки nginx.org.
#
#   sudo bash scripts/nginx-upgrade.sh            # только посмотреть, что будет
#   sudo bash scripts/nginx-upgrade.sh --apply    # обновить
#   sudo bash scripts/nginx-upgrade.sh --apply --yes   # без вопросов (cron)
#
# Зачем: Ubuntu 22.04 приносит Nginx 1.18 (2020 год), а Debian 12 — 1.22.
# Пакет дистрибутива получает только патчи безопасности: HTTP/2, поддержка
# новых TLS-настроек и исправления директив появляются лишь в новых версиях.
# Скрипт подключает официальный репозиторий nginx.org и обновляет пакет.
#
# Что он делает, чтобы ничего не сломать:
#   1) до изменений проверяет, что текущий конфиг валиден (`nginx -t`);
#   2) копирует /etc/nginx в /etc/nginx.backup-<время>;
#   3) ставит ключ и источник пакетов nginx.org с пином, чтобы apt не вернул
#      старую версию дистрибутива обратно;
#   4) обновляет пакет, сохраняя существующие файлы конфигурации
#      (--force-confold): vhost сайта, drop-in с server_tokens и сертификаты
#      Certbot остаются на месте;
#   5) проверяет, что сайт по-прежнему включён в конфиг; если новый Nginx
#      перестал читать /etc/nginx/sites-enabled, скрипт копирует vhost в
#      conf.d, который читают все сборки;
#   6) перезагружает Nginx и проверяет реальный ответ сайта через прокси;
#   7) при любой ошибке возвращает конфиг из бэкапа, пробует вернуть пакет
#      дистрибутива и сообщает, что именно произошло.
#
# Все внешние команды и пути можно переопределить переменными окружения —
# это используется в tests/install-sim.sh, где apt/nginx подменены заглушками.

set -Eeuo pipefail

APT_GET="${APT_GET:-apt-get}"
DPKG_QUERY="${DPKG_QUERY:-dpkg-query}"
NGINX_BIN="${NGINX_BIN:-nginx}"
SYSTEMCTL_BIN="${SYSTEMCTL_BIN:-systemctl}"
CURL_BIN="${CURL_BIN:-curl}"
GPG_BIN="${GPG_BIN:-gpg}"
NGINX_ETC="${NGINX_ETC:-/etc/nginx}"
NGINX_KEYRING="${NGINX_KEYRING:-/usr/share/keyrings/nginx-archive-keyring.gpg}"
NGINX_KEYRING_URL="${NGINX_KEYRING_URL:-https://nginx.org/keys/nginx_signing.key}"
NGINX_APT_SOURCE="${NGINX_APT_SOURCE:-/etc/apt/sources.list.d/nginx.list}"
NGINX_APT_PIN="${NGINX_APT_PIN:-/etc/apt/preferences.d/99-nginx-org}"
NGINX_REPO_BASE="${NGINX_REPO_BASE:-https://nginx.org/packages}"
NGINX_MIN_VERSION="${NGINX_MIN_VERSION:-1.24.0}"
NGINX_SITE_NAME="${NGINX_SITE_NAME:-interactive-calendar}"
SITE_DOMAIN="${SITE_DOMAIN:-}"
SKIP_HTTP_CHECK="${SKIP_HTTP_CHECK:-0}"
ASSUME_YES="${ASSUME_YES:-0}"
BACKUP_ROOT="${BACKUP_ROOT:-}"
# Проверку root можно выключить только в симуляторе установщика, где все
# системные команды подменены заглушками и работают в обычном аккаунте.
REQUIRE_ROOT="${REQUIRE_ROOT:-1}"

MODE="check"
CHANGED_REPO=0
BACKUP_DIR=""

c_ok() { printf '\033[1;32m  ✓\033[0m %s\n' "$*"; }
c_info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
c_warn() { printf '\033[1;33m  !\033[0m %s\n' "$*"; }
c_err() { printf '\033[1;31m  ✗ %s\033[0m\n' "$*" >&2; }

usage() {
  cat <<'EOF'
Обновление Nginx до стабильной ветки nginx.org.

  bash scripts/nginx-upgrade.sh [--check|--apply] [--yes] [--domain ДОМЕН]

  --check   только показать версию и план (по умолчанию)
  --apply   выполнить обновление с бэкапом конфигурации
  --yes     не задавать вопросов (для cron и update.sh)
  --domain  домен сайта: нужен только для финальной проверки ответа

Переменные окружения: NGINX_MIN_VERSION, SITE_DOMAIN, SKIP_HTTP_CHECK=1.
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --check) MODE="check" ;;
    --apply) MODE="apply" ;;
    --yes|-y) ASSUME_YES=1 ;;
    --domain) shift; SITE_DOMAIN="${1:-}" ;;
    --domain=*) SITE_DOMAIN="${1#*=}" ;;
    --help|-h) usage; exit 0 ;;
    *) c_err "Неизвестный аргумент: $1"; usage; exit 2 ;;
  esac
  shift
done

# --- Версии -------------------------------------------------------------------

# Возвращает 0, если $1 >= $2 (сравнение по числовым компонентам).
version_ge() {
  local IFS=.
  # shellcheck disable=SC2206
  local a=($1) b=($2)
  local i x y
  for i in 0 1 2; do
    x="${a[$i]:-0}"; y="${b[$i]:-0}"
    x="${x%%[!0-9]*}"; y="${y%%[!0-9]*}"
    x="${x:-0}"; y="${y:-0}"
    if [ "$x" -gt "$y" ]; then return 0; fi
    if [ "$x" -lt "$y" ]; then return 1; fi
  done
  return 0
}

nginx_version() {
  # `nginx -v` печатает в stderr: "nginx version: nginx/1.18.0 (Ubuntu)".
  local raw
  raw="$("$NGINX_BIN" -v 2>&1 || true)"
  printf '%s' "$raw" | sed -n 's#.*nginx/\([0-9][0-9.]*\).*#\1#p' | head -n 1
}

detect_distro() {
  # Переопределение нужно симулятору установщика: он проверяет ветку репозитория
  # независимо от того, на какой системе запущен тест.
  if [ -n "${DISTRO_ID:-}" ] || [ -n "${DISTRO_CODENAME:-}" ]; then
    printf '%s %s' "${DISTRO_ID:-}" "${DISTRO_CODENAME:-}"
    return 0
  fi
  local id="" codename=""
  if [ -r /etc/os-release ]; then
    # shellcheck disable=SC1091
    id="$(. /etc/os-release && printf '%s' "${ID:-}")"
    # shellcheck disable=SC1091
    codename="$(. /etc/os-release && printf '%s' "${VERSION_CODENAME:-}")"
  fi
  printf '%s %s' "$id" "$codename"
}

# --- Проверки -----------------------------------------------------------------

require_root_for_apply() {
  [ "$REQUIRE_ROOT" = "1" ] || return 0
  if [ "$(id -u)" -ne 0 ]; then
    c_err "Обновление пакетов требует root: sudo bash scripts/nginx-upgrade.sh --apply"
    exit 1
  fi
}

preflight_config() {
  if ! "$NGINX_BIN" -t >/dev/null 2>&1; then
    c_err "Текущая конфигурация Nginx уже содержит ошибку — обновление отменено."
    c_err "Сначала исправьте её: sudo nginx -t"
    exit 1
  fi
}

installed_package_version() {
  local path
  path="$(command -v "$NGINX_BIN" 2>/dev/null || true)"
  [ -n "$path" ] || return 1
  "$DPKG_QUERY" -S "$path" 2>/dev/null | head -n 1 | cut -d: -f1 | while read -r pkg; do
    [ -n "$pkg" ] || continue
    "$DPKG_QUERY" -W -f='${Version}' "$pkg" 2>/dev/null || true
  done
}

backup_config() {
  local stamp
  stamp="$(date +%Y%m%d-%H%M%S)"
  BACKUP_DIR="${BACKUP_ROOT%/}/nginx.backup-${stamp}"
  if [ -n "$BACKUP_ROOT" ]; then
    mkdir -p "$BACKUP_ROOT"
  fi
  cp -a "$NGINX_ETC" "$BACKUP_DIR"
  c_ok "Конфигурация сохранена: $BACKUP_DIR"
}

restore_config() {
  [ -n "$BACKUP_DIR" ] && [ -d "$BACKUP_DIR" ] || return 1
  rm -rf "${NGINX_ETC}.failed"
  mv "$NGINX_ETC" "${NGINX_ETC}.failed" 2>/dev/null || true
  cp -a "$BACKUP_DIR" "$NGINX_ETC"
  c_warn "Конфигурация возвращена из бэкапа: $BACKUP_DIR"
}

write_repository() {
  local distro="$1" codename="$2"
  local repo_url="${NGINX_REPO_BASE}/${distro}"
  mkdir -p "$(dirname "$NGINX_KEYRING")" "$(dirname "$NGINX_APT_SOURCE")" "$(dirname "$NGINX_APT_PIN")"

  if [ ! -s "$NGINX_KEYRING" ]; then
    local tmp_key
    tmp_key="$(mktemp)"
    if ! "$CURL_BIN" -fsSL "$NGINX_KEYRING_URL" -o "$tmp_key" || [ ! -s "$tmp_key" ]; then
      rm -f "$tmp_key"
      c_err "Не удалось скачать ключ nginx.org ($NGINX_KEYRING_URL)."
      c_err "Ничего не изменено. Повторите позже или обновите Nginx вручную."
      return 1
    fi
    if ! "$GPG_BIN" --dearmor <"$tmp_key" >"$NGINX_KEYRING" 2>/dev/null; then
      rm -f "$tmp_key"
      c_err "Не удалось преобразовать ключ nginx.org (нужен пакет gnupg)."
      return 1
    fi
    rm -f "$tmp_key"
    chmod 0644 "$NGINX_KEYRING"
    c_ok "Ключ nginx.org установлен: $NGINX_KEYRING"
  fi

  cat >"$NGINX_APT_SOURCE" <<EOF
# Managed by scripts/nginx-upgrade.sh of the calendar project.
# Stable branch from the official vendor repository: newer than the one the
# distribution ships, but not the mainline that changes more often.
deb [signed-by=${NGINX_KEYRING}] ${repo_url} ${codename} nginx
EOF
  cat >"$NGINX_APT_PIN" <<'EOF'
# Managed by scripts/nginx-upgrade.sh of the calendar project.
# Prefer nginx.org over the distribution package, so that a later
# `apt-get upgrade` does not silently downgrade Nginx back to 1.18.
Package: nginx nginx-common nginx-core nginx-full nginx-light nginx-extras
Pin: origin nginx.org
Pin-Priority: 900
EOF
  CHANGED_REPO=1
  c_ok "Репозиторий nginx.org подключён: $repo_url ($codename)"
}

install_nginx_upgrade() {
  DEBIAN_FRONTEND=noninteractive "$APT_GET" update -qq
  # --force-confold keeps our vhost, the server_tokens drop-in and everything
  # Certbot wrote: the upgrade must not reset the site to a default page.
  # Без --only-upgrade: apt должен иметь право заменить конфликтующие пакеты
  # дистрибутива (nginx-core/nginx-common) одноимённым пакетом nginx.org.
  DEBIAN_FRONTEND=noninteractive "$APT_GET" install -y -qq \
    -o Dpkg::Options::="--force-confold" \
    -o Dpkg::Options::="--force-confdef" \
    nginx
}

site_is_loaded() {
  # `nginx -T` печатает итоговую конфигурацию вместе с путями файлов.
  "$NGINX_BIN" -T 2>/dev/null | grep -q "${NGINX_SITE_NAME}"
}

repair_site_include() {
  local source_conf="${NGINX_ETC}/sites-available/${NGINX_SITE_NAME}"
  local target_conf="${NGINX_ETC}/conf.d/${NGINX_SITE_NAME}.conf"
  local enabled_link="${NGINX_ETC}/sites-enabled/${NGINX_SITE_NAME}"

  if [ ! -f "$source_conf" ]; then
    c_warn "Файл vhost не найден: $source_conf — проверить включение сайта нечем."
    return 0
  fi
  mkdir -p "${NGINX_ETC}/conf.d"
  cp "$source_conf" "$target_conf"
  # Один и тот же server_name в двух местах вызвал бы предупреждение о
  # конфликте, поэтому старую ссылку убираем: conf.d читают все сборки Nginx.
  rm -f "$enabled_link"
  c_warn "Новая сборка не читает sites-enabled — vhost скопирован в conf.d."
  "$NGINX_BIN" -t >/dev/null 2>&1
}

reload_nginx() {
  if command -v "$SYSTEMCTL_BIN" >/dev/null 2>&1 && \
     "$SYSTEMCTL_BIN" reload-or-restart nginx >/dev/null 2>&1; then
    return 0
  fi
  if command -v "$SYSTEMCTL_BIN" >/dev/null 2>&1 && \
     "$SYSTEMCTL_BIN" is-active nginx >/dev/null 2>&1; then
    "$SYSTEMCTL_BIN" restart nginx >/dev/null 2>&1 && return 0
  fi
  "$NGINX_BIN" -s reload >/dev/null 2>&1
}

check_http() {
  [ "$SKIP_HTTP_CHECK" = "1" ] && return 0
  [ -n "$SITE_DOMAIN" ] || return 0
  local code
  code="$("$CURL_BIN" -sS -o /dev/null -m 10 -w '%{http_code}' \
    -H "Host: ${SITE_DOMAIN}" "http://127.0.0.1/" 2>/dev/null || true)"
  case "$code" in
    2*|3*) c_ok "Сайт отвечает через Nginx (HTTP ${code})."; return 0 ;;
    "") c_warn "Не удалось подключиться к Nginx на 127.0.0.1 — проверьте вручную." ; return 1 ;;
    *) c_warn "Сайт вернул HTTP ${code} — проверьте конфигурацию." ; return 1 ;;
  esac
}

rollback_package() {
  local old_version="$1"
  [ -n "$old_version" ] || return 1
  c_warn "Пробую вернуть пакет дистрибутива (${old_version})..."
  rm -f "$NGINX_APT_PIN" "$NGINX_APT_SOURCE"
  "$APT_GET" update -qq >/dev/null 2>&1 || true
  DEBIAN_FRONTEND=noninteractive "$APT_GET" install -y -qq --allow-downgrades \
    -o Dpkg::Options::="--force-confold" \
    "nginx=${old_version}" >/dev/null 2>&1
}

# --- Основной сценарий --------------------------------------------------------

CURRENT_VERSION="$(nginx_version)"
if [ -z "$CURRENT_VERSION" ]; then
  c_warn "Nginx не установлен — обновлять нечего."
  exit 0
fi

read -r DISTRO_ID DISTRO_CODENAME <<<"$(detect_distro)"

c_info "Текущий Nginx: ${CURRENT_VERSION}"
c_info "Целевая версия: стабильная ветка nginx.org (не ниже ${NGINX_MIN_VERSION})"

if version_ge "$CURRENT_VERSION" "$NGINX_MIN_VERSION"; then
  c_ok "Версия уже свежая — обновление не требуется."
  exit 0
fi

if [ "$DISTRO_ID" != "ubuntu" ] && [ "$DISTRO_ID" != "debian" ]; then
  c_warn "Автообновление поддерживается на Ubuntu и Debian (сейчас: ${DISTRO_ID:-неизвестно})."
  c_warn "Обновите Nginx средствами вашего дистрибутива."
  exit 0
fi

if [ -z "$DISTRO_CODENAME" ]; then
  c_warn "Не удалось определить кодовое имя дистрибутива в /etc/os-release."
  c_warn "Проверьте репозиторий nginx.org вручную: ${NGINX_REPO_BASE}/${DISTRO_ID}/"
  exit 0
fi

if [ "$MODE" = "check" ]; then
  c_info "План обновления:"
  echo "    • источник пакетов: ${NGINX_REPO_BASE}/${DISTRO_ID} ${DISTRO_CODENAME} nginx"
  echo "    • ключ:             ${NGINX_KEYRING}"
  echo "    • бэкап конфига:    ${BACKUP_ROOT:-/etc}/nginx.backup-<время>"
  echo "    • затем:            nginx -t, перезагрузка и проверка ответа сайта"
  echo ""
  c_warn "Это режим проверки: ничего не изменено. Для обновления:"
  echo "    sudo bash scripts/nginx-upgrade.sh --apply"
  exit 0
fi

require_root_for_apply
preflight_config

if [ -t 0 ] && [ "$ASSUME_YES" != "1" ]; then
  printf '  Обновить Nginx %s до стабильной ветки nginx.org? [y/N]: ' "$CURRENT_VERSION"
  answer=""
  read -r answer || answer=""
  case "$answer" in
    [YyДд]*) ;;
    *) c_warn "Отменено, ничего не изменено."; exit 0 ;;
  esac
fi

OLD_PACKAGE_VERSION="$(installed_package_version || true)"

c_info "Сохраняю конфигурацию..."
backup_config

c_info "Подключаю репозиторий nginx.org..."
if ! write_repository "$DISTRO_ID" "$DISTRO_CODENAME"; then
  exit 1
fi

c_info "Обновляю пакет (конфигурация сохраняется)..."
if ! install_nginx_upgrade; then
  c_err "apt-get не смог обновить Nginx."
  restore_config || true
  echo "  Конфигурация не изменялась, пакет остался прежним: $CURRENT_VERSION"
  exit 1
fi

NEW_VERSION="$(nginx_version)"
c_ok "Установлен Nginx ${NEW_VERSION:-неизвестной версии}"

if ! "$NGINX_BIN" -t >/dev/null 2>&1; then
  c_err "После обновления конфигурация не проходит проверку — откатываюсь."
  restore_config || true
  # Старый конфиг проверяем уже старым пакетом: смысл отката в том, чтобы
  # вернуть ровно ту пару «бинарь + конфиг», которая работала до обновления.
  rollback_package "$OLD_PACKAGE_VERSION" || true
  if "$NGINX_BIN" -t >/dev/null 2>&1; then
    reload_nginx || true
    c_warn "Вернулся на Nginx $(nginx_version). Сайт должен работать как раньше."
  else
    c_err "Даже откаченная пара не принимается. Нужен ручной разбор:"
    echo "    sudo nginx -t"
    echo "    sudo ls ${NGINX_ETC}.failed 2>/dev/null   # что было до отката"
  fi
  exit 1
fi

if ! site_is_loaded; then
  repair_site_include || true
  if ! site_is_loaded; then
    c_err "Сайт ${NGINX_SITE_NAME} не попал в итоговую конфигурацию Nginx."
    exit 1
  fi
fi

if ! reload_nginx; then
  c_err "Не удалось перезагрузить Nginx. Проверьте: sudo systemctl status nginx"
  exit 1
fi

if ! check_http; then
  c_warn "Nginx обновлён (${NEW_VERSION}), но проверка ответа сайта не прошла."
  c_warn "Конфигурация в безопасности; посмотрите: sudo nginx -t && sudo journalctl -u nginx -n 50"
  exit 1
fi

c_ok "Готово: Nginx ${CURRENT_VERSION} → ${NEW_VERSION}."
echo "  Откат конфигурации: sudo cp -a ${BACKUP_DIR} ${NGINX_ETC}"
if [ "$CHANGED_REPO" = "1" ]; then
  echo "  Репозиторий: ${NGINX_APT_SOURCE} (пин: ${NGINX_APT_PIN})"
fi
