-- The language of the mail a person without an account gets (packages/i18n codes): team invitations, status page
-- subscriptions and job applications. Expand only: nullable columns, no default, no data touched; old code never
-- reads or writes them. NULL means none was stated: the inviter's language for an invitation, English otherwise.
-- AlterTable
ALTER TABLE "team_invites" ADD COLUMN IF NOT EXISTS "locale" TEXT;
ALTER TABLE "platform_status_subscribers" ADD COLUMN IF NOT EXISTS "locale" TEXT;
ALTER TABLE "job_applications" ADD COLUMN IF NOT EXISTS "locale" TEXT;
