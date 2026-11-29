# The hosted Crosswalk server: one process serving the API and the built web app.
FROM node:24-slim AS build
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build

FROM node:24-slim
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY --from=build /app /app
ENV NODE_ENV=production \
    CROSSWALK_HOST=0.0.0.0 \
    CROSSWALK_PORT=8080 \
    CROSSWALK_WEB_DIST=/app/apps/web/out \
    CROSSWALK_DATA_DIR=/tmp/crosswalk
EXPOSE 8080
USER node
CMD ["pnpm", "--filter", "@crosswalk/api", "start"]
