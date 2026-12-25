# Inventory Ledger and Reconciliation

> Status: **Phase 1 – draft for review.** Not implemented.

## 1. Principles
- `inventory_movements` is the **single source of truth**. It is append-only: triggers reject UPDATE and DELETE.
- `stock_balances` is a **derived cache**, maintained by an `AFTER INSERT` trigger on movements, and can be rebuilt at any time with `app.rebuild_stock_balances(business_id)`.
- Corrections are **new movements** (adjustments, reversals), never edits.
- Every movement records product, variant, business, branch, type, signed quantity, unit cost, reference document and line, user, device, device time, server time and reason (spec §11).

## 2. Movement types and sign

| Type | Sign | Created by |
|---|:-:|---|
| opening | + | `post_opening_stock` (once per product/branch, or later as an adjustment) |
| purchase_receipt | + | `post_purchase` |
| supplier_return | − | `post_purchase_return` |
| sale | − | `sync_ingest` / `finalize_sale` |
| customer_return | + | `create_return` with `restock=true` |
| damaged | − | `post_adjustment` (reason: damaged) |
| adjustment_add / adjustment_remove | ± | `post_adjustment` / stock count |
| transfer_out / transfer_in | − / + | `send_transfer` / `receive_transfer` |
| reservation / reservation_release | affects `reserved`, not `on_hand` | proforma/PO workflows (optional) |

## 3. Balance update (trigger, sketch)

```sql
insert into stock_balances as sb (business_id, branch_id, product_id, variant_id, on_hand, avg_cost, last_movement_at, version)
values (new.business_id, new.branch_id, new.product_id, new.variant_id, new.quantity, coalesce(new.unit_cost,0), new.server_received_at, 1)
on conflict (business_id, branch_id, product_id, variant_key) do update
set on_hand = sb.on_hand + excluded.on_hand,
    avg_cost = case when new.movement_type in ('purchase_receipt','opening') and sb.on_hand + new.quantity > 0
                    then ((greatest(sb.on_hand,0) * sb.avg_cost) + (new.quantity * new.unit_cost)) / (greatest(sb.on_hand,0) + new.quantity)
                    else sb.avg_cost end,
    last_movement_at = greatest(sb.last_movement_at, excluded.last_movement_at),
    version = sb.version + 1;
```
The upsert's row-level lock serializes concurrent movements for the same item, so it is transaction-safe without application locks.

**Costing method:** a weighted moving average per branch. A negative on-hand is excluded from the average, so a later receipt is not distorted. COGS for a sale uses `avg_cost` at the moment of posting, stored in `sale_items.unit_cost_snapshot`.

## 4. Negative stock
- **Permitted** by default. Sales are never rejected for insufficient stock (spec §11, §13).
- Shown clearly as a red balance with a "negative" badge in product lists, the POS and reports.
- Each time a movement takes a balance from ≥ 0 to < 0, a `stock_discrepancies` row (`negative_after_sync`) is created. It stays open until a later movement brings the balance back to ≥ 0 (auto-resolved) or a manager resolves it with an adjustment.
- Per-business policy (`settings.negative_stock`): `allow` (default) · `warn` (the POS asks for confirmation) · `block_online_only`. Offline sales are always accepted.

## 5. Reconciliation after sync
1. Device sales arrive in any order. Each one adds a movement. Order does not affect the final `on_hand` (sums commute).
2. The **stock movement report** sorts by `server_received_at` and shows `device_created_at` alongside, so investigators can see the real sequence.
3. **Rebuild check** (nightly job): compare `stock_balances.on_hand` with `sum(inventory_movements.quantity)` per item. Any drift raises an alert. Drift should never happen, and the check proves it.
4. **Stock count workflow:** count sheet → `counted_qty` vs `system_qty` at count time → posting creates adjustment movements for the differences, with approval.

## 6. Reports
- Current stock by branch, with low-stock (`on_hand <= min_stock`) and negative-stock filters
- Stock movement history per product (ledger view)
- Stock valuation = Σ `on_hand × avg_cost` (positive balances only), per branch and total
- Discrepancy and investigation report: open negatives, count variances, adjustments by user/reason
- Dead stock (no movement in N days)
