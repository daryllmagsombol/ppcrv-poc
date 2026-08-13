'use client';

import { SelectHTMLAttributes, useId } from 'react';

interface Option {
  value: string;
  label: string;
}

interface CascadingDropdownProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  options: Option[];
  loading?: boolean;
  placeholder?: string;
}

export function CascadingDropdown({
  label,
  options,
  loading = false,
  placeholder = `Select ${label}`,
  disabled,
  ...selectProps
}: Readonly<CascadingDropdownProps>) {
  // Unique id so the label's htmlFor matches the select (AGENTS.md).
  // Always call useId (Hooks rules) — a consumer-supplied id wins.
  const generatedId = useId();
  const fieldId = selectProps.id ?? generatedId;

  return (
    <div className="pb-3">
      {/* §3.3 type/label — Medium 14, muted body color */}
      <label htmlFor={fieldId} className="mb-2 block text-sm font-medium text-body">
        {label}
      </label>
      {/* §5.3 select: white, radius 6, border-border ~80%, height 40 */}
      <select
        id={fieldId}
        className="h-10 w-full rounded-input border border-border/80 bg-surface px-3 text-sm text-fieldValue disabled:opacity-50"
        disabled={disabled || loading}
        {...selectProps}
      >
        <option value="">
          {loading ? 'Loading...' : placeholder}
        </option>
        {options.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
}
