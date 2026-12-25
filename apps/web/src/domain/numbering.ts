/**
 * Document number templates (docs/TAX_INVOICING.md §4.1).
 * MUST mirror app.number_template_error() in supabase/migrations/*_config_subscriptions_audit.sql.
 * The database is the authority; this copy gives instant feedback in the settings form.
 */
export type NumberScope = 'business' | 'branch'
export type NumberReset = 'never' | 'yearly' | 'monthly'

export type TemplateError =
  | 'template_length'
  | 'template_needs_one_seq'
  | 'template_invalid_chars'
  | 'template_needs_year'
  | 'template_needs_month'
  | 'template_needs_branch'

const SEQ = /\{SEQ(:[1-9]|:10)?\}/g
const TOKENS = /\{(SEQ(:[1-9]|:10)?|YYYY|YY|MM|BRANCH|DEVICE)\}/g

export function templateError(template: string, scope: NumberScope, reset: NumberReset): TemplateError | null {
  if (!template || template.length > 30) return 'template_length'
  if ((template.match(SEQ) ?? []).length !== 1) return 'template_needs_one_seq'
  if (!/^[A-Za-z0-9/_.#-]*$/.test(template.replace(TOKENS, ''))) return 'template_invalid_chars'
  if ((reset === 'yearly' || reset === 'monthly') && !/\{(YYYY|YY)\}/.test(template)) return 'template_needs_year'
  if (reset === 'monthly' && !/\{MM\}/.test(template)) return 'template_needs_month'
  if (scope === 'branch' && !/\{BRANCH\}/.test(template)) return 'template_needs_branch'
  return null
}

export interface FormatContext {
  seq: number
  date: Date
  timeZone: string
  branchCode?: string
  deviceCode?: string
}

/** Render a template, e.g. INV-{YYYY}-{SEQ:6} → INV-2026-000123. Digits are always ASCII. */
export function formatDocumentNumber(template: string, ctx: FormatContext): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: ctx.timeZone,
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(ctx.date)
  const year = parts.find((p) => p.type === 'year')?.value ?? ''
  const month = parts.find((p) => p.type === 'month')?.value ?? ''

  return template.replace(TOKENS, (token: string) => {
    if (token.startsWith('{SEQ')) {
      const width = token.includes(':') ? Number(token.slice(5, -1)) : 1
      return String(ctx.seq).padStart(width, '0')
    }
    switch (token) {
      case '{YYYY}':
        return year
      case '{YY}':
        return year.slice(-2)
      case '{MM}':
        return month
      case '{BRANCH}':
        return ctx.branchCode ?? ''
      case '{DEVICE}':
        return ctx.deviceCode ?? ''
      default:
        return token
    }
  })
}
