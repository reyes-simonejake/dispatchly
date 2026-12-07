-- Company lookup before a session exists (handoff item 3).
-- RLS hides every company until app.company_id is set, but login (slug) and public lead intake (widget key)
-- need to find the company FIRST. Two narrow SECURITY DEFINER functions return ONLY the uuid, never a row,
-- exactly like app_login_lookup. Callers must rate-limit them (they reveal whether a slug / key exists).

ALTER TABLE "companies" ADD COLUMN "slug" TEXT;
ALTER TABLE "companies" ADD COLUMN "widgetKey" TEXT;

-- Backfill any existing company (only dev data exists) with a stable, unique slug.
UPDATE "companies" SET "slug" = 'company-' || replace("id"::text, '-', '') WHERE "slug" IS NULL;
ALTER TABLE "companies" ALTER COLUMN "slug" SET NOT NULL;

CREATE UNIQUE INDEX "companies_slug_key" ON "companies"("slug");
CREATE UNIQUE INDEX "companies_widgetKey_key" ON "companies"("widgetKey");

-- slug: lowercase letters/digits separated by single hyphens, 2-63 chars (DNS-label safe).
ALTER TABLE "companies" ADD CONSTRAINT companies_slug_format
  CHECK ("slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length("slug") BETWEEN 2 AND 63);
-- widgetKey: an opaque public identifier, e.g. 'wk_' + 32 hex chars. NULL = public intake disabled.
-- It is embedded in the customer's website, so it is NOT a secret; it only selects the tenant.
ALTER TABLE "companies" ADD CONSTRAINT companies_widget_key_format
  CHECK ("widgetKey" IS NULL OR "widgetKey" ~ '^wk_[A-Za-z0-9]{24,64}$');

CREATE FUNCTION app_company_by_slug(p_slug text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c."id" FROM "companies" c WHERE c."slug" = lower(p_slug)
$$;
REVOKE ALL ON FUNCTION app_company_by_slug(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_company_by_slug(text) TO dispatchly_app;

CREATE FUNCTION app_company_by_widget_key(p_key text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT c."id" FROM "companies" c WHERE p_key IS NOT NULL AND c."widgetKey" = p_key
$$;
REVOKE ALL ON FUNCTION app_company_by_widget_key(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_company_by_widget_key(text) TO dispatchly_app;

/* DOWN (manual):
DROP FUNCTION app_company_by_widget_key(text); DROP FUNCTION app_company_by_slug(text);
ALTER TABLE "companies" DROP CONSTRAINT companies_widget_key_format, DROP CONSTRAINT companies_slug_format;
DROP INDEX "companies_widgetKey_key"; DROP INDEX "companies_slug_key";
ALTER TABLE "companies" DROP COLUMN "widgetKey", DROP COLUMN "slug"; */
