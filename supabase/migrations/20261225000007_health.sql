-- Health check for monitoring and the keep-alive workflow (prevents Free-tier pausing).
-- Returns no tenant data; safe to expose to the anon role.
create function public.health()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('ok', true, 'db_time', now())
$$;

revoke execute on function public.health() from public;
grant execute on function public.health() to anon, authenticated;
