BEGIN;
-- Existing connections retain their original authorization until the owner reconnects.
ALTER TABLE "ApiToken" ADD COLUMN "allSpaces" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "McpGrant" ADD COLUMN "allSpaces" BOOLEAN NOT NULL DEFAULT false;

-- Only legacy single-space grants should be revoked when the original space is archived.
CREATE OR REPLACE FUNCTION nono_revoke_archived_space() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "McpGrant" WHERE "spaceId" = NEW.id AND NOT "allSpaces";
  RETURN NEW;
END;
$$;
COMMIT;
