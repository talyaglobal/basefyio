import type { Metadata } from "next";
import { withAbsoluteSiteUrls } from "@/lib/absolute-site-metadata";

const pageDescription =
  "Backups and point-in-time recovery: nightly base backups, continuous change archiving, and how to restore a project or rewind it to an exact moment.";

export async function generateMetadata(): Promise<Metadata> {
  return withAbsoluteSiteUrls("/docs/backups", {
    title: "Backups & PITR",
    description: pageDescription,
    openGraph: {
      title: "Backups & PITR | basefyio Docs",
      description: pageDescription,
    },
  });
}

export default function BackupsDocs() {
  return (
    <div>
      <h1>Backups &amp; point-in-time recovery</h1>
      <p>
        basefyio protects every project database in two layers: a nightly backup you can restore
        from, and point-in-time recovery (PITR) that rewinds the database to a moment of your
        choice, so an accidental <code>DELETE</code> at 14:32 can be undone by recovering to 14:31.
      </p>

      <blockquote>
        <p>
          <strong>Update 28 November 2026.</strong> basefyio moved to new infrastructure. While we
          rebuild it on the new platform, restoring a project to an exact second from the dashboard
          is paused, and the Point-in-time recovery panel refuses new restores; until it is switched
          back on, a restore lands on the nearest nightly snapshot. Nightly backups of
          active projects keep running. If you need to recover data, write to{" "}
          <a href="mailto:support@basefyio.com">support@basefyio.com</a> and we will help you right
          away. Self-hosted installations are not affected.
        </p>
      </blockquote>

      <h2>How it works</h2>
      <ul>
        <li><strong>Nightly backups</strong> — taken automatically for every project; nothing to configure. The backup page of a project lists them with their health, including whether the newest one has been proven restorable.</li>
        <li><strong>Base backups and change archive</strong> — base backups run nightly and cover the whole database cluster, so they cannot be started per project. Changes are archived continuously between them.</li>
        <li><strong>Retention</strong> — nightly project backups and document-store backups are kept 14 days, counted from the time the backup was taken, and older copies are removed on schedule. The point-in-time recovery window is 7 days. The backup page shows when each backup was taken. The recovery window is shown in the dashboard with its start, the point exact recovery reaches back to, the latest recoverable moment and the retention in days.</li>
      </ul>

      <h2>Restore a backup</h2>
      <p>
        Open the project and choose <strong>Backup</strong>, pick a backup and restore it. Restoring
        defaults to a <strong>new project</strong>, so the original stays untouched; overwriting
        the existing project asks you to type its name first.
      </p>
      <ul>
        <li>
          <strong>Privileges come back as they were.</strong> Table and column grants, row-level
          security and policies are restored exactly; a table you kept closed to the API stays
          closed. Grants are mapped onto the restoring project&apos;s roles, and a grant to any role
          outside the project is skipped. Backups taken before 7 December 2026 have no grants in them:
          their tables get the project&apos;s default API grants, and the restore says so.
        </li>
        <li>
          <strong>Overwrite returns the project to the backup.</strong> A copy of the current database
          is saved to Cloud Backups first (kept 24 hours). Then tables, views and sequences that are not
          in the backup are removed, and the backup is replayed.
        </li>
        <li>
          <strong>Restore as a new project</strong> also brings the Data access settings and the
          realtime switches of the original project.
        </li>
        <li>
          <strong>Not included:</strong> user passwords (users are recreated and sign in after a password
          reset), flows, webhooks and secrets.
        </li>
      </ul>

      <h2>Recover to a point in time</h2>
      <ol>
        <li>Open <strong>Backup</strong> and find the <em>Point-in-time recovery</em> panel.</li>
        <li>Pick the date and time to recover to. The picker includes seconds and the confirmation shows your time zone. A time outside the recovery window is flagged before anything runs.</li>
        <li>Type <code>RESTORE</code> to confirm, then choose <strong>Recover database</strong>.</li>
        <li>The dialog follows the restore step by step: waiting for a slot, checking backups, downloading, replaying changes, extracting your database, writing it back. It usually takes several minutes. You can close the dialog; the restore keeps running and the panel shows its status, also after a reload.</li>
      </ol>
      <p>
        Restores run in the background, one at a time across the platform, so a restore never
        slows down other databases. One restore per project can be active at once, and a project
        can start up to three per hour. The final write into your database is all or nothing:
        if it fails, or the restore runs past its time limit, it is rolled back and your data stays
        as it was. A failed restore says why in the dialog and in the project activity log.
      </p>
      <h3>Over the API</h3>
      <p>
        <code>POST /api/projects/&#123;id&#125;/pitr/restore</code> with{" "}
        <code>&#123; &quot;targetTime&quot;: &quot;2026-11-20T14:31:00Z&quot; &#125;</code> answers{" "}
        <code>202</code> with a job (<code>jobId</code>, <code>status</code>, <code>phase</code>,{" "}
        <code>message</code>). Poll <code>GET /api/projects/&#123;id&#125;/pitr/restore/&#123;jobId&#125;</code>{" "}
        until <code>status</code> is <code>succeeded</code> or <code>failed</code>;{" "}
        <code>GET /api/projects/&#123;id&#125;/pitr/status</code> returns the newest job. A second
        restore while one is active answers <code>409</code> with the active job id; more than three
        per hour answers <code>429</code>. Tokens need <code>backups:write</code> to start a restore and{" "}
        <code>backups:read</code> to read its status.
      </p>
      <p>
        Exact recovery reaches back to the start of the continuous archive. For an earlier time the
        database is restored to the nearest snapshot instead, and the panel says so. A new project
        has no base backup until the first nightly run, so recovery becomes available after that.
      </p>

      <h2>Off-site copies</h2>
      <p>
        An off-site copy is a second copy of your backups in an S3-compatible bucket somewhere else,
        so losing the host does not lose the backups. It is a platform setting that stays off until
        the operator configures a bucket and an encryption key; the project&apos;s{" "}
        <strong>Backup</strong> page shows whether copies are enabled and encrypted, and an{" "}
        <strong>Off-site</strong> chip on every backup that has a copy.
      </p>
      <ul>
        <li><strong>What is copied:</strong> the nightly project archives, the cluster base backups and change-log segments, and document-store backups. Each is copied right after it is made, and a nightly reconcile at 05:00 UTC copies what was missed.</li>
        <li><strong>Encryption:</strong> copies are encrypted with AES-256-GCM before they leave the server. Nothing is uploaded unencrypted unless the operator explicitly allows it. Keep the key outside the server: without it the copies cannot be read.</li>
        <li><strong>Retention:</strong> copies are never deleted by basefyio; the bucket&apos;s lifecycle rule decides how long they stay.</li>
      </ul>
      <p>
        Self-hosting: set <code>BACKUP_ENC_KEY</code>, <code>BACKUP_S3_ENDPOINT</code>,{" "}
        <code>BACKUP_S3_BUCKET</code>, <code>BACKUP_S3_ACCESS_KEY</code> and{" "}
        <code>BACKUP_S3_SECRET_KEY</code> on the API. The full variable list, bucket examples and
        how to decrypt a copy are in{" "}
        <a href="https://github.com/talyaglobal/basefyio/blob/main/docs/ops/backup-offsite-and-verification.md">docs/ops/backup-offsite-and-verification.md</a>.
      </p>

      <h2>Restore verification</h2>
      <p>
        A backup nobody has restored is a hope, so the platform restores one for you. Every Sunday
        at 05:00 UTC it picks the project that has gone longest without a check, restores its newest
        nightly archive into a throwaway database, compares the table row counts with the ones
        recorded when the backup was made, deletes the throwaway database and records the result.
        It rotates through projects, one per run, so a given project is checked every few weeks, not
        every week.
      </p>
      <ul>
        <li><strong>PASSED</strong> — no restore errors and every table and count matches.</li>
        <li><strong>FAILED</strong> — something did not match; the details list the missing tables, mismatched counts and the first errors, and the operator is alerted.</li>
        <li><strong>SKIPPED</strong> — no archive yet, the archive is above the size cap, or there was not enough disk space.</li>
      </ul>
      <p>
        The <strong>Backup</strong> page shows the latest result and the history. Choose{" "}
        <strong>Verify now</strong> to run the check for that project immediately (the API route is{" "}
        <code>POST /api/projects/&#123;id&#125;/backups/verify</code>, answered with <code>202</code>).
      </p>

      <h2>Self-hosting: Kubernetes restore driver</h2>
      <p>
        On Docker Compose, point-in-time recovery uses base backups and archived change logs as
        described above; <code>scripts/enable-pitr.sh</code> turns it on. A second driver exists for
        installations that run the database on Kubernetes with CloudNativePG: it restores a single
        project to a chosen time without touching other projects and saves a rollback copy first.
        It is off by default and is enabled with <code>PITR_CLUSTER_MODE=on</code> on the API; new
        restores can also be refused with <code>PITR_RESTORE_ENABLED=false</code> (the API answers{" "}
        <code>503</code>). Details:{" "}
        <a href="https://github.com/talyaglobal/basefyio/blob/main/docs/ops/point-in-time-recovery.md">docs/ops/point-in-time-recovery.md</a>.
      </p>

      <h2>Good practice</h2>
      <ul>
        <li>Export what matters to you as well: the project <strong>Export</strong> page produces a copy you hold yourself.</li>
        <li>Try a risky migration on a <a href="/docs/branches">branch</a> first.</li>
        <li>Recovery rewinds the whole database. Anything written after the chosen moment is not in the result.</li>
      </ul>
    </div>
  );
}
