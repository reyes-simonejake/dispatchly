import { hash } from "@node-rs/argon2";
import { describe, expect, it } from "vitest";
import { PasswordService } from "../../src/auth/password.service.js";

describe("PasswordService", () => {
  const svc = new PasswordService();

  it("accepts the right password and rejects the wrong one", async () => {
    const h = await hash("correct horse battery");
    expect(await svc.verify(h, "correct horse battery")).toBe(true);
    expect(await svc.verify(h, "correct horse batterY")).toBe(false);
  });

  it("treats a malformed or disabled hash as a failed login, never an exception", async () => {
    expect(await svc.verify("!seed-admin-login-disabled-on-non-local-database", "x")).toBe(false);
    expect(await svc.verify("$argon2id$garbage", "x")).toBe(false);
    expect(await svc.verify("", "x")).toBe(false);
  });

  it("runs a real verification even when the user does not exist, and still fails", async () => {
    const started = performance.now();
    expect(await svc.verifyOrDecoy(null, "whatever")).toBe(false);
    const missing = performance.now() - started;
    const h = await hash("pw-for-timing-check");
    const s2 = performance.now();
    await svc.verifyOrDecoy(h, "not-it");
    const present = performance.now() - s2;
    // same order of magnitude (a decoy that skipped the work would be ~0 ms)
    expect(missing).toBeGreaterThan(present / 10);
    expect(await svc.verifyOrDecoy("not-a-hash", "x")).toBe(false);
  });
});
