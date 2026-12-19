import type { Bilingual } from '@kk/core';
import { currentToken } from './auth';
import { loadConfig } from './config';

export interface ApiBody {
  ok: boolean;
  code?: string;
  message?: Bilingual;
  [k: string]: any;
}

export interface ApiResult<T = ApiBody> {
  status: number;
  body: T & ApiBody;
}

const OFFLINE: Bilingual = {
  en: 'No connection. Your tap is saved and will be retried with the same key.',
  hi: 'कनेक्शन नहीं है। आपका टैप सुरक्षित है, उसी कुंजी से फिर भेजा जाएगा।',
};

/**
 * Calls the API. Network failures are retried with the *same* body, so a claim keeps its
 * idempotency key across retries (spec C3) and can never be applied twice.
 */
export async function api<T = ApiBody>(method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown, retries = method === 'GET' ? 0 : 2): Promise<ApiResult<T>> {
  const cfg = await loadConfig();
  for (let attempt = 0; ; attempt++) {
    try {
      const token = await currentToken();
      const res = await fetch(`${cfg.apiUrl}${path}`, {
        method,
        headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        cache: 'no-store',
      });
      const json = (await res.json().catch(() => ({ ok: false }))) as T & ApiBody;
      if (res.status === 401 && typeof window !== 'undefined') window.dispatchEvent(new Event('kk-unauthorised'));
      return { status: res.status, body: json };
    } catch {
      if (attempt >= retries) return { status: 0, body: { ok: false, code: 'OFFLINE', message: OFFLINE } as T & ApiBody };
      await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
    }
  }
}

export const newIdempotencyKey = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
