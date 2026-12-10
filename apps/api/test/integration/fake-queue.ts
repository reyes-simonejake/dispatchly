import type { QueuePort } from "../../src/queue/queue.port.js";

/** Records what the API asked the queue to do. No Redis. */
export class FakeQueue implements QueuePort {
  routes: Array<{ companyId: string; leadId: string }> = [];
  slaChecks: Array<{ companyId: string; leadId: string; dueAt: Date }> = [];
  sweepers: string[] = [];
  failEnqueue = false;

  async enqueueRoute(d: { companyId: string; leadId: string }): Promise<void> {
    if (this.failEnqueue) throw new Error("redis down");
    this.routes.push(d);
  }
  async scheduleSlaCheck(d: { companyId: string; leadId: string; dueAt: Date }): Promise<void> {
    if (this.failEnqueue) throw new Error("redis down");
    this.slaChecks.push(d);
  }
  async ensureSweeper(companyId: string): Promise<void> {
    this.sweepers.push(companyId);
  }
  reset(): void {
    this.routes = [];
    this.slaChecks = [];
    this.sweepers = [];
    this.failEnqueue = false;
  }
}
