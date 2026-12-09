import type { LeadSla, SlaState } from "@dispatchly/shared";
import type { Prisma } from "@prisma/client";

/** Under this many minutes left, a lead is "due soon". */
export const DUE_SOON_MINUTES = 5;

export interface SlaInput {
  status: string;
  createdAt: Date;
  slaDueAt: Date | null;
  firstContactAt: Date | null;
  slaBreachedAt: Date | null;
}

const CLOSED = ["BOOKED", "LOST"];

/** Pure. Rounds away from zero so "0 minutes left" never shows while there is still time, or after it ran out. */
function minutesAwayFromZero(ms: number): number {
  return ms >= 0 ? Math.ceil(ms / 60_000) : -Math.ceil(-ms / 60_000);
}

/** Pure. The first-contact clock of a lead at `now`. */
export function computeSla(lead: SlaInput, now: Date): LeadSla {
  const dueAt = lead.slaDueAt ? lead.slaDueAt.toISOString() : null;
  const breachedAt = lead.slaBreachedAt ? lead.slaBreachedAt.toISOString() : null;
  if (lead.firstContactAt) {
    return {
      state: "MET",
      dueAt,
      minutesLeft: null,
      breachedAt,
      firstResponseMinutes: Math.max(0, Math.floor((lead.firstContactAt.getTime() - lead.createdAt.getTime()) / 60_000)),
    };
  }
  if (!lead.slaDueAt || CLOSED.includes(lead.status)) {
    return { state: "NONE", dueAt, minutesLeft: null, breachedAt, firstResponseMinutes: null };
  }
  const ms = lead.slaDueAt.getTime() - now.getTime();
  const state: SlaState = ms < 0 ? "BREACHED" : ms <= DUE_SOON_MINUTES * 60_000 ? "DUE_SOON" : "ON_TRACK";
  return { state, dueAt, minutesLeft: minutesAwayFromZero(ms), breachedAt, firstResponseMinutes: null };
}

/**
 * Pure. The database filter for `sla=A,B`: the same states `computeSla` reports, so a tab's count and its rows agree.
 * An "open" lead is one awaiting first contact with a deadline that is not closed (BOOKED, LOST).
 */
export function slaWhere(states: readonly SlaState[], now: Date): Prisma.LeadWhereInput {
  const soon = new Date(now.getTime() + DUE_SOON_MINUTES * 60_000);
  const open: Prisma.LeadWhereInput = { firstContactAt: null, slaDueAt: { not: null }, status: { notIn: CLOSED as never } };
  const byState: Record<SlaState, Prisma.LeadWhereInput> = {
    MET: { firstContactAt: { not: null } },
    NONE: { firstContactAt: null, OR: [{ slaDueAt: null }, { status: { in: CLOSED as never } }] },
    BREACHED: { ...open, slaDueAt: { lt: now } },
    DUE_SOON: { ...open, slaDueAt: { gte: now, lte: soon } },
    ON_TRACK: { ...open, slaDueAt: { gt: soon } },
  };
  return { OR: [...new Set(states)].map((s) => byState[s]) };
}
