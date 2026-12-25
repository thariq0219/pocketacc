# Authentication and Authorization Design

> Status: **Phase 1 – draft for review.** Not implemented.

## 1. Identity provider

Supabase Auth (email + password, magic link optional, TOTP MFA). Passwords live only in `auth.users` (bcrypt, managed by GoTrue). Application tables never store credentials (spec §7).

| Setting | Value |
|---|---|
| Access token (JWT) lifetime | 1 hour |
| Refresh token | Rotation on, reuse detection on |
| Email confirmation | Required for self-registration |
| Captcha | hCaptcha/Turnstile on signup and password reset (Supabase built-in) |
| MFA | Optional TOTP. **Required** for platform admins and recommended for owners |
| Password policy | Minimum 10 characters, with a leaked-password check where the plan supports it |

## 2. Registration flows

### 2.1 Self-registration
```mermaid
sequenceDiagram
  actor O as Owner
  participant W as PWA
  participant A as Supabase Auth
  participant DB as Postgres (RPC)
  O->>W: Fill form (business, owner, mobile, email, address, type, VAT)
  W->>A: signUp(email, password, captcha)
  A-->>O: Verification email
  O->>W: Click link → signed in
  W->>DB: rpc register_business(payload)
  DB->>DB: validate, duplicate check (CR, VAT, email, mobile)
  DB->>DB: create business (status per platform setting: pending_approval or trial), owner membership, default branch, tax configs, sequences, trial subscription, audit
  DB-->>W: business_id, status
```
The platform setting `registration_mode` is `auto_trial` or `require_approval`. While `pending_approval`, the owner can sign in but sees only a waiting page, because `app.is_member` treats a pending business as not active.

### 2.2 Super Admin creates a business
`admin_create_business(payload, owner_email, subscription_terms)` is an Edge Function that uses the service role and checks the caller is a platform admin. It creates the business, subscription and an **invitation** for the owner (`auth.admin.inviteUserByEmail`). The owner sets their own password through the invite link. Admins never handle passwords.

### 2.3 Duplicate prevention
Hard unique constraints apply to CR number, VAT number and owner email/mobile among non-rejected businesses. A soft warning covers fuzzy name and mobile matches, shown to the admin during approval.

## 3. Users, invitations and membership
- An owner or a user with `user.manage` invites by email with a role and branch scope. A token (hashed in DB, 7-day expiry) and the Supabase invite email go out.
- Accepting creates the `business_members` row. Users in several businesses pick the active business. The UI stores `activeBusinessId`, but **the server re-validates membership on every request** through RLS.
- Suspending a member sets `status='suspended'`, so RLS denies them immediately online, and their devices drop at next sync.
- **Login attempt protection:** Supabase Auth rate limits plus captcha. Repeated failed **PIN** unlocks on a device (5) wipe the local session and require an online login.

## 4. Authorization model
- Permissions are granular codes ([SECURITY.md §3](SECURITY.md)). A role is a set of permissions. Custom roles per business are possible later, without schema changes.
- The frontend loads `my_permissions(business_id)` only to show or hide UI. **Enforcement is in RLS and RPC.**
- Branch scope: `business_members.branch_ids`. A null value means all branches.

## 5. Device registration
1. On first use, an owner or manager (online) registers the browser as a device: `register_device(branch_id, label)` returns `device_id` and `device_code` (e.g. `D03`).
2. The device generates a non-extractable **WebCrypto key pair** (ECDSA P-256) and uploads the public key. In v2, sync batches can be signed, which binds offline sales to a registered device.
3. Admins can revoke a device. Revocation takes effect on the device's next contact with the server.

## 6. Offline session design

### 6.1 How it works
- After a successful **online** login on a registered device, the app writes an **offline grant** to IndexedDB:
  `{userId, businessId, branchId, deviceId, permissions[], issuedAt (server time), offlineUntil (server time + offline_max_hours), pinHash (PBKDF2, 310k iterations, salted)}`
- The grant and cached data are encrypted with an AES-GCM key derived from the user's **POS PIN** (4–6 digits, set at first login) plus a device secret stored as a non-extractable CryptoKey in IndexedDB.
- **Offline unlock** = a correct PIN while `now < offlineUntil`, where `now` is checked against a **monotonic guard**: the last-seen server time and the elapsed `performance.now()` across the session are stored, so moving the device clock backwards does not extend the window.
- Idle auto-lock after a configurable time (default 5 min) asks for the PIN again.
- Once offline access expires, the POS refuses new sales and shows a "Connect to continue" message. **Unsynced sales are never deleted.** They stay queued.

### 6.2 Limits of revocation (stated honestly)
A disconnected device **cannot know** that it was revoked, that a user was suspended, or that a subscription expired. Until the offline window ends, it can keep recording sales locally. The design limits that exposure by:
- a configurable `offline_max_hours` (business policy, default 72 h, maximum 7 days),
- accepting, but **flagging**, sales that arrive from a revoked device or a suspended user (`sync_events.outcome='applied'` with `flag='revoked_device'`) for owner review, so money that was really collected is not lost,
- wiping the local grant and cached data on the first sync after revocation.

### 6.3 What is cached offline
The products, prices, barcodes, tax configs and customers of the active business only, plus the device's own recent sales (default the last 7 days) and its pending outbox. Other branches' sales and financial reports are never cached.

## 7. Session management
- Logout revokes the refresh token (`signOut({scope:'local'})`) and clears the in-memory session. The offline grant is wiped unless "keep this device ready for offline" is ticked by an authorized user.
- "Sign out all devices" is available to owners (`scope:'global'`).
