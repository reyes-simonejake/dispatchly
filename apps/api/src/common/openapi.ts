import type { SchemaObject, StandardSchemaConverter } from "@nestjs/swagger";
import { z } from "zod";

/** Converts a contract schema to an OpenAPI 3.0 schema object (for @ApiOkResponse etc.). */
export function zodToOpenApi(schema: z.ZodType, io: "input" | "output" = "output"): SchemaObject {
  const json = z.toJSONSchema(schema, { target: "openapi-3.0", io, unrepresentable: "any" }) as Record<string, unknown>;
  delete json.$schema;
  return json as SchemaObject;
}

function isZodSchema(schema: unknown): schema is z.ZodType {
  return (
    typeof schema === "object" &&
    schema !== null &&
    (schema as { "~standard"?: { vendor?: string } })["~standard"]?.vendor === "zod"
  );
}

/** Lets SwaggerModule document `@Body({ schema })` / `@Query({ schema })` parameters declared with Zod. */
export const standardSchemaConverter: StandardSchemaConverter = (schema, { schemaType }) =>
  isZodSchema(schema) ? { schema: zodToOpenApi(schema, schemaType) } : undefined;

/** Problem-details response schema, reused by every error response in the docs. */
export const problemResponse = (description: string) => ({
  description,
  content: { "application/problem+json": { schema: { $ref: "#/components/schemas/ProblemDetails" } } },
});
