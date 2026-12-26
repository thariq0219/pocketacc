-- Staff invitations: the link shows who invites you and as what before you have an account,
-- so a new staff member knows to create one with the invited email. Only the holder of the
-- (secret, 7-day) link can read this.
create function public.invitation_preview(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
           'business_en', b.name_en, 'business_ar', b.name_ar, 'role', r.code, 'email', i.email,
           'state', case when i.accepted_at is not null then 'accepted'
                         when i.revoked_at is not null then 'revoked'
                         when i.expires_at < now() then 'expired'
                         else 'open' end)
    from public.invitations i
    join public.businesses b on b.id = i.business_id
    join public.roles r on r.id = i.role_id
   where i.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
$$;
revoke all on function public.invitation_preview(text) from public;
grant execute on function public.invitation_preview(text) to anon, authenticated;
