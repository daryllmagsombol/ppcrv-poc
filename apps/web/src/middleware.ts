import { NextResponse, type NextRequest } from 'next/server';

const PROTECTED = ['/validate', '/compare', '/user-management', '/qr-scanner', '/etl-dashboard', '/er-dashboard'];
const LOGIN_PATH = '/login';
const ADMIN_PATH = '/user-management';
const VOLUNTEER_HOME = '/validate';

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

function roleHome(role: string | undefined): string {
  return role === 'ADMIN' ? ADMIN_PATH : VOLUNTEER_HOME;
}

// Auth-state-dependent redirects MUST NOT be cached by the Next.js Router
// Cache, otherwise a stale redirect observed while unauthenticated can be
// replayed after login. This header opts every redirect out of the cache.
const NO_STORE = 'no-store, max-age=0';

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const session = readSession(req);
  const authenticated = session !== null;

  // 1) Already-authenticated hitting /login → bounce to their home
  if (pathname === LOGIN_PATH && authenticated) {
    const res = NextResponse.redirect(new URL(roleHome(session?.role), req.url));
    res.headers.set('Cache-Control', NO_STORE);
    return res;
  }

  // 2) Unauthenticated hitting a protected route → bounce to /login
  const isProtected = PROTECTED.some(
    (p) => pathname === p || pathname.startsWith(p + '/'),
  );
  if (isProtected && !authenticated) {
    const url = new URL(LOGIN_PATH, req.url);
    url.searchParams.set('next', pathname);
    const res = NextResponse.redirect(url);
    res.headers.set('Cache-Control', NO_STORE);
    return res;
  }

  // 3) Authenticated non-admin hitting an admin-only route → bounce to /validate
  const ADMIN_ONLY = ['/user-management', '/etl-dashboard'];
  const isAdminOnly = ADMIN_ONLY.some(
    (p) => pathname === p || pathname.startsWith(p + '/'),
  );
  if (isAdminOnly && authenticated && session?.role !== 'ADMIN') {
    const res = NextResponse.redirect(new URL(VOLUNTEER_HOME, req.url));
    res.headers.set('Cache-Control', NO_STORE);
    return res;
  }

  // 4) Authenticated ADMIN hitting volunteer/QA tools → bounce to /user-management
  const isStaffTool =
    pathname === '/validate' ||
    pathname.startsWith('/validate/') ||
    pathname === '/compare' ||
    pathname.startsWith('/compare/') ||
    pathname === '/qr-scanner' ||
    pathname.startsWith('/qr-scanner/') ||
    pathname === '/er-dashboard' ||
    pathname.startsWith('/er-dashboard/');
  if (isStaffTool && authenticated && session?.role === 'ADMIN') {
    const res = NextResponse.redirect(new URL(ADMIN_PATH, req.url));
    res.headers.set('Cache-Control', NO_STORE);
    return res;
  }

  // 5) QA hitting the volunteer-only QR scanner → bounce to /validate
  const isQrScanner =
    pathname === '/qr-scanner' || pathname.startsWith('/qr-scanner/');
  if (isQrScanner && authenticated && session?.role === 'QA') {
    const res = NextResponse.redirect(new URL(VOLUNTEER_HOME, req.url));
    res.headers.set('Cache-Control', NO_STORE);
    return res;
  }

  return NextResponse.next();
}

export const config = {
  // Only run middleware on the auth-sensitive routes (keeps overhead minimal)
  matcher: ['/login', '/validate', '/compare', '/user-management', '/qr-scanner', '/etl-dashboard', '/er-dashboard'],
};