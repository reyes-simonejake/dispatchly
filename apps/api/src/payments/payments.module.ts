import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module.js";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { CallerTxService } from "./caller-tx.service.js";
import { InvoicePaymentsController } from "./invoice-payments.controller.js";
import { ManualPaymentsService } from "./manual-payments.service.js";
import { PayLinksService } from "./pay-links.service.js";
import { PaymentEventService } from "./payment-event.service.js";
import { PAYMENT_MESSAGE_PORT, PaymentMessageProducer, PaymentMessagesService } from "./payment-message.js";
import { DisabledPaymentProvider, PAYMENT_PROVIDER, type PaymentProvider } from "./payment-provider.js";
import { PaymentSweeper } from "./payment-sweeper.service.js";
import { PaymentWorker } from "./payment-worker.service.js";
import { PaymentsController } from "./payments.controller.js";
import { ReconciliationController } from "./reconciliation.controller.js";
import { ReconciliationService } from "./reconciliation.service.js";
import { RefundsService } from "./refunds.service.js";
import { StripePaymentProvider } from "./stripe-payment-provider.js";
import { WebhooksController } from "./webhooks.controller.js";

/** Pure. Stripe (test keys only, checked at boot) when payments are on; otherwise a provider that refuses to do anything. */
export function createPaymentProvider(config: Pick<AppConfig, "PAYMENTS_ENABLED" | "STRIPE_SECRET_KEY">): PaymentProvider {
  return config.PAYMENTS_ENABLED && config.STRIPE_SECRET_KEY ? new StripePaymentProvider(config.STRIPE_SECRET_KEY) : new DisabledPaymentProvider();
}

/** Phase 4b payments (docs/PAYMENTS.md): pay links, manual payments, refunds, the Stripe webhook, reconciliation and the sweeper. */
@Module({
  imports: [AuthModule],
  controllers: [InvoicePaymentsController, PaymentsController, ReconciliationController, WebhooksController],
  providers: [
    CallerTxService,
    ManualPaymentsService,
    PayLinksService,
    PaymentEventService,
    PaymentMessageProducer,
    PaymentMessagesService,
    { provide: PAYMENT_MESSAGE_PORT, useExisting: PaymentMessageProducer },
    PaymentSweeper,
    PaymentWorker,
    ReconciliationService,
    RefundsService,
    { provide: PAYMENT_PROVIDER, inject: [APP_CONFIG], useFactory: createPaymentProvider },
  ],
})
export class PaymentsModule {}
