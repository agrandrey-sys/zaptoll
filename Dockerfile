FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json ./
COPY src ./src
COPY public ./public
COPY mcp ./mcp

ENV NODE_ENV=production
ENV PORT=8787
ENV HOST=0.0.0.0
ENV ZAPTOLL_DB_PATH=/data/zaptoll.sqlite
ENV ZAPTOLL_SANDBOX_TOPUP=0

RUN mkdir -p /data

VOLUME ["/data"]
EXPOSE 8787

CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.js"]
