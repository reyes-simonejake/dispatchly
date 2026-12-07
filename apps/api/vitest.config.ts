import { fileURLToPath } from "node:url";
import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

// Unit tests: no Postgres, no Redis, no Docker. SWC (not esbuild) so Nest decorator metadata is emitted.
export default defineConfig({
  plugins: [swc.vite({ module: { type: "es6" } })],
  resolve: {
    // Test against the contract's source so `pnpm --filter @dispatchly/api test` works before shared is built.
    alias: { "@dispatchly/shared": fileURLToPath(new URL("../../packages/shared/src/index.ts", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "test/unit/**/*.test.ts"],
    setupFiles: ["./test/setup.ts"],
  },
});
