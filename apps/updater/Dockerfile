# syntax=docker/dockerfile:1
# Build from the repo root: docker build -t brigarr-updater:<version> -f apps/updater/Dockerfile .
ARG NODE_IMAGE=node:22.23.3-trixie-slim@sha256:28d03803f09ba76560e273af33beb7eda4ed68fa0698bc9bd15e9a6e35693923
ARG DOCKER_CLI=docker:cli@sha256:4e60c31615e83523afbb59773b25d055c0da9edcd5f80a4c6a6eebad49de1a25

FROM ${DOCKER_CLI} AS dockercli

FROM ${NODE_IMAGE} AS build
WORKDIR /src
RUN npm install -g pnpm@9.15.9
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm vitest run apps/updater \
 && pnpm --filter @brigarr/updater build

FROM ${NODE_IMAGE}
ARG APP_VERSION=0.11.0
ENV NODE_ENV=production APP_VERSION=${APP_VERSION} UPDATER_PORT=8794 UPDATER_BACKUP_DIR=/backups
WORKDIR /app
# docker + the compose plugin: the updater recreates one service with `docker compose … up -d --no-deps <service>`.
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=dockercli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
COPY --from=build --chown=0:0 /src/apps/updater/dist/main.js /app/main.js
# Runs as root on purpose: it talks to the Docker socket and must restore config files with their owners.
VOLUME /backups
EXPOSE 8794
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "require('https').get({host:'127.0.0.1',port:process.env.UPDATER_PORT,path:'/v1/health',rejectUnauthorized:false},r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"]
CMD ["node", "main.js"]
