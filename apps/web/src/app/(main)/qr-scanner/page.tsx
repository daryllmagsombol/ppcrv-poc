'use client';

import { useState, useCallback, Suspense } from 'react';
import { useRouter } from 'next/navigation';
import { QRScanner } from '@/app/(main)/compare/components/qr-scanner';
import { CategoryProgress } from '@/app/(main)/compare/components/category-progress';
import { ScannedQrDataView } from '@/components/scanned-qr-data-view';
import {
  classifyQr,
  isScanComplete,
  KNOWN_CATEGORIES,
} from '@/app/(main)/compare/components/qr-scanner/classify';
import { useKeyboardWedgeScanner } from '@/app/(main)/compare/components/qr-scanner/use-keyboard-wedge';

function getApiUrl(): string {
  return (process.env.NEXT_PUBLIC_API_URL || '') + '/api';
}
const API_URL = getApiUrl();

type Stage = 'idle' | 'scanning' | 'parsing' | 'done' | 'uploaded' | 'error';

interface ParseResult {
  precinct_id: string;
  region?: string;
  province?: string;
  municipality?: string;
  barangay?: string;
  pollplace?: string;
  qr_parsed: any[];
  qr_metadata?: any;
  warning?: string;
}

export default function QrScannerPage() {
  return (
    <Suspense>
      <QrScannerPageInner />
    </Suspense>
  );
}

function QrScannerPageInner() {
  const router = useRouter();
  const [stage, setStage] = useState<Stage>('idle');
  const [qrData, setQrData] = useState<Map<string, string>>(new Map());
  const [allScanned, setAllScanned] = useState(false);
  const [parsed, setParsed] = useState<ParseResult | null>(null);
  const [error, setError] = useState<string>('');
  const [pendingText, setPendingText] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<{ validation_status: string; scan_count: number } | null>(null);

  const triggerParse = useCallback(async (captured: Map<string, string>) => {
    setStage('parsing');
    setError('');
    try {
      const values = Array.from(captured.values());
      const res = await fetch(`${API_URL}/scan/parse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          precinct_id: 'auto-detect',
          qr_raw_1: values[0] || '',
          qr_raw_2: values[1] || '',
          qr_raw_3: values[2] || '',
        }),
      });
      if (!res.ok) throw new Error('Failed to parse QR data');
      const data = await res.json();
      setParsed(data);
      setStage('done');
    } catch (err: any) {
      setError(err.message || 'Failed to parse QR data');
      setStage('error');
    }
  }, []);

  const handleScanResult = useCallback(
    (decodedText: string) => {
      setPendingText(decodedText);
    },
    [],
  );

  // Physical HID keyboard-wedge scanner — feeds the same flow as the camera.
  useKeyboardWedgeScanner({
    enabled: stage === 'scanning' && !pendingText,
    onScan: handleScanResult,
  });

  const handleConfirmAndNext = useCallback(() => {
    if (!pendingText) return;

    const cat = classifyQr(pendingText);
    if (cat) {
      if (qrData.has(cat)) return;
      const updated = new Map(qrData);
      updated.set(cat, pendingText);
      setQrData(updated);

      const capturedCats = new Set([
        ...Array.from(qrData.keys()).filter(k => KNOWN_CATEGORIES.includes(k)),
        cat,
      ]);
      if (isScanComplete(capturedCats)) {
        setAllScanned(true);
      }
    } else {
      const updated = new Map(qrData);
      updated.set(`Unknown-${Date.now()}`, pendingText);
      setQrData(updated);
    }
    setPendingText(null);
  }, [pendingText, qrData]);

  /** User wants to re-scan the current slot */
  const handleReject = useCallback(() => {
    setPendingText(null);
  }, []);

  /** Called via the "Show Scanned Data" button */
  const handleDoneScanning = useCallback(() => {
    triggerParse(qrData);
  }, [qrData, triggerParse]);

  const handleUpload = useCallback(async () => {
    if (!parsed) return;
    setIsUploading(true);
    try {
      const values = Array.from(qrData.values());
      const res = await fetch(`${API_URL}/scan/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          precinct_id: parsed.precinct_id,
          qr_raw_1: values[0] || '',
          qr_raw_2: values[1] || '',
          qr_raw_3: values[2] || '',
          qr_parsed: parsed.qr_parsed,
          db_results: [],
          has_discrepancy: false,
          discrepancy_details: [],
          scanned_by: 'Volunteer',
        }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.message || 'Upload failed');
      }
      const data = await res.json();
      setUploadStatus({ validation_status: data.validation_status, scan_count: data.scan_count });
      setIsUploading(false);
      setStage('uploaded');
    } catch (err: any) {
      setIsUploading(false);
      setError(err.message || 'Upload failed');
      setStage('error');
    }
  }, [parsed, qrData]);

  const handleReset = useCallback(() => {
    setStage('idle');
    setQrData(new Map());
    setAllScanned(false);
    setParsed(null);
    setError('');
    setPendingText(null);
    setIsUploading(false);
    setUploadStatus(null);
  }, []);

  const handleScannerError = useCallback((err: string) => {
    setError(err);
    setStage('error');
  }, []);

  const capturedCategories = new Set(
    Array.from(qrData.keys()).filter(k => KNOWN_CATEGORIES.includes(k))
  );
  const hasAnyQr = qrData.size > 0;
  const isComplete = allScanned || isScanComplete(capturedCategories);

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 md:px-32 lg:max-w-7xl lg:px-10 xl:px-16">
      <h1 className="mb-8 text-4xl font-extrabold text-primary">
        Scan Election Returns
      </h1>

      {stage === 'idle' && (
        <div className="flex flex-col items-center gap-6 py-12">
          <p className="max-w-md text-center text-lg text-body">
            Scan QR codes from the VCM election-return receipts to capture
            the printed results. No comparison against official data is
            performed.
          </p>
          <button
            onClick={() => setStage('scanning')}
            className="rounded-card bg-primary border-2 border-primary px-8 py-3 text-xs font-semibold text-white transition hover:opacity-90"
          >
            Start Scanning
          </button>
        </div>
      )}

      {stage === 'scanning' && (
        <div className="flex flex-col items-center gap-4 py-4">
          <CategoryProgress
            captured={capturedCategories}
            totalCount={qrData.size}
          />

          <QRScanner
            onScan={handleScanResult}
            onError={handleScannerError}
            scanning={stage === 'scanning'}
            detectedText={pendingText ?? undefined}
            onConfirm={handleConfirmAndNext}
            onReject={handleReject}
            confirmLabel={isComplete ? 'Confirm — Done Scanning' : 'Confirm'}
            showBack={false}
          />

          {hasAnyQr && (
            <button
              onClick={handleDoneScanning}
              className="rounded-card bg-primary border-2 border-primary px-8 py-3 text-xs font-semibold text-white transition hover:opacity-90"
            >
              Show Scanned Data
            </button>
          )}

          {isComplete && hasAnyQr && (
            <button
              onClick={handleReset}
              className="inline-flex min-h-[40px] items-center text-sm text-body underline hover:text-title"
            >
              Start Over
            </button>
          )}
        </div>
      )}

      {stage === 'parsing' && (
        <output className="flex flex-col items-center gap-4 py-12">
          <div className="h-10 w-10 animate-spin rounded-full border-4 border-border border-t-primary" />
          <p className="text-body">
            Parsing scanned QR data...
          </p>
        </output>
      )}

      {stage === 'error' && (
        <div
          role="alert"
          className="flex flex-col items-center gap-4 rounded-card border border-red-200 bg-red-50 p-4 sm:p-8"
        >
          <p className="text-center text-red-700">{error}</p>
          {error.toLowerCase().includes('permission') && (
            <div className="max-w-sm text-left text-sm text-red-600">
              <p className="mb-2 font-medium">To fix this:</p>
              <ol className="list-decimal space-y-1 pl-5">
                <li>
                  <strong>iPhone/iPad:</strong> Go to{' '}
                  <em>Settings → Safari → Camera</em> and make sure it&apos;s
                  set to &quot;Allow&quot;
                </li>
                <li>
                  <strong>Android Chrome:</strong> Tap the lock icon in the URL
                  bar → Site Settings → Camera → Allow
                </li>
                <li>
                  <strong>Desktop:</strong> Click the camera icon in the URL bar
                  and grant permission
                </li>
                <li>After changing permissions, refresh the page</li>
              </ol>
            </div>
          )}
          {error.toLowerCase().includes('https') && (
            <div className="max-w-sm text-left text-sm text-red-600">
              <p className="mb-2 font-medium">To fix this:</p>
              <ol className="list-decimal space-y-1 pl-5">
                <li>
                  Make sure the URL starts with <strong>https://</strong>
                </li>
                <li>
                  If you&apos;re testing locally, use{' '}
                  <strong>https://localhost</strong> or{' '}
                  <strong>http://localhost</strong> (local host is treated as
                  secure)
                </li>
              </ol>
            </div>
          )}
          <div className="flex gap-4">
            <button
              onClick={handleReset}
              className="min-h-[40px] rounded-card bg-primary border-2 border-primary px-6 py-2 text-xs font-semibold text-white transition hover:opacity-90"
            >
              Try Again
            </button>
          </div>
        </div>
      )}

      {/* Done stage — shows ScannedQrDataView */}
      {stage === 'done' && parsed && (
        <>
          <ScannedQrDataView
            precinct_id={parsed.precinct_id}
            region={parsed.region}
            province={parsed.province}
            municipality={parsed.municipality}
            barangay={parsed.barangay}
            pollplace={parsed.pollplace}
            qr_parsed={parsed.qr_parsed}
            qr_metadata={parsed.qr_metadata}
            warning={parsed.warning}
            onUpload={handleUpload}
            uploading={isUploading}
          />
          <div className="mt-8 flex flex-col items-center gap-3">
            <button
              onClick={() => router.push('/validate')}
              className="inline-flex min-h-[40px] items-center text-sm font-semibold text-primary underline hover:opacity-70"
            >
              ← Back to Precinct Validation
            </button>
            <button
              onClick={handleReset}
              className="inline-flex min-h-[40px] items-center text-sm text-body underline hover:text-title"
            >
              Scan another receipt
            </button>
          </div>
        </>
      )}

      {/* Uploaded confirmation */}
      {stage === 'uploaded' && parsed && uploadStatus && (
        <>
          <output className="flex flex-col items-center gap-4 rounded-card border border-green-200 bg-green-50 p-4 sm:p-8">
            <p className="text-lg font-semibold text-green-700">
              ✓ Scan record uploaded successfully
            </p>
            <p className="text-sm text-green-600">
              Precinct {parsed.precinct_id} — scanned election returns saved
            </p>
            {uploadStatus.validation_status === 'Partial' && (
              <p className="text-sm font-medium text-amber-700">
                1 of 2 scans recorded. A second volunteer must scan this precinct.
              </p>
            )}
            {uploadStatus.validation_status === 'Yes' && (
              <p className="text-sm font-medium text-green-700">
                Both scans recorded — validation complete.
              </p>
            )}
          </output>
          <div className="mt-8 flex flex-col items-center gap-3">
            <button
              onClick={() => router.push('/validate')}
              className="inline-flex min-h-[40px] items-center text-sm font-semibold text-primary underline hover:opacity-70"
            >
              ← Back to Precinct Validation
            </button>
            <button
              onClick={handleReset}
              className="inline-flex min-h-[40px] items-center text-sm text-body underline hover:text-title"
            >
              Scan another receipt
            </button>
          </div>
        </>
      )}
    </div>
  );
}
