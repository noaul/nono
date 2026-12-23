BEGIN;

-- Report all ambiguous owners before assigning any legacy records.
DO $$
DECLARE conflicts text;
BEGIN
  SELECT string_agg(reason, '; ' ORDER BY reason) INTO conflicts
  FROM (
    SELECT format('multiple sites for user %s (sites %s)', "userId", array_agg(id ORDER BY id)) AS reason
    FROM "Site" GROUP BY "userId" HAVING count(*) > 1
    UNION ALL
    SELECT format('address %s belongs to users %s', address, array_agg(DISTINCT owner ORDER BY owner))
    FROM (SELECT lower(username) AS address, id AS owner FROM "User"
          UNION ALL SELECT lower(slug), "userId" FROM "Site") AS addresses
    GROUP BY address HAVING count(DISTINCT owner) > 1
    UNION ALL
    SELECT format('folder %s has a parent belonging to another user', child.id)
    FROM "Folder" AS child JOIN "Folder" AS parent ON parent.id = child."parentId"
    WHERE child."userId" <> parent."userId"
    UNION ALL
    SELECT format('share %s targets another user''s folder', share.id)
    FROM "FolderShare" AS share JOIN "Folder" AS folder ON folder.id = share."folderId"
    WHERE share."userId" <> folder."userId"
  ) AS problems;
  IF conflicts IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot migrate bookmark spaces: %', conflicts;
  END IF;
END $$;

ALTER TABLE "AppConfig" ADD COLUMN "loginMethods" TEXT[] NOT NULL DEFAULT ARRAY['password', 'passkey'];
ALTER TABLE "AppConfig" ADD CONSTRAINT "AppConfig_login_methods" CHECK (
  cardinality("loginMethods") BETWEEN 1 AND 2 AND "loginMethods" <@ ARRAY['password', 'passkey']
);

CREATE UNIQUE INDEX "User_username_case_insensitive" ON "User" (lower("username"));
CREATE UNIQUE INDEX "Site_slug_case_insensitive" ON "Site" (lower("slug"));
CREATE UNIQUE INDEX "Site_userId_key" ON "Site" ("userId");
ALTER TABLE "User" ADD COLUMN "spaceOrdinalHighWatermark" INTEGER NOT NULL DEFAULT 1;

CREATE TABLE "Space" (
  "id" SERIAL PRIMARY KEY,
  "userId" INTEGER NOT NULL REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "ordinal" INTEGER NOT NULL CHECK ("ordinal" > 0),
  "slug" TEXT NOT NULL,
  "legacySlug" TEXT,
  "name" TEXT NOT NULL,
  "visibility" TEXT NOT NULL DEFAULT 'private' CHECK ("visibility" IN ('legacy', 'private', 'public')),
  "listed" BOOLEAN NOT NULL DEFAULT false,
  "isDefault" BOOLEAN NOT NULL DEFAULT false,
  "isHome" BOOLEAN NOT NULL DEFAULT false,
  "appearance" JSONB NOT NULL DEFAULT '{}',
  "archivedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Space_active_binding" CHECK ("archivedAt" IS NULL OR NOT ("isDefault" OR "isHome")),
  CONSTRAINT "Space_ordinal_address" CHECK ("slug" = "ordinal"::text OR "slug" ~ '^[a-z][a-z0-9_-]{0,39}$')
);
CREATE UNIQUE INDEX "Space_legacySlug_key" ON "Space" ("legacySlug");
CREATE UNIQUE INDEX "Space_id_userId_key" ON "Space" ("id", "userId");
CREATE UNIQUE INDEX "Space_userId_ordinal_key" ON "Space" ("userId", "ordinal");
CREATE UNIQUE INDEX "Space_userId_slug_key" ON "Space" ("userId", "slug");
CREATE UNIQUE INDEX "Space_one_default" ON "Space" ("userId") WHERE "isDefault";
CREATE UNIQUE INDEX "Space_one_home" ON "Space" ("isHome") WHERE "isHome";

INSERT INTO "Space" ("userId", "ordinal", "slug", "legacySlug", "name", "visibility", "isDefault", "isHome", "createdAt", "updatedAt")
SELECT u.id, 1, '1', NULLIF(s.slug, u.username), COALESCE(s.name, u."displayName"),
       CASE WHEN s.id IS NULL THEN 'private' ELSE 'legacy' END,
       true, u."isOwner", COALESCE(s."createdAt", u."createdAt"), CURRENT_TIMESTAMP
FROM "User" AS u LEFT JOIN "Site" AS s ON s."userId" = u.id
ORDER BY u.id;

-- Users created by setup, registration, seed or legacy maintenance get one empty default.
CREATE FUNCTION nono_create_default_space() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "Space" ("userId", "ordinal", "slug", "name", "visibility", "isDefault", "isHome", "updatedAt")
  VALUES (NEW.id, 1, '1', NEW."displayName", CASE WHEN NEW."isOwner" THEN 'legacy' ELSE 'private' END, true, NEW."isOwner", CURRENT_TIMESTAMP);
  RETURN NEW;
END $$;
CREATE TRIGGER "User_create_default_space" AFTER INSERT ON "User"
FOR EACH ROW EXECUTE FUNCTION nono_create_default_space();

-- Keep assigned numeric addresses retired even if a later restore removes their rows.
CREATE FUNCTION nono_track_space_ordinal() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE "User" SET "spaceOrdinalHighWatermark" = NEW."ordinal"
  WHERE id = NEW."userId" AND "spaceOrdinalHighWatermark" < NEW."ordinal";
  RETURN NEW;
END $$;
CREATE TRIGGER "Space_track_ordinal" AFTER INSERT OR UPDATE OF "ordinal" ON "Space"
FOR EACH ROW EXECUTE FUNCTION nono_track_space_ordinal();

-- Legacy maintenance inserts without a space id always target space 1.
CREATE FUNCTION nono_bind_legacy_space() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."spaceId" = 0 THEN
    SELECT id INTO STRICT NEW."spaceId" FROM "Space" WHERE "userId" = NEW."userId" AND "ordinal" = 1;
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['Folder', 'FolderShare', 'TrashItem', 'ApiToken', 'MobileBookmarkRequest']
  LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN "spaceId" INTEGER NOT NULL DEFAULT 0', table_name);
    EXECUTE format('UPDATE %I AS item SET "spaceId" = s.id FROM "Space" AS s WHERE item."userId" = s."userId" AND s."ordinal" = 1', table_name);
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("spaceId", "userId") REFERENCES "Space" (id, "userId") ON DELETE CASCADE ON UPDATE CASCADE', table_name, table_name || '_spaceId_userId_fkey');
    EXECUTE format('CREATE TRIGGER %I BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION nono_bind_legacy_space()', table_name || '_bind_legacy_space', table_name);
  END LOOP;
END $$;

ALTER TABLE "Folder" ADD COLUMN "visibility" TEXT NOT NULL DEFAULT 'inherited' CHECK ("visibility" IN ('inherited', 'private', 'public')),
                     ADD COLUMN "isInbox" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX "Folder_one_inbox" ON "Folder" ("spaceId") WHERE "isInbox";
CREATE UNIQUE INDEX "Folder_id_userId_spaceId_key" ON "Folder" ("id", "userId", "spaceId");
ALTER TABLE "Folder" DROP CONSTRAINT "Folder_parentId_fkey",
  ADD CONSTRAINT "Folder_parentId_userId_spaceId_fkey" FOREIGN KEY ("parentId", "userId", "spaceId") REFERENCES "Folder" ("id", "userId", "spaceId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "FolderShare" DROP CONSTRAINT "FolderShare_folderId_fkey",
  ADD CONSTRAINT "FolderShare_folderId_userId_spaceId_fkey" FOREIGN KEY ("folderId", "userId", "spaceId") REFERENCES "Folder" ("id", "userId", "spaceId") ON DELETE CASCADE ON UPDATE CASCADE;

DROP INDEX "Folder_userId_parentId_sortOrder_idx";
DROP INDEX "FolderShare_userId_folderId_idx";
DROP INDEX "TrashItem_userId_deletedAt_idx";
DROP INDEX "MobileBookmarkRequest_userId_requestId_key";
CREATE INDEX "Folder_userId_spaceId_parentId_sortOrder_idx" ON "Folder" ("userId", "spaceId", "parentId", "sortOrder");
CREATE INDEX "FolderShare_userId_spaceId_folderId_idx" ON "FolderShare" ("userId", "spaceId", "folderId");
CREATE INDEX "TrashItem_userId_spaceId_deletedAt_idx" ON "TrashItem" ("userId", "spaceId", "deletedAt");
CREATE UNIQUE INDEX "MobileBookmarkRequest_spaceId_requestId_key" ON "MobileBookmarkRequest" ("spaceId", "requestId");

COMMIT;
