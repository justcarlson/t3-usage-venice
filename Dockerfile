FROM node:26-slim AS builder

RUN npm install --global pnpm@12.29.0

ENV CI=true
WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY packages/capability/package.json packages/capability/tsconfig.json packages/capability/tsconfig.build.json ./packages/capability/
COPY packages/core/package.json packages/core/tsconfig.json packages/core/tsconfig.build.json ./packages/core/
COPY apps/cli/package.json apps/cli/tsconfig.json apps/cli/tsconfig.build.json ./apps/cli/

RUN pnpm install --frozen-lockfile --ignore-scripts

COPY packages/capability/src ./packages/capability/src
COPY packages/core/src ./packages/core/src
COPY apps/cli/src ./apps/cli/src
COPY apps/cli/bin ./apps/cli/bin

RUN pnpm run build \
    && pnpm prune --prod --ignore-scripts

FROM node:26-slim AS runtime

LABEL org.opencontainers.image.title="t3-usage-venice" \
      org.opencontainers.image.description="Venice AI HTTP usage limit source for T3 Code" \
      org.opencontainers.image.source="https://github.com/justcarlson/t3-usage-venice" \
      org.opencontainers.image.licenses="MIT"

ENV NODE_ENV=production \
    HOST=127.0.0.1 \
    PORT=8787 \
    QUOTA_PATH=/usage/venice

WORKDIR /app

COPY --from=builder /app/package.json /app/pnpm-workspace.yaml ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/capability/package.json ./packages/capability/
COPY --from=builder /app/packages/capability/dist ./packages/capability/dist
COPY --from=builder /app/packages/capability/node_modules ./packages/capability/node_modules
COPY --from=builder /app/packages/core/package.json ./packages/core/
COPY --from=builder /app/packages/core/dist ./packages/core/dist
COPY --from=builder /app/packages/core/node_modules ./packages/core/node_modules
COPY --from=builder /app/apps/cli/package.json ./apps/cli/
COPY --from=builder /app/apps/cli/dist ./apps/cli/dist
COPY --from=builder /app/apps/cli/bin ./apps/cli/bin
COPY --from=builder /app/apps/cli/node_modules ./apps/cli/node_modules
COPY README.md LICENSE ./

USER 65532:65532

EXPOSE 8787

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD ["node", "/app/apps/cli/dist/main.js", "healthcheck"]

ENTRYPOINT ["node", "/app/apps/cli/dist/main.js"]
CMD ["serve"]
