// Minimal fetch wrapper for the Django JSON API: session cookie auth, CSRF
// header on unsafe methods, JSON or multipart bodies, typed errors.

export class ApiError extends Error {
  status: number;
  errors: Record<string, string[]>;
  data: unknown;

  constructor(status: number, message: string, errors: Record<string, string[]> = {}, data: unknown = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.errors = errors;
    this.data = data;
  }

  /** Every message in `errors`, for where there are no fields to show them under. */
  get allMessages(): string[] {
    const out = Object.values(this.errors).flat();
    return out.length ? out : [this.message];
  }
}

/** For `.catch` on a deletion: what was already gone counts as deleted. */
export function ignoreGone(err: unknown): void {
  if (!(err instanceof ApiError && err.status === 404)) throw err;
}

export function getCookie(name: string): string | null {
  for (const part of document.cookie ? document.cookie.split(';') : []) {
    const c = part.trim();
    if (c.startsWith(name + '=')) return decodeURIComponent(c.substring(name.length + 1));
  }
  return null;
}

/** The CSRF token Django expects in X-CSRFToken. Production names the
 *  cookie __Host-csrftoken (see settings.py); DEBUG keeps csrftoken. */
export function getCsrfToken(): string | null {
  return getCookie('__Host-csrftoken') ?? getCookie('csrftoken');
}

type Body = FormData | object | undefined;

// Listeners told when any request comes back 401 (session expired).
const unauthorizedListeners = new Set<() => void>();
export function onUnauthorized(fn: () => void): () => void {
  unauthorizedListeners.add(fn);
  return () => unauthorizedListeners.delete(fn);
}

export function notifyUnauthorized(): void {
  unauthorizedListeners.forEach((fn) => fn());
}

export interface RequestOptions {
  signal?: AbortSignal;
  /** Send with keepalive so the request survives page unload. */
  keepalive?: boolean;
  /** Don't notify onUnauthorized listeners on 401 (e.g. the session probe). */
  quiet401?: boolean;
}

export async function request<T>(method: string, url: string, body?: Body, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  let payload: BodyInit | undefined;
  if (body instanceof FormData) {
    payload = body;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  if (method !== 'GET' && method !== 'HEAD') {
    const token = getCsrfToken();
    if (token) headers['X-CSRFToken'] = token;
  }

  const res = await fetch(url, {
    method,
    headers,
    body: payload,
    credentials: 'same-origin',
    signal: opts.signal,
    keepalive: opts.keepalive,
  });

  let data: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!res.ok) {
    if (res.status === 401 && !opts.quiet401) notifyUnauthorized();
    const obj = (data && typeof data === 'object' ? data : {}) as { error?: string; message?: string; errors?: Record<string, string[]> };
    const message = obj.error || obj.message || `Request failed (${res.status})`;
    throw new ApiError(res.status, message, obj.errors || {}, data);
  }
  return data as T;
}

export const api = {
  get: <T>(url: string, opts?: RequestOptions) => request<T>('GET', url, undefined, opts),
  post: <T>(url: string, body?: Body, opts?: RequestOptions) => request<T>('POST', url, body, opts),
  put: <T>(url: string, body: Body, opts?: RequestOptions) => request<T>('PUT', url, body, opts),
  patch: <T>(url: string, body: Body, opts?: RequestOptions) => request<T>('PATCH', url, body, opts),
  del: <T>(url: string, opts?: RequestOptions) => request<T>('DELETE', url, undefined, opts),
};

/** Build a query string from defined, non-empty params. */
export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}
