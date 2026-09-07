import { Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { PrecinctQueryDto } from './dto/precinct-query.dto';
import { ParquetStatusService } from './parquet-status.service';

@Injectable()
export class PrecinctService {
  private readonly pool: Pool;

  constructor(private readonly parquetStatus: ParquetStatusService) {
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
    ) s ON s.precinct_id = r.acm_id
    LEFT JOIN precinct_parquet_status p ON p.precinct_id = r.acm_id
    LEFT JOIN precinct_discrepancy_status d ON d.precinct_id = r.acm_id`;

  private readonly selectClause = `
    SELECT r.*,
      COALESCE(s.scan_count, 0) AS scan_count,
      COALESCE(p.has_electronic, false) AS has_electronic,
      CASE WHEN COALESCE(p.has_electronic, false) = true THEN 'Complete' ELSE 'No Data' END AS transmission_status,
      CASE
        WHEN (COALESCE(s.scan_count, 0) > 0 AND COALESCE(p.has_electronic, false) = true) THEN
          CASE WHEN d.has_discrepancy = true THEN 'Yes'
               WHEN d.has_discrepancy = false THEN 'No'
               ELSE 'No Data' END
        ELSE 'No Data'
      END AS discrepancy,
      ${this.statusExpr} AS validation_status`;

  private statusConditions(statuses: string[]): string | null {
    const scanConds: string[] = [];
    const electronicConds: string[] = [];
    for (const status of statuses) {
      if (status === 'NONE') scanConds.push('COALESCE(s.scan_count, 0) = 0');
      else if (status === 'PARTIAL') scanConds.push('COALESCE(s.scan_count, 0) = 1');
      else if (status === 'COMPLETE') scanConds.push('COALESCE(s.scan_count, 0) >= 2');
      else if (status === 'WITH_ELECTRONIC') electronicConds.push('COALESCE(p.has_electronic, false) = true');
      else if (status === 'NO_ELECTRONIC') electronicConds.push('COALESCE(p.has_electronic, false) = false');
      else if (status === 'NO_DATA') {
        scanConds.push('(COALESCE(s.scan_count, 0) = 0 AND COALESCE(p.has_electronic, false) = false)');
      }
    }
    const groups: string[] = [];
    if (scanConds.length > 0) {
      groups.push(scanConds.length > 1 ? `(${scanConds.join(' OR ')})` : scanConds[0]);
    }
    if (electronicConds.length > 0) {
      groups.push(
        electronicConds.length > 1 ? `(${electronicConds.join(' OR ')})` : electronicConds[0],
      );
    }
    return groups.length > 0 ? groups.join(' AND ') : null;
  }

  async queryPrecincts(query: PrecinctQueryDto) {
    await this.parquetStatus.ensureFresh();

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
    if (query.validation_status && query.validation_status.length > 0) {
      const statusCondition = this.statusConditions(query.validation_status);
      if (statusCondition) conditions.push(statusCondition);
    }
    if (query.discrepancy === 'YES') {
      conditions.push('d.has_discrepancy = true');
    } else if (query.discrepancy === 'NO') {
      conditions.push('d.has_discrepancy = false');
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
      `${this.selectClause}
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
