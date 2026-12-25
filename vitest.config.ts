import { defineConfig } from 'vitest/config'

// Root config: database security tests (PGlite + migrations). The web app has its own config.
export default defineConfig({
  test: {
    include: ['supabase/tests/**/*.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    pool: 'forks',
  },
})
