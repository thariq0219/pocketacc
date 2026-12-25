# CI/CD Design

> Status: **Phase 1 – draft for review.** Workflows are created in Phase 2.

## 1. Repository and branches
- Monorepo: `apps/web`, `supabase/`, `docs/`, `.github/workflows/`.
- `main` = production (protected: PR + 1 review + green checks, no force-push).
- `develop` = integration (protected: green checks). Feature branches `feat/*`, `fix/*`, which merge into `develop` through a PR.
- Conventional commits. `CHANGELOG.md` is generated at release.

> **GitHub Free note:** GitHub Pages and branch protection rules are available on GitHub Free **only for public repositories**. A private repo needs GitHub Pro/Team, or hosting on Cloudflare Pages (free, works with private repos). See [REQUIREMENTS_ANALYSIS.md](REQUIREMENTS_ANALYSIS.md) Q3.

## 2. PR pipeline (`ci.yml`, on `pull_request` to `develop`/`main`)

| # | Job | Tooling |
|---|---|---|
| 1 | Install | `npm ci` (lockfile), cache |
| 2 | Format | `prettier --check` |
| 3 | Lint | ESLint (incl. RTL logical-props rule, Money arithmetic rule, no `dangerouslySetInnerHTML`) |
| 4 | Types | `tsc --noEmit` |
| 5 | Unit tests | Vitest + coverage (domain/ ≥ 95%) |
| 6 | Integration | `supabase start` in CI (Docker) → apply migrations → Vitest integration suite against local API |
| 7 | DB tests / RLS | `supabase test db` (pgTAP): cross-tenant, role escalation, append-only, idempotency |
| 8 | Migration validation | apply all migrations from empty DB + `supabase db lint`; check all `public` tables have RLS enabled |
| 9 | Security | gitleaks, `npm audit --audit-level=high`, CodeQL (JS/TS), grep for `service_role` in `apps/` |
| 10 | Build | `vite build` with staging env; bundle size budget |
| 11 | E2E (on `develop`/`main` merges) | Playwright, including offline scenarios via `context.setOffline(true)` |

Workflow permissions: `contents: read` by default. Elevated only in deploy jobs. Third-party actions are pinned to commit SHAs.

## 3. Deployment

```mermaid
flowchart LR
  PR[PR checks green] --> R[Review] --> M1[Merge to develop]
  M1 --> STG[Deploy staging: migrations → staging DB, build → Pages /staging]
  STG --> SMK[Smoke + E2E vs staging]
  SMK --> PRP[PR develop → main]
  PRP --> APR[Manual approval: GitHub Environment 'production']
  APR --> BK[Pre-deploy pg_dump backup]
  BK --> MIG[supabase db push → prod]
  MIG --> WEB[Build → GitHub Pages]
  WEB --> HC[Health check]
  HC -- fail --> RB[Rollback: redeploy previous artifact; forward-fix migration]
```

- **Environments:** `staging` and `production` GitHub Environments each hold their own `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_DB_URL` and `SUPABASE_ACCESS_TOKEN`. Production requires reviewer approval.
- **Only the anon key and URL reach the frontend build.** They are public by design and protected by RLS.

## 4. GitHub Pages specifics
- `vite.config.ts` `base: '/<repo>/'` (or `/` with a custom domain).
- SPA fallback: copy `index.html` → `404.html` at build. The router reads the base path.
- PWA: `vite-plugin-pwa` with `scope` and `start_url` set to the base path. The service worker is served from the same path. `navigateFallback` points to `index.html`.
- HTTPS is enforced in the Pages settings. A custom domain is strongly recommended, because it gives a stable origin for IndexedDB data (changing origin loses offline data).
- Staging and production share one Pages site only if they use different subpaths. **Better:** separate repos or a Cloudflare Pages preview for staging, which keeps the service-worker scopes apart.

## 5. Database migrations
- `supabase/migrations/<timestamp>_<name>.sql`, forward-only and version-controlled.
- Every migration is tested in CI from an empty database and against a **staging snapshot**.
- Destructive changes follow expand/contract: add the column → backfill → switch the code → drop it in a later release, with a documented rollback.
- A `pg_dump` runs automatically before each production migration.

## 6. Scheduled workflows
- `backup.yml` (nightly): `pg_dump` → encrypt (age/GPG) → upload as a private artifact or to external storage. See [BACKUP_RECOVERY.md](BACKUP_RECOVERY.md).
- `keepalive.yml` (every 12 h): calls the health RPC, which prevents Free-tier pausing.
- `usage.yml` (weekly): checks DB size and storage, and opens an issue when usage passes 70%.
