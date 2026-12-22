// multipart upload with progress (fetch has no upload progress events).
// Resolves with the parsed JSON body; rejects with ApiError like api.post.

import { ApiError, getCsrfToken, notifyUnauthorized } from '../api/client';

export interface UploadProgress {
  loaded: number;
  total: number;
  /** 0..1, or null when the total is unknown */
  fraction: number | null;
}

export function uploadWithProgress<T>(
  url: string,
  form: FormData,
  onProgress?: (p: UploadProgress) => void,
  signal?: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Accept', 'application/json');
    const token = getCsrfToken();
    if (token) xhr.setRequestHeader('X-CSRFToken', token);

    xhr.upload.onprogress = (e) => {
      onProgress?.({ loaded: e.loaded, total: e.total, fraction: e.lengthComputable ? e.loaded / e.total : null });
    };
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        data = xhr.responseText;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data as T);
      } else {
        const obj = (data && typeof data === 'object' ? data : {}) as { error?: string; errors?: Record<string, string[]> };
        if (xhr.status === 401) notifyUnauthorized();
        reject(new ApiError(xhr.status, obj.error || `Upload failed (${xhr.status})`, obj.errors || {}, data));
      }
    };
    xhr.onerror = () => reject(new ApiError(0, 'Network error during upload.'));
    xhr.onabort = () => reject(new ApiError(0, 'Upload canceled.'));
    if (signal) signal.addEventListener('abort', () => xhr.abort(), { once: true });
    xhr.send(form);
  });
}
