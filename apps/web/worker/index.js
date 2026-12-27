/**
 * Cloudflare Worker in front of the static build (apps/web/dist).
 *
 *   pocketacc.app            → marketing website (dist/site/)
 *   www.pocketacc.app        → redirect to pocketacc.app
 *   inv.pocketacc.app        → public invoice / QR links (/i/<token>); its home page goes to the website
 *   app.pocketacc.app,
 *   <shop>.pocketacc.app,
 *   *.workers.dev            → the PocketAcc app (single-page app)
 *
 * No data passes through here: the app talks to Supabase directly, protected by RLS. The one
 * exception is public branding on <shop>.pocketacc.app: the business name and home-screen icon
 * (the same data its sign-in page shows), so the address installs as the business's own app.
 */
const SITE = 'pocketacc.app'
const APP_HOST = 'app.pocketacc.app'
const APP = `https://${APP_HOST}`

/** Files the website itself uses at the root of the site. */
const SITE_FILES = new Set(['/favicon.svg'])

/**
 * pocketacc.app served the app for a few hours on 2026-12-26, so some browsers installed the app's
 * service worker there. Browsers re-check /sw.js on every visit: this replacement removes that worker
 * and reloads open pages, so they show the website again.
 */
const REMOVE_SW = `self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(keys.map((k) => caches.delete(k)))
      await self.registration.unregister()
      const pages = await self.clients.matchAll({ type: 'window' })
      pages.forEach((p) => p.navigate(p.url))
    })(),
  )
})
`

/** Hosts that are ours, never a business. */
const OWN = new Set(['app', 'inv', 'www'])

/** The business name in <shop>.pocketacc.app, or null. */
export function businessLabel(hostname) {
  const host = hostname.toLowerCase()
  if (!host.endsWith(`.${SITE}`)) return null
  const label = host.slice(0, -(SITE.length + 1))
  return !label || label.includes('.') || OWN.has(label) ? null : label
}

const ICON = '/app-icon.png'
const iconUrl = (biz) => `${ICON}?v=${encodeURIComponent(biz.icon_path.split('/').pop())}`

/** The app manifest with the business's name and, when it has one, its icon first. */
export function brandManifest(manifest, biz) {
  const name = biz.name_en.trim()
  const out = { ...manifest, name, short_name: name.length > 20 ? `${name.slice(0, 19).trimEnd()}…` : name, id: '/' }
  if (biz.icon_path) {
    const src = iconUrl(biz)
    out.icons = [
      { src, sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      ...(manifest.icons ?? []),
    ]
  }
  return out
}

const escapeAttr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Tags for iPhone / iPad, which ignore the manifest icon and name. */
export function headTags(biz) {
  const tags = [`<meta name="apple-mobile-web-app-title" content="${escapeAttr(biz.name_en.trim())}">`]
  if (biz.icon_path) tags.push(`<link rel="apple-touch-icon" href="${escapeAttr(iconUrl(biz))}">`)
  return tags.join('')
}

/** The public Supabase address and publishable key, written into the build (see vite.config.ts). */
let config = null
async function publicConfig(env) {
  if (config) return config
  const res = await env.ASSETS.fetch(new Request(`https://${APP_HOST}/public-config.json`)).catch(() => null)
  const c = res && res.ok ? await res.json().catch(() => null) : null
  if (c && c.url && c.key) config = c
  return config
}

/** Public branding of a business address (name and icon path), cached for five minutes. */
async function lookup(env, label) {
  const cfg = await publicConfig(env)
  if (!cfg) return null
  const res = await fetch(`${cfg.url}/rest/v1/rpc/business_by_subdomain?p_subdomain=${encodeURIComponent(label)}`, {
    headers: { apikey: cfg.key, accept: 'application/json' },
    cf: { cacheTtl: 300, cacheEverything: true },
  }).catch(() => null)
  if (!res || !res.ok) return null
  const biz = await res.json().catch(() => null)
  return biz && biz.id && biz.name_en ? { ...biz, cfg } : null
}

async function businessHost(request, env, url, label) {
  if (url.pathname === '/manifest.webmanifest') {
    const base = await env.ASSETS.fetch(request)
    const biz = base.ok ? await lookup(env, label) : null
    if (!biz) return base
    const manifest = brandManifest(await base.json(), biz)
    return new Response(JSON.stringify(manifest), {
      headers: { 'content-type': 'application/manifest+json', 'cache-control': 'public, max-age=300' },
    })
  }
  if (url.pathname === ICON) {
    const biz = await lookup(env, label)
    if (!biz || !biz.icon_path) return new Response('Not found', { status: 404 })
    const img = await fetch(`${biz.cfg.url}/storage/v1/object/authenticated/business-assets/${biz.icon_path}`, {
      headers: { apikey: biz.cfg.key },
      cf: { cacheTtl: 86400, cacheEverything: true },
    }).catch(() => null)
    if (!img || !img.ok) return new Response('Not found', { status: 404 })
    return new Response(img.body, {
      headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=86400' },
    })
  }
  const res = await env.ASSETS.fetch(request)
  if (!(res.headers.get('content-type') ?? '').includes('text/html')) return res
  const biz = await lookup(env, label)
  if (!biz) return res
  return new HTMLRewriter().on('head', { element: (head) => head.append(headTags(biz), { html: true }) }).transform(res)
}

/**
 * Sent with every response. The page's own Content-Security-Policy is a meta tag in index.html;
 * framing can only be refused by a header, so it is added here (both policies apply together).
 */
export const SECURITY_HEADERS = {
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'content-security-policy': "frame-ancestors 'none'",
  'referrer-policy': 'strict-origin-when-cross-origin',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'camera=(self), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
}

/** The same response with the security headers (asset and redirect responses cannot be changed in place). */
export function secured(res) {
  const out = new Response(res.body, res)
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v)
  return out
}

/** The marketing site has no meta CSP of its own: a complete policy (no inline scripts, nothing third-party). */
export const SITE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; " +
  "connect-src 'self'; base-uri 'self'; form-action 'self'; object-src 'none'; frame-ancestors 'none'"

/**
 * Built files under /assets/ carry a content hash in their name, so a name never gets new content:
 * browsers may keep them for a year without asking again. Not for HTML (an unknown name falls back
 * to the app page, which must stay fresh).
 */
export function cacheHashedAssets(url, res) {
  if (
    url.pathname.startsWith('/assets/') &&
    res.status === 200 &&
    !(res.headers.get('content-type') ?? '').includes('text/html')
  ) {
    res.headers.set('cache-control', 'public, max-age=31536000, immutable')
  }
  return res
}

export default {
  async fetch(request, env) {
    const res = cacheHashedAssets(new URL(request.url), secured(await route(request, env)))
    if (new URL(request.url).hostname === SITE && (res.headers.get('content-type') ?? '').includes('text/html')) {
      res.headers.set('content-security-policy', SITE_CSP)
    }
    return res
  },
}

async function route(request, env) {
  const url = new URL(request.url)

  if (url.hostname === `www.${SITE}`) {
    url.hostname = SITE
    return Response.redirect(url.toString(), 301)
  }

  if (url.hostname === SITE) {
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return env.ASSETS.fetch(new Request(new URL('/site/', url), request))
    }
    if (url.pathname === '/guide' || url.pathname === '/guide/') {
      // Cloudflare serves guide.html at /site/guide (asking for the .html name answers with a redirect).
      return env.ASSETS.fetch(new Request(new URL('/site/guide', url), request))
    }
    if (url.pathname === '/sw.js' || url.pathname === '/registerSW.js') {
      return new Response(url.pathname === '/sw.js' ? REMOVE_SW : '', {
        headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' },
      })
    }
    if (url.pathname.startsWith('/site/') || SITE_FILES.has(url.pathname)) return env.ASSETS.fetch(request)
    // Anything else is an app address (old bookmarks such as /pos or /login): send it to the app.
    return Response.redirect(`${APP}${url.pathname}${url.search}`, 302)
  }

  if (url.hostname === `inv.${SITE}` && url.pathname === '/') return Response.redirect(`https://${SITE}/`, 302)

  const label = businessLabel(url.hostname)
  if (label) return businessHost(request, env, url, label)

  return env.ASSETS.fetch(request)
}
