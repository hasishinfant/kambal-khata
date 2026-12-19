import type { Actor, Role } from '@kk/core';
import { type AppConfig, loadConfig } from './config';

export interface Session {
  mode: 'local' | 'aws';
  token: string;
  actor: Actor;
  /** Cognito only. */
  refreshToken?: string;
  expiresAt?: number;
  username?: string;
}

const KEY = 'kk.session';
const ROLES: Role[] = ['volunteer', 'desk', 'coordinator'];

/**
 * Each tab keeps its own session (sessionStorage), so one browser can show Ritu, Aman and
 * Sunita ji side by side. A new tab starts from the last sign-in (localStorage).
 */
export function readSession(): Session | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(KEY) ?? window.localStorage.getItem(KEY);
    const s = JSON.parse(raw ?? 'null') as Session | null;
    return s?.token && s.actor ? s : null;
  } catch {
    return null;
  }
}

export function writeSession(s: Session | null) {
  if (s) {
    const json = JSON.stringify(s);
    window.sessionStorage.setItem(KEY, json);
    window.localStorage.setItem(KEY, json);
  } else {
    window.sessionStorage.removeItem(KEY);
    window.localStorage.removeItem(KEY);
  }
  window.dispatchEvent(new Event('kk-session'));
}

/** Where each person starts. Point keepers sign in as coordinators (specs/design.md §8). */
export function homeFor(actor: Actor): string {
  if (actor.userId.startsWith('point-')) return '/point/';
  if (actor.roles.includes('volunteer')) return '/volunteer/';
  if (actor.roles.includes('desk')) return '/desk/';
  return '/board/';
}

/* -------------------------------------------------------------- local mode */

export interface DemoUser {
  userId: string;
  name: string;
  role: Role;
  nsCode?: string;
  blurb: string;
  token: string;
}

export async function demoUsers(): Promise<DemoUser[]> {
  const cfg = await loadConfig();
  const res = await fetch(`${cfg.apiUrl}/dev/users`);
  if (!res.ok) throw new Error(`local API answered ${res.status}`);
  return ((await res.json()) as { users: DemoUser[] }).users;
}

export function signInLocal(u: DemoUser): Session {
  const s: Session = { mode: 'local', token: u.token, actor: { userId: u.userId, name: u.name, roles: [u.role], ...(u.nsCode ? { nsCode: u.nsCode } : {}) } };
  writeSession(s);
  return s;
}

/* ---------------------------------------------------- Cognito (AWS mode) */

function decodeJwt(token: string): Record<string, unknown> {
  const part = token.split('.')[1] ?? '';
  const json = decodeURIComponent(
    atob(part.replace(/-/g, '+').replace(/_/g, '/'))
      .split('')
      .map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`)
      .join(''),
  );
  return JSON.parse(json) as Record<string, unknown>;
}

function actorFromIdToken(idToken: string): Actor {
  const c = decodeJwt(idToken);
  const groups = Array.isArray(c['cognito:groups']) ? (c['cognito:groups'] as string[]) : [];
  const nsCode = c['custom:nsCode'] ? String(c['custom:nsCode']) : undefined;
  const userId = String(c['cognito:username'] ?? c.sub);
  return { userId, name: String(c.name ?? userId), roles: groups.filter((g): g is Role => (ROLES as string[]).includes(g)), ...(nsCode ? { nsCode } : {}) };
}

async function cognito(cfg: AppConfig, target: string, body: unknown) {
  const res = await fetch(`https://cognito-idp.${cfg.cognito!.region}.amazonaws.com/`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': `AWSCognitoIdentityProviderService.${target}` },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as { AuthenticationResult?: { IdToken: string; RefreshToken?: string; ExpiresIn: number }; message?: string; __type?: string };
  if (!res.ok || !json.AuthenticationResult) throw new Error(json.message ?? json.__type ?? `sign-in failed (${res.status})`);
  return json.AuthenticationResult;
}

export async function signInCognito(username: string, password: string): Promise<Session> {
  const cfg = await loadConfig();
  const r = await cognito(cfg, 'InitiateAuth', { AuthFlow: 'USER_PASSWORD_AUTH', ClientId: cfg.cognito!.clientId, AuthParameters: { USERNAME: username, PASSWORD: password } });
  const s: Session = {
    mode: 'aws',
    token: r.IdToken,
    refreshToken: r.RefreshToken,
    expiresAt: Date.now() + r.ExpiresIn * 1000,
    actor: actorFromIdToken(r.IdToken),
    username,
  };
  writeSession(s);
  return s;
}

/** A valid bearer token, refreshing the Cognito ID token a few minutes before it expires. */
export async function currentToken(): Promise<string | null> {
  const s = readSession();
  if (!s) return null;
  if (s.mode === 'local' || !s.expiresAt || s.expiresAt - Date.now() > 5 * 60_000) return s.token;
  if (!s.refreshToken) return s.token;
  try {
    const cfg = await loadConfig();
    const r = await cognito(cfg, 'InitiateAuth', { AuthFlow: 'REFRESH_TOKEN_AUTH', ClientId: cfg.cognito!.clientId, AuthParameters: { REFRESH_TOKEN: s.refreshToken } });
    const next: Session = { ...s, token: r.IdToken, expiresAt: Date.now() + r.ExpiresIn * 1000, actor: actorFromIdToken(r.IdToken) };
    writeSession(next);
    return next.token;
  } catch {
    writeSession(null);
    return null;
  }
}
