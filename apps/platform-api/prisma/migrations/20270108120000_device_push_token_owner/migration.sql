-- One signed-in device per push token. Additive: no column changes, and the version before this one keeps working. It
-- writes the token to its own row first and clears the other rows afterwards, in one transaction, so the rule is checked
-- at the end of the transaction (DEFERRABLE INITIALLY DEFERRED). A unique index cannot wait, and a unique constraint
-- cannot leave rows out, hence an exclusion constraint. A device that is signed out is not covered.

-- Where two rows hold a token already, the last one used keeps it.
UPDATE "devices" d
SET "push_token" = NULL, "push_token_hash" = NULL, "push_environment" = NULL
WHERE d."revoked_at" IS NULL AND EXISTS (
    SELECT 1 FROM "devices" o
    WHERE o."push_token_hash" = d."push_token_hash" AND o."revoked_at" IS NULL
      AND (o."last_seen_at", o."id") > (d."last_seen_at", d."id")
);

ALTER TABLE "devices" DROP CONSTRAINT IF EXISTS "devices_live_push_token_excl";
ALTER TABLE "devices" ADD CONSTRAINT "devices_live_push_token_excl"
    EXCLUDE USING btree ("push_token_hash" WITH =)
    WHERE ("revoked_at" IS NULL AND "push_token_hash" IS NOT NULL)
    DEFERRABLE INITIALLY DEFERRED;
