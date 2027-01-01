import { Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";
import { AccessGuard } from "./auth/access.guard.js";
import { AuthModule } from "./auth/auth.module.js";
import { JwtAuthGuard } from "./auth/jwt-auth.guard.js";
import { AuditInterceptor } from "./common/audit.interceptor.js";
import { IpRateLimitGuard, UserRateLimitGuard } from "./common/rate-limit.guard.js";
import { RateLimitModule } from "./ratelimit/rate-limit.module.js";
import { ProblemDetailsFilter } from "./common/problem-details.js";
import { createValidationPipe } from "./common/validation.js";
import { ConfigModule } from "./config/config.module.js";
import { DbModule } from "./db/db.module.js";
import { TenantTransactionInterceptor } from "./db/tenant-transaction.interceptor.js";
import { HealthModule } from "./health/health.module.js";
import { CustomersModule } from "./customers/customers.module.js";
import { IntakeModule } from "./intake/intake.module.js";
import { LeadsModule } from "./leads/leads.module.js";
import { ReferenceModule } from "./reference/reference.module.js";
import { QueueModule } from "./queue/queue.module.js";
import { RoutingModule } from "./routing/routing.module.js";
import { BookingsModule } from "./bookings/bookings.module.js";
import { InvoicesModule } from "./invoices/invoices.module.js";
import { JobsModule } from "./jobs/jobs.module.js";
import { PaymentsModule } from "./payments/payments.module.js";
import { InsightsModule } from "./insights/insights.module.js";
import { PayrollModule } from "./payroll/payroll.module.js";
import { PhotosModule } from "./photos/photos.module.js";
import { PricingModule } from "./pricing/pricing.module.js";
import { QuotesModule } from "./quotes/quotes.module.js";
import { SchedulingModule } from "./scheduling/scheduling.module.js";

/**
 * Request pipeline (in order): IpRateLimitGuard (per address) → JwtAuthGuard (who) → AccessGuard (role + city) → UserRateLimitGuard → TenantTransactionInterceptor
 * (one RLS-scoped transaction) → AuditInterceptor (every mutation leaves an audit row) → validation pipe (Zod contract) → handler → ProblemDetailsFilter on any error.
 * Guards are global and deny by default; routes opt out with @Public().
 */
@Module({
  imports: [ConfigModule, RateLimitModule, DbModule, AuthModule, HealthModule, RoutingModule, QueueModule, IntakeModule, LeadsModule, CustomersModule, ReferenceModule, SchedulingModule, PricingModule, QuotesModule, BookingsModule, JobsModule, PhotosModule, InvoicesModule, PaymentsModule, PayrollModule, InsightsModule],
  providers: [
    { provide: APP_GUARD, useClass: IpRateLimitGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: AccessGuard },
    { provide: APP_GUARD, useClass: UserRateLimitGuard },
    { provide: APP_INTERCEPTOR, useClass: TenantTransactionInterceptor },
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
    { provide: APP_PIPE, useFactory: createValidationPipe },
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
  ],
})
export class AppModule {}
