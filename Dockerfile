# syntax=docker/dockerfile:1.7
#
# Expects a prebuilt `dist/` in the build context (CI: bun run build, then
# getsentry/action-release injects debug IDs before this image build).
# Local: run `bun run build` first, then `docker build`.
#
# Do not declare GIT_SHA until after apt/install layers. An ENV that includes
# the commit SHA would bust Chromium and dependency install on every build.

FROM node:26.15.1-bookworm-slim AS build

ENV PUPPETEER_SKIP_DOWNLOAD=true

WORKDIR /app

COPY --from=oven/bun:1.5.0 /usr/local/bin/bun /usr/local/bin/bun

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        autoconf \
        automake \
        build-essential \
        gifsicle \
        libtool \
        python3 \
    && rm -rf /var/lib/apt/lists/*

COPY package.json bun.lock ./
COPY eslint-plugin-tuf ./eslint-plugin-tuf
# dist/ is compiled on the host. Skip devDependencies. Ignore lifecycle scripts
# so postinstall cannot invoke patch-package, which is not installed in production.
# Seed Debian's ARM64 gifsicle before npm rebuild: the npm package ships only an
# x64 binary, then falls back to a ~90s source compile.
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production --ignore-scripts \
    && mkdir -p node_modules/gifsicle/vendor \
    && cp /usr/bin/gifsicle node_modules/gifsicle/vendor/gifsicle \
    && chmod 755 node_modules/gifsicle/vendor/gifsicle \
    && npm pkg delete scripts.postinstall \
    && npm rebuild

COPY dist ./dist

FROM node:26.15.1-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium \
    PUPPETEER_SKIP_DOWNLOAD=true

# Debian's p7zip-full ships without RAR decoders; they live in p7zip-rar (non-free).
# Without them every .rar upload, and every RAR renamed to .zip, fails with "Unsupported Method".
RUN sed -i 's/^Components: main$/Components: main non-free/' /etc/apt/sources.list.d/debian.sources \
    && apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        chromium \
        default-mysql-client \
        fonts-noto-cjk \
        p7zip-full \
        p7zip-rar \
    && rm -rf /var/lib/apt/lists/* \
    && 7z i | grep -q ' Rar5$'

RUN groupadd --gid 10001 tuf \
    && useradd --uid 10001 --gid tuf --create-home --home-dir /home/tuf tuf \
    && mkdir -p /app /srv/tuf/data/cache /srv/tuf/data/logs /srv/tuf/data/uploads \
    && chown -R tuf:tuf /app /srv/tuf /home/tuf

WORKDIR /app
COPY --from=build --chown=tuf:tuf /app/package.json ./
COPY --from=build --chown=tuf:tuf /app/node_modules ./node_modules
COPY --from=build --chown=tuf:tuf /app/dist ./dist

# Migrations are .cjs and outside the compile input list, so they never reach dist/.
# sequelize-cli resolves these three paths relative to WORKDIR through .sequelizerc.
COPY --chown=tuf:tuf .sequelizerc ./
COPY --chown=tuf:tuf src/config/config.cjs ./src/config/config.cjs
COPY --chown=tuf:tuf src/database/migrations ./src/database/migrations
COPY --chown=tuf:tuf src/database/data ./src/database/data

ARG GIT_SHA=
ENV GIT_SHA=${GIT_SHA} \
    SENTRY_RELEASE=${GIT_SHA}

USER 10001:10001
CMD ["node", "dist/app.js"]
