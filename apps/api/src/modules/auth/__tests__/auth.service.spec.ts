jest.setTimeout(120_000);

import { Test, TestingModule } from '@nestjs/testing';
import { JwtModule } from '@nestjs/jwt';
import { Pool } from 'pg';
import { AuthService } from '../auth.service';
import { PasswordHasher } from '../password-hasher';
import { UserRole } from '../auth.types';
import { UsersService } from '../../users/users.service';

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

const SECRET = 'test-secret-with-at-least-32-characters-aaaaaaaaaa';
const unique = (s: string) => `${s}_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe('AuthService (integration, skipped if no DB)', () => {
  let auth: AuthService;
  let users: UsersService;
  let dbAvailable = false;
  const cleanupUsers: string[] = [];

  beforeAll(async () => {
    dbAvailable = await isDbReachable();
    if (!dbAvailable) return;

    const module: TestingModule = await Test.createTestingModule({
      imports: [
        JwtModule.register({ secret: SECRET, signOptions: { expiresIn: '1h' } }),
      ],
      providers: [AuthService, PasswordHasher, UsersService],
    }).compile();
    auth = module.get<AuthService>(AuthService);
    users = module.get<UsersService>(UsersService);
    await users.onModuleInit(); // ensures users + audit tables exist
  });

  afterAll(async () => {
    if (!dbAvailable) return;
    // Remove only users created by this suite
    for (const u of cleanupUsers) {
      try {
        await users.getPool().query('DELETE FROM user_audit_log WHERE target_user_id IN (SELECT id FROM users WHERE username = $1)', [u]);
        await users.getPool().query('DELETE FROM users WHERE username = $1', [u]);
      } catch {
        /* ignore */
      }
    }
    await auth.getPool().end();
    await users.getPool().end();
  });

  const itDb = (name: string, fn: () => Promise<void>) => {
    it(name, async () => {
      if (!dbAvailable) return;
      await fn();
    });
  };

  itDb('should login a user with correct password, issue token + session', async () => {
    const username = unique('login_ok');
    const created = await users.createUser({
      username,
      email: `${username}@test.local`,
      first_name: 'Test',
      last_name: 'User',
      middle_initial: 'X',
      password: 'supersecret-123',
      role: UserRole.VOLUNTEER,
    });
    cleanupUsers.push(username);

    const { user, token, session } = await auth.login(username, 'supersecret-123');
    expect(user.username).toBe(username);
    expect(user.role).toBe(UserRole.VOLUNTEER);
    expect(typeof token).toBe('string');
    expect(typeof session).toBe('string');
    const decoded = JSON.parse(Buffer.from(session, 'base64').toString('utf8'));
    expect(decoded.loggedIn).toBe(true);
    expect(decoded.role).toBe(UserRole.VOLUNTEER);
  });

  itDb('should reject wrong password with generic error', async () => {
    const username = unique('login_bad');
    await users.createUser({
      username,
      email: `${username}@test.local`,
      first_name: 'Test',
      last_name: 'User',
      password: 'supersecret-123',
      role: UserRole.VOLUNTEER,
    });
    cleanupUsers.push(username);

    await expect(auth.login(username, 'wrong-password')).rejects.toMatchObject({
      message: expect.stringContaining('Invalid username or password'),
    });
  });

  itDb('should reject unknown user with same generic error (no enumeration)', async () => {
    await expect(auth.login(unique('nonexistent'), 'whatever')).rejects.toMatchObject({
      message: 'Invalid username or password',
    });
  });

  itDb('should lock account after 5 failed attempts', async () => {
    const username = unique('lockout');
    await users.createUser({
      username,
      email: `${username}@test.local`,
      first_name: 'Test',
      last_name: 'User',
      password: 'supersecret-123',
      role: UserRole.VOLUNTEER,
    });
    cleanupUsers.push(username);

    for (let i = 0; i < 4; i++) {
      await expect(auth.login(username, 'wrong')).rejects.toThrow();
    }
    // 5th failure should return a lockout message
    await expect(auth.login(username, 'wrong')).rejects.toMatchObject({
      message: expect.stringContaining('locked'),
    });

    // Even the correct password should now be rejected due to lockout
    await expect(auth.login(username, 'supersecret-123')).rejects.toMatchObject({
      message: expect.stringContaining('locked'),
    });
  });

  itDb('verifyToken returns null for a malformed token', async () => {
    expect(await auth.verifyToken('not-a-jwt')).toBe(null);
  });

  itDb('verifyToken returns null when user is inactive', async () => {
    const username = unique('inactive');
    const created = await users.createUser({
      username,
      email: `${username}@test.local`,
      first_name: 'Test',
      last_name: 'User',
      password: 'supersecret-123',
      role: UserRole.VOLUNTEER,
    });
    cleanupUsers.push(username);

    // Issue token while still active
    const { token } = await auth.login(username, 'supersecret-123');
    expect(await auth.verifyToken(token)).not.toBe(null);

    // Deactivate — token_version also bumps on deactivation
    await users.toggleStatus(created.id, { is_active: false });

    // Old token must now be invalid (inactivated + token_version mismatch)
    expect(await auth.verifyToken(token)).toBe(null);

    // Login itself must also be rejected for inactive users
    await expect(auth.login(username, 'supersecret-123')).rejects.toMatchObject({
      message: expect.stringContaining('deactivated'),
    });
  });

  itDb('verifyToken returns null after token_version rotation (password reset)', async () => {
    const username = unique('reset');
    const created = await users.createUser({
      username,
      email: `${username}@test.local`,
      first_name: 'Test',
      last_name: 'User',
      password: 'supersecret-123',
      role: UserRole.VOLUNTEER,
    });
    cleanupUsers.push(username);

    const { token } = await auth.login(username, 'supersecret-123');
    expect(await auth.verifyToken(token)).not.toBe(null);

    // reload the user (login updates last_login_at) — we still hold the original token
    await users.resetPassword(created.id, { new_password: 'newpassword-456' });
    // Old token should now be invalid because token_version bumped
    expect(await auth.verifyToken(token)).toBe(null);

    // New password logs in and issues a fresh valid token
    const { token: newToken } = await auth.login(username, 'newpassword-456');
    expect(await auth.verifyToken(newToken)).not.toBe(null);
  });
});