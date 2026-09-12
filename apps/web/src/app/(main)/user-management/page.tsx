'use client';

import { useState, useEffect, useCallback, useId } from 'react';
import {
  listUsers,
  createUser,
  resetPassword,
  toggleUserStatus,
  getCurrentUser,
  ApiError,
  type UserRow,
  type SafeUser,
  type CreateUserPayload,
  WebUserRole,
} from '@/lib/api';
import PasswordField from '@/components/password-field';
import { CustomStringUtils } from '@/lib/custom-string-utils';

const EMPTY_FORM: CreateUserPayload = {
  username: '',
  email: '',
  first_name: '',
  last_name: '',
  middle_initial: '',
  password: '',
};

export default function UserManagementPage() {
  const [me, setMe] = useState<SafeUser | null>(null);
  const [rows, setRows] = useState<UserRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [limit] = useState(10);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [form, setForm] = useState<CreateUserPayload>(EMPTY_FORM);
  const [retypePassword, setRetypePassword] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  const [formOk, setFormOk] = useState<string | null>(null);
  const [roleError, setRoleError] = useState<string | null>(null);
  const [retypeError, setRetypeError] = useState<string | null>(null);

  const [resetTarget, setResetTarget] = useState<UserRow | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetBusy, setResetBusy] = useState(false);
  const roleSelectId = useId();

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setListError(null);
    try {
      const data = await listUsers(page, limit);
      setRows(data.rows);
      setTotal(data.total);
    } catch (e: any) {
      setListError(e instanceof ApiError ? e.message : 'Failed to load users.');
    } finally {
      setLoading(false);
    }
  }, [page, limit]);

  useEffect(() => {
    getCurrentUser().then(setMe).catch(() => setMe(null));
  }, []);

  useEffect(() => {
    loadUsers();
  }, [loadUsers]);

  async function onAdd(e: React.SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    setFormError(null);
    setFormOk(null);
    setRoleError(null);
    setRetypeError(null);
    if (!form.role) {
      setRoleError('Role is required.');
      return;
    }
    if (form.password !== retypePassword) {
      setRetypeError('Passwords do not match.');
      return;
    }
    setFormBusy(true);
    try {
      const payload: CreateUserPayload = {
        ...form,
        middle_initial: form.middle_initial?.trim() || undefined,
      };
      await createUser(payload);
      setFormOk(`Created user “${payload.username}”.`);
      setForm(EMPTY_FORM);
      setRetypePassword('');
      await loadUsers();
    } catch (e: any) {
      setFormError(e instanceof ApiError ? e.message : 'Could not create user.');
    } finally {
      setFormBusy(false);
    }
  }

  async function onToggleStatus(u: UserRow) {
    const nextActive = !u.is_active;
    if (
      !globalThis.confirm(
        `${nextActive ? 'Activate' : 'Deactivate'} user “${u.username}”?` +
          (nextActive ? '' : ' They will be signed out immediately.'),
      )
    ) {
      return;
    }
    try {
      await toggleUserStatus(u.id, nextActive);
      await loadUsers();
    } catch (e: any) {
      globalThis.alert(e instanceof ApiError ? e.message : 'Update failed.');
    }
  }

  async function onResetPassword(e: React.SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!resetTarget) return;
    if (newPassword.length < 12) {
      setResetError('Password must be at least 12 characters.');
      return;
    }
    setResetError(null);
    setResetBusy(true);
    try {
      await resetPassword(resetTarget.id, newPassword);
      setResetTarget(null);
      setNewPassword('');
      globalThis.alert('Password reset. The user will need to log in again.');
      await loadUsers();
    } catch (e: any) {
      setResetError(e instanceof ApiError ? e.message : 'Reset failed.');
    } finally {
      setResetBusy(false);
    }
  }

  const totalPages = Math.ceil(total / limit);

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 md:px-32">
      <header className="mb-6">
        <h1 className="text-center text-4xl font-extrabold text-primary md:text-left">User Management</h1>
        <p className="mt-1 text-center text-sm text-body md:text-left">
          Add volunteers, reset forgotten passwords, and activate or deactivate accounts.
          {me && (
            <>
              {' '}Signed in as <strong>{me.username}</strong> ({me.role}).
            </>
          )}
        </p>
      </header>

      {/* Add volunteer card */}
      <section className="mb-10 rounded-card border border-border bg-surface p-4 shadow-card sm:p-6">
        <h2 className="text-2xl font-bold text-title">Add User</h2>
        <form onSubmit={onAdd} className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field
            label="Username"
            placeholder="Username"
            value={form.username}
            onChange={(v) => setForm({ ...form, username: v })}
            required
          />
          <Field
            label="Email"
            type="email"
            placeholder="Email"
            value={form.email}
            onChange={(v) => setForm({ ...form, email: v })}
            required
          />
          <Field
            label="First Name"
            placeholder="First name"
            value={form.first_name}
            onChange={(v) => setForm({ ...form, first_name: v })}
            required
          />
          <Field
            label="Last Name"
            placeholder="Last Name"
            value={form.last_name}
            onChange={(v) => setForm({ ...form, last_name: v })}
            required
          />
          <Field
            label="Middle Initial"
            labelSuffix="(optional)"
            placeholder="Middle Initial"
            value={form.middle_initial ?? ''}
            onChange={(v) => setForm({ ...form, middle_initial: v })}
          />
          <div>
            <label htmlFor={roleSelectId} className="block text-sm font-medium text-body">
              Role<span className="text-alert"> *</span>
            </label>
            <select
              id={roleSelectId}
              value={form.role ?? ''}
              onChange={(e) => {
                setForm({ ...form, role: e.target.value as WebUserRole });
                setRoleError(null);
              }}
              className={`mt-1 block h-10 w-full rounded-input border border-border/80 bg-surface px-3 text-sm focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary ${
                form.role ? 'text-fieldValue' : 'text-body'
              }`}
            >
              <option value="" disabled>Select Role</option>
              <option value={WebUserRole.VOLUNTEER}>Volunteer</option>
              <option value={WebUserRole.QA}>QA</option>
              <option value={WebUserRole.ADMIN}>Admin</option>
            </select>
            {roleError && <p className="mt-1 text-xs text-alert">{roleError}</p>}
          </div>

          <hr className="border-t-[0.5px] border-border sm:col-span-2" />

          <div className="sm:col-span-2">
            <h3 className="text-2xl font-bold text-title">Create Password</h3>
            <p className="mt-1 text-sm text-body">
              At least 12 characters. Give to the user out-of-band.
            </p>
          </div>
          <PasswordField
            label="Password"
            asterisk
            placeholder="Password"
            value={form.password}
            onChange={(v) => setForm({ ...form, password: v })}
            required
            minLength={12}
            autoComplete="new-password"
          />
          <div>
            <PasswordField
              label="Retype Password"
              asterisk
              placeholder="Retype Password"
              value={retypePassword}
              onChange={(v) => {
                setRetypePassword(v);
                setRetypeError(null);
              }}
              required
              minLength={12}
              autoComplete="new-password"
            />
            {retypeError && <p className="mt-1 text-xs text-alert">{retypeError}</p>}
          </div>

          {formError && (
            <p className="sm:col-span-2 rounded-md bg-chart-2/10 px-3 py-2 text-sm text-chart-2">
              {formError}
            </p>
          )}
          {formOk && (
            <p className="sm:col-span-2 rounded-md bg-chart-1/10 px-3 py-2 text-sm text-chart-1">
              {formOk}
            </p>
          )}

          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={formBusy}
              className="h-9 w-full rounded-[7px] border-2 border-primary bg-primary text-sm font-semibold text-surface hover:opacity-90 disabled:opacity-60"
            >
              {formBusy ? 'Creating…' : 'Create User'}
            </button>
          </div>
        </form>
      </section>

      {/* Users table header — outside the card per latest Figma */}
      <h2 className="text-center text-[32px] font-bold leading-[44px] text-title md:text-left">Registered Users</h2>
      <p className="mt-2 mr-1 text-center text-lg text-title md:text-left">
        {loading
          ? 'Loading…'
          : `Showing ${rows.length === 0 ? 0 : (page - 1) * limit + 1} to ${Math.min(page * limit, total)} of ${total} Users (Page ${page} of ${Math.ceil(total / limit)})`}
      </p>

      {/* Load error — outside the table card so it shows on mobile too */}
      {listError && (
        <p className="mt-6 rounded-card border-[0.5px] border-border bg-surface px-4 py-3 text-sm text-chart-2 shadow-card">
          {listError}
        </p>
      )}

      {/* Mobile user cards — below md per Frame 24 */}
      <div className="mt-6 space-y-4 md:hidden">
        {rows.map((u) => (
          <UserCard
            key={u.id}
            user={u}
            onReset={() => {
              setResetTarget(u);
              setNewPassword('');
              setResetError(null);
            }}
            onToggle={() => onToggleStatus(u)}
          />
        ))}
        {!loading && rows.length === 0 && (
          <div className="rounded-card border-[0.5px] border-border bg-surface p-4 text-center text-sm text-body shadow-card">
            No users found.
          </div>
        )}
      </div>

      {/* Users table — md and up */}
      <section className="mt-6 hidden overflow-hidden rounded-card border border-border bg-surface shadow-card md:block">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1000px] lg:min-w-0 text-sm">
            <thead>
              <tr className="bg-primary text-left text-base font-medium text-surface">
                <th className="px-6 py-6">Name</th>
                <th className="px-6 py-6">Username</th>
                <th className="px-6 py-6">Email</th>
                <th className="px-6 py-6">Role</th>
                <th className="px-6 py-6">Status</th>
                <th className="px-6 py-6">Last Login</th>
                <th className="px-6 py-6">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => (
                <tr key={u.id} className="border-b border-divider bg-surface even:bg-zebra">
                  <td className="px-6 py-6 text-sm text-body">
                    {u.first_name} {u.middle_initial ? `${u.middle_initial} ` : ''}{u.last_name}
                  </td>
                  <td className="px-6 py-6 font-mono text-sm text-body">{u.username}</td>
                  <td className="px-6 py-6 text-sm text-body">{u.email}</td>
                  <td className="px-6 py-6 text-sm text-body">{formatRole(u.role)}</td>
                  <td className="px-6 py-6">
                    <Badge tone={u.is_active ? 'active' : 'inactive'}>
                      {u.is_active ? 'Active' : 'Inactive'}
                    </Badge>
                  </td>
                  <td className="px-6 py-6 text-sm tabular-nums text-body">
                    {u.last_login_at
                      ? new Date(u.last_login_at).toLocaleString()
                      : '—'}
                  </td>
                  <td className="border-l border-border px-6 py-3">
                    <div className="flex flex-col items-start gap-2">
                      <button
                        onClick={() => {
                          setResetTarget(u);
                          setNewPassword('');
                          setResetError(null);
                        }}
                        className="w-[148px] h-[40px] rounded-[7.5px] border border-primary bg-surface text-base font-semibold text-primary hover:bg-zebra"
                      >
                        Reset Password
                      </button>
                      <button
                        onClick={() => onToggleStatus(u)}
                        className={`w-[148px] h-[40px] rounded-[7.5px] border bg-surface text-base font-semibold hover:bg-zebra ${
                          u.is_active ? 'border-alert text-alert' : 'border-primary text-primary'
                        }`}
                      >
                        {u.is_active ? 'Deactivate' : 'Activate'}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {!loading && rows.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-6 py-6 text-center text-sm text-body">
                    No users found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

      </section>

      {/* Pagination — Frame 16: centered below the card, 37.5px gap */}
      {total > 0 && (
        <nav aria-label="Pagination" className="mt-[37.5px] flex items-center justify-center">
          <button
            aria-label="Previous page"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page <= 1}
            className="mr-[18px] flex h-5 w-5 items-center justify-center rounded-full border-[1.5px] border-primary text-primary disabled:opacity-25"
          >
            <ChevronIcon direction="left" />
          </button>
          <div className="flex items-center gap-2">
            {getPageItems(page, totalPages).map((item) =>
              item.kind === 'page' ? (
                <button
                  key={`page-${item.value}`}
                  onClick={() => setPage(item.value)}
                  aria-current={page === item.value ? 'page' : undefined}
                  className={`h-[34px] w-[34px] rounded-input text-base font-medium ${
                    page === item.value ? 'bg-primary text-surface' : 'bg-surface text-primary'
                  }`}
                >
                  {item.value}
                </button>
              ) : (
                <span
                  key={item.id}
                  className="flex h-[34px] w-[22px] items-center justify-center text-base text-primary"
                >
                  …
                </span>
              ),
            )}
          </div>
          <button
            aria-label="Next page"
            onClick={() => setPage((p) => p + 1)}
            disabled={page >= totalPages}
            className="ml-[18px] flex h-5 w-5 items-center justify-center rounded-full border-[1.5px] border-primary text-primary disabled:opacity-25"
          >
            <ChevronIcon direction="right" />
          </button>
        </nav>
      )}

      {/* Reset-password modal — scrollable when content exceeds a small viewport */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 flex overflow-y-auto bg-scrim px-4 py-6">
          <div className="m-auto w-full max-w-md rounded-card bg-surface p-4 shadow-card sm:p-6">
            <h3 className="text-2xl font-bold text-primary">
              Reset password for {resetTarget.username}
            </h3>
            <p className="mt-1 text-sm text-body">
              The user will be signed out everywhere and must log in with the new password.
            </p>
            <form onSubmit={onResetPassword} className="mt-4 space-y-3">
              <PasswordField
                label="New Password"
                value={newPassword}
                onChange={setNewPassword}
                required
                minLength={12}
                hint="Minimum 12 characters."
              />
              {resetError && (
                <p className="rounded-md bg-chart-2/10 px-3 py-2 text-sm text-chart-2">
                  {resetError}
                </p>
              )}
              <div className="flex flex-wrap justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="min-h-[40px] rounded-card border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-body hover:bg-zebra"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={resetBusy}
                  className="min-h-[40px] rounded-card border-2 border-primary bg-primary px-4 py-2 text-xs font-semibold text-surface hover:opacity-90 disabled:opacity-60"
                >
                  {resetBusy ? 'Resetting…' : 'Reset Password'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </main>
  );
}

// §5.4 rows: alternating surface/zebra with a divider bottom.

function formatRole(role: WebUserRole): string {
  return CustomStringUtils.capitalize(role);
}

// Frame 16 pagination: all pages when few, else 1 … (c-1) c (c+1) … N.
type PageItem = { kind: 'page'; value: number } | { kind: 'ellipsis'; id: string };

function getPageItems(current: number, total: number): PageItem[] {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => ({ kind: 'page' as const, value: i + 1 }));
  }
  if (current <= 3) {
    return [
      { kind: 'page', value: 1 },
      { kind: 'page', value: 2 },
      { kind: 'page', value: 3 },
      { kind: 'page', value: 4 },
      { kind: 'ellipsis', id: 'ellipsis-right' },
      { kind: 'page', value: total },
    ];
  }
  if (current >= total - 2) {
    return [
      { kind: 'page', value: 1 },
      { kind: 'ellipsis', id: 'ellipsis-left' },
      { kind: 'page', value: total - 3 },
      { kind: 'page', value: total - 2 },
      { kind: 'page', value: total - 1 },
      { kind: 'page', value: total },
    ];
  }
  return [
    { kind: 'page', value: 1 },
    { kind: 'ellipsis', id: 'ellipsis-left' },
    { kind: 'page', value: current - 1 },
    { kind: 'page', value: current },
    { kind: 'page', value: current + 1 },
    { kind: 'ellipsis', id: 'ellipsis-right' },
    { kind: 'page', value: total },
  ];
}

// 20px circular prev/next chevrons (Frame 16): ~3.5×7px stroke glyph inside.
function ChevronIcon({ direction }: Readonly<{ direction: 'left' | 'right' }>) {
  return (
    <svg
      width="8"
      height="8"
      viewBox="0 0 8 8"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {direction === 'left' ? <path d="M5 7L2 4l3-3" /> : <path d="M3 7l3-3L3 1" />}
    </svg>
  );
}

function Field({
  label,
  labelSuffix,
  value,
  onChange,
  type = 'text',
  required = false,
  hint,
  placeholder,
}: Readonly<{
  label: string;
  labelSuffix?: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  required?: boolean;
  hint?: string;
  placeholder?: string;
}>) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-body">
        {label}
        {labelSuffix && <span className="font-normal text-soft"> {labelSuffix}</span>}
        {required && <span className="text-alert"> *</span>}
      </label>
      <input
        id={id}
        type={type}
        value={value}
        required={required}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 block h-10 w-full rounded-input border border-border/80 bg-surface px-3 text-sm text-fieldValue placeholder:text-body focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
      />
      {hint && <p className="mt-1 text-xs text-body">{hint}</p>}
    </div>
  );
}

function Badge({
  tone,
  children,
}: Readonly<{
  tone: 'active' | 'inactive';
  children: React.ReactNode;
}>) {
  const map: Record<'active' | 'inactive', string> = {
    active: 'bg-statusActiveBg text-statusActiveText',
    inactive: 'bg-zebra text-body',
  };
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${map[tone]}`}>
      {children}
    </span>
  );
}

// Frame 24 mobile user card: Name label + status pill, divider, 2-col
// label/value grid (Username | Email, Role | Last Login), full-width actions.
function UserCard({
  user,
  onReset,
  onToggle,
}: Readonly<{
  user: UserRow;
  onReset: () => void;
  onToggle: () => void;
}>) {
  return (
    <div className="rounded-card border-[0.5px] border-border bg-surface px-4 pb-6 pt-6 shadow-card">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-base text-body">Name</p>
          <p className="mt-2 text-base font-bold text-fieldValue">
            {user.first_name} {user.middle_initial ? `${user.middle_initial} ` : ''}
            {user.last_name}
          </p>
        </div>
        <span
          className={`inline-flex h-6 w-[52px] shrink-0 items-center justify-center rounded-full text-xs font-medium ${
            user.is_active ? 'bg-statusActiveBg text-statusActiveText' : 'bg-zebra text-body'
          }`}
        >
          {user.is_active ? 'Active' : 'Inactive'}
        </span>
      </div>

      <hr className="mt-6 border-t-[0.5px] border-border" />

      <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-7">
        <div>
          <p className="text-base text-body">Username</p>
          <p className="mt-3 text-base font-bold text-title">{user.username}</p>
        </div>
        <div>
          <p className="text-base text-body">Email</p>
          <p className="mt-3 break-words text-base font-bold text-title">{user.email}</p>
        </div>
        <div>
          <p className="text-base text-body">Role</p>
          <p className="mt-3 text-base font-bold text-title">{formatRole(user.role)}</p>
        </div>
        <div>
          <p className="text-base text-body">Last Login</p>
          <p className="mt-3 text-base font-bold tabular-nums text-title">
            {user.last_login_at ? new Date(user.last_login_at).toLocaleString() : '—'}
          </p>
        </div>
      </div>

      <div className="mt-7 space-y-4">
        <button
          onClick={onReset}
          className="h-[39px] w-full rounded-[7.5px] border border-primary bg-surface text-base font-semibold text-primary hover:bg-zebra"
        >
          Reset Password
        </button>
        <button
          onClick={onToggle}
          className={`h-[39px] w-full rounded-[7.5px] border bg-surface text-base font-semibold hover:bg-zebra ${
            user.is_active ? 'border-alert text-alert' : 'border-primary text-primary'
          }`}
        >
          {user.is_active ? 'Deactivate' : 'Activate'}
        </button>
      </div>
    </div>
  );
}