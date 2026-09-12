jest.setTimeout(120_000);

import { Test, TestingModule } from '@nestjs/testing';
import { Pool, PoolClient } from 'pg';
import { UsersService } from '../users.service';
import { PasswordHasher } from '../../auth/password-hasher';
import { UserRole } from '../../auth/auth.types';
import { BadRequestException, NotFoundException } from '@nestjs/common';

async function isDbReachable(): Promise<boolean> {
  try {
    const pool = new Pool({
      host: process.env.PGHOST || 'localhost',
      database: process.env.PGDATABASE || 'pprcv_local',
      user: process.env.PGUSER || process.env.USER || 'postgres',
      connectionTimeoutMillis: 3000,
    });
    await pool.query('SELECT 1');
    await pool.end();
    return true;
  } catch {
    return false;
  }
}

const unique = (s: string) => `${s}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe('UsersService (integration, skipped if no DB)', () => {
  let service: UsersService;
  let dbAvailable = false;
  let originalPool: Pool;
  let txClient: PoolClient;

  beforeAll(async () => {
    dbAvailable = await isDbReachable();
    if (!dbAvailable) return;
    const module: TestingModule = await Test.createTestingModule({
      providers: [UsersService, PasswordHasher],
    }).compile();
    service = module.get<UsersService>(UsersService);
    await service.onModuleInit();
    originalPool = service.getPool();
  });

  beforeEach(async () => {
    if (!dbAvailable) return;
    txClient = await originalPool.connect();
    await txClient.query('BEGIN');
    (service as any).pool = txClient;
  });

  afterEach(async () => {
    if (!dbAvailable) return;
    await txClient.query('ROLLBACK');
    txClient.release();
    (service as any).pool = originalPool;
  });

  afterAll(async () => {
    if (!dbAvailable || !service) return;
    await originalPool.end();
  });

  const itDb = (name: string, fn: () => Promise<void>) => {
    it(name, async () => {
      if (!dbAvailable) return;
      await fn();
    });
  };

  itDb('createUser creates a VOLUNTEER by default and stores a hash, not plaintext', async () => {
    const username = unique('create');
    const created = await service.createUser({
      username,
      email: `${username}@test.local`,
      first_name: 'Test',
      last_name: 'User',
      middle_initial: 'X',
      password: 'supersecret-123',
    });
    expect(created.username).toBe(username);
    expect(created.role).toBe(UserRole.VOLUNTEER);
    expect(created.is_active).toBe(true);

    const raw = await service.getPool().query('SELECT password_hash FROM users WHERE id = $1', [created.id]);
    expect(raw.rows[0].password_hash).toMatch(/^\$argon2/);
    expect(raw.rows[0].password_hash).not.toContain('supersecret');
  });

  itDb('createUser persists role QA', async () => {
    const username = unique('qa');
    const created = await service.createUser({
      username,
      email: `${username}@test.local`,
      first_name: 'QA',
      last_name: 'User',
      password: 'supersecret-123',
      role: UserRole.QA,
    });
    expect(created.role).toBe(UserRole.QA);
  });

  itDb('createUser rejects duplicate username with BadRequestException', async () => {
    const username = unique('dup');
    await service.createUser({
      username,
      email: `${username}@test.local`,
      first_name: 'Test',
      last_name: 'User',
      password: 'supersecret-123',
    });
    await expect(
      service.createUser({
        username,
        email: `${username}-other@test.local`,
        first_name: 'Test',
        last_name: 'User',
        password: 'supersecret-123',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  itDb('resetPassword rotates token_version and rejects unknown user', async () => {
    const username = unique('reset');
    const created = await service.createUser({
      username,
      email: `${username}@test.local`,
      first_name: 'Test',
      last_name: 'User',
      password: 'supersecret-123',
    });
    const before = await service.getPool().query('SELECT token_version FROM users WHERE id=$1', [created.id]);
    const tvBefore = before.rows[0].token_version;

    await service.resetPassword(created.id, { new_password: 'newpassword-456' });

    const after = await service.getPool().query('SELECT password_hash, token_version FROM users WHERE id=$1', [created.id]);
    expect(after.rows[0].token_version).toBe(tvBefore + 1);
    expect(after.rows[0].password_hash).toMatch(/^\$argon2/);

    await expect(service.resetPassword(99999999, { new_password: 'newpassword-456' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  itDb('toggleStatus deactivates and bumps token_version; activate does not bump', async () => {
    const username = unique('toggle');
    const created = await service.createUser({
      username,
      email: `${username}@test.local`,
      first_name: 'Test',
      last_name: 'User',
      password: 'supersecret-123',
    });
    const off = await service.toggleStatus(created.id, { is_active: false });
    expect(off.is_active).toBe(false);
    const afterOff = await service.getPool().query('SELECT token_version FROM users WHERE id=$1', [created.id]);

    const on = await service.toggleStatus(created.id, { is_active: true });
    expect(on.is_active).toBe(true);
    const afterOn = await service.getPool().query('SELECT token_version FROM users WHERE id=$1', [created.id]);
    // Deactivation bumped once; activation should NOT bump further
    expect(afterOn.rows[0].token_version).toBe(afterOff.rows[0].token_version);

    await expect(service.toggleStatus(99999999, { is_active: false })).rejects.toBeInstanceOf(NotFoundException);
  });

  itDb('appendAudit inserts a row that can be read back', async () => {
    const username = unique('audit');
    const created = await service.createUser({
      username,
      email: `${username}@test.local`,
      first_name: 'Test',
      last_name: 'User',
      password: 'supersecret-123',
    });
    await service.appendAudit(created.id, 'RESET_PASSWORD', created.id, 'self-test');
    const rows = await service.getPool().query(
      'SELECT * FROM user_audit_log WHERE actor_user_id=$1 AND target_user_id=$1 ORDER BY id DESC LIMIT 1',
      [created.id],
    );
    expect(rows.rows.length).toBeGreaterThan(0);
    expect(rows.rows[0].action).toBe('RESET_PASSWORD');
    expect(rows.rows[0].detail).toBe('self-test');
  });

  itDb('onModuleInit tables already exist on second call (idempotent, no reseed crash)', async () => {
    // Calling onModuleInit again must not throw (table already exists).
    await expect(service.onModuleInit()).resolves.toBeUndefined();
  });
});