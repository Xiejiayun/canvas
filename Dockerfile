# syntax=docker/dockerfile:1.20.0@sha256:26147acbda4f14c5add9946e2fd2ed543fc402884fd75146bd342a7f6271dc1d

FROM node:24-alpine@sha256:d32cdf619f63fe0471182d08996dd516c6275bb5fd31ae06e55a570bd9e1ad43 AS build

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH

RUN corepack enable
WORKDIR /workspace

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/product/package.json apps/product/package.json
COPY --parents packages/*/package.json ./
RUN pnpm install --frozen-lockfile

COPY tsconfig.base.json eslint.config.mjs ./
COPY apps/product apps/product
COPY packages packages
# Refresh injected workspace packages from source without downloading dependencies again.
RUN pnpm install --frozen-lockfile --offline \
  && pnpm --filter @societas/product build \
  && pnpm --filter @societas/product deploy --prod /opt/product

FROM node:24-alpine@sha256:d32cdf619f63fe0471182d08996dd516c6275bb5fd31ae06e55a570bd9e1ad43 AS runtime

ENV HOST=0.0.0.0
ENV NODE_ENV=production
ENV PORT=3000

WORKDIR /app
COPY --from=build --chown=node:node /opt/product ./

USER node
EXPOSE 3000

CMD ["node", "dist/server/index.js"]
