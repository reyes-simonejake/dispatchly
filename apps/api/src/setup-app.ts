import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { ProblemDetails } from "@dispatchly/shared";
import type { NextFunction, Request, Response } from "express";
import helmet from "helmet";
import { jsonOnly } from "./common/json-only.js";
import { standardSchemaConverter, zodToOpenApi } from "./common/openapi.js";
import type { AppConfig } from "./config/env.js";

export const DOCS_PATH = "docs";
/** Largest JSON request body accepted. */
export const JSON_BODY_LIMIT = "32kb";

/** HTTP hardening, CORS and OpenAPI. Shared by main.ts and the HTTP tests so both run the same stack. */
export function configureApp(app: INestApplication, config: AppConfig): void {
  const express = app.getHttpAdapter().getInstance() as { disable(name: string): void; set(k: string, v: unknown): void };
  express.disable("x-powered-by");
  // Which X-Forwarded-For hops to believe for req.ip (Phase 2 rate limit). Config, default none (SEC-15).
  express.set("trust proxy", config.TRUST_PROXY);

  // Request bodies are small JSON documents. A tighter cap than Express's 100 KB default stops oversized public posts early.
  const withBodyParser = app as INestApplication & { useBodyParser?: (type: string, options: { limit: string }) => void };
  withBodyParser.useBodyParser?.("json", { limit: JSON_BODY_LIMIT });

  const strict = helmet();
  // Swagger UI needs inline scripts/styles; relax CSP for /docs only.
  const docs = helmet({
    contentSecurityPolicy: {
      directives: { "script-src": ["'self'", "'unsafe-inline'"], "style-src": ["'self'", "'unsafe-inline'"], "img-src": ["'self'", "data:"] },
    },
  });
  app.use((req: Request, res: Response, next: NextFunction) =>
    req.path === `/${DOCS_PATH}` || req.path.startsWith(`/${DOCS_PATH}/`) ? docs(req, res, next) : strict(req, res, next),
  );

  app.enableCors({
    origin: config.CORS_ORIGINS,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["Authorization", "Content-Type"],
    exposedHeaders: ["Retry-After"], // so the booking form can say how long to wait
    credentials: false,
    maxAge: 600,
  });

  // SEC-25: after CORS so the browser can read the 415, before the body parsers (Nest adds them at init).
  app.use(jsonOnly);

  if (config.OPENAPI_ENABLED) {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle("Dispatchly API")
        .setDescription(
          "Multi-city CRM and operations API. Money is integer minor units (PHP centavos). Timestamps are UTC. " +
            "Errors are RFC 9457 problem details (application/problem+json).",
        )
        .setVersion("0.1.0")
        .addBearerAuth()
        .build(),
      { standardSchemaConverter },
    );
    doc.components = { ...doc.components, schemas: { ...doc.components?.schemas, ProblemDetails: zodToOpenApi(ProblemDetails) } };
    SwaggerModule.setup(DOCS_PATH, app, doc, { jsonDocumentUrl: `${DOCS_PATH}/openapi.json` });
  }
}
