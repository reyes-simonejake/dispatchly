import type { Lead } from "@/api/types";
import { FIRST, LAST, type MockDb } from "./fixtures";
import { sweepSla } from "./routing";

/**
 * Makes the demo feel live without a server: on each request, time-based events that
 * "should" have happened since the last request are applied to the mock database.
 *   - a new lead arrives every 45 to 90 s (the inbox, dashboard and bell update)
 *   - jobs move to in progress at their start time and to done at their end time
 *   - a job a person started or moved early stays in progress until its end time
 * SLA countdowns tick on the client clock, so a lead tips into "late" on its own.
 */
const LIVE_KEY = "dispatchly.mock-live";
const CHANNELS: Lead["source"]["channel"][] = ["GOOGLE_ADS", "META_ADS", "ORGANIC", "REFERRAL", "DIRECT"];
const CAMPAIGN: Partial<Record<Lead["source"]["channel"], string>> = { GOOGLE_ADS: "Deep clean, spring", META_ADS: "Move-out offer" };

interface LiveState {
  nextLeadAt: number;
  count: number;
}

function readState(now: number): LiveState {
  try {
    const raw = sessionStorage.getItem(LIVE_KEY);
    if (raw) return JSON.parse(raw) as LiveState;
  } catch {
    /* fall through */
  }
  return { nextLeadAt: now + 45_000, count: 0 };
}

const pick = <T,>(list: T[], n: number): T => list[Math.abs(n) % list.length] as T;

/** Applies due events; returns true when the database changed and needs saving. */
export function advanceLive(db: MockDb, now = Date.now()): boolean {
  let changed = sweepSla(db, now);

  for (const j of db.jobs) {
    const start = Date.parse(j.startsAt);
    const end = Date.parse(j.endsAt);
    if (j.status === "SCHEDULED" && start <= now && end > now && start > now - 86_400_000) {
      j.status = "IN_PROGRESS";
      changed = true;
    } else if (j.status === "IN_PROGRESS" && end <= now) {
      j.status = "DONE";
      changed = true;
    }
  }

  const state = readState(now);
  // At most one new lead per request, so a long-closed tab doesn't flood the inbox.
  if (now >= state.nextLeadAt) {
    const n = state.count + db.leads.length;
    const city = pick(db.cities, n * 7);
    const service = pick(db.services, n * 3);
    const channel = pick(CHANNELS, n * 5);
    const owners = db.staff.filter((s) => s.active && s.kind !== "CITY_MANAGER" && s.cityId === city.id && s.serviceIds.includes(service.id));
    const name = `${pick(FIRST, n * 13 + 5)} ${pick(LAST, n * 11 + 3)}`;
    const createdAt = new Date(now).toISOString();
    // Next number after the highest existing one (LD-<n> in the UI), so it never collides, even after a reload.
    const nextNo = db.leads.reduce((max, l) => Math.max(max, Number(/^lead-(\d+)$/.exec(l.id)?.[1] ?? 0)), 0) + 1;
    db.leads.unshift({
      id: `lead-${nextNo}`,
      customerName: name,
      phone: `+63 9${String(10 + ((n * 37) % 80))} ${String((n * 7919) % 1000).padStart(3, "0")} ${String((n * 104729) % 10000).padStart(4, "0")}`,
      email: n % 4 === 0 ? null : `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@example.ph`,
      cityId: city.id,
      serviceId: service.id,
      status: owners.length ? "ASSIGNED" : "NEW",
      source: { channel, campaign: CAMPAIGN[channel] },
      assigneeId: owners.length ? pick(owners, n).id : null,
      createdAt,
      slaDueAt: new Date(now + 15 * 60_000).toISOString(),
      firstReplyAt: null,
    });
    state.count += 1;
    state.nextLeadAt = now + 45_000 + ((n * 7_919) % 45_000);
    changed = true;
  }
  sessionStorage.setItem(LIVE_KEY, JSON.stringify(state));
  return changed;
}
