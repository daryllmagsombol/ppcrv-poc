FROM node:20-bookworm-slim AS builder

# Force a fresh GA workflow trigger (prior commit 0de80d6 didn't push its
# x86 image; the most likely cause is that GitHub doesn't trigger a workflow
# added in the SAME commit on the trigger that added it — adding this no-op
# comment on a SEPARATE following commit guarantees GA fires the API pipeline
# against the freshly-added workflow file).
WORKDIR /repo

RUN corepack enable && corepack prepare pnpm@9.1.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc turbo.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/

RUN pnpm install --frozen-lockfile

COPY apps/api/tsconfig.json apps/api/nest-cli.json apps/api/
COPY apps/api/src apps/api/src

RUN pnpm --filter @pprcv/api build

RUN pnpm --filter @pprcv/api deploy --prod /deploy/api


FROM node:20-bookworm-slim

WORKDIR /app

# Install DuckDB CLI (the API's results/scan/analytics services shell out to
# `duckdb -json -c '...'` via execFile — see apps/api/src/modules/results/
# results.service.ts:74 / scan.service.ts:452 / analytics.service.ts:73).
# Phase A's Dockerfile omitted this, surfacing as 400 "Failed to query election
# results" only when Slice 3 made EFS-mounted Parquet available for the first
# time. Pre-built static linux-amd64 binary from upstream (no emulation; the
# API task def is now x86_64 via Slice 3's runtime-arch switch). Pin to v1.2.2
# to match the Python duckdb>=1.0 wheel used by the ETL aggregator (avoids
# schema/version drift between writer and reader).
ENV DUCKDB_VERSION=1.2.2
RUN apt-get update && apt-get install -y --no-install-recommends wget unzip ca-certificates \
    && wget -q "https://github.com/duckdb/duckdb/releases/download/v${DUCKDB_VERSION}/duckdb_cli-linux-amd64.zip" -O /tmp/duckdb.zip \
    && unzip -p /tmp/duckdb.zip > /usr/local/bin/duckdb \
    && chmod +x /usr/local/bin/duckdb \
    && rm /tmp/duckdb.zip \
    && apt-get purge -y wget unzip && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/* \
    && duckdb -version

ENV NODE_ENV=production

COPY --from=builder /deploy/api/dist ./dist
COPY --from=builder /deploy/api/node_modules ./node_modules
COPY --from=builder /deploy/api/package.json ./package.json
# Contest name mapping (contest_code -> human-readable name) read by
# ResultsService for /api/contests and /api/results. Read from
# /app/data/contest-names.json via CONTEST_NAMES_PATH in the task def.
COPY data/contest-names.json ./data/contest-names.json

EXPOSE 3001

CMD ["node", "dist/main.js"]