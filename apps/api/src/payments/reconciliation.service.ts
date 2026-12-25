import { Injectable } from "@nestjs/common";
import {
  type Paged,
  type PaymentAnomaly,
  type PaymentAnomalyListQuery,
  type PaymentListItem,
  type PaymentListQuery,
  PaymentFailureCode,
  RECONCILIATION_MAX_INVOICES,
  reconcile,
  type ReconciliationQuery,
  type ReconciliationReport,
  type ReconciliationRow,
  type ResolveAnomalyInput,
  summarizeReconciliation,
} from "@dispatchly/shared";
import type { PaymentAnomaly as AnomalyRow, Prisma } from "@prisma/client";
import type { Principal } from "../auth/principal.js";
import { canAccessCity } from "../auth/principal.js";
import { AuditService } from "../db/audit.service.js";
import { DbContextService } from "../db/db-context.service.js";
import { toPayment } from "../invoices/invoice-mapper.js";
import { anomalyNotFound, conflict, unprocessable } from "./payment-problems.js";

const DAY_MS = 86_400_000;

/** The last instant the database client can send (year 10000 is refused, QA-4B-03). */
const LAST_INSTANT = Date.parse("9999-12-31T23:59:59.999Z");

/** Pure. [from 00:00Z, to+1 00:00Z): the UTC days of a range, inclusive. */
export function utcDayRange(from: string, to: string): { gte: Date; lt: Date } {
  return { gte: new Date(`${from}T00:00:00.000Z`), lt: new Date(Math.min(Date.parse(`${to}T00:00:00.000Z`) + DAY_MS, LAST_INSTANT)) };
}

/** Pure. The city filter every manager read gets: ADMIN all cities (optionally one), anyone else only their own whatever `cityId` says. */
export function cityScope(principal: Principal, cityId: string | undefined): { cityId?: string | { in: string[] } } {
  if (principal.role === "ADMIN") return cityId ? { cityId } : {};
  const mine = [...principal.cityIds];
  if (cityId) return { cityId: { in: mine.includes(cityId) ? [cityId] : [] } };
  return { cityId: { in: mine } };
}

export function toAnomaly(a: AnomalyRow): PaymentAnomaly {
  return {
    id: a.id,
    cityId: a.cityId,
    invoiceId: a.invoiceId,
    paymentId: a.paymentId,
    refundId: a.refundId,
    kind: a.kind,
    amountMinor: a.amountMinor,
    detectedAt: a.detectedAt.toISOString(),
    resolvedAt: a.resolvedAt ? a.resolvedAt.toISOString() : null,
    resolvedById: a.resolvedById,
    note: a.note,
  };
}

/**
 * Reconciliation (docs/PAYMENTS.md §8), payment lists and anomalies. ADMIN sees every city; a CITY_MANAGER only their own (RLS, and the
 * API narrows the query the same way, so a foreign `cityId` returns nothing: the same as "not found"). Reads run in the request's RLS
 * transaction; reconciliation loads in four queries whatever the size (invoices with their job status, payments, refunds, unresolved
 * anomalies), then runs the shared `reconcile` per invoice and `summarizeReconciliation` over EVERY filtered row before paging.
 */
@Injectable()
export class ReconciliationService {
  constructor(
    private readonly db: DbContextService,
    private readonly audit: AuditService,
  ) {}

  async report(query: ReconciliationQuery, principal: Principal, now: Date = new Date()): Promise<ReconciliationReport> {
    const tx = this.db.tx;
    const where: Prisma.InvoiceWhereInput = {
      deletedAt: null,
      status: { not: "DRAFT" },
      issuedAt: utcDayRange(query.from, query.to),
      ...cityScope(principal, query.cityId),
    };
    const count = await tx.invoice.count({ where });
    if (count > RECONCILIATION_MAX_INVOICES) {
      throw unprocessable("reconciliation_too_large", `More than ${RECONCILIATION_MAX_INVOICES} invoices in this range. Pick fewer days or one city.`);
    }
    const invoices = await tx.invoice.findMany({
      where,
      orderBy: [{ issuedAt: "desc" }, { id: "desc" }],
      select: { id: true, number: true, cityId: true, status: true, currency: true, totalMinor: true, paidMinor: true, customer: { select: { name: true } }, job: { select: { status: true } } },
    });
    const ids = invoices.map((i) => i.id);
    const payments = ids.length
      ? await tx.payment.findMany({
          where: { invoiceId: { in: ids } },
          select: { id: true, invoiceId: true, status: true, method: true, currency: true, amountMinor: true, refundedMinor: true, providerRef: true, providerIntentRef: true, createdAt: true },
        })
      : [];
    const paymentIds = payments.map((p) => p.id);
    const [refunds, anomalies] = await Promise.all([
      paymentIds.length ? tx.refund.findMany({ where: { paymentId: { in: paymentIds } }, select: { id: true, paymentId: true, kind: true, status: true, amountMinor: true } }) : Promise.resolve([]),
      ids.length ? tx.paymentAnomaly.findMany({ where: { invoiceId: { in: ids }, resolvedAt: null }, select: { invoiceId: true, kind: true, paymentId: true, refundId: true, amountMinor: true } }) : Promise.resolve([]),
    ]);

    const paymentsBy = groupBy(payments, (p) => p.invoiceId ?? "");
    const refundsBy = groupBy(refunds, (r) => r.paymentId);
    const anomaliesBy = groupBy(anomalies, (a) => a.invoiceId ?? "");

    const rows: ReconciliationRow[] = invoices.map((inv) => {
      const own = paymentsBy.get(inv.id) ?? [];
      const ownRefunds = own.flatMap((p) => refundsBy.get(p.id) ?? []);
      const r = reconcile(
        { id: inv.id, status: inv.status, currency: inv.currency, totalMinor: inv.totalMinor, paidMinor: inv.paidMinor, jobStatus: inv.job?.status ?? null },
        own,
        ownRefunds,
        { now, anomalies: anomaliesBy.get(inv.id) ?? [] },
      );
      return {
        ...r,
        invoiceNumber: inv.number,
        cityId: inv.cityId,
        customerName: inv.customer?.name ?? "Customer",
        status: inv.status,
        totalMinor: inv.totalMinor,
        paidMinor: inv.paidMinor,
        mismatches: r.mismatches.slice(0, 200),
      };
    });
    const filtered = rows.filter((row) => (query.state === undefined || row.state === query.state) && (query.kind === undefined || row.mismatches.some((m) => m.kind === query.kind)));
    const start = (query.page - 1) * query.pageSize;
    return { summary: summarizeReconciliation(filtered), items: filtered.slice(start, start + query.pageSize), total: filtered.length };
  }

  async anomalies(query: PaymentAnomalyListQuery, principal: Principal): Promise<Paged<PaymentAnomaly>> {
    const tx = this.db.tx;
    const where: Prisma.PaymentAnomalyWhereInput = {
      ...cityScope(principal, query.cityId),
      resolvedAt: query.resolved ? { not: null } : null,
      ...(query.invoiceId ? { invoiceId: query.invoiceId } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
    };
    const [rows, total] = await Promise.all([
      tx.paymentAnomaly.findMany({ where, orderBy: [{ detectedAt: "desc" }, { id: "desc" }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
      tx.paymentAnomaly.count({ where }),
    ]);
    return { items: rows.map(toAnomaly), total };
  }

  /** ADMIN, once, with a note; the database stamps the time and refuses a second resolve or anyone but ADMIN. Audit `anomaly.resolved`. */
  async resolve(id: string, input: ResolveAnomalyInput, principal: Principal): Promise<PaymentAnomaly> {
    const tx = this.db.tx;
    const current = await tx.paymentAnomaly.findFirst({ where: { id } });
    if (!current || !canAccessCity(principal, current.cityId)) throw anomalyNotFound();
    if (current.resolvedAt !== null) throw conflict("anomaly_already_resolved", "This anomaly was already resolved.");
    const moved = await tx.paymentAnomaly.updateMany({ where: { id, resolvedAt: null }, data: { resolvedAt: new Date(), resolvedById: principal.userId, note: input.note } });
    if (moved.count === 0) throw conflict("anomaly_already_resolved", "This anomaly was already resolved.");
    await this.audit.record({
      action: "UPDATE",
      entity: "payment_anomaly",
      entityId: id,
      cityId: current.cityId,
      before: { resolvedAt: null },
      after: { event: "anomaly.resolved", kind: current.kind, invoiceId: current.invoiceId, paymentId: current.paymentId },
      reason: input.note,
    });
    const row = await tx.paymentAnomaly.findFirst({ where: { id } });
    if (!row) throw anomalyNotFound();
    return toAnomaly(row);
  }

  /** `GET /payments`: newest first, city-scoped whatever `cityId` says. No provider ids, no card data. */
  async listPayments(query: PaymentListQuery, principal: Principal, now: Date = new Date()): Promise<Paged<PaymentListItem>> {
    const tx = this.db.tx;
    const and: Prisma.PaymentWhereInput[] = [cityScope(principal, query.cityId)];
    if (query.status) and.push({ status: query.status });
    if (query.method) and.push({ method: query.method });
    if (query.kind) and.push({ kind: query.kind });
    if (query.invoiceId) and.push({ invoiceId: query.invoiceId });
    if (query.from || query.to) and.push({ createdAt: utcDayRange(query.from ?? "1970-01-01", query.to ?? "9999-12-30") });
    const where: Prisma.PaymentWhereInput = { AND: and };
    const [rows, total] = await Promise.all([
      tx.payment.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        include: { invoice: { select: { number: true, customer: { select: { name: true } } } }, quote: { select: { customer: { select: { name: true } } } }, refunds: { where: { status: "PENDING" }, select: { kind: true, amountMinor: true } } },
      }),
      tx.payment.count({ where }),
    ]);
    return {
      items: rows.map((p) => {
        const failure = PaymentFailureCode.safeParse(p.failureCode);
        return {
          ...toPayment(p),
          cityId: p.cityId,
          invoiceNumber: p.invoice?.number ?? null,
          customerName: p.invoice?.customer?.name ?? p.quote?.customer?.name ?? "Customer",
          failureCode: failure.success ? failure.data : null,
          linkOpen: p.status === "PENDING" && p.method === "CARD" && p.providerExpiresAt !== null && p.providerExpiresAt.getTime() > now.getTime(),
          pendingRefundMinor: pending(p.refunds, "REFUND"),
          pendingDisputeMinor: pending(p.refunds, "CHARGEBACK"),
        };
      }),
      total,
    };
  }
}

/** What the PENDING refund rows of one kind add up to. */
function pending(rows: ReadonlyArray<{ kind: string; amountMinor: number }>, kind: "REFUND" | "CHARGEBACK"): number {
  return rows.filter((r) => r.kind === kind).reduce((sum, r) => sum + r.amountMinor, 0);
}

function groupBy<T>(items: readonly T[], key: (t: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = out.get(k);
    if (list) list.push(item);
    else out.set(k, [item]);
  }
  return out;
}
