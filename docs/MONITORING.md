# Monitoring

## What is checked

| Check | Where | How often | Alert |
|---|---|---|---|
| Website, guide and app answer with the right page | `.github/workflows/monitor.yml` | every 30 min | failed run → GitHub email |
| Security headers present on the app | `monitor.yml` | every 30 min | failed run |
| Database health RPC (`health()`), response time warning over 5 s | `monitor.yml` | every 30 min | failed run |
| TLS certificates valid for at least 14 more days | `monitor.yml` | every 30 min | failed run |
| Keep-alive (stops Supabase Free from pausing) | `scheduled.yml` | every 12 h | failed run |
| Encrypted database backup | `scheduled.yml` | nightly | failed run |
| Passive security scan | `zap.yml` | weekly | failed run |
| Dependencies and code scanning | Dependabot, `codeql.yml` | weekly | GitHub alert |

Each request retries 3 times, 10 seconds apart, so a short blip does not raise an alert. Two failed runs in a row mean a real outage.

## Getting the alerts

GitHub emails the person who last changed a scheduled workflow when its run fails. Check GitHub → Settings → Notifications → Actions: "Send notifications for failed workflows only". The GitHub mobile app can push them too.

## When an alert arrives

1. Open the failed run and read which step failed.
2. **Website or app:** check Cloudflare (Workers & Pages → the PocketAcc worker → Deployments). Roll back to the previous deployment if the last deploy broke it.
3. **Database:** check status.supabase.com and the Supabase dashboard. On Free, a paused project is restored from the dashboard.
4. **Certificate:** Cloudflare renews it automatically. If it is close to expiring, check SSL/TLS → Edge Certificates.
5. Write what happened and how long it lasted in the CHANGELOG.

## Inside the app

- Admin console: each business's last activity, usage and subscription state.
- Sync screen in each business: unsent offline sales, sales that need attention, and devices.
- Audit log (`audit.audit_logs`): who changed what, for every financial and security action.

## Later, with Supabase Pro

Supabase's own log explorer and reports (API errors, slow queries). Consider a client error reporting service once there are paying customers; it needs a privacy review first, because error reports can contain customer data.
