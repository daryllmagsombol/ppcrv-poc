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

  async queryPrecincts(query: PrecinctQueryDto) {
    const conditions: string[] = [];
    const params: any[] = [];
    let paramIdx = 1;

    if (query.reg) {
      conditions.push(`reg_name = $${paramIdx++}`);
      params.push(query.reg);
    }
    if (query.prv) {
      conditions.push(`prv_name = $${paramIdx++}`);
      params.push(query.prv);
    }
    if (query.mun) {
      conditions.push(`mun_name = $${paramIdx++}`);
      params.push(query.mun);
    }
    if (query.brgy) {
      conditions.push(`brgy_name = $${paramIdx++}`);
      params.push(query.brgy);
    }
    if (query.search) {
      conditions.push(`acm_id ILIKE '%' || $${paramIdx++} || '%'`);
      params.push(query.search);
    }
    if (query.validation_status === 'No') {
      conditions.push(`validation_status = 'No'`);
    } else if (query.validation_status === 'Partial') {
      conditions.push(`validation_status = 'Partial'`);
    } else if (query.validation_status === 'Yes') {
      conditions.push(`validation_status = 'Yes'`);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countResult = await this.pool.query(
      `SELECT COUNT(*) FROM ref_precincts ${where}`,
      params,
    );
    const total = Number.parseInt(countResult.rows[0].count, 10);

    const page = Number.parseInt(query.page || '1', 10);
    const limit = Number.parseInt(query.limit || '50', 10);
    const offset = (page - 1) * limit;

    const dataResult = await this.pool.query(
      `SELECT * FROM ref_precincts ${where} ORDER BY acm_id ASC LIMIT $${paramIdx++} OFFSET $${paramIdx++}`,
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
