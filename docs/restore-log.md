# Restore log

Every backup check and restore drill (docs/BACKUP_RECOVERY.md §4), newest first.

| Date | Backup | Check | Result | Duration | By |
|---|---|---|---|---|---|
| 2026-12-27 | Nightly artifact `db-backup-*` | Download and decrypt with the offline age key | ✅ Decrypted to `pocketacc.dump` | — | Owner |

**Still to do:** the full drill: restore into a temporary Supabase project (auth users first, then `app`, `public`, `audit`), compare row counts with production, delete the project and the decrypted file, and record the time taken here.
