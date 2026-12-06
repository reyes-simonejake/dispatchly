import type { ComponentType } from "react";
import { createBrowserRouter } from "react-router";
import { AppShell } from "@/components/shell/app-shell";
import type { RouteHandle } from "@/components/shell/breadcrumbs";
import type { RouteId } from "@/lib/nav";
import { AppError, HomeRedirect, ScreenError } from "./route-elements";

const handle = (routeId: RouteId): RouteHandle => ({ routeId });

/** Each screen is its own chunk, loaded on first visit. */
const screen = (load: () => Promise<{ default: ComponentType }>) => async () => ({ Component: (await load()).default });

export const router = createBrowserRouter([
  {
    element: <AppShell />,
    errorElement: <AppError />,
    children: [
      {
        errorElement: <ScreenError />,
        children: [
          { index: true, element: <HomeRedirect /> },
          { path: "dashboard", lazy: screen(() => import("@/routes/dashboard")), handle: handle("dashboard") },
          { path: "today", lazy: screen(() => import("@/routes/today")), handle: handle("today") },
          { path: "leads", lazy: screen(() => import("@/routes/leads")), handle: handle("leads") },
          { path: "calendar", lazy: screen(() => import("@/routes/calendar")), handle: handle("calendar") },
          { path: "jobs", lazy: screen(() => import("@/routes/jobs")), handle: handle("jobs") },
          { path: "customers", lazy: screen(() => import("@/routes/customers")), handle: handle("customers") },
          { path: "invoices", lazy: screen(() => import("@/routes/invoices")), handle: handle("invoices") },
          { path: "staff", lazy: screen(() => import("@/routes/staff")), handle: handle("staff") },
          { path: "settings", lazy: screen(() => import("@/routes/settings")), handle: handle("settings") },
          { path: "*", lazy: screen(() => import("@/routes/not-found")) },
        ],
      },
    ],
  },
]);
