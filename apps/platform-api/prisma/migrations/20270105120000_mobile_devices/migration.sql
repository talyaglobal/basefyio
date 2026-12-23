-- Phones and tablets signed in to the basefyio mobile app. Expand only: one new table, no existing table changed;
-- old code never reads or writes it.
-- CreateTable
CREATE TABLE IF NOT EXISTS "devices" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "platform" VARCHAR(16) NOT NULL,
    "name" VARCHAR(64) NOT NULL,
    "model" VARCHAR(64),
    "os_version" VARCHAR(64),
    "app_version" VARCHAR(32) NOT NULL,
    "locale" VARCHAR(64),
    "timezone" VARCHAR(64),
    "push_token" TEXT,
    "push_token_hash" CHAR(64),
    "push_environment" VARCHAR(16),
    "keycloak_user_id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "devices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "devices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "devices_user_id_idx" ON "devices"("user_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "devices_keycloak_user_id_idx" ON "devices"("keycloak_user_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "devices_push_token_hash_idx" ON "devices"("push_token_hash");
