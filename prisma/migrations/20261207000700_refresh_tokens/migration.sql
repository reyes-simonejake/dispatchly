-- Refresh tokens (handoff item 6). Only the hash of the opaque token is stored.
-- RLS: SYSTEM only. The login / refresh path runs as SYSTEM for one company (runAsSystem(companyId)); ADMIN,
-- CITY_MANAGER, STAFF and SUBCONTRACTOR sessions see and write nothing here, and with no session context the
-- policy is NULL (fail closed).
-- Refresh starts from a token the client presents, before the company is known: app_refresh_token_lookup(hash)
-- is a SECURITY DEFINER lookup (like app_login_lookup) that returns the routing columns for ONE exact hash.

CREATE TABLE "refresh_tokens" (
    "id" UUID NOT NULL,
    "companyId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "familyId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "replacedById" UUID,
    "userAgent" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "refresh_tokens_tokenHash_key" ON "refresh_tokens"("tokenHash");
CREATE INDEX "refresh_tokens_userId_idx" ON "refresh_tokens"("userId");
CREATE INDEX "refresh_tokens_familyId_idx" ON "refresh_tokens"("familyId");
CREATE INDEX "refresh_tokens_expiresAt_idx" ON "refresh_tokens"("expiresAt");

ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_replacedById_fkey" FOREIGN KEY ("replacedById") REFERENCES "refresh_tokens"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "refresh_tokens" ADD CONSTRAINT refresh_tokens_hash_len CHECK (char_length("tokenHash") >= 32);
ALTER TABLE "refresh_tokens" ADD CONSTRAINT refresh_tokens_expiry CHECK ("expiresAt" > "createdAt");

ALTER TABLE "refresh_tokens" ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON "refresh_tokens" TO dispatchly_app;
CREATE POLICY refresh_tokens_system ON "refresh_tokens" FOR ALL
  USING ("companyId" = app_company_id() AND app_role() = 'SYSTEM')
  WITH CHECK ("companyId" = app_company_id() AND app_role() = 'SYSTEM');

CREATE FUNCTION app_refresh_token_lookup(p_hash text)
RETURNS TABLE (id uuid, "companyId" uuid, "userId" uuid, "familyId" uuid, "expiresAt" timestamptz,
               "revokedAt" timestamptz, "replacedById" uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT t."id", t."companyId", t."userId", t."familyId", t."expiresAt", t."revokedAt", t."replacedById"
  FROM "refresh_tokens" t WHERE t."tokenHash" = p_hash
$$;
REVOKE ALL ON FUNCTION app_refresh_token_lookup(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_refresh_token_lookup(text) TO dispatchly_app;

/* DOWN (manual): DROP FUNCTION app_refresh_token_lookup(text); DROP TABLE "refresh_tokens"; */
