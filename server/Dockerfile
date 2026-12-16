# syntax=docker/dockerfile:1
#
# Two phases:
#   build       - Node + ALL dependencies (TypeScript is a dev dependency) -> compiles src/ to dist/
#   production  - Node + ONLY the runtime dependencies + the compiled dist/. No source, no dev tools, no node_modules copied from the host.
#
# node_modules is never copied from your machine (.dockerignore); each phase creates its own by running npm in the image.
# `npm ci` is `npm install` that installs exactly what package-lock.json says (and fails if the lock file is out of date), so every build is the same.

# ---------- phase 1: build ----------
FROM public.ecr.aws/docker/library/node:22-bookworm-slim AS build
WORKDIR /app

# dependency files first: this layer (and the npm install below) is reused until package.json / package-lock.json change
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# ---------- phase 2: production ----------
FROM public.ecr.aws/docker/library/node:22-bookworm-slim AS production
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev

COPY --from=build /app/dist ./dist
# fonts and logo of the monthly report PDF (src/services/monthlyReport/brand.ts reads them from /app/assets)
COPY assets ./assets

# listing pictures + reimbursement files (FILE_STORAGE_ROOT); the compose file mounts a volume here
RUN mkdir -p /app/storage/imageupload && chown -R node:node /app/storage
USER node

EXPOSE 5000
# the API; the worker image is the same, the compose file overrides the command with `node dist/worker.js`
CMD ["node", "dist/server.js"]
