# Backend image. Build from the REPO ROOT - the backend imports the shared
# symbol lists in ../data:
#   docker build -f backend/Dockerfile -t exness-backend .
#   docker run --env-file backend/.env -p 3002:3002 exness-backend
FROM oven/bun:1.3 AS base
WORKDIR /app

COPY backend/package.json backend/bun.lock ./backend/
RUN cd backend && bun install --frozen-lockfile --production

COPY data ./data
COPY backend/src ./backend/src
COPY backend/tsconfig.json ./backend/

WORKDIR /app/backend
ENV NODE_ENV=production
ENV PORT=3002
# One port serves REST + /ws; no separate WS listener in containers
ENV WS_PORT=0
EXPOSE 3002
USER bun
CMD ["bun", "src/index.ts"]
