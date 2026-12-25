# Testing Strategy

> Status: **Phase 1 – draft for review.** Test suites are built along with each phase. No feature counts as done without passing tests (spec §1, §32).

## 1. Tooling
| Level | Tool |
|---|---|
| Unit | Vitest, fast-check (property-based for money/tax) |
| Component | Vitest + Testing Library (EN and AR/RTL snapshots) |
| Offline storage | `fake-indexeddb` + Dexie |
| DB / RLS | pgTAP via `supabase test db` |
| Integration | Vitest against local Supabase (`supabase start`) |
| E2E | Playwright (Chromium, WebKit, mobile viewport) |
| Performance | k6 (API), Playwright traces + Lighthouse (PWA) |
| Security | CodeQL, gitleaks, npm audit, OWASP ZAP baseline against staging |

## 2. Unit tests (domain/)
- Tax: inclusive/exclusive, every tax kind, rate change by effective date, line vs. invoice rounding.
- Property tests: `net + vat == gross` (inclusive), the invoice discount split sums exactly, no float leakage (every output has ≤ 3 dp).
- Discounts, cash rounding, change calculation, split payments.
- Permissions: the role matrix resolves correctly.
- Subscription entitlement: trial / active / expiring / grace / expired / suspended → access level.
- Inventory projection on the device.

## 3. Database tests (pgTAP) – merge-blocking
- **Cross-tenant:** a user in business A cannot select, insert, update or call RPCs on any table or function for business B (generated for every table).
- **Role escalation:** a cashier cannot change roles, read financial reports, adjust stock or refund without approval.
- Append-only: UPDATE/DELETE on `inventory_movements`, `sales` (finalized), `payments` and `audit_logs` fails.
- Idempotency: calling `sync_ingest` twice with the same batch leaves the row counts unchanged.
- Proforma double conversion fails.
- Returns cannot exceed the sold quantity.
- Stock balance equals the ledger sum after random movement sequences.
- RLS is enabled on every `public` table (catalog query).

## 4. Integration tests
Auth flows (signup, invite, suspension), purchase posting → stock and average cost, transfers, the reporting RPCs, storage policies (cross-tenant file access denied, signed URL expiry).

## 5. E2E workflows
Self-registration → approval → login · admin creates a business · product create/import · purchase receiving · POS sale (cash, card, split) · invoice/receipt print preview (EN/AR) · proforma → invoice · return and refund · subscription expiry → read-only.

## 6. Offline test matrix

| Scenario | Expected |
|---|---|
| Go offline mid-shift, make 50 sales | All 50 in the outbox. Receipts print |
| Reconnect | All synced, 0 duplicates, stock reduced exactly once |
| Kill the network during sync (request sent, response lost) | Retry → `duplicate` outcome → still 1 sale server-side |
| Close the browser with pending sales, reopen | Queue intact, sync resumes |
| Two devices sell the last unit offline | Both accepted, on_hand = −1, discrepancy created |
| Device clock set 3 days ahead | Sale accepted, `clock_skew` flagged, business_date = server date |
| Offline beyond `offline_max_hours` | POS locked for new sales, queue preserved |
| Device revoked while offline, then reconnects | Sales applied and flagged, local data wiped |
| Server rejects one sale in a batch | Others applied. The rejected one shows `requires_attention` |
| Offline customer with an existing mobile | Conflict surfaced, sale linked correctly |

## 7. Performance acceptance criteria

| Metric | Target |
|---|---|
| Barcode lookup in IndexedDB with 10,000 products (mid-range Android tablet) | p95 < 50 ms |
| Name search, 10,000 products | p95 < 150 ms |
| Scan → line added → UI updated | < 100 ms |
| Complete sale (local commit + print dialog) | < 1 s |
| Initial catalog download, 10,000 products | < 20 s on 4G |
| `sync_ingest` batch of 100 sales | < 3 s server-side |
| Product list API page (50 rows) for a business with 10k products and 500k sales | p95 < 300 ms |
| 20 concurrent cashiers in one business | no errors, p95 RPC < 500 ms |
| CSV import, 10,000 products | < 60 s with row-level error report |
| Lighthouse PWA / performance (POS route) | ≥ 90 |

## 8. Release gate
A phase is "done" only when its tests exist and pass in CI, the coverage thresholds are met, and there are **zero open critical security findings**.
