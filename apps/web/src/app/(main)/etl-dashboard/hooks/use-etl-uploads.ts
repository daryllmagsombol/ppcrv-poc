'use client';

import { useCallback, useRef, useState } from 'react';
import {
  ApiError,
  getEtlUploadUrl,
  type EtlUploadFile,
  type EtlUploadTarget,
} from '@/lib/api';
import { uploadFileToS3 } from '@/lib/s3-upload';

export interface UploadFieldSpec {
  file: EtlUploadFile;
  label: string;
  required: boolean;
  hint?: string;
  /** Per-field override for the presign target; defaults to the card target. */
  target?: EtlUploadTarget;
}

export interface UploadEntryState {
  fileName: string;
  progress: number;
  done: boolean;
  error: string | null;
}

interface FilesLike {
  [field: string]: File | null;
}

export function useEtlUploads(
  target: EtlUploadTarget,
  specs: readonly UploadFieldSpec[],
) {
  const [files, setFiles] = useState<FilesLike>({});
  const [entries, setEntries] = useState<Record<string, UploadEntryState>>({});
  const [uploading, setUploading] = useState(false);
  const [uploadsDone, setUploadsDone] = useState(false);
  const runIdRef = useRef(0);

  const allRequiredSelected = specs
    .filter((s) => s.required)
    .every((s) => files[s.file] !== null && files[s.file] !== undefined);

  const hasAnyFileSelected = specs.some(
    (s) => files[s.file] !== null && files[s.file] !== undefined,
  );

  const setFile = useCallback((field: EtlUploadFile, file: File | null) => {
    setFiles((prev) => ({ ...prev, [field]: file }));
    setUploadsDone(false);
    setEntries((prev) => ({
      ...prev,
      [field]: file
        ? { fileName: file.name, progress: 0, done: false, error: null }
        : { fileName: '', progress: 0, done: false, error: null },
    }));
  }, []);

  const uploadAll = useCallback(async () => {
    const runId = ++runIdRef.current;
    setUploading(true);
    setUploadsDone(false);
    let allOk = true;
    for (const spec of specs) {
      const file = files[spec.file];
      if (!file) continue;
      setEntries((prev) => ({
        ...prev,
        [spec.file]: { fileName: file.name, progress: 0, done: false, error: null },
      }));
      try {
        const { url } = await getEtlUploadUrl(spec.file, spec.target ?? target);
        if (runIdRef.current !== runId) return;
        await uploadFileToS3(url, file, (pct) => {
          setEntries((prev) => ({
            ...prev,
            [spec.file]: { fileName: file.name, progress: pct, done: false, error: null },
          }));
        });
      } catch (e: unknown) {
        allOk = false;
        const message = e instanceof ApiError ? e.message : 'Upload failed.';
        setEntries((prev) => ({
          ...prev,
          [spec.file]: { fileName: file.name, progress: 0, done: false, error: message },
        }));
      }
    }
    if (runIdRef.current !== runId) return;
    setUploading(false);
    setUploadsDone(allOk);
  }, [files, specs, target]);

  return {
    specs,
    files,
    setFile,
    entries,
    uploading,
    uploadsDone,
    allRequiredSelected,
    hasAnyFileSelected,
    uploadAll,
  };
}

export type UseEtlUploadsReturn = ReturnType<typeof useEtlUploads>;
