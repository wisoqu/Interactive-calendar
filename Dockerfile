# Multi-stage Dockerfile for Workspace (Express + React + SQLite)
#
# Optional build argument ALPINE_MIRROR
# -------------------------------------
# On some VPS networks (notably RU) Alpine packages are downloaded from the
# default CDN (dl-cdn.alpinelinux.org) at a few kilobytes per second, and large
# packages such as gcc / libstdc++-dev appear to hang for minutes. Setting
# ALPINE_MIRROR rewrites only the package host, keeping the repository branch
# (v3.22, v3.23, ...) that the base image already uses:
#
#   ALPINE_MIRROR=https://mirror.yandex.ru/mirrors/alpine
#
# docker-compose.yml passes it through build.args and reads it from .env, so
# `bash update.sh` picks it up without touching this file. Empty = official CDN.
# See docs/build-troubleshooting.md. This argument changes nothing at runtime.
ARG ALPINE_MIRROR=""

FROM node:24-alpine AS builder

# Re-declare the argument inside the stage to make it available to RUN
ARG ALPINE_MIRROR=""

WORKDIR /app

# Redirect apk to the mirror before any package is installed (no-op when empty).
# The whole "scheme://host/alpine" prefix is replaced, so both forms work:
#   https://mirror.yandex.ru/mirrors/alpine   (full path)
#   https://mirror.yandex.ru                  (host only -> /alpine appended)
RUN if [ -n "${ALPINE_MIRROR}" ]; then \
      mirror="${ALPINE_MIRROR%/}"; \
      case "$mirror" in */alpine) ;; *) mirror="$mirror/alpine" ;; esac; \
      sed -i "s|https\?://[A-Za-z0-9._-]*/alpine|${mirror}|g" /etc/apk/repositories; \
      echo "Alpine repositories in use:"; cat /etc/apk/repositories; \
    fi

# Native build toolchain for better-sqlite3 across x86_64 and ARM64 VPS.
# Deliberately split into three layers: python3+make are tiny, while gcc and
# g++ (which pulls libstdc++-dev, binutils and musl-dev, ~190 MB unpacked) are
# the two large downloads. BuildKit caches every finished RUN, so if the network
# stalls on one package set, a retry resumes at the next layer instead of
# re-downloading the whole toolchain from zero.
RUN apk add --no-cache python3 make
RUN apk add --no-cache gcc
RUN apk add --no-cache g++

# Copy dependency manifests and install exact locked dependencies.
# If the base image ships Node headers, point node-gyp at them so better-sqlite3
# can still compile when GitHub/nodejs.org prebuild downloads are unavailable.
COPY package*.json ./
RUN if [ -d /usr/local/include/node ]; then \
      npm_config_nodedir=/usr/local npm ci --no-audit --no-fund; \
    else \
      npm ci --no-audit --no-fund; \
    fi

# Copy application source and compile frontend + server bundle, then prune devDependencies
COPY . .
RUN npm run build && npm prune --omit=dev

# Minimal production runtime image
FROM node:24-alpine AS runner

# Same optional mirror switch for the runtime stage (su-exec is tiny, but the
# rewrite keeps both stages consistent and costs nothing when unset)
ARG ALPINE_MIRROR=""

WORKDIR /app

RUN if [ -n "${ALPINE_MIRROR}" ]; then \
      mirror="${ALPINE_MIRROR%/}"; \
      case "$mirror" in */alpine) ;; *) mirror="$mirror/alpine" ;; esac; \
      sed -i "s|https\?://[A-Za-z0-9._-]*/alpine|${mirror}|g" /etc/apk/repositories; \
    fi

# su-exec allows entrypoint to fix volume ownership and drop root privileges cleanly
RUN apk add --no-cache su-exec

ENV NODE_ENV=production
ENV PORT=3000
ENV SQLITE_DB_PATH=/app/data/calendar_db.sqlite

# Prepare persistent SQLite directory owned by non-root node user
RUN mkdir -p /app/data && chown -R node:node /app/data

# Copy production build output and pruned runtime dependencies (~4 backend deps)
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/package*.json ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT:-3000}/api/health" || exit 1

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "dist/server.cjs"]
