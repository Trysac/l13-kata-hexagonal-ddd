# One image for both implementations (odd/tasks/docker-phase.md D1); compose picks the entry point.
FROM node:26.15.1-bookworm-slim AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN npx -y pnpm@10.34.9 install --prod --frozen-lockfile --ignore-scripts

FROM node:26.15.1-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production KATAJAM_HOST=0.0.0.0
COPY --from=deps /app/node_modules node_modules
COPY package.json kata.config.json ./
COPY packages packages
COPY adapters adapters
COPY apps/server apps/server
COPY apps/control-layered apps/control-layered
COPY vendor/katajam-spec vendor/katajam-spec
USER node
CMD ["node", "apps/server/main.ts"]
