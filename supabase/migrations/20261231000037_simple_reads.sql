-- Simple accounts screens read daily totals and expense categories directly (PostgREST select,
-- filtered by their RLS policies). Migration 27 created both policies but never granted SELECT,
-- so signed-in users got "permission denied" on the Daily sales screen and the bill categories.
grant select on public.daily_sales, public.expense_categories to authenticated;
