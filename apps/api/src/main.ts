import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { APP_CONFIG, type AppConfig } from "./config/config.module.js";
import { configureApp } from "./setup-app.js";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  const config = app.get<AppConfig>(APP_CONFIG);
  configureApp(app, config);
  if (config.NODE_ENV === "production" && config.TRUST_PROXY === 0) {
    Logger.warn("TRUST_PROXY=0: behind a proxy every visitor would share one rate limit. Set 1 behind one platform proxy.", "Bootstrap");
  }
  app.enableShutdownHooks();
  await app.listen(config.PORT);
  Logger.log(`API listening on port ${config.PORT}${config.OPENAPI_ENABLED ? " (docs at /docs)" : ""}`, "Bootstrap");
}

await bootstrap();
