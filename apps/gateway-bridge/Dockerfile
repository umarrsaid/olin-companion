# syntax=docker/dockerfile:1

FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json ./
COPY packages/avatar-core/package.json ./packages/avatar-core/
COPY apps/gateway-bridge/package.json ./apps/gateway-bridge/
COPY apps/web-tv/package.json ./apps/web-tv/

RUN npm ci \
  --workspace=@oline/avatar-core \
  --workspace=@oline/gateway-bridge \
  --workspace=@oline/web-tv \
  --include-workspace-root

COPY packages/avatar-core/tsconfig.json ./packages/avatar-core/
COPY packages/avatar-core/src ./packages/avatar-core/src

COPY apps/gateway-bridge/tsconfig.json ./apps/gateway-bridge/
COPY apps/gateway-bridge/src ./apps/gateway-bridge/src

COPY apps/web-tv/index.html apps/web-tv/tsconfig.json apps/web-tv/vite.config.ts ./apps/web-tv/
COPY apps/web-tv/public ./apps/web-tv/public
COPY apps/web-tv/src ./apps/web-tv/src

RUN npm run build:core && npm run build:bridge && npm run build:tv

FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production \
    PORT=8789 \
    HOST=0.0.0.0

COPY package.json package-lock.json ./
COPY packages/avatar-core/package.json ./packages/avatar-core/
COPY apps/gateway-bridge/package.json ./apps/gateway-bridge/
COPY apps/web-tv/package.json ./apps/web-tv/

RUN npm ci \
  --omit=dev \
  --workspace=@oline/avatar-core \
  --workspace=@oline/gateway-bridge \
  --include-workspace-root \
  && npm cache clean --force

COPY --from=builder /app/packages/avatar-core/dist ./packages/avatar-core/dist
COPY --from=builder /app/apps/gateway-bridge/dist ./apps/gateway-bridge/dist
COPY --from=builder /app/apps/web-tv/dist ./apps/web-tv/dist

RUN mkdir -p /app/apps/gateway-bridge/data /app/data \
  && chown -R node:node /app

USER node

EXPOSE 8789

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8789) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/gateway-bridge/dist/server.js"]
