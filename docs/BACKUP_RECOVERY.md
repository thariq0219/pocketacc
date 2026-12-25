# Backup and Disaster Recovery

> Status: **Phase 1 – draft for review.** Not implemented.

## 1. Supabase Free limitations (explicit)
- **No downloadable daily backups and no point-in-time recovery** on the Free plan.
- The project is **paused after about 1 week of inactivity**. Restoring is manual and the data is retained, but the service is unavailable until it is unpaused.
- No SLA.
→ The Free plan **does not count as a backup solution** (spec §24).

## 2. Targets

| Stage | RPO (max data loss) | RTO (max downtime) |
|---|---|---|
| Pilot (Free + nightly dump) | 24 h server-side. Offline devices still hold their own unsynced sales | 8 h |
| Production (Pro + nightly independent dump) | 24 h (Pro daily backup) | 4 h |
| Production + PITR | ≤ 5 min | 2 h |

POS devices hold unsynced sales locally, so the **effective** loss of sales recorded on devices is lower than the server RPO as long as devices keep their queues.

## 3. Independent backup strategy (all stages)
1. **Nightly `pg_dump`** (GitHub Action `backup.yml`): `pg_dump --format=custom` of the `public`, `app` and `audit` schemas, plus `auth.users` (through a privileged connection string held in Actions secrets).
2. **Encrypt** with `age`, using a public key. The private key is kept offline by the owner and is **never stored in GitHub**.
3. **Upload** to private off-vendor object storage (Cloudflare R2 or Backblaze B2 free tier).
4. **Retention:** 7 daily, 4 weekly, 12 monthly (lifecycle rules).
5. **Storage objects:** a weekly sync of the buckets (`supabase storage` CLI or an S3-compatible copy) to the same off-vendor storage.
6. **Monitoring:** the Action fails loudly (GitHub issue plus email) if the dump fails or is under the expected size.

## 4. Restore drill (monthly in production, before launch in pilot)
1. Create a scratch Supabase project or a local `supabase start`.
2. Download and decrypt the latest dump, then `pg_restore`.
3. Run `app.rebuild_stock_balances()` and the integrity checks (ledger vs. balances, sale totals, sequence gaps).
4. Run the smoke E2E suite against the restored DB.
5. Record the duration (actual RTO) and the result in `docs/restore-log.md`.

## 5. Disaster scenarios

| Scenario | Response |
|---|---|
| Accidental data corruption by a bug | Stop writes (maintenance flag) → restore to a scratch DB → selective repair with corrective entries (never in-place edits of financial rows) |
| Supabase project lost or region outage | Restore the latest dump to a new project or a self-hosted Postgres → update environment URLs → redeploy the frontend. Devices re-sync their queues (idempotency avoids duplicates) |
| Leaked keys | Rotate the JWT secret and service key → force a global sign-out → audit review |
| Lost device | Revoke the device → review its flagged sales |
