# Tax, Invoicing and Monetary Rules

> Status: **Phase 1 – draft for review.** Not implemented.
>
> ⚠️ **No compliance claim.** PocketAcc's tax handling has **not** been verified against current Oman Tax Authority (OTA) VAT law or e-invoicing requirements. A qualified Omani tax advisor must validate it before production (spec §14, §30.17).

## 1. Monetary representation
- Currency: OMR with **3 decimal places** (baisa).
- Database: `numeric(14,3)` for amounts and `numeric(14,4)` for unit costs. No floating-point types anywhere.
- Frontend: a `Money` value type built on `decimal.js` (`precision: 20, rounding: ROUND_HALF_UP`). Amounts are serialized as **strings** in JSON (`"1.250"`), never as JS numbers.
- An ESLint rule forbids `+ - * /` on values typed `Money` outside `domain/money.ts`.

## 2. Tax configuration
- `tax_configurations` rows per business, each with `code`, `kind` (standard / zero_rated / exempt / out_of_scope), `rate` and an effective date range. Rates are **never hardcoded** in code.
- Seed defaults (to verify): `STD` 5.000% standard, `ZERO` 0% zero-rated, `EXEMPT` exempt.
- **Multi-country ready:** defaults live in `platform_tax_defaults(country_code, code, kind, rate, effective_from)`. Oman (`OM`) is the only country seeded. When a business is created, its `country_code` decides which defaults are copied. The business can then edit its rates in **Settings → Tax** (permission `settings.tax`). Currency and decimal places are per business too (`OMR`/3 by default; e.g. `AED`/2 or `SAR`/2 later). Nothing in the code assumes Oman or 5%.
- Each product carries a `tax_config_code`. The rate is resolved at sale time and **snapshotted** on `sale_items.tax_rate`, so a later rate change never alters historical invoices.
- Business VAT details: `businesses.vat_number`, plus `settings.vat_registered` (non-registered businesses issue receipts without VAT).

## 3. Calculation algorithm (line-level)
For each line (`qty`, `unit_price`, `line_discount`, `rate`):

**Tax-exclusive pricing**
```
gross      = qty × unit_price
net        = round3(gross − line_discount)
vat        = round3(net × rate / 100)
line_total = net + vat
```
**Tax-inclusive pricing**
```
gross      = round3(qty × unit_price − line_discount)        -- what the customer sees
net        = round3(gross × 100 / (100 + rate))
vat        = gross − net                                     -- difference, so net + vat == gross exactly
line_total = gross
```
**Invoice-level discount:** split across lines in proportion to line net (largest-remainder method, so the split sums exactly), then the line math above runs.

**Totals:** `taxable_total = Σ net` · `vat_total = Σ vat` · `grand_total = taxable_total + vat_total + rounding_adjustment`.

**Rounding rules (documented and unit-tested):**
- `round3` = half-up to 0.001 OMR.
- VAT is rounded **per line**, and the invoice total is the sum of rounded lines. *(Confirm with the tax advisor whether invoice-level VAT rounding is preferred. The engine supports both through `settings.vat_rounding = 'line' | 'invoice'`.)*
- Optional **cash rounding** (`settings.cash_rounding_baisa`: 0 / 5 / 10, default 0) applies only to cash payments. It is recorded as `rounding_adjustment` and never affects VAT.

## 4. Documents and numbering (configurable per business)

Each business sets its own numbering format for each document type in **Settings → Document numbering**.

### 4.1 Template
A template is literal text plus tokens:

| Token | Meaning |
|---|---|
| `{SEQ:n}` | Running number, zero-padded to `n` digits (**required**) |
| `{YYYY}` / `{YY}` / `{MM}` | Year / month of the document's business date |
| `{BRANCH}` | Branch code (e.g. `B01`) |
| `{DEVICE}` | Device code (e.g. `D03`) |

| Setting | Options | Default |
|---|---|---|
| `template` | free text + tokens, ≤ 30 chars | Invoice `INV-{YYYY}-{SEQ:6}`, credit note `CN-{YYYY}-{SEQ:5}`, proforma `PF-{YYYY}-{SEQ:5}`, purchase `PUR-{YYYY}-{SEQ:5}` |
| `scope` | `business` (one counter) / `branch` (a counter per branch) | `business` |
| `reset` | `never` / `yearly` / `monthly` | `yearly` |
| `next_number` | starting number (e.g. to continue from an old system) | 1 |

**Validation (server-side), which keeps numbers unique:** the template must contain `{SEQ}`. `reset=yearly` requires `{YYYY}`/`{YY}`. `reset=monthly` requires a year token and `{MM}`. `scope=branch` requires `{BRANCH}`. Changing a template affects **new** numbers only. Issued numbers are never changed.

Examples: `INV-{YYYY}-{SEQ:6}` → `INV-2026-000123` · `{BRANCH}/{YY}{MM}/{SEQ:4}` → `B01/2612/0042` · `S{SEQ:7}` → `S0001234`.

### 4.2 How offline devices stay unique: number blocks
Offline devices cannot ask the server for the next number, so each device **reserves a block of numbers** in advance (default 200, configurable) while online:
- `number_blocks(device_id, doc_type, scope_key, period, range_start, range_end)`. The server hands out blocks atomically from `document_sequences`.
- The device uses its block in order and asks for the next block once less than 25% remains and it is online.
- **If a block runs out while offline,** the device falls back to an emergency series `{template}-{DEVICE}-X{n}`, which is still unique. These sales are flagged and remain valid.
- **Effects to know about:** numbers are unique and never reused, but across several devices they are **not strictly chronological**, and unused numbers in a block (e.g. after a period reset or device revocation) leave **gaps**. Every gap is recorded (`number_blocks.closed_unused`) so it can be explained to auditors. *If the Oman Tax Authority requires a strictly gap-free chronological sequence, the business can choose `blocks: off`. Then numbers are issued only online, and offline sales get a provisional receipt number until sync. This is an option, not the default.*

| Document | Where numbered |
|---|---|
| Tax invoice / receipt, credit note | Device (from its block), so it works offline |
| Proforma, purchase, PO, transfer, adjustment | Server (online only) |

Numbers are unique per business and document type (`unique(business_id, doc_type, number)`), and **are never reused or edited**.

## 5. Corrections (spec §9, §10)
- A finalized invoice is never edited or deleted.
- A **void** (same-day cancellation) is a full credit note marked `reason='void'`, and the original gets `status='voided'` through a controlled function. Both stay visible.
- A **return or refund** is a partial or full credit note with negative lines and a negative payment for the refund, plus a restock movement if chosen.
- Every correction needs the right permission or manager approval, and writes an `audit_logs` entry.

## 6. Proformas
- `draft` → `sent` → `accepted` → `converted` (or `cancelled`). They stay editable until conversion, with version-locked edits.
- `app.convert_proforma(id, idempotency_key)` locks the proforma row (`FOR UPDATE`), checks `converted_sale_id is null`, creates the invoice with **current** tax rates (or the proforma's rates if `settings.keep_proforma_prices`), and links both ways. A `unique(proforma_id)` on sales makes double conversion impossible.
- Partial payments: `payments` can be recorded against the invoice later. `balance_due` and `payment_status` are kept in step by the function.

## 7. Invoice content (A4 / thermal), bilingual EN/AR
Business name, address, CR and VAT number · title "Tax Invoice / فاتورة ضريبية" (or "Receipt / إيصال") · invoice number, date and time (Asia/Muscat) · customer name, mobile and VAT number · lines (description EN/AR, qty, unit price, discount, VAT %, total) · VAT breakdown by rate · totals · payment method(s), tendered and change · warranty notes · terms · QR code (invoice link, later the e-invoice payload).

## 8. E-invoicing readiness
Oman has announced a national e-invoicing programme. Its technical specification and timeline **must be checked when Phase 4 starts**. The design keeps these fields so it can adapt without migration pain:
- `sales.id` as a UUID (a global document identifier)
- `hash` / `prev_hash` (a per-device hash chain, so tampering is evident)
- `qr_payload` text, `einvoice_status` (`not_applicable, pending, submitted, accepted, rejected`), and `einvoice_response jsonb`
- Submission adapter via an Edge Function (`EInvoiceProvider` interface)

## 9. Tax reports
Output VAT by rate and period (invoices minus credit notes), input VAT from posted purchases, the net position, and an exempt / zero-rated sales summary. All reports use `business_date` boundaries in the business timezone.
