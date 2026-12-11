import type { MessageKind } from "@dispatchly/shared";
import type { Tx } from "../db/db-context.service.js";
import { maskEmail } from "./mask.js";

export interface Recipient {
  id: string;
  email: string;
}

interface LeadRef {
  id: string;
  companyId: string;
  cityId: string;
}

const TEMPLATES = {
  SLA_BREACH_ALERT: { template: "lead.sla-breach", subject: "A lead missed its response time" },
  LEAD_REASSIGNED: { template: "lead.reassigned", subject: "A lead was reassigned to you" },
} as const satisfies Partial<Record<MessageKind, { template: string; subject: string }>>;

export type LeadNotificationKind = keyof typeof TEMPLATES;

/** Pure. The idempotency key: one message per kind, lead, occasion and recipient. */
export const messageDedupeKey = (kind: LeadNotificationKind, leadId: string, occasion: string | number, userId: string) =>
  `${kind === "SLA_BREACH_ALERT" ? "sla-alert" : "lead-reassigned"}:${leadId}:${occasion}:${userId}`;

/**
 * Writes in-app messages to staff about a lead, in the caller's transaction (demo mode: the log row IS the delivery,
 * nothing leaves the system). A repeated job is skipped by ON CONFLICT on the dedupe key: a plain insert would raise
 * 23505 and abort the whole transaction. Bodies hold staff names only: no customer data, free text, link or code.
 * Never a manager's reason (SEC-17). The database refuses STAFF writes (SEC-27): a message caused by a staff action
 * must be written from a SYSTEM context (a queue job or runAsSystem). No staff action sends one today.
 */
export async function insertLeadMessages(
  tx: Tx,
  m: { kind: LeadNotificationKind; lead: LeadRef; recipients: readonly Recipient[]; body: string; occasion: string | number; actorId?: string | null; at: Date },
): Promise<void> {
  if (m.recipients.length === 0) return;
  await tx.message.createMany({
    data: m.recipients.map((r) => ({
      companyId: m.lead.companyId,
      cityId: m.lead.cityId,
      leadId: m.lead.id,
      kind: m.kind,
      channel: "IN_APP" as const,
      status: "SENT" as const,
      ...TEMPLATES[m.kind],
      recipientUserId: r.id,
      recipientMasked: maskEmail(r.email),
      body: m.body.slice(0, 4000),
      dedupeKey: messageDedupeKey(m.kind, m.lead.id, m.occasion, r.id),
      actorId: m.actorId ?? null,
      sentAt: m.at,
    })),
    skipDuplicates: true,
  });
}

/** Who hears about a missed response time: the city's managers, or the company admins when the city has none. */
export async function slaAlertRecipients(tx: Tx, companyId: string, cityId: string): Promise<Array<Recipient & { name: string }>> {
  const select = { id: true, email: true, name: true } as const;
  const base = { companyId, active: true, deletedAt: null };
  const managers = await tx.user.findMany({ where: { ...base, role: "CITY_MANAGER", cities: { some: { cityId } } }, select, orderBy: { name: "asc" } });
  return managers.length > 0 ? managers : tx.user.findMany({ where: { ...base, role: "ADMIN" }, select, orderBy: { name: "asc" } });
}
