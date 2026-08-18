import { RDSClient, CreateDBClusterSnapshotCommand } from '@aws-sdk/client-rds';
import { Pool } from 'pg';
import Redis from 'ioredis';
import { exit, env } from 'node:process';

async function main(): Promise<void> {
  if (env.CONFIRM !== 'ppcrv') {
    console.error('CONFIRM mismatch, exiting');
    exit(1);
  }

  const pgHost = env.PGHOST;
  const pgDatabase = env.PGDATABASE;
  const pgUser = env.PGUSER;
  const pgPassword = env.PGPASSWORD;
  const redisUrl = env.REDIS_URL;
  const clusterId = env.RDS_CLUSTER_IDENTIFIER;
  const awsRegion = env.AWS_REGION ?? 'ap-southeast-1';

  if (!clusterId) {
    console.warn(
      'RDS_CLUSTER_IDENTIFIER not set; skipping pre-purge snapshot (the Terraform reset task def does not inject it). Purge will continue.'
    );
  } else {
    const snapshotId = `ppcrv-reset-${Date.now()}`;
    const rds = new RDSClient({ region: awsRegion });
    try {
      const res = await rds.send(
        new CreateDBClusterSnapshotCommand({ DBClusterSnapshotIdentifier: snapshotId, DBClusterIdentifier: clusterId })
      );
      console.log('Snapshot created:', res?.DBClusterSnapshot?.DBClusterSnapshotArn ?? snapshotId);
    } catch (err) {
      console.warn('Snapshot step failed (continuing with purge):', err instanceof Error ? err.message : String(err));
    }
  }

  if (!pgHost || !pgDatabase || !pgUser || !pgPassword) {
    throw new Error('Missing required PG env vars (PGHOST, PGDATABASE, PGUSER, PGPASSWORD)');
  }
  if (!redisUrl) {
    throw new Error('Missing required REDIS_URL env var');
  }

  const pool = new Pool({
    host: pgHost,
    database: pgDatabase,
    user: pgUser,
    password: pgPassword,
    ssl: { rejectUnauthorized: false },
  });
  try {
    await pool.query(
      'TRUNCATE TABLE users, user_audit_log, parse_history, scan_records RESTART IDENTITY CASCADE'
    );
    console.log('TRUNCATE OK');
  } finally {
    await pool.end();
  }

  const redis = new Redis(redisUrl, { tls: redisUrl.startsWith('rediss://') ? {} : undefined });
  try {
    await redis.flushdb();
    console.log('FLUSHDB OK');
  } finally {
    redis.disconnect();
  }

  console.log('S3 purge: no-op in Phase A (placeholder for A.2 parquet/csv upload prefix purge)');

  console.log('Re-seed reminder: restart the API service to re-run onModuleInit and seed the default admin from SSM.');

  exit(0);
}

main().catch((err) => {
  console.error('Purge failed:', err instanceof Error ? err.message : String(err));
  exit(1);
});