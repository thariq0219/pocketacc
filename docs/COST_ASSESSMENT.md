# Infrastructure Cost Assessment

> Status: **Phase 1 – draft for review.** Prices and limits are from public pricing pages as generally known and **must be re-checked before each decision**. Vendors change free tiers often.

## 1. Stage 0 – development and pilot (≈ $0 / month)

| Service | Plan | Key limits (verify) | Risk |
|---|---|---|---|
| GitHub | Free | Pages and branch protection only for **public** repos. Actions are unlimited for public repos (2,000 min/month for private) | Public source code (acceptable, since there are no secrets in the repo) |
| GitHub Pages | Free | Static only, ~1 GB site, ~100 GB/month soft bandwidth, no custom headers | No server-side CSP/HSTS headers |
| Supabase | Free | 500 MB database, 1 GB storage, 5 GB egress, 50k MAU, 2 free projects, **paused after ~1 week of inactivity**, **no downloadable daily backups and no PITR**, shared compute | Data loss, downtime. **Not production-grade** |
| Sentry | Developer (free) | ~5k errors/month, 1 user | Quota |
| Domain | — | ~10–15 USD/year (`.com`) or a local `.om` domain | — |

**Free tier is fine for development, demos and a closed pilot with test data only.**

## 2. Stage 1 – first paying customers (≈ $25–40 / month)

| Item | Cost (approx.) | Why |
|---|---|---|
| Supabase Pro | ~$25/month | 8 GB DB, daily backups (7-day retention), no pausing, email support |
| PITR add-on | ~$100+/month (optional) | Only when RPO < 24 h is contractually needed |
| Domain | ~$1/month | Stable origin for PWA and offline data |
| Independent backups | ~$0–5/month (Cloudflare R2 or Backblaze B2 free tier) | Off-vendor copy |

**Owner decision (round 2):** launch on **Supabase Free**, and upgrade to Pro when revenue allows. Conditions that make Free acceptable for early customers:
1. The nightly encrypted off-vendor `pg_dump` ([BACKUP_RECOVERY.md](BACKUP_RECOVERY.md)) is **mandatory from the first real customer**, and the restore drill must pass before go-live.
2. The keep-alive workflow prevents the project from pausing.
3. The weekly usage check alerts at 70% of 500 MB. **Upgrade triggers:** DB at 70%, more than 3 active businesses, or the first customer who needs an RPO under 24 h.
4. Customers are told the service is in an early-access stage, with no SLA.

## 3. Capacity estimate

| Assumption | Value |
|---|---|
| Sales per business per day | 150 |
| Lines per sale | 3 |
| Row footprint (sale + items + payments + movements + indexes) | ~3 KB per sale |
| Per business per year | 150 × 365 × 3 KB ≈ **165 MB** |

→ The Free 500 MB holds only ~3 active businesses for a year. **Pro (8 GB) holds ~50 business-years** before it needs more disk (extra disk is cheap, ~$0.125/GB). Catalog data (10k products ≈ 10–20 MB per business) is small by comparison.

## 4. Stage 2 – self-hosting (triggered by revenue or scale)

Triggers: more than about 100 businesses, monthly Supabase cost above ~$150, a data-residency requirement (e.g. hosting in Oman/GCC), or custom SLA needs.

| Option | Approx. monthly | Notes |
|---|---|---|
| VPS (e.g. Hetzner 8 vCPU / 16 GB) + self-hosted Supabase (Docker) | ~$30–60 | You own backups, patching and monitoring |
| Managed Postgres (DigitalOcean/AWS RDS) + PostgREST + GoTrue | ~$60–200 | Less ops work |
| Local Oman cloud (e.g. Omantel/Oman Data Park) | Quote | Data-residency compliance |

Migration path: see [MIGRATION_GUIDE.md](MIGRATION_GUIDE.md). Because the logic is in SQL functions and the frontend uses adapters, migration means moving the database, Auth users and Storage objects, then switching environment URLs.

## 5. Paid services deliberately avoided
WhatsApp Business API (paid per conversation), SMS gateway, a payment gateway, paid monitoring, and a CDN beyond Pages. Each needs a cost note and approval before it is added.
