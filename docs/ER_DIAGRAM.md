# ER Diagrams

> Status: **Phase 1 – draft for review.** The column details are in [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md). Only key columns are shown here. Every tenant table also carries `business_id`.

## 1. Tenancy, identity and subscriptions

```mermaid
erDiagram
  businesses ||--o{ branches : has
  businesses ||--o{ business_members : has
  profiles ||--o{ business_members : "is member"
  roles ||--o{ business_members : assigned
  roles ||--o{ role_permissions : grants
  permissions ||--o{ role_permissions : in
  businesses ||--o{ roles : "custom roles"
  businesses ||--o{ invitations : sends
  businesses ||--o{ device_registrations : registers
  branches ||--o{ device_registrations : at
  businesses ||--o{ subscriptions : has
  subscription_plans ||--o{ subscriptions : template
  subscriptions ||--o{ subscription_events : history
  businesses ||--o{ tax_configurations : configures
  businesses ||--o{ document_sequences : numbers
  businesses ||--o{ audit_logs : logs

  businesses {
    uuid id PK
    text name_en
    text cr_number
    text vat_number
    enum status
  }
  branches {
    uuid id PK
    uuid business_id FK
    text code
  }
  profiles {
    uuid id PK
    text full_name
    bool is_platform_admin
  }
  business_members {
    uuid id PK
    uuid business_id FK
    uuid user_id FK
    uuid role_id FK
    text status
  }
  roles {
    uuid id PK
    uuid business_id FK
    text code
  }
  permissions {
    text code PK
  }
  role_permissions {
    uuid role_id FK
    text permission_code FK
  }
  invitations {
    uuid id PK
    text email
    text token_hash
    timestamptz expires_at
  }
  device_registrations {
    uuid id PK
    text device_code
    text status
  }
  subscriptions {
    uuid id PK
    numeric price
    timestamptz ends_at
    text status
  }
  subscription_plans {
    uuid id PK
    text code
  }
  subscription_events {
    uuid id PK
    text event
  }
  tax_configurations {
    uuid id PK
    text code
    numeric rate
  }
  document_sequences {
    uuid id PK
    text doc_type
    bigint next_value
  }
  audit_logs {
    bigint id PK
    text action
  }
```

## 2. Catalog

```mermaid
erDiagram
  businesses ||--o{ products : owns
  categories ||--o{ categories : parent
  categories ||--o{ products : groups
  brands ||--o{ products : brands
  units ||--o{ products : measures
  products ||--o{ product_variants : has
  products ||--o{ product_barcodes : identified
  product_variants ||--o{ product_barcodes : identified
  products ||--o{ product_price_history : history

  products {
    uuid id PK
    text sku
    text barcode
    numeric selling_price
    text tax_config_code
    bool has_variants
  }
  product_variants {
    uuid id PK
    uuid product_id FK
    text sku
    numeric selling_price
  }
  product_barcodes {
    text barcode PK
    uuid product_id FK
    uuid variant_id FK
  }
  categories {
    uuid id PK
    uuid parent_id FK
  }
  brands {
    uuid id PK
  }
  units {
    uuid id PK
    text code
  }
  product_price_history {
    uuid id PK
    text field
  }
```

## 3. Sales

```mermaid
erDiagram
  branches ||--o{ sales : at
  device_registrations ||--o{ sales : created_on
  profiles ||--o{ sales : cashier
  customers ||--o{ sales : buys
  sales ||--|{ sale_items : contains
  sales ||--o{ payments : paid_by
  sales ||--o{ sales : "credit note of"
  sales ||--o| sale_returns : "return info"
  proformas ||--|{ proforma_items : contains
  proformas ||--o| sales : "converted to"
  sales ||--o{ invoice_links : shared_via
  cash_sessions ||--o{ payments : collects
  products ||--o{ sale_items : sold

  sales {
    uuid id PK
    uuid idempotency_key UK
    text invoice_number UK
    enum doc_type
    uuid original_sale_id FK
    uuid proforma_id FK
    numeric grand_total
  }
  sale_items {
    uuid id PK
    uuid sale_id FK
    numeric quantity
    numeric line_total
  }
  payments {
    uuid id PK
    uuid sale_id FK
    text method
    numeric amount
  }
  customers {
    uuid id PK
    text mobile
    text vat_number
  }
  proformas {
    uuid id PK
    text status
    uuid converted_sale_id UK
  }
  proforma_items {
    uuid id PK
  }
  sale_returns {
    uuid id PK
    uuid credit_note_id FK
    uuid original_sale_id FK
  }
  invoice_links {
    uuid id PK
    text token_hash
    timestamptz expires_at
  }
  cash_sessions {
    uuid id PK
    numeric opening_float
  }
```

## 4. Purchasing

```mermaid
erDiagram
  suppliers ||--o{ purchase_orders : receives
  purchase_orders ||--|{ purchase_order_items : contains
  suppliers ||--o{ purchases : invoices
  purchase_orders ||--o{ purchases : "fulfilled by"
  purchases ||--|{ purchase_items : contains
  purchase_order_items ||--o{ purchase_items : "received as"
  suppliers ||--o{ purchase_returns : "returned to"
  purchase_returns ||--|{ purchase_return_items : contains
  suppliers ||--o{ supplier_payments : paid

  suppliers {
    uuid id PK
    text name
    text vat_number
  }
  purchase_orders {
    uuid id PK
    text number
    text status
  }
  purchase_order_items {
    uuid id PK
    numeric qty_ordered
    numeric qty_received
  }
  purchases {
    uuid id PK
    text supplier_invoice_no
    text status
  }
  purchase_items {
    uuid id PK
    numeric quantity
    numeric unit_cost
  }
  purchase_returns {
    uuid id PK
  }
  purchase_return_items {
    uuid id PK
  }
  supplier_payments {
    uuid id PK
    numeric amount
  }
```

## 5. Inventory and sync

```mermaid
erDiagram
  products ||--o{ inventory_movements : moves
  branches ||--o{ inventory_movements : at
  products ||--o{ stock_balances : balance
  branches ||--o{ stock_balances : at
  stock_transfers ||--|{ stock_transfer_items : contains
  stock_adjustments ||--|{ stock_adjustment_items : contains
  inventory_movements }o--|| sales : "ref (sale)"
  inventory_movements }o--|| purchases : "ref (purchase)"
  inventory_movements }o--|| stock_transfers : "ref (transfer)"
  inventory_movements }o--|| stock_adjustments : "ref (adjustment)"
  products ||--o{ stock_discrepancies : flagged
  device_registrations ||--o{ sync_events : reports

  inventory_movements {
    uuid id PK
    text movement_type
    numeric quantity
    text ref_table
    uuid ref_id
    uuid idempotency_key
  }
  stock_balances {
    uuid product_id PK
    uuid branch_id PK
    numeric on_hand
    numeric avg_cost
  }
  stock_transfers {
    uuid id PK
    uuid from_branch_id FK
    uuid to_branch_id FK
  }
  stock_transfer_items {
    uuid id PK
  }
  stock_adjustments {
    uuid id PK
    text reason_code
  }
  stock_adjustment_items {
    uuid id PK
    numeric difference
  }
  stock_discrepancies {
    uuid id PK
    text kind
  }
  sync_events {
    uuid id PK
    text outcome
  }
```

`inventory_movements.ref_*` is a polymorphic reference (no FK). Integrity comes from the fact that only the posting functions insert movements.
