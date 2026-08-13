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

const EMPTY_FORM: CreateUserPayload = {
  username: '',
  email: '',
  first_name: '',
  last_name: '',
  middle_initial: '',
  password: '',
  role: WebUserRole.VOLUNTEER,
};

export default function UserManagementPage() {
  const [me, setMe] = useState<SafeUser | null>(null);
  const [rows, setRows] = useState<UserRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [limit] = useState(50);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  const [form, setForm] = useState<CreateUserPayload>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  const [formOk, setFormOk] = useState<string | null>(null);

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
    setFormBusy(true);
    try {
      const payload: CreateUserPayload = {
        ...form,
        middle_initial: form.middle_initial?.trim() || undefined,
      };
      await createUser(payload);
      setFormOk(`Created user “${payload.username}”.`);
      setForm(EMPTY_FORM);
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

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 md:px-32">
      <header className="mb-6">
        <h1 className="text-4xl font-extrabold text-primary">User Management</h1>
        <p className="mt-1 text-sm text-body">
          Add volunteers, reset forgotten passwords, and activate or deactivate accounts.
          {me && (
            <>
              {' '}Signed in as <strong>{me.username}</strong> ({me.role}).
            </>
          )}
        </p>
      </header>

      {/* Add volunteer card */}
      <section className="mb-8 rounded-card border border-border bg-surface p-4 shadow-card sm:p-6">
        <h2 className="text-2xl font-bold text-primary">Add User</h2>
        <form onSubmit={onAdd} className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field
            label="Username"
            value={form.username}
            onChange={(v) => setForm({ ...form, username: v })}
            required
            hint="3–50 chars; letters, numbers, ., _, or -"
          />
          <Field
            label="Email"
            type="email"
            value={form.email}
            onChange={(v) => setForm({ ...form, email: v })}
            required
          />
          <Field
            label="First Name"
            value={form.first_name}
            onChange={(v) => setForm({ ...form, first_name: v })}
            required
          />
          <Field
            label="Last Name"
            value={form.last_name}
            onChange={(v) => setForm({ ...form, last_name: v })}
            required
          />
          <Field
            label="Middle Initial"
            value={form.middle_initial ?? ''}
            onChange={(v) => setForm({ ...form, middle_initial: v })}
            hint="Optional"
          />
          <div>
            <label htmlFor={roleSelectId} className="block text-sm font-medium text-body">Role</label>
            <select
              id={roleSelectId}
              value={form.role}
              onChange={(e) =>
                setForm({ ...form, role: e.target.value as WebUserRole })
              }
              className="mt-1 block h-10 w-full rounded-input border border-border/80 bg-surface px-3 text-sm text-fieldValue focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
            >
              <option value={WebUserRole.VOLUNTEER}>Volunteer</option>
              <option value={WebUserRole.ADMIN}>Admin</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <PasswordField
              label="Initial Password"
              value={form.password}
              onChange={(v) => setForm({ ...form, password: v })}
              required
              hint="At least 12 characters. Give to the user out-of-band."
              minLength={12}
            />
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
              className="min-h-[40px] rounded-card border-2 border-primary bg-primary px-4 py-2 text-xs font-semibold text-surface hover:opacity-90 disabled:opacity-60"
            >
              {formBusy ? 'Creating…' : 'Create User'}
            </button>
          </div>
        </form>
      </section>

      {/* Users table */}
      <section className="overflow-hidden rounded-card border border-border bg-surface shadow-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-divider px-4 py-4 sm:px-6">
          <h2 className="text-2xl font-bold text-primary">
            Registered Users
          </h2>
          <span className="text-sm text-body">
            {loading ? 'Loading…' : `${rows.length} of ${total} shown`}
          </span>
        </div>

        {listError && (
          <p className="px-4 py-3 text-sm text-chart-2">{listError}</p>
        )}

        <div className="overflow-x-auto">
          <table className="w-full min-w-[1000px] text-sm">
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
                <tr key={u.id} className={rowClass(u)}>
                  <td className="px-6 py-6 text-base font-semibold text-title">
                    {u.first_name} {u.middle_initial ? `${u.middle_initial} ` : ''}{u.last_name}
                  </td>
                  <td className="px-6 py-6 font-mono text-base text-body">{u.username}</td>
                  <td className="px-6 py-6 text-base text-body">{u.email}</td>
                  <td className="px-6 py-6">
                    <Badge tone={u.role === WebUserRole.ADMIN ? 'admin' : 'volunteer'}>
                      {u.role}
                    </Badge>
                  </td>
                  <td className="px-6 py-6">
                    <Badge tone={u.is_active ? 'active' : 'inactive'}>
                      {u.is_active ? 'Active' : 'Inactive'}
                    </Badge>
                  </td>
                  <td className="px-6 py-6 text-base tabular-nums text-body">
                    {u.last_login_at
                      ? new Date(u.last_login_at).toLocaleString()
                      : '—'}
                  </td>
                  <td className="px-6 py-6 space-x-2 whitespace-nowrap">
                    <button
                      onClick={() => onToggleStatus(u)}
                      className="min-h-[40px] rounded-input border border-border bg-surface px-2 py-1 text-xs font-semibold text-primary hover:bg-zebra"
                    >
                      {u.is_active ? 'Deactivate' : 'Activate'}
                    </button>
                    <button
                      onClick={() => {
                        setResetTarget(u);
                        setNewPassword('');
                        setResetError(null);
                      }}
                      className="min-h-[40px] rounded-input border border-border bg-surface px-2 py-1 text-xs font-semibold text-primary hover:bg-zebra"
                    >
                      Reset Password
                    </button>
                  </td>
                </tr>
              ))}
              {!loading && rows.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-6 py-6 text-center text-base text-body">
                    No users found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {total > limit && (
          <div className="flex items-center justify-between border-t border-divider px-4 py-4 text-sm sm:px-6">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1}
              className="min-h-[40px] rounded-input border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-primary hover:bg-zebra disabled:opacity-50"
            >
              Previous
            </button>
            <span className="text-sm text-body">Page {page}</span>
            <button
              onClick={() => setPage((p) => p + 1)}
              disabled={rows.length < limit}
              className="min-h-[40px] rounded-input border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-primary hover:bg-zebra disabled:opacity-50"
            >
              Next
            </button>
          </div>
        )}
      </section>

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

// §5.4 rows: alternating surface/zebra with a divider bottom; inactive
// accounts are de-emphasized (zebra bg + muted text).
function rowClass(u: UserRow): string {
  if (!u.is_active) return 'border-b border-divider bg-zebra text-body';
  return 'border-b border-divider even:bg-zebra hover:bg-zebra';
}

function Field({
  label,
  value,
  onChange,
  type = 'text',
  required = false,
  hint,
}: Readonly<{
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  required?: boolean;
  hint?: string;
}>) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-body">
        {label}
        {required && <span className="text-chart-2"> *</span>}
      </label>
      <input
        id={id}
        type={type}
        value={value}
        required={required}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 block h-10 w-full rounded-input border border-border/80 bg-surface px-3 text-sm text-fieldValue focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
      />
      {hint && <p className="mt-1 text-xs text-body">{hint}</p>}
    </div>
  );
}

function Badge({
  tone,
  children,
}: Readonly<{
  tone: 'admin' | 'volunteer' | 'active' | 'inactive';
  children: React.ReactNode;
}>) {
  const map: Record<string, string> = {
    admin: 'bg-primary/10 text-primary',
    volunteer: 'bg-zebra text-body',
    active: 'bg-chart-1/10 text-chart-1',
    inactive: 'bg-zebra text-body',
  };
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${map[tone]}`}>
      {children}
    </span>
  );
}