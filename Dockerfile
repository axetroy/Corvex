FROM node:26.12.1-alpine AS builder

WORKDIR /app
RUN npm install --global pnpm@12.30.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
RUN pnpm install --frozen-lockfile
COPY tsconfig.json eslint.config.js ./
COPY src ./src
RUN pnpm run build && pnpm prune --prod

FROM node:26.12.1-alpine

RUN apk add --no-cache ca-certificates git docker-cli \
    && mkdir -p /data/corvex/state /app \
    && chown -R node:node /data/corvex /app
WORKDIR /app
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --from=builder --chown=node:node /app/node_modules ./node_modules

USER node:node
EXPOSE 8080
ENTRYPOINT ["node", "/app/dist/cli.js"]
CMD ["server"]
