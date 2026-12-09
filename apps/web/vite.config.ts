/// <reference types="vitest/config" />
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

/**
 * One flag decides whether the in-browser mock API (MSW) and the demo request headers exist.
 *   VITE_USE_MOCKS=true   on (a demo build)
 *   VITE_USE_MOCKS=false  off
 *   unset                 on only for `vite dev` without VITE_API_URL; always off in a build
 * A production build never gets the mock layer unless someone asks for it by name.
 */
export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, fileURLToPath(new URL(".", import.meta.url)), "VITE_");
  const apiUrl = env.VITE_API_URL ?? "";
  const flag = env.VITE_USE_MOCKS;
  if (flag === "true" && apiUrl) {
    throw new Error("VITE_USE_MOCKS=true cannot be combined with VITE_API_URL: the demo mock layer must never point at a real API. Unset one of them.");
  }
  const useMocks = flag === "true" || (flag === undefined && command === "serve" && !apiUrl);

  /** MSW's worker script lives in public/ for dev; keep it out of builds that run without mocks. */
  let outDir = fileURLToPath(new URL("./dist", import.meta.url));
  const dropWorkerScript: Plugin = {
    name: "drop-mock-service-worker",
    apply: "build",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    closeBundle: async () => {
      if (!useMocks) await rm(resolve(outDir, "mockServiceWorker.js"), { force: true });
    },
  };

  return {
    plugins: [react(), tailwindcss(), dropWorkerScript],
    define: { __USE_MOCKS__: JSON.stringify(useMocks) },
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
      },
    },
    server: { port: 5173 },
    test: {
      environment: "node",
    },
  };
});
