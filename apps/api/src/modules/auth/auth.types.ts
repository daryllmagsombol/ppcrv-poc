export enum UserRole {
  ADMIN = 'ADMIN',
  VOLUNTEER = 'VOLUNTEER',
  QA = 'QA',
}

// Full DB row shape (internal use only). Never returned to clients directly.
export interface AuthUser {
  id: number;
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  middle_initial: string | null;
  password_hash: string;
  role: UserRole;
  is_active: boolean;
  token_version: number;
  failed_login_count: number;
  locked_until: string | null;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
}

// Safe user object returned by login / /me — never contains password_hash
export type SafeUser = Pick<
  AuthUser,
  'id' | 'username' | 'email' | 'first_name' | 'last_name' | 'middle_initial' | 'role' | 'last_login_at'
>;

export const toSafeUser = (u: AuthUser): SafeUser => ({
  id: u.id,
  username: u.username,
  email: u.email,
  first_name: u.first_name,
  last_name: u.last_name,
  middle_initial: u.middle_initial,
  role: u.role,
  last_login_at: u.last_login_at,
});

// Payload signed into the httpOnly JWT cookie
export interface JwtPayload {
  sub: number; // user id
  role: UserRole;
  tv: number; // token_version at issue time
}

// Cookie names shared between api and web
export const TOKEN_COOKIE = 'pprcv_token';
export const SESSION_COOKIE = 'pprcv_session';

// Login rate limiting (per username)
export const MAX_FAILED_ATTEMPTS = 5;
export const FAILED_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
export const LOCKOUT_MS = 30 * 60 * 1000; // 30 minutes