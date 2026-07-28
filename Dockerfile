FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY --chown=node:node server.mjs ./server.mjs
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public

RUN mkdir /data && chown node:node /data

ENV NODE_ENV=production \
    FILE_RELAY_HOST=0.0.0.0 \
    FILE_RELAY_PORT=8790 \
    FILE_RELAY_ROOT=/data

USER node
EXPOSE 8790

CMD ["node", "server.mjs"]

