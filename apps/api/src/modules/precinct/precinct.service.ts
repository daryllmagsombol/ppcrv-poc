import { Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { PrecinctQueryDto } from './dto/precinct-query.dto';

@Injectable()
export class PrecinctService {
  private readonly pool: Pool;

  constructor() {
    this.pool = new Pool({
      host: process.env.PGHOST || 'localhost',
      database: process.env.PGDATABASE || 'pprcv_local',
      user: process.env.PGUSER || process.env.USER || 'postgres',
    });
  }

  /**
   * Derived validation status expression from scan_records counts:
   * 0 scans → 'No', 1 scan → 'Partial', ≥2 scans → 'Yes'.
   */
  private readonly statusExpr = `
    CASE
      WHEN COALESCE(s.scan_count, 0) >= 2 THEN 'Yes'
      WHEN COALESCE(s.scan_count, 0) = 1 THEN 'Partial'
      ELSE 'No'
    END`;

  private readonly fromClause = `
    FROM ref_precincts r
    LEFT JOIN (
      SELECT precinct_id, COUNT(*) AS scan_count
      FROM scan_records
      GROUP BY precinct_id
    ) s ON s.precinct_id = r.acm_id`;

  async queryPrecincts(query: PrecinctQueryDto) {
    const conditions: string[] = [];
    const params: any[] = [];
    let paramIdx = 1;

    if (query.reg) {
      conditions.push(`r.reg_name = $${paramIdx++}`);
      params.push(query.reg);
    }
    if (query.prv) {
      conditions.push(`r.prv_name = $${paramIdx++}`);
      params.push(query.prv);
    }
    if (query.mun) {
      conditions.push(`r.mun_name = $${paramIdx++}`);
      params.push(query.mun);
    }
    if (query.brgy) {
      conditions.push(`r.brgy_name = $${paramIdx++}`);
      params.push(query.brgy);
    }
    if (query.search) {
      conditions.push(`r.acm_id ILIKE '%' || $${paramIdx++} || '%'`);
      params.push(query.search);
    }
    if (query.validation_status === 'No') {
      conditions.push(`COALESCE(s.scan_count, 0) = 0`);
    } else if (query.validation_status === 'Partial') {
      conditions.push(`COALESCE(s.scan_count, 0) = 1`);
    } else if (query.validation_status === 'Yes') {
      conditions.push(`COALESCE(s.scan_count, 0) >= 2`);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countResult = await this.pool.query(
      `SELECT COUNT(*) ${this.fromClause} ${where}`,
      params,
    );
    const total = Number.parseInt(countResult.rows[0].count, 10);

    const page = Number.parseInt(query.page || '1', 10);
    const limit = Number.parseInt(query.limit || '50', 10);
    const offset = (page - 1) * limit;

    const dataResult = await this.pool.query(
      `SELECT r.*, ${this.statusExpr} AS validation_status
       ${this.fromClause}
       ${where}
       ORDER BY r.acm_id ASC LIMIT $${paramIdx++} OFFSET $${paramIdx++}`,
      [...params, limit, offset],
    );

    return {
      rows: dataResult.rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }
}
