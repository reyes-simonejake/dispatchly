import { Inject, Injectable, Logger, type OnModuleDestroy } from "@nestjs/common";
import { formatMoney, Uuid } from "@dispatchly/shared";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { z } from "zod";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { maskEmail, maskPhone } from "../messages/mask.js";

/** The job that writes the "quote sent" row of the messages log. It runs on the quote queue (see quote-expiry.ts). */
export const QUOTE_MESSAGE = "quote-message";
export const QuoteMessageData = z.object({ companyId: Uuid, quoteId: Uuid });
export type QuoteMessageData = z.infer<typeof QuoteMessageData>;
/** One message per quote: a repeated or retried job cannot log it twice. */
export const quoteMessageDedupeKey = (quoteId: string) => `quote-sent:${quoteId}`;
/** BullMQ job ids may not contain ":" and ours are deterministic so a repeat add is a no-op. */
export const quoteMessageJobId = (quoteId: string) => `quote_message_${quoteId}`;

/** What the API needs from the queue to log the message. Tests use a recording fake. */
export interface QuoteMessagePort {
  enqueue(data: QuoteMessageData): Promise<void>;
}
export const QUOTE_MESSAGE_PORT = Symbol("QUOTE_MESSAGE_PORT");

export interface QuoteMessageFields {
  channel: "EMAIL" | "SMS";
  status: "SENT" | "SKIPPED";
  template: string;
  subject: string | null;
  body: string;
  recipientMasked: string | null;
  failureReason: string | null;
}

/**
 * Pure. The row logged when a quote is sent. Demo mode: the row IS the delivery and nothing leaves the system. The body never holds the
 * customer link (the messages table forbids secrets and the link is a bearer token): staff copy the link from the quote and share it.
 * E-mail when the customer has one, else SMS to the phone, else a SKIPPED row saying why. The address is stored masked only.
 */
export function buildQuoteSentMessage(input: { companyName: string; totalMinor: number; validUntil: Date | null; email: string | null; phone: string | null }): QuoteMessageFields {
  const until = input.validUntil ? ` It is valid until ${input.validUntil.toISOString().slice(0, 10)}.` : "";
  const body = `Your quote from ${input.companyName} is ready: total ${formatMoney(input.totalMinor)} including VAT.${until} Open the link your coordinator shares with you to read it and answer.`.slice(0, 4000);
  const base = { template: "quote.sent", body };
  if (input.email) return { ...base, channel: "EMAIL", status: "SENT", subject: `Your quote from ${input.companyName}`.slice(0, 200), recipientMasked: maskEmail(input.email), failureReason: null };
  if (input.phone) return { ...base, channel: "SMS", status: "SENT", subject: null, recipientMasked: maskPhone(input.phone), failureReason: null };
  return { ...base, channel: "EMAIL", status: "SKIPPED", subject: `Your quote from ${input.companyName}`.slice(0, 200), recipientMasked: null, failureReason: "The customer has no e-mail or phone on file." };
}

/** The BullMQ producer for the quote queue (lazy: the API boots while Redis is down; an enqueue then fails fast). */
@Injectable()
export class QuoteMessageProducer implements QuoteMessagePort, OnModuleDestroy {
  private readonly log = new Logger(QuoteMessageProducer.name);
  private connection: Redis | null = null;
  private queue: Queue | null = null;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private getQueue(): Queue {
    if (!this.queue) {
      this.connection = new Redis(this.config.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2, connectTimeout: 3_000, enableReadyCheck: true });
      this.connection.on("error", (err: Error) => this.log.warn(`Redis producer error: ${err.name}`));
      this.queue = new Queue("quote-jobs", {
        connection: this.connection,
        prefix: this.config.QUEUE_PREFIX,
        defaultJobOptions: { attempts: 5, backoff: { type: "exponential", delay: 2_000 }, removeOnComplete: { age: 3_600, count: 100 }, removeOnFail: { age: 7 * 24 * 3_600 } },
      });
      this.queue.on("error", (err: Error) => this.log.warn(`Queue error: ${err.name}`));
    }
    return this.queue;
  }

  async enqueue(data: QuoteMessageData): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("queue timeout")), 3_000);
    });
    const work = this.getQueue().add(QUOTE_MESSAGE, data, { jobId: quoteMessageJobId(data.quoteId) });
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
