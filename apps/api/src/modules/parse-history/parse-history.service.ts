import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { Pool } from 'pg';

export interface ParseRecord {
  id: number;
  filename: string;
  sha256_hash: string;
  csv_row_count: number | null;
  parsed_at: string;
  status: string;
  error_message: string | null;
  etl_version: number | null;
}

export interface LastUpdated {
  updatedAt: string;
  filename: string;
  hash: string;
  rowCount: number | null;
  version: number | null;
}

const PARSE_HISTORY_DDL = `
  CREATE TABLE IF NOT EXISTS parse_history (
    id              SERIAL PRIMARY KEY,
    filename        VARCHAR(500) NOT NULL,
    sha256_hash     VARCHAR(64) NOT NULL,
    csv_row_count   INTEGER,
    parsed_at       TIMESTAMPTZ DEFAULT NOW(),
    status          VARCHAR(20) NOT NULL DEFAULT 'SUCCESS',
    error_message   TEXT,
    etl_version     INTEGER
  )
`;

@Injectable()
export class ParseHistoryService implements OnModuleInit {
  private readonly logger = new Logger(ParseHistoryService.name);
  private readonly pool: Pool;

  constructor() {
    this.pool = new Pool({
      host: process.env.PGHOST || 'localhost',
      database: process.env.PGDATABASE || 'pprcv_local',
      user: process.env.PGUSER || process.env.USER || 'postgres',
    });
  }

  async onModuleInit() {
    await this.pool.query(PARSE_HISTORY_DDL);
    this.logger.log('parse_history table ready');
  }

  async insertRecord(params: {
    filename: string;
    sha256Hash: string;
    csvRowCount?: number;
    status?: string;
    errorMessage?: string;
    etlVersion?: number;
  }): Promise<ParseRecord> {
    const result = await this.pool.query(
      `INSERT INTO parse_history (filename, sha256_hash, csv_row_count, status, error_message, etl_version)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [
        params.filename,
        params.sha256Hash,
        params.csvRowCount ?? null,
        params.status ?? 'SUCCESS',
        params.errorMessage ?? null,
        params.etlVersion ?? null,
      ],
    );
    return result.rows[0] as ParseRecord;
  }

  async getLatestParse(): Promise<LastUpdated | null> {
    const result = await this.pool.query(
      `SELECT parsed_at AS "parsedAt", filename, sha256_hash AS hash,
              csv_row_count AS "rowCount", etl_version AS version
       FROM parse_history
       WHERE status = 'SUCCESS'
       ORDER BY parsed_at DESC
       LIMIT 1`,
    );
    if (result.rows.length === 0) return null;
    const row = result.rows[0];
    return {
      updatedAt: row.parsedAt,
      filename: row.filename,
      hash: row.hash,
      rowCount: row.rowCount,
      version: row.version,
    };
  }

  async getHistory(limit: number = 20): Promise<ParseRecord[]> {
    const result = await this.pool.query(
      `SELECT * FROM parse_history
       ORDER BY parsed_at DESC
       LIMIT $1`,
      [limit],
    );
    return result.rows as ParseRecord[];
  }
}
