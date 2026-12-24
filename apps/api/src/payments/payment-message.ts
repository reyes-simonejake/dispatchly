import { Inject, Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { formatMoney, Uuid } from "@dispatchly/shared";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { z } from "zod";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { DbContextService } from "../db/db-context.service.js";
import { maskEmail, maskPhone } from "../messages/mask.js";

/** The payments queue: the repeatable sweep and the "payment received" message. */
export const PAYMENT_QUEUE = "payment-jobs";
export const PAYMENT_MESSAGE = "payment-message";
/** Ids only: nothing personal sits in Redis. */
export const PaymentMessageData = z.object({ companyId: Uuid, paymentId: Uuid });
export type PaymentMessageData = z.infer<typeof PaymentMessageData>;
/** One message per payment, however often the job runs. */
export const paymentMessageDedupeKey = (paymentId: string) => `payment-received:${paymentId}`;
/** How far back the catch-up looks for card payments whose message was never queued (Redis was down). By when WE last changed the payment, not
 * Stripe's `paidAt`: a webhook can arrive days late (SEC-62). */
export const MESSAGE_CATCH_UP_HOURS = 48;
const ENQUEUE_TIMEOUT_MS = 3_000;

export interface PaymentMessagePort {
  enqueue(data: PaymentMessageData): Promise<void>;
}
export const PAYMENT_MESSAGE_PORT = Symbol("PAYMENT_MESSAGE_PORT");

/** Pure. Demo mode: the logged row IS the delivery. No link, card detail or full address. E-mail, else SMS, else SKIPPED with the reason. */
export function buildPaymentReceivedMessage(i: { companyName: string; invoiceNumber: string; amountMinor: number; email: string | null; phone: string | null }) {
  const body = `${i.companyName} received your payment of ${formatMoney(i.amountMinor)} for invoice ${i.invoiceNumber}. Thank you.`.slice(0, 4000);
  const subject = `Payment received by ${i.companyName}`.slice(0, 200);
  const base = { template: "payment.received", body };
  if (i.email) return { ...base, channel: "EMAIL" as const, status: "SENT" as const, subject, recipientMasked: maskEmail(i.email), failureReason: null };
  if (i.phone) return { ...base, channel: "SMS" as const, status: "SENT" as const, subject: null, recipientMasked: maskPhone(i.phone), failureReason: null };
  return { ...base, channel: "EMAIL" as const, status: "SKIPPED" as const, subject, recipientMasked: null, failureReason: "The customer has no e-mail or phone on file." };
}

/** The producer (lazy connection: the API boots while Redis is down; an enqueue then fails fast). */
@Injectable()
export class PaymentMessageProducer implements PaymentMessagePort, OnModuleDestroy {
  private readonly log = new Logger(PaymentMessageProducer.name);
  private connection: Redis | null = null;
  private queue: Queue | null = null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private getQueue(): Queue {
    if (!this.queue) {
      this.connection = new Redis(this.config.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2, connectTimeout: 3_000 });
      this.connection.on("error", (err: Error) => this.log.warn(`Redis producer error: ${err.name}`));
      this.queue = new Queue(PAYMENT_QUEUE, {
        connection: this.connection,
        prefix: this.config.QUEUE_PREFIX,
        defaultJobOptions: { attempts: 5, backoff: { type: "exponential", delay: 2_000 }, removeOnComplete: { age: 3_600, count: 100 }, removeOnFail: { age: 7 * 24 * 3_600 } },
      });
      this.queue.on("error", (err: Error) => this.log.warn(`Queue error: ${err.name}`));
    }
    return this.queue;
  }

  async enqueue(data: PaymentMessageData): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("queue timeout")), ENQUEUE_TIMEOUT_MS);
    });
    const work = this.getQueue().add(PAYMENT_MESSAGE, data, { jobId: `payment_message_${data.paymentId}` });
    try {
      await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
      work.catch(() => undefined);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue?.close().catch(() => undefined);
    this.connection?.disconnect();
  }
}

/**
 * Writes the customer's "payment received" row for a card payment. A queue job, never the webhook request. It runs as SYSTEM for one company
 * (like the quote message) and only reads the payment and inserts into `messages`: it never touches money.
 */
@Injectable()
export class PaymentMessagesService {
  private readonly log = new Logger(PaymentMessagesService.name);

  constructor(private readonly db: DbContextService) {}

  /** True when a row was written. A payment that is not a received card payment, or already has its message, writes nothing. */
  async write(companyId: string, paymentId: string, now: Date = new Date()): Promise<boolean> {
    return this.db.runAsSystem(companyId, async (tx) => {
      const p = await tx.payment.findFirst({
        where: { id: paymentId, method: "CARD", kind: "PAYMENT", status: { in: ["SUCCEEDED", "REFUNDED"] } },
        include: { invoice: { include: { customer: { select: { id: true, email: true, phone: true } }, company: { select: { name: true } } } } },
      });
      if (!p?.invoice) return false;
      const { customer, company, number } = p.invoice;
      const m = buildPaymentReceivedMessage({ companyName: company.name, invoiceNumber: number, amountMinor: p.amountMinor, email: customer.email, phone: customer.phone });
      const made = await tx.message.createMany({
        data: [{ ...m, companyId, cityId: p.cityId, kind: "PAYMENT_RECEIVED", recipientCustomerId: customer.id, invoiceId: p.invoice.id, dedupeKey: paymentMessageDedupeKey(p.id), sentAt: m.status === "SENT" ? now : null }],
        skipDuplicates: true,
      });
      return made.count > 0;
    });
  }

  /** The safety net for a message that was never queued: recent card payments with no message, company by company. */
  async catchUp(now: Date = new Date()): Promise<number> {
    let written = 0;
    for (const companyId of await this.db.listCompanyIds()) {
      try {
        const since = new Date(now.getTime() - MESSAGE_CATCH_UP_HOURS * 3_600_000);
        const missing = await this.db.runAsSystem(companyId, (tx) =>
          tx.$queryRaw<Array<{ id: string }>>`
            SELECT p."id"::text AS "id" FROM "payments" p
             WHERE p."companyId" = ${companyId}::uuid AND p."method" = 'CARD' AND p."kind" = 'PAYMENT' AND p."status" IN ('SUCCEEDED', 'REFUNDED')
               AND p."updatedAt" >= ${since}::timestamptz AND p."providerIntentRef" IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM "messages" m WHERE m."companyId" = p."companyId" AND m."dedupeKey" = 'payment-received:' || p."id"::text)
             ORDER BY p."updatedAt" LIMIT 200`,
        );
        for (const { id } of missing) if (await this.write(companyId, id, now)) written += 1;
      } catch (err) {
        this.log.warn({ msg: "payment messages not caught up", companyId, name: err instanceof Error ? err.name : "error" });
      }
    }
    return written;
  }
}
