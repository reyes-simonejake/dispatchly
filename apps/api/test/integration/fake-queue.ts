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

/** Records the quote-message jobs the API asked for. No Redis. */
export class FakeQuoteMessages {
  jobs: Array<{ companyId: string; quoteId: string }> = [];
  fail = false;
  async enqueue(d: { companyId: string; quoteId: string }): Promise<void> {
    if (this.fail) throw new Error("redis down");
    this.jobs.push(d);
  }
}
