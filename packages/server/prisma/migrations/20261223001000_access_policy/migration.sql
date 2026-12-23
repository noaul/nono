ALTER TABLE "User"
  ADD COLUMN "isOwner" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "status" TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN "membership" TEXT NOT NULL DEFAULT 'standard',
  ADD COLUMN "vipExpiresAt" TIMESTAMP(3),
  ADD COLUMN "emailVerifiedAt" TIMESTAMP(3),
  ADD COLUMN "platformPermissions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "groupMemberships" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "attributes" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "businessRules" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "quotaOverrides" JSONB NOT NULL DEFAULT '{}';

ALTER TABLE "AppConfig" ADD COLUMN "accessPolicy" JSONB;

UPDATE "User" SET "isOwner" = true
WHERE "id" = (
  SELECT "id" FROM "User"
  WHERE "role" = 'admin'
  ORDER BY (lower("username") = 'nono') DESC, ("passwordHash" <> '') DESC, "id"
  LIMIT 1
);

UPDATE "User" SET "platformPermissions" = ARRAY['users:read', 'users:manage', 'audit:read']
WHERE "role" = 'admin' AND NOT "isOwner";

CREATE UNIQUE INDEX "User_single_owner" ON "User" ("isOwner") WHERE "isOwner";
ALTER TABLE "User" ADD CONSTRAINT "User_owner_active_admin" CHECK (NOT "isOwner" OR ("role" = 'admin' AND "status" = 'active'));
