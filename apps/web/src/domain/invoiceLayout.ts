import type { InvoiceTemplate } from '../data/api/sales'

/**
 * A business's own A4 invoice layout (settings.invoice_layout). The design (classic / modern /
 * minimal) still gives the look; the layout decides what prints and in which order. null means
 * "the design's own layout". The server checks the same rules (migration 42).
 */
export type HeaderStyle = 'split' | 'centered' | 'stacked'
export type Size = 's' | 'm' | 'l'
export type SellerField = 'legal_name' | 'address' | 'mobile' | 'cr'
export type Column = 'no' | 'sku' | 'unit_price' | 'discount' | 'net' | 'vat'

export type LayoutBlock =
  | { type: 'terms' }
  | { type: 'footer' }
  | { type: 'signature' }
  | { type: 'text'; title_en: string; title_ar: string; body_en: string; body_ar: string }

export type BlockType = LayoutBlock['type']

export interface InvoiceLayout {
  header: HeaderStyle
  logo: Size
  text: Size
  seller: Record<SellerField, boolean>
  columns: Record<Column, boolean>
  blocks: LayoutBlock[]
}

export const HEADERS: HeaderStyle[] = ['split', 'centered', 'stacked']
export const SIZES: Size[] = ['s', 'm', 'l']
export const SELLER_FIELDS: SellerField[] = ['legal_name', 'address', 'mobile', 'cr']
export const COLUMNS: Column[] = ['no', 'sku', 'unit_price', 'discount', 'net', 'vat']
/** A tax invoice must show the price before VAT, the taxable amount and the VAT of each line. */
export const TAX_COLUMNS: Column[] = ['unit_price', 'net', 'vat']
export const MAX_BLOCKS = 8
export const MAX_TEXT_BLOCKS = 4
export const TITLE_MAX = 60
export const BODY_MAX = 600

/** The layout each design prints when the business has not made its own. */
export function defaultLayout(template: InvoiceTemplate, showSku = false): InvoiceLayout {
  return {
    header: template === 'minimal' ? 'centered' : 'split',
    logo: 'm',
    text: 'm',
    seller: { legal_name: true, address: true, mobile: true, cr: true },
    columns: { no: true, sku: showSku, unit_price: true, discount: true, net: true, vat: true },
    blocks: [{ type: 'terms' }, { type: 'footer' }],
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const sameKeys = (o: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(o).length === keys.length && keys.every((k) => k in o)
const flags = (v: unknown, keys: readonly string[]) =>
  isObj(v) && sameKeys(v, keys) && keys.every((k) => typeof v[k] === 'boolean')
const text = (v: unknown, max: number) => typeof v === 'string' && v.length <= max

function validBlock(b: unknown): b is LayoutBlock {
  if (!isObj(b)) return false
  if (b.type === 'terms' || b.type === 'footer' || b.type === 'signature') return sameKeys(b, ['type'])
  return (
    b.type === 'text' &&
    sameKeys(b, ['type', 'title_en', 'title_ar', 'body_en', 'body_ar']) &&
    text(b.title_en, TITLE_MAX) &&
    text(b.title_ar, TITLE_MAX) &&
    text(b.body_en, BODY_MAX) &&
    text(b.body_ar, BODY_MAX)
  )
}

/** Why a block list is not allowed, or null. Terms, footer and signatures appear at most once. */
export function blocksProblem(blocks: LayoutBlock[]): 'too_many' | 'too_many_text' | 'duplicate' | null {
  if (blocks.length > MAX_BLOCKS) return 'too_many'
  if (blocks.filter((b) => b.type === 'text').length > MAX_TEXT_BLOCKS) return 'too_many_text'
  const single = blocks.filter((b) => b.type !== 'text').map((b) => b.type)
  return new Set(single).size === single.length ? null : 'duplicate'
}

/** A stored layout, or null when it is missing or not one this version understands. */
export function safeLayout(v: unknown): InvoiceLayout | null {
  if (!isObj(v)) return null
  if (!sameKeys(v, ['header', 'logo', 'text', 'seller', 'columns', 'blocks'])) return null
  if (!HEADERS.includes(v.header as HeaderStyle)) return null
  if (!SIZES.includes(v.logo as Size) || !SIZES.includes(v.text as Size)) return null
  if (!flags(v.seller, SELLER_FIELDS) || !flags(v.columns, COLUMNS)) return null
  if (!Array.isArray(v.blocks) || !v.blocks.every(validBlock)) return null
  if (blocksProblem(v.blocks) !== null) return null
  return v as unknown as InvoiceLayout
}

/** Columns that print: a tax invoice always keeps the VAT columns. */
export function printedColumns(layout: InvoiceLayout, taxInvoice: boolean): Record<Column, boolean> {
  const cols = { ...layout.columns }
  if (taxInvoice) for (const c of TAX_COLUMNS) cols[c] = true
  return cols
}

export const emptyTextBlock = (): LayoutBlock => ({ type: 'text', title_en: '', title_ar: '', body_en: '', body_ar: '' })

/** Block types that can still be added. */
export function addableBlocks(blocks: LayoutBlock[]): BlockType[] {
  const all: BlockType[] = ['terms', 'footer', 'signature', 'text']
  return all.filter((t) => {
    const next = [...blocks, t === 'text' ? emptyTextBlock() : ({ type: t } as LayoutBlock)]
    return blocksProblem(next) === null
  })
}

export function addBlock(blocks: LayoutBlock[], type: BlockType): LayoutBlock[] {
  if (!addableBlocks(blocks).includes(type)) return blocks
  return [...blocks, type === 'text' ? emptyTextBlock() : ({ type } as LayoutBlock)]
}

/** Moves block i one place up (-1) or down (+1); out-of-range moves do nothing. */
export function moveBlock(blocks: LayoutBlock[], i: number, by: -1 | 1): LayoutBlock[] {
  const j = i + by
  if (i < 0 || i >= blocks.length || j < 0 || j >= blocks.length) return blocks
  const out = [...blocks]
  ;[out[i], out[j]] = [out[j], out[i]]
  return out
}

export const removeBlock = (blocks: LayoutBlock[], i: number) => blocks.filter((_, k) => k !== i)

/** Moves block `from` so that it ends up at index `to` (drag and drop); out-of-range moves do nothing. */
export function reorderBlock(blocks: LayoutBlock[], from: number, to: number): LayoutBlock[] {
  if (from === to || from < 0 || from >= blocks.length || to < 0 || to >= blocks.length) return blocks
  const out = [...blocks]
  const [b] = out.splice(from, 1)
  out.splice(to, 0, b!)
  return out
}

/** The page sections the designer can select: the fixed parts, then the blocks by position. */
export type Section = 'header' | 'items' | 'totals' | `block-${number}`
export const FIXED_SECTIONS = ['header', 'items', 'totals'] as const
export const blockSection = (i: number): Section => `block-${i}`
export const blockIndex = (s: Section | null): number | null => (s?.startsWith('block-') ? Number(s.slice(6)) : null)

/** Where the selection goes when block `from` moves to `to`, so it stays on the same block. */
export function selectionAfterMove(s: Section | null, from: number, to: number): Section | null {
  const i = blockIndex(s)
  if (i === null) return s
  if (i === from) return blockSection(to)
  if (from < i && i <= to) return blockSection(i - 1)
  if (to <= i && i < from) return blockSection(i + 1)
  return s
}

/** Where the selection goes when block `removed` is taken out. */
export function selectionAfterRemove(s: Section | null, removed: number): Section | null {
  const i = blockIndex(s)
  if (i === null) return s
  if (i === removed) return null
  return i > removed ? blockSection(i - 1) : s
}

/** Accepts only a section name the page has (for clicks on the preview). */
export function asSection(v: string | null | undefined, blockCount: number): Section | null {
  if (!v) return null
  if ((FIXED_SECTIONS as readonly string[]).includes(v)) return v as Section
  const m = /^block-(\d+)$/.exec(v)
  return m && Number(m[1]) < blockCount ? (v as Section) : null
}

export function updateBlock(blocks: LayoutBlock[], i: number, patch: Partial<Omit<LayoutBlock & { type: 'text' }, 'type'>>) {
  return blocks.map((b, k) => (k === i && b.type === 'text' ? { ...b, ...patch } : b))
}

/** Trims the text of text blocks before saving; blocks with no text at all are dropped. */
export function cleanLayout(layout: InvoiceLayout): InvoiceLayout {
  const blocks = layout.blocks
    .map((b) =>
      b.type === 'text'
        ? {
            ...b,
            title_en: b.title_en.trim(),
            title_ar: b.title_ar.trim(),
            body_en: b.body_en.trim(),
            body_ar: b.body_ar.trim(),
          }
        : b,
    )
    .filter((b) => b.type !== 'text' || b.title_en || b.title_ar || b.body_en || b.body_ar)
  return { ...layout, blocks }
}
