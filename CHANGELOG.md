# Changelog

## [Unreleased]
### Added
- Phase 1 architecture documentation (docs/). No application code yet.

- Phase 2 foundation:
  - Database migrations: tenancy, roles/permissions, RLS on every table, registration, invitations, role/status changes with escalation and last-owner protection, admin approval, subscription entitlement, numbering settings, Oman tax defaults, audit log, health check.
  - Database security test suite (PGlite, 48 tests).
  - React/Vite/TypeScript/Tailwind PWA: sign up/in, password reset, business onboarding, pending approval, business switcher, dashboard placeholder, Super Admin approvals, invitation acceptance. English/Arabic with RTL and Arabic-Indic digits.
  - GitHub Actions: CI, deploy to Pages, keep-alive, encrypted backups, CodeQL, Dependabot.

### Changed
- Phase 1 approved (2026-12-25). Supabase Free for launch, per-business configurable invoice numbering with device number blocks, country-aware tax defaults (VAT 5% as a setting), Arabic-Indic digits in the Arabic UI.
