import { JobStatus } from "@dispatchly/shared";
import { delay, http, HttpResponse } from "msw";
import { z } from "zod";
import { PERSONA_HEADER, SCENARIO_HEADER } from "@/api/demo-headers";
import { CompanySettingsInput } from "@/api/schemas";
import type { DashboardSummary, Job, MockScenario, Persona } from "@/api/types";
import { getDb, resetDb, save } from "./db";

/**
 * Mock API. It enforces role and city scoping itself, the same way the real API
 * must (SPEC §3, §6), so the UI never filters data for authorization.
 */

type Ctx = { persona: Persona; scenario: MockScenario };
type Guarded = (ctx: Ctx, request: Request, params: Record<string, string | readonly string[] | undefined>) => Response | Promise<Response>;

const problem = (status: number, title: string) => HttpResponse.json({ status, title }, { status });

function scenarioOf(request: Request): MockScenario {
  const value = request.headers.get(SCENARIO_HEADER);
  return value === "empty" || value === "error" || value === "slow" ? value : "live";
}

/** Wraps a handler with persona lookup, latency and the error scenario. */
function guarded(allowed: Persona["role"][] | "any", handler: Guarded) {
  return async ({ request, params }: { request: Request; params: Record<string, string | readonly string[] | undefined> }) => {
    const scenario = scenarioOf(request);
    await delay(scenario === "slow" ? 2500 : 250 + Math.round(Math.random() * 200));
    const persona = getDb().personas.find((p) => p.id === request.headers.get(PERSONA_HEADER));
    if (!persona) return problem(401, "Choose a demo role to continue.");
    if (allowed !== "any" && !allowed.includes(persona.role)) {
      return problem(403, "Your role does not have access to this data.");
    }
    if (scenario === "error") return problem(500, "The mock API was set to fail. Switch the scenario back to live data.");
    return handler({ persona, scenario }, request, params);
  };
}

/** City scope: admin sees all cities, everyone else sees only their own. */
const inScope = (persona: Persona, cityId: string) => persona.cityId === null || persona.cityId === cityId;

const MANAGERS: Persona["role"][] = ["ADMIN", "CITY_MANAGER"];

function visibleJobs(persona: Persona): Job[] {
  const jobs = getDb().jobs.filter((job) =>
    persona.role === "STAFF" || persona.role === "SUBCONTRACTOR" ? job.assigneeId === persona.id : inScope(persona, job.cityId),
  );
  // Subcontractors never see internal pricing (SPEC §6 rule 6).
  return persona.role === "SUBCONTRACTOR" ? jobs.map(({ priceMinor: _omit, ...job }) => job) : jobs;
}

const StatusPatch = z.object({ status: JobStatus });

export const handlers = [
  // Personas are public in the demo: the role switcher needs them before "login".
  http.get("/api/demo/personas", async () => {
    await delay(150);
    return HttpResponse.json(getDb().personas);
  }),

  http.post("/api/demo/reset", async () => {
    resetDb();
    await delay(150);
    return new HttpResponse(null, { status: 204 });
  }),

  http.get(
    "/api/reference",
    guarded("any", ({ persona, scenario }) => {
      if (scenario === "empty") return HttpResponse.json({ cities: [], services: [], people: [] });
      const db = getDb();
      const people = db.staff
        .filter((s) => (persona.role === "SUBCONTRACTOR" || persona.role === "STAFF" ? s.id === persona.id : inScope(persona, s.cityId)))
        .map(({ id, name }) => ({ id, name }));
      return HttpResponse.json({ cities: db.cities, services: db.services, people });
    }),
  ),

  http.get(
    "/api/dashboard",
    guarded(MANAGERS, ({ persona, scenario }) => {
      const db = getDb();
      const now = Date.now();
      const leads = db.leads.filter((l) => inScope(persona, l.cityId));
      const jobs = db.jobs.filter((j) => inScope(persona, j.cityId));
      const open = leads.filter((l) => l.status === "NEW" || l.status === "ASSIGNED");
      const empty = scenario === "empty";
      const summary: DashboardSummary = {
        periodLabel: "Last 30 days",
        revenueMinor: empty ? 0 : jobs.filter((j) => j.status === "PAID" || j.status === "DONE").reduce((sum, j) => sum + (j.priceMinor ?? 0), 0),
        jobsCompleted: empty ? 0 : jobs.filter((j) => j.status === "DONE" || j.status === "PAID").length,
        openLeads: empty ? 0 : open.length,
        leadsBreachingSla: empty ? 0 : open.filter((l) => Date.parse(l.slaDueAt) < now).length,
        medianFirstResponseMinutes: empty ? null : 11,
      };
      return HttpResponse.json(summary);
    }),
  ),

  http.get(
    "/api/leads",
    guarded(MANAGERS, ({ persona, scenario }) =>
      HttpResponse.json(scenario === "empty" ? [] : getDb().leads.filter((l) => inScope(persona, l.cityId))),
    ),
  ),

  http.get(
    "/api/customers",
    guarded(MANAGERS, ({ persona, scenario }) =>
      HttpResponse.json(scenario === "empty" ? [] : getDb().customers.filter((c) => inScope(persona, c.cityId))),
    ),
  ),

  http.get(
    "/api/staff",
    guarded(MANAGERS, ({ persona, scenario }) =>
      HttpResponse.json(scenario === "empty" ? [] : getDb().staff.filter((s) => inScope(persona, s.cityId))),
    ),
  ),

  http.get(
    "/api/invoices",
    guarded(["ADMIN", "CITY_MANAGER", "SUBCONTRACTOR"], ({ persona, scenario }) => {
      // Subcontractor self-billing invoices are a Phase 4 entity; none exist yet.
      if (scenario === "empty" || persona.role === "SUBCONTRACTOR") return HttpResponse.json([]);
      return HttpResponse.json(getDb().invoices.filter((i) => inScope(persona, i.cityId)));
    }),
  ),

  http.get(
    "/api/jobs",
    guarded("any", ({ persona, scenario }, request) => {
      if (scenario === "empty") return HttpResponse.json([]);
      const url = new URL(request.url);
      const from = url.searchParams.get("from");
      const to = url.searchParams.get("to");
      const jobs = visibleJobs(persona)
        .filter((j) => (!from || j.startsAt >= from) && (!to || j.startsAt < to))
        .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
      return HttpResponse.json(jobs);
    }),
  ),

  http.patch(
    "/api/jobs/:id/status",
    guarded("any", async ({ persona }, request, params) => {
      const parsed = StatusPatch.safeParse(await request.json());
      if (!parsed.success) return problem(400, "Status must be a job status.");
      const job = visibleJobs(persona).find((j) => j.id === params.id);
      if (!job) return problem(404, "Job not found.");
      const stored = getDb().jobs.find((j) => j.id === job.id);
      if (!stored) return problem(404, "Job not found.");
      stored.status = parsed.data.status;
      save();
      const { priceMinor, ...rest } = stored;
      return HttpResponse.json(persona.role === "SUBCONTRACTOR" ? rest : { ...rest, priceMinor });
    }),
  ),

  http.get(
    "/api/settings",
    guarded(["ADMIN"], () => HttpResponse.json(getDb().settings)),
  ),

  http.put(
    "/api/settings",
    guarded(["ADMIN"], async (_ctx, request) => {
      const parsed = CompanySettingsInput.safeParse(await request.json());
      if (!parsed.success) return problem(400, "Settings are not valid.");
      const db = getDb();
      db.settings = { ...db.settings, ...parsed.data };
      save();
      return HttpResponse.json(db.settings);
    }),
  ),
];
