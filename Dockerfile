FROM node:20-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY . .
RUN npm run build

# ── runtime ─────────────────────────────────────────────────────────────────
FROM node:20-alpine

WORKDIR /app

COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist

# Select the service at runtime via SERVICE_NAME env var.
# docker-compose sets this per service; the shell exec passes signals to Node.
# `nest build <name>` writes to dist/services/<name>/ (the outDir in
# services/<name>/tsconfig.app.json) but keeps the source tree under it, because
# the services import the libs and so the compiled root is the repository root.
# docker/container-entry.spec.ts checks this path against the build.
CMD ["sh", "-c", "exec node dist/services/${SERVICE_NAME}/services/${SERVICE_NAME}/src/main.js"]
