# System Architecture

> Status: **Phase 1 – draft for review.** Not implemented.

## 1. Architectural principles

1. **Database as the authority.** Tenant isolation, permissions, subscription enforcement, numbering and stock postings all live in PostgreSQL (RLS, constraints, `SECURITY DEFINER` functions). The frontend is never trusted.
2. **Offline-first POS.** The POS reads from and writes to IndexedDB first. The network is only a sync channel.
3. **Immutable financial and stock records.** Corrections are new rows (reversals, credit notes, adjustments), never updates or deletes.
4. **Portability.** All business logic sits in plain SQL/PLpgSQL plus TypeScript. Supabase-specific APIs are wrapped behind interfaces (§4), so the platform can move to self-hosted Postgres + PostgREST/GoTrue or a custom API without a rewrite.
5. **Cost-minimal.** Static frontend, one Postgres, no always-on server.

## 2. Component overview

```mermaid
flowchart LR
  subgraph Device["Browser / Installed PWA"]
    UI["React UI (EN/AR, RTL)"]
    SW["Service Worker (Workbox)<br/>app shell + asset cache"]
    DX[("IndexedDB (Dexie)<br/>catalog cache, outbox,<br/>local sales, session")]
    SE["Sync Engine"]
    PR["Print Layer<br/>browser print / QZ Tray"]
    UI <--> DX
    UI --> PR
    SE <--> DX
  end

  subgraph GH["GitHub"]
    PAGES["GitHub Pages<br/>(static build)"]
    ACT["GitHub Actions<br/>CI/CD, backups"]
  end

  subgraph SB["Supabase"]
    AUTH["Auth (GoTrue)"]
    REST["PostgREST<br/>(tables + RPC)"]
    PG[("PostgreSQL<br/>RLS, functions, triggers")]
    ST["Storage<br/>logos, product images, PDFs"]
    EF["Edge Functions<br/>invites, QZ signing,<br/>admin ops, invoice links"]
    REST --> PG
    EF --> PG
    AUTH --> PG
  end

  PAGES -- "HTML/JS/CSS" --> SW
  UI -- "JWT" --> AUTH
  UI -- "online CRUD (JWT)" --> REST
  SE -- "sync_ingest RPC (batch)" --> REST
  UI --> ST
  UI --> EF
  ACT -- "deploy" --> PAGES
  ACT -- "migrations / pg_dump" --> PG
  QZ["QZ Tray (local)"] <--> PR
  QZ --> PRN["USB thermal printer"]
  SENTRY["Sentry"] 
  UI -. errors .-> SENTRY
```

## 3. Frontend structure (planned)

```
apps/web/
  src/
    app/            # router, providers, layout shells (Admin / Business / POS)
    modules/
      auth/         # login, registration, invites, offline unlock (PIN)
      pos/          # POS screen, cart, payment, receipt
      products/     # catalog, variants, import, barcodes
      inventory/    # movements, adjustments, transfers, stock reports
      purchasing/   # suppliers, POs, receiving, returns
      sales/        # history, returns, refunds, proformas, invoices
      customers/
      reports/      # dashboards, reports, CSV/PDF export
      settings/     # business profile, branches, users, tax, printing
      admin/        # Super Admin: businesses, plans, subscriptions
    domain/         # pure TS: money, tax, discounts, rounding, permissions
    data/
      api/          # backend adapters (Supabase implementation)
      local/        # Dexie schema and repositories
      sync/         # outbox, sync engine, conflict handling
    print/          # receipt/A4 templates, QZ bridge
    i18n/           # en.json, ar.json
    lib/            # sentry, logging, utils
supabase/
  migrations/       # versioned SQL
  functions/        # Edge Functions (Deno)
  tests/            # pgTAP RLS and function tests
  seed.sql
```

`domain/` holds pure functions with no I/O and full unit-test coverage. The client and the server must compute the same totals. The server recomputes on ingest and flags any mismatch (see [OFFLINE_SYNC.md](OFFLINE_SYNC.md) §6).

## 4. Portability layer

The UI never calls `supabase-js` directly. It depends on these interfaces:

| Interface | Responsibility | Supabase implementation | Self-hosted replacement |
|---|---|---|---|
| `AuthService` | sign in/up, session, MFA | Supabase Auth | GoTrue self-hosted / Keycloak |
| `DataGateway` | queries, mutations, RPC | PostgREST via `supabase-js` | Self-hosted PostgREST or a Node API |
| `FileStore` | upload, signed URL | Supabase Storage | S3 / MinIO |
| `FunctionsClient` | privileged operations | Edge Functions | Node/Deno service |

Business rules sit in SQL functions such as `sync_ingest`, `post_purchase_receipt` and `finalize_sale`. Standard PostgreSQL runs them anywhere. Only `auth.uid()` and the `auth` schema are Supabase-specific, and they are wrapped by `app.current_user_id()` so a later migration changes one function.

## 5. Key runtime flows

### 5.1 Online or offline sale (same path)
1. The cashier scans a barcode. The product is looked up in Dexie (indexed `[businessId+barcode]`).
2. The cart is computed by `domain/` (Money, tax, discount, rounding).
3. On **Complete**, one Dexie transaction writes the local `sale` (UUID, device invoice number, status `pending`) and the `outbox` entry.
4. The receipt prints immediately from local data.
5. The sync engine posts the outbox to `rpc/sync_ingest` once it is online. The server inserts the sale, items, payments and inventory movements atomically, and is idempotent.
6. The local sale is marked `synced`, and the server-computed stock balances are pulled back.

Online and offline sales deliberately share one code path. This removes a whole class of "works online, breaks offline" bugs.

### 5.2 Back-office operations (online only in v1)
Product edits, purchases, receiving, transfers and admin go through `DataGateway` → PostgREST/RPC, with RLS enforced. They need connectivity. Customer creation is the exception, because it is also allowed offline.

## 6. UI/UX and i18n

- **Three shells:** POS (full-screen, touch-first, keyboard shortcuts such as F2 search, F4 pay, F8 hold, Esc clear), Back-office (sidebar), Super Admin.
- **RTL:** `<html dir>` is switched by language. Only Tailwind logical utilities are used (`ms-*`, `pe-*`, `start-*`, `text-start`); a lint rule blocks `ml-/mr-/left-/right-`. Icons that imply direction are mirrored.
- **Fonts:** Inter (Latin) and IBM Plex Sans Arabic or Noto Sans Arabic, self-hosted for offline use.
- **Numbers (Q14 decision):** in the Arabic UI, displayed quantities, amounts and dates use **Arabic-Indic digits** through `Intl.NumberFormat('ar-OM')` (e.g. `١٫٢٥٠ ر.ع.`). The English UI uses `1.250 OMR`. Decimal places come from the business currency (3 for OMR).
  - **Always Western digits:** SKU, barcode, invoice number, phone numbers, VAT/CR numbers, and data entry fields. These codes must match scanners, search and printed barcodes.
  - **Input:** numeric fields accept both digit sets and normalize to Western before validation.
  - **Printed bilingual receipts/invoices:** one shared numeric column in Western digits, which is the common Gulf invoice practice and keeps one unambiguous figure. A business setting `print_arabic_digits` can switch the Arabic text parts to Arabic-Indic.
- **Barcode scanners:** HID keyboard-wedge input is detected as a fast keystroke burst ending in Enter, and the POS search field keeps focus. Camera scanning uses the `BarcodeDetector` API where available, with a `@zxing/browser` fallback.
- Touch targets are at least 44 px, and a normal cash sale takes at most 3 interactions after scanning (Pay → Exact cash → Done).

## 7. Printing

| Mode | Use | Notes |
|---|---|---|
| Browser print (`window.print`) | Default, works everywhere | CSS `@page` templates for 80 mm, 58 mm and A4. Bilingual layout |
| QZ Tray | Silent printing on Windows to USB thermal printers (ESC/POS) | Requests are signed by an Edge Function that holds the private key. Certificates never ship to the frontend. Offline silent printing requires QZ to be set to trust a pinned certificate locally (documented trade-off) |
| PDF | A4 invoices and WhatsApp sharing | Generated client-side (`pdfmake`, which has Arabic font support), so it works offline |
| Bluetooth / network | Future | The print layer exposes a `PrinterDriver` interface |

Receipt templates are per-business settings: logo, header and footer text in both languages, show/hide warranty, and a QR code linking to the invoice.

## 8. Reporting

- Reports run online as SQL views or RPCs (`report_sales_daily(business_id, branch_id, from, to)`), always filtered through RLS.
- **Financial day boundary:** the business timezone (default `Asia/Muscat`, UTC+4). Every report takes `from`/`to` in local dates and converts them server-side.
- **Definitions** (shared across all reports): *Net sales* = sales totals excluding VAT minus returns. *VAT collected* = output VAT on finalized invoices minus credit notes. *Gross profit* = net sales minus COGS at the moving-average cost at the time of sale.
- The dashboard uses lightweight aggregate RPCs. Materialized summaries are introduced only if measured performance requires them.
- Exports: CSV (client-side), PDF (`pdfmake`).

## 9. Monitoring

| Signal | Tool |
|---|---|
| Frontend errors and performance | Sentry (PII scrubbing, no request bodies) |
| Sync health | A `sync_events` table plus an admin dashboard view of failed/conflict counts per business and device |
| DB usage | The Supabase dashboard, plus a weekly Action that queries `pg_database_size` and alerts at 70% of the plan |
| Uptime and keep-alive | A scheduled GitHub Action that pings a health RPC every few hours (this also stops Free-tier pausing) |
| Security events | `audit_logs` (logins, role changes, suspensions, device revocations, reversals) |
| Subscription expiry | A daily `pg_cron` job (or a scheduled Action) that writes `notification_logs` |

Passwords, tokens, card data and full customer PII are never logged.

## 10. WhatsApp and SMS

- **v1:** "Share" builds a short, **unguessable invoice link** (`invoice_links.token` = 128-bit random, with expiry and revocation) and opens `https://wa.me/<mobile>?text=<template>`. The PDF is shared through the Web Share API where supported.
- The public invoice page is a static route that calls an Edge Function `get_public_invoice(token)`. The function checks expiry and revocation and returns a minimal view of the invoice.
- **Later:** the official WhatsApp Business Cloud API and an SMS gateway, through an Edge Function with stored customer consent (`customers.messaging_consent_at`).

## 11. Environments

| Env | Frontend | Backend |
|---|---|---|
| Local | `vite dev` | `supabase start` (Docker) |
| Staging | GitHub Pages under the `/staging/` path, or a second repo | Supabase project #2 (Free) |
| Production | GitHub Pages (custom domain recommended) | Supabase project #1 (Free, then Pro before first paying customer) |

Each environment has its own anon key and URL injected at build time. The **service-role key is never part of any frontend build.**
