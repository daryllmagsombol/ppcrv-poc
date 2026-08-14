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

// Active tab: 3px underline at the bottom edge of the nav bar, exact pathname
// match only (§5.1). Inactive links keep the same 3px transparent border so
// the layout doesn't shift. Desktop nav items stretch to the full header
// height so the border sits flush with the header bottom; the mobile menu
// uses a plain bottom border under each stacked link.
function getNavLinkClass(href: string, pathname: string, mobile = false): string {
  const isActive = pathname === href;
  // border-b-title sets ONLY the bottom border color (avoids conflict with
  // border-transparent which sets all four sides and wins the cascade).
  const barColor = isActive ? 'border-b-title' : 'border-b-transparent';
  if (mobile) {
    return `font-semibold text-base text-title border-b-[3px] ${barColor} pb-1`;
  }
  return `h-full flex items-center font-semibold text-base text-title border-b-[3px] ${barColor}`;
}

// Logo block: actual PPCRV logo mark (§5.1) + Arial Black wordmark.
// `compact` renders the mobile variant (34×34 mark, 24px wordmark).
function LogoLink({ compact = false }: Readonly<{ compact?: boolean }>) {
  const markClass = compact ? 'h-[34px] w-[34px]' : 'h-9 w-9';
  const wordmarkClass = compact
    ? 'text-2xl leading-[33px]'
    : 'text-[28px] leading-[39px]';
  return (
    <Link href="/" aria-label="PPCRV home" className="flex items-center gap-1">
      {/* eslint-disable-next-line @next/next/no-img-element -- static logo asset in public/ */}
      <img
        src="/ppcrv-logo.png"
        alt=""
        aria-hidden="true"
        className={`${markClass} shrink-0 object-contain`}
      />
      <span className={`font-display ${wordmarkClass} text-logo`}>PPCRV</span>
    </Link>
  );
}

// 20×20 user glyph (§5.1 right zone): 2px stroke in `primary`.
function UserIcon() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className="shrink-0 stroke-primary"
    >
      <circle cx="10" cy="6.5" r="3.5" strokeWidth="2" />
      <path
        d="M3.75 16.5c.9-2.8 3.4-4.25 6.25-4.25s5.35 1.45 6.25 4.25"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

// 24×24 logout glyph (1.5px stroke). Inherits color from the button text.
function LogoutIcon() {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="stroke-current"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
      <polyline points="16 17 21 12 16 7" />
      <line x1="21" y1="12" x2="9" y2="12" />
    </svg>
  );
}

// 24×24 login glyph (1.5px stroke). Inherits color from the button text.
function LoginIcon() {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="stroke-current"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
      <polyline points="10 17 15 12 10 7" />
      <line x1="15" y1="12" x2="3" y2="12" />
    </svg>
  );
}

function RoleChip({ user }: Readonly<{ user: SafeUser }>) {
  return (
    <div className="flex items-center gap-1">
      <UserIcon />
      <span className="font-bold text-sm text-primary">{user.username}</span>
      <span className="font-medium text-sm text-border"> ({user.role})</span>
    </div>
  );
}

// 40px CTA button: fill + 2px `primary` border, logout icon + label.
function LogoutButton({ onClick }: Readonly<{ onClick: () => void }>) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex h-10 items-center gap-2 rounded-card border-2 border-primary bg-primary px-4 text-sm font-semibold text-white hover:opacity-90"
    >
      <LogoutIcon />
      Logout
    </button>
  );
}

// Guest CTA: same button treatment as Logout, fixed 93×40 per design.
function LoginLink() {
  return (
    <Link
      href="/login"
      className="flex h-10 w-[93px] items-center justify-center gap-2 rounded-card border-2 border-primary bg-primary text-sm font-semibold text-white hover:opacity-90"
    >
      <LoginIcon />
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
              className={getNavLinkClass(item.href, pathname, true)}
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
      {/* Mobile header: 52px tall, hamburger left, logo centered (§5.1 mobile) */}
      <div className="relative flex h-[52px] items-center px-6 md:hidden">
        <button
          type="button"
          onClick={() => setMenuOpen(true)}
          aria-label="Open menu"
          aria-expanded={menuOpen}
          aria-controls="mobile-menu"
          className="flex h-5 w-5 items-center justify-center text-primary"
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <line
              x1="2"
              y1="5"
              x2="18"
              y2="5"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <line
              x1="2"
              y1="10"
              x2="18"
              y2="10"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <line
              x1="2"
              y1="15"
              x2="18"
              y2="15"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            />
          </svg>
        </button>
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2">
          <LogoLink compact />
        </div>
      </div>

      {/* Desktop header: 76px tall, logo left, nav center, auth right (§5.1) */}
      <div className="hidden h-[76px] items-center gap-8 px-32 md:flex">
        <LogoLink />

        {/* Center: nav links — stretch full header height so the active
             underline sits flush on the bottom edge (§5.1) */}
        <nav className="flex h-full items-stretch gap-6" aria-label="Primary">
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
        <div className="ml-auto flex items-center gap-4">
          <AuthControls user={user} onLogout={onLogout} />
        </div>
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
