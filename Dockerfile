FROM node:22-bookworm-slim AS builder

RUN apt-get update && apt-get install -y --no-install-recommends g++ make \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /src
COPY Makefile ./
COPY src/ ./src/
RUN make build/coach_server_worker

FROM node:22-bookworm-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server/ ./server/
COPY docs/ ./docs/
COPY --from=builder /src/build/coach_server_worker ./build/coach_server_worker

# Optional public Firebase web config (copied only when present via Cloud Build context)
USER node
EXPOSE 8080
CMD ["node", "server/index.mjs"]
