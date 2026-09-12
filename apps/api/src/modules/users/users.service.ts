import { Injectable, OnModuleInit, BadRequestException, NotFoundException, Logger } from '@nestjs/common';
import { Pool } from 'pg';
import { CreateUserDto } from './dto/create-user.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { ToggleStatusDto } from './dto/toggle-status.dto';
import { ListUsersDto } from './dto/list-users.dto';
import { PasswordHasher } from '../auth/password-hasher';
import { UserRole } from '../auth/auth.types';

const USERS_DDL = `
CREATE TABLE IF NOT EXISTS users (
  id                 SERIAL PRIMARY KEY,
  username           VARCHAR(50)  NOT NULL UNIQUE,
  email              VARCHAR(255) NOT NULL UNIQUE,
  first_name         VARCHAR(100) NOT NULL,
  last_name          VARCHAR(100) NOT NULL,
  middle_initial     VARCHAR(5),
  password_hash      TEXT         NOT NULL,
  role               VARCHAR(10)  NOT NULL CHECK (role IN ('ADMIN','VOLUNTEER','QA')),
  is_active          BOOLEAN      NOT NULL DEFAULT TRUE,
  token_version      INTEGER      NOT NULL DEFAULT 0,
  failed_login_count INTEGER      NOT NULL DEFAULT 0,
  locked_until       TIMESTAMPTZ,
  created_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  last_login_at      TIMESTAMPTZ
);`;

const AUDIT_DDL = `
CREATE TABLE IF NOT EXISTS user_audit_log (
  id              SERIAL PRIMARY KEY,
  actor_user_id   INTEGER      NOT NULL REFERENCES users(id),
  action          VARCHAR(30)  NOT NULL CHECK (action IN
                    ('CREATE_USER','RESET_PASSWORD','ACTIVATE','DEACTIVATE')),
  target_user_id  INTEGER      REFERENCES users(id),
  detail          TEXT,
  created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);`;

// CREATE TABLE IF NOT EXISTS never alters an existing table, so legacy DBs
// still carry the two-role CHECK constraint. Drop-and-re-add is idempotent:
// a failed DROP (constraint already replaced) is caught and ignored.
const ROLE_CHECK_MIGRATION_DDL = `
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('ADMIN','VOLUNTEER','QA'));`;

@Injectable()
export class UsersService implements OnModuleInit {
  private readonly logger = new Logger(UsersService.name);
  private readonly pool: Pool;

  constructor(private readonly hasher: PasswordHasher) {
    this.pool = new Pool({
      host: process.env.PGHOST || 'localhost',
      database: process.env.PGDATABASE || 'pprcv_local',
      user: process.env.PGUSER || process.env.USER || 'postgres',
    });
  }

  getPool(): Pool {
    return this.pool;
  }

  async onModuleInit() {
    // Detect first-run by checking whether the users table existed BEFORE we create it.
    let firstRun = false;
    try {
      const existed = await this.pool.query(
        `SELECT to_regclass('public.users') AS name`,
      );
      firstRun = !existed.rows[0]?.name;
    } catch {
      // DB unreachable in tests — swallow; guard tests will mock.
      firstRun = true;
    }

    await this.pool.query(USERS_DDL);
    await this.pool.query(AUDIT_DDL);

    try {
      await this.pool.query(ROLE_CHECK_MIGRATION_DDL);
    } catch (err) {
      this.logger.warn(`Role CHECK constraint migration skipped: ${err}`);
    }

    if (firstRun) {
      await this.seedDefaultAdmin();
    }
  }

  private async seedDefaultAdmin(): Promise<void> {
    const username = process.env.DEFAULT_ADMIN_USERNAME || 'admin';
    const password = process.env.DEFAULT_ADMIN_PASSWORD || 'ChangeMeNow!2026';

    // Skip if an admin already exists (defensive — firstRun should already imply none).
    const existing = await this.pool.query(
      `SELECT id FROM users WHERE username = $1 OR role = 'ADMIN' LIMIT 1`,
      [username],
    );
    if (existing.rows.length > 0) {
      this.logger.warn(`Default admin seed skipped: admin user already exists.`);
      return;
    }

    const hash = await this.hasher.hash(password);
    await this.pool.query(
      `INSERT INTO users (username, email, first_name, last_name, password_hash, role, is_active)
       VALUES ($1, 'admin@ppcrv.local', 'Default', 'Admin', $2, 'ADMIN', TRUE)`,
      [username, hash],
    );
    this.logger.warn(
      `\n[AUTH] Seeded default admin user.\n` +
        `  username: ${username}\n` +
        `  password: ${'DEFAULT_ADMIN_PASSWORD' in process.env ? '(set via env)' : 'ChangeMeNow!2026 (default — CHANGE IMMEDIATELY)'}\n` +
        `  Change this password immediately from /user-management after first login.\n`,
    );
  }

  // ---------- read ----------

  async listUsers(query: ListUsersDto) {
    const page = Number.parseInt(query.page || '1', 10);
    const limit = Number.parseInt(query.limit || '50', 10);
    const offset = (page - 1) * limit;

    const countRes = await this.pool.query(
      `SELECT COUNT(*) FROM users`,
    );
    const total = Number.parseInt(countRes.rows[0].count, 10);

    const dataRes = await this.pool.query(
      `SELECT id, username, email, first_name, last_name, middle_initial,
              role, is_active, token_version, created_at, updated_at, last_login_at
       FROM users
       ORDER BY created_at ASC
       LIMIT $1 OFFSET $2`,
      [limit, offset],
    );

    return {
      rows: dataRes.rows,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  // ---------- create ----------

  async createUser(dto: CreateUserDto) {
    const role = dto.role || UserRole.VOLUNTEER;
    const hash = await this.hasher.hash(dto.password);

    let inserted: any;
    try {
      const res = await this.pool.query(
        `INSERT INTO users (username, email, first_name, last_name, middle_initial, password_hash, role)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, username, email, first_name, last_name, middle_initial, role, is_active, created_at`,
        [
          dto.username,
          dto.email,
          dto.first_name,
          dto.last_name,
          dto.middle_initial || null,
          hash,
          role,
        ],
      );
      inserted = res.rows[0];
    } catch (e: any) {
      if (e?.code === '23505') {
        // unique_violation
        const msg = e.detail || '';
        if (/username/.test(msg)) throw new BadRequestException('Username already taken');
        if (/email/.test(msg)) throw new BadRequestException('Email already registered');
        throw new BadRequestException('User already exists');
      }
      throw e;
    }
    return inserted;
  }

  // ---------- reset password ----------

  async resetPassword(targetId: number, dto: ResetPasswordDto): Promise<{ reset: boolean }> {
    const hash = await this.hasher.hash(dto.new_password);
    const res = await this.pool.query(
      `UPDATE users SET password_hash = $1, token_version = token_version + 1, updated_at = NOW()
       WHERE id = $2 RETURNING id`,
      [hash, targetId],
    );
    if (res.rows.length === 0) throw new NotFoundException('User not found');
    return { reset: true };
  }

  // ---------- activate / deactivate ----------

  async toggleStatus(targetId: number, dto: ToggleStatusDto): Promise<{ is_active: boolean }> {
    const res = await this.pool.query(
      `UPDATE users
       SET is_active = $1,
           token_version = CASE WHEN $1 = FALSE THEN token_version + 1 ELSE token_version END,
           updated_at = NOW()
       WHERE id = $2
       RETURNING id, is_active`,
      [dto.is_active, targetId],
    );
    if (res.rows.length === 0) throw new NotFoundException('User not found');
    return { is_active: res.rows[0].is_active };
  }

  // ---------- audit log ----------

  async appendAudit(
    actorUserId: number,
    action: 'CREATE_USER' | 'RESET_PASSWORD' | 'ACTIVATE' | 'DEACTIVATE',
    targetUserId: number | null,
    detail?: string,
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO user_audit_log (actor_user_id, action, target_user_id, detail)
       VALUES ($1, $2, $3, $4)`,
      [actorUserId, action, targetUserId, detail || null],
    );
  }
}