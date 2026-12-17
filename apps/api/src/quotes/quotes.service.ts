import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  type AcceptQuoteInput,
  computeQuoteMoney,
  type CreateQuoteInput,
  type DeclineQuoteInput,
  discountReasonProblem,
  type Paged,
  type PublicQuote,
  type Quote,
  type QuoteListQuery,
  type SendQuoteInput,
  type UpdateQuoteInput,
} from "@dispatchly/shared";
import { Prisma } from "@prisma/client";
import type { Principal } from "../auth/principal.js";
import { tooManyRequests } from "../common/rate-limit.guard.js";
import { ProblemException } from "../common/problem-details.js";
import { AuditService } from "../db/audit.service.js";
import { DbContextService, type Tx } from "../db/db-context.service.js";
import { insertLeadEvent } from "../routing/lead-writes.js";
import { RateLimitService, type SharedLimiter } from "../ratelimit/rate-limit.service.js";
import { buildQuoteSentMessage, QUOTE_MESSAGE_PORT, type QuoteMessagePort, quoteMessageDedupeKey } from "./quote-message.js";
import { toPublicQuote, toQuote } from "./quote-mapper.js";
import {
  isPastValidity,
  nextDiscountReason,
  quoteAddressNeedsManager,
  quoteNeedsManager,
  resolveQuoteLines,
  type PriceItemRow,
  serviceIdOfLines,
  validUntilFrom,
} from "./quote-policy.js";
import { readLines } from "./quote-mapper.js";

const problem = (status: number, title: string, code: string, detail: string) => new ProblemException({ type: "about:blank", title, status, detail, code });
const notFound = () => problem(404, "Not Found", "not_found", "The quote does not exist or you cannot access it.");
const needsManager = () => problem(403, "Forbidden", "quote_needs_manager", "A custom price or a discount needs a manager. Use the price list, or ask your manager.");
const addressNeedsManager = () => problem(403, "Forbidden", "quote_address_needs_manager", "Only a manager can choose a saved address for a quote.");
const frozen = () => problem(409, "Conflict", "quote_frozen", "A sent quote cannot be edited. Write a new quote.");
/** One answer for an address that is unknown, deleted, another customer's, another city's or another company's: never say which. */
const addressNotFound = () => problem(422, "Unprocessable Content", "address_not_found", "That address is not one of this customer's saved addresses.");
const REASON_DETAIL = {
  discount_reason_required: "Say why the discount was given, so the next person knows.",
  discount_reason_without_discount: "A discount reason needs a discount. Remove the reason or add the discount.",
} as const;

/** 422 when the discount and its reason do not go together. */
function assertDiscountReason(discountMinor: number, reason: string | null | undefined): void {
  const code = discountReasonProblem(discountMinor, reason);
  if (code) throw problem(422, "Unprocessable Content", code, REASON_DETAIL[code]);
}
/** What a public quote token can look like (it is a random UUID today). Anything else is unknown without asking the database. */
export const PUBLIC_TOKEN_SHAPE = /^[A-Za-z0-9_-]{20,100}$/;

/** The ONE answer for a public token that does not work: unknown, draft, mistyped. It must not say which. */
const publicNotFound = () => problem(404, "Not Found", "not_found", "This quote link is not valid.");

/** Most expired quotes one sweep audits (the rest are picked up next time). */
export const EXPIRY_BATCH = 500;
const PRE_SALE_LEAD_STATUSES = ["NEW", "ASSIGNED", "CONTACTED"] as const;

/** The quote's money, or 422 when the discount is above the subtotal or the total overflows. */
function moneyOf(resolved: { lines: Array<{ qty: number; unitPriceMinor: number }> }, discountMinor: number) {
  try {
    return computeQuoteMoney({ lines: resolved.lines.map((l) => ({ qty: l.qty, unitPriceMinor: l.unitPriceMinor })), discountMinor });
  } catch (err) {
    if (err instanceof RangeError) throw problem(422, "Unprocessable Content", "amount_invalid", "The discount is larger than the subtotal, or the total is too large.");
    throw err;
  }
}

@Injectable()
export class QuotesService {
  private readonly log = new Logger(QuotesService.name);
  /** One public token may be answered this many times an hour (accept, decline, repeats). Shared (Redis); closed when it is down. */
  private readonly answersPerToken: SharedLimiter;

  constructor(
    private readonly db: DbContextService,
    private readonly audit: AuditService,
    limits: RateLimitService,
    @Inject(QUOTE_MESSAGE_PORT) private readonly messages: QuoteMessagePort,
  ) {
    this.answersPerToken = limits.limiter("quote-answer:token", 20, 3600, { onDown: "closed" });
  }

  // ───────────── staff ─────────────

  async list(query: QuoteListQuery): Promise<Paged<Quote>> {
    const where: Prisma.QuoteWhereInput = {
      deletedAt: null,
      ...(query.status ? { status: query.status } : {}),
      ...(query.cityId ? { cityId: query.cityId } : {}),
      ...(query.leadId ? { leadId: query.leadId } : {}),
      ...(query.customerId ? { customerId: query.customerId } : {}),
    };
    const tx = this.db.tx;
    const [rows, total] = await Promise.all([
      tx.quote.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (query.page - 1) * query.pageSize, take: query.pageSize, include: { customer: { select: { name: true } } } }),
      tx.quote.count({ where }),
    ]);
    const services = await this.servicesOf(tx, rows);
    return { items: rows.map((r) => toQuote(r, r.customer?.name ?? "Customer", services.get(r.id) ?? null)), total };
  }

  /** The service of each quote, from the price items on its lines (one query for the whole page). */
  private async servicesOf(tx: Tx, rows: Array<{ id: string; lines: unknown }>): Promise<Map<string, { id: string; name: string }>> {
    const lineSets = rows.map((r) => ({ id: r.id, lines: readLines(r.lines) }));
    const priceItemIds = [...new Set(lineSets.flatMap((q) => q.lines.flatMap((l) => (l.priceItemId ? [l.priceItemId] : []))))];
    if (priceItemIds.length === 0) return new Map();
    const items = await tx.priceItem.findMany({ where: { id: { in: priceItemIds } }, select: { id: true, serviceId: true, kind: true, service: { select: { name: true } } } });
    const byId = new Map(items.map((i) => [i.id, i]));
    const out = new Map<string, { id: string; name: string }>();
    for (const q of lineSets) {
      const serviceId = serviceIdOfLines(q.lines, byId);
      const name = items.find((i) => i.serviceId === serviceId)?.service.name;
      if (serviceId && name) out.set(q.id, { id: serviceId, name });
    }
    return out;
  }

  async get(id: string): Promise<Quote> {
    const row = await this.db.tx.quote.findFirst({ where: { id, deletedAt: null }, include: { customer: { select: { name: true } } } });
    if (!row) throw notFound();
    return toQuote(row, row.customer?.name ?? "Customer", (await this.servicesOf(this.db.tx, [row])).get(row.id) ?? null);
  }

  async create(input: CreateQuoteInput, principal: Principal): Promise<Quote> {
    const tx = this.db.tx;
    if (quoteNeedsManager(principal.role, input)) throw needsManager();
    if (quoteAddressNeedsManager(principal.role, input.addressId)) throw addressNeedsManager();
    assertDiscountReason(input.discountMinor, input.discountReason);
    if (principal.role === "STAFF" && !input.leadId) {
      throw problem(403, "Forbidden", "forbidden", "Write a quote from one of your own leads.");
    }
    const customer = await tx.customer.findFirst({ where: { id: input.customerId, deletedAt: null }, select: { id: true, name: true, cityId: true } });
    if (!customer) throw problem(422, "Unprocessable Content", "customer_not_found", "That customer does not exist or you cannot access them.");
    if (customer.cityId !== input.cityId) throw problem(422, "Unprocessable Content", "city_mismatch", "The customer belongs to a different city.");
    if (input.leadId) {
      const lead = await tx.lead.findFirst({ where: { id: input.leadId, deletedAt: null }, select: { customerId: true, cityId: true } });
      if (!lead || lead.cityId !== input.cityId || lead.customerId !== input.customerId) {
        throw problem(422, "Unprocessable Content", "lead_mismatch", "That lead does not belong to this customer and city.");
      }
    }
    if (input.addressId) await this.assertAddressOf(tx, input.addressId, input.customerId, input.cityId);

    const { resolved, items } = await this.resolveLines(tx, input.lines, input.cityId);
    if (input.serviceId) {
      if (items.length === 0) throw problem(422, "Unprocessable Content", "quote_service_needs_price_item", "Add at least one price-list line to say which service the quote is for.");
      if (items.some((i) => i.serviceId !== input.serviceId)) throw problem(422, "Unprocessable Content", "price_item_other_service", "A price-list line belongs to a different service than the one chosen.");
    }
    const money = moneyOf(resolved, input.discountMinor);
    const discountReason = money.discountMinor > 0 ? (input.discountReason ?? null) : null;
    const row = await tx.quote.create({
      data: {
        companyId: principal.companyId,
        cityId: input.cityId,
        customerId: input.customerId,
        leadId: input.leadId ?? null,
        status: "DRAFT",
        currency: "PHP",
        lines: resolved.lines as unknown as Prisma.InputJsonValue,
        subtotalMinor: money.subtotalMinor,
        discountMinor: money.discountMinor,
        discountReason,
        taxMinor: money.taxMinor,
        totalMinor: money.totalMinor,
        addressId: input.addressId ?? null,
      },
    });
    await this.audit.record({
      action: "CREATE",
      entity: "quote",
      entityId: row.id,
      cityId: row.cityId,
      after: { status: "DRAFT", totalMinor: row.totalMinor, lines: resolved.lines.length, discountMinor: row.discountMinor, discountReason: row.discountReason, addressId: row.addressId },
    });
    return toQuote(row, customer.name, (await this.servicesOf(tx, [row])).get(row.id) ?? null);
  }

  /**
   * Changes a DRAFT: lines, discount and its reason, address. Totals are recomputed (a price-list line takes today's list price; lines not
   * sent keep their snapshot). Anything past DRAFT is 409 `quote_frozen` (the database freeze is the backstop for a race).
   */
  async update(id: string, input: UpdateQuoteInput, principal: Principal): Promise<Quote> {
    const tx = this.db.tx;
    const current = await tx.quote.findFirst({ where: { id, deletedAt: null } });
    if (!current) throw notFound();
    if (current.status !== "DRAFT") throw frozen();
    if (quoteNeedsManager(principal.role, input)) throw needsManager();
    if (quoteAddressNeedsManager(principal.role, input.addressId)) throw addressNeedsManager();

    const discountMinor = input.discountMinor ?? current.discountMinor;
    const discountReason = nextDiscountReason(current.discountReason, input.discountReason, discountMinor);
    assertDiscountReason(discountMinor, discountReason);
    if (input.addressId) await this.assertAddressOf(tx, input.addressId, current.customerId, current.cityId);

    const lines = input.lines ? await this.resolveLines(tx, input.lines, current.cityId).then((r) => r.resolved) : { ok: true as const, lines: readLines(current.lines) };
    const money = moneyOf(lines, discountMinor);
    const addressId = input.addressId === undefined ? current.addressId : input.addressId;

    const moved = await tx.quote.updateMany({
      where: { id, status: "DRAFT", deletedAt: null },
      data: {
        ...(input.lines ? { lines: lines.lines as unknown as Prisma.InputJsonValue } : {}),
        subtotalMinor: money.subtotalMinor,
        discountMinor: money.discountMinor,
        discountReason,
        taxMinor: money.taxMinor,
        totalMinor: money.totalMinor,
        addressId,
      },
    });
    if (moved.count === 0) throw frozen();
    await this.audit.record({
      action: "UPDATE",
      entity: "quote",
      entityId: id,
      cityId: current.cityId,
      before: { totalMinor: current.totalMinor, lines: readLines(current.lines).length, discountMinor: current.discountMinor, discountReason: current.discountReason, addressId: current.addressId },
      after: { totalMinor: money.totalMinor, lines: lines.lines.length, discountMinor: money.discountMinor, discountReason, addressId },
    });
    return this.get(id);
  }

  /** The price snapshot of the requested lines, or 422. */
  private async resolveLines(tx: Tx, lines: CreateQuoteInput["lines"], cityId: string) {
    const ids = [...new Set(lines.flatMap((l) => ("priceItemId" in l ? [l.priceItemId] : [])))];
    const items = ids.length ? await tx.priceItem.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, sizeLabel: true, unitPriceMinor: true, active: true, cityId: true, serviceId: true, kind: true } }) : [];
    const resolved = resolveQuoteLines(lines, new Map<string, PriceItemRow>(items.map((i) => [i.id, i])), cityId);
    if (!resolved.ok) {
      throw problem(422, "Unprocessable Content", resolved.reason, resolved.reason === "unknown_price_item" ? "A price-list item is missing or no longer sold." : "A price-list item belongs to another city.");
    }
    return { resolved, items };
  }

  /**
   * 422 unless the address is a live saved address of this customer in this city. Read under the caller's RLS, so another company's or a
   * city the caller cannot see is the same answer as an unknown id (no existence leak). The database re-checks on write (FK + trigger).
   */
  private async assertAddressOf(tx: Tx, addressId: string, customerId: string, cityId: string): Promise<void> {
    const a = await tx.address.findFirst({ where: { id: addressId, customerId, cityId, deletedAt: null }, select: { id: true } });
    if (!a) throw addressNotFound();
  }

  /** DRAFT to SENT: stamps the dates, moves an early-stage lead to QUOTED and returns the quote with the customer link token. */
  async send(id: string, input: SendQuoteInput, principal: Principal, now: Date = new Date()): Promise<Quote> {
    const tx = this.db.tx;
    const current = await tx.quote.findFirst({ where: { id, deletedAt: null }, select: { id: true, status: true, leadId: true, cityId: true, companyId: true } });
    if (!current) throw notFound();
    if (current.status !== "DRAFT") throw problem(409, "Conflict", "quote_invalid_transition", "Only a draft quote can be sent.");
    const validUntil = validUntilFrom(now, input.validDays);
    const moved = await tx.quote.updateMany({ where: { id, status: "DRAFT" }, data: { status: "SENT", sentAt: now, validUntil } });
    if (moved.count === 0) throw problem(409, "Conflict", "quote_invalid_transition", "Only a draft quote can be sent.");
    await this.audit.record({ action: "UPDATE", entity: "quote", entityId: id, cityId: current.cityId, before: { status: "DRAFT" }, after: { status: "SENT", validUntil: validUntil.toISOString() } });
    if (current.leadId) {
      const bumped = await tx.lead.updateMany({ where: { id: current.leadId, status: { in: [...PRE_SALE_LEAD_STATUSES] } }, data: { status: "QUOTED" } });
      await insertLeadEvent(tx, { companyId: current.companyId, cityId: current.cityId, leadId: current.leadId, kind: "STATUS", text: bumped.count ? "Quote sent to the customer. Lead moved to Quoted." : "Quote sent to the customer.", actorId: principal.userId, at: now });
    }
    // The "quote sent" row of the messages log is written by the quote queue (staff cannot write that table). Best effort: the quote is sent
    // either way, and a failed enqueue only means the log has no row for it (warned, ids only).
    await this.messages.enqueue({ companyId: current.companyId, quoteId: id }).catch((err: Error) => this.log.warn(`quote message not queued for ${id}: ${err.message}`));
    return this.get(id);
  }

  /**
   * Queue job: writes the one "quote sent" row (demo-log, nothing leaves the system) as SYSTEM. Idempotent by dedupe key. Throws while the
   * quote is still a DRAFT (the send has not committed yet) so the queue retries; returns false when the quote is gone or the row already exists.
   */
  async writeSentMessage(companyId: string, quoteId: string, now: Date = new Date()): Promise<boolean> {
    return this.db.runAsSystem(companyId, async (tx) => {
      const q = await tx.quote.findFirst({
        where: { id: quoteId, deletedAt: null },
        include: { customer: { select: { id: true, email: true, phone: true } }, company: { select: { name: true } } },
      });
      if (!q) return false;
      if (q.status === "DRAFT") throw new Error("quote not sent yet");
      const m = buildQuoteSentMessage({ companyName: q.company.name, totalMinor: q.totalMinor, validUntil: q.validUntil, email: q.customer.email, phone: q.customer.phone });
      const made = await tx.message.createMany({
        data: [{
          companyId, cityId: q.cityId, kind: "QUOTE_SENT", channel: m.channel, status: m.status, template: m.template, subject: m.subject, body: m.body,
          recipientCustomerId: q.customer.id, recipientMasked: m.recipientMasked, failureReason: m.failureReason, leadId: q.leadId,
          dedupeKey: quoteMessageDedupeKey(quoteId), sentAt: m.status === "SENT" ? now : null,
        }],
        skipDuplicates: true,
      });
      return made.count > 0;
    });
  }

  // ───────────── customer (public link) ─────────────

  /** Which company a public token belongs to. The one call allowed before a session exists. Null for anything that does not match. */
  private async companyOfToken(token: string): Promise<string | null> {
    if (!PUBLIC_TOKEN_SHAPE.test(token)) return null; // SEC-30: a NUL or any odd text is the same 404 as an unknown token, never a 500
    const rows = await this.db.runPreSession((tx) => tx.$queryRaw<Array<{ id: string | null }>>`SELECT app_company_by_quote_token(${token}) AS id`);
    return rows[0]?.id ?? null;
  }

  async getPublic(token: string, now: Date = new Date()): Promise<PublicQuote> {
    const companyId = await this.companyOfToken(token);
    if (!companyId) throw publicNotFound();
    return this.db.runAsSystem(companyId, async (tx) => {
      const row = await tx.quote.findFirst({ where: { publicToken: token, deletedAt: null }, include: { customer: { select: { name: true } }, company: { select: { name: true } } } });
      if (!row || row.status === "DRAFT") throw publicNotFound();
      return toPublicQuote(row, row.company.name, row.customer?.name ?? "", now);
    });
  }

  /** The customer accepts. Idempotent: accepting again returns the same page. A price never changes after sending (database freeze). */
  async accept(token: string, input: AcceptQuoteInput, now: Date = new Date()): Promise<PublicQuote> {
    return this.answer(token, now, async (tx, q) => {
      const moved = await tx.quote.updateMany({ where: { id: q.id, status: "SENT" }, data: { status: "ACCEPTED", acceptedAt: now, acceptedByName: input.name } });
      if (moved.count === 0) return false;
      await this.audit.record({ action: "UPDATE", entity: "quote", entityId: q.id, cityId: q.cityId, before: { status: "SENT" }, after: { status: "ACCEPTED", by: "customer" } });
      if (q.leadId) {
        await insertLeadEvent(tx, { companyId: q.companyId, cityId: q.cityId, leadId: q.leadId, kind: "STATUS", text: "The customer accepted the quote online. Ready to book.", at: now });
      }
      return true;
    }, "ACCEPTED");
  }

  async decline(token: string, input: DeclineQuoteInput, now: Date = new Date()): Promise<PublicQuote> {
    return this.answer(token, now, async (tx, q) => {
      const moved = await tx.quote.updateMany({ where: { id: q.id, status: "SENT" }, data: { status: "DECLINED", declinedAt: now, declineReason: input.reason ? input.reason : null } });
      if (moved.count === 0) return false;
      await this.audit.record({ action: "UPDATE", entity: "quote", entityId: q.id, cityId: q.cityId, before: { status: "SENT" }, after: { status: "DECLINED", by: "customer" } });
      if (q.leadId) {
        await insertLeadEvent(tx, { companyId: q.companyId, cityId: q.cityId, leadId: q.leadId, kind: "STATUS", text: "The customer declined the quote.", at: now });
      }
      return true;
    }, "DECLINED");
  }

  private async answer(
    token: string,
    now: Date,
    apply: (tx: Tx, q: { id: string; cityId: string; companyId: string; leadId: string | null }) => Promise<boolean>,
    wanted: "ACCEPTED" | "DECLINED",
  ): Promise<PublicQuote> {
    const companyId = await this.companyOfToken(token);
    if (!companyId) throw publicNotFound();
    const hit = await this.answersPerToken.hit(token);
    if (!hit.allowed) throw tooManyRequests(hit.retryAfterSec);
    return this.db.runAsSystem(companyId, async (tx) => {
      const load = () => tx.quote.findFirst({ where: { publicToken: token, deletedAt: null }, include: { customer: { select: { name: true } }, company: { select: { name: true } } } });
      let row = await load();
      if (!row || row.status === "DRAFT") throw publicNotFound();
      if (row.status !== wanted) {
        if (row.status === "EXPIRED" || isPastValidity(row, now)) throw problem(409, "Conflict", "quote_expired", "This quote has expired. Ask the company for a new one.");
        if (row.status !== "SENT") throw problem(409, "Conflict", "quote_already_answered", "This quote was already answered.");
        const applied = await apply(tx, row);
        if (!applied) {
          row = await load();
          if (row?.status !== wanted) throw problem(409, "Conflict", "quote_already_answered", "This quote was already answered.");
        } else {
          row = await load();
        }
      }
      if (!row) throw publicNotFound();
      return toPublicQuote(row, row.company.name, row.customer?.name ?? "", now);
    });
  }

  // ───────────── sweep ─────────────

  /**
   * Marks every SENT quote of a company past its date as EXPIRED and audits EXACTLY the rows it changed (SEC-36): each batch is one
   * `UPDATE ... RETURNING` (the same rule as app_quotes_expire_due), so a backlog after a worker outage is expired and audited in full,
   * EXPIRY_BATCH at a time. Idempotent: a repeated run finds nothing. Runs as SYSTEM for one company (RLS still applies); called by the queue worker.
   */
  async expireDue(companyId: string, now: Date = new Date()): Promise<number> {
    return this.db.runAsSystem(companyId, async (tx) => {
      let total = 0;
      for (;;) {
        const changed = await tx.$queryRaw<Array<{ id: string; cityId: string }>>`
          UPDATE "quotes" SET "status" = 'EXPIRED', "updatedAt" = now()
           WHERE "id" IN (
             SELECT "id" FROM "quotes"
              WHERE "companyId" = app_company_id() AND "status" = 'SENT' AND "deletedAt" IS NULL
                AND "validUntil" IS NOT NULL AND "validUntil" <= ${now}
              ORDER BY "validUntil" LIMIT ${EXPIRY_BATCH} FOR UPDATE SKIP LOCKED)
          RETURNING "id", "cityId"`;
        for (const q of changed) {
          await this.audit.record({ action: "UPDATE", entity: "quote", entityId: q.id, cityId: q.cityId, before: { status: "SENT" }, after: { status: "EXPIRED", by: "system" } });
        }
        total += changed.length;
        if (changed.length < EXPIRY_BATCH) break;
      }
      if (total > 0) this.log.log(`expired ${total} quotes for company ${companyId}`);
      return total;
    });
  }
}
