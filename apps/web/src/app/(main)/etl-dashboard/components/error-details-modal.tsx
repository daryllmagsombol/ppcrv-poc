'use client';

import { useEffect, useId } from 'react';

export default function ErrorDetailsModal({
  filename,
  parsedAt,
  errorMessage,
  onClose,
}: Readonly<{
  filename: string;
  parsedAt: string;
  errorMessage: string;
  onClose: () => void;
}>) {
  const titleId = useId();

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-lg rounded-card bg-surface p-6 shadow-card"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="text-lg font-bold text-title">
          Error details
        </h2>
        <p className="mt-1 text-sm text-body">
          {filename} — {new Date(parsedAt).toLocaleString()}
        </p>
        <pre className="mt-4 max-h-72 overflow-auto whitespace-pre-wrap rounded-input bg-statBg p-3 text-xs text-title">
          {errorMessage}
        </pre>
        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-input bg-primary px-4 py-2 text-sm font-semibold text-white hover:opacity-90"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
