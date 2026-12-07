import { Module } from "@nestjs/common";
import { AccessTokenService } from "./access-token.service.js";
import { MeController } from "./me.controller.js";
import { DbPrincipalValidator, PRINCIPAL_VALIDATOR } from "./principal-validator.js";

/** Authentication skeleton: token verification and /me. Login and refresh rotation arrive in Phase 2. */
@Module({
  controllers: [MeController],
  providers: [AccessTokenService, { provide: PRINCIPAL_VALIDATOR, useClass: DbPrincipalValidator }],
  exports: [AccessTokenService, PRINCIPAL_VALIDATOR],
})
export class AuthModule {}
