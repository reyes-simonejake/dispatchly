import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router/dom";
import { Providers } from "./app/providers";
import { router } from "./app/router";
import "./index.css";

async function startMocks() {
  // The mock layer runs unless explicitly turned off (when the real API is ready).
  if (import.meta.env.VITE_USE_MOCKS === "false") return;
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
