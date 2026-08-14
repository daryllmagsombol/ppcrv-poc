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

type NavItem = {
  href: string;
  label: string;
};

// Role-gated nav items in §5.1 order (Results / Analytics / Validate / Compare),
// plus the admin-only User Management link required for the user-management
// feature (preserved from the pre-Phase-2 NavAuth).
function getNavItems(isVolunteer: boolean, isAdmin: boolean): NavItem[] {
  return [
    { href: '/results', label: 'Results' },
    { href: '/analytics', label: 'Analytics' },
    ...(isVolunteer
      ? [
          { href: '/validate', label: 'Validate' },
          { href: '/compare', label: 'Compare' },
        ]
      : []),
    ...(isAdmin ? [{ href: '/user-management', label: 'User Management' }] : []),
  ];
}

// Active tab: 3px underline in `title`, exact pathname match only (§5.1).
// Inactive links keep the same 3px transparent border so the layout doesn't shift.
function getNavLinkClass(href: string, pathname: string): string {
  const isActive = pathname === href;
  const underlineColor = isActive ? 'border-title' : 'border-transparent';
  return `font-semibold text-base text-title h-full flex items-center border-b-[3px] ${underlineColor}`;
}

// 36×36 rounded-square logo placeholder (§5.1) + Arial Black wordmark.
// No logo image exists in apps/web/public, so the mark renders "PPCRV"
// initials on `primary` (placeholder for the Figma logo image).
function LogoLink() {
  return (
    <Link href="/" aria-label="PPCRV home" className="flex items-center gap-1">
      <span className="flex h-9 w-9 items-center justify-center">
        <img width="50" height="50"
          src="https://ppcrv.org/wp-content/uploads/2024/08/cropped-logo.png" alt="PPCRV Logo">
        </img>
      </span>
      <span className="font-display text-[28px] leading-[39px] text-logo">PPCRV</span>
    </Link>
  );
}

function RoleChip({ user }: Readonly<{ user: SafeUser }>) {
  return (
    <div className="flex items-center gap-1">
      <svg className="text-primary" width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M9.00004 10C11.3012 10 13.1667 8.13452 13.1667 5.83333C13.1667 3.53214 11.3012 1.66666 9.00004 1.66666C6.69885 1.66666 4.83337 3.53214 4.83337 5.83333C4.83337 8.13452 6.69885 10 9.00004 10Z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
        <path d="M16.1583 18.3333C16.1583 15.1083 12.95 12.5 9.00001 12.5C5.05001 12.5 1.84167 15.1083 1.84167 18.3333" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>

      <span className="font-bold text-sm text-primary">{user.username}</span>
      <span className="font-medium text-sm text-body"> ({user.role})</span>
    </div>
  );
}

function LogoutButton({ onClick }: Readonly<{ onClick: () => void }>) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1 bg-primary border-2 border-primary text-white text-xs font-semibold rounded-card px-3 py-1.5 hover:opacity-90"
    >
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M8.90002 7.56C9.21002 3.96 11.06 2.49 15.11 2.49H15.24C19.71 2.49 21.5 4.28 21.5 8.75V15.27C21.5 19.74 19.71 21.53 15.24 21.53H15.11C11.09 21.53 9.24002 20.08 8.91002 16.54" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
        <path d="M15 12H3.62" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
        <path d="M5.85 8.65L2.5 12L5.85 15.35" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
      Logout
    </button>
  );
}

function LoginLink() {
  return (
    <Link className="inline-flex items-center gap-1 bg-primary border-2 border-primary text-white text-xs font-semibold rounded-card px-3 py-1.5 hover:opacity-90"
    href="/login">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
        <path d="M8.8999 7.56C9.2099 3.96 11.0599 2.49 15.1099 2.49H15.2399C19.7099 2.49 21.4999 4.28 21.4999 8.75V15.27C21.4999 19.74 19.7099 21.53 15.2399 21.53H15.1099C11.0899 21.53 9.2399 20.08 8.9099 16.54" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
        <path d="M2 12H14.88" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
        <path d="M12.6499 8.65L15.9999 12L12.6499 15.35" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
      Login
    </Link>
  );
}

// Right zone: role chip + CTA. Renders nothing while the user state is
// loading (`undefined`) and shows Login once the session is known to be absent.
function AuthControls({
  user,
  onLogout,
}: Readonly<{
  user: SafeUser | null | undefined;
  onLogout: () => void;
}>) {
  if (user) {
    return (
      <>
        <RoleChip user={user} />
        <LogoutButton onClick={onLogout} />
      </>
    );
  }
  if (user === null) {
    return <LoginLink />;
  }
  return null;
}

// Mobile menu overlay (§5.7): ~2/3-width white panel sliding in from the
// right over a scrim backdrop. Closes on X, backdrop click, Escape, and
// pathname change. Kept mounted so the slide transition can play; `inert` +
// `aria-hidden` + `pointer-events-none` keep it fully inert when closed.
function MobileMenu({
  open,
  onClose,
  user,
  isVolunteer,
  isAdmin,
  onLogout,
}: Readonly<{
  open: boolean;
  onClose: () => void;
  user: SafeUser | null | undefined;
  isVolunteer: boolean;
  isAdmin: boolean;
  onLogout: () => void;
}>) {
  const pathname = usePathname();
  const items = getNavItems(isVolunteer, isAdmin);

  // Close on Escape (§5.7).
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  return (
    <div
      id="mobile-menu"
      className={`fixed inset-0 z-50 md:hidden ${open ? '' : 'pointer-events-none'}`}
      aria-hidden={!open}
      inert={!open}
    >
      {/* Scrim backdrop — click to close (native button so it's keyboard-accessible) */}
      <button
        type="button"
        aria-label="Close menu"
        onClick={onClose}
        className={`absolute inset-0 bg-black/25 transition-opacity duration-200 focus:outline-none ${open ? 'opacity-100' : 'opacity-0'}`}
      />
      {/* Panel slides in from the right */}
      <div
        className={`absolute right-0 top-0 flex h-full w-2/3 flex-col overflow-y-auto bg-surface shadow-card transition-transform duration-200 ${open ? 'translate-x-0' : 'translate-x-full'}`}
      >
        <div className="flex items-center justify-between border-b border-divider px-4 py-4">
          <span className="font-display text-[28px] leading-[39px] text-logo">PPCRV</span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className="text-title"
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <line
                x1="5"
                y1="5"
                x2="19"
                y2="19"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
              <line
                x1="19"
                y1="5"
                x2="5"
                y2="19"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
        <nav className="flex flex-col gap-6 px-4 pt-6" aria-label="Mobile">
          {items.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={getNavLinkClass(item.href, pathname)}
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="mx-4 my-6 border-t border-divider" />
        <div className="flex flex-col items-start gap-4 px-4">
          <AuthControls user={user} onLogout={onLogout} />
        </div>
      </div>
    </div>
  );
}

export default function AppHeader() {
  const [user, setUser] = useState<SafeUser | null | undefined>(undefined); // undefined = loading
  const [menuOpen, setMenuOpen] = useState(false);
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

  // Close the mobile menu whenever the route changes (§5.7).
  useEffect(() => {
    setMenuOpen(false);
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
    <>
      <div className="flex h-[76px] items-center gap-8 px-4 md:px-16">
        <LogoLink />
        {/* Center: nav links (§5.1) */}
        <nav className="hidden h-full items-center gap-6 md:flex" aria-label="Primary">
          {getNavItems(isVolunteer, isAdmin).map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={getNavLinkClass(item.href, pathname)}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        {/* Right: role chip + CTA (§5.1) */}
        <div className="ml-auto hidden items-center gap-4 md:flex">
          <AuthControls user={user} onLogout={onLogout} />
        </div>

        {/* Mobile: hamburger (§5.7) */}
        <button
          type="button"
          onClick={() => setMenuOpen(true)}
          aria-label="Open menu"
          aria-expanded={menuOpen}
          aria-controls="mobile-menu"
          className="ml-auto text-primary md:hidden"
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M18.75 8.75001H1.25C0.559648 8.75001 0 9.30966 0 10C0 10.6904 0.559648 11.25 1.25 11.25H18.75C19.4404 11.25 20 10.6904 20 10C20 9.30966 19.4404 8.75001 18.75 8.75001Z" fill="currentColor"/>
            <path d="M1.25 5.41669H18.75C19.4404 5.41669 20 4.85704 20 4.16669C20 3.47634 19.4404 2.91669 18.75 2.91669H1.25C0.559648 2.91669 0 3.47634 0 4.16669C0 4.85704 0.559648 5.41669 1.25 5.41669Z" fill="currentColor"/>
            <path d="M18.75 14.5833H1.25C0.559648 14.5833 0 15.143 0 15.8333C0 16.5237 0.559648 17.0833 1.25 17.0833H18.75C19.4404 17.0833 20 16.5237 20 15.8333C20 15.143 19.4404 14.5833 18.75 14.5833Z" fill="currentColor"/>
          </svg>
        </button>
      </div>

      <MobileMenu
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        user={user}
        isVolunteer={isVolunteer}
        isAdmin={isAdmin}
        onLogout={onLogout}
      />
    </>
  );
}
