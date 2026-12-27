# Database Schema

> Status: **Phase 1 – draft for review.** The SQL migrations will be written in Phase 2/3 from this design.

## 1. Conventions

| Rule | Detail |
|---|---|
| Primary keys | `id uuid primary key default gen_random_uuid()`. Offline-created rows (sales, customers) carry a **client-generated UUID v7** (time-ordered) |
| Tenancy | Every tenant-owned table has `business_id uuid not null references businesses(id)`, which is **the first column of every composite index** |
| Tenant-safe FKs | Child tables reference parents through a **composite FK `(business_id, parent_id)`**, so a row can never point at another tenant's parent. Parents declare `unique (business_id, id)` |
| Money | `numeric(14,3)` (OMR). Unit costs use `numeric(14,4)`. No `float`/`real` columns. CHECK constraints enforce sign rules |
| Quantity | `numeric(14,3)`, which allows weight-based items |
| Rates | `numeric(6,3)` percent (e.g. `5.000`) |
| Timestamps | `timestamptz`. Offline rows store **both** `device_created_at` and `server_received_at` |
| Audit columns | `created_at`, `created_by`, `updated_at`, `updated_by` on mutable tables |
| Soft state | Master data uses `is_active` / `archived_at`. Financial rows are never deleted: a trigger blocks `DELETE` and blocks `UPDATE` once `status = 'finalized'` |
| Enums | Postgres `enum` types for stable sets, lookup tables for configurable sets |
| Schema | `public` for app tables, `app` for internal helper functions, `audit` for logs |

## 2. Tenancy and identity

### businesses
| column | type | notes |
|---|---|---|
| id | uuid PK | |
| name_en, name_ar | text | `name_en` required |
| legal_name | text | |
| cr_number | text | Commercial Registration. **Unique where not null** (duplicate-registration check) |
| vat_number | text | Unique where not null |
| business_type | text | retail, electronics, mobile, supermarket, grocery, spare_parts, wholesale, distributor |
| owner_name, mobile, email | text | `mobile` in E.164 format (`+968…`) |
| address | jsonb | {line1, city, governorate, postal_code} |
| timezone | text | default `Asia/Muscat` |
| country_code | char(2) | default `OM`. Selects tax defaults and formats |
| currency | char(3) | default `OMR` |
| currency_decimals | smallint | default 3. CHECK between 0 and 3. Amounts are rounded to this |
| status | business_status | `pending_approval, trial, active, rejected, suspended` |
| registration_source | text | `self` / `admin` |
| settings | jsonb | negative-stock policy, offline period, receipt options (validated by a CHECK + JSON schema function) |
| created_at … | | |

Index: `unique(lower(email))` among non-rejected businesses, and `unique(mobile)` among non-rejected businesses. Uniqueness on name + mobile is a soft warning only.

### branches
`id, business_id, code (text, e.g. 'B01'), name_en, name_ar, address, phone, is_active`
- `unique(business_id, code)`, `unique(business_id, id)`

### profiles (1:1 with `auth.users`)
`id uuid PK references auth.users(id), full_name, mobile, preferred_language ('en'|'ar'), is_platform_admin boolean default false`
- **No passwords.** Credentials stay in `auth.users`, managed by Supabase Auth.
- `is_platform_admin` can only be changed by a migration or the service role.

### roles / permissions / role_permissions
- `permissions(code text PK, description)`: seeded, e.g. `sale.create`, `sale.refund`, `product.write`, `inventory.adjust`, `report.financial`, `user.manage`, `settings.tax`
- `roles(id, business_id nullable, code, name)`: system roles (`owner, manager, cashier, inventory`) have `business_id = null`. Businesses may create custom roles.
- `role_permissions(role_id, permission_code)`

### business_members
`id, business_id, user_id → profiles, role_id, branch_ids uuid[] (null = all branches), status ('invited','active','suspended'), invited_by, joined_at`
- `unique(business_id, user_id)`
- Index `(user_id, status)`, used by every RLS check

### invitations
`id, business_id, email, role_id, token_hash, expires_at, accepted_at, created_by`

### device_registrations
`id, business_id, branch_id, user_id (registered by), device_code (e.g. 'D03', unique per business), label, public_key (ECDSA P-256, for signed sync batches, optional in v1), last_seen_at, status ('active','revoked'), revoked_at, revoked_by, offline_max_hours`
- `unique(business_id, device_code)`

## 3. Configuration

### tax_configurations
`id, business_id, code ('STD','ZERO','EXEMPT','OOS'), name_en, name_ar, rate numeric(6,3), kind ('standard','zero_rated','exempt','out_of_scope'), effective_from date, effective_to date null, is_default`
- `unique(business_id, code, effective_from)`
- Seeded per business at creation from `platform_tax_defaults`

### numbering_settings (per business, per document type, editable by the owner)
`business_id, doc_type ('invoice','credit_note','proforma','purchase','po','transfer','adjustment'), template text, scope ('business','branch'), reset ('never','yearly','monthly'), block_size int default 200, use_blocks bool default true`
- PK `(business_id, doc_type)`. CHECK/trigger validation of the template rules (TAX_INVOICING §4.1)

### document_sequences (counters)
`id, business_id, doc_type, scope_key (branch_id or '*'), period ('2026', '2026-12' or '*'), next_value bigint`
- `unique(business_id, doc_type, scope_key, period)`
- Advanced only inside `app.next_document_number()` / `app.reserve_number_block()` with `SELECT … FOR UPDATE`

### businesses.subdomain (business addresses)
`subdomain text unique` (3–30 of a-z, 0-9, '-'; no leading/trailing or double dash). Set only through `set_business_subdomain` (business.settings or platform admin; reserved names refused). `business_by_subdomain` returns id, names and logo path of a trial/active business to anyone, for the branded sign-in page at `<subdomain>.pocketacc.app`.

Since migration 23 the address is permanent for the business: `set_business_subdomain` raises `subdomain_locked` for anyone but a platform admin once it is set. When the admin changes it, the old name goes into `business_subdomain_history (subdomain pk, business_id, replaced_at, replaced_by)` (RLS on, no policies, no grants: read only through functions). A retired name is `taken` for every other business; `business_by_subdomain` returns `{moved_to}` for it so devices on the old address move to the new one. `my_memberships()` also returns each business's `subdomain`.

### device_number_pool (built in Phase 5, replaces number_blocks)
`business_id, device_id, doc_type ('invoice'), number, reserved_at, used_sale_id, used_at`, primary key `(business_id, doc_type, number)`
- `reserve_invoice_numbers(device, count)` tops a device up to `count` unused numbers taken from the normal series with `app.next_document_number()`, so all invoices share one sequence.
- An offline `create_sale` must use an unused number of its own device; the row is then marked used. Members can read the pool (RLS); only the RPCs write it.

## 4. Catalog

### categories
`id, business_id, parent_id null, name_en, name_ar, sort_order, is_active` · `unique(business_id, id)`

### brands
`id, business_id, name, is_active`

### units
`id, business_id null (null = system), code ('pcs','kg','box'), name_en, name_ar, allows_decimal bool`

### products
| column | type | notes |
|---|---|---|
| id, business_id | | |
| name_en, name_ar | text | |
| sku | text | `unique(business_id, lower(sku))` |
| barcode | text null | see **product_barcodes**. This column holds the primary barcode for fast lookup |
| category_id, brand_id, unit_id | uuid | composite tenant FKs |
| description | text | |
| purchase_price | numeric(14,4) | last purchase cost (informational) |
| selling_price | numeric(14,3) | `check (selling_price >= 0)` |
| wholesale_price | numeric(14,3) null | |
| price_includes_vat | boolean | default from business settings |
| tax_config_code | text | e.g. 'STD' |
| min_stock | numeric(14,3) | |
| warranty_months | int null, warranty_notes text | |
| image_path | text | Storage object key |
| has_variants | boolean | |
| track_stock | boolean | false for services |
| is_active | boolean | |
| search_vector | tsvector generated | name_en + name_ar + sku |

Indexes: `(business_id, is_active)`, GIN `(search_vector)`, trigram index on `name_en` and `name_ar` (`pg_trgm`), `(business_id, category_id)`.

A blank SKU is filled from the English name by the `app.default_sku` trigger: an uppercase slug of at most 30 characters, made unique with -2, -3 and so on. A variant gets the product SKU followed by the variant name.

### product_variants
`id, business_id, product_id, sku, name_suffix_en/ar (e.g. '128GB Black'), attributes jsonb, selling_price, wholesale_price, purchase_price, is_active`
- `unique(business_id, lower(sku))` shared across products and variants through a **`sku_registry`** table, or a trigger check
- Stock is held at variant level when `has_variants`. The sellable unit is `(product_id, variant_id null)`

### product_barcodes
`business_id, barcode, product_id, variant_id null` · **PK `(business_id, barcode)`**, which gives duplicate barcode detection per tenant

### product_price_history
`id, business_id, product_id, variant_id, field, old_value, new_value, changed_by, changed_at, reason`. Written by trigger. Also serves as product history.

## 5. Sales, customers and payments

### customers
`id (client UUID allowed), business_id, name, mobile, email, address, vat_number, notes, messaging_consent_at, is_active, created_offline bool`
- Index `(business_id, mobile)`, plus a trigram index on name
- `unique(business_id, mobile)` where not null. Offline duplicates are merged as a *conflict* (see OFFLINE_SYNC §7)

### sales  (the invoice / receipt header)
| column | type | notes |
|---|---|---|
| id | uuid | **client-generated** |
| business_id, branch_id, device_id, cashier_id | uuid | |
| idempotency_key | uuid | `unique(business_id, idempotency_key)` |
| doc_type | sale_doc_type | `invoice` (tax invoice / receipt), `credit_note` |
| invoice_number | text | `unique(business_id, invoice_number)`; e.g. `B01-D03-000123` |
| original_sale_id | uuid null | for credit notes and returns |
| proforma_id | uuid null | `unique` where not null (prevents double conversion) |
| customer_id | uuid null | |
| customer_snapshot | jsonb | name, VAT no. and mobile at the time of sale |
| status | sale_status | `finalized, voided` (void = reversal by credit note; the row itself is not changed except for the status flag via a controlled function) |
| price_mode | text | `inclusive` / `exclusive` |
| subtotal, discount_total, taxable_total, vat_total, rounding_adjustment, grand_total | numeric(14,3) | CHECKs: `grand_total = taxable_total + vat_total + rounding_adjustment` |
| amount_paid, balance_due | numeric(14,3) | `balance_due = grand_total - amount_paid` |
| payment_status | text | `paid, partial, unpaid` |
| notes | text | |
| device_created_at, server_received_at | timestamptz | |
| business_date | date | local date in the business timezone, used by reports |
| totals_verified | boolean | the server recomputation matched the client |
| hash, prev_hash | text | an optional hash chain for e-invoicing readiness |

Indexes: `(business_id, business_date)`, `(business_id, branch_id, business_date)`, `(business_id, customer_id)`, `(business_id, cashier_id, business_date)`.

### sale_items
`id, business_id, sale_id, line_no, product_id, variant_id, description_snapshot (en/ar), quantity, unit_price, discount_amount, tax_code, tax_rate, line_net, line_vat, line_total, unit_cost_snapshot`
- CHECK `quantity <> 0`, CHECK `line_total = line_net + line_vat`
- Composite FK `(business_id, sale_id)`

### payments
`id (client UUID), business_id, sale_id, method ('cash','card','credit'), amount, tendered, change_given, reference (card approval code), received_at, received_by`
- CHECK `amount > 0`, or `< 0` for refunds through a `refund` method
- Split payment = several rows

### returns / refunds
Modelled as **credit notes** (`sales.doc_type = 'credit_note'`, negative quantities in `sale_items`, negative `payments` for refunds), with:
- `return_reasons(business_id, code, name)`
- `sale_returns(id, business_id, credit_note_id, original_sale_id, reason_code, restock bool, approved_by)`
- A trigger prevents returning more than the quantity originally sold per line (cumulative across credit notes)

### proformas / proforma_items
`proformas(id, business_id, branch_id, number, customer_id, status ('draft','sent','accepted','converted','cancelled'), valid_until, totals…, converted_sale_id unique null, version int)`
- Editable while `status in ('draft','sent')`, using an optimistic lock on `version`
- Converted only by `app.convert_proforma(proforma_id, idempotency_key)`

### invoice_links
`id, business_id, sale_id, token_hash (sha256 of 32-byte random), expires_at, revoked_at, created_by, view_count`

### customer_receipts (payments against credit)
`customer_receipts(id, business_id, branch_id, customer_id, number RCV-…, idempotency_key, method, amount, reference, notes, cash_session_id, business_date, status posted|voided, received_by, voided_at, voided_by, void_reason)`. `receive_customer_payment` splits a receipt over the customer's open invoices, oldest first. Each part is a `sale_payments` row with `receipt_id` set, so drawers and payment totals include it. Open amount of an invoice = `balance_due − app.sale_collected(id)`. Sales stay immutable. Voiding a receipt adds reversing rows. A credit note cannot be issued for an invoice whose receipt payments are still active (`invoice_has_receipts`).

### cash_sessions (recommended, Q9)
`id, business_id, branch_id, device_id, opened_by, opened_at, opening_float, closed_at, counted_cash, expected_cash, variance`

## 6. Purchasing

### suppliers
`id, business_id, name, contact_person, mobile, email, address, vat_number, payment_terms_days, is_active`

### purchase_orders / purchase_order_items
`purchase_orders(id, business_id, branch_id, supplier_id, number, status ('draft','ordered','partially_received','received','cancelled'), expected_at, totals…)`
`purchase_order_items(id, business_id, po_id, product_id, variant_id, qty_ordered, qty_received, unit_cost, tax_code)`

### purchases (supplier invoices / goods receipts)
`purchases(id, business_id, branch_id, supplier_id, po_id null, number, supplier_invoice_no, invoice_date, status ('draft','posted','reversed'), subtotal, vat_total, grand_total, amount_paid, balance_due)`
`purchase_items(id, business_id, purchase_id, po_item_id null, product_id, variant_id, quantity, unit_cost, tax_code, line_total)`
- Posting through `app.post_purchase(purchase_id)` creates `inventory_movements` of type `purchase_receipt` and updates the moving-average cost

### purchase_attachments (supplier invoice copies)
`purchase_attachments(id, business_id, purchase_id, path unique, file_name, mime_type, size_bytes, uploaded_by, created_at)`. PDF/JPEG/PNG/WebP up to 5 MB, at most 10 per purchase. Files are kept in Storage at `<business>/purchases/<purchase>/<file>`. Reading and writing need `purchase.receive` or `purchase.write`. Rows are added and removed only through `add_purchase_attachment` and `delete_purchase_attachment`, and removal is allowed only while the purchase is a draft.

### purchase_returns / purchase_return_items
The same pattern as purchases, with movement type `supplier_return`.

### supplier_payments
`id, business_id, supplier_id, purchase_id null, amount, method, reference, paid_at`
Supplier balance = Σ posted purchases − Σ returns − Σ payments, from the view `v_supplier_balances`.

## 7. Inventory

See [INVENTORY_RECONCILIATION.md](INVENTORY_RECONCILIATION.md) for the rules.

### inventory_movements (append-only ledger)
| column | notes |
|---|---|
| id, business_id, branch_id | |
| product_id, variant_id | |
| movement_type | `opening, purchase_receipt, sale, customer_return, supplier_return, transfer_out, transfer_in, adjustment_add, adjustment_remove, damaged, reservation, reservation_release` |
| quantity | signed. CHECK on sign by type |
| unit_cost | cost at the time of movement |
| ref_table, ref_id, ref_line_id | the source document |
| reason | text |
| user_id, device_id | |
| device_created_at, server_received_at | |
| idempotency_key | `unique(business_id, idempotency_key, ref_line_id)` prevents double deduction |

Triggers: **block UPDATE/DELETE**, and an `AFTER INSERT` trigger updates `stock_balances`.
Indexes: `(business_id, product_id, variant_id, branch_id, server_received_at)`, `(business_id, ref_table, ref_id)`.

### stock_balances (derived cache)
`business_id, branch_id, product_id, variant_id, on_hand numeric(14,3), reserved numeric(14,3), avg_cost numeric(14,4), last_movement_at, version bigint`
- PK `(business_id, branch_id, product_id, coalesce(variant_id, zero-uuid))`, implemented as a unique index on an expression
- **Never written directly by clients.** It is maintained only by the trigger, and can be rebuilt with `app.rebuild_stock_balances(business_id)`

### stock_transfers / stock_transfer_items
`stock_transfers(id, business_id, from_branch_id, to_branch_id, number, status ('draft','in_transit','received','cancelled'), sent_at, received_at)`

### stock_adjustments / stock_adjustment_items
`stock_adjustments(id, business_id, branch_id, number, reason_code, status ('draft','posted'), approved_by)`, plus items with `counted_qty`, `system_qty` and `difference`.

### stock_discrepancies
`id, business_id, branch_id, product_id, variant_id, detected_at, kind ('negative_after_sync','count_variance'), quantity, resolved_at, resolved_by, resolution_ref`

## 8. Subscriptions and platform

### subscription_plans
`id, code, name, default_price numeric(14,3), default_duration_days, max_users, max_branches, max_devices, features jsonb, is_active`
These are templates only. Prices are not binding.

### subscriptions
`id, business_id, plan_id null, status ('trial','active','expiring','expired','suspended'), price numeric(14,3) (custom per business), currency, starts_at, ends_at, grace_days, max_users, max_branches, max_devices, features jsonb, notes, created_by`
- One **current** subscription per business, enforced by a partial unique index on `(business_id) where is_current`
- `subscription_events(id, subscription_id, business_id, event ('created','activated','renewed','extended','suspended','reactivated','expired'), old_ends_at, new_ends_at, amount, payment_reference, actor_id, at)`. This is the subscription history

### Effective entitlement
`app.business_entitlement(business_id)` returns `{access: 'full'|'read_only'|'none', features, limits}`, computed from the business status, the subscription status and `ends_at + grace_days`. Every write RLS policy and RPC calls it.

## 9. Audit, sync and notifications

### audit.audit_logs
`id bigserial, business_id null, actor_id, actor_role, action, entity, entity_id, before jsonb, after jsonb (with sensitive fields stripped), ip inet, user_agent, at`
- Insert-only. Owners read their own business's entries, platform admins read all.

### sync_events
`id, business_id, device_id, batch_id, idempotency_key, entity, entity_id, outcome ('applied','duplicate','conflict','rejected'), detail jsonb, received_at`

### notification_logs
`id, business_id, channel ('in_app','email','sms','whatsapp'), template, recipient, status, payload_ref, sent_at, error`

## 10. Transaction boundaries

| Operation | Function | Atomic unit |
|---|---|---|
| Offline/online sale ingest | `app.sync_ingest(batch jsonb)` | Per sale: header, items, payments, movements, sequence check, sync_event. A batch is processed sale by sale, so one bad sale does not block the others |
| Proforma conversion | `app.convert_proforma` | Lock proforma, create sale, link, set status |
| Purchase posting | `app.post_purchase` | Lock purchase, movements, avg cost, PO received quantities |
| Transfer send / receive | `app.send_transfer` / `app.receive_transfer` | Movements for each side |
| Stock adjustment post | `app.post_adjustment` | Movements |
| Return / refund | `app.create_return` | Credit note, items, refund payment, optional restock movements |
| Subscription change | `app.admin_set_subscription` | Subscription, event, audit |

All of them are `SECURITY DEFINER`, set a fixed `search_path`, check membership, permission and entitlement first, and are granted only to `authenticated`.

## 11. Seed data (development)

- 2 businesses (`Muscat Mobiles`, `Sohar Grocery`) with 2 branches each, users for every role, ~200 products (with variants, bilingual names), sample purchases and sales. This gives tenant-isolation tests real data.
- One platform admin (local only).

### Returns (migration 24)
`sales.is_return`: a credit note for part of an invoice (`return_sale`); several per invoice, while a void (`void_sale`) stays one per invoice and is refused after a return (`invoice_has_returns`). A return's `balance_due` (negative) is credit applied to its invoice: `app.sale_collected` counts it on the invoice and treats the return itself as settled, so customer balances, statements and open invoices stay consistent. Returned quantities restock as `customer_return`; damaged ones are written off with a `damaged` movement (`ref_table = 'sales_writeoff'`). `returnable_lines(sale)` lists what can still be returned. Permissions: `sale.return`, plus `sale.refund` when money is paid back.

### Quick add (migration 25)
`quick_add_product` creates a product (pcs, standard VAT, price incl. VAT, code from the name, optional barcode) for anyone with `product.quick_add` or `product.write`; audited as `product.quick_added`.

## Supplier payment vouchers (migration 30)
- `supplier_payments.number` (not null, unique per business): series `supplier_payment`, template `PV-{YYYY}-{SEQ:5}`, given by a before-insert trigger (also for bills paid at once). Existing payments were numbered in date order.
- `supplier_payment_voucher(p_payment)` → the voucher (supplier, amount, method, reference, bill, current balance), or null without `purchase.write`.
- `supplier_statement` shows the PV number on payment rows.

## Proforma one-off lines and sales screen buttons (migration 31)
- `proforma_items.custom` (boolean); `product_id` and `sku` are null on a one-off line (check: custom = product_id is null).
- `save_proforma` accepts `{custom: true, name_en, quantity, unit_price, discount?, tax_code?, price_includes_vat?}` lines beside catalog lines. Any price may be typed; a discount needs `sale.discount`. `create_sale` takes products only, so one-off lines are turned into items before conversion.
- `settings.pos_favourites`: up to 24 `{sku, label}` (label up to 24 characters), editable with `settings.print` or `business.settings`.

## Address at registration and activation (migration 33)
- `register_business` accepts `subdomain` (same rules as `set_business_subdomain`: `invalid_subdomain`, `subdomain_reserved`, `subdomain_taken`). It is optional in the database so older clients still register; the app requires it.
- `subdomain_free(p_subdomain)` → `ok | invalid | reserved | taken`, for a signed-in user before the business exists.
- `admin_activate_business(p_business, p_days = 365, p_price = 0)` (platform admin): a new current subscription on the `standard` plan, status `active`, grace 7 days; the business becomes `active`. An active subscription is renewed from its end date. User, branch and device limits keep the larger of the plan's and the previous subscription's. Events `activated` / `renewed`; audited as `business.activated`.

## Home-screen icon (migration 34)
- `settings.app_icon_path`: a square PNG made from the logo by the app (`<business>/branding/icon-*.png`, public like the logo). Set with `business.settings`, same folder check as `logo_path`.
- `business_by_subdomain` also returns `icon_path`. The Worker uses it on `<shop>.pocketacc.app` to serve a manifest with the business name and icon, `/app-icon.png`, and the iPhone `apple-touch-icon` tag. The public Supabase address and publishable key reach the Worker as `public-config.json` in the build.

## SaaS administration (migration 35)
- `app.subscription_state(status, ends_at, grace_days)` → `trial | active | grace | expired | none`. `grace` is past the end date but within the grace days, when the business can still write. Entitlement itself is unchanged: `app.business_can_write` turns a business read-only after its end date plus grace days.
- `admin_business_overview()` (platform admin; other users get no rows): one row per business with its current plan, subscription status and state, price, start and end dates, grace days, user / branch / device limits, how many of each are used (users count pending invitations, as for the user limit), and the last sale, daily total or purchase.
- `admin_set_limits(p_business, p_max_users 1–500, p_max_branches 1–100, p_max_devices 1–500)` on the current subscription. Errors `invalid_limits`, `needs_subscription`. Audited.
- `admin_extend_trial(p_business, p_days 1–365)` → the new end date, counted from the trial's end (or now, if it already ended). Only for a current trial (`not_on_trial`). Event `extended`.
- `admin_create_business(p)` → `{id, token}`: the platform admin registers a business for a customer (`name_en`, `owner_name`, `mobile`, `email`, optional `cr_number`, `vat_number`, `subdomain`, `edition`, `business_type`). It starts on a trial with branch B01 and the country defaults; `registration_source = 'admin'`. The admin is not a member. An owner invitation for `email` (30 days) is created; the token is returned once, for the link `/invite?token=…`. Same errors as registration.
- `my_subscription(p_business)` → `{plan, status, state, ends_at, grace_days, read_only_at}`, for the business's members only (null for anyone else).

## Function privileges (migration 36)
- Every function in `app` has `execute` revoked from PUBLIC and anon. A per-schema `alter default privileges … revoke` has no effect, so this is done per function. RLS policies and column defaults call helpers that keep an explicit grant to `authenticated`. Trigger functions and helpers called inside security definer RPCs run as the owner and need no grant.
- Rule for new migrations: every new function revokes execute from public (and anon) and grants only what is needed. `security-invariants.test.ts` fails otherwise.

## Simple accounts reads (migration 37)
- `grant select on daily_sales, expense_categories to authenticated`. The screens read them directly; their RLS policies (from migration 27) decide which rows are returned.

## Bill suppliers and VAT numbers (migration 38)
- `suppliers.is_system`: one built-in "Paid directly" supplier per business (unique partial index) for costs recorded without one. It is left out of the supplier-name uniqueness, users cannot change it (update policy), and the app does not list it.
- `save_bill`: with no `supplier_id` and no `supplier_name`, the bill must be paid now (`supplier_needed_unpaid`) and carry no VAT (`supplier_needed_vat`). It goes to the built-in supplier.
- `save_bill`: VAT above zero needs the supplier's VAT number. `supplier_vat_number` (spaces removed, upper case) is saved on a supplier that has none and never overwrites one. Errors: `supplier_vat_number_required`, `invalid_vat_number`.
- `app.is_valid_vat_number(text)`: 5–20 letters and digits, and Omani numbers (`OM…`) must be `OM` plus 10 digits. `suppliers.vat_number` is checked with it for new and changed rows (constraint `supplier_vat_number_format`, `not valid` so older rows stay as they are).

## Device limit (migration 39)
- `app.device_limit(business)`: the current subscription's `max_devices`.
- `register_device` locks the business row, counts active devices and refuses with `device_limit_reached` (detail `used/limit`) once the limit is reached. A revoked device frees its place. Lowering the limit never revokes a device.
- `my_subscription` also returns `max_devices` and `devices_used`.

## Restaurant edition (migration 40)
- `businesses.edition` also accepts `restaurant` (`admin_set_edition`, `admin_create_business`).
- Menu options: `modifier_groups` (name, `min_select`..`max_select`), `modifier_options` (name, `price_delta` ≥ 0), `product_modifier_groups` (which groups a product offers, in order). Written only through `save_modifier_group(p)` (the full option list: options left out are deactivated, never deleted) and `set_product_modifier_groups(business, product, groups[])`; both need `product.write`.
- Kitchen: `kitchen_stations` (unique active name), `categories.kitchen_station_id` (a category's items print there; none = no kitchen ticket), `kitchen_printers` (host, port, paper width, copies per station and branch). Written through `save_kitchen_station(p)` with `settings.print` or `business.settings`.
- `sales.order_type` (`takeaway`, `dine_in`, `car`), `order_number` (≤ 12, set by the till), `order_ref` (≤ 60: car or customer details). `sale_items.modifiers` (snapshot: id, names, price) and `note` (≤ 140, for the kitchen).
- `resolve_sale_lines`: a line's `modifiers` (option ids) must be active options of the product's groups, and each group's count must be within its range (`invalid_modifiers`, `modifiers_out_of_range`). Offline sales accept options changed since. The option prices are added to the catalog price on the server, so a client price below it needs `sale.discount`. The option names are appended to the line name, so receipts, invoices and returns show them without changes.
- All five tables: RLS, members read, no direct writes.

## Stock movement links (migration 41)
- `item_movements` also returns the invoice or credit note number for sale movements (`ref_table = 'sales'`), `ref_parent_id` (the purchase a supplier return belongs to) and `user_name` (who made the movement). The app links each reference to its sale or purchase page.

## Own invoice layout (migration 42)
- `businesses.settings.invoice_layout`: null (the design's own layout) or `{header, logo, text, seller, columns, blocks}`. `header` is `split`, `centered` or `stacked`; `logo` and `text` are `s`, `m` or `l`; `seller` has the booleans `legal_name`, `address`, `mobile`, `cr`; `columns` has `no`, `sku`, `unit_price`, `discount`, `net`, `vat`; `blocks` holds at most 8 items in print order: `terms`, `footer` and `signature` at most once each, and up to 4 `text` blocks (`title_en`/`title_ar` ≤ 60, `body_en`/`body_ar` ≤ 600).
- `app.valid_invoice_layout(jsonb)` checks exactly these keys and values; `update_business_settings` (permission `settings.print` or `business.settings`) refuses anything else with `invalid_setting`. `public_document` passes the layout, so the public copy of an invoice prints the same way.
- Tax invoices always print the unit price, net and VAT columns, whatever the layout says (enforced when printing).

## Sale line columns (migration 43)
- `sale_items` is granted column by column so `unit_cost_snapshot` stays hidden. Migration 40 added `modifiers` and `note` without granting them, which made every read of sale lines fail ("permission denied") until this grant. `sale-item-columns.test.ts` reads exactly the columns the app uses, as a cashier and as an owner. **Any new column on `sale_items`, `products`, `product_variants` or `stock_balances` needs its own `grant select (...)`.**
