import { Module } from "@nestjs/common";
import { AccessTokenService } from "./access-token.service.js";
import { AuthController } from "./auth.controller.js";
import { AuthService } from "./auth.service.js";
import { MeController } from "./me.controller.js";
import { PasswordService } from "./password.service.js";
import { DbPrincipalValidator, PRINCIPAL_VALIDATOR } from "./principal-validator.js";

/** Authentication: token verification, /me, login, refresh-token rotation and logout. */
@Module({
  controllers: [AuthController, MeController],
  providers: [AccessTokenService, AuthService, PasswordService, { provide: PRINCIPAL_VALIDATOR, useClass: DbPrincipalValidator }],
  exports: [AccessTokenService, PRINCIPAL_VALIDATOR],
})
export class AuthModule {}
