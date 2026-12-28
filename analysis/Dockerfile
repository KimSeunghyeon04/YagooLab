FROM node:24-bookworm AS build
WORKDIR /app/analysis
RUN corepack enable
COPY analysis/package.json analysis/pnpm-lock.yaml analysis/pnpm-workspace.yaml ./
COPY analysis/apps/server/package.json apps/server/
COPY analysis/apps/web/package.json apps/web/
COPY analysis/packages/contracts/package.json packages/contracts/
COPY analysis/packages/game-core/package.json packages/game-core/
COPY analysis/packages/persistence/package.json packages/persistence/
COPY analysis/packages/replay/package.json packages/replay/
COPY analysis/packages/engine/package.json packages/engine/
RUN pnpm install --frozen-lockfile
COPY package.json /app/package.json
COPY src/engine /app/src/engine
COPY analysis/tsconfig*.json ./
COPY analysis/packages packages
COPY analysis/apps apps
RUN pnpm build

FROM node:24-bookworm AS api
WORKDIR /app/analysis
COPY --from=build /app/analysis ./
USER node
CMD ["node","apps/server/dist/main.js"]

FROM nginx:1.29-alpine AS web
COPY analysis/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/analysis/apps/web/dist /usr/share/nginx/html
