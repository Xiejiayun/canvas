FROM node:24-alpine AS build

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH

RUN corepack enable
WORKDIR /workspace

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY apps/product/package.json apps/product/package.json
COPY packages packages
RUN pnpm install --frozen-lockfile

COPY tsconfig.base.json eslint.config.mjs ./
COPY apps/product apps/product
RUN pnpm --filter @societas/product build \
  && pnpm --filter @societas/product deploy --prod /opt/product

FROM node:24-alpine AS runtime

ENV HOST=0.0.0.0
ENV NODE_ENV=production
ENV PORT=3000

WORKDIR /app
COPY --from=build --chown=node:node /opt/product ./

USER node
EXPOSE 3000

CMD ["node", "dist/server/index.js"]
