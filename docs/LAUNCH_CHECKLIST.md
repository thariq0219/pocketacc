# Launch checklist: Definition of Done (spec §32)

Status on 2026-12-27. ✅ means done, with automated evidence. 🟨 means built but waiting for a check by the owner. ⬜ means not done yet.

| # | Definition of Done | Status | Evidence / what is left |
|---|---|---|---|
| 1 | Businesses can self-register | ✅ | Sign-up → business registration → admin approval → trial. `registration-roles.test.ts`, `register-activate.test.ts`, `business-subdomains.test.ts`. Live on app.pocketacc.app |
| 2 | Super Admin can create businesses | ✅ | Admin console → Register a business, which gives a one-time owner invitation link. `saas-admin.test.ts`, `admin.test.tsx` |
| 3 | Businesses operate independently | ✅ | Own address (`name.pocketacc.app`), settings, numbering, branding and staff per business. `tenant-isolation.test.ts` |
| 4 | Tenant isolation is verified | ✅ | RLS on every table, checked on every CI run (`security-invariants.test.ts`). Cross-tenant reads and writes refused (`tenant-isolation.test.ts`). docs/SECURITY_REVIEW.md |
| 5 | All major POS workflows work | 🟨 | Sale, split payment, credit sale, discount, proforma, cash drawer, return, void: `sales.test.ts`, `sale-returns.test.ts`, `proforma-lines.test.ts`, `pos.test.tsx`. **Owner:** run a full shift on the live app with a real printer and scanner |
| 6 | Inventory records remain consistent | ✅ | Append-only ledger; balances equal the sum of movements. `catalog-inventory.test.ts`, `offline-stress.test.ts` |
| 7 | Negative stock is supported | ✅ | Sales past zero are allowed and recorded as discrepancies. `offline-stress.test.ts` (300 sales against less stock) |
| 8 | Offline sales synchronize reliably | 🟨 | `offline-sales.test.ts`, `offline-stress.test.ts` (2 tills × 150 sales with resends). **Owner:** test on two real phones (airplane mode, sell, reconnect) |
| 9 | Duplicate transactions are prevented | ✅ | Idempotency keys on every write; 30 resends per till in `offline-stress.test.ts` land once |
| 10 | Offline authorization is enforced | ✅ | Device registration, offline time limit (72 h default), revoked devices rejected, device limit per plan. `offline-sales.test.ts`, `device-limit.test.ts` |
| 11 | Invoices and receipts print correctly | 🟨 | Templates for 80 mm, 58 mm and A4, with a QR code (`invoice-qr.test.ts`). **Owner:** print on the pilot shops' printers and approve |
| 12 | Oman tax configuration is validated | 🟨 | VAT 5% held as a setting, inclusive/exclusive pricing, VAT number format (OM + 10 digits), VAT summary report. `reports.test.ts`, `simple-month.test.ts`, `validation.test.ts`. **Owner:** have a tax advisor review one sample invoice and the VAT summary (docs/TAX_INVOICING.md says compliance is not verified) |
| 13 | Subscriptions are enforced | ✅ | Trial → grace → read-only; limits on users, branches and devices. `saas-admin.test.ts`, `device-limit.test.ts`, `staff.test.ts` |
| 14 | CI/CD works | ✅ | `ci.yml` (format, lint, types, tests, DB tests, gitleaks, build) gates `develop`; `deploy.yml` publishes `main` to Cloudflare. Database migrations are pushed by hand (docs/DEPLOYMENT.md) |
| 15 | Automated tests pass | ✅ | Last run: web 247 tests, database 227 tests (1 skipped: the opt-in 10k import benchmark). Domain branch coverage 90.4% |
| 16 | Security checks pass | ✅ | docs/SECURITY_REVIEW.md: no open critical or high findings. Weekly ZAP scan (`zap.yml`), CodeQL (`codeql.yml`), gitleaks in CI |
| 17 | Backup restoration is tested | 🟨 | Nightly encrypted backup works (first run 2026-12-27: 757 KB, kept 30 days as a GitHub artifact). 2026-12-27: owner downloaded and decrypted a backup with the offline key (docs/restore-log.md). **Owner:** do the restore drill into a temporary Supabase project (docs/BACKUP_RECOVERY.md §4) and record it in `docs/restore-log.md`. On Supabase Pro, daily backups are also included |
| 18 | Monitoring works | ✅ | `monitor.yml` every 30 minutes checks the website, guide, app, security headers, database health and certificate expiry. A failure emails the owner. docs/MONITORING.md |
| 19 | Documentation is complete | 🟨 | Architecture, security, database, offline, tax, deployment and testing docs in `docs/`. User guide published at pocketacc.app/guide (English). Arabic guide to follow when the Arabic screens are switched on |

## Launch items for the owner (spec Phase 9)

1. **Backups:** configure them and do the restore drill (item 17). This is the only blocker.
2. **Supabase Pro** before paying customers: no pausing, daily backups, more storage (docs/COST_ASSESSMENT.md). Free is acceptable for a free pilot.
3. **Real-device checks:** items 5, 8 and 11 with the first pilot shop.
4. **Tax review:** item 12.
5. **Training:** walk each pilot owner through the user guide (pocketacc.app/guide): settings, adding staff, the first sale or the first day's totals, and closing the drawer.
6. **Notifications:** make sure GitHub emails you about failed workflow runs (GitHub → Settings → Notifications → Actions).
