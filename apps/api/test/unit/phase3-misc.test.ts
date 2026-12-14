import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mapDatabaseError } from "../../src/common/db-errors.js";
import { bodyTypeAllowed, jsonOnly } from "../../src/common/json-only.js";
import { dayWindow } from "../../src/jobs/crew.service.js";
import { LocalStorage } from "../../src/photos/local-storage.js";
import { verifyLocalToken } from "../../src/photos/photo-rules.js";
import { QuoteExpiryProcessor } from "../../src/quotes/quote-expiry.js";

const co = "0a000000-0000-4000-8000-000000000001";
const job = "0b000000-0000-4000-8000-000000000002";
const photo = "0c000000-0000-4000-8000-000000000003";
const key = `jobs/${co}/${job}/${photo}.jpg`;
const SECRET = "storage-test-key-" + "z".repeat(20);

describe("database error mapping for phase 3", () => {
  const trig = (message: string) => mapDatabaseError({ code: "P2010", meta: { code: "23514" }, message });
  it("23P01 is a 409 schedule_conflict and never echoes the database text", () => {
    const m = mapDatabaseError({ code: "P2010", meta: { code: "23P01" }, message: "user 0a is already booked between ... (job 0b)" });
    expect(m).toMatchObject({ status: 409, code: "schedule_conflict" });
    expect(JSON.stringify(m)).not.toContain("0b");
  });
  it.each([
    ["job abc-123 cannot move from SCHEDULED to DONE", 409, "job_invalid_transition"],
    ["quote abc-1 cannot move from ACCEPTED to SENT", 409, "quote_invalid_transition"],
    ["quote abc-1 has expired and cannot be accepted", 409, "quote_expired"],
    ["quote abc-1 is no longer a draft: its price, city and token are frozen", 409, "quote_frozen"],
    ["booking abc-1 needs an ACCEPTED quote", 409, "quote_not_accepted"],
    ["booking abc-1 does not match the customer and city of its quote", 422, "quote_mismatch"],
    ["job abc-1 cannot be DONE with an incomplete checklist", 409, "job_checklist_incomplete"],
    ["job abc-1 cannot be DONE without its checklist (the service has a template)", 409, "job_checklist_missing"],
    ["job abc-1 already has 40 photos", 409, "photo_limit_reached"],
  ])("23514 %s", (message, status, code) => expect(trig(message)).toMatchObject({ status, code }));
  it("42501 'only a manager reopens' is a 403 job_reopen_forbidden; other 42501 stay generic", () => {
    expect(mapDatabaseError({ code: "P2010", meta: { code: "42501" }, message: "only a manager reopens job x" })).toMatchObject({ status: 403, code: "job_reopen_forbidden" });
    expect(mapDatabaseError({ code: "P2010", meta: { code: "42501" }, message: "new row violates row-level security policy" })).toMatchObject({ status: 403, code: "forbidden" });
  });
  it("22023 nothing to override is a 409", () => {
    expect(mapDatabaseError({ code: "P2010", meta: { code: "22023" }, message: "nothing to override: no conflict" })).toMatchObject({ status: 409, code: "nothing_to_override" });
  });
});

describe("json-only keeps its rule except the signed local upload", () => {
  it("still refuses an image body anywhere else, even on PUT", () => {
    expect(bodyTypeAllowed("PUT", "image/jpeg", true)).toBe(false);
    const res = { status: vi.fn().mockReturnThis(), type: vi.fn().mockReturnThis(), send: vi.fn() };
    const next = vi.fn();
    jsonOnly({ method: "PUT", path: "/jobs/x/photos", headers: { "content-type": "image/jpeg", "content-length": "5" } } as never, res as never, next);
    expect(res.status).toHaveBeenCalledWith(415);
    expect(next).not.toHaveBeenCalled();
  });
  it("lets PUT /storage/local/<token> through, and only PUT", () => {
    const next = vi.fn();
    jsonOnly({ method: "PUT", path: "/storage/local/abc.def", headers: { "content-type": "image/jpeg", "content-length": "5" } } as never, {} as never, next);
    expect(next).toHaveBeenCalledTimes(1);
    const res = { status: vi.fn().mockReturnThis(), type: vi.fn().mockReturnThis(), send: vi.fn() };
    jsonOnly({ method: "POST", path: "/storage/local/abc.def", headers: { "content-type": "image/jpeg", "content-length": "5" } } as never, res as never, vi.fn());
    expect(res.status).toHaveBeenCalledWith(415);
  });
});

describe("dayWindow (crew 'today')", () => {
  it("is the local calendar day in the city's zone, as UTC", () => {
    const { from, to } = dayWindow(new Date("2026-12-14T20:00:00Z"), "Asia/Manila"); // 04:00 on the 15th in Manila
    expect(from.toISOString()).toBe("2026-12-14T16:00:00.000Z");
    expect(to.toISOString()).toBe("2026-12-15T16:00:00.000Z");
  });
  it("a zone with DST makes a 23 or 25 hour day, not a wrong one", () => {
    const { from, to } = dayWindow(new Date("2026-03-08T20:00:00Z"), "America/New_York"); // US spring forward
    expect((to.getTime() - from.getTime()) / 3_600_000).toBe(23);
  });
});

describe("QuoteExpiryProcessor", () => {
  it("expires for the company in the payload and nothing else", async () => {
    const expireDue = vi.fn(async () => 3);
    const p = new QuoteExpiryProcessor({ expireDue } as never);
    expect(await p.handle("quote-sweep", { companyId: co })).toEqual({ expired: 3 });
    expect(expireDue).toHaveBeenCalledWith(co, expect.any(Date));
  });
  it("rejects an unknown job and a malformed payload (it came out of Redis)", async () => {
    const p = new QuoteExpiryProcessor({ expireDue: vi.fn() } as never);
    await expect(p.handle("other", {})).rejects.toThrow("Unknown job");
    await expect(p.handle("quote-sweep", { companyId: "not-a-uuid" })).rejects.toThrow();
  });
});

describe("LocalStorage", () => {
  let dir: string;
  let store: LocalStorage;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "dispatchly-photos-"));
    store = new LocalStorage(dir, SECRET, () => 1_800_000_000_000);
  });
  afterAll(async () => rm(dir, { recursive: true, force: true }));

  it("signs ONE key for at most the asked time, binding type and size", async () => {
    const up = await store.signUpload({ key, contentType: "image/jpeg", maxBytes: 100, expiresInSec: 300 });
    expect(up.method).toBe("PUT");
    expect(up.expiresAt.getTime() - 1_800_000_000_000).toBe(300_000);
    expect(up.headers).toEqual({ "content-type": "image/jpeg" });
    const claims = verifyLocalToken(up.url.replace("/storage/local/", ""), SECRET, 1_800_000_000_000);
    expect(claims).toMatchObject({ op: "put", key, max: 100, ct: "image/jpeg" });
  });
  it("refuses to sign anything that is not a well-formed key (no prefix, no traversal)", async () => {
    await expect(store.signDownload({ key: `jobs/${co}/`, expiresInSec: 60 })).rejects.toThrow();
    await expect(store.signDownload({ key: `jobs/${co}/${job}/../../../x.jpg`, expiresInSec: 60 })).rejects.toThrow();
  });
  it("writes within the cap, stops past it and leaves no partial file", async () => {
    expect(await store.writeStream(key, Readable.from([Buffer.from("abc"), Buffer.from("def")]), 10)).toEqual({ sizeBytes: 6 });
    expect((await store.stat(key))?.sizeBytes).toBe(6);
    expect((await store.readHead(key, 3))?.toString()).toBe("abc");
    const other = `jobs/${co}/${job}/0d000000-0000-4000-8000-000000000004.png`;
    expect(await store.writeStream(other, Readable.from([Buffer.alloc(8), Buffer.alloc(8)]), 10)).toBe("too_large");
    expect(await store.stat(other)).toBeNull();
    await expect(stat(join(dir, other))).rejects.toThrow();
  });
  it("is write-once: a second write to the same key is refused and keeps the first bytes (SEC-29)", async () => {
    expect(await store.writeStream(key, Readable.from([Buffer.from("<html>")]), 10)).toBe("exists");
    expect((await store.readHead(key, 6))?.toString()).toBe("abcdef");
    const { readdir } = await import("node:fs/promises");
    expect((await readdir(join(dir, `jobs/${co}/${job}`))).filter((f) => f.endsWith(".part"))).toEqual([]);
  });
  it("removes an object and answers null for a missing one", async () => {
    await store.remove(key);
    expect(await store.stat(key)).toBeNull();
    expect(await store.readHead(key, 4)).toBeNull();
    await store.remove(key); // not an error
  });
});
