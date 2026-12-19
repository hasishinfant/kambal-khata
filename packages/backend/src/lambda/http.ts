import type { APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from 'aws-lambda';
import { awsDeps } from '../aws/deps';
import { actorFromClaims } from '../shared/auth';
import { isProofTest, runAndRecord } from '../shared/proof-runner';
import { type HandlerGroup, route } from '../shared/router';

/**
 * One handler, deployed as four Lambdas (commands, needs, queries, proof) selected by
 * HANDLER_GROUP, so each gets only the IAM permissions and concurrency its routes need.
 * The proof Lambda is also invoked asynchronously with {action: 'run-proof'} to run a test.
 */
type ProofInvoke = { action: 'run-proof'; test: string; n?: number };

export async function handler(event: APIGatewayProxyEventV2WithJWTAuthorizer | ProofInvoke): Promise<APIGatewayProxyResultV2 | unknown> {
  const d = awsDeps();

  if ('action' in event && event.action === 'run-proof') {
    if (!isProofTest(event.test)) return { ok: false, error: 'unknown test' };
    return runAndRecord({ store: d.store, service: d.testService, longService: d.longTestService }, event.test, d.notifier, { n: event.n });
  }

  const e = event as APIGatewayProxyEventV2WithJWTAuthorizer;
  const claims = e.requestContext.authorizer?.jwt?.claims as Record<string, unknown> | undefined;
  let body: unknown;
  if (e.body) {
    try {
      body = JSON.parse(e.isBase64Encoded ? Buffer.from(e.body, 'base64').toString('utf8') : e.body);
    } catch {
      return json(400, { ok: false, code: 'INVALID', message: { en: 'Body must be JSON', hi: 'बॉडी JSON होनी चाहिए' } });
    }
  }
  const stage = e.requestContext.stage;
  const path = stage && stage !== '$default' && e.rawPath.startsWith(`/${stage}/`) ? e.rawPath.slice(stage.length + 1) : e.rawPath;
  const out = await route(
    {
      method: e.requestContext.http.method,
      path,
      query: (e.queryStringParameters ?? {}) as Record<string, string | undefined>,
      headers: Object.fromEntries(Object.entries(e.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
      body,
      actor: actorFromClaims(claims),
    },
    d.api((process.env.HANDLER_GROUP as HandlerGroup | undefined) || undefined),
  );
  return json(out.status, out.body);
}

function json(statusCode: number, body: unknown): APIGatewayProxyResultV2 {
  return { statusCode, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, body: JSON.stringify(body) };
}
