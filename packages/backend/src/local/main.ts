import { createLocalServer } from './server';

const fast = process.env.KK_FAST_LEASE === '1';
const server = await createLocalServer({
  // KK_FAST_LEASE=1 makes volunteer claims use the 60 s test lease, to watch expiry in the UI.
  lease: fast ? { leaseSeconds: 60, heartbeatSeconds: 50 } : undefined,
});
console.log(`[kk] API on ${server.url}/api  ·  WebSocket ${server.url.replace('http', 'ws')}/ws  ·  lease ${fast ? '60 s (fast)' : '45 min'}`);

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    void server.close().then(() => process.exit(0));
  });
}
