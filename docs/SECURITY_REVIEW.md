# Security review (Phase 8)

Status: **in progress**, started 2026-12-27. This file becomes the production readiness report that closes Phase 8. Each item gives its evidence: a test, a workflow, or a check against the live site.

## 1. Scope

| Area | What was looked at |
|---|---|
| Database | Every table, function, grant and policy after all migrations (catalog checks in `supabase/tests/security-invariants.test.ts`), plus the per-feature RLS / tenant isolation suites |
| Web app | Build output, Content-Security-Policy, secrets in the bundle, session handling offline |
| Worker | `apps/web/worker/index.js`: business addresses, manifest and icon proxy, response headers |
| Live sites | `app.pocketacc.app`, `pocketacc.app`, `<shop>.pocketacc.app`, Supabase REST as a signed-out visitor |
| Pipeline | CI, Deploy, CodeQL, gitleaks, Dependabot, backups |

## 2. Findings

| # | Finding | Risk | Status |
|---|---|---|---|
| F1 | Functions in the internal `app` schema were executable by every role. The foundation migration's `alter default privileges in schema app revoke execute … from public` has no effect: a per-schema default can add privileges but cannot remove the global ones. Signed-out visitors cannot use the schema, and the API exposes only `public` and `graphql_public` (checked on the live project: `PGRST106`), so it was **not reachable**. But helpers such as `app.start_trial` or `app.post_movement` must never be callable directly. | Low (defence in depth) | Fixed in migration 36 (revoke from PUBLIC on every `app` function). Guarded by `security-invariants.test.ts`, which fails on any function open to PUBLIC. Live since 2026-12-27; public functions checked afterwards (health, business address lookup, branded manifest work; admin functions still refuse signed-out callers). |
| F2 | No security response headers. The page could be framed by another site (clickjacking), and there was no HSTS or `nosniff`. The CSP is a meta tag (from the GitHub Pages days), and a meta tag cannot set `frame-ancestors`. | Medium | Fixed: the Worker adds `Strict-Transport-Security`, `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'`, `X-Content-Type-Options`, `Referrer-Policy`, `Cross-Origin-Opener-Policy` and `Permissions-Policy` to every response, including assets and redirects (worker test). |
| F3 | The production CSP still allowed the local development database (`http://127.0.0.1:54321`, `ws://localhost:*`). | Low | Fixed: a build for a hosted project removes them. |
| F4 | The marketing site (`pocketacc.app`) has an inline script and no CSP of its own. It has no sign-in, forms or user data. | Low | Fixed: the script is in `/site/site.js`, and the Worker sends the site a complete CSP (`default-src 'self'`, no inline scripts, `frame-ancestors 'none'`; worker test). |
| F5 | The device limit is shown in the admin console but not enforced; the user and branch limits are enforced. | Low (business rule) | Fixed (owner decision 2026-12-27, migration 39): `register_device` refuses past `max_devices` (active devices; the business row is locked so two tills cannot take the last place together). The POS and invoice screen do not sell on a device that could not register. Online sales from a browser that skips the app are not tied to a device by the database; the limit is enforced where devices are counted. Tests: `device-limit.test.ts`, POS test. |
| F7 | `daily_sales` and `expense_categories` had read policies but no SELECT grant, so the Simple accounts screens could not read them ("permission denied"). It was a missing grant, not a leak. The mock-based web tests could not catch it. | High (feature broken) | Fixed in migration 37. `security-invariants.test.ts` now fails for any table with a read policy that signed-in users cannot read, and a DB test reads both tables the way the screens do. |
| F6 | Supabase Free has no point-in-time recovery. The encrypted `pg_dump` backup workflow exists, but no restore has been rehearsed. | Medium (availability) | Open: restore drill (section 4). |

## 3. Controls verified

Checked on every CI run by `security-invariants.test.ts`, unless noted:

- Row-level security is on for every table in `public`.
- Every `security definer` function pins `search_path`.
- No function in `public` or `app` is executable by PUBLIC. Every grant is explicit.
- Signed-out visitors can call exactly four functions: `business_by_subdomain`, `health`, `invitation_preview`, `public_document`. They have no table access and no access to the `app` schema.
- Signed-in users have no table-wide write grants. Sales, purchases, stock, payments and every other money record are written only through RPCs that check membership, permission, branch and subscription. Direct column-level writes exist only on a fixed list of master data (branches, brands, categories, units, suppliers, tax configurations, numbering, business settings, own profile), and each has an RLS write policy. A new direct write fails the test until it is added to that list on purpose.
- Every `app` helper used by an RLS policy, a column default or a security invoker function is granted to `authenticated`, so the lockdown cannot silently break a policy.
- Internal write helpers (`start_trial`, `post_movement`, `rebuild_stock_balances`, `seed_business_defaults`, `audit`, `next_document_number`) are not callable by a signed-in user.
- Tenant isolation, roles and escalation, subscription expiry → read-only: their own suites (`tenant-isolation`, `registration-roles`, `staff`, `saas-admin`, …).
- Pipeline (CI): no secret keys in the built bundle, gitleaks on every push, CodeQL weekly and on push, Dependabot.
- Live (2026-12-27): the new admin RPCs refuse a signed-out caller (`42501`).

## 3b. ZAP baseline, first run (2026-12-27)

There were **no failures** on either site: app.pocketacc.app passed 63 rules with 7 warnings, and pocketacc.app passed 64 rules with 6 warnings. Every warning was reviewed:

| Rule | Where | Decision |
|---|---|---|
| 10015 Re-examine Cache-control | both | Accepted: hashed static assets are cached on purpose; pages and the service worker are revalidated. |
| 10027 Suspicious comments | both | Accepted: words such as "user" or "select" inside minified library code, not secrets. |
| 10055 CSP: style-src 'unsafe-inline' | app | Accepted for now: React style attributes (theme colours, logo sizes). It does not allow scripts. Revisit when the theme moves to classes only. |
| 10055 CSP: directive with no fallback | site | The marketing site has only the `frame-ancestors` header. This is finding F4: add a full CSP once its inline script moves to a file. |
| 10094 Base64 disclosure | both | Accepted: data URIs and hashed file names in the bundle, no credentials (CI also checks the bundle for secret keys). |
| 10109 Modern web application | app | Informational. |
| 90004 Cross-Origin-Embedder-Policy missing | both | Accepted: COEP would block the business logos and icons served from Supabase Storage, and the app needs no cross-origin isolation. |
| 90005 Sec-Fetch-Dest missing | both | Informational: this rule looks at the scanner's own requests, not at the site. |

## 4. Still to do in Phase 8

1. **ZAP baseline:** runs weekly (`.github/workflows/zap.yml`). First report reviewed above. Check new warnings after each run.
2. **Backup restore drill:** restore the latest encrypted backup into a scratch Supabase project or a local database. Then run the reconciliation tests' row counts against it and record how long it took (RPO / RTO in BACKUP_RECOVERY.md).
3. **Performance and offline stress:** done for the database side. 10k products are measured. `offline-stress.test.ts` syncs 300 offline sales from two tills, interleaved with 60 resends, in under 3 seconds on the test database, with exact stock, numbers and payments. Still to do: the same on two real phones, as part of the owner's offline test.
4. **Threat review walk-through:** go through STRIDE (SECURITY.md) item by item against what was built, and note anything that changed.
5. **F4–F6** above.
