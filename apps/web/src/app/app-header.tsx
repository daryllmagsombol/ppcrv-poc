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
function getNavLinkClass(href: string, pathname: string, isMobile = false): string {
  const isActive = pathname === href;
  // border-b-title sets ONLY the bottom border color (avoids conflict with
  // border-transparent which sets all four sides and wins the cascade).
  const barColor = isActive ? 'border-b-title' : 'border-b-transparent';
  if (isMobile) {
      return `font-semibold text-title border-b-[0.5px] text-border`;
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
    <path d="M8.90002 7.56C9.21002 3.96 11.06 2.49 15.11 2.49H15.24C19.71 2.49 21.5 4.28 21.5 8.75V15.27C21.5 19.74 19.71 21.53 15.24 21.53H15.11C11.09 21.53 9.24002 20.08 8.91002 16.54" />
    <path d="M15 12H3.62" />
    <path d="M5.85 8.65L2.5 12L5.85 15.35" />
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
    <path d="M8.8999 7.56C9.2099 3.96 11.0599 2.49 15.1099 2.49H15.2399C19.7099 2.49 21.4999 4.28 21.4999 8.75V15.27C21.4999 19.74 19.7099 21.53 15.2399 21.53H15.1099C11.0899 21.53 9.2399 20.08 8.9099 16.54" />
    <path d="M2 12H14.88" />
    <path d="M12.6499 8.65L15.9999 12L12.6499 15.35" />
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
      className="flex h-10 w-full md:w-[97px] items-center justify-center px-1.5 py-3 gap-1 rounded-card border-2 border-primary bg-primary text-sm font-semibold text-white hover:opacity-90"
    >
      <LogoutIcon />
      Logout
    </button>
  );
}

// Guest CTA: same button treatment as Logout.
function LoginLink() {
  return (
    <Link
      href="/login"
      className="flex h-10 w-full md:w-[93px] items-center justify-center px-1.5 py-3 gap-1 rounded-card border-2 border-primary bg-primary text-sm font-semibold text-white hover:opacity-90"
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
  isMobile,
}: Readonly<{
  user: SafeUser | null | undefined;
  onLogout: () => void;
  isMobile?: boolean
}>) {
  if (user) {
    return (
      <>
      {!isMobile && <RoleChip user={user} />}
      <LogoutButton onClick={onLogout} />
      </>
    );
  }
  if (user === null) {
    return <LoginLink />;
  }
  return null;
}


// Mobile menu overlay (§5.7): full-width white panel sliding from the top
// over a scrim backdrop. Closes on X, backdrop click, Escape, and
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
      className={`fixed inset-0 z-[60] md:hidden ${open ? '' : 'pointer-events-none'}`}
      aria-hidden={!open}
      inert={!open}
    >
      <div
        className={`absolute inset-0 bg-black/50 transition-opacity duration-200 ${open ? 'opacity-100' : 'opacity-0'}`}
        onClick={onClose}
        aria-hidden="true"
      />
      {/* Fit height overlay sliding from top */}
      <div
        className={`absolute inset-0 flex h-fit w-full flex-col items-center overflow-y-auto bg-surface px-0 pb-8 pt-0 transition-transform duration-200 ${open ? 'translate-y-0' : '-translate-y-full'}`}
      >
        <div className="flex w-full items-center justify-between h-14 px-6">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className="flex h-10 w-10 items-center justify-center text-primary"
          >
            <svg
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
              className="stroke-current"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <line x1="5" y1="5" x2="19" y2="19" />
              <line x1="19" y1="5" x2="5" y2="19" />
            </svg>
          </button>
          {user && <RoleChip user={user} />}
        </div>

        {/* Divider */}
        <div className="w-full border-t text-border" />
        
        <nav className="flex w-full flex-col items-center text-center" aria-label="Mobile">
          {items.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={`${getNavLinkClass(item.href, pathname, true)} text-center w-full py-6`}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="mt-6 flex w-full justify-center px-6">
          <AuthControls user={user} onLogout={onLogout} isMobile/>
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
      <div className="hidden h-[76px] items-center gap-8 md:flex md:px-8 lg:px-16 xl:px-32">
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
