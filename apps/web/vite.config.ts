/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, loadEnv } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// Base path: '/pocketacc/' on GitHub Pages (project site), '/' locally or with a custom domain.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const base = env.VITE_BASE_PATH || '/'

  return {
    base,
    plugins: [
      react(),
      tailwindcss(),
      // Public Supabase address and publishable key for the Worker (business branding on <shop>.pocketacc.app).
      {
        name: 'public-config',
        apply: 'build',
        generateBundle() {
          this.emitFile({
            type: 'asset',
            fileName: 'public-config.json',
            source: JSON.stringify({ url: env.VITE_SUPABASE_URL ?? '', key: env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '' }),
          })
        },
      },
      // The CSP in index.html also allows the local Supabase (development); a build for a hosted
      // project keeps only the hosted addresses.
      {
        name: 'csp-hosted-only',
        apply: 'build',
        transformIndexHtml(html) {
          if (!(env.VITE_SUPABASE_URL ?? '').startsWith('https://')) return html
          return html.replace(' http://127.0.0.1:54321 ws://localhost:*', '')
        },
      },
      VitePWA({
        registerType: 'prompt',
        includeAssets: ['favicon.svg'],
        manifest: {
          name: 'PocketAcc POS',
          short_name: 'PocketAcc',
          description: 'POS and inventory for businesses in Oman',
          lang: 'en',
          start_url: base,
          scope: base,
          display: 'standalone',
          background_color: '#ffffff',
          theme_color: '#0f766e',
          shortcuts: [
            { name: 'Overview', short_name: 'Overview', url: `${base}overview`, icons: [{ src: 'favicon.svg', sizes: 'any' }] },
            { name: 'POS', short_name: 'POS', url: `${base}pos`, icons: [{ src: 'favicon.svg', sizes: 'any' }] },
          ],
          icons: [
            { src: 'favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
            { src: 'favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
          ],
        },
        workbox: {
          navigateFallback: `${base}index.html`,
          globPatterns: ['**/*.{js,css,html,svg,woff2}'],
          // The marketing website is not part of the installed app.
          globIgnores: ['site/**', '**/node_modules/**'],
          // Never cache API/auth traffic in the service worker; offline data lives in IndexedDB.
          navigateFallbackDenylist: [/^\/auth\//, /^\/rest\//],
        },
      }),
    ],
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}', 'worker/**/*.test.js'],
      // Phase 4 exit criterion: the domain layer (money, tax, cart, numbering…) stays ≥ 95% covered.
      coverage: {
        provider: 'v8',
        include: ['src/domain/**/*.ts'],
        exclude: ['src/domain/**/*.test.ts'],
        thresholds: { statements: 95, branches: 90, functions: 95, lines: 95 },
      },
    },
  }
})
