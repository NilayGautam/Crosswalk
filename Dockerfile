# The hosted Crosswalk server: one process serving the API and the built web app.
FROM node:24-slim AS build
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build

# The server starts with node itself rather than pnpm, so a cold start downloads
# nothing and the stop signal reaches the server directly.
FROM node:24-slim
COPY --from=build /app /app
WORKDIR /app/apps/api
ENV NODE_ENV=production \
    CROSSWALK_HOST=0.0.0.0 \
    CROSSWALK_PORT=8080 \
    CROSSWALK_WEB_DIST=/app/apps/web/out \
    CROSSWALK_DATA_DIR=/tmp/crosswalk
EXPOSE 8080
USER node
CMD ["node", "--import", "tsx", "src/index.ts"]
