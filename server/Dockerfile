FROM oven/bun:1.4.4 AS build
WORKDIR /app
COPY . .
RUN bun ci && bun run build && bun ci --production
FROM node:24-slim
WORKDIR /app
COPY --from=build /app /app
CMD ["node", "server/dist/index.js"]
