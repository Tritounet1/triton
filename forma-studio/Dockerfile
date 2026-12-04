FROM rust:1.100.1-alpine AS anim

ARG TRITOU_ANIM_VERSION=v0.2.1
RUN apk add --no-cache musl-dev \
 && cargo install --locked --root /opt/tritou-anim \
      --git https://github.com/Tritounet1/tritou-anim --tag "${TRITOU_ANIM_VERSION}" tritou_anim

FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false \
    TRITOU_ANIM_BIN=/usr/local/bin/tritou-anim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=anim /opt/tritou-anim/bin/tritou-anim /usr/local/bin/tritou-anim
COPY server ./server

RUN mkdir -p /data && chown node:node /data

USER node

VOLUME /data
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/health" >/dev/null || exit 1

CMD ["node", "server/index.mjs"]
