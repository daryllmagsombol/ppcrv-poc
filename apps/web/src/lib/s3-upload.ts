import { ApiError } from './api';

export type UploadProgressHandler = (percent: number) => void;

/**
 * PUT a file straight to S3 with a presigned URL, reporting upload progress.
 * XHR (not fetch) is required for upload progress events.
 */
export function uploadFileToS3(
  url: string,
  file: File,
  onProgress: UploadProgressHandler,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', 'text/csv');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        onProgress(Math.round((e.loaded / e.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress(100);
        resolve();
      } else {
        reject(new ApiError(`Upload failed (HTTP ${xhr.status})`, xhr.status));
      }
    };
    xhr.onerror = () => reject(new ApiError('Upload failed (network error)', 0));
    xhr.send(file);
  });
}
