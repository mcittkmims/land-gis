import { asFailure, responseFailure, timedFetch } from './failures';
/**
 * Invisible/managed Cloudflare Turnstile session bootstrapper.
 *
 * Only active when VITE_TURNSTILE_SITE_KEY is configured (production Workers
 * build). In local Docker dev or static demo mode, this is a no-op.
 */

interface TurnstileApi {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      action?: string;
      appearance?: 'always' | 'execute' | 'interaction-only';
      callback: (token: string) => void;
      'error-callback'?: (code?: string) => void;
      'expired-callback'?: () => void;
    }
  ) => string;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SITE_KEY = (import.meta.env.VITE_TURNSTILE_SITE_KEY ?? '').trim();
const TURNSTILE_ACTION = 'api_session';
const SESSION_HINT_KEY = 'landgis_session_exp';

export const IS_TURNSTILE_ENABLED = SITE_KEY.length > 0;

let scriptPromise: Promise<TurnstileApi> | null = null;
let sessionPromise: Promise<void> | null = null;
let sessionEstablished = hasFreshSessionHint();

function hasFreshSessionHint(): boolean {
  try {
    const raw = window.localStorage.getItem(SESSION_HINT_KEY);
    if (!raw) return false;
    return Number(raw) > Date.now() + 30_000;
  } catch {
    return false;
  }
}

function saveSessionHint(expiresInSec: number): void {
  try {
    window.localStorage.setItem(
      SESSION_HINT_KEY,
      String(Date.now() + expiresInSec * 1000)
    );
  } catch {
    // ignore storage errors
  }
}

function clearSessionHint(): void {
  try {
    window.localStorage.removeItem(SESSION_HINT_KEY);
  } catch {
    // ignore
  }
}

function loadTurnstileScript(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (scriptPromise) return scriptPromise;

  scriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    const timer = window.setTimeout(() => {
      script.remove();
      reject(new Error('Turnstile script timed out'));
    }, 15_000);
    script.onload = () => {
      window.clearTimeout(timer);
      if (window.turnstile) {
        resolve(window.turnstile);
      } else {
        reject(new Error('Turnstile failed to initialize'));
      }
    };
    script.onerror = () => {
      window.clearTimeout(timer);
      script.remove();
      reject(new Error('Failed to load Turnstile script'));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

async function obtainTurnstileToken(): Promise<string> {
  const api = await loadTurnstileScript();

  return new Promise<string>((resolve, reject) => {
    const host = document.createElement('div');
    host.style.position = 'fixed';
    host.style.bottom = '16px';
    host.style.right = '16px';
    host.style.zIndex = '9999';
    document.body.appendChild(host);

    let widgetId: string | null = null;
    const cleanup = () => {
      if (widgetId) {
        try {
          api.reset(widgetId);
          api.remove(widgetId);
        } catch {
          // ignore cleanup errors
        }
      }
      host.remove();
    };

    const timer = window.setTimeout(() => {
      cleanup();
      reject(new Error('Turnstile verification timed out'));
    }, 20_000);

    widgetId = api.render(host, {
      sitekey: SITE_KEY,
      action: TURNSTILE_ACTION,
      callback: (token: string) => {
        window.clearTimeout(timer);
        cleanup();
        resolve(token);
      },
      'error-callback': (code?: string) => {
        window.clearTimeout(timer);
        cleanup();
        reject(new Error(`Turnstile error: ${code ?? 'unknown'}`));
      },
      'expired-callback': () => {
        window.clearTimeout(timer);
        cleanup();
        reject(new Error('Turnstile token expired'));
      },
    });
  });
}

export function ensureSession(force = false): Promise<void> {
  if (!IS_TURNSTILE_ENABLED) return Promise.resolve();
  if (force) {
    sessionEstablished = false;
    clearSessionHint();
  }
  if (sessionEstablished && !force) return Promise.resolve();
  if (sessionPromise) return sessionPromise;

  sessionPromise = (async () => {
    const token = await obtainTurnstileToken().catch((error) => {
      scriptPromise = null;
      throw asFailure(error, 'verification');
    });
    const res = await timedFetch('/api/session', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'land-gis-web',
      },
      body: JSON.stringify({ 'cf-turnstile-response': token }),
    });
    if (!res.ok) {
      throw await responseFailure(res);
    }
    const data = await res.json().catch(() => null);
    if (!data?.ok || !Number.isFinite(data.expiresIn)) throw asFailure(null, 'verification');
    sessionEstablished = true;
    saveSessionHint(data.expiresIn);
  })().finally(() => {
    sessionPromise = null;
  });

  return sessionPromise;
}
