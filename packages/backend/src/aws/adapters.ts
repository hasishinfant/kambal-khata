import { ApiGatewayManagementApiClient, DeleteConnectionCommand, GoneException, PostToConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';
import { SendTaskHeartbeatCommand, SendTaskSuccessCommand, SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import {
  type Connection,
  GSI,
  isItem,
  ITEMS,
  K,
  type LeaseGateway,
  type Metrics,
  type Notifier,
  type ParseResult,
  type Role,
  type Run,
  type Store,
} from '@kk/core';

/* ----------------------------------------------------- Step Functions lease */

/**
 * Spec S1-S3: one Standard execution per claim, named after the run, waiting on a task token.
 * The `register` task stores the token on the run; pickup and manual release complete it.
 */
export class SfnLeases implements LeaseGateway {
  constructor(
    private readonly stateMachineArn: string,
    private readonly sfn = new SFNClient({}),
  ) {}

  async start(run: Run): Promise<void> {
    try {
      await this.sfn.send(
        new StartExecutionCommand({
          stateMachineArn: this.stateMachineArn,
          name: run.runId,
          input: JSON.stringify({ runId: run.runId, volunteerId: run.volunteerId, leaseSeconds: run.leaseSeconds, heartbeatSeconds: run.heartbeatSeconds }),
        }),
      );
    } catch (e: any) {
      if (e?.name !== 'ExecutionAlreadyExists') throw e;
    }
  }

  async complete(run: Run, outcome: 'picked-up' | 'released'): Promise<void> {
    // No token yet: the register task will see the run is no longer CLAIMED and finish itself.
    if (!run.leaseToken) return;
    await sendTaskSuccess(this.sfn, run.leaseToken, { outcome });
  }

  async heartbeat(run: Run): Promise<void> {
    if (!run.leaseToken) return;
    try {
      await this.sfn.send(new SendTaskHeartbeatCommand({ taskToken: run.leaseToken }));
    } catch (e: any) {
      if (!['TaskTimedOut', 'TaskDoesNotExist', 'InvalidToken'].includes(e?.name)) throw e;
    }
  }
}

export async function sendTaskSuccess(sfn: SFNClient, token: string, output: Record<string, unknown>) {
  try {
    await sfn.send(new SendTaskSuccessCommand({ taskToken: token, output: JSON.stringify(output) }));
  } catch (e: any) {
    // Already timed out or completed: the other path has won, which is the point.
    if (!['TaskTimedOut', 'TaskDoesNotExist', 'InvalidToken'].includes(e?.name)) throw e;
  }
}

/* ------------------------------------------------------ WebSocket notifier */

/** Spec R2/UI: push to connections stored as CONN# items (GSI1 by role, GSI2 by user). */
export class WsNotifier implements Notifier {
  private readonly api: ApiGatewayManagementApiClient | null;

  constructor(
    private readonly store: Store,
    endpoint: string | undefined,
  ) {
    this.api = endpoint ? new ApiGatewayManagementApiClient({ endpoint }) : null;
  }

  private async post(conns: Connection[], msg: Record<string, unknown>) {
    if (!this.api || conns.length === 0) return;
    const data = new TextEncoder().encode(JSON.stringify({ ...msg, sentAt: new Date().toISOString() }));
    await Promise.all(
      conns.map(async (c) => {
        try {
          await this.api!.send(new PostToConnectionCommand({ ConnectionId: c.connectionId, Data: data }));
        } catch (e) {
          if (e instanceof GoneException || (e as any)?.$metadata?.httpStatusCode === 410) {
            await this.store.delete(K.conn(c.connectionId)).catch(() => {});
          } else {
            console.warn('[ws] post failed', c.connectionId, (e as Error)?.name);
          }
        }
      }),
    );
  }

  async toUser(userId: string, msg: Record<string, unknown>) {
    await this.post(await this.store.queryIndex<Connection>('GSI2', GSI.user(userId)), msg);
  }

  async toRole(role: Role, msg: Record<string, unknown>) {
    await this.post(await this.store.queryIndex<Connection>('GSI1', GSI.conns(role)), msg);
  }

  async broadcast(msg: Record<string, unknown>) {
    const lists = await Promise.all((['volunteer', 'desk', 'coordinator'] as Role[]).map((r) => this.store.queryIndex<Connection>('GSI1', GSI.conns(r))));
    const unique = new Map(lists.flat().map((c) => [c.connectionId, c]));
    await this.post([...unique.values()], msg);
  }

  async disconnect(connectionId: string) {
    await this.api?.send(new DeleteConnectionCommand({ ConnectionId: connectionId })).catch(() => {});
  }
}

/* -------------------------------------------------------------- EMF metrics */

/** Spec M1: CloudWatch Embedded Metric Format, namespace KambalKhata, dimension Stage. */
export class EmfMetrics implements Metrics {
  constructor(private readonly stage: string) {}

  // stdout, not console.log: Lambda's console prefixes each line with a timestamp and request id,
  // and CloudWatch only extracts EMF from log events that are pure JSON.
  private emit(name: string, value: number, unit: string) {
    process.stdout.write(
      `${JSON.stringify({
        _aws: { Timestamp: Date.now(), CloudWatchMetrics: [{ Namespace: 'KambalKhata', Dimensions: [['Stage']], Metrics: [{ Name: name, Unit: unit }] }] },
        Stage: this.stage,
        [name]: value,
      })}\n`,
    );
  }

  count(name: string, value = 1) {
    this.emit(name, value, 'Count');
  }

  value(name: string, value: number, unit: 'Milliseconds' | 'Count' | 'None' = 'None') {
    this.emit(name, value, unit);
  }
}

/* ------------------------------------------------------- Bedrock (optional) */

const SYSTEM = `You read short notes from Delhi night-shelter caretakers, in Hindi, English or Hinglish, about winter items they still need tonight.
Return only JSON: {"items": {"<item>": <whole number>, ...}}. Allowed items: ${ITEMS.join(', ')}.
kambal = blanket, razai = razai (quilt), bachchon ki jacket = child_jacket, topi = topi (cap), moze/moja = socks.
Leave out items with no number. Never invent items or numbers that are not in the note.`;

/**
 * Spec N2: an optional model-backed reading. It only *proposes*; the caretaker confirms the
 * table before anything is written, and the lexicon parser stays the default.
 */
export function bedrockProposer(modelId: string, client = new BedrockRuntimeClient({})) {
  return async (text: string): Promise<ParseResult | null> => {
    const res = await client.send(
      new ConverseCommand({
        modelId,
        system: [{ text: SYSTEM }],
        messages: [{ role: 'user', content: [{ text }] }],
        inferenceConfig: { maxTokens: 200, temperature: 0 },
      }),
      { abortSignal: AbortSignal.timeout(4000) },
    );
    const out = res.output?.message?.content?.map((c) => c.text ?? '').join('') ?? '';
    const json = /\{[\s\S]*\}/.exec(out)?.[0];
    if (!json) return null;
    const parsed = JSON.parse(json) as { items?: Record<string, unknown> };
    const items: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed.items ?? {})) {
      const n = Number(v);
      if (isItem(k) && Number.isInteger(n) && n >= 0 && n <= 5000) items[k] = n;
    }
    return { items, missingQty: [], method: 'bedrock' };
  };
}
