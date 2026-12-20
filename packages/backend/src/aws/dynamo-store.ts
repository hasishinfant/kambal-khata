import {
  type AttributeValue,
  ConditionalCheckFailedException,
  DeleteItemCommand,
  DynamoDBClient,
  GetItemCommand,
  PutItemCommand,
  QueryCommand,
  ScanCommand,
  TransactWriteItemsCommand,
  type TransactWriteItem,
  UpdateItemCommand,
} from '@aws-sdk/client-dynamodb';
import { marshall, unmarshall } from '@aws-sdk/util-dynamodb';
import {
  type CancelReason,
  type Cond,
  IdempotentParameterMismatch,
  type Key,
  MAX_TX_OPS,
  type QueryOptions,
  type Store,
  type StoreItem,
  TxCancelled,
  type TxOp,
} from '@kk/core';
import { Agent } from 'node:https';

type Rec = Record<string, any>;

const MARSHALL = { removeUndefinedValues: true, convertClassInstanceToMap: false } as const;

/** Builds expression strings with unique placeholders for one request. */
class Expr {
  names: Record<string, string> = {};
  values: Record<string, AttributeValue> = {};
  private n = 0;
  private v = 0;
  private nameIds = new Map<string, string>();

  name(path: string): string {
    return path
      .split('.')
      .map((part) => {
        let id = this.nameIds.get(part);
        if (!id) {
          id = `#n${this.n++}`;
          this.nameIds.set(part, id);
          this.names[id] = part;
        }
        return id;
      })
      .join('.');
  }

  value(v: unknown): string {
    const id = `:v${this.v++}`;
    this.values[id] = marshall({ x: v }, MARSHALL).x!;
    return id;
  }

  cond(conds: Cond[] | undefined): string | undefined {
    if (!conds?.length) return undefined;
    return conds
      .map((c) => {
        const a = this.name(c.attr);
        switch (c.op) {
          case 'exists':
            return `attribute_exists(${a})`;
          case 'not_exists':
            return `attribute_not_exists(${a})`;
          case 'in':
            return `${a} IN (${c.values.map((x) => this.value(x)).join(', ')})`;
          case 'eq':
            return `${a} = ${this.value(c.value)}`;
          case 'gte':
            return `${a} >= ${this.value(c.value)}`;
          case 'lte':
            return `${a} <= ${this.value(c.value)}`;
          case 'gt':
            return `${a} > ${this.value(c.value)}`;
          case 'lt':
            return `${a} < ${this.value(c.value)}`;
        }
      })
      .join(' AND ');
  }

  update(op: Extract<TxOp, { type: 'update' }>): string {
    const sets: string[] = [];
    for (const [a, v] of Object.entries(op.set ?? {})) {
      if (v === undefined) continue;
      sets.push(`${this.name(a)} = ${this.value(v)}`);
    }
    for (const [a, d] of Object.entries(op.inc ?? {})) {
      const n = this.name(a);
      sets.push(`${n} = if_not_exists(${n}, ${this.value(0)}) + ${this.value(d)}`);
    }
    const parts: string[] = [];
    if (sets.length) parts.push(`SET ${sets.join(', ')}`);
    if (op.remove?.length) parts.push(`REMOVE ${op.remove.map((a) => this.name(a)).join(', ')}`);
    if (!parts.length) throw new Error('ValidationException: empty update');
    return parts.join(' ');
  }

  attrs() {
    return {
      ...(Object.keys(this.names).length ? { ExpressionAttributeNames: this.names } : {}),
      ...(Object.keys(this.values).length ? { ExpressionAttributeValues: this.values } : {}),
    };
  }
}

function mapReason(code: string | undefined): CancelReason {
  switch (code) {
    case 'None':
    case undefined:
      return 'None';
    case 'ConditionalCheckFailed':
      return 'ConditionalCheckFailed';
    // Throttling and conflicts are both "contention, retry" for the commands (spec C4).
    case 'TransactionConflict':
    case 'ThrottlingError':
    case 'ProvisionedThroughputExceeded':
      return 'TransactionConflict';
    default:
      return 'Other';
  }
}

/** Proof-test records are scratch data: DynamoDB's TTL removes them a day after they are written. */
export const TEST_TTL_SECONDS = 24 * 3600;
/** An update that creates a test record (a stock row, for one) gets the same expiry. */
export function withTestTtlOp<T extends { set?: Record<string, unknown> }>(op: T, nowMs = Date.now()): T {
  return op.set?.test === true && op.set.ttl === undefined ? { ...op, set: { ...op.set, ttl: Math.floor(nowMs / 1000) + TEST_TTL_SECONDS } } : op;
}
export function withTestTtl<T extends StoreItem>(item: T, nowMs = Date.now()): T {
  return (item as { test?: boolean }).test === true && (item as { ttl?: number }).ttl === undefined
    ? { ...item, ttl: Math.floor(nowMs / 1000) + TEST_TTL_SECONDS }
    : item;
}

const keyOnly = (k: Key) => marshall({ PK: k.PK, SK: k.SK });

/**
 * DynamoDB implementation of the Store port. Every TxOp maps one-to-one onto a
 * TransactWriteItems entry; cancellation reasons come back in op order, exactly as the
 * in-memory store reports them.
 */
export class DynamoStore implements Store {
  readonly kind = 'dynamodb' as const;
  readonly client: DynamoDBClient;

  constructor(
    readonly table: string,
    client?: DynamoDBClient,
  ) {
    this.client =
      client ??
      new DynamoDBClient({
        // Up to 200 concurrent claims from one process in the proof runner.
        requestHandler: { httpsAgent: new Agent({ keepAlive: true, maxSockets: 256 }) },
        maxAttempts: 3,
      });
  }

  async get<T = Rec>(key: Key, consistent = false): Promise<T | undefined> {
    const res = await this.client.send(new GetItemCommand({ TableName: this.table, Key: keyOnly(key), ConsistentRead: consistent }));
    return res.Item ? (unmarshall(res.Item) as T) : undefined;
  }

  async query<T = Rec>(pk: string, opts: QueryOptions = {}): Promise<T[]> {
    return this.runQuery<T>(undefined, 'PK', 'SK', pk, opts);
  }

  async queryIndex<T = Rec>(index: 'GSI1' | 'GSI2', pk: string, opts: QueryOptions = {}): Promise<T[]> {
    return this.runQuery<T>(index, `${index}PK`, `${index}SK`, pk, opts);
  }

  private async runQuery<T>(index: string | undefined, pkAttr: string, skAttr: string, pk: string, opts: QueryOptions): Promise<T[]> {
    const out: T[] = [];
    let start: Record<string, AttributeValue> | undefined;
    do {
      const e = new Expr();
      let kc = `${e.name(pkAttr)} = ${e.value(pk)}`;
      if (opts.skPrefix) kc += ` AND begins_with(${e.name(skAttr)}, ${e.value(opts.skPrefix)})`;
      const res = await this.client.send(
        new QueryCommand({
          TableName: this.table,
          IndexName: index,
          KeyConditionExpression: kc,
          ScanIndexForward: !opts.descending,
          ExclusiveStartKey: start,
          ...(opts.limit ? { Limit: opts.limit - out.length } : {}),
          ...(index ? {} : { ConsistentRead: true }),
          ...e.attrs(),
        }),
      );
      for (const i of res.Items ?? []) out.push(unmarshall(i) as T);
      start = res.LastEvaluatedKey;
    } while (start && (!opts.limit || out.length < opts.limit));
    return out;
  }

  async scanAll<T = Rec>(): Promise<T[]> {
    const out: T[] = [];
    let start: Record<string, AttributeValue> | undefined;
    do {
      const res = await this.client.send(new ScanCommand({ TableName: this.table, ConsistentRead: true, ExclusiveStartKey: start }));
      for (const i of res.Items ?? []) out.push(unmarshall(i) as T);
      start = res.LastEvaluatedKey;
    } while (start);
    return out;
  }

  async put(item: StoreItem, conds?: Cond[]): Promise<void> {
    const e = new Expr();
    const ConditionExpression = e.cond(conds);
    try {
      await this.client.send(new PutItemCommand({ TableName: this.table, Item: marshall(withTestTtl(item), MARSHALL), ConditionExpression, ...e.attrs() }));
    } catch (err) {
      if (err instanceof ConditionalCheckFailedException) throw new TxCancelled(['ConditionalCheckFailed'], ['put']);
      throw err;
    }
  }

  async update(op: Omit<Extract<TxOp, { type: 'update' }>, 'type' | 'label'>): Promise<void> {
    const e = new Expr();
    const UpdateExpression = e.update(withTestTtlOp({ type: 'update', label: 'update', ...op }));
    const ConditionExpression = e.cond(op.conds);
    try {
      await this.client.send(
        new UpdateItemCommand({ TableName: this.table, Key: keyOnly(op.key), UpdateExpression, ConditionExpression, ...e.attrs() }),
      );
    } catch (err) {
      if (err instanceof ConditionalCheckFailedException) throw new TxCancelled(['ConditionalCheckFailed'], ['update']);
      throw err;
    }
  }

  async delete(key: Key): Promise<void> {
    await this.client.send(new DeleteItemCommand({ TableName: this.table, Key: keyOnly(key) }));
  }

  /** Exposed for tests: the exact TransactWriteItems request a set of ops compiles to. */
  compile(ops: TxOp[]): TransactWriteItem[] {
    return ops.map((op): TransactWriteItem => {
      const e = new Expr();
      switch (op.type) {
        case 'put': {
          const ConditionExpression = e.cond(op.conds);
          return { Put: { TableName: this.table, Item: marshall(withTestTtl(op.item), MARSHALL), ConditionExpression, ...e.attrs() } };
        }
        case 'update': {
          const UpdateExpression = e.update(withTestTtlOp(op));
          const ConditionExpression = e.cond(op.conds);
          return { Update: { TableName: this.table, Key: keyOnly(op.key), UpdateExpression, ConditionExpression, ...e.attrs() } };
        }
        case 'check':
          return { ConditionCheck: { TableName: this.table, Key: keyOnly(op.key), ConditionExpression: e.cond(op.conds)!, ...e.attrs() } };
        case 'delete': {
          const ConditionExpression = e.cond(op.conds);
          return { Delete: { TableName: this.table, Key: keyOnly(op.key), ConditionExpression, ...e.attrs() } };
        }
      }
    });
  }

  async transact(ops: TxOp[], clientToken?: string): Promise<void> {
    if (ops.length === 0) return;
    if (ops.length > MAX_TX_OPS) throw new Error(`ValidationException: more than ${MAX_TX_OPS} ops`);
    try {
      await this.client.send(new TransactWriteItemsCommand({ TransactItems: this.compile(ops), ClientRequestToken: clientToken }));
    } catch (err: any) {
      const name: string = err?.name ?? '';
      if (name === 'TransactionCanceledException') {
        const reasons: CancelReason[] = ops.map((_, i) => mapReason(err.CancellationReasons?.[i]?.Code));
        throw new TxCancelled(reasons, ops.map((o) => o.label));
      }
      if (name === 'IdempotentParameterMismatchException') throw new IdempotentParameterMismatch();
      // Same token, first request still running: contention, the caller retries.
      if (name === 'TransactionInProgressException' || name === 'TransactionConflictException') {
        throw new TxCancelled(ops.map(() => 'TransactionConflict'), ops.map((o) => o.label));
      }
      throw err;
    }
  }
}
