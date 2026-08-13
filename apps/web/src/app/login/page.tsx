'use client';

import { useState, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { login, ApiError } from '@/lib/api';
import { WebUserRole, type SafeUser } from '@/lib/api';
import PasswordField from '@/components/password-field';

function roleHome(role: WebUserRole): string {
  return role === WebUserRole.ADMIN ? '/user-management' : '/validate';
}

function safeNext(next: string | null, user: SafeUser): string {
  if (!next) return roleHome(user.role);
  // Only allow same-origin absolute-ish paths starting with '/'
  if (next.startsWith('/') && !next.startsWith('//') && next !== '/login') {
    // Non-admins must not be redirected to /user-management
    if (next.startsWith('/user-management') && user.role !== WebUserRole.ADMIN) {
      return roleHome(user.role);
    }
    return next;
  }
  return roleHome(user.role);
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
    <main className="flex min-h-[calc(100vh-76px)] w-full flex-col justify-center px-4 py-10">
      <div className="mx-auto w-full max-w-[570px] rounded-card bg-surface p-4 shadow-card">
        <h1 className="text-4xl font-extrabold text-primary">Volunteer Login</h1>
        <p className="mt-1 text-lg text-body">
          Sign in to validate precincts and compare VCM receipts.
        </p>

        <form onSubmit={onSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="username" className="block text-sm font-medium text-body">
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
              className="mt-1 block h-10 w-full rounded-input border border-border/80 bg-surface px-3 text-sm text-fieldValue focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>

          <PasswordField
            label="Password"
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
            className="min-h-[40px] w-full rounded-card border-2 border-primary bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60"
          >
            {submitting ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>

      <p className="mt-6 text-center text-xs text-body">
        Want to see the public results?{' '}
        <Link href="/results" className="text-primary hover:underline">
          Click here
        </Link>
      </p>
    </main>
  );
}
