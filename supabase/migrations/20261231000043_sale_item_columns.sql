-- sale_items is readable column by column (unit_cost_snapshot stays hidden). Migration 40 added
-- modifiers and note without granting them, so every screen that loads sale lines (receipts, the
-- sale page, returns) failed with "permission denied" for everyone, although the sale was saved.
grant select (modifiers, note) on public.sale_items to authenticated;
