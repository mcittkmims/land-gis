export type FailureKind =
  | 'verification' | 'session' | 'rate' | 'capacity' | 'unavailable' | 'maintenance'
  | 'offline' | 'timeout' | 'removed' | 'missing' | 'unexpected' | 'search' | 'map';

export class Failure extends Error {
  readonly kind: FailureKind;
  readonly retryAt?: number;

  constructor(kind: FailureKind, retryAt?: number) {
    super(kind);
    this.kind = kind;
    this.retryAt = retryAt;
  }
}

export function asFailure(error: unknown, fallback: FailureKind = 'unexpected'): Failure {
  if (error instanceof Failure) return error;
  if (navigator.onLine === false) return new Failure('offline');
  if (error instanceof Error && error.name === 'TimeoutError') return new Failure('timeout');
  return new Failure(fallback);
}

function retryTime(header: string | null) {
  if (!header) return;
  const time = /^\d+$/.test(header) ? Date.now() + Number(header) * 1000 : Date.parse(header);
  if (Number.isFinite(new Date(time).getTime())) return time;
}

export async function responseFailure(response: Response, listing = false): Promise<Failure> {
  const retryAt = retryTime(response.headers.get('Retry-After'));
  const { status } = response;
  if (status === 429) return new Failure('rate', retryAt);
  if (status === 401) return new Failure('session');
  if (status === 403) return new Failure('verification');
  if (status === 408 || status === 504 || status === 524) return new Failure('timeout');
  if (listing && (status === 404 || status === 410)) return new Failure('removed');
  // Upstream errors can be HTML. Only consume recognized, public codes.
  const code = (await response.json().catch(() => null))?.code;
  if (status === 503 && code === 'DAILY_CAPACITY') return new Failure('capacity', retryAt);
  if (status === 503 && code === 'MAINTENANCE') return new Failure('maintenance', retryAt);
  if (status === 400 && code === 'INVALID_SEARCH') return new Failure('search');
  return new Failure(status >= 500 ? 'unavailable' : 'unexpected');
}

export async function timedFetch(url: string, init: RequestInit): Promise<Response> {
  const timeout = AbortSignal.timeout(20_000);
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
  try {
    return await fetch(url, { ...init, signal });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw asFailure(error, 'unavailable');
  }
}
