# syntax=docker/dockerfile:1
# Build from the repo root: docker build -t brigarr-helper:<version> -f apps/helper/Dockerfile .
ARG NODE_IMAGE=node:22.23.3-trixie-slim@sha256:28d03803f09ba76560e273af33beb7eda4ed68fa0698bc9bd15e9a6e35693923

FROM ${NODE_IMAGE} AS build
WORKDIR /src
RUN npm install -g pnpm@9.15.9
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm vitest run apps/helper \
 && pnpm --filter @brigarr/helper build

FROM ${NODE_IMAGE}
ARG APP_VERSION=0.16.3
ENV NODE_ENV=production APP_VERSION=${APP_VERSION} HELPER_PORT=8791 HELPER_BACKUP_DIR=/backups
WORKDIR /app
COPY --from=build --chown=0:0 /src/apps/helper/dist/main.js /app/main.js
RUN mkdir -p /backups && chown 1000:1000 /backups
USER 1000:1000
VOLUME /backups
EXPOSE 8791
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.HELPER_PORT+'/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "main.js"]
