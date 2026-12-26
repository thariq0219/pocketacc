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
 * No data passes through here: the app talks to Supabase directly, protected by RLS.
 */
const SITE = 'pocketacc.app'
const APP = 'https://app.pocketacc.app'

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

export default {
  async fetch(request, env) {
    const url = new URL(request.url)

    if (url.hostname === `www.${SITE}`) {
      url.hostname = SITE
      return Response.redirect(url.toString(), 301)
    }

    if (url.hostname === SITE) {
      if (url.pathname === '/' || url.pathname === '/index.html') {
        return env.ASSETS.fetch(new Request(new URL('/site/', url), request))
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

    return env.ASSETS.fetch(request)
  },
}
