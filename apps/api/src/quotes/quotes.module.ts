import { Module } from "@nestjs/common";
import { PublicQuotesController } from "./public-quotes.controller.js";
import { QuoteExpiryProcessor, QuoteExpiryWorker } from "./quote-expiry.js";
import { QuotesController } from "./quotes.controller.js";
import { QuotesService } from "./quotes.service.js";

@Module({
  controllers: [QuotesController, PublicQuotesController],
  providers: [QuotesService, QuoteExpiryProcessor, QuoteExpiryWorker],
  exports: [QuotesService],
})
export class QuotesModule {}
