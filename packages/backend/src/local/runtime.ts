import type { Actor, LeaseGateway, Metrics, Notifier, Role, Run } from '@kk/core';
import type { WebSocket } from 'ws';

/**
 * Local stand-in for the Step Functions lease (specs/design.md §3): an absolute lease timer and
 * a heartbeat timer that each "I'm still coming" tap resets. Whichever fires first expires the claim.
 */
export class LocalLeases implements LeaseGateway {
  private timers = new Map<string, { lease: ReturnType<typeof setTimeout>; hb: ReturnType<typeof setTimeout>; run: Run }>();

  constructor(private readonly onExpire: (run: Run, why: 'lease' | 'heartbeat') => Promise<unknown>) {}

  async start(run: Run): Promise<void> {
    if (this.timers.has(run.runId)) return; // like a duplicate StartExecution with the same name
    const lease = setTimeout(() => this.fire(run.runId, 'lease'), run.leaseSeconds * 1000);
    const hb = setTimeout(() => this.fire(run.runId, 'heartbeat'), run.heartbeatSeconds * 1000);
    this.timers.set(run.runId, { lease, hb, run });
  }

  async heartbeat(run: Run): Promise<void> {
    const t = this.timers.get(run.runId);
    if (!t) return;
    clearTimeout(t.hb);
    t.hb = setTimeout(() => this.fire(run.runId, 'heartbeat'), run.heartbeatSeconds * 1000);
  }

  async complete(run: Run): Promise<void> {
    this.clear(run.runId);
  }

  active(): number {
    return this.timers.size;
  }

  stopAll() {
    for (const id of [...this.timers.keys()]) this.clear(id);
  }

  private clear(runId: string) {
    const t = this.timers.get(runId);
    if (!t) return;
    clearTimeout(t.lease);
    clearTimeout(t.hb);
    this.timers.delete(runId);
  }

  private fire(runId: string, why: 'lease' | 'heartbeat') {
    const t = this.timers.get(runId);
    if (!t) return;
    this.clear(runId);
    this.onExpire(t.run, why).catch((e) => console.error('[lease] expire failed', runId, e));
  }
}

/** Local stand-in for the API Gateway WebSocket connection table. */
export class LocalHub implements Notifier {
  private conns = new Map<WebSocket, Actor>();

  add(ws: WebSocket, actor: Actor) {
    this.conns.set(ws, actor);
    ws.on('close', () => this.conns.delete(ws));
  }

  count() {
    return this.conns.size;
  }

  private send(filter: (a: Actor) => boolean, msg: Record<string, unknown>) {
    const data = JSON.stringify({ ...msg, sentAt: new Date().toISOString() });
    for (const [ws, actor] of this.conns) {
      if (ws.readyState === ws.OPEN && filter(actor)) ws.send(data);
    }
  }

  async toUser(userId: string, msg: Record<string, unknown>) {
    this.send((a) => a.userId === userId, msg);
  }

  async toRole(role: Role, msg: Record<string, unknown>) {
    this.send((a) => a.roles.includes(role), msg);
  }

  async broadcast(msg: Record<string, unknown>) {
    this.send(() => true, msg);
  }
}

/** Local stand-in for CloudWatch EMF: the latest value and running totals, served at /api/dev/metrics. */
export class MemoryMetrics implements Metrics {
  counts: Record<string, number> = {};
  latest: Record<string, { value: number; unit: string; at: string }> = {};

  count(name: string, value = 1) {
    this.counts[name] = (this.counts[name] ?? 0) + value;
  }

  value(name: string, value: number, unit: 'Milliseconds' | 'Count' | 'None' = 'None') {
    this.latest[name] = { value, unit, at: new Date().toISOString() };
  }
}
