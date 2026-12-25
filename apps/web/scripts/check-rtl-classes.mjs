// RTL guard (docs/SYSTEM_ARCHITECTURE.md §6): physical left/right Tailwind utilities break
// the Arabic layout. Use logical ones instead: ms-/me-/ps-/pe-/start-/end-/text-start/text-end.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const FORBIDDEN = /(?<![\w-])(ml|mr|pl|pr|left|right|text-left|text-right|rounded-l|rounded-r|border-l|border-r)-[\w[\]./]+/g
const ALLOWED = new Set([])

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) yield* files(p)
    else if (/\.(tsx|ts)$/.test(name) && !/\.test\./.test(name)) yield p
  }
}

let problems = 0
for (const file of files('src')) {
  const text = readFileSync(file, 'utf8')
  for (const m of text.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
    const cls = m[1] ?? m[2] ?? ''
    for (const hit of cls.matchAll(FORBIDDEN)) {
      if (ALLOWED.has(hit[0])) continue
      problems++
      console.error(`${file}: "${hit[0]}" is not RTL-safe; use a logical utility (ms-/me-/ps-/pe-/start-/end-)`)
    }
  }
}
if (problems) process.exit(1)
console.log('rtl-check: ok')
