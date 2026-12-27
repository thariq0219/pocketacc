# Deployment

> Status: **Phase 2 – foundation.** Covers the current setup: one Supabase Free project + GitHub Pages.

## 1. What runs where

| Piece | Where | Notes |
|---|---|---|
| Web app (PWA) | Cloudflare Worker → `https://app.pocketacc.app`, business addresses `https://<shop>.pocketacc.app`, marketing site `https://pocketacc.app` | Static build from `apps/web` plus `apps/web/worker/index.js` |
| Database, Auth, API | Supabase project `gvqmtnqythvoceweixxv` (Free) | Migrations in `supabase/migrations` |
| CI/CD | GitHub Actions | `.github/workflows/*.yml` |

Only **public** values reach the browser: the project URL and the **publishable** key. Access is enforced by RLS. The secret key, the database password and the access token live only in GitHub Secrets.

## 2. One-time setup

### 2.1 Supabase dashboard (Authentication settings)
The local `supabase/config.jsonc` does **not** configure the hosted project. Set these in the dashboard:

| Setting | Where | Value |
|---|---|---|
| Site URL | Authentication → URL Configuration | `https://app.pocketacc.app` |
| Redirect URLs | same page | `https://app.pocketacc.app/**`, `https://*.pocketacc.app/**` (password reset from a business address) and `http://localhost:5173/**` |
| Confirm email | Authentication → Sign In / Providers → Email | **On** |
| Minimum password length | Authentication → Sign In / Providers → Email | **10**, with "letters and digits" required |
| Secure password change | same | On |

> **Email limits on Free:** Supabase's built-in email service sends only a few emails per hour and is meant for testing. Before real customers sign up, configure custom SMTP (Authentication → Emails → SMTP), e.g. a free tier from Resend, Brevo or Amazon SES.

### 2.2 Apply the database migrations (first time)
From `d:\PocketAcc` in a terminal (it opens a browser to log in, then asks for the **database password**):

```powershell
npx supabase login
npx supabase link --project-ref gvqmtnqythvoceweixxv
npx supabase db push --remote
```

After this, every push to `main` applies new migrations automatically (§3), once the secrets are set.

### 2.3 Make yourself platform admin
1. Open the deployed app (or `npm run dev`), **sign up** with your own email, and confirm it.
2. In the Supabase dashboard → **SQL Editor**, run (replace the email):

```sql
update public.profiles set is_platform_admin = true
where id = (select id from auth.users where email = 'you@example.com');
```

3. Sign out and in again. The **Platform administration** link appears, and pending registrations can be approved there.

There is deliberately no UI or API path to grant platform admin: it can only be done in SQL by the database owner.

### 2.4 GitHub repository settings
| Type | Name | Value |
|---|---|---|
| Variable | `VITE_SUPABASE_URL` | `https://gvqmtnqythvoceweixxv.supabase.co` |
| Variable | `VITE_SUPABASE_PUBLISHABLE_KEY` | the `sb_publishable_…` key |
| Variable | `SUPABASE_PROJECT_REF` | `gvqmtnqythvoceweixxv` |
| Secret | `SUPABASE_ACCESS_TOKEN` | Supabase → Account → Access Tokens |
| Secret | `SUPABASE_DB_PASSWORD` | the database password |
| Secret | `SUPABASE_DB_URL` | Supabase → Connect → **Session pooler** URI (IPv4) for backups |
| Secret | `BACKUP_AGE_PUBLIC_KEY` | `age1…` public key (§4) |

Pages: **Settings → Pages → Source: GitHub Actions**.

## 3. Pipelines
- **CI** (`ci.yml`, on every pull request): format, lint (including the RTL rule), types, unit tests, database security tests (PGlite), migrations and `db lint` on the real Supabase stack, gitleaks, and npm audit.
- **Deploy** (`deploy.yml`, on push to `main`): tests → `supabase db push` → build → GitHub Pages → health check. Add required reviewers to the `production` environment to make deploys need approval.
- **Scheduled** (`scheduled.yml`): keep-alive every 12 h (stops Free from pausing) and an encrypted nightly backup.
- **CodeQL** (`codeql.yml`): static security analysis.

## 4. Backups (required before the first real customer)
1. Install `age` (`winget install FiloSottile.age`) and run `age-keygen -o pocketacc-backup.key`.
2. Put the printed **public** key (`age1…`) in the `BACKUP_AGE_PUBLIC_KEY` secret (a secret, so it is masked in logs). Only the `age1…` line: never the `AGE-SECRET-KEY-…` line. Store `pocketacc-backup.key` **offline** (USB drive + password manager). Without it, backups cannot be restored. Never commit it.
3. Add the `SUPABASE_DB_URL` secret. Then run **Actions → Scheduled → Run workflow** once and confirm an artifact appears.
4. Artifacts stay for 30 days. In a public repo, signed-in GitHub users can download them, which is why encryption is mandatory. Off-vendor storage (Cloudflare R2) is the next step ([BACKUP_RECOVERY.md](BACKUP_RECOVERY.md)).

## 5. Local development
```powershell
npm install
copy apps\web\.env.example apps\web\.env.local   # then fill in URL + publishable key
npm run dev        # http://localhost:5173
npm test           # database security tests + web unit tests
```

## 6. Rollback
- **Frontend:** re-run the Deploy workflow for the previous good commit (Actions → Deploy → select run → Re-run), or revert the commit on `main`.
- **Database:** migrations are forward-only. Write a new corrective migration. For data loss, restore from backup ([BACKUP_RECOVERY.md](BACKUP_RECOVERY.md) §4).

## Automatic database migrations
The Deploy workflow (`.github/workflows/deploy.yml`) runs `supabase db push` on every push to `main`, after the tests. It is skipped (with a warning) until these are set in GitHub → Settings → Environments → **production**:

| Kind | Name | Value |
|---|---|---|
| Secret | `SUPABASE_ACCESS_TOKEN` | Supabase dashboard → Account → Access Tokens → new token |
| Secret | `SUPABASE_DB_PASSWORD` | the database password (Project Settings → Database) |
| Variable | `SUPABASE_PROJECT_REF` | `gvqmtnqythvoceweixxv` |

So that the app never goes live before the migration it needs, also let the workflow publish the Worker after the migration:

| Kind | Name | Value |
|---|---|---|
| Secret | `CLOUDFLARE_API_TOKEN` | Cloudflare → My Profile → API Tokens → template "Edit Cloudflare Workers" |
| Variable | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard → Workers & Pages → Account ID |

Then turn off the automatic deploy in Cloudflare (Workers & Pages → pocketacc → Settings → Build → disconnect the repository or change the production branch), so only the workflow deploys. Secrets are entered only in GitHub; never paste them into chats, issues or files.
