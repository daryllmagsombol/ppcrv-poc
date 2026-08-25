'use client';

import { useId, useState } from 'react';

interface PasswordFieldProps {
  label: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete?: string;
  required?: boolean;
  asterisk?: boolean;
  hint?: string;
  minLength?: number;
  autoFocus?: boolean;
  placeholder?: string;
  labelClassName?: string;
}

// 20×20 eye / eye-off glyphs (1.5px stroke) for the show/hide toggle.
function EyeToggleIcon({ open }: Readonly<{ open: boolean }>) {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {open ? (
        <>
          <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
          <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
          <line x1="1" y1="1" x2="23" y2="23" />
        </>
      ) : (
        <>
          <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
          <circle cx="12" cy="12" r="3" />
        </>
      )}
    </svg>
  );
}

export default function PasswordField({
  label,
  value,
  onChange,
  autoComplete,
  required = false,
  asterisk = false,
  hint,
  minLength,
  autoFocus,
  placeholder,
  labelClassName = 'block text-sm font-medium text-body',
}: Readonly<PasswordFieldProps>) {
  const [show, setShow] = useState(false);
  const id = useId();

  return (
    <div>
      <label htmlFor={id} className={labelClassName}>
        {label}
        {asterisk && <span className="text-alert"> *</span>}
      </label>
      <div className="relative mt-2">
        <input
          id={id}
          name={id}
          type={show ? 'text' : 'password'}
          autoComplete={autoComplete}
          required={required}
          minLength={minLength}
          autoFocus={autoFocus}
          placeholder={placeholder}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="block h-10 w-full rounded-input border-[0.5px] border-border bg-surface px-3 pr-10 text-sm text-fieldValue placeholder:text-body focus:border-primary focus:outline-none focus:ring-1 focus:ring-primary"
        />
        <button
          type="button"
          onClick={() => setShow((s) => !s)}
          aria-label={show ? 'Hide password' : 'Show password'}
          tabIndex={-1}
          className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-border hover:text-primary"
        >
          <EyeToggleIcon open={show} />
        </button>
      </div>
      {hint && <p className="mt-1 text-xs text-body">{hint}</p>}
    </div>
  );
}
