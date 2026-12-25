-- Phase 3: private Storage bucket for product images and business assets.
-- Object paths are "<business_id>/<folder>/<file>"; access follows business membership.
-- Skipped when the storage schema is absent (the PGlite test harness).

create function app.try_uuid(p text)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
begin
  return p::uuid;
exception when others then
  return null;
end
$$;
grant execute on function app.try_uuid(text) to authenticated;

do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'storage') then
    raise notice 'storage schema not present; skipping bucket setup';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('business-assets', 'business-assets', false, 2097152, array['image/png', 'image/jpeg', 'image/webp'])
  on conflict (id) do nothing;

  execute $p$
    create policy business_assets_select on storage.objects for select to authenticated
      using (bucket_id = 'business-assets'
             and app.is_member(app.try_uuid((storage.foldername(name))[1])))
  $p$;
  execute $p$
    create policy business_assets_insert on storage.objects for insert to authenticated
      with check (bucket_id = 'business-assets'
                  and app.can_write(app.try_uuid((storage.foldername(name))[1]), 'product.write'))
  $p$;
  execute $p$
    create policy business_assets_update on storage.objects for update to authenticated
      using (bucket_id = 'business-assets'
             and app.can_write(app.try_uuid((storage.foldername(name))[1]), 'product.write'))
      with check (bucket_id = 'business-assets'
                  and app.can_write(app.try_uuid((storage.foldername(name))[1]), 'product.write'))
  $p$;
  execute $p$
    create policy business_assets_delete on storage.objects for delete to authenticated
      using (bucket_id = 'business-assets'
             and app.can_write(app.try_uuid((storage.foldername(name))[1]), 'product.write'))
  $p$;
end
$$;
