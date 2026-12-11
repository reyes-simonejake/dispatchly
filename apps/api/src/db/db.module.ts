import { Global, Module } from "@nestjs/common";
import { AuditService } from "./audit.service.js";
import { DbContextService } from "./db-context.service.js";
import { DbLoginGuard } from "./db-login.guard.js";
import { PrismaService } from "./prisma.service.js";

/** Database access. Feature modules inject DbContextService (and AuditService), never PrismaService. */
@Global()
@Module({
  providers: [PrismaService, DbContextService, AuditService, DbLoginGuard],
  exports: [DbContextService, AuditService],
})
export class DbModule {}
