# PocketAcc

Multi-tenant, offline-first POS and inventory SaaS for small and medium businesses in Oman. Bilingual (English / العربية, RTL).

**Stack (planned):** React + Vite + TypeScript + Tailwind (PWA) on GitHub Pages · Supabase (PostgreSQL + RLS, Auth, Storage, Edge Functions) · Dexie/IndexedDB for offline use · GitHub Actions CI/CD.

## Current status

**Phases 2–3 (foundation, products & inventory): done and verified live. Phase 4 – POS & sales (online): built, awaiting owner review.** See [docs/ROADMAP.md](docs/ROADMAP.md).

| Area | Status | Evidence |
|---|---|---|
| Architecture and design docs | ✅ Approved 2026-12-25 | `docs/` |
| Tenancy, roles, RLS, registration, invitations (DB) | ✅ Implemented | Database tests pass (`npm run test:db`, 107 tests) |
| Web app shell: auth, onboarding, admin approval, EN/AR + RTL, PWA | ✅ Implemented | 91 web tests pass, domain coverage 98.9%, production build OK |
| CI/CD workflows | ✅ Green on GitHub (CI: 4 jobs; Deploy: tests → migrations → build → Pages → health) | GitHub Actions |
| Cloud deployment (Supabase + Pages) | ✅ Live at https://thariq0219.github.io/pocketacc/ ; anon lockdown verified on the live API | [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) |
| Products, variants, barcodes, import, labels, stock ledger, adjustments, suppliers, purchase orders, purchases, returns, stock reports | ✅ Phase 3 done | 24 Phase 3 DB tests (ledger, average cost, idempotency, partial receiving, returns, cost hiding, tenant isolation); CI green on the real Supabase stack |
| POS (scan, cart, discounts, cash/card/bank/split/credit payments), cash drawer sessions, receipts 80/58 mm + A4 invoice, voids by credit note, sales history, proformas, customers, settings | 🟨 Phase 4 built | 34 Phase 4 DB tests (server re-pricing, idempotency, permissions, RLS, voids, drawer variance, proforma conversion) + POS flow test; TS and SQL tax engines run the same fixtures |
| Owner overview for phones: today's sales vs. yesterday, 7-day chart, cash drawers, low stock, customer credit, voids; auto-refresh | 🟨 Built | 6 DB tests (permissions, tenant isolation, figures) + 3 page tests |
| Business logo and A4 designs (Classic / Modern / Minimal, colour, terms) on invoices, credit notes and proformas; open-price items (services, recharge cards); explicit credit sale | 🟨 Built | 8 DB tests (open price, settings validation, branding upload rights) + POS tests |
| Offline selling | ⬜ Phase 5 | |

## Quick start

```powershell
npm install
npm run dev      # web app at http://localhost:5173 (needs apps/web/.env.local)
npm test         # database security tests + web unit tests
```

## Documentation

| Document | Purpose |
|---|---|
| `Prompt.txt` (local only) | Master specification |
| [docs/REQUIREMENTS_ANALYSIS.md](docs/REQUIREMENTS_ANALYSIS.md) | Assumptions, **open questions**, risks, stack evaluation, traceability |
| [docs/SYSTEM_ARCHITECTURE.md](docs/SYSTEM_ARCHITECTURE.md) | Components, frontend structure, portability, printing, i18n, monitoring |
| [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md) | Tables, constraints, indexes, transaction boundaries |
| [docs/ER_DIAGRAM.md](docs/ER_DIAGRAM.md) | Entity-relationship diagrams (Mermaid) |
| [docs/SECURITY.md](docs/SECURITY.md) | Tenant isolation, RLS, permission matrix, threat model |
| [docs/AUTH_AUTHZ.md](docs/AUTH_AUTHZ.md) | Registration, invitations, devices, offline sessions |
| [docs/OFFLINE_SYNC.md](docs/OFFLINE_SYNC.md) | Local storage, outbox, idempotent sync, conflicts |
| [docs/INVENTORY_RECONCILIATION.md](docs/INVENTORY_RECONCILIATION.md) | Ledger, balances, negative stock, costing |
| [docs/TAX_INVOICING.md](docs/TAX_INVOICING.md) | VAT engine, rounding, documents, corrections, e-invoicing readiness |
| [docs/CI_CD.md](docs/CI_CD.md) | Branching, pipelines, Pages deployment, migrations |
| [docs/COST_ASSESSMENT.md](docs/COST_ASSESSMENT.md) | Free-tier limits, cost stages, capacity estimate |
| [docs/BACKUP_RECOVERY.md](docs/BACKUP_RECOVERY.md) | RPO/RTO, independent backups, restore drills |
| [docs/TESTING.md](docs/TESTING.md) | Test strategy and measurable acceptance criteria |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Phases 1–9, Definition-of-Done tracker |
| API_DOCUMENTATION, DEPLOYMENT, USER_GUIDE, MIGRATION_GUIDE (in docs/) | Stubs, filled in during the later phases |
| [CHANGELOG.md](CHANGELOG.md) | Changes |

## Disclaimer

Oman VAT and e-invoicing handling has **not** been verified for regulatory compliance. It must be reviewed by a qualified advisor before production use.
