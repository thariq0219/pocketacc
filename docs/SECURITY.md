# Security Design

> Status: **Phase 1 – draft for review.** Not implemented. Security controls start in the very first migration (spec §19).

## 1. Trust model

| Zone | Trusted? | Notes |
|---|---|---|
| Browser / PWA | **No** | Anything it sends is validated server-side. It holds only the anon key and the user's JWT |
| PostgREST + RLS | Yes (enforcement point) | Every table has RLS **enabled**. Not `FORCE`d: API roles never own tables, and the `SECURITY DEFINER` functions (owner) do their own checks. FORCE would also break self-hosted Postgres where the owner lacks BYPASSRLS |
| `SECURITY DEFINER` functions | Yes | The only path for financial writes |
| Edge Functions | Yes | The only place the service-role key and QZ signing key exist |
| GitHub Actions | Yes, with secrets | Migrations and backups. Least-privilege tokens |

## 2. Tenant isolation

### 2.1 Helper functions (schema `app`, `SECURITY DEFINER`, `STABLE`, `search_path = ''`)

```sql
app.current_user_id()               -- wraps auth.uid(), the only Supabase-specific call
app.is_platform_admin()             -- profiles.is_platform_admin for the current user
app.is_member(p_business uuid)      -- active membership in an active/trial business
app.has_permission(p_business uuid, p_perm text)
app.can_access_branch(p_business uuid, p_branch uuid)
app.can_write(p_business uuid)      -- entitlement: subscription not expired/suspended
```

### 2.2 Policy pattern (applied to every tenant table)

```sql
alter table products enable row level security;
alter table products force row level security;

create policy products_select on products for select to authenticated
  using (app.is_member(business_id));

create policy products_insert on products for insert to authenticated
  with check (app.has_permission(business_id, 'product.write') and app.can_write(business_id));

create policy products_update on products for update to authenticated
  using (app.has_permission(business_id, 'product.write'))
  with check (app.has_permission(business_id, 'product.write') and app.can_write(business_id));
-- no DELETE policy, so deletes are denied
```

- **Financial tables** (`sales`, `sale_items`, `payments`, `inventory_movements`, `purchases` once posted, `subscription_events`, `audit_logs`) get **SELECT policies only**. All writes go through RPC functions, which validate membership, permission, entitlement and branch access, and **derive `business_id` from the referenced device or branch**, never from the payload alone.
- Composite tenant FKs (`(business_id, parent_id)`) stop a row in one tenant from pointing at another tenant's data, even if a policy has a bug.
- **Column-level grants:** clients may update only listed columns (e.g. `profiles.full_name`, but never `profiles.is_platform_admin` and never `businesses.status`).
- **Default privileges are revoked** in the first migration, so a future table is unreachable from the API until a migration grants access on purpose.
- **BEFORE triggers run before RLS `WITH CHECK`.** Triggers that raise business errors (e.g. branch limit) return early for non-members, so error messages never reveal facts about another tenant.
- Business-rule errors are raised as `app_error:<key>` and translated client-side. Raw SQL errors are shown only as a generic message.
- `anon` gets no table grants. Public invoice viewing goes only through an Edge Function with a token.
- **Rule: RLS is never disabled to fix a bug** (spec §30.2). A CI check fails if any `public` table has RLS disabled.

### 2.3 Storage
Buckets: `business-assets` (logos, product images) and `documents` (PDFs). These are private buckets whose object path starts with `{business_id}/…`, with storage policies that check `app.is_member((storage.foldername(name))[1]::uuid)`. Files are read through **short-lived signed URLs** (≤ 10 minutes).

## 3. Role / permission matrix (system roles)

| Permission | Owner | Manager | Cashier | Inventory |
|---|:-:|:-:|:-:|:-:|
| business.settings | ✅ | | | |
| user.manage / role.manage | ✅ | | | |
| branch.manage | ✅ | | | |
| settings.tax / settings.print | ✅ | ✅ (print) | | |
| product.read | ✅ | ✅ | ✅ | ✅ |
| product.write / price.bulk_update / product.import | ✅ | ✅ | | ✅ |
| sale.create | ✅ | ✅ | ✅ | |
| sale.view_own | ✅ | ✅ | ✅ | |
| sale.view_all | ✅ | ✅ | | |
| sale.discount (above threshold) | ✅ | ✅ | | |
| sale.return / sale.refund | ✅ | ✅ | approval | |
| sale.void | ✅ | ✅ | | |
| proforma.write | ✅ | ✅ | ✅ | |
| customer.write | ✅ | ✅ | ✅ | |
| purchase.write / purchase.post | ✅ | ✅ | | ✅ (receive) |
| supplier.write | ✅ | ✅ | | ✅ |
| inventory.adjust / transfer | ✅ | ✅ | | ✅ |
| report.sales | ✅ | ✅ | own | |
| report.financial (profit, VAT) | ✅ | ✅ | | |
| report.inventory | ✅ | ✅ | | ✅ |
| device.manage | ✅ | ✅ | | |

Platform Super Admin is separate from business roles. It is checked by `app.is_platform_admin()` and is granted only to admin RPCs (`admin_*`). Every admin action is audited.

**Approval flow:** an action that needs approval (e.g. a cashier refund) accepts a manager's **PIN override**. The override is verified server-side when online. Offline, it is verified against a locally cached, salted PIN hash of a manager on the same device, and the action is flagged `approved_offline` for later review.

**Role escalation protection:** `business_members.role_id` changes only through `app.set_member_role`. That function requires `user.manage`, forbids granting a role with more permissions than the caller holds, and forbids removing the last owner.

## 4. Threat assessment (STRIDE)

| Threat | Example | Control |
|---|---|---|
| **S**poofing | A stolen JWT, or a fake device | Short JWT expiry (1 h) with refresh rotation, device registration, optional MFA (TOTP) for owners and admins, login rate limits (Supabase Auth plus captcha on signup) |
| **T**ampering | A client sends a manipulated total or business_id | The server recomputes totals, derives the tenant from the device, uses CHECK constraints, writes only through RPC, and keeps the ledger append-only |
| **R**epudiation | A cashier denies a refund | `audit_logs` with actor, device and time. Sales record cashier and device. Immutable records |
| **I**nformation disclosure | Cross-tenant read, guessable invoice link | RLS plus composite FKs, cross-tenant tests in CI, 128-bit link tokens stored hashed, signed URLs, minimal public invoice view |
| **D**enial of service | Signup spam, sync flood | Captcha, auth rate limits, batch size limit (≤ 200 records), per-device rate limiting in `sync_ingest` |
| **E**levation of privilege | A cashier sets their own role to owner | No direct write grants on membership tables, a guarded role RPC, pgTAP tests |
| Offline device theft | Selling or reading data on a lost tablet | Encrypted local session, PIN re-lock after idle, the offline window, revocation on reconnect, cached data limited to the catalog and recent sales |
| XSS | Product name `<script>` | React escaping, no `dangerouslySetInnerHTML`, CSP meta tag, sanitized print templates |
| Supply chain | A malicious npm package | Lockfile, Dependabot, `npm audit` in CI, pinned Action SHAs |

## 5. Subscription enforcement

`app.can_write(business_id)` returns false when the business is `suspended`/`rejected`, or the subscription has passed `ends_at + grace_days`. Write policies and RPCs check it. Read access (and data export) stays available in *read-only* mode, so data is never deleted. **Offline caveat:** a device does not learn about expiry until it reconnects. Sales made offline after expiry are still accepted (so no sale is lost), but they are flagged `post_expiry`, and the device is locked at the next sync.

## 6. Application security controls (OWASP)

- Input validation: `zod` on the client (UX), plus SQL CHECKs and function argument validation (authority).
- SQL injection: only parameterized PostgREST/RPC calls. Dynamic SQL in functions uses `format('%I/%L')`.
- CSRF: not applicable to bearer-token APIs. Auth cookies are not used.
- Headers: GitHub Pages can't set headers. Use a `<meta http-equiv="Content-Security-Policy">` with `default-src 'self'` and Supabase/Sentry origins. Revisit (Cloudflare Pages) if HSTS preload or frame-ancestors are needed.
- Secrets: the service-role key exists only in Supabase/Edge Function secrets and GitHub Actions secrets. A CI grep plus gitleaks blocks commits that contain it.
- Logging: Sentry `beforeSend` scrubs tokens, mobile numbers and emails.

## 7. Data protection

- TLS everywhere (HTTPS on Pages and Supabase). Supabase encrypts at rest.
- Minimal PII: customers' name, mobile, optional email/VAT. No card numbers are stored, only the terminal approval reference.
- Oman PDPL (Royal Decree 6/2022): consent for messaging, an export/erase-on-request process (erasure anonymises customer PII but keeps invoice snapshots as legally required). Must be **verified by legal counsel**.

## 8. Operational security

Dependency scanning (Dependabot, `npm audit`), secret scanning (gitleaks, GitHub secret scanning on public repos), SAST (CodeQL), and audit logging of every admin action. An incident response runbook is drafted in Phase 8.
