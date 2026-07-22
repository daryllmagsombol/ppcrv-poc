'use client';

import { useState, useEffect, useCallback, FormEvent } from 'react';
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

  async function onAdd(e: FormEvent) {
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
      !window.confirm(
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
      window.alert(e instanceof ApiError ? e.message : 'Update failed.');
    }
  }

  async function onResetPassword(e: FormEvent) {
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
      window.alert('Password reset. The user will need to log in again.');
      await loadUsers();
    } catch (e: any) {
      setResetError(e instanceof ApiError ? e.message : 'Reset failed.');
    } finally {
      setResetBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-7xl px-4 py-8">
      <header className="mb-6">
        <h1 className="font-serif text-2xl font-bold text-[#1B3A5C]">User Management</h1>
        <p className="mt-1 text-sm text-gray-600">
          Add volunteers, reset forgotten passwords, and activate or deactivate accounts.
          {me && (
            <>
              {' '}Signed in as <strong>{me.username}</strong> ({me.role}).
            </>
          )}
        </p>
      </header>

      {/* Add volunteer card */}
      <section className="mb-8 rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
        <h2 className="font-serif text-lg font-semibold text-[#1B3A5C]">Add User</h2>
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
            <label className="block text-sm font-medium text-gray-700">Role</label>
            <select
              value={form.role}
              onChange={(e) =>
                setForm({ ...form, role: e.target.value as WebUserRole })
              }
              className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-[#1B3A5C] focus:outline-none"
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
            <p className="sm:col-span-2 rounded-md bg-[#C41E3A]/10 px-3 py-2 text-sm text-[#C41E3A]">
              {formError}
            </p>
          )}
          {formOk && (
            <p className="sm:col-span-2 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-700">
              {formOk}
            </p>
          )}

          <div className="sm:col-span-2">
            <button
              type="submit"
              disabled={formBusy}
              className="rounded-md bg-[#1B3A5C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#16315A] disabled:opacity-60"
            >
              {formBusy ? 'Creating…' : 'Create User'}
            </button>
          </div>
        </form>
      </section>

      {/* Users table */}
      <section className="rounded-lg border border-gray-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-gray-200 px-4 py-3">
          <h2 className="font-serif text-lg font-semibold text-[#1B3A5C]">
            Registered Users
          </h2>
          <span className="text-sm text-gray-500">
            {loading ? 'Loading…' : `${rows.length} of ${total} shown`}
          </span>
        </div>

        {listError && (
          <p className="px-4 py-3 text-sm text-[#C41E3A]">{listError}</p>
        )}

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50 text-left text-xs uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-4 py-2 font-semibold">Name</th>
                <th className="px-4 py-2 font-semibold">Username</th>
                <th className="px-4 py-2 font-semibold">Email</th>
                <th className="px-4 py-2 font-semibold">Role</th>
                <th className="px-4 py-2 font-semibold">Status</th>
                <th className="px-4 py-2 font-semibold">Last Login</th>
                <th className="px-4 py-2 font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((u) => (
                <tr key={u.id} className={u.is_active ? '' : 'bg-gray-50 text-gray-400'}>
                  <td className="px-4 py-2">
                    {u.first_name} {u.middle_initial ? `${u.middle_initial} ` : ''}{u.last_name}
                  </td>
                  <td className="px-4 py-2 font-mono">{u.username}</td>
                  <td className="px-4 py-2">{u.email}</td>
                  <td className="px-4 py-2">
                    <Badge tone={u.role === WebUserRole.ADMIN ? 'admin' : 'volunteer'}>
                      {u.role}
                    </Badge>
                  </td>
                  <td className="px-4 py-2">
                    <Badge tone={u.is_active ? 'active' : 'inactive'}>
                      {u.is_active ? 'Active' : 'Inactive'}
                    </Badge>
                  </td>
                  <td className="px-4 py-2">
                    {u.last_login_at
                      ? new Date(u.last_login_at).toLocaleString()
                      : '—'}
                  </td>
                  <td className="px-4 py-2 space-x-2 whitespace-nowrap">
                    <button
                      onClick={() => onToggleStatus(u)}
                      className="rounded border border-gray-300 px-2 py-1 text-xs hover:bg-gray-100"
                    >
                      {u.is_active ? 'Deactivate' : 'Activate'}
                    </button>
                    <button
                      onClick={() => {
                        setResetTarget(u);
                        setNewPassword('');
                        setResetError(null);
                      }}
                      className="rounded border border-gray-300 px-2 py-1 text-xs hover:bg-gray-100"
                    >
                      Reset Password
                    </button>
                  </td>
                </tr>
              ))}
              {!loading && rows.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-gray-500">
                    No users found.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {total > limit && (
          <div className="flex items-center justify-between border-t border-gray-200 px-4 py-3 text-sm">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1}
              className="rounded border border-gray-300 px-3 py-1 disabled:opacity-50"
            >
              Previous
            </button>
            <span>Page {page}</span>
            <button
              onClick={() => setPage((p) => p + 1)}
              disabled={rows.length < limit}
              className="rounded border border-gray-300 px-3 py-1 disabled:opacity-50"
            >
              Next
            </button>
          </div>
        )}
      </section>

      {/* Reset-password modal */}
      {resetTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4">
          <div className="w-full max-w-md rounded-lg bg-white p-6 shadow-xl">
            <h3 className="font-serif text-lg font-semibold text-[#1B3A5C]">
              Reset password for {resetTarget.username}
            </h3>
            <p className="mt-1 text-sm text-gray-600">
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
                <p className="rounded-md bg-[#C41E3A]/10 px-3 py-2 text-sm text-[#C41E3A]">
                  {resetError}
                </p>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setResetTarget(null)}
                  className="rounded border border-gray-300 px-3 py-1.5 text-sm hover:bg-gray-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={resetBusy}
                  className="rounded bg-[#1B3A5C] px-3 py-1.5 text-sm font-semibold text-white hover:bg-[#16315A] disabled:opacity-60"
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

function Field({
  label,
  value,
  onChange,
  type = 'text',
  required = false,
  hint,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  required?: boolean;
  hint?: string;
}) {
  return (
    <div>
      <label className="block text-sm font-medium text-gray-700">
        {label}
        {required && <span className="text-[#C41E3A]"> *</span>}
      </label>
      <input
        type={type}
        value={value}
        required={required}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-[#1B3A5C] focus:outline-none focus:ring-1 focus:ring-[#1B3A5C]"
      />
      {hint && <p className="mt-1 text-xs text-gray-500">{hint}</p>}
    </div>
  );
}

function Badge({
  tone,
  children,
}: {
  tone: 'admin' | 'volunteer' | 'active' | 'inactive';
  children: React.ReactNode;
}) {
  const map: Record<string, string> = {
    admin: 'bg-[#1B3A5C]/10 text-[#1B3A5C]',
    volunteer: 'bg-emerald-50 text-emerald-700',
    active: 'bg-emerald-50 text-emerald-700',
    inactive: 'bg-[#C41E3A]/10 text-[#C41E3A]',
  };
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${map[tone]}`}>
      {children}
    </span>
  );
}