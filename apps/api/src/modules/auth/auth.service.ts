import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Pool, QueryResult } from 'pg';
import {
  AuthUser,
  SafeUser,
  JwtPayload,
  UserRole,
  toSafeUser,
  TOKEN_COOKIE,
  SESSION_COOKIE,
  MAX_FAILED_ATTEMPTS,
  FAILED_WINDOW_MS,
  LOCKOUT_MS,
} from './auth.types';
import { PasswordHasher } from './password-hasher';

interface RequestWithCookies {
  cookies?: Record<string, string | undefined>;
}

interface ResponseWithCookieApi {
  cookie?: (name: string, value: string, opts: Record<string, unknown>) => void;
  clearCookie?: (name: string, opts?: Record<string, unknown>) => void;
}

const SECURE = process.env.NODE_ENV === 'production';

const COOKIE_OPTS = {
  httpOnly: false, // SESSION_COOKIE is JS-readable for middleware; TOKEN_COOKIE overrides
  sameSite: 'lax' as const,
  secure: SECURE,
  path: '/',
  maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days — Express's res.cookie maxAge is in MILLISECONDS
};

@Injectable()
export class AuthService {
  private pool: Pool;

  constructor(
    private readonly jwtService: JwtService,
    private readonly hasher: PasswordHasher,
  ) {
    this.pool = new Pool({
      host: process.env.PGHOST || 'localhost',
      database: process.env.PGDATABASE || 'pprcv_local',
      user: process.env.PGUSER || process.env.USER || 'postgres',
    });
  }

  getPool(): Pool {
    return this.pool;
  }

  // ---------- user lookup (used by guard + login) ----------

  async findById(id: number): Promise<AuthUser | null> {
    const res = await this.pool.query('SELECT * FROM users WHERE id = $1', [id]);
    return (res.rows[0] as AuthUser) ?? null;
  }

  // ---------- login flow ----------

  async login(
    username: string,
    password: string,
  ): Promise<{ user: SafeUser; token: string; session: string }> {
    const res = await this.pool.query('SELECT * FROM users WHERE username = $1', [username]);
    const user = res.rows[0] as AuthUser | undefined;

    // Same generic error to avoid username enumeration
    const generic = 'Invalid username or password';

    if (!user) {
      throw new UnauthorizedException(generic);
    }

    if (!user.is_active) {
      throw new UnauthorizedException('This account has been deactivated. Contact an administrator.');
    }

    // Rate limiting: check lockout
    if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
      const mins = Math.ceil((new Date(user.locked_until).getTime() - Date.now()) / 60000);
      throw new UnauthorizedException(`Account locked. Try again in ${mins} minute(s).`);
    }
    if (user.locked_until && new Date(user.locked_until).getTime() <= Date.now()) {
      // lockout expired — reset counters
      await this.pool.query(
        'UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE id = $1',
        [user.id],
      );
      user.failed_login_count = 0;
      user.locked_until = null;
    }

    const valid = await this.hasher.verify(user.password_hash, password);
    if (!valid) {
      const newCount = (user.failed_login_count || 0) + 1;
      if (newCount >= MAX_FAILED_ATTEMPTS) {
        await this.pool.query(
          'UPDATE users SET failed_login_count = $1, locked_until = NOW() + ($2 * interval \'1 millisecond\') WHERE id = $3',
          [newCount, LOCKOUT_MS, user.id],
        );
        throw new UnauthorizedException(
          `Too many failed attempts. Account locked for 30 minutes.`,
        );
      }
      await this.pool.query(
        'UPDATE users SET failed_login_count = $1 WHERE id = $2',
        [newCount, user.id],
      );
      const remaining = MAX_FAILED_ATTEMPTS - newCount;
      throw new UnauthorizedException(
        remaining <= 2
          ? `${generic} (${remaining} attempt(s) remaining before lockout)`
          : generic,
      );
    }

    // Success: reset counters, bump last_login_at (DO NOT bump token_version — allows multi-device login)
    await this.pool.query(
      'UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = NOW() WHERE id = $1',
      [user.id],
    );

    const payload: JwtPayload = {
      sub: user.id,
      role: user.role as UserRole,
      tv: user.token_version,
    };
    const token = await this.jwtService.signAsync(payload);
    const session = Buffer.from(
      JSON.stringify({ role: user.role, loggedIn: true }),
    ).toString('base64');

    return { user: toSafeUser({ ...user, last_login_at: new Date().toISOString() } as AuthUser), token, session };
  }

  // ---------- token validation (used by guard) ----------

  async verifyToken(token: string): Promise<SafeUser | null> {
    try {
      const payload = await this.jwtService.verifyAsync<JwtPayload>(token);
      if (!payload || typeof payload.sub !== 'number') return null;
      const user = await this.findById(payload.sub);
      if (!user || !user.is_active) return null;
      if (user.token_version !== payload.tv) return null; // revoked
      return toSafeUser(user);
    } catch {
      return null;
    }
  }

  // ---------- cookie helpers ----------

  setAuthCookies(res: ResponseWithCookieApi, token: string, session: string): void {
    if (!res.cookie) return;
    res.cookie(TOKEN_COOKIE, token, {
      ...COOKIE_OPTS,
      httpOnly: true, // JWT not readable by JS
    });
    res.cookie(SESSION_COOKIE, session, {
      ...COOKIE_OPTS,
      httpOnly: false, // JS-readable so middleware can redirect
    });
  }

  clearAuthCookies(res: ResponseWithCookieApi): void {
    if (!res.clearCookie) return;
    res.clearCookie(TOKEN_COOKIE, { ...COOKIE_OPTS, httpOnly: true });
    res.clearCookie(SESSION_COOKIE, COOKIE_OPTS);
  }

  extractToken(req: RequestWithCookies): string | null {
    const c = req.cookies?.[TOKEN_COOKIE];
    return typeof c === 'string' && c.length > 0 ? c : null;
  }
}