import { InvokeCommand, LambdaClient } from '@aws-sdk/client-lambda';
import { KhataQueries, KhataService, PROD_LEASE, Replanner, TEST_LEASE } from '@kk/core';
import { markQueued } from '../shared/proof-runner';
import type { ApiDeps, HandlerGroup } from '../shared/router';
import { bedrockProposer, EmfMetrics, SfnLeases, WsNotifier } from './adapters';
import { DynamoStore } from './dynamo-store';

const env = (name: string, fallback?: string): string => {
  const v = process.env[name] ?? fallback;
  if (v === undefined) throw new Error(`missing env ${name}`);
  return v;
};

let cached: ReturnType<typeof build> | null = null;

function build() {
  const stage = env('STAGE', 'prod');
  const store = new DynamoStore(env('TABLE_NAME'));
  const leases = new SfnLeases(env('LEASE_STATE_MACHINE_ARN', ''));
  const metrics = new EmfMetrics(stage);
  const service = new KhataService(store, leases, metrics, PROD_LEASE);
  // Proof runs: the 60 s test lease (E3, E5) and the production lease (E1, E2, E4, E6).
  const testService = new KhataService(store, leases, metrics, { ...TEST_LEASE, test: true });
  const longTestService = new KhataService(store, leases, metrics, { ...PROD_LEASE, test: true });
  const notifier = new WsNotifier(store, process.env.WS_CALLBACK_URL);
  const queries = new KhataQueries(store);
  const replanner = new Replanner(store, service, notifier, metrics);
  const lambda = new LambdaClient({});
  const modelId = process.env.BEDROCK_MODEL_ID;

  const api = (group?: HandlerGroup): ApiDeps => ({
    store,
    service,
    queries,
    stage,
    mode: 'aws',
    group,
    proposeNeeds: modelId ? bedrockProposer(modelId) : undefined,
    startProof: async (test, actor, opts) => {
      const queued = await markQueued(store, test, actor.userId);
      if (!queued) return null; // someone else just started it
      await lambda.send(
        new InvokeCommand({
          FunctionName: env('PROOF_FUNCTION_NAME', process.env.AWS_LAMBDA_FUNCTION_NAME),
          InvocationType: 'Event',
          Payload: new TextEncoder().encode(JSON.stringify({ action: 'run-proof', test, ...opts })),
        }),
      );
      return queued;
    },
    // Asynchronous: wiping and re-seeding takes longer than the API's 30 s limit. The board
    // refreshes itself over the WebSocket as the new data lands.
    resetDemo: async () => {
      await lambda.send(
        new InvokeCommand({ FunctionName: env('INGEST_FUNCTION_NAME'), InvocationType: 'Event', Payload: new TextEncoder().encode(JSON.stringify({ action: 'reset' })) }),
      );
      return { queued: true };
    },
  });

  return { stage, store, leases, metrics, service, testService, longTestService, notifier, queries, replanner, api };
}

export function awsDeps() {
  cached ??= build();
  return cached;
}
