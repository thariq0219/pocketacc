# Changelog

## [Unreleased]
### Added
- Phase 1 architecture documentation (docs/). No application code yet.

- Phase 2 foundation:
  - Database migrations: tenancy, roles/permissions, RLS on every table, registration, invitations, role/status changes with escalation and last-owner protection, admin approval, subscription entitlement, numbering settings, Oman tax defaults, audit log, health check.
  - Database security test suite (PGlite, 48 tests).
  - React/Vite/TypeScript/Tailwind PWA: sign up/in, password reset, business onboarding, pending approval, business switcher, dashboard placeholder, Super Admin approvals, invitation acceptance. English/Arabic with RTL and Arabic-Indic digits.
  - GitHub Actions: CI, deploy to Pages, keep-alive, encrypted backups, CodeQL, Dependabot.

- Phase 3 products & inventory:
  - Database: units, categories, brands, products with variants, one SKU/barcode registry (no duplicates across products and variants), price history, append-only inventory ledger with moving-average cost, stock balances, negative-stock discrepancies, stock adjustments (opening, count, damaged, expired, lost, found, correction) with idempotency keys, suppliers, purchase orders with partial receiving, purchases (draft → posted, immutable), purchase returns, supplier payments and balances, private Storage bucket for product images.
  - RPCs: save/search/get product, barcode/SKU lookup, internal EAN-13 generation, bulk price update, batched CSV/Excel import with per-row errors, stock report, valuation, item movement history. Costs are returned only to users with product.write / report.inventory.
  - Web: permission-based navigation; products list and editor (variants, barcodes, image, VAT, warranty); categories and brands; CSV/XLSX import; barcode label printing; stock on hand with low/out/negative filters and valuation; adjustments; movement history; suppliers with balances and payments; purchase orders, receiving, purchases and returns. English and Arabic.
  - Tests: 24 new database tests (73 total), 8 new web unit tests (48 total), opt-in 10k-product import benchmark.
### Changed
- Phase 1 approved (2026-12-25). Supabase Free for launch, per-business configurable invoice numbering with device number blocks, country-aware tax defaults (VAT 5% as a setting), Arabic-Indic digits in the Arabic UI.
