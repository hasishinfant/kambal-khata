import type { Actor, Role } from '@kk/core';

const ROLES: Role[] = ['volunteer', 'desk', 'coordinator'];

/**
 * Cognito ID-token claims → Actor. API Gateway's JWT authoriser passes `cognito:groups`
 * either as an array or as a string such as "[volunteer coordinator]".
 */
export function actorFromClaims(claims: Record<string, unknown> | undefined): Actor | null {
  if (!claims?.sub) return null;
  const raw = claims['cognito:groups'];
  const groups = Array.isArray(raw)
    ? raw.map(String)
    : typeof raw === 'string'
      ? raw.replace(/^\[|\]$/g, '').split(/[\s,]+/).filter(Boolean)
      : [];
  const roles = groups.filter((g): g is Role => (ROLES as string[]).includes(g));
  const userId = String(claims['cognito:username'] ?? claims['username'] ?? claims.sub);
  const nsCode = claims['custom:nsCode'] ? String(claims['custom:nsCode']) : undefined;
  return { userId, name: String(claims['name'] ?? userId), roles, ...(nsCode ? { nsCode } : {}) };
}

/** Local mode only: `dev.<base64url(JSON actor)>`. Never accepted by the deployed API. */
export function makeDevToken(actor: Actor): string {
  return `dev.${Buffer.from(JSON.stringify(actor)).toString('base64url')}`;
}

export function parseDevToken(token: string | undefined | null): Actor | null {
  if (!token?.startsWith('dev.')) return null;
  try {
    const a = JSON.parse(Buffer.from(token.slice(4), 'base64url').toString('utf8')) as Actor;
    if (!a.userId || !Array.isArray(a.roles)) return null;
    return { userId: String(a.userId), name: String(a.name ?? a.userId), roles: a.roles.filter((r) => ROLES.includes(r)), ...(a.nsCode ? { nsCode: String(a.nsCode) } : {}) };
  } catch {
    return null;
  }
}

export function bearer(header: string | undefined | null): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1]! : null;
}
