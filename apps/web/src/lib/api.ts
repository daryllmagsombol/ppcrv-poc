export enum WebUserRole {
  ADMIN = 'ADMIN',
  VOLUNTEER = 'VOLUNTEER',
  QA = 'QA',
}

export interface SafeUser {
  id: number;
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  middle_initial: string | null;
  role: WebUserRole;
  last_login_at: string | null;
}

export interface UserRow {
  id: number;
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  middle_initial: string | null;
  role: WebUserRole;
  is_active: boolean;
  token_version: number;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
}

export interface LoginResponse {
  user: SafeUser;
}

export interface ListUsersResponse {
  rows: UserRow[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface CreateUserPayload {
  username: string;
  email: string;
  first_name: string;
  last_name: string;
  middle_initial?: string;
  password: string;
  role?: WebUserRole;
}

export class ApiError extends Error {
  status: number;
  body?: any;
  constructor(message: string, status: number, body?: any) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export function getApiBase(): string {
  return (process.env.NEXT_PUBLIC_API_URL || '') + '/api';
}

function shouldRedirectToLogin(path: string): boolean {
  if (globalThis.window === undefined) return false;
  if (path === '/auth/me' || path === '/auth/login') return false;
  if (globalThis.location.pathname === '/login') return false;
  return true;
}

export function clearSessionCookie(): void {
  if (globalThis.window === undefined) return;
  document.cookie = 'pprcv_session=; max-age=0; path=/';
}

export function hasSessionCookie(): boolean {
  if (globalThis.window === undefined) return false;
  return document.cookie.split(';').some((c) => c.trim().startsWith('pprcv_session='));
}

export async function apiJson<T>(
  path: string,
  opts: RequestInit = {},
): Promise<T> {
  const res = await fetch(`${getApiBase()}${path}`, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...opts.headers,
    },
    ...opts,
  });

  let body: any = undefined;
  const text = await res.text();
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }

  if (!res.ok) {
    if (res.status === 401 && shouldRedirectToLogin(path)) {
      clearSessionCookie();
      const loginUrl = new URL('/login', globalThis.location.origin);
      loginUrl.searchParams.set('next', globalThis.location.pathname + globalThis.location.search);
      globalThis.location.assign(loginUrl.toString());
      throw new ApiError('Session expired', 401);
    }

    const message =
      (body && typeof body === 'object' && (body.message || body.error)) ||
      `HTTP ${res.status}`;
    throw new ApiError(
      Array.isArray(message) ? message.join(', ') : String(message),
      res.status,
      body,
    );
  }
  return body as T;
}

export async function login(
  username: string,
  password: string,
): Promise<LoginResponse> {
  return apiJson('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
}

export async function logout(): Promise<void> {
  await apiJson('/auth/logout', { method: 'POST' });
}

export async function getCurrentUser(): Promise<SafeUser | null> {
  try {
    return await apiJson<SafeUser>('/auth/me');
  } catch (e: any) {
    if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
      return null;
    }
    throw e;
  }
}

export async function listUsers(
  page = 1,
  limit = 50,
): Promise<ListUsersResponse> {
  return apiJson<ListUsersResponse>(
    `/users?page=${encodeURIComponent(page)}&limit=${encodeURIComponent(limit)}`,
  );
}

export async function createUser(
  payload: CreateUserPayload,
): Promise<UserRow> {
  return apiJson<UserRow>('/users', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function resetPassword(
  id: number,
  new_password: string,
): Promise<void> {
  await apiJson(`/users/${id}/reset-password`, {
    method: 'PATCH',
    body: JSON.stringify({ new_password }),
  });
}

export async function toggleUserStatus(
  id: number,
  is_active: boolean,
): Promise<void> {
  await apiJson(`/users/${id}/status`, {
    method: 'PATCH',
    body: JSON.stringify({ is_active }),
  });
}

// --- ETL dashboard types (kept in sync with apps/api etl.types.ts) ---

export type EtlUploadFile =
  | 'results'
  | 'precincts'
  | 'candidates'
  | 'parties'
  | 'contest';

export type EtlUploadTarget = 'uploads' | 'ref';

export type EtlJobType = 'aggregate' | 'ref_load';

export interface EtlCapabilities {
  uploadsEnabled: boolean;
  runsEnabled: boolean;
}

export interface EtlUploadUrlResponse {
  url: string;
  key: string;
  expiresIn: number;
}

export interface EtlRunJobResponse {
  jobId: string;
  jobType: EtlJobType;
  taskArn: string;
}

export interface EtlPhaseEvent {
  phase: string;
  detail: string;
  updatedAt: number;
}

export interface EtlJobStatus {
  jobId: string;
  jobType: EtlJobType;
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';
  phase: string | null;
  phaseHistory: EtlPhaseEvent[];
  ecsState: string | null;
  stopCode: string | null;
  exitCode: number | null;
  taskArn: string | null;
  startedAt: number | null;
  updatedAt: number | null;
}

export interface EtlParseRecord {
  id: number;
  filename: string;
  sha256_hash: string;
  csv_row_count: number | null;
  parsed_at: string;
  status: string;
  error_message: string | null;
  etl_version: number | null;
}

export async function getEtlCapabilities(): Promise<EtlCapabilities> {
  return apiJson<EtlCapabilities>('/etl/capabilities');
}

export async function getEtlUploadUrl(
  file: EtlUploadFile,
  target: EtlUploadTarget,
): Promise<EtlUploadUrlResponse> {
  return apiJson<EtlUploadUrlResponse>('/etl/upload-url', {
    method: 'POST',
    body: JSON.stringify({ file, target }),
  });
}

export async function runEtlJob(jobType: EtlJobType): Promise<EtlRunJobResponse> {
  return apiJson<EtlRunJobResponse>('/etl/run', {
    method: 'POST',
    body: JSON.stringify({ jobType }),
  });
}

export async function getEtlStatus(jobId?: string): Promise<EtlJobStatus> {
  const qs = jobId ? `?jobId=${encodeURIComponent(jobId)}` : '';
  return apiJson<EtlJobStatus>(`/etl/status${qs}`);
}

export async function getParseHistory(limit = 50): Promise<EtlParseRecord[]> {
  return apiJson<EtlParseRecord[]>(`/parse-history?limit=${encodeURIComponent(limit)}`);
}