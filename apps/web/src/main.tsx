import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router/dom";
import { Providers } from "./app/providers";
import { router } from "./app/router";
import "./index.css";

async function startMocks() {
  // Opt in: the mock layer exists only when the build was made with it (see vite.config.ts).
  if (!__USE_MOCKS__) return;
  const { worker } = await import("./mocks/browser");
  await worker.start({ quiet: true, onUnhandledFrame: "bypass" });
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

void startMocks().then(() => {
  createRoot(root).render(
    <StrictMode>
      <Providers>
        <RouterProvider router={router} />
      </Providers>
    </StrictMode>,
  );
});
