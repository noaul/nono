BEGIN;
CREATE TABLE "McpGrant" (
  "id" TEXT PRIMARY KEY,
  "userId" INTEGER NOT NULL,
  "spaceId" INTEGER NOT NULL,
  "clientId" TEXT NOT NULL,
  "redirectUri" TEXT NOT NULL,
  "resource" TEXT NOT NULL,
  "scopes" TEXT[] NOT NULL,
  "challenge" TEXT NOT NULL,
  "codeHash" TEXT UNIQUE,
  "accessHash" TEXT UNIQUE,
  "refreshHash" TEXT UNIQUE,
  "accessUntil" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY ("spaceId", "userId") REFERENCES "Space"("id", "userId") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "McpGrant_userId_expiresAt_idx" ON "McpGrant" ("userId","expiresAt");
CREATE FUNCTION nono_revoke_archived_space() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "McpGrant" WHERE "spaceId" = NEW.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER revoke_space_mcp AFTER UPDATE OF "archivedAt" ON "Space"
  FOR EACH ROW WHEN (NEW."archivedAt" IS NOT NULL) EXECUTE FUNCTION nono_revoke_archived_space();
COMMIT;
