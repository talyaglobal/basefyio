-- Careers: job postings, applications and their history (root console + public application form).
-- Additive and safe beside the running version: four new enum types and three new tables, nothing existing
-- is altered or dropped. The previous release never reads these tables. Every statement is guarded, so a
-- re-run is a no-op. Applications are refused until ROOT turns the `careers` feature flag on.


-- CreateEnum
DO $$ BEGIN
    CREATE TYPE "JobPostingStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'CLOSED');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
    CREATE TYPE "JobEmploymentType" AS ENUM ('FULL_TIME', 'PART_TIME', 'CONTRACT', 'INTERNSHIP');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
    CREATE TYPE "JobWorkMode" AS ENUM ('REMOTE', 'HYBRID', 'ONSITE');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateEnum
DO $$ BEGIN
    CREATE TYPE "JobApplicationStatus" AS ENUM ('NEW', 'REVIEWING', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED', 'WITHDRAWN');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "job_postings" (
    "id" TEXT NOT NULL,
    "slug" VARCHAR(120) NOT NULL,
    "title" VARCHAR(160) NOT NULL,
    "team" VARCHAR(80) NOT NULL,
    "location" VARCHAR(160),
    "work_mode" "JobWorkMode",
    "employment_type" "JobEmploymentType" NOT NULL DEFAULT 'FULL_TIME',
    "compensation" VARCHAR(200),
    "summary" VARCHAR(300) NOT NULL,
    "about" TEXT NOT NULL,
    "responsibilities" TEXT NOT NULL,
    "requirements" TEXT NOT NULL,
    "nice_to_have" TEXT,
    "offer" TEXT,
    "status" "JobPostingStatus" NOT NULL DEFAULT 'DRAFT',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "published_at" TIMESTAMP(3),
    "closes_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

CONSTRAINT "job_postings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "job_applications" (
    "id" TEXT NOT NULL,
    "reference" VARCHAR(16) NOT NULL,
    "posting_id" TEXT,
    "posting_title" VARCHAR(160) NOT NULL,
    "full_name" VARCHAR(160) NOT NULL,
    "email" VARCHAR(320) NOT NULL,
    "phone" VARCHAR(40),
    "location" VARCHAR(160) NOT NULL,
    "github_url" VARCHAR(300),
    "linkedin_url" VARCHAR(300),
    "website_url" VARCHAR(300),
    "proud_of" TEXT NOT NULL,
    "interest" TEXT,
    "availability" VARCHAR(200),
    "note" TEXT,
    "heard_from" VARCHAR(80),
    "cv_key" VARCHAR(300),
    "cv_file_name" VARCHAR(200),
    "cv_mime" VARCHAR(120),
    "cv_size" INTEGER,
    "cv_sha256" VARCHAR(64),
    "consent_notice_at" TIMESTAMP(3) NOT NULL,
    "consent_notice_version" VARCHAR(20) NOT NULL,
    "talent_pool_consent" BOOLEAN NOT NULL DEFAULT false,
    "status" "JobApplicationStatus" NOT NULL DEFAULT 'NEW',
    "rating" INTEGER,
    "retain_until" TIMESTAMP(3) NOT NULL,
    "ip_hash" VARCHAR(64),
    "user_agent" VARCHAR(300),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

CONSTRAINT "job_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "job_application_events" (
    "id" TEXT NOT NULL,
    "application_id" TEXT NOT NULL,
    "kind" VARCHAR(24) NOT NULL,
    "from_status" "JobApplicationStatus",
    "to_status" "JobApplicationStatus",
    "body" TEXT,
    "actor_user_id" TEXT,
    "actor_name" VARCHAR(160),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

CONSTRAINT "job_application_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "job_postings_slug_key" ON "job_postings"("slug");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "job_postings_status_deleted_at_idx" ON "job_postings"("status", "deleted_at");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "job_applications_reference_key" ON "job_applications"("reference");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "job_applications_status_created_at_idx" ON "job_applications"("status", "created_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "job_applications_posting_id_idx" ON "job_applications"("posting_id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "job_applications_email_idx" ON "job_applications"("email");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "job_application_events_application_id_created_at_idx" ON "job_application_events"("application_id", "created_at");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "job_applications" ADD CONSTRAINT "job_applications_posting_id_fkey" FOREIGN KEY ("posting_id") REFERENCES "job_postings"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "job_application_events" ADD CONSTRAINT "job_application_events_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "job_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
