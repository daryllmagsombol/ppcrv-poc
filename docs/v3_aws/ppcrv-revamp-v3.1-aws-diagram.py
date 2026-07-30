"""PPCRV Revamp v4 - AWS Architecture Diagram.

Audit-corrected rebuild of ppcrv-revamp-v3-aws-diagram.py.

The v3 script diverged from ppcrv-poc-main/docs/readme-re-arch-v3.md in
several material ways: it kept SQS as the main ETL queue (v3 moved the
queue into Redis), split the API into three services (v3 uses one API
container for both /metrics and /validate), conflated three S3 buckets
into one, labeled Aurora as "PostgreSQL/MySQL" (v3 mandates Postgres
only), and omitted the Lambda Trigger, Redis Pub/Sub, Redis Rebuild
Script, Athena, SNS, and CloudWatch.

This v4 script restores every component and edge documented in
readme-re-arch-v3.md without inventing services that the baseline docs
do not mention. See the module-level audit table in the accompanying
report for the full discrepancy list.

Prerequisites
-------------
    pip install diagrams
    brew install graphviz          # macOS (or apt install graphviz on Linux)

Run
---
    python ppcrv-revamp-v4-aws-diagram.py

Outputs ``ppcrv-revamp-v4-aws-diagram.png`` in the working directory.
"""

import os

# Graphviz ships in different Homebrew prefixes depending on Intel/Apple
# Silicon; add both so the diagrams library can find the `dot` binary.
os.environ["PATH"] += os.pathsep + "/opt/homebrew/bin"
os.environ["PATH"] += os.pathsep + "/usr/local/bin"

from diagrams import Cluster, Diagram, Edge
from diagrams.aws.analytics import Athena
from diagrams.aws.compute import Fargate, Lambda
from diagrams.aws.database import Aurora, ElasticacheForRedis
from diagrams.aws.general import Users
from diagrams.aws.integration import SNS, SQS
from diagrams.aws.management import Cloudwatch
from diagrams.aws.network import ALB, CloudFront
from diagrams.aws.storage import S3

# ---------------------------------------------------------------------------
# Edge style constants - consistent colour coding per concern.
#   green  : primary data flow (read/write metrics, Parquet, pub/sub)
#   blue   : relational database I/O
#   gray   : observability (always dashed)
#   red    : failure / alerting paths (always dashed)
# ---------------------------------------------------------------------------
EDGE_DASH = "dashed"
EDGE_COLOR_DATA = "#2E7D32"
EDGE_COLOR_DB = "#1565C0"
EDGE_COLOR_OBS = "#546E7A"
EDGE_COLOR_ALERT = "#C62828"


def _data(label: str) -> Edge:
    """Edge style for the primary data path."""
    return Edge(label=label, color=EDGE_COLOR_DATA)


def _db(label: str) -> Edge:
    """Edge style for relational database reads/writes."""
    return Edge(label=label, color=EDGE_COLOR_DB)


def _obs(label: str) -> Edge:
    """Edge style for observability/telemetry (dashed)."""
    return Edge(label=label, style=EDGE_DASH, color=EDGE_COLOR_OBS)


def _alert(label: str) -> Edge:
    """Edge style for failure / alert routing (dashed)."""
    return Edge(label=label, style=EDGE_DASH, color=EDGE_COLOR_ALERT)


def main() -> None:
    """Render the PPCRV v3 architecture as a single PNG diagram."""

    with Diagram(
        "PPCRV Revamp v4 - AWS Architecture",
        show=True,
        direction="TB",
        graph_attr={
            "fontsize": "18",
            "bgcolor": "white",
            "pad": "1.0",
            "nodesep": "0.8",
            "ranksep": "1.0",
            "splines": "ortho",
        },
        outformat="png",
        filename="ppcrv-revamp-v4-aws-diagram",
    ):
        # ====================================================================
        # EXTERNAL CLIENTS
        # ====================================================================
        with Cluster("External Clients"):
            public = Users("Public Clients\nAccess UI + Query Metrics")
            volunteer = Users("Volunteer Clients\nValidate + Upload CSV")

        # ====================================================================
        # AWS CLOUD
        # ====================================================================
        with Cluster("AWS Cloud"):

            # ----------------------------------------------------------------
            # EDGE & CDN TIER
            #   CloudFront fronts both the static SPA (cached at the edge)
            #   and the API (/api/metrics cached 30s per optimization #1).
            # ----------------------------------------------------------------
            with Cluster("Edge & CDN"):
                cf = CloudFront(
                    "CloudFront + WAF\n"
                    "CDN / Edge Cache / DDoS\n"
                    "API cache 30s TTL"
                )
                s3_ui = S3("S3 Static UI\nReact SPA (frontend host)")
                alb = ALB("ALB\nThrottling + Health Checks")

            # ----------------------------------------------------------------
            # COMPUTE TIER (Fargate + Lambda)
            #   v3 mandates ONE API container serving /metrics and /validate,
            #   and ONE ETL container BRPOPing from the Redis queue.
            # ----------------------------------------------------------------
            with Cluster("Fargate Compute"):
                with Cluster("Containers"):
                    api = Fargate(
                        "API Container\n"
                        "FastAPI / Express\n"
                        "Routes: /metrics, /validate"
                    )
                    etl = Fargate(
                        "ETL Container\n"
                        "Python + DuckDB\n"
                        "BRPOP from Redis queue"
                    )

                trigger = Lambda(
                    "Lambda Trigger\nS3 ObjectCreated\nLPUSH to Redis"
                )
                rebuild = Lambda(
                    "Redis Rebuild Script\n"
                    "Scheduled + Startup\n"
                    "Athena -> Redis"
                )

            # ----------------------------------------------------------------
            # STORAGE TIER
            #   Three S3 buckets with distinct purposes - the v3 script
            #   collapsed them into one "2.5GB CSV" bucket.
            # ----------------------------------------------------------------
            with Cluster("Storage"):
                s3_upload = S3(
                    "S3 CSV Upload\nRaw input (up to 2GB / file)"
                )
                s3_parquet = S3(
                    "S3 Parquet\nAudit Trail (source of truth)"
                )

            # ----------------------------------------------------------------
            # DATA TIER - ElastiCache Redis (Single Instance)
            #   One cache.t3.small handles three workloads. Modeling them
            #   as three logical nodes inside one cluster is the clearest
            #   way to convey the v3 consolidation decision.
            # ----------------------------------------------------------------
            with Cluster("ElastiCache Redis (Single Instance)"):
                cache = ElasticacheForRedis(
                    "Cache\n"
                    "Vote Metrics\n"
                    "PRECINCT:* / CONTEST:*"
                )
                queue = ElasticacheForRedis(
                    "Queue\n"
                    "etl:queue / etl:processing / etl:failed"
                )
                pubsub = ElasticacheForRedis(
                    "Pub/Sub\n"
                    "etl:done / etl:error"
                )

            # ----------------------------------------------------------------
            # RELATIONAL DATABASE
            #   Aurora Serverless v2 - STANDARD SQL ONLY (no Aurora Data
            #   API) per the v3 cloud-agnostic mandate.
            # ----------------------------------------------------------------
            aurora = Aurora(
                "Aurora Serverless v2\n"
                "Postgres - Validation Records\n"
                "Standard SQL only"
            )

            # ----------------------------------------------------------------
            # ANALYTICS - powers Redis rebuild + reconciliation (Flow 5)
            # ----------------------------------------------------------------
            athena = Athena(
                "Amazon Athena\n"
                "Rebuild + Reconciliation queries"
            )

            # ----------------------------------------------------------------
            # DURABLE MESSAGING
            #   SQS DLQ = failed Lambda invocations only (NOT the ETL
            #   queue). SNS = durable operator alerts that survive Redis
            #   restarts.
            # ----------------------------------------------------------------
            with Cluster("Durable Messaging"):
                sqs_dlq = SQS("SQS DLQ\nFailed invocations")
                sns = SNS("SNS Alerts\nDurable operator notifications")

            # ----------------------------------------------------------------
            # OBSERVABILITY
            # ----------------------------------------------------------------
            cloudwatch = Cloudwatch(
                "CloudWatch + X-Ray\n"
                "Alarms / Dashboards / Tracing"
            )

        # ====================================================================
        # CONNECTIONS
        # ====================================================================

        # --- External -> Edge -------------------------------------------------
        public >> _data("Access UI") >> cf
        public >> _data("Query Metrics") >> cf
        volunteer >> _data("Validate API") >> cf
        volunteer >> _data("Upload CSV (presigned URL)") >> s3_upload

        # --- Edge -> Frontend / API -----------------------------------------
        cf >> _data("Static HTML") >> s3_ui
        cf >> _data("API Routes") >> alb
        alb >> _data("Forward") >> api

        # --- API -> Data -----------------------------------------------------
        api >> _data("GET/SET metrics") >> cache
        api >> _db("INSERT validation records") >> aurora
        api >> _data("SUBSCRIBE etl:done\nInvalidate cache") >> pubsub
        api >> _obs("Metrics + logs") >> cloudwatch

        # --- Ingest pipeline: S3 -> Lambda -> Redis queue --------------------
        s3_upload >> _data("S3 Event") >> trigger
        trigger >> _data("LPUSH files") >> queue
        trigger >> _alert("Dead letter") >> sqs_dlq
        sqs_dlq >> _alert("Alert") >> sns

        # --- ETL worker loop -------------------------------------------------
        etl >> _data("BRPOP tasks") >> queue
        etl >> _data("Download CSV") >> s3_upload
        etl >> _data("Write Parquet") >> s3_parquet
        etl >> _data("Write metrics") >> cache
        etl >> _data("PUBLISH done") >> pubsub
        etl >> _alert("Failure alert") >> sns
        etl >> _obs("Metrics + logs") >> cloudwatch

        # --- Redis Rebuild (Athena -> Redis) ---------------------------------
        # The rebuild script queries S3 Parquet via Athena and repopulates
        # the Redis cache after idle-period auto-shutdown.
        rebuild >> _data("Trigger query") >> athena
        athena >> _data("Scan Parquet") >> s3_parquet
        rebuild >> _data("Rebuild metrics") >> cache


if __name__ == "__main__":
    main()