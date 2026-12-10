# syntax=docker/dockerfile:1.20.0@sha256:26147acbda4f14c5add9946e2fd2ed543fc402884fd75146bd342a7f6271dc1d

FROM node:24-alpine@sha256:d32cdf619f63fe0471182d08996dd516c6275bb5fd31ae06e55a570bd9e1ad43 AS build

ENV PNPM_HOME=/pnpm
ENV PNPM_STORE_DIR=/pnpm/store
ENV PATH=$PNPM_HOME:$PATH

RUN corepack enable
WORKDIR /workspace

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY patches patches
COPY apps/product/package.json apps/product/package.json
COPY --parents packages/*/package.json ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
  pnpm install --frozen-lockfile

COPY tsconfig.base.json eslint.config.mjs ./
COPY apps/product apps/product
# Product also imports platform-neutral snapshot helpers shared with Desktop.
COPY apps/desktop/src/shared apps/desktop/src/shared
COPY packages packages
# Install source-backed workspace packages before building the compiled artifact.
# Re-inject after compilation so deployment cannot retain manifest-only copies.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
  pnpm install --frozen-lockfile --offline \
  && pnpm artifacts:prepare \
  && pnpm install --frozen-lockfile --offline --ignore-scripts \
  && pnpm --filter @societas/product build \
  && pnpm --filter @societas/product deploy --prod /opt/product \
  && node apps/product/scripts/verify-server-bundle.mjs /opt/product/dist/server/index.js

FROM node:24-alpine@sha256:d32cdf619f63fe0471182d08996dd516c6275bb5fd31ae06e55a570bd9e1ad43 AS runtime

RUN apk add --no-cache tini

# Runtime dependencies are deployed above; package managers are build-time tools.
# Remove their complete distributions, including npm's bundled dependencies.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      "/opt/yarn-v${YARN_VERSION}" \
  && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/pnpm /usr/local/bin/pnpx /usr/local/bin/yarn /usr/local/bin/yarnpkg \
  && test ! -e /usr/local/lib/node_modules/npm \
  && test ! -e /usr/local/lib/node_modules/corepack \
  && test ! -e "/opt/yarn-v${YARN_VERSION}" \
  && for manager in npm npx corepack pnpm pnpx yarn yarnpkg; do \
      if command -v "$manager" >/dev/null 2>&1; then \
        echo "Unexpected runtime package manager: $manager" >&2; exit 1; \
      fi; \
    done \
  && node --version

ENV HOST=0.0.0.0
ENV NODE_ENV=production
ENV PORT=3000

WORKDIR /app
COPY --from=build --chown=node:node /opt/product ./

USER node
EXPOSE 3000

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/server/index.js"]
