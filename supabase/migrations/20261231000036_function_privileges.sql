-- Phase 8 hardening: internal functions are not executable by everyone.
--
-- The foundation migration ran `alter default privileges in schema app revoke execute on functions
-- from public`, but a per-schema default can only add to the global defaults, never remove from
-- them, so every app.* function without its own revoke stayed executable by PUBLIC (and so by any
-- signed-in user, who has usage on schema app). The schema is not exposed through the API, so this
-- was not reachable, but helpers such as app.start_trial, app.post_movement or
-- app.rebuild_stock_balances must never be callable directly.
--
-- Now: nothing in app is executable by PUBLIC. Helpers that RLS policies or column defaults call
-- as the signed-in user keep (or get) an explicit grant to authenticated. Trigger functions and
-- helpers called from security definer RPCs run as the owner and need no grant.
-- security-invariants.test.ts fails if a later migration adds a function open to PUBLIC.

do $$
declare
  r record;
begin
  for r in
    select p.oid::regprocedure as f
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'app'
  loop
    execute format('revoke execute on function %s from public, anon', r.f);
  end loop;
end
$$;
