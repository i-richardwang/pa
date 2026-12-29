FROM oven/bun:1.5.0-slim AS base
WORKDIR /app

FROM base AS manifests
COPY package.json bun.lock ./
COPY server/package.json server/
COPY web/package.json web/
COPY packages/kernel/package.json packages/kernel/
COPY packages/result-view/package.json packages/result-view/

FROM manifests AS production
RUN bun ci --production && rm bun.lock

FROM manifests AS build
RUN bun ci
COPY . .
RUN bun run build

FROM base
ENV NODE_ENV=production PA_BIND_HOST=0.0.0.0
COPY --from=production /app/ ./
COPY packages/kernel/src ./packages/kernel/src
COPY server/src ./server/src
COPY web/serve.ts ./web/
COPY --from=build /app/web/dist ./web/dist
CMD ["bun", "web/serve.ts"]
