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
