# syntax=docker/dockerfile:1

# ---------- 构建阶段 ----------
FROM node:24-bookworm-slim AS build
WORKDIR /app

COPY package*.json ./
COPY server/package*.json server/
COPY client/package*.json client/
RUN npm install --no-audit --no-fund \
 && npm --prefix server install --no-audit --no-fund \
 && npm --prefix client install --no-audit --no-fund

COPY . .
RUN npm --prefix client run build

# ---------- 运行阶段 ----------
FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3001 WORKSPACE_ROOT=/app/server/workspaces BROWSER_EXECUTABLE_PATH=/usr/bin/chromium

COPY --from=build /app/package*.json ./
COPY --from=build /app/server ./server
COPY --from=build /app/shared ./shared
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/client/dist ./client/dist
COPY --from=build /app/client/package*.json ./client/

RUN apt-get update && apt-get install -y --no-install-recommends chromium ca-certificates fonts-liberation \ && rm -rf /var/lib/apt/lists/* \ && mkdir -p /app/server/data /app/server/exports /app/server/downloads /app/server/workspaces \
 && chown -R node:node /app

USER node
VOLUME ["/app/server/data", "/app/server/exports", "/app/server/downloads", "/app/server/workspaces"]
EXPOSE 3001

CMD ["node", "--env-file-if-exists=/app/.env", "server/src/index.ts"]