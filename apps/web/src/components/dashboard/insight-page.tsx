import type { ReactNode } from "react";
import { PageHeader } from "@/components/page-header";
import { RouteGate } from "@/routes/route-gate";
import { InsightTabs } from "./insight-tabs";

/** The frame every dashboard screen shares: who may see it, the heading, the screen tabs and the filters. */
export function InsightGate({ children }: { children: ReactNode }) {
  return <RouteGate routeId="dashboard">{children}</RouteGate>;
}

export function InsightHeader({ title, description, actions, filters }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; filters?: ReactNode }) {
  return (
    <>
      <PageHeader title={title} description={description} actions={actions} />
      <div className="flex flex-col gap-3 xl:flex-row xl:items-start xl:justify-between">
        <InsightTabs />
        {filters}
      </div>
    </>
  );
}

/** One short, plain note above the figures. */
export function Note({ icon, children, action }: { icon: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <div role="note" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl bg-accent-soft px-4 py-3 text-sm [&_svg]:size-4.5 [&_svg]:shrink-0">
      {icon}
      <p className="min-w-0 flex-1 basis-60">{children}</p>
      {action}
    </div>
  );
}
