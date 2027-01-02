import type { ComponentType } from "react";
import { createBrowserRouter } from "react-router";
import type { RouteId } from "@/lib/nav";
import { AppError, HomeRedirect, ScreenError } from "./route-elements";
import { SignedInApp } from "./session-gate";

/** Route metadata: which nav item a route belongs to. */
const handle = (routeId: RouteId) => ({ routeId });

/** Each screen is its own chunk, loaded on first visit. */
const screen = (load: () => Promise<{ default: ComponentType }>) => async () => ({ Component: (await load()).default });

export const router = createBrowserRouter([
  // The public booking form: no sign-in, no app shell.
  { path: "book", lazy: screen(() => import("@/routes/book")), errorElement: <AppError /> },
  // The demo's front door. Only in a demo build, so the real app has no such page.
  ...(__USE_MOCKS__ ? [{ path: "start", lazy: screen(() => import("@/routes/start")), errorElement: <AppError /> }] : []),
  // The customer's quote page: a secret link, no sign-in, no app shell.
  { path: "quote/:token", lazy: screen(() => import("@/routes/quote")), errorElement: <AppError /> },
  {
    element: <SignedInApp />,
    errorElement: <AppError />,
    children: [
      {
        errorElement: <ScreenError />,
        children: [
          { index: true, element: <HomeRedirect /> },
          { path: "dashboard", lazy: screen(() => import("@/routes/dashboard")), handle: handle("dashboard") },
          { path: "dashboard/ads", lazy: screen(() => import("@/routes/ads")), handle: handle("dashboard") },
          { path: "dashboard/ads/import", lazy: screen(() => import("@/routes/ads-import")), handle: handle("dashboard") },
          { path: "dashboard/operations", lazy: screen(() => import("@/routes/operations")), handle: handle("dashboard") },
          { path: "dashboard/money", lazy: screen(() => import("@/routes/money-owed")), handle: handle("dashboard") },
          { path: "today", lazy: screen(() => import("@/routes/today")), handle: handle("today") },
          { path: "today/:jobId", lazy: screen(() => import("@/routes/crew-job")), handle: handle("today") },
          { path: "leads", lazy: screen(() => import("@/routes/leads")), handle: handle("leads") },
          { path: "quotes", lazy: screen(() => import("@/routes/quotes")), handle: handle("quotes") },
          { path: "calendar", lazy: screen(() => import("@/routes/calendar")), handle: handle("calendar") },
          { path: "jobs", lazy: screen(() => import("@/routes/jobs")), handle: handle("jobs") },
          { path: "customers", lazy: screen(() => import("@/routes/customers")), handle: handle("customers") },
          { path: "invoices", lazy: screen(() => import("@/routes/invoices")), handle: handle("invoices") },
          { path: "invoices/payments", lazy: screen(() => import("@/routes/payments")), handle: handle("invoices") },
          { path: "invoices/books", lazy: screen(() => import("@/routes/books")), handle: handle("invoices") },
          { path: "pay", lazy: screen(() => import("@/routes/pay-runs")), handle: handle("pay") },
          { path: "pay/runs/:runId", lazy: screen(() => import("@/routes/pay-run")), handle: handle("pay") },
          { path: "pay/statements/:statementId", lazy: screen(() => import("@/routes/pay-statement")), handle: handle("pay") },
          { path: "pay/rules", lazy: screen(() => import("@/routes/pay-rules")), handle: handle("pay") },
          { path: "my-pay", lazy: screen(() => import("@/routes/my-pay")), handle: handle("mypay") },
          { path: "staff", lazy: screen(() => import("@/routes/staff")), handle: handle("staff") },
          { path: "settings", lazy: screen(() => import("@/routes/settings")), handle: handle("settings") },
          { path: "welcome", lazy: screen(() => import("@/routes/welcome")) },
          { path: "*", lazy: screen(() => import("@/routes/not-found")) },
        ],
      },
    ],
  },
]);
