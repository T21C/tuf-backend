# syntax=docker/dockerfile:1.7
#
# Expects a prebuilt `dist/` in the build context (CI: npm run build, then
# getsentry/action-release injects debug IDs before this image build).
# Local: run `npm run build` first, then `docker build`.
#
# Do not declare GIT_SHA until after apt/npm layers. An ENV that includes
# the commit SHA would bust Chromium and `npm ci` on every build.

FROM node:22.23.4-bookworm-slim AS build

ENV PUPPETEER_SKIP_DOWNLOAD=true

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        autoconf \
        automake \
        build-essential \
        libtool \
        python3 \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY eslint-plugin-tuf ./eslint-plugin-tuf
# dist/ is compiled on the host. Skip devDependencies. Drop root postinstall
# (patch-package) so npm rebuild cannot invoke a binary that was never installed.
RUN --mount=type=cache,target=/root/.npm \
    npm ci --omit=dev --ignore-scripts \
    && npm pkg delete scripts.postinstall \
    && npm rebuild

COPY dist ./dist

FROM node:22.23.4-bookworm-slim AS runtime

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

# Migrations are .cjs and outside the tsc include list, so they never reach dist/.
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
