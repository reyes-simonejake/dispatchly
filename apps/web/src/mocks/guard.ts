import { delay, HttpResponse } from "msw";
import { PERSONA_HEADER, SCENARIO_HEADER } from "@/api/demo-headers";
import type { MockScenario, Persona } from "@/api/types";
import { getDb, save } from "./db";
import { advanceLive } from "./live";

/** Persona lookup, latency, the error scenario and city scope for every signed-in mock endpoint. */
export type Ctx = { persona: Persona; scenario: MockScenario; cityId: string | null };
export type Params = Record<string, string | readonly string[] | undefined>;
type Guarded = (ctx: Ctx, request: Request, params: Params) => Response | Promise<Response>;

export const problem = (status: number, title: string, code?: string) => HttpResponse.json({ status, title, ...(code ? { code } : {}) }, { status });

export function scenarioOf(request: Request): MockScenario {
  const value = request.headers.get(SCENARIO_HEADER);
  return value === "empty" || value === "error" || value === "slow" ? value : "live";
}

export const latency = (scenario: MockScenario) => delay(scenario === "slow" ? 2500 : 220 + Math.round(Math.random() * 180));

export function guarded(allowed: Persona["role"][] | "any", handler: Guarded) {
  return async ({ request, params }: { request: Request; params: Params }) => {
    const scenario = scenarioOf(request);
    await latency(scenario);
    const persona = getDb().personas.find((p) => p.id === request.headers.get(PERSONA_HEADER));
    if (!persona) return problem(401, "Please choose who you are to continue.");
    if (allowed !== "any" && !allowed.includes(persona.role)) {
      return problem(403, "You don’t have permission to see this.");
    }
    if (scenario === "error") return problem(500, "Something went wrong on our side.");
    if (scenario === "live" && advanceLive(getDb())) save();
    const requested = new URL(request.url).searchParams.get("cityId");
    // Managers are pinned to their city whatever they ask for.
    const cityId = persona.cityId ?? (requested && getDb().cities.some((c) => c.id === requested) ? requested : null);
    return handler({ persona, scenario, cityId }, request, params);
  };
}

export const inScope = (ctx: Ctx, cityId: string) => ctx.cityId === null || ctx.cityId === cityId;
export const MANAGERS: Persona["role"][] = ["ADMIN", "CITY_MANAGER"];
