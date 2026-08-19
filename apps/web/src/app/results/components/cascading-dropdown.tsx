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

  // Design: placeholder is Regular 14 body, selected value is Medium 14 fieldValue.
  const hasValue = typeof selectProps.value === 'string' && selectProps.value !== '';

  return (
    <div>
      {/* Design: label SemiBold 16/14, muted body color, title case */}
      <label htmlFor={fieldId} className="mb-2 block text-sm font-semibold text-body">
        {label}
      </label>
      {/* Design: select h-40px, radius 6, 0.5px border-border, custom chevron on the right */}
      <div className="relative">
        <select
          id={fieldId}
          className={`h-10 w-full appearance-none rounded-input border border-border/80 bg-surface py-0 pl-3 pr-9 text-sm disabled:opacity-50 ${hasValue ? 'font-medium text-fieldValue' : 'font-normal text-body'}`}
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
        {/* Design: arrow-down chevron 14×14, muted body color */}
        <svg
          className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-body"
          viewBox="0 0 14 14"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="m3 5.5 4 4 4-4"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    </div>
  );
}
