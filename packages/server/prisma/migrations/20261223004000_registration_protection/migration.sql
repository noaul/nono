ALTER TABLE "AppConfig" ADD COLUMN "registrationPolicy" JSONB NOT NULL DEFAULT '{}';

CREATE TABLE "RegistrationCode" (
    "addressHash" TEXT PRIMARY KEY,
    "digest" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX "RegistrationCode_expiresAt_idx" ON "RegistrationCode" ("expiresAt");

CREATE TABLE "RegistrationInvite" (
    "id" SERIAL PRIMARY KEY,
    "digest" TEXT NOT NULL UNIQUE,
    "email" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3)
);
