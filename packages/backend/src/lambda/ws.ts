import { type Connection, GSI, K } from '@kk/core';
import type { APIGatewayProxyResultV2, APIGatewayProxyWebsocketEventV2 } from 'aws-lambda';
import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { awsDeps } from '../aws/deps';
import { actorFromClaims } from '../shared/auth';

const verifier = CognitoJwtVerifier.create({
  userPoolId: process.env.USER_POOL_ID ?? 'unset',
  clientId: process.env.USER_POOL_CLIENT_ID ?? 'unset',
  tokenUse: 'id',
});

type WsEvent = APIGatewayProxyWebsocketEventV2 & { queryStringParameters?: Record<string, string | undefined> };

/** $connect / $disconnect / $default for the API Gateway WebSocket API. */
export async function handler(event: WsEvent): Promise<APIGatewayProxyResultV2> {
  const d = awsDeps();
  const { routeKey, connectionId } = event.requestContext;

  if (routeKey === '$connect') {
    const token = event.queryStringParameters?.token;
    if (!token) return { statusCode: 401, body: 'token required' };
    let actor;
    try {
      actor = actorFromClaims((await verifier.verify(token)) as unknown as Record<string, unknown>);
    } catch {
      return { statusCode: 401, body: 'invalid token' };
    }
    if (!actor) return { statusCode: 401, body: 'invalid token' };
    const role = actor.roles.includes('coordinator') ? 'coordinator' : actor.roles.includes('desk') ? 'desk' : 'volunteer';
    const conn: Connection = {
      ...K.conn(connectionId),
      GSI1PK: GSI.conns(role),
      GSI1SK: connectionId,
      GSI2PK: GSI.user(actor.userId),
      GSI2SK: connectionId,
      entity: 'conn',
      connectionId,
      userId: actor.userId,
      role,
      connectedAt: new Date().toISOString(),
      ttl: Math.floor(Date.now() / 1000) + 3 * 3600,
    };
    await d.store.put(conn);
    return { statusCode: 200 };
  }

  if (routeKey === '$disconnect') {
    await d.store.delete(K.conn(connectionId));
    return { statusCode: 200 };
  }

  // $default: clients send {"type":"ping"} to keep the socket open past the idle timeout.
  return { statusCode: 200 };
}
