export const API_BASE = import.meta.env.VITE_API_BASE_URL ?? '';

export function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'land-gis-web');
  }
  return fetch(`${API_BASE}${path}`, { ...init, headers });
}
