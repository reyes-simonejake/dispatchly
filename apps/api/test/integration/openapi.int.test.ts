import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { afterAll, beforeAll, expect, it } from "vitest";
import { QUEUE_PORT } from "../../src/queue/queue.port.js";
import { bootApp } from "./app.js";
import { FakeQueue } from "./fake-queue.js";

let app: INestApplication;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ app, close } = await bootApp((b) => b.overrideProvider(QUEUE_PORT).useValue(new FakeQueue()), { OPENAPI_ENABLED: "true" }));
});
afterAll(async () => close());

it("documents every Phase 2 route in OpenAPI", async () => {
  const res = await request(app.getHttpServer()).get("/docs/openapi.json").expect(200);
  const paths = Object.keys(res.body.paths);
  for (const p of ["/auth/login", "/auth/refresh", "/auth/logout", "/leads", "/leads/{id}", "/leads/{id}/reassign", "/leads/{id}/contact", "/customers", "/customers/merge", "/customers/{id}", "/customers/{id}/timeline", "/customers/{id}/notes", "/leads/{id}/verify-match", "/reference", "/public/widgets/{widgetKey}"]) {
    expect(paths, p).toContain(p);
  }
  expect(res.body.paths["/leads"].post).toBeDefined(); // public intake shares the path
});

it("documents the Phase 3 routes and keeps the local photo store out of the contract", async () => {
  const res = await request(app.getHttpServer()).get("/docs/openapi.json").expect(200);
  const paths = Object.keys(res.body.paths);
  for (const p of ["/quotes", "/quotes/{id}", "/quotes/{id}/send", "/public/quotes/{token}", "/public/quotes/{token}/accept", "/public/quotes/{token}/decline", "/bookings", "/jobs", "/jobs/{id}", "/jobs/{id}/assignments", "/jobs/{id}/reschedule", "/jobs/{id}/transition", "/jobs/{id}/cancel", "/jobs/{id}/reopen", "/crew/jobs/today", "/crew/jobs/{id}/start", "/crew/jobs/{id}/finish", "/schedule/check", "/schedule/crew-suggestions", "/jobs/{jobId}/photos", "/jobs/{jobId}/photos/{photoId}/confirm", "/jobs/{jobId}/photos/{photoId}/url"]) {
    expect(paths, p).toContain(p);
  }
  expect(paths.some((p) => p.startsWith("/storage/local"))).toBe(false);
  expect(JSON.stringify(res.body)).toContain("schedule_conflict");
});

it("documents the Phase 4a invoice routes, with no delete and no edit", async () => {
  const res = await request(app.getHttpServer()).get("/docs/openapi.json").expect(200);
  for (const p of ["/invoices", "/invoices/{id}", "/invoices/{id}/send", "/invoices/{id}/void"]) expect(Object.keys(res.body.paths), p).toContain(p);
  expect(Object.keys(res.body.paths["/invoices"]).sort()).toEqual(["get", "post"]);
  expect(Object.keys(res.body.paths["/invoices/{id}"])).toEqual(["get"]);
  const text = JSON.stringify(res.body.paths["/invoices"]);
  for (const code of ["job_not_done", "job_has_invoice", "invoice_lines_from_quote", "job_has_no_quote"]) expect(text, code).toContain(code);
  expect(JSON.stringify(res.body.paths["/invoices/{id}/void"])).toContain("invoice_has_payments");
});

it("documents the Phase 4b payment routes and keeps the webhook out of the contract", async () => {
  const res = await request(app.getHttpServer()).get("/docs/openapi.json").expect(200);
  const paths = Object.keys(res.body.paths);
  for (const p of ["/invoices/{id}/payment-link", "/invoices/{id}/payments", "/payments", "/payments/{id}/cancel-link", "/payments/{id}/refunds", "/reconciliation", "/reconciliation/anomalies", "/reconciliation/anomalies/{id}/resolve"]) {
    expect(paths, p).toContain(p);
  }
  expect(paths.some((p) => p.startsWith("/webhooks"))).toBe(false);
  expect(JSON.stringify(res.body.paths["/payments/{id}/refunds"])).toContain("Idempotency-Key");
});

it("documents the Phase 4c pay routes", async () => {
  const res = await request(app.getHttpServer()).get("/docs/openapi.json").expect(200);
  const paths = Object.keys(res.body.paths);
  for (const p of ["/commission-rules", "/commission-rules/{id}/end", "/pay-runs", "/pay-runs/{id}", "/pay-statements/{id}", "/pay-statements/{id}/adjustments", "/pay-statements/{id}/adjustments/{lineId}", "/pay-statements/{id}/approve", "/pay-statements/{id}/mark-paid", "/me/pay-statements", "/jobs/{id}/payouts", "/jobs/{id}/assignments/{userId}/payout"]) {
    expect(paths, p).toContain(p);
  }
  expect(JSON.stringify(res.body.paths["/pay-statements/{id}/approve"])).toContain("pay_run_changed");
});
