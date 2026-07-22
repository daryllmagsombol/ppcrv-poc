'use client';

import { useState, FormEvent, Suspense } from 'react';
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
    <main className="mx-auto max-w-md px-4 py-10 text-sm text-gray-500">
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

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const { user } = await login(username.trim(), password);
      // Hard navigation bypasses the Next.js App Router client cache, which
      // may otherwise replay a stale middleware redirect (e.g. an earlier
      // /user-management → /login bounce cached while unauthenticated).
      const target = safeNext(searchParams.get('next'), user);
      window.location.assign(target);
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
    <main className="mx-auto flex min-h-[calc(100vh-3.5rem)] max-w-md flex-col justify-center px-4 py-10">
      <div className="rounded-lg border border-gray-200 bg-white p-8 shadow-sm">
        <h1 className="font-serif text-2xl font-bold text-[#1B3A5C]">Volunteer Login</h1>
        <p className="mt-1 text-sm text-gray-600">
          Sign in to validate precincts and compare VCM receipts.
        </p>

        <form onSubmit={onSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="username" className="block text-sm font-medium text-gray-700">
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
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-[#1B3A5C] focus:outline-none focus:ring-1 focus:ring-[#1B3A5C]"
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
            <p className="rounded-md bg-[#C41E3A]/10 px-3 py-2 text-sm text-[#C41E3A]" role="alert">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-[#1B3A5C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#16315A] disabled:opacity-60"
          >
            {submitting ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>

      <p className="mt-6 text-center text-xs text-gray-500">
        <Link href="/results" className="hover:text-[#1B3A5C]">
          View public results →
        </Link>
      </p>
    </main>
  );
}