# Document store backup and restore

The Data Engine keeps every project's records, and their vectors, in one MongoDB database
(`DATA_ENGINE_CONTAINER`, `basefyio-apps` by default). The platform API backs that database up
every night into the platform object store, as files a stock `mongorestore --gzip` reads.

What this covers, and what it does not:

- One backup per night (02:30 UTC), kept 14 days (`DOCSTORE_BACKUP_RETENTION_DAYS`).
- Recovery is **operator-assisted**: an operator restores a run on request, with the steps below.
- There is no self-service restore, no per-project restore tool and no point-in-time recovery;
  a restore brings back the state of one nightly run.
- The backup lives in the same object store as the platform's other backups. It is not part of
  the off-site copy (see [off-site copies](./backup-offsite-and-verification.md)).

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

When no backup exists yet (a new installation), the hourly check starts one instead of alerting.

## Console routes (platform admin only)

`GET /api/admin/document-store/backups` lists the complete runs, newest first:
`[{ id, startedAt, finishedAt, consistent, collections: [{ name, documents, bytes }] }]`.

`POST /api/admin/document-store/backups/run` starts a run now and answers with its manifest.
It answers `409` while a run is in progress and `400` when MongoDB is not the document store.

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
