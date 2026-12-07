import type { INestApplication } from "@nestjs/common";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { ProblemDetails } from "@dispatchly/shared";
import type { NextFunction, Request, Response } from "express";
import helmet from "helmet";
import { standardSchemaConverter, zodToOpenApi } from "./common/openapi.js";
import type { AppConfig } from "./config/env.js";

export const DOCS_PATH = "docs";

/** HTTP hardening, CORS and OpenAPI. Shared by main.ts and the HTTP tests so both run the same stack. */
export function configureApp(app: INestApplication, config: AppConfig): void {
  const express = app.getHttpAdapter().getInstance() as { disable(name: string): void; set(k: string, v: unknown): void };
  express.disable("x-powered-by");
  // Behind one proxy hop (Render/Fly) so req.ip is the client, for rate limiting in Phase 2.
  express.set("trust proxy", 1);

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
    credentials: false,
    maxAge: 600,
  });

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
