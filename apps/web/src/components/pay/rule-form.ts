/** The new-rule form: what a person types, checked and turned into the contract's input. No floating point on money. */
import { areTiersValid, COMMISSION_MAX_TIERS, type CreateCommissionRuleInput, type CommissionTerms, type CommissionTier } from "@dispatchly/shared";
import { z } from "zod";
import { hasMisplacedComma, parsePesos } from "@/lib/money-input";
import { localDay, momentFor } from "@/lib/pay-words";

/** "12.5" -> 1250 basis points; null when it is not a percentage from 0 to 100. */
export function parsePercent(text: string): number | null {
  const match = /^(\d{1,3})(?:\.(\d{0,2}))?$/.exec(text.trim().replace(/\s*%$/, ""));
  if (!match) return null;
  const bps = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return bps <= 10_000 ? bps : null;
}

export const ANY = "any";
export const RuleForm = z
  .object({
    serviceId: z.string(),
    role: z.enum([ANY, "STAFF", "CITY_MANAGER"]),
    kind: z.enum(["PERCENT", "FLAT", "TIERED"]),
    rate: z.string(),
    flat: z.string(),
    /** Each step but the last has a top; the last takes everything above. */
    tiers: z.array(z.object({ upTo: z.string(), rate: z.string() })).max(COMMISSION_MAX_TIERS),
    start: z.string().min(1, "Choose a date."),
  })
  .superRefine((v, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });
    const badPercent = "Enter a percentage from 0 to 100.";
    if (v.start && v.start < localDay()) issue(["start"], "A rule can’t start in the past.");
    if (v.kind === "PERCENT" && parsePercent(v.rate) === null) issue(["rate"], badPercent);
    if (v.kind === "FLAT" && (hasMisplacedComma(v.flat) || parsePesos(v.flat) === null)) issue(["flat"], "Enter the amount in pesos.");
    if (v.kind !== "TIERED") return;
    let previous = 0;
    v.tiers.forEach((t, i) => {
      if (parsePercent(t.rate) === null) issue(["tiers", i, "rate"], badPercent);
      if (i === v.tiers.length - 1) return;
      const top = parsePesos(t.upTo);
      if (top === null || top <= previous) issue(["tiers", i, "upTo"], i === 0 ? "Enter an amount above zero." : "Make this more than the step before.");
      else previous = top;
    });
  });
export type RuleForm = z.infer<typeof RuleForm>;

/** The terms typed so far, or null while they are not complete. */
export function termsFrom(v: Pick<RuleForm, "kind" | "rate" | "flat" | "tiers">): CommissionTerms | null {
  if (v.kind === "PERCENT") {
    const rateBps = parsePercent(v.rate);
    return rateBps === null ? null : { kind: "PERCENT", rateBps };
  }
  if (v.kind === "FLAT") {
    const flatMinor = parsePesos(v.flat);
    return flatMinor === null ? null : { kind: "FLAT", flatMinor };
  }
  const tiers: CommissionTier[] = [];
  for (const [i, t] of v.tiers.entries()) {
    const rateBps = parsePercent(t.rate);
    const toMinor = i === v.tiers.length - 1 ? null : parsePesos(t.upTo);
    if (rateBps === null || (toMinor === null && i !== v.tiers.length - 1)) return null;
    tiers.push({ fromMinor: tiers[i - 1]?.toMinor ?? 0, toMinor, rateBps });
  }
  return areTiersValid(tiers) ? { kind: "TIERED", tiers } : null;
}

/** The contract's shape for a form that passed. */
export function toInput(v: RuleForm, now = Date.now()): CreateCommissionRuleInput {
  const base = { serviceId: v.serviceId === ANY ? null : v.serviceId, role: v.role === ANY ? null : v.role, effectiveFrom: momentFor(v.start, now) };
  return { ...base, ...(termsFrom(v) as CommissionTerms) } as CreateCommissionRuleInput;
}
