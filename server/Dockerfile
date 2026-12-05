FROM oven/bun:1.4.4 AS manifests
WORKDIR /app
COPY package.json bun.lock ./
COPY server/package.json server/
COPY web/package.json web/
COPY packages/semantic/package.json packages/semantic/
COPY packages/result-view/package.json packages/result-view/

FROM manifests AS production
RUN bun ci --production --filter @pa/server --filter @pa/semantic --filter @pa/web --filter @pa/result-view && rm bun.lock

FROM manifests AS build
RUN bun ci
COPY . .
RUN bun run build

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production PA_BIND_HOST=0.0.0.0
COPY --from=production /app/ ./
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/web/dist ./web/dist
COPY --from=build /app/packages/semantic/dist ./packages/semantic/dist
COPY --from=build /app/web/serve.js ./web/serve.js
COPY --from=build /app/packages/result-view/dist ./packages/result-view/dist
CMD ["node", "web/serve.js"]
