import { Module } from "@nestjs/common";
import { PublicQuotesController } from "./public-quotes.controller.js";
import { QUOTE_MESSAGE_PORT, QuoteMessageProducer } from "./quote-message.js";
import { QuoteExpiryProcessor, QuoteExpiryWorker } from "./quote-expiry.js";
import { QuotesController } from "./quotes.controller.js";
import { QuotesService } from "./quotes.service.js";

@Module({
  controllers: [QuotesController, PublicQuotesController],
  providers: [QuotesService, QuoteMessageProducer, { provide: QUOTE_MESSAGE_PORT, useExisting: QuoteMessageProducer }, QuoteExpiryProcessor, QuoteExpiryWorker],
  exports: [QuotesService],
})
export class QuotesModule {}
