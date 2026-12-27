# Development Roadmap

> Status legend: ⬜ not started · 🟨 in progress · ✅ done (with test evidence)

| Phase | Scope | Exit criteria | Status |
|---|---|---|---|
| **1. Discovery and architecture** | This documentation set | Owner approves the docs and answers the open questions in REQUIREMENTS_ANALYSIS §3 | ✅ approved 2026-12-25 (defaults adopted) |
| **2. Foundation** | Repo, Vite/React/TS/Tailwind PWA shell (EN/AR, RTL), Supabase local + migrations for tenancy/auth/roles/devices/subscriptions, RLS helpers, registration flows, CI pipeline, Pages deploy | Cross-tenant test suite green, the app deploys to Pages, a user can register and log in in both languages | ✅ Done 2026-12-25: live sign-up, registration, admin approval and trial dashboard verified by owner |
| **3. Products and inventory** | Catalog, variants, barcodes, categories, import, suppliers, purchases, receiving, ledger, stock reports | Ledger and balance tests green, 10k-product import within target | ✅ Done 2026-12-25: 24 new DB tests (73 total) and 8 web tests green; 10k import 97–232 s on PGlite, search 78 ms; verified by owner on the live site |
| **4. POS and sales (online)** | POS screen, cart/tax engine, payments, numbering, receipts 80/58 mm, A4 PDF, proformas, sales history, cash sessions | Domain unit tests ≥ 95%, E2E sale flows green, print templates reviewed | 🟨 Built 2026-12-25: 34 new DB tests (107 total), 43 new web tests (91 total), domain coverage 98.9% statements / 93.9% branches, POS flow test (scan → pay → receipt) green. Awaiting owner review of printed receipts and live verification |
| **4b. Owner overview** | Lite dashboard for owners on phones (`/overview`): today's sales, 7-day chart, drawers, low stock, customer credit, voids | DB and web tests green, owner review on a phone | 🟨 Built 2026-12-25: 6 DB tests (113 total), 6 web tests (97 total) |
| **4c. Branding and open-price items** | Business logo, A4 designs (Classic / Modern / Minimal) with colour and terms, "Powered by PocketAcc" footer, open-price items, explicit credit sale | DB and web tests green, owner review of printed documents | 🟨 Built 2026-12-25: 8 DB tests (121 total), 7 web tests (104 total) |
| **5. Offline** | Dexie, outbox, sync_ingest, offline auth/PIN, conflict UI, Sync Center | All rows of the TESTING §6 matrix green | 🟨 Built 2026-12-26: device registration and invoice number pools, offline POS with device catalog copy, outbox and sync engine, Sync Center with device revoke, offline app start (5 DB tests, 16 web tests). Awaiting owner test on a phone with the connection off |
| **6. Business management** | Customers, branches, transfers, permissions UI, reports and dashboards, returns and refunds, invoice links / WhatsApp share | Report figures reconciled against seeded data | 🟨 Started 2026-12-26: customer accounts, payments against credit, statements (6 DB tests, 3 web tests); returns and refunds, quick add on the sales screen (8 DB tests, 2 web tests); reports with CSV / PDF (6 DB tests, 5 web tests) |
| **6b. Simple accounts edition** | For clients without stock: daily sales totals (or sales through the app), purchases and expenses by vendor with VAT and cost, vendor balances, profit, VAT summary; exports an audit firm can use. A shared bookkeeping layer (accounts, expenses, journal) that the full app posts to as well | Purchase-by-vendor and VAT figures reconciled against seeded data; manual totals and app sales never both counted | 🟨 Built 2026-12-26: daily sales, bills by vendor and category, supplier payments, profit and loss, VAT and purchase reports; a month-long reconciliation test (7 DB tests) checks every report and balance against seeded figures |
| **6c. Restaurant, quick service** | Orders with item options, dine-in / takeaway, kitchen ticket (KOT) and invoice printing to network printers on fixed IPs (Epson ePOS-Print / Star WebPRNT; QZ Tray for others), kitchen screen | Rush-hour flow tested offline; KOT prints on the kitchen printer | ⬜ |
| **6d. Restaurant, table service** | Tables, open orders, split bills, waiters, service charge. Recipe-based stock is not needed | Owner feedback from quick-service pilots | ⬜ |
| **7. SaaS administration** | Super Admin console, plans, custom pricing, activation/renewal/suspension, expiry notifications, entitlement enforcement | Expiry → read-only verified server-side | 🟨 Built 2026-12-26 (migration 35): admin console with each business's plan, end date, days left, usage against limits and last activity; "Needs renewal" filter; extend trial; user / branch / device limits; register a business for a customer with a one-time owner invitation link; owner warning in the last 14 days and the grace days. Expiry → read-only → renewal verified server-side (7 DB tests, 10 web tests). Not yet: price per business in the console, automatic expiry emails (manual for now), device limit enforcement |
| **8. Security and QA** | Threat review, ZAP scan, performance and offline stress tests, backup restore drill | Production readiness report with no critical findings | 🟨 Started 2026-12-27 (docs/SECURITY_REVIEW.md): database security rules checked on every CI run (7 tests), internal functions locked down (migration 36), security headers on every response, production CSP without development hosts, weekly ZAP baseline scan. First ZAP report reviewed (no failures); marketing site CSP; device limit enforced (migration 39); offline stress test (300 sales from two tills with resends). Next: backup restore drill, offline test on two real phones |
| **9. Launch** | Supabase Pro, production env, custom domain, monitoring, backups verified, user guide (EN/AR), training | Definition of Done (spec §32) checklist all ✅ | 🟨 Started 2026-12-27 (docs/LAUNCH_CHECKLIST.md): uptime monitoring every 30 minutes (docs/MONITORING.md), user guide at pocketacc.app/guide with a Help link in the app, Definition of Done checklist. Owner: backups and restore drill (blocker), Supabase Pro, real-device checks, tax review, pilot training |
| **10. Restaurant edition (quick service)** | Order types and numbers, menu options, kitchen notes, kitchen stations, tile till, kitchen tickets on network ESC/POS printers through a local print helper (docs/RESTAURANT.md) | A pilot restaurant takes orders for a day, online and offline, with tickets printed at each station | 🟨 Started 2026-12-27: database (migration 40, 7 tests); till with order types, menu tiles, options and notes, order numbers on receipts; Menu options and Kitchen stations screens; PocketAcc Print helper and kitchen tickets per station. Next: a pilot restaurant day with real printers |

## Editions and pilot (decided 2026-12-26)
- One app with editions switched by the subscription plan: Simple accounts, Full (retail POS and stock), Restaurant (quick service first).
- Pricing is not decided. First, pilot clients use it free, and their feedback shapes the product before it is sold.

## Definition of Done tracker (spec §32)
- [ ] Businesses can self-register
- [ ] Super Admin can create businesses
- [ ] Businesses operate independently, with tenant isolation verified
- [ ] All major POS workflows work
- [ ] Inventory stays consistent, negative stock supported
- [ ] Offline sales sync reliably, duplicates prevented
- [ ] Offline authorization enforced
- [ ] Invoices and receipts print correctly
- [ ] Oman tax configuration validated by an advisor
- [ ] Subscriptions enforced
- [ ] CI/CD works, automated tests pass, security checks pass
- [ ] Backup restore tested
- [ ] Monitoring works
- [ ] Documentation complete

## Immediate next steps after approval
1. The owner answers Q1–Q3 and Q14 (needed for Phase 2).
2. The owner creates a GitHub account/org and repo (public, per Q3), and two Supabase projects (staging, prod) on Free, for development only.
3. Phase 2 kickoff: scaffold, the first migration (tenancy + RLS helpers), CI.
