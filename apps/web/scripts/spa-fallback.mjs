// GitHub Pages serves 404.html for unknown paths. Copying index.html there lets
// deep links (e.g. /pocketacc/reset-password?code=...) load the SPA router.
import { copyFileSync } from 'node:fs'

copyFileSync('dist/index.html', 'dist/404.html')
console.log('spa-fallback: dist/404.html created')
