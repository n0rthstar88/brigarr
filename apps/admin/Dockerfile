# syntax=docker/dockerfile:1
# Build from the repo root: docker build -t brigarr-admin:<version> -f apps/admin/Dockerfile .
ARG NODE_IMAGE=node:22.23.3-trixie-slim@sha256:28d03803f09ba76560e273af33beb7eda4ed68fa0698bc9bd15e9a6e35693923

FROM ${NODE_IMAGE} AS build
WORKDIR /src
RUN npm install -g pnpm@9.15.9
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm check \
 && pnpm --filter @brigarr/admin build \
 && pnpm --filter @brigarr/admin deploy --prod /out \
 && cp -r apps/admin/dist /out/dist

FROM ${NODE_IMAGE}
ARG APP_VERSION=0.19.1
ENV NODE_ENV=production \
    APP_VERSION=${APP_VERSION} \
    WEB_DIR=/app/dist/web \
    CONFIG_DIR=/config \
    PORT=8790
WORKDIR /app
# ffprobe for the download checks (Debian's ffmpeg package, so security updates come with the base image refresh).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build --chown=0:0 /out /app
# Build facts for the footer and About (2026-12-04). After the app COPY, so a code change always re-runs it.
ARG BUILD_COMMIT=
RUN printf '{"commit":"%s","date":"%s"}' "$BUILD_COMMIT" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > /app/build-info.json
RUN mkdir -p /config && chown 1000:1000 /config
USER 1000:1000
VOLUME /config
EXPOSE 8790
# Uses https when the cert settings are present (self-signed, so verification is off for this local check only).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["sh", "-c", "if [ -n \"$HTTPS_CERT_FILE\" ]; then S=https; else S=http; fi; NODE_TLS_REJECT_UNAUTHORIZED=0 node -e \"fetch('$S://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))\""]
CMD ["node", "dist/server/main.js"]
