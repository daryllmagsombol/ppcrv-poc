'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  getCurrentUser,
  logout,
  clearSessionCookie,
  hasSessionCookie,
  type SafeUser,
} from '@/lib/api';

export default function NavAuth() {
  const [user, setUser] = useState<SafeUser | null | undefined>(undefined); // undefined = loading
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (!hasSessionCookie()) {
      setUser(null);
      return;
    }

    let cancelled = false;
    getCurrentUser()
      .then((u) => {
        if (cancelled) return;
        if (u === null) {
          clearSessionCookie();
        }
        setUser(u);
      })
      .catch(() => {
        if (cancelled) return;
        clearSessionCookie();
        setUser(null);
      });
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  async function onLogout() {
    try {
      await logout();
    } catch {
      /* ignore */
    }
    setUser(null);
    router.replace('/login');
  }

  const isAdmin = user?.role === 'ADMIN';
  const isVolunteer = user?.role === 'VOLUNTEER'; // admins do NOT validate/compare

  return (
    <nav className="mx-auto flex max-w-7xl items-center gap-6 px-4 py-3">
      <Link href="/" className="font-serif text-lg font-bold text-[#1B3A5C]">
        PPCRV
      </Link>
      <Link href="/results" className="text-sm text-gray-600 hover:text-[#1B3A5C]">
        Results
      </Link>
      <Link href="/analytics" className="text-sm text-gray-600 hover:text-[#1B3A5C]">
        Analytics
      </Link>

      {isVolunteer && (
        <Link href="/validate" className="text-sm text-gray-600 hover:text-[#1B3A5C]">
          Validate
        </Link>
      )}
      {isVolunteer && (
        <Link href="/compare" className="text-sm text-gray-600 hover:text-[#1B3A5C]">
          Compare
        </Link>
      )}
      {isAdmin && (
        <Link href="/user-management" className="text-sm text-gray-600 hover:text-[#1B3A5C]">
          User Management
        </Link>
      )}

      <div className="ml-auto flex items-center gap-4">
        {user ? (
          <>
            <span className="text-sm text-gray-600">
              <strong className="text-[#1B3A5C]">{user.username}</strong>
              <span className="ml-1 text-xs text-gray-400">({user.role})</span>
            </span>
            <button
              onClick={onLogout}
              className="rounded border border-gray-300 px-3 py-1 text-sm text-gray-700 hover:bg-gray-100"
            >
              Logout
            </button>
          </>
        ) : user === null ? (
          <Link href="/login" className="text-sm text-[#1B3A5C] hover:underline">
            Login
          </Link>
        ) : null}
      </div>
    </nav>
  );
}