import { Injectable } from "@nestjs/common";
import { checkManualPayment, jobStatusAfterInvoice, type Payment, type RecordCashPaymentInput } from "@dispatchly/shared";
import type { Principal } from "../auth/principal.js";
import { AuditService } from "../db/audit.service.js";
import { DbContextService } from "../db/db-context.service.js";
import { toPayment } from "../invoices/invoice-mapper.js";
import { conflict, DETAIL, invoiceNotFound, unprocessable } from "./payment-problems.js";
import { recomputeInvoice } from "./refunds.service.js";
import { idempotencyKeyReused, MANUAL_PAYMENT_ROUTE, requestHash } from "./request-hash.js";

const isUniqueViolation = (err: unknown) => typeof err === "object" && err !== null && (err as { code?: unknown }).code === "P2002";

/**
 * Money received outside Stripe: cash, bank transfer, other (docs/PAYMENTS.md §7; D1 = ADMIN only, MANUAL_PAYMENT_ROLES). There is no
 * definer function for this path (the db report: D1 = No), so it is a plain INSERT by the ADMIN under RLS, inside the request's ONE
 * transaction, and the database guards it: no CARD row, no provider fields, the creator is the signed-in user (SEC-51), no manual payment
 * while a card link is open, never onto a VOID invoice, and the paid sum is proved at COMMIT. The API applies the SEC-43 key rules itself:
 * the key is looked up by company AND caller, and replays only for the same invoice and the same request hash.
 */
@Injectable()
export class ManualPaymentsService {
  constructor(
    private readonly db: DbContextService,
    private readonly audit: AuditService,
  ) {}

  async record(invoiceId: string, input: RecordCashPaymentInput, idempotencyKey: string, principal: Principal, now: Date = new Date()): Promise<{ status: 201; payment: Payment }> {
    const tx = this.db.tx;
    const hash = requestHash("POST", MANUAL_PAYMENT_ROUTE, invoiceId, input);
    // The invoice first, locked: two requests with the same key (or a card link being opened) serialise here.
    const locked = await tx.$queryRaw<Array<{ id: string; cityId: string; status: "DRAFT" | "SENT" | "PART_PAID" | "PAID" | "VOID"; totalMinor: number; paidMinor: number; number: string }>>`
      SELECT i."id", i."cityId", i."status"::text AS "status", i."totalMinor", i."paidMinor", i."number" FROM "invoices" i WHERE i."id" = ${invoiceId}::uuid AND i."deletedAt" IS NULL FOR UPDATE`;
    const invoice = locked[0];
    if (!invoice) throw invoiceNotFound();

    const hit = await tx.payment.findFirst({ where: { companyId: principal.companyId, createdById: principal.userId, idempotencyKey } });
    if (hit) {
      if (hit.invoiceId !== invoiceId || hit.requestHash !== hash) throw idempotencyKeyReused();
      return { status: 201, payment: toPayment(hit) };
    }

    const openCard = await tx.payment.count({ where: { invoiceId, status: "PENDING", method: "CARD" } });
    const check = checkManualPayment(input, { ...invoice, hasPendingCardPayment: openCard > 0 }, now);
    if (!check.ok) {
      if (check.status === 409) throw conflict(check.code, DETAIL[check.code]);
      throw unprocessable(check.code, DETAIL[check.code]);
    }

    const created = await tx.payment
      .create({
        data: {
          companyId: principal.companyId,
          cityId: invoice.cityId,
          invoiceId,
          kind: "PAYMENT",
          status: "SUCCEEDED",
          method: input.method,
          currency: "PHP",
          amountMinor: input.amountMinor,
          paidAt: new Date(input.receivedAt),
          reference: input.reference ?? null,
          createdById: principal.userId,
          idempotencyKey,
          requestHash: hash,
        },
      })
      .catch((err: unknown) => {
        // The same key used at the same moment on another invoice (payments_idempotency_key): same answer as any other reuse.
        if (isUniqueViolation(err)) throw idempotencyKeyReused();
        throw err;
      });

    const after = await recomputeInvoice(tx, invoiceId);
    let jobStatus: string | null = null;
    if (after?.jobId) {
      const job = await tx.job.findFirst({ where: { id: after.jobId }, select: { status: true } });
      if (job) {
        const next = jobStatusAfterInvoice(job.status, after.status as "PAID");
        if (next !== job.status) await tx.job.update({ where: { id: after.jobId }, data: { status: next } });
        jobStatus = next;
      }
    }
    await this.audit.record({
      action: "CREATE",
      entity: "payment",
      entityId: created.id,
      cityId: invoice.cityId,
      after: { event: "payment.recorded", invoiceId, invoiceNumber: invoice.number, method: input.method, amountMinor: input.amountMinor, invoiceStatus: after?.status ?? null, jobStatus },
    });
    return { status: 201, payment: toPayment(created) };
  }
}
