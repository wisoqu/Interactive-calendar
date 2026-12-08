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

PROJECT_DIR="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)}"
BACKUP_FILE="${BACKUP_FILE:-$HOME/calendar-backup-update-$(date +%Y-%m-%d_%H%M%S).tgz}"

HEALTH_TMP=""
cleanup() { [ -z "$HEALTH_TMP" ] || rm -f "$HEALTH_TMP"; }
trap cleanup EXIT

log() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
ok() { printf '\033[1;32m  ✓\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m  !\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m  ✗ %s\033[0m\n' "$*" >&2; exit 1; }
rollback_hint() {
  printf 'Откат кода:  git checkout %s && %s up -d --build\n' "$PREVIOUS_COMMIT" "${COMPOSE[*]}" >&2
  printf 'Откат данных: tar xzf "%s" -C "%s" && %s up -d\n' "$BACKUP_FILE" "$PROJECT_DIR" "${COMPOSE[*]}" >&2
}

[ -d "$PROJECT_DIR" ] || fail "Каталог не найден: $PROJECT_DIR"
cd "$PROJECT_DIR"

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

PUBLIC_PORT="$(sed -n 's/^PUBLIC_PORT=\([0-9][0-9]*\)$/\1/p' .env | tail -n 1)"
if [ -z "$PUBLIC_PORT" ]; then
  # Compatibility with .env files created before PUBLIC_PORT existed.
  PUBLIC_PORT="$(sed -n 's/^PORT=\([0-9][0-9]*\)$/\1/p' .env | tail -n 1)"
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

log "Загружаю обновления из git..."
git fetch --prune
if ! git pull --ff-only; then
  fail "git pull завершился ошибкой. Код не изменён; бэкап остаётся в $BACKUP_FILE."
fi
ok "Код обновлён: $(git rev-parse --short HEAD)"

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
