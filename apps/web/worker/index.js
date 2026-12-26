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
      if (url.pathname.startsWith('/site/') || SITE_FILES.has(url.pathname)) return env.ASSETS.fetch(request)
      // Anything else is an app address (old bookmarks such as /pos or /login): send it to the app.
      return Response.redirect(`${APP}${url.pathname}${url.search}`, 302)
    }

    if (url.hostname === `inv.${SITE}` && url.pathname === '/') return Response.redirect(`https://${SITE}/`, 302)

    return env.ASSETS.fetch(request)
  },
}
