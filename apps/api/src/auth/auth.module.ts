import { Module } from "@nestjs/common";
import { AccessTokenService } from "./access-token.service.js";
import { MeController } from "./me.controller.js";

/** Authentication skeleton: token verification and /me. Login and refresh rotation arrive in Phase 2. */
@Module({
  controllers: [MeController],
  providers: [AccessTokenService],
  exports: [AccessTokenService],
})
export class AuthModule {}
