import { afterEach, describe, expect, it, vi } from 'vitest'
import worker, { brandManifest, businessLabel, headTags } from './index.js'

/** Business addresses install with the business's own name and icon. */
const biz = {
  id: 'b1',
  name_en: 'Bliss & Co "Perfumes"',
  name_ar: null,
  logo_path: 'b1/branding/logo-1.png',
  icon_path: 'b1/branding/icon-abc.png',
}
const baseManifest = { name: 'PocketAcc POS', short_name: 'PocketAcc', icons: [{ src: 'favicon.svg', sizes: 'any' }] }

const env = (files = {}) => ({
  ASSETS: {
    fetch: async (req) => {
      const path = new URL(req.url).pathname
      if (path === '/public-config.json') return Response.json({ url: 'https://db.example', key: 'pk' })
      if (path === '/manifest.webmanifest') return Response.json(baseManifest)
      if (path in files) return new Response(files[path], { headers: { 'content-type': 'text/html' } })
      return new Response('asset', { headers: { 'content-type': 'text/javascript' } })
    },
  },
})

afterEach(() => vi.unstubAllGlobals())

describe('business address branding', () => {
  it('knows business hosts from our own', () => {
    expect(businessLabel('Bliss.PocketAcc.app')).toBe('bliss')
    for (const h of [
      'app.pocketacc.app',
      'inv.pocketacc.app',
      'www.pocketacc.app',
      'pocketacc.app',
      'a.b.pocketacc.app',
      'x.workers.dev',
    ])
      expect(businessLabel(h)).toBeNull()
  })

  it('names the manifest after the business and puts its icon first', () => {
    const m = brandManifest(baseManifest, biz)
    expect(m.name).toBe('Bliss & Co "Perfumes"')
    expect(m.short_name).toBe('Bliss & Co "Perfume…')
    expect(m.icons.map((i) => [i.src, i.purpose])).toEqual([
      ['/app-icon.png?v=icon-abc.png', 'any'],
      ['/app-icon.png?v=icon-abc.png', 'maskable'],
      ['favicon.svg', undefined],
    ])
    expect(brandManifest(baseManifest, { ...biz, icon_path: null }).icons).toEqual(baseManifest.icons)
  })

  it('escapes the name in the iPhone tags', () => {
    expect(headTags(biz)).toBe(
      '<meta name="apple-mobile-web-app-title" content="Bliss &amp; Co &quot;Perfumes&quot;"><link rel="apple-touch-icon" href="/app-icon.png?v=icon-abc.png">',
    )
  })

  it('serves the branded manifest and the icon, and leaves other files alone', async () => {
    const calls = []
    vi.stubGlobal('fetch', async (url, init) => {
      calls.push([String(url), init?.headers?.apikey])
      if (String(url).includes('/rpc/business_by_subdomain')) return Response.json(biz)
      if (String(url).includes('/storage/v1/object/authenticated/business-assets/b1/branding/icon-abc.png'))
        return new Response('PNG')
      return new Response('nope', { status: 404 })
    })
    const m = await (await worker.fetch(new Request('https://bliss.pocketacc.app/manifest.webmanifest'), env())).json()
    expect(m.name).toBe(biz.name_en)
    const icon = await worker.fetch(new Request('https://bliss.pocketacc.app/app-icon.png?v=icon-abc.png'), env())
    expect(icon.headers.get('content-type')).toBe('image/png')
    expect(await icon.text()).toBe('PNG')
    expect(calls.every(([, key]) => key === 'pk')).toBe(true)
    expect(calls[0][0]).toBe('https://db.example/rest/v1/rpc/business_by_subdomain?p_subdomain=bliss')
    expect(await (await worker.fetch(new Request('https://bliss.pocketacc.app/assets/x.js'), env())).text()).toBe('asset')
  })

  it('an unknown address gets the plain PocketAcc manifest and no icon', async () => {
    vi.stubGlobal('fetch', async () => Response.json(null))
    const m = await (await worker.fetch(new Request('https://nobody.pocketacc.app/manifest.webmanifest'), env())).json()
    expect(m).toEqual(baseManifest)
    expect((await worker.fetch(new Request('https://nobody.pocketacc.app/app-icon.png'), env())).status).toBe(404)
  })
})

describe('security headers', () => {
  it('are on pages, assets and redirects alike', async () => {
    const page = await worker.fetch(new Request('https://app.pocketacc.app/'), env({ '/': '<html><head></head></html>' }))
    const asset = await worker.fetch(new Request('https://app.pocketacc.app/assets/a.js'), env())
    const redirect = await worker.fetch(new Request('https://www.pocketacc.app/x'), env())
    expect(redirect.status).toBe(301)
    expect(redirect.headers.get('location')).toBe('https://pocketacc.app/x')
    for (const r of [page, asset, redirect]) {
      expect(r.headers.get('x-frame-options')).toBe('DENY')
      expect(r.headers.get('content-security-policy')).toBe("frame-ancestors 'none'")
      expect(r.headers.get('strict-transport-security')).toMatch(/max-age=31536000/)
      expect(r.headers.get('x-content-type-options')).toBe('nosniff')
    }
    expect(await asset.text()).toBe('asset')
  })
})

describe('marketing site policy', () => {
  it('the site page gets a full CSP without inline scripts; the app keeps its own meta policy', async () => {
    const site = await worker.fetch(new Request('https://pocketacc.app/'), env({ '/site/': '<html><head></head></html>' }))
    expect(site.headers.get('content-security-policy')).toMatch(/^default-src 'self'; script-src 'self';/)
    expect(site.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    const app = await worker.fetch(new Request('https://app.pocketacc.app/'), env({ '/': '<html><head></head></html>' }))
    expect(app.headers.get('content-security-policy')).toBe("frame-ancestors 'none'")
  })
})

describe('user guide', () => {
  it('pocketacc.app/guide serves the guide page with the site policy', async () => {
    const files = { '/site/guide': '<html><head></head><body>guide</body></html>' }
    for (const path of ['/guide', '/guide/']) {
      const res = await worker.fetch(new Request(`https://pocketacc.app${path}`), env(files))
      expect(res.status).toBe(200)
      expect(await res.text()).toContain('guide')
      expect(res.headers.get('content-security-policy')).toMatch(/^default-src 'self'; script-src 'self';/)
    }
  })
})

describe('caching', () => {
  it('hashed build files are kept for a year; pages and unknown names stay fresh', async () => {
    const files = { '/assets/index-abc.js': 'js' }
    const e = {
      ASSETS: {
        fetch: async (req) => {
          const path = new URL(req.url).pathname
          if (path in files) return new Response(files[path], { headers: { 'content-type': 'text/javascript' } })
          return new Response('<html>', {
            headers: { 'content-type': 'text/html', 'cache-control': 'public, max-age=0, must-revalidate' },
          })
        },
      },
    }
    const js = await worker.fetch(new Request('https://app.pocketacc.app/assets/index-abc.js'), e)
    expect(js.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    const page = await worker.fetch(new Request('https://app.pocketacc.app/login'), e)
    expect(page.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate')
    const missing = await worker.fetch(new Request('https://app.pocketacc.app/assets/gone-123.js'), e)
    expect(missing.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate')
  })
})
