import { Global, Module } from "@nestjs/common";
import { loadConfig, type AppConfig } from "./env.js";

/** Injection token for the validated, read-only AppConfig. */
export const APP_CONFIG = Symbol("APP_CONFIG");
export type { AppConfig };

/** Validates process.env once at boot (fail fast) and exposes it as a frozen object. */
@Global()
@Module({
  providers: [{ provide: APP_CONFIG, useFactory: (): AppConfig => Object.freeze(loadConfig(process.env)) }],
  exports: [APP_CONFIG],
})
export class ConfigModule {}
