'use client';

import { useId, useState } from 'react';

interface PasswordFieldProps {
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete?: string;
  required?: boolean;
  hint?: string;
  minLength?: number;
  autoFocus?: boolean;
}

export default function PasswordField({
  label,
  value,
  onChange,
  autoComplete,
  required = false,
  hint,
  minLength,
  autoFocus,
}: Readonly<PasswordFieldProps>) {
  const [show, setShow] = useState(false);
  const id = useId();

  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-body">
        {label}
        {required && <span className="text-chart-2"> *</span>}
      </label>
      <div className="relative mt-1">
        <input
          id={id}
          name={id}
          type={show ? 'text' : 'password'}
          autoComplete={autoComplete}
          required={required}
          minLength={minLength}
          autoFocus={autoFocus}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="block h-10 w-full rounded-input border border-border/80 bg-surface px-3 pr-10 text-sm text-fieldValue focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
        />
        <button
          type="button"
          onClick={() => setShow((s) => !s)}
          aria-label={show ? 'Hide password' : 'Show password'}
          tabIndex={-1}
          className="absolute inset-y-0 right-0 flex items-center px-3 text-xs font-medium text-body hover:text-primary"
        >
          {show ? 'Hide' : 'Show'}
        </button>
      </div>
      {hint && <p className="mt-1 text-xs text-body">{hint}</p>}
    </div>
  );
}