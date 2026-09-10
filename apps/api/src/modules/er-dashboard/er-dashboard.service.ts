import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Pool } from 'pg';
import { ParquetStatusService } from '../precinct/parquet-status.service';
import { ErDashboardQueryDto } from './dto/er-dashboard-query.dto';

export interface ErStats {
  totalPrecincts: number;
  electronicPrecincts: number;
  completeScannedPrecincts: number;
}

@Injectable()
export class ErDashboardService implements OnModuleDestroy {
  private readonly logger = new Logger(ErDashboardService.name);
  private readonly pool: Pool;

  constructor(private readonly parquetStatus: ParquetStatusService) {
    this.pool = new Pool({
      host: process.env.PGHOST || 'localhost',
      database: process.env.PGDATABASE || 'pprcv_local',
      user: process.env.PGUSER || process.env.USER || 'postgres',
      password: process.env.PGPASSWORD,
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }

  async getStats(query: ErDashboardQueryDto): Promise<ErStats> {
    await this.parquetStatus.ensureFresh();

    const conditions: string[] = [];
    const params: string[] = [];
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
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const [total, electronic, completeScanned] = await Promise.all([
      this.pool.query(
        `SELECT COUNT(*)::int AS count FROM ref_precincts r ${where}`,
        params,
      ),
      this.pool.query(
        `SELECT COUNT(*)::int AS count
         FROM ref_precincts r
         JOIN precinct_parquet_status p ON p.precinct_id = r.acm_id AND p.has_electronic = true
         ${where}`,
        params,
      ),
      this.pool.query(
        `SELECT COUNT(*)::int AS count
         FROM ref_precincts r
         JOIN (
           SELECT precinct_id, COUNT(*) AS scan_count
           FROM scan_records
           GROUP BY precinct_id
         ) s ON s.precinct_id = r.acm_id AND s.scan_count >= 2
         ${where}`,
        params,
      ),
    ]);

    return {
      totalPrecincts: Number(total.rows[0].count),
      electronicPrecincts: Number(electronic.rows[0].count),
      completeScannedPrecincts: Number(completeScanned.rows[0].count),
    };
  }
}
