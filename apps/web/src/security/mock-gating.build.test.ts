/**
 * SEC-09 regression: a build without VITE_USE_MOCKS must not contain the demo mock layer or the demo header.
 * Runs a real `vite build` (a few seconds) into the default dist/ folder, because the drop-mock-service-worker plugin
 * deletes dist/mockServiceWorker.js by that fixed path. dist/ is gitignored build output.
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { build } from "vite";

const root = fileURLToPath(new URL("../..", import.meta.url));
const dist = join(root, "dist");
const KEYS = ["VITE_USE_MOCKS", "VITE_API_URL"] as const;

describe("SEC-09: mock layer gating in production builds", () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of KEYS) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });
  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  const bundleText = () =>
    readdirSync(join(dist, "assets"))
      .filter((f) => f.endsWith(".js"))
      .map((f) => readFileSync(join(dist, "assets", f), "utf8"))
      .join("\n");

  it("a build with no flag has no service worker script, no setupWorker and no x-demo-persona header", async () => {
    await build({ root, mode: "production", logLevel: "silent" });
    expect(existsSync(join(dist, "mockServiceWorker.js"))).toBe(false);
    const js = bundleText();
    expect(js).not.toContain("setupWorker");
    expect(js).not.toContain("x-demo-persona");
  }, 180_000);

  it("VITE_USE_MOCKS=false behaves the same as no flag", async () => {
    process.env.VITE_USE_MOCKS = "false";
    await build({ root, mode: "production", logLevel: "silent" });
    expect(existsSync(join(dist, "mockServiceWorker.js"))).toBe(false);
    expect(bundleText()).not.toContain("x-demo-persona");
  }, 180_000);

  it("a demo build (VITE_USE_MOCKS=true) is the only one that carries the mock layer", async () => {
    process.env.VITE_USE_MOCKS = "true";
    await build({ root, mode: "production", logLevel: "silent" });
    expect(existsSync(join(dist, "mockServiceWorker.js"))).toBe(true);
    expect(bundleText()).toContain("x-demo-persona");
  }, 180_000);

  it("refuses VITE_USE_MOCKS=true together with VITE_API_URL (mocks must never point at a real API)", async () => {
    process.env.VITE_USE_MOCKS = "true";
    process.env.VITE_API_URL = "https://api.example.test";
    await expect(build({ root, mode: "production", logLevel: "silent" })).rejects.toThrow(/cannot be combined/);
  }, 60_000);
});
