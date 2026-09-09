import { Injectable, OnModuleInit } from '@nestjs/common';
import { Pool } from 'pg';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const INSERT_BATCH_SIZE = 1000;

@Injectable()
export class ParquetStatusService implements OnModuleInit {
  private readonly pool: Pool;
  private readonly parquetGlob: string;
  private readonly signaturePath: string;
  private lastSignature: string | null = null;
  private refreshPromise: Promise<void> | null = null;
  private signatureListeners: (() => void)[] = [];

  constructor() {
    this.pool = new Pool({
      host: process.env.PGHOST || 'localhost',
      database: process.env.PGDATABASE || 'pprcv_local',
      user: process.env.PGUSER || process.env.USER || 'postgres',
    });
    const base =
      process.env.PARQUET_BASE_PATH ||
      path.resolve(__dirname, '..', '..', '..', '..', '..', 'apps', 'etl', 'output');
    this.signaturePath = path.join(base, 'precinct');
    this.parquetGlob = `${base}/precinct/**/*.parquet`;
  }

  async onModuleInit() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS precinct_parquet_status (
        precinct_id    TEXT PRIMARY KEY,
        has_electronic BOOLEAN NOT NULL
      )
    `);
  }

  /**
   * Make sure the presence table matches the current Parquet publish.
   * Never rejects: a failed refresh keeps the previous table contents and
   * is retried on the next call.
   */
  async ensureFresh(): Promise<void> {
    const signature = this.currentSignature();
    if (signature === null) return;
    if (this.lastSignature === signature) return;
    if (!this.refreshPromise) {
      this.refreshPromise = this.refresh()
        .then(() => {
          this.lastSignature = signature;
          for (const listener of this.signatureListeners) {
            try {
              listener();
            } catch (err) {
              console.warn('signature listener failed:', (err as any)?.message || err);
            }
          }
        })
        .catch(err => {
          console.warn('precinct_parquet_status refresh failed:', err?.message || err);
        })
        .finally(() => {
          this.refreshPromise = null;
        });
    }
    await this.refreshPromise;
  }

  onSignatureChange(listener: () => void): void {
    this.signatureListeners.push(listener);
  }

  private currentSignature(): string | null {
    try {
      const stat = fs.statSync(this.signaturePath);
      return `${stat.mtimeMs}`;
    } catch {
      return null;
    }
  }

  private async refresh(): Promise<void> {
    const sql = [
      `SELECT DISTINCT LPAD(CAST(precinct_code AS VARCHAR), 8, '0') AS precinct_code`,
      `FROM read_parquet('${this.parquetGlob}')`,
    ].join('\n');
    const output = execFileSync('duckdb', ['-json'], {
      input: sql,
      encoding: 'utf-8',
      maxBuffer: 50 * 1024 * 1024,
    });
    const codes: string[] = (JSON.parse(output) as any[]).map(r => String(r.precinct_code));

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM precinct_parquet_status');
      for (let i = 0; i < codes.length; i += INSERT_BATCH_SIZE) {
        const chunk = codes.slice(i, i + INSERT_BATCH_SIZE);
        await client.query(
          `INSERT INTO precinct_parquet_status (precinct_id, has_electronic)
           SELECT x, true FROM UNNEST($1::text[]) AS t(x)`,
          [chunk],
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
