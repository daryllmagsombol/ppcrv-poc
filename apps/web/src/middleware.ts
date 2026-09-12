import { NextResponse, type NextRequest } from 'next/server';

const LOGIN_PATH = '/login';
const PUBLIC_PREFIXES = ['/login', '/results', '/analytics'];

// Role → landing page after login or when bounced from a forbidden route.
const ROLE_HOME: Record<string, string> = {
  ADMIN: '/user-management',
  QA: '/validate',
  VOLUNTEER: '/qr-scanner',
};

// Role → routes (exact or prefix) the role may access. Unknown roles get [].
const ROLE_ALLOWED: Record<string, string[]> = {
  ADMIN: ['/user-management', '/etl-dashboard'],
  QA: ['/validate', '/compare', '/er-dashboard'],
  VOLUNTEER: ['/qr-scanner'],
};

interface SessionPayload {
  role?: string;
  loggedIn?: boolean;
}

function readSession(req: NextRequest): SessionPayload | null {
  const raw = req.cookies.get('pprcv_session')?.value;
  if (!raw) return null;
  try {
    // atob is a global in both Edge and Node runtimes; payload is ASCII JSON.
    const json = atob(raw);
    const parsed = JSON.parse(json) as SessionPayload;
    return parsed?.loggedIn === true ? parsed : null;
  } catch {
    return null;
  }
}

function matches(pathname: string, routes: string[]): boolean {
  return routes.some((p) => pathname === p || pathname.startsWith(p + '/'));
}

function noStoreRedirect(url: URL): NextResponse {
  const res = NextResponse.redirect(url);
  res.headers.set('Cache-Control', 'no-store, max-age=0');
  return res;
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const session = readSession(req);
  const role = session?.role ?? '';
  const authenticated = session !== null;

  // 1) Unauthenticated hitting an auth-gated route → /login?next=…
  const isAuthGated = Object.values(ROLE_ALLOWED).some((r) => matches(pathname, r));
  if (!authenticated && isAuthGated) {
    const url = new URL(LOGIN_PATH, req.url);
    url.searchParams.set('next', pathname);
    return noStoreRedirect(url);
  }

  // 2) Authenticated with a mapped role hitting /login → role home
  // (unknown roles fall through to the public pass-through so they can re-login)
  if (pathname === LOGIN_PATH && authenticated && ROLE_HOME[role]) {
    return noStoreRedirect(new URL(ROLE_HOME[role], req.url));
  }

  // 3) Public routes stay open to everyone (incl. authenticated roles)
  if (matches(pathname, PUBLIC_PREFIXES)) return NextResponse.next();

  // 4) Generic role gate: route must be in ROLE_ALLOWED[role]
  const allowed = ROLE_ALLOWED[role] ?? [];
  if (!matches(pathname, allowed)) {
    if (role && ROLE_HOME[role]) {
      return noStoreRedirect(new URL(ROLE_HOME[role], req.url));
    }
    return noStoreRedirect(new URL(LOGIN_PATH, req.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/login', '/validate', '/compare', '/user-management', '/qr-scanner', '/etl-dashboard', '/er-dashboard'],
};
