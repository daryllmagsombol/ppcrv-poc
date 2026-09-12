'use client';

import { useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { login, ApiError } from '@/lib/api';
import { WebUserRole, type SafeUser } from '@/lib/api';
import PasswordField from '@/components/password-field';

const ROLE_HOME: Record<WebUserRole, string> = {
  [WebUserRole.ADMIN]: '/user-management',
  [WebUserRole.QA]: '/validate',
  [WebUserRole.VOLUNTEER]: '/qr-scanner',
};

const ADMIN_FORBIDDEN_PREFIXES = ['/validate', '/compare', '/er-dashboard', '/qr-scanner'];
const QA_FORBIDDEN_PREFIXES = ['/user-management', '/etl-dashboard', '/qr-scanner'];
const VOLUNTEER_FORBIDDEN_PREFIXES = [
  '/validate',
  '/compare',
  '/er-dashboard',
  '/user-management',
  '/etl-dashboard',
];

function forbiddenPrefixesFor(role: WebUserRole): string[] {
  if (role === WebUserRole.ADMIN) return ADMIN_FORBIDDEN_PREFIXES;
  if (role === WebUserRole.QA) return QA_FORBIDDEN_PREFIXES;
  return VOLUNTEER_FORBIDDEN_PREFIXES;
}

function roleHome(role: WebUserRole): string {
  return ROLE_HOME[role] ?? '/qr-scanner';
}

function safeNext(next: string | null, user: SafeUser): string {
  if (!next) return roleHome(user.role);
  // Only allow same-origin absolute-ish paths starting with '/'
  if (next.startsWith('/') && !next.startsWith('//') && next !== '/login') {
    const forbidden = forbiddenPrefixesFor(user.role);
    if (forbidden.some((p) => next === p || next.startsWith(p + '/'))) {
      return roleHome(user.role);
    }
    return next;
  }
  return roleHome(user.role);
}

// Small right-pointing chevron next to "Click here" (§5.6 public-results row).
function CornerArrowIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
      className="stroke-current"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4.5 2.5L9.5 6 4.5 9.5" />
    </svg>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<LoginFallback />}>
      <LoginForm />
    </Suspense>
  );
}

function LoginFallback() {
  return (
    <main className="mx-auto w-full px-4 py-10 text-sm text-body">
      Loading…
    </main>
  );
}

function LoginForm() {
  const searchParams = useSearchParams();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: React.SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const { user } = await login(username.trim(), password);
      // Hard navigation bypasses the Next.js App Router client cache, which
      // may otherwise replay a stale middleware redirect (e.g. an earlier
      // /user-management → /login bounce cached while unauthenticated).
      const target = safeNext(searchParams.get('next'), user);
      globalThis.location.assign(target);
    } catch (e: any) {
      if (e instanceof ApiError) {
        setError(e.message);
      } else {
        setError('Login failed. Please try again.');
      }
      setSubmitting(false);
    }
  }

  return (
    <main className="flex w-full flex-col px-4 pb-10 pt-[80px] md:pt-[80px]">
      <h1 className="text-center text-[40px] font-extrabold leading-[54px] text-primary">
        Volunteer Login
      </h1>
      <p className="mt-6 text-center text-lg font-medium text-title">
        Sign in to validate precincts and compare VCM receipts.
      </p>

      {/* Card: 570px, 8px radius, 0.5px border, card shadow, 24px padding */}
      <div className="mx-auto mt-6 w-full max-w-[570px] rounded-card border-[0.5px] border-border bg-surface p-6 shadow-card">
        <form onSubmit={onSubmit} className="flex flex-col gap-6">
          <div>
            <label
              htmlFor="username"
              className="block text-base font-semibold text-fieldValue"
            >
              Username
            </label>
            <input
              id="username"
              name="username"
              type="text"
              autoComplete="username"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Enter your username"
              className="mt-2 block h-10 w-full rounded-input border-[0.5px] border-border bg-surface px-3 text-sm text-fieldValue placeholder:text-body focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>

          <PasswordField
            label="Password"
            labelClassName="block text-base font-semibold text-fieldValue"
            placeholder="Enter your password"
            value={password}
            onChange={setPassword}
            autoComplete="current-password"
            required
          />

          {error && (
            <p className="rounded-md bg-chart-2/10 px-3 py-2 text-sm text-chart-2" role="alert">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="flex h-10 w-full items-center justify-center rounded-card border-2 border-primary bg-primary px-3 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
          >
            {submitting ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>

      {/* Divider + public-results row (design: 24px below card) */}
      <div className="mx-auto mt-6 w-full max-w-[570px]">
        <div className="border-t border-divider" />
        <p className="mt-6 flex items-center justify-center gap-1 text-base font-medium text-fieldValue">
          Want to see the public results?
          <Link
            href="/results"
            className="flex items-center gap-1 font-semibold text-primary hover:underline"
          >
            Click here
            <CornerArrowIcon />
          </Link>
        </p>
      </div>
    </main>
  );
}
