import { Global, Module } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../config/config.module.js";
import { RateLimitService } from "./rate-limit.service.js";
import { RedisWindowStore } from "./window-store.js";

/** Shared (Redis) rate limiting for the whole API. Global so any service can ask for a named limiter. */
@Global()
@Module({
  providers: [
    {
      provide: RateLimitService,
      inject: [APP_CONFIG],
      useFactory: (config: AppConfig): RateLimitService => {
        const base = { prefix: config.QUEUE_PREFIX, secret: config.JWT_REFRESH_SECRET };
        if (config.RATE_LIMIT_STORE === "memory") return new RateLimitService({ ...base, store: null });
        // The service logs the first failure itself; the store's own error events are the same news.
        const store = new RedisWindowStore(config.REDIS_URL, () => undefined);
        return new RateLimitService({ ...base, store, connect: () => store.connect() });
      },
    },
  ],
  exports: [RateLimitService],
})
export class RateLimitModule {}
