FROM python:3.12-slim

WORKDIR /app

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1

RUN pip install --no-cache-dir \
      "duckdb>=1.0" \
      "redis>=5.0" \
      "psycopg2-binary>=2.9" \
      "pyarrow>=15.0"

COPY apps/etl/pyproject.toml ./
COPY apps/etl/src ./src
COPY apps/etl/scripts ./scripts

ENV PYTHONPATH=/app/src

ENTRYPOINT ["python", "scripts/run_aggregation.py"]