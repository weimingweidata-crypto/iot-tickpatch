export class ApiError extends Error {
  code: string;
  status: number;
  detail: Record<string, unknown>;
  suggestion: string;

  constructor(status: number, errObj: { code?: string; message?: string; detail?: Record<string, unknown>; suggestion?: string }) {
    super(errObj.message || `HTTP ${status}`);
    this.status = status;
    this.code = errObj.code || 'API_ERROR';
    this.detail = errObj.detail || {};
    this.suggestion = errObj.suggestion || '';
  }
}

const AUTH_TOKEN_KEY = 'tickpatch_auth_token';

let currentOperatorId = 'admin';
let authToken = typeof window !== 'undefined' ? window.localStorage.getItem(AUTH_TOKEN_KEY) || '' : '';
let unauthorizedHandler: (() => void) | null = null;

const inflightGet = new Map<string, Promise<unknown>>();
const recentGetCache = new Map<string, { data: unknown; expiresAt: number }>();
const GET_DEDUP_TTL_MS = 2000;

export function clearApiCache() {
  recentGetCache.clear();
}

export function getAuthToken(): string {
  return authToken;
}

export function setAuthToken(token: string | null) {
  authToken = token || '';
  if (typeof window !== 'undefined') {
    if (authToken) {
      window.localStorage.setItem(AUTH_TOKEN_KEY, authToken);
    } else {
      window.localStorage.removeItem(AUTH_TOKEN_KEY);
    }
  }
  recentGetCache.clear();
}

export function setUnauthorizedHandler(fn: (() => void) | null) {
  unauthorizedHandler = fn;
}

export function setOperatorId(id: string | number) {
  currentOperatorId = String(id);
  recentGetCache.clear();
}

export function getOperatorId() {
  return currentOperatorId;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-Operator-Id', currentOperatorId);
  if (authToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(path, { ...init, headers });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/login')) {
      unauthorizedHandler?.();
    }
    const fallbackMsg =
      typeof data.detail === 'string'
        ? data.detail
        : Array.isArray(data.detail)
          ? data.detail.map((d: { msg?: string }) => d.msg || '').filter(Boolean).join('; ')
          : res.statusText || `请求失败 (HTTP ${res.status})`;
    throw new ApiError(res.status, data.error || { message: fallbackMsg });
  }
  return data as T;
}

async function mutate<T>(path: string, init: RequestInit): Promise<T> {
  const result = await request<T>(path, init);
  recentGetCache.clear();
  return result;
}

export const api = {
  get: <T>(path: string, options?: { fresh?: boolean }) => {
    const dedupKey = `${authToken || currentOperatorId}:${path}`;
    if (!options?.fresh) {
      const cached = recentGetCache.get(dedupKey);
      if (cached && cached.expiresAt > Date.now()) {
        return Promise.resolve(cached.data as T);
      }
    }
    const existing = inflightGet.get(dedupKey);
    if (existing) return existing as Promise<T>;
    const promise = request<T>(path)
      .then((data) => {
        recentGetCache.set(dedupKey, { data, expiresAt: Date.now() + GET_DEDUP_TTL_MS });
        return data;
      })
      .finally(() => {
        inflightGet.delete(dedupKey);
      });
    inflightGet.set(dedupKey, promise);
    return promise;
  },
  post: <T>(path: string, body?: unknown, extraHeaders?: Record<string, string>) =>
    mutate<T>(path, { method: 'POST', body: body !== undefined ? JSON.stringify(body) : undefined, headers: extraHeaders }),
  patch: <T>(path: string, body: unknown, extraHeaders?: Record<string, string>) =>
    mutate<T>(path, { method: 'PATCH', body: JSON.stringify(body), headers: extraHeaders }),
  put: <T>(path: string, body: unknown, extraHeaders?: Record<string, string>) =>
    mutate<T>(path, { method: 'PUT', body: JSON.stringify(body), headers: extraHeaders }),
  del: <T>(path: string) => mutate<T>(path, { method: 'DELETE' }),
  upload: async <T>(path: string, formData: FormData): Promise<T> => {
    const headers: Record<string, string> = { 'X-Operator-Id': currentOperatorId };
    if (authToken) {
      headers['Authorization'] = `Bearer ${authToken}`;
    }
    const res = await fetch(path, {
      method: 'POST',
      headers,
      body: formData,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) {
        unauthorizedHandler?.();
      }
      throw new ApiError(res.status, data.error || { message: res.statusText });
    }
    return data as T;
  },
};
