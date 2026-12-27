# Changelog

## [Unreleased]
### Added
- Restaurant edition (quick service, migration 40). The admin page now chooses between Full, Simple accounts and Restaurant. A restaurant's till shows Takeaway / Dine-in / Car (with car details), menu categories as tabs and products as large buttons. Items with menu options (for example Size: Regular / Large +0.500, Extras up to 2) open an options window with a kitchen note; the server adds the option prices and puts the options in the item name, so receipts and returns show them. Each paid order gets an order number (1, 2, 3 … each day; a second till's numbers start with B), shown large after payment and on the receipt. Products › Menu options manages the option groups and which products offer them; Settings › Kitchen stations sets which categories print where and each station's printer address (ticket printing comes with the print helper).
- Launch (Phase 9): a user guide at pocketacc.app/guide, opened from a new **Help** link in the app and linked from the website footer. Uptime monitoring every 30 minutes (website, guide, app, security headers, database health, certificate expiry); a failure emails the owner (docs/MONITORING.md). Definition of Done checklist with evidence and the owner's remaining launch items (docs/LAUNCH_CHECKLIST.md).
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

- Appearance and import template:
  - Arabic typography: Noto Sans Arabic (variable, all weights), slightly larger Arabic text sizes and line heights.
  - Colour themes (7 accents) and light / dark / system mode, saved per device. Receipts and labels always print light.
  - Self-explaining CSV/XLSX import template (required columns marked, example rows ignored on import) and a column guide on the import page.

- Phase 4 POS and sales (online):
  - Database: customers, cash drawer sessions (one open per user and branch, expected cash and variance on close), sales and credit notes (immutable; a void is a full credit note that refunds by the same method and restocks at the sale-time cost), sale lines with a cost snapshot hidden from API users, split payments (cash with tendered/change, card, bank transfer), credit sales that require a customer, proformas (edit while draft/sent, convert once), whitelisted receipt / drawer settings, sales summary report.
  - Tax engine: `app.price_cart` on the server and `domain/pricing.ts` in the browser run the same fixture file, so preview and invoice agree to the baisa. The server re-prices every cart and rejects a client total that differs.
  - Permissions: price changes and discounts need `sale.discount` (a cashier may convert a proforma at its approved prices); voids need `sale.void` and are allowed on the day of sale only; cashiers see only their own sales.
  - Web: POS screen (scan or search, quantities, discounts, customer quick-add, payment dialog with quick cash amounts, change and credit warnings), cash drawer page and history, sales history with daily summary, sale detail with reprint and void, proformas list/editor with print and "convert at POS", customers with balances, settings (business profile, receipts, document numbering with live preview). Bilingual receipts (80 mm / 58 mm) and A4 invoices; A4 can be saved as PDF from the print dialog.
  - Tests: 34 new database tests (107 total), 43 new web tests (91 total), POS flow test with mocked services, domain coverage gate (≥ 95% statements) in CI.

- Owner overview (lite dashboard for phones):
  - Database: `owner_dashboard` RPC (members with `report.sales` or `sale.view_all`; respects branch access; never returns costs): the day's net sales, invoices, average sale, VAT, discounts, comparison with the day before, payment methods, last 7 days, open and closed cash drawers with expected cash and differences, low stock (if the member may see products), customer credit with top debtors, and voided sales.
  - Web: `/overview` page, mobile-first, refreshes every minute, previous/next day, branch filter, 7-day bar chart (tap a bar to open that day). Prominent link on the dashboard, nav entry and an "Overview" app shortcut for the installed app. English and Arabic.
  - Tests: 6 new database tests (113 total), 6 new web tests (97 total).

- Branding, A4 designs and open-price items:
  - Business logo (Settings → Logo and document design) printed on A4 documents and, optionally, on 80/58 mm receipts. The only PocketAcc mark left on printed documents is a small "Powered by PocketAcc" line at the end.
  - Three A4 designs (Classic, Modern, Minimal) with a brand colour and English/Arabic terms, applied to invoices, credit notes and proformas, with a live preview. Branding uploads need `business.settings`.
  - Open-price items ("Enter the price at each sale") for services, repairs and recharge cards: the POS and proforma editor ask for the amount when the item is added; a cashier may enter it without discount rights; the server requires a price above zero.
  - POS: explicit "Sell on credit (pay later)" button and a "Choose customer" link in the payment dialog; the customer can now be chosen or changed when converting a proforma (previously credit was impossible for a proforma without a customer).
  - Tests: 8 new database tests (121 total), 7 new web tests (104 total).

- Invoice QR, PDF sharing, sales invoice window:
  - Every sale has an unguessable QR token. The QR on receipts and A4 documents opens a public, read-only copy (`/i/<token>`) with a validity badge (voided documents show their credit note). No costs, staff, payment references or customer email are exposed, and the customer mobile is masked. Businesses can switch it off, which also stops old links.
  - "Share PDF (A4)" on every printed document (sales, credit notes, proformas, public copy): share sheet on phones (WhatsApp, email), download elsewhere.
  - POS: the "Sale completed" window closes when printing finishes and the next sale starts; optional "Print automatically after each sale" per device.
  - New sales invoice window (`/invoice/new`) for office and warehouse staff: customer, lines, payment terms (credit / cash / card / bank transfer, part payment), notes; opens the saved invoice for printing or sharing.
  - Tests: 6 new database tests (127 total), 4 new web tests (108 total).

- Staff management and screen lock:
  - Staff page (`/team`, needs `user.manage`): invite by email with a role and branch access (link to copy or send by WhatsApp), change role and branches, suspend / re-activate, cancel open invitations. Roles above your own are never offered.
  - Every business now has 5 users (active staff + open invitations); re-activating a member also needs a free place. The Super Admin can change the limit per business from the admin page.
  - Screen lock per user and device: 4–6 digit passcode (salted PBKDF2 hash, kept on the device), lock after 1–60 minutes without use, "Lock now" button, survives a page reload, sign-out after 5 wrong tries.
  - Tests: 8 new database tests (135 total), 3 new web tests (111 total).

- SKU from the name and supplier invoice copies:
  - SKU is now optional (products, variants and import). A blank SKU is made from the English name ("USB-C cable 1 m" → `USB-C-CABLE-1-M`, then `-2`, `-3` … if taken; names without Latin letters get `ITEM`). A variant gets its product code plus the variant name.
  - Purchases: attach the supplier invoice (PDF, JPG, PNG or WebP, up to 5 MB, max 10 files) as proof of purchase. Only purchasing staff can see or add copies; they can be removed while the purchase is a draft and are kept once it is posted. Storage now accepts PDFs and files up to 5 MB.
  - Tests: 9 new database tests (144 total), 1 new web test (112 total).

- Customer credit payments (Phase 6a):
  - Customer account page (`/customers/<id>`, opened from the customer list or a credit invoice): balance, unpaid invoices, payments received and the account history with a running balance.
  - "Receive payment": cash (with change), card or bank transfer. It pays the oldest unpaid invoices first and cannot be more than the customer owes. Retrying is safe. It prints a bilingual payment receipt (`RCV-YYYY-NNNNN`, its own number series) on roll paper or A4.
  - Cash payments go into the open cash drawer and count towards its expected cash. The owner overview and sales summary show only what is still owed.
  - Users with `sale.void` can void a payment receipt (with a reason). The balance comes back and cash leaves the drawer. An invoice with later payments can be voided only after those payments are voided.
  - The invoice page shows "Paid later" and "Still owed". Printed invoices are unchanged.
  - Tests: 6 new database tests (150 total), 3 new web tests (115 total).

- Statements and chosen invoices (Phase 6b):
  - "Receive payment" can be locked to chosen invoices: tick the invoices and change an amount for a part payment. The amounts must add up and none can be more than is still owed. The default is still oldest first.
  - Payment receipts print on 80 mm, 58 mm or A4, and can be shared as a PDF.
  - Statement of account for customers (on their account page) and suppliers (Suppliers → Statement). Choose a period from one date to another; the statement shows an opening balance, every entry with a running balance, and a closing balance. Print it or share it as a bilingual A4 PDF.
  - Branding: the app header shows only the shop's own logo and name. "Powered by PocketAcc" is in the page footer and on printed documents.
  - Tests: 3 new database tests (153 total), 4 new web tests (123 total).

- Phase 5 offline selling:
  - Each browser or phone used as a till registers itself as a device (D01, D02 …) the first time the POS opens online. It reserves 50 invoice numbers from the business's normal series and tops them up while online, so offline sales get real, unique invoice numbers.
  - The POS keeps working without a connection: products, barcodes, prices and customers come from a copy on the device (refreshed every 10 minutes while online). A completed sale is saved on the device together with its invoice number in one step, and the receipt prints (80 mm, 58 mm or A4) at once. Cash offline does not need an open drawer.
  - If the connection drops during payment, the sale is saved on the device with the same id and idempotency key, so it can never be recorded twice.
  - Sales sync automatically when the connection returns (also on focus and every 30 seconds), with increasing waits after failures. A sale the server refuses is kept and marked "Needs attention"; nothing unsynced is ever deleted. Sales by another cashier on the same device sync when that cashier signs in.
  - Server: an offline sale keeps the device's price and time. A price that differs from the catalog, a different total, or a device clock that is ahead (server time used) is flagged, not refused. Inactive products and stock levels never block an offline sale. A device sells only for the branch it was registered at.
  - Offline selling is allowed for 7 days after the device was last online. A device revoked by the owner can no longer sell offline or send sales.
  - The app opens offline after a reload: the signed-in session, business, permissions, branches, taxes and business details are kept on the device (removed on sign-out; unsynced sales are kept).
  - Sync center (Sales → Sync center, and a header badge when offline or when sales are waiting): offline sales with their status, retry, export of unsynced sales (JSON), the device's numbers left and offline time left, catalog update, and for owners the list of registered devices with revoke.
  - Tests: 5 new database tests (158 total), 16 new web tests (139 total).

- Website, domain and business addresses:
  - pocketacc.app is now the marketing website (English and Arabic). The app is at app.pocketacc.app; invoice and QR links use inv.pocketacc.app. Hosting moved to Cloudflare (GitHub Pages keeps working).
  - Each business can choose its own address, e.g. bliss.pocketacc.app (Settings → Your shop address). The sign-in page there shows the shop's logo and name and opens that business directly after sign-in. Names are 3–30 letters, numbers or dashes, unique, and PocketAcc's own names (app, inv, www, admin …) are reserved. The address gives no access by itself: data is still protected per business.
  - Tests: 4 new database tests (162 total), 7 new web tests (146 total).
- Business addresses are permanent (migration 23):
  - Once a business has its own address, app.pocketacc.app no longer opens it: signing in there moves to the business's address.
  - The owner chooses the address once (Settings asks to confirm); after that only the platform admin can change it (Admin → Change address).
  - When the admin changes it, every device on the old address first sends its offline sales, then signs out and moves to the new address. The old name forwards to the new one and is never given to another business. Devices check for a change when the app regains focus and every 5 minutes.
  - A business's address shows a "not your business" message to anyone signed in who does not belong to it.
  - Tests: database tests updated (162 total), 13 new web tests (159 total).
- Returns and refunds (migration 24): a sale's page has **Return items**. Choose how many of each item come back; damaged items can be kept out of stock. The value first reduces what the customer still owes on that invoice, and the rest is refunded by cash, card or bank transfer. Each return is a numbered credit note that prints like an invoice. Returning an invoice in several steps adds up exactly to the invoice. Managers and owners can return and refund; cashiers cannot. A partly returned invoice can no longer be voided.
- Quick add on the sales screen (migration 25): when a scanned or typed item is not found, staff who sell can create it with a name, price and barcode and sell it at once. Its code is made from the name; cost, category and stock can be added later in Products. New permission `product.quick_add` (owner, manager and cashier by default). Every quick add is in the audit log.
- "Contact PocketAcc" messages now give hello@pocketacc.app as an email link.
- Tests: 8 new database tests (170 total), 2 new web tests (161 total).
- Reports (migration 26), new **Reports** menu: daily and monthly sales, sales by cashier, sales and profit by product and by category, payments by method (refunds included), purchases by supplier, a purchase register for auditors (date, supplier, VAT number, supplier invoice, net, VAT, total) and a VAT summary (VAT on sales by rate, VAT on purchases, payable or refundable). Any period up to a year, any branch. Export CSV or print / save as PDF. Sales reports need report.sales; purchases, VAT, cost and profit need report.financial.
  - Tests: 6 new database tests (176 total), 5 new web tests (166 total). All reports reconcile against each other on the same data.
- Simple accounts, database part (migration 27): bills and expenses by category (supplier by name, paid now or on credit, void), typed daily sales totals per branch and day, and reports that include them, plus profit and loss and expenses by category. The screens follow.
- Staff invitations (migration 28): the invitation link shows the business and role, and guides the person to create an account with the invited email or to sign in.
- Sales screen: a scanned barcode that is not found opens the quick add form at once, with the barcode filled in.
- **Arabic on documents** setting (migration 29, Settings › Receipts, owner): off by default. Off: receipts, invoices, statements, payment receipts and the public invoice page are English only, and the Arabic name fields are hidden. On: Arabic prints beside English as before.
- Supplier payment vouchers (migration 30): every payment to a supplier gets a number (PV-2026-00001, also bills paid at once; earlier payments were numbered in date order). Print or share the voucher (80 mm, 58 mm or A4) right after recording a payment, or from the supplier statement. It shows the supplier, amount, method, reference, the bill paid, what is still owed, and signature lines.
- Proformas: one-off lines (migration 31) for a service or an item not in the catalog: description, quantity, price and VAT, with no stock effect. When the proforma is converted, each one-off line is first turned into an item (quick add with its name and price) or matched to an existing item, then sold at the proforma price.
- Sales screen shortcuts: F2 search, F4 pay, F6 customer, F9 clear sale. Quick buttons (Settings › Sales screen quick buttons, up to 24, owner or manager) add an item with one tap; Alt+1 to Alt+9 press the first nine.
- Several of one item at once: type the quantity and * before scanning (12* then scan adds 12). Works with search too (3*cable).
### Fixed
- Sales screen: the search results can be chosen with the arrow keys and Enter. The button is now called **Pay**. The payment window starts in the amount box, and Enter completes the sale (from a payment method button too). Before, the focus landed on the Cash button, so Enter did nothing useful.
- Discounts can be typed as a percent or in OMR: the **%** / **OMR** button beside each line discount and the invoice discount switches between them. Percent is the default; the last choice is remembered on the device. A percent follows quantity changes, and an invoice percent is taken after line discounts. The server still receives OMR amounts, and proforma discounts load as amounts.
- Simple accounts screens. The platform admin switches a business between **Full** and **Simple accounts** on the admin page. A Simple accounts business sees Daily sales, Bills, Suppliers, Reports, Staff and Settings, with no POS, products or stock. **Daily sales**: type each day's totals by cash, card, bank transfer and credit (plus the VAT inside them when VAT registered); pick a day from the list to correct it, and set every amount to 0 to remove it. **Bills** (in both editions): record rent, salaries, utilities or goods bills with a category, VAT and "paid now". A new payee becomes a supplier, an unpaid bill adds to what the supplier is owed, and a bill entered by mistake can be voided with a reason. Businesses can add their own categories. **Reports** gain Profit and loss and Expenses by category; Simple accounts open on Profit and loss and hide the cashier and item reports. Bills no longer appear in the Purchases list.
- Registration asks for the business address (`name.pocketacc.app`), suggested from the business name and checked as you type. It cannot be changed later except by PocketAcc. Admin page: **Activate** gives an approved business a free subscription (365 days by default; **Renew** adds days to an active one), so it no longer stays on the 14-day trial. Until now approval only started a trial, which would have made the business read-only after 14 days. After approving or activating, an **Email the owner** link opens a ready-written email with the sign-in address. Needs migration 33.
- Each business's own address (`name.pocketacc.app`) now installs on phones with the business's logo and name instead of PocketAcc's. The icon is made from the logo when it is uploaded (a white square with the logo centred); for a logo uploaded earlier, Settings › Document design has **Make icon from logo**. `app.pocketacc.app` keeps the PocketAcc icon. Account emails (confirm sign-up, reset password) now always link to app.pocketacc.app, never to the business address the form was opened on, and an expired or used link explains what to do. Needs migration 34.
- Business addresses are for their own team: on `name.pocketacc.app` the sign-in page no longer offers "Create an account" (it links to registering at app.pocketacc.app instead), and the sign-up and business registration pages there send people to app.pocketacc.app. Staff opening their invitation still create their account on the business address.
- Device limit (migration 39): a business registers only as many devices as its plan allows (trial 2, standard 6; the admin can change it under Limits). Past that, the POS and the invoice screen on a new device do not sell and explain how to free a place (revoke an unused device in the Sync Center) or ask PocketAcc for more. The Sync Center shows "Devices in use: X of Y". Devices already registered keep working when a limit is lowered.
- Offline stress test: two tills, 150 offline sales each of the same item (more than in stock), synced together with resends. Every sale lands once with its printed number, stock moves once per sale, negative stock is recorded as a discrepancy, and payments match the sales.
- Bills (migration 38): a cost paid on the spot with no VAT (salary, bank fee, petty cash) can be recorded without a supplier; it is listed as "Paid directly". A bill not paid now still needs a supplier, so what is owed is tracked, and so does a bill with VAT. VAT on a bill now needs the supplier's VAT number: asked once in the bill form, checked (Omani numbers are OM followed by 10 digits) and kept on the supplier. Bills that claim VAT for a supplier without a number are marked "VAT number missing". The supplier form checks the VAT number format too.
- Marketing site: its script moved to a file and the site now sends a full content security policy (no inline scripts, nothing third-party).
- Simple accounts (migration 37): the Daily sales screen said "You do not have permission to do this" and the bill form had no categories to choose. Both tables were readable under their row-level security policies, but signed-in users had never been granted SELECT on them. The bill form now explains what a category is. A new security check fails if a table with a read policy cannot actually be read.
- Security (Phase 8, docs/SECURITY_REVIEW.md): every response now carries security headers (no framing by other sites, HSTS, nosniff, referrer and permissions policies). Internal database functions can no longer be executed by every role (migration 36); a new test checks on every run that every table has row-level security, every definer function pins its search path, signed-out visitors reach only the four public functions, no table can be written directly, and no function is open to everyone. The production content security policy no longer allows the local development database. A weekly passive ZAP scan of the live sites.
- Simple accounts home: big buttons for today's sales (showing today's total once entered) and for adding a bill, the last 7 days marked entered or missing (tap a day to open it), this month's sales, bills and expenses, profit and amount owed to suppliers, and the latest bills. Daily sales has previous / next day arrows; the bill form asks for supplier, amount, category and payment first.
- Phones: a bottom bar with the four everyday screens (Simple accounts: home, daily sales, bills, reports; Full: home, till, sales, overview or stock) and a More button for the rest, business switching, appearance and sign out. Daily sales and bills show as cards instead of wide tables.
- SaaS administration (migration 35): the admin console shows each business's plan, end date, days left, users / branches / devices used against its limits, and last activity, with counts by state and a "Needs renewal" filter. The admin can extend a trial, change limits, and register a business for a customer, getting a one-time owner invitation link to copy or email. Owners see a warning on every screen in the last 14 days of their trial or subscription and during the grace days; read-only shows on every screen, not only the dashboard. A database test checks that a business past its grace days cannot write (bills, invitations) but can still read, and that renewal restores it.
- The sign-up confirmation link now opens business registration (or the invitation being accepted) instead of the sign-in page. Opened in another browser, it asks to sign in first and then continues there.
- Simple accounts: Settings hides the sales-screen buttons and the cash drawer option, and old links to the till, products, stock, purchases, customers or the overview go to the dashboard. A month-long reconciliation test checks typed sales, bills and supplier payments against daily sales, payments by method, VAT, purchases by supplier, the purchase register, expenses, profit and loss and supplier balances.
- Deploy workflow: can publish the Worker after the database migrations (see DEPLOYMENT.md, Automatic database migrations); skipped until the tokens are set.
- Product import (migration 32): a unit is found by its code or name (pcs, Piece, Bag), and a unit the business does not have yet is created instead of failing with "Unknown unit". Barcodes that Excel turned into 6.29E+12 (digits lost) get a clear message and a warning before import: upload the .xlsx file, or format the barcode column as Text.
- Product import: a file without a SKU column could not be started (SKUs are made from the names). A file whose column names are not recognised now says so instead of showing nothing. More column names are recognised (item, product, unit price, sale price, cost, bar code, …).
- Invoices and receipts always print amounts with 3 decimals and thousands separators (e.g. `1,250.500`). Before, some amounts printed as `14.5` or `2`.
- Printed documents, previews and shared PDFs stay white with dark text while the app is in dark mode.
- A4 printing no longer adds the browser header and footer (page title, web address, date, page numbers).
- "Share PDF" is now a compact share icon.
- Shared PDFs and printed A4 invoices no longer split an invoice line across two pages. Column headings repeat on each printed page.
- The public invoice page (QR link) asks search engines not to index or archive it.
- Stock quantities now refresh on every screen (products list, product page, movements, valuation, overview, POS search) right after a sale, void, purchase, purchase return or stock adjustment. Before, some screens showed the old quantity until the page was reloaded; the stock itself was always recorded correctly.
### Changed
- The screens and the marketing site are English only for now (the language switch is hidden). The Arabic translations stay complete so they can be turned back on.
- Phase 1 approved (2026-12-25). Supabase Free for launch, per-business configurable invoice numbering with device number blocks, country-aware tax defaults (VAT 5% as a setting), Arabic-Indic digits in the Arabic UI.
