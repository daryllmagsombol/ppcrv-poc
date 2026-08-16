# Multi-runtime ETL image: Python (aggregator) + Node (bundled seed-redis.ts).
# Built from repo root: `docker build -f apps/etl/Dockerfile -t <tag> .`
#
# Base image `python:3.12-slim` matches the plan exactly (no deviation). Debian
# trixie's apt ships Node 20, which lacks `--experimental-strip-types` (that
# flag requires Node >= 22.6), so the bundled TypeScript seed script is run
# via the `ts-node` npm package instead of `node --experimental-strip-types`.
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PYTHONPATH=/app/src \
    AWS_DEFAULT_REGION=ap-southeast-1

RUN apt-get update \
    && apt-get install -y --no-install-recommends nodejs npm ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir \
      "duckdb>=1.0" \
      "redis>=5.0" \
      "psycopg2-binary>=2.9" \
      "pyarrow>=15.0" \
      "boto3>=1.34" \
      "awscli>=1.32"

RUN npm install -g --no-save ts-node typescript@5

WORKDIR /seed
COPY apps/etl/seed/package.json /seed/package.json
COPY apps/etl/seed/tsconfig.json /seed/tsconfig.json
RUN npm install --omit=dev
COPY apps/api/scripts/seed-redis.ts /seed/seed-redis.ts

WORKDIR /app
COPY apps/etl/src ./src
COPY apps/etl/scripts ./scripts
COPY apps/etl/pyproject.toml ./

ENTRYPOINT ["python", "scripts/run_etl_job.py"]