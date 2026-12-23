#
# Two phases:
#   build       - Node + all dependencies -> type-checks and builds the React app (vite) into dist/
#   production  - plain nginx + ONLY the built files. No Node, no node_modules, no source.
#
# node_modules is never copied from your machine (.dockerignore); the build phase creates it with npm.
# `npm ci` is `npm install` that installs exactly what package-lock.json says (and fails if the lock file is out of date).

# ---------- phase 1: build ----------
# (Debian, not Alpine: Rollup's native parser overflows the tiny thread stack of Alpine's musl libc: "Code is nested too deeply")
FROM public.ecr.aws/docker/library/node:22-bookworm-slim AS build
WORKDIR /app

# dependency files first: the npm install layer is reused until they change
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci

# only what `npm run build` (tsc --noEmit && vite build && tsx scripts/check-dist.ts) reads
COPY index.html vite.config.ts tsconfig.json ./
COPY public ./public
COPY src ./src
COPY test ./test
# run by `npm run build` after vite build: fails if a CSS/JS/font file of the build has no content hash (nginx caches those for a year)
COPY scripts/check-dist.ts ./scripts/check-dist.ts
RUN npm run build

# ---------- phase 2: production ----------
# the unprivileged nginx image runs as a normal user and listens on 8080; it still renders /etc/nginx/templates/*.template with the environment variables
FROM public.ecr.aws/nginx/nginx-unprivileged:1.27-alpine AS production

# where nginx forwards /app/api, /admin/api and /app/imageupload (the Node server container, see docker-compose.yml)
ENV BACKEND_URL=http://server:5000

# the app is built for the base path /app/, so the files live in <root>/app/ and the URL maps straight onto the folder
COPY --from=build /app/dist /usr/share/nginx/html/app
COPY nginx.conf.template /etc/nginx/templates/default.conf.template

EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:8080/healthz || exit 1
