# Requirements Analysis

> Status: **Phase 1 – draft for review.** Nothing in this document is implemented yet.

## 1. Summary

PocketAcc is a multi-tenant, offline-first POS and inventory SaaS for small and medium businesses in Oman (retail, electronics, mobile, supermarkets, grocery, spare parts, wholesale, small distributors). Source specification: `Prompt.txt` (kept locally, not published).

Confirmed decisions (from the product owner):

| Topic | Decision |
|---|---|
| Product name | **PocketAcc** |
| UI languages | **English + Arabic**, full RTL support from day one |
| Receipts / invoices | Bilingual (English + Arabic) |
| Infrastructure today | No Supabase project or GitHub repo yet. Development starts on the local Supabase CLI |
| First deliverable | Phase 1 architecture documents only, no code |
| Hosting (round 2) | **Supabase Free + GitHub Free (public repo) for now.** Upgrade to Supabase Pro when revenue allows. The owner accepts the Free-tier risks, which are offset by a mandatory nightly independent backup ([BACKUP_RECOVERY.md](BACKUP_RECOVERY.md)) |
| Invoice numbering (round 2) | **Each business sets its own numbering format** per document type. See [TAX_INVOICING.md §4](TAX_INVOICING.md) |
| VAT (round 2) | 5% is kept as a **setting**, not code. Tax defaults are **per country**, so expansion to other GCC countries is a configuration change |
| Offline period (Q2) | Approved: 72 h default, 7 days maximum |
| Repo (Q3) | Approved: public GitHub repo on GitHub Free |
| Arabic digits (Q14) | **Arabic-Indic digits (٠-٩) in the Arabic UI.** Codes (SKU, barcode, invoice no., phone) stay in Western digits. See [SYSTEM_ARCHITECTURE.md §6](SYSTEM_ARCHITECTURE.md) |
| Other open questions | Delegated to the architect: the proposed defaults in §3 are **adopted** |
| Duplicate registration (Phase 2) | Hard-unique **CR number**, **VAT number**, and **name + mobile** (among non-rejected businesses). Email/mobile alone are *not* unique, because one owner may run several shops. Self-registration is limited to **3 businesses per user**. The Super Admin can create more |
| Registration mode (Phase 2) | `require_approval` by default (`platform_settings.registration_mode`). Approval starts a **14-day trial** (1 branch, 3 users, 2 devices). The Super Admin assigns paid terms in Phase 7 |

## 2. Assumptions taken (change any of them before Phase 2)

| # | Assumption | Why |
|---|---|---|
| A1 | Currency is **OMR with 3 decimal places** (1 OMR = 1000 baisa). Stored as `numeric(14,3)`. | OMR is subdivided into 1000 baisa |
| A2 | The default VAT rate is seeded as **5% standard**, held as a configuration row and never hardcoded. | Oman VAT has been 5% since April 2021. Must be re-verified before production |
| A3 | **Stock is tracked per branch** from day one. | Branch transfers are required (§11). Retrofitting this later is expensive |
| A4 | Each sale belongs to exactly one branch and one device. | Needed for offline numbering and reconciliation |
| A5 | Prices are stored per product (and variant). Per-branch price overrides are deferred. | Not requested in the spec |
| A6 | Customers and suppliers are business-wide, not per branch. | The usual SMB expectation |
| A7 | One user can belong to several businesses, holding one role per business. | Accountants and owners with several shops |
| A8 | Offline invoice numbers use a **device-prefixed series** (e.g. `B01-D03-000123`). The server never renumbers a finalized invoice. | Rules 2 and 6 of §13 sync rules (no duplicates, no silent rewrite) |
| A9 | The default **maximum offline authorization period is 72 hours**, configurable per business (allowed range 1 h – 7 days). | A balance between continuity and the revocation delay |
| A10 | Variants are a **single level**: product → variants, each variant with its own SKU, barcode and price. Variants of variants are not supported. | Covers size/colour/storage in mobile and electronics shops |
| A11 | The initial release has no online payment gateway. Card payments are recorded manually, with an optional terminal reference. | §9, §17 |
| A12 | WhatsApp sharing in v1 uses **`wa.me` deep links plus a secure invoice link or PDF share**, with no automated sending. Official WhatsApp Business API automation is deferred. | §26 forbids unofficial automation. The official API costs money |

## 3. Missing or unclear requirements

These are open questions. None of them blocks Phase 2, but each must be answered before the phase named.

| # | Question | Needed by | Proposed default |
|---|---|---|---|
| Q1 | Final offline invoice number format: does the Tax Authority require a single gap-free sequence per business? | Phase 4 | Device-prefixed series (A8). Verify with a tax advisor |
| Q2 | Default and maximum offline authorization period | Phase 5 | 72 h default, 7 days maximum |
| Q3 | Will the GitHub repo be **public**? GitHub Pages on GitHub Free works only for public repos. | Phase 2 | Public repo, with no secrets in the frontend (anon key only) |
| Q4 | WhatsApp Business API provider (Meta Cloud API directly, or a BSP) | Phase 6+ | Deferred; deep links in v1 |
| Q5 | SMS provider for invoice links (Omantel, Ooredoo or an aggregator) | Phase 6+ | Deferred |
| Q6 | Are serial/IMEI numbers needed for mobile and electronics shops? Not in the spec, but very common. | Phase 3 | Optional `serial_numbers` table, designed but not built |
| Q7 | Batch and expiry tracking for grocery and supermarkets? | Phase 3 | Out of scope for v1 |
| Q8 | Credit sales and customer accounts (outstanding balance is mentioned in §16) | Phase 4 | Supported: a sale can be partially paid, and the balance is tracked |
| Q9 | Cash drawer sessions and shift close (Z-report)? Not in the spec, but standard for POS. | Phase 4 | Recommended: a `cash_sessions` table |
| Q10 | Accounting export (chart of accounts or journal entries)? The workspace is named "PocketAcc". | Phase 6+ | Out of scope for v1. Ledger tables keep it possible |
| Q11 | Data retention period after a subscription ends, and PDPL (Oman Personal Data Protection Law, RD 6/2022) obligations | Phase 7 | Never auto-delete. Export on request. Legal review |
| Q12 | Which thermal printer models to certify (Epson, Xprinter or other ESC/POS) | Phase 4 | Browser print first, QZ Tray optional |
| Q13 | Hijri dates on documents? | Phase 4 | Gregorian only. Optional Hijri line on receipts |
| Q14 | Number formatting for Arabic: Western digits (0-9) or Eastern Arabic (٠-٩)? | Phase 2 | Western digits everywhere, which is the common choice for Omani invoices |

## 4. Technical risks

| Risk | Impact | Mitigation |
|---|---|---|
| Supabase Free pauses projects after ~7 days without activity, and has no downloadable backups or PITR | Downtime, data loss | Keep-alive health check, a nightly independent `pg_dump` ([BACKUP_RECOVERY.md](BACKUP_RECOVERY.md)), and an upgrade to Pro before the first paying customer |
| Offline device revocation delay | A stolen device can keep selling offline until the offline window expires | Short configurable window, local encryption, PIN re-lock, server-side review of sales from revoked devices |
| Duplicate sales during retry | Financial errors | Client UUIDs, an `idempotency_key` unique constraint, and a single atomic ingest RPC |
| Browser storage eviction (Safari, low disk) | Loss of unsynced sales | `navigator.storage.persist()`, early warnings, a pending-sync banner, and an export-to-file escape hatch |
| Uncertain Oman e-invoicing (Fawtara) timeline | Rework | Invoice model includes UUID, a hash chain field, QR payload and status fields from day one |
| RLS mistakes | Cross-tenant leak, the most severe failure | Helper functions, a policy per table, automated cross-tenant tests in CI that block merge |
| 10k+ products on low-end tablets | Slow POS | IndexedDB indexes on barcode/SKU, a virtualized list, a pre-built search index |
| GitHub Pages limits (static only, no custom headers) | No CSP header | CSP via `<meta>`, strict build. Move to Cloudflare Pages (free) if response headers become necessary |
| Floating-point creep in the frontend | Wrong totals | A `Money` type built on `decimal.js`, a lint rule banning arithmetic on raw money numbers, and property-based tests |

## 5. Technology stack evaluation

| Layer | Choice | Verdict |
|---|---|---|
| Frontend | React 18 + Vite + TypeScript + Tailwind | ✅ Suits static hosting. No SSR needed |
| Routing | React Router with `HashRouter` **or** `BrowserRouter` plus a `404.html` fallback | `BrowserRouter` + 404 copy (clean URLs). See [CI_CD.md](CI_CD.md) |
| State / data | TanStack Query (online) + Dexie (offline, the source of truth for POS) | ✅ |
| PWA | `vite-plugin-pwa` (Workbox) | ✅ |
| i18n | `react-i18next`, Tailwind logical properties, `dir="rtl"` | ✅ |
| Money | `decimal.js` | ✅ |
| Validation | `zod`, schemas shared by forms and the sync payload | ✅ |
| Backend | Supabase (Postgres 15+, Auth, Storage, Edge Functions) | ✅ Business logic in SQL functions keeps it portable |
| Next.js static export | Rejected | Gives no benefit over Vite on Pages and adds complexity |
| Testing | Vitest, Playwright, pgTAP (RLS), fake-indexeddb | ✅ |
| Monitoring | Sentry (free Developer plan) | ✅ Scrub PII |

## 6. Traceability matrix (spec section → design document)

| Spec § | Topic | Covered in |
|---|---|---|
| 3 | Stack and infrastructure | [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md), [COST_ASSESSMENT.md](COST_ASSESSMENT.md) |
| 4 | Multi-tenancy | [SECURITY.md](SECURITY.md) §2, [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) §1 |
| 5 | Registration | [AUTH_AUTHZ.md](AUTH_AUTHZ.md) §2 |
| 6 | Roles and permissions | [AUTH_AUTHZ.md](AUTH_AUTHZ.md) §4, [SECURITY.md](SECURITY.md) §3 |
| 7 | Authentication | [AUTH_AUTHZ.md](AUTH_AUTHZ.md) |
| 8 | Products | [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) §4 |
| 9 | POS and sales | [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) §5, [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md) §5 |
| 10 | Proforma | [TAX_INVOICING.md](TAX_INVOICING.md) §6 |
| 11 | Inventory | [INVENTORY_RECONCILIATION.md](INVENTORY_RECONCILIATION.md) |
| 12 | Purchasing | [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) §6 |
| 13 | Offline-first | [OFFLINE_SYNC.md](OFFLINE_SYNC.md) |
| 14 | Tax | [TAX_INVOICING.md](TAX_INVOICING.md) |
| 15 | Printing | [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md) §7 |
| 16 | Customers | [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) §5 |
| 17 | Subscriptions | [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) §8, [SECURITY.md](SECURITY.md) §5 |
| 18 | Reports | [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md) §8 |
| 19 | Security | [SECURITY.md](SECURITY.md) |
| 20 | Database | [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md), [ER_DIAGRAM.md](ER_DIAGRAM.md) |
| 21 | CI/CD | [CI_CD.md](CI_CD.md) |
| 22 | Testing | [TESTING.md](TESTING.md) |
| 23 | Monitoring | [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md) §9 |
| 24 | Backup / DR | [BACKUP_RECOVERY.md](BACKUP_RECOVERY.md) |
| 25 | UI/UX | [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md) §6 |
| 26 | WhatsApp / SMS | [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md) §10 |
| 27 | Cost / migration | [COST_ASSESSMENT.md](COST_ASSESSMENT.md), [MIGRATION_GUIDE.md](MIGRATION_GUIDE.md) |
| 29 | Phases | [ROADMAP.md](ROADMAP.md) |
