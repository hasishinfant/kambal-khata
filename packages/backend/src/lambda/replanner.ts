import type { AttributeValue } from '@aws-sdk/client-dynamodb';
import { unmarshall } from '@aws-sdk/util-dynamodb';
import type { ChangeRecord } from '@kk/core';
import type { DynamoDBBatchResponse, DynamoDBStreamEvent } from 'aws-lambda';
import { awsDeps } from '../aws/deps';

type Img = Record<string, AttributeValue>;

/**
 * DynamoDB Streams consumer (report §7.5). The event source mapping's filter already limits
 * records to NEED#, RUN#, BUNDLE#, POINT# and LEDGER# items (specs/design.md §6.1).
 */
export async function handler(event: DynamoDBStreamEvent): Promise<DynamoDBBatchResponse> {
  const records: ChangeRecord[] = event.Records.flatMap((r) => {
    const db = r.dynamodb;
    if (!db?.Keys || !r.eventName) return [];
    const keys = unmarshall(db.Keys as Img) as { PK: string; SK: string };
    return [
      {
        eventName: r.eventName,
        keys,
        newImage: db.NewImage ? unmarshall(db.NewImage as Img) : undefined,
        oldImage: db.OldImage ? unmarshall(db.OldImage as Img) : undefined,
      },
    ];
  });
  try {
    await awsDeps().replanner.handle(records);
    return { batchItemFailures: [] };
  } catch (e) {
    console.error('[replanner] batch failed; retrying from the first record', e);
    const first = event.Records[0]?.dynamodb?.SequenceNumber;
    return { batchItemFailures: first ? [{ itemIdentifier: first }] : [] };
  }
}
