#!/usr/bin/env bash
#
# Проверка скорости зеркал Alpine с этого сервера.
#
#   bash scripts/alpine-mirror-speed.sh
#
# Скрипт скачивает один и тот же индекс пакетов (APKINDEX.tar.gz) с нескольких
# зеркал и показывает время и скорость. Быстрейшее зеркало можно прописать в
# .env как ALPINE_MIRROR=<адрес> — тогда docker compose будет собирать образ
# через него (см. docs/build-troubleshooting.md).
#
# Скрипт ничего не меняет в системе и не требует root, кроме случая, когда
# docker доступен только через sudo (тогда ветка Alpine определяется по
# latest-stable, что для замера скорости не важно).
set -uo pipefail

ARCH="$(uname -m)"
case "$ARCH" in
  arm64) ARCH="aarch64" ;;
  armv7l) ARCH="armv7" ;;
esac

MIRRORS=(
  "https://dl-cdn.alpinelinux.org/alpine|официальный CDN"
  "https://mirror.yandex.ru/mirrors/alpine|Яндекс"
  "https://mirror.leaseweb.com/alpine|Leaseweb"
  "https://nl.alpinelinux.org/alpine|Нидерланды"
  "https://uk.alpinelinux.org/alpine|Великобритания"
)

BRANCH=""
if command -v docker >/dev/null 2>&1; then
  BRANCH="$(docker run --rm --entrypoint sh node:24-alpine -c \
    'sed -n "s|.*/alpine/\(v[0-9][0-9.]*\)/.*|\1|p" /etc/apk/repositories | head -n 1' \
    2>/dev/null | tr -d '\r' || true)"
fi
[ -n "$BRANCH" ] || BRANCH="latest-stable"

printf 'Ветка Alpine: %s   Архитектура: %s\n' "$BRANCH" "$ARCH"
printf 'Замер: /%s/main/%s/APKINDEX.tar.gz (небольшой файл, ~0.3-1 МБ)\n\n' "$BRANCH" "$ARCH"

TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

for entry in "${MIRRORS[@]}"; do
  base="${entry%%|*}"
  label="${entry#*|}"
  url="${base}/${BRANCH}/main/${ARCH}/APKINDEX.tar.gz"
  printf '  замеряю %-45s ' "$label"
  read -r code time_total speed < <(
    curl -s -o /dev/null -m 30 \
      -w '%{http_code} %{time_total} %{speed_download}' "$url" || echo "000 0 0"
  )
  kbps="$(awk -v s="${speed:-0}" 'BEGIN { printf "%d", s/1024 }')"
  millis="$(awk -v t="${time_total:-0}" 'BEGIN { printf "%d", t*1000 }')"
  if [ "${code:-000}" = "200" ]; then
    printf 'OK  %6d мс  %8d КБ/с\n' "$millis" "$kbps"
  else
    printf 'недоступно (HTTP %s)\n' "${code:-000}"
    kbps=0
    millis=999999
  fi
  printf '%s\t%s\t%s\t%s\n' "$kbps" "$millis" "$label" "$base" >> "$TMP"
done

echo
echo "Итог (быстрее — выше):"
printf '  %-16s %10s %12s  %s\n' "зеркало" "время" "скорость" "адрес"
best_base=""
best_speed=0
while IFS=$'\t' read -r kbps millis label base; do
  if [ "$kbps" -gt 0 ]; then
    printf '  %-16s %8d мс %8d КБ/с  %s\n' "$label" "$millis" "$kbps" "$base"
    if [ "$kbps" -gt "$best_speed" ]; then
      best_speed="$kbps"
      best_base="$base"
    fi
  fi
done < <(sort -rn -k1,1 "$TMP")

echo
if [ -z "$best_base" ]; then
  echo "Ни одно зеркало не ответило. Проверьте интернет на сервере:"
  echo "  curl -sI https://dl-cdn.alpinelinux.org/alpine/ | head -n 1"
  exit 1
fi

echo "Рекомендация: $best_base  (~${best_speed} КБ/с)"
cat <<EOF

Как включить:
  1. sudo nano /opt/interactive-calendar/.env
  2. добавить строку (без кавычек):
     ALPINE_MIRROR=${best_base}
  3. Ctrl+O, Enter, Ctrl+X
  4. cd /opt/interactive-calendar && sudo bash update.sh

Если и с этим зеркалом сборка стоит на «Installing gcc», причина не в
зеркале, а в сети Docker — см. раздел «Проверка MTU» в
docs/build-troubleshooting.md.
EOF
