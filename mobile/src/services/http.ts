import { API_BASE_URL, REQUEST_TIMEOUT_MS } from '@/config';

// What went wrong, in terms the screens can explain to a user.
export type ApiErrorKind =
  | 'network' // no internet / server unreachable
  | 'timeout' // server did not answer in time
  | 'server' // server answered with an error (5xx) or unreadable data
  | 'client'; // server rejected the request (4xx)

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status?: number;
  // The server's machine-readable reason, for example "SLOT_TAKEN".
  readonly code?: string;
  readonly retryAfterSeconds?: number;

  constructor(
    kind: ApiErrorKind,
    message: string,
    status?: number,
    details: { code?: string; retryAfterSeconds?: number } = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
    this.code = details.code;
    this.retryAfterSeconds = details.retryAfterSeconds;
  }

  // Worth one automatic retry? Timeouts are not retried: the user can tap "Try again".
  get retryable() {
    return this.kind === 'network' || this.kind === 'server';
  }
}

// Writes are never retried automatically: a repeat could book twice.
type Headers = Record<string, string>;

async function request<T>(method: 'GET' | 'POST' | 'PUT', path: string, payload?: object, extra?: Headers): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers: { Accept: 'application/json', ...(payload ? { 'Content-Type': 'application/json' } : {}), ...extra },
      body: payload ? JSON.stringify(payload) : undefined,
      signal: controller.signal,
    });

    if (!response.ok) {
      const body = await response.json().catch(() => null);
      const message = (body && (body.message || body.error)) || `Request failed (${response.status})`;
      throw new ApiError(response.status >= 500 ? 'server' : 'client', String(message), response.status, {
        code: typeof body?.code === 'string' ? body.code : undefined,
        retryAfterSeconds: typeof body?.retryAfterSeconds === 'number' ? body.retryAfterSeconds : undefined,
      });
    }

    try {
      return (await response.json()) as T;
    } catch {
      throw new ApiError('server', 'The server sent a response we could not read.', response.status);
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (controller.signal.aborted) throw new ApiError('timeout', 'The server took too long to respond.');
    throw new ApiError('network', 'Could not reach the server.');
  } finally {
    clearTimeout(timer);
  }
}

export const apiGet = <T>(path: string, headers?: Headers) => request<T>('GET', path, undefined, headers);
export const apiPost = <T>(path: string, payload: object, headers?: Headers) => request<T>('POST', path, payload, headers);
export const apiPut = <T>(path: string, payload: object, headers?: Headers) => request<T>('PUT', path, payload, headers);
