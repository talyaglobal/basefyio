# Document store backup and restore

The Data Engine keeps every project's records, and their vectors, in one MongoDB database
(`DATA_ENGINE_CONTAINER`, `basefyio-apps` by default). The platform API backs that database up
every night into the platform object store, as files a stock `mongorestore --gzip` reads.

What this covers, and what it does not:

- One backup per night (02:30 UTC), kept 14 days (`DOCSTORE_BACKUP_RETENTION_DAYS`).
- Recovery is **operator-assisted**: an operator restores a run on request, with the steps below.
- There is no self-service restore, no per-project restore tool and no point-in-time recovery;
  a restore brings back the state of one nightly run.
- The backup lives in the same object store as the platform's other backups. When off-site copies
  are configured (`BACKUP_S3_*`), every complete run is also copied to the remote bucket; see
  [Off-site copy](#off-site-copy).

## How a run works

1. One run at a time: the job runs on the elected scheduler leader, and a Redis lease
   (`basefyio:docstore-backup:lock`) also stops a manual run on the other replica.
2. Every collection of the database is read at one cluster time (a snapshot read) when MongoDB
   runs as a replica set. When the server refuses snapshot reads (standalone server, snapshot
   window passed), the run reads normally instead and the manifest says `"consistent": false`.
3. Each collection is streamed through gzip into the bucket; the run keeps no whole collection in
   memory. Indexes and collection options go into a `.metadata.json.gz` file next to it.
4. `manifest.json` is written last. A run without it is incomplete and is never listed.
5. The run reads every collection back, counts the documents and checks size and sha256 against
   the manifest. A mismatch deletes the manifest and fails the run.
6. After a good run, complete runs older than the retention are removed (the newest complete run
   is always kept), and incomplete runs older than two days.

Layout in the bucket `bf-platform-docstore-backups`:

```
<YYYY-MM-DD>T<HHMMSS>Z/
  <db>/<collection>.bson.gz
  <db>/<collection>.metadata.json.gz
  manifest.json
```

## Alerts

| Kind | When | Cleared by |
|---|---|---|
| `docstore_backup_failed` (critical) | a run failed: connection, upload, verification or retention | the next successful run |
| `docstore_backup_stale` (critical) | hourly check: the newest complete backup is older than 36 hours | the next check that finds a fresh one |
| `docstore_backup_offsite_failed` (critical) | a run could not be copied off-site, or the remote bucket could not be listed | the next pass that leaves every complete run copied |

When no backup exists yet (a new installation), the hourly check starts one instead of alerting.

## Console routes (platform admin only)

`GET /api/admin/document-store/backups` lists the complete runs, newest first:
`[{ id, startedAt, finishedAt, consistent, collections: [{ name, documents, bytes }], offsite }]`.
`offsite` is `true` when the run is complete in the remote bucket, `false` when it is not (or the
bucket cannot be listed right now), and `null` when off-site copies are not configured.

`POST /api/admin/document-store/backups/run` starts a run now and answers with its manifest.
It answers `409` while a run is in progress and `400` when MongoDB is not the document store.

## Off-site copy

The run uses the off-site settings of the project archives (`BACKUP_S3_*`, `BACKUP_ENC_KEY`,
`BACKUP_OFFSITE_ALLOW_PLAINTEXT`; see [off-site copies](./backup-offsite-and-verification.md)).
Nothing else is configured for it. With the variables unset the copy does nothing; a partial set
is the existing "misconfigured" report at start (log and one ROOT alert), and nothing is copied.

- **When:** right after a verified run, and on every hourly freshness check, so a copy that a
  remote outage or a restart missed heals within the hour.
- **What:** every complete local run whose manifest is not in the remote bucket. Objects that
  already arrived with the right size are kept, the others are uploaded again, and the manifest
  goes last: a remote run without a manifest is incomplete, as locally.
- **Where:** `<BACKUP_S3_PREFIX>docstore/<runId>/…`, with the local keys (default prefix
  `basefyio/`, so `basefyio/docstore/2026-11-28T023000Z/manifest.json`).
- **Encryption:** the same policy as the archives. With `BACKUP_ENC_KEY` set, every object
  (manifest included) is encrypted in the `BFENC1` format and gets the `.enc` suffix. Without a
  key, nothing is copied unless `BACKUP_OFFSITE_ALLOW_PLAINTEXT=true`.
- **Check:** after each upload the remote object's size must equal the bytes sent (and its
  recorded plain size the local size). The S3 client sends `Content-MD5` with every request body,
  so the provider rejects a body damaged in transit.
- **Failure:** never fails or deletes the local backup; it raises `docstore_backup_offsite_failed`.
- **State:** the remote listing itself; nothing is recorded in the database.
- **Retention:** the local rule (`DOCSTORE_BACKUP_RETENTION_DAYS`, newest complete run always
  kept, incomplete runs older than two days removed), applied to the remote runs. Only keys under
  `<BACKUP_S3_PREFIX>docstore/` are listed or deleted; the project archives and WAL there are
  never touched.

Permissions the remote credentials need under `<BACKUP_S3_PREFIX>docstore/`: list, put, head
(`s3:GetObject` on AWS) and delete. Unlike the archive copies, this copy deletes remotely. With
write-only credentials the copy still works, the refused deletes are logged as warnings (no
alert), and a bucket lifecycle rule on `basefyio/docstore/` (for example 21 days) must do the
expiry instead. Without list or head the copy cannot confirm anything and raises the alert.

**Restore from the off-site bucket:** download `<BACKUP_S3_PREFIX>docstore/<id>/` with any S3
client. When the objects end in `.enc`, decrypt each one first (the key is `BACKUP_ENC_KEY`,
kept off the server):

```sh
cd ./<id>
export BACKUP_ENC_KEY=…
find . -name '*.enc' | while IFS= read -r f; do
  node /path/to/basefyio/scripts/backup-decrypt.mjs "$f" "${f%.enc}" && rm "$f"
done
```

Then continue with step 3 below on the decrypted folder.

## Restore (operator-assisted)

Never restore straight over the live database. Restore into a scratch database, compare, then
decide.

1. **Pick the run.** List the runs (route above) and choose an `id`. Prefer a run with
   `"consistent": true`.
2. **Download it.** Copy the folder `<id>/` of the bucket `bf-platform-docstore-backups` to a
   machine that has the MongoDB Database Tools and can reach the MongoDB server (MinIO console,
   `mc cp --recursive`, or any S3 client).
3. **Restore into a scratch database.**

   ```sh
   mongorestore --uri "$MONGO_URI" --gzip --dir ./<id> \
     --nsInclude 'basefyio-apps.*' \
     --nsFrom 'basefyio-apps.*' --nsTo 'restore_check.*'
   ```

   `mongorestore` skips `manifest.json` with a notice; that is expected.
4. **Compare.** The document count of each collection in `restore_check` must equal
   `collections[].documents` in `manifest.json`. Spot-check the records the request is about
   (for one project: `{ "envelope.projectId": "<projectId>" }`).
5. **Decide.** To bring back a few records, copy them from `restore_check` into the live
   collection. Replacing the whole live collection overwrites every project's newer writes; do it
   only when the live data is lost, and with the owner's go. Drop `restore_check` afterwards.

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `DOCSTORE_BACKUP_ENABLED` | `true` | `false` turns the nightly run and the freshness check off. Manual runs still work. |
| `DOCSTORE_BACKUP_RETENTION_DAYS` | `14` | Days a complete run is kept (at least 1). |

The run uses the Data Engine's own settings (`DATA_ENGINE_PROVIDER=mongodb`, `NOSQL_CONNSTR`,
`DATA_ENGINE_CONTAINER`). With any other provider the job does nothing.
