import { CrewJobPage } from "@/components/crew/crew-job-page";
import { RouteGate } from "./route-gate";

export default function CrewJobRoute() {
  return (
    <RouteGate routeId="today">
      <CrewJobPage />
    </RouteGate>
  );
}
