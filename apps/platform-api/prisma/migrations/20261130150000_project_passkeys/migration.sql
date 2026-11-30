-- Per-project passkey (WebAuthn) sign-in through the hosted login. Off by default; additive, no data change.
-- The project's realm is changed only when its owner turns the switch on.
ALTER TABLE "project_auth_configs" ADD COLUMN "passkey_enabled" BOOLEAN NOT NULL DEFAULT false;
