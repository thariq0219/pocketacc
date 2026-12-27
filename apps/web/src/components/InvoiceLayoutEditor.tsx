import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  addableBlocks,
  addBlock,
  blockSection,
  BODY_MAX,
  COLUMNS,
  HEADERS,
  removeBlock,
  reorderBlock,
  selectionAfterMove,
  selectionAfterRemove,
  SELLER_FIELDS,
  SIZES,
  TAX_COLUMNS,
  TITLE_MAX,
  updateBlock,
  type InvoiceLayout,
  type LayoutBlock,
  type Section,
  type Size,
} from '../domain/invoiceLayout'
import { Button, Checkbox, TextArea, TextField } from './ui'

/** Choice buttons in a row (one of a few options). */
function Choice<T extends string>({
  label,
  value,
  options,
  text,
  onChange,
}: {
  label: string
  value: T
  options: readonly T[]
  text: (v: T) => string
  onChange: (v: T) => void
}) {
  return (
    <div>
      <div className="mb-1 text-sm font-medium text-slate-700">{label}</div>
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button
            key={o}
            type="button"
            role="radio"
            aria-checked={value === o}
            onClick={() => onChange(o)}
            className={`min-h-11 rounded-lg px-3 text-sm ring-1 ${
              value === o ? 'bg-brand-50 font-semibold text-brand-800 ring-2 ring-brand-600' : 'ring-slate-300 hover:bg-slate-50'
            }`}
          >
            {text(o)}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Six dots: the handle a section is dragged by. */
function Grip() {
  return (
    <svg viewBox="0 0 10 16" className="h-4 w-2.5" aria-hidden="true" fill="currentColor">
      {[2, 8, 14].map((y) => (
        <g key={y}>
          <circle cx="2" cy={y} r="1.5" />
          <circle cx="8" cy={y} r="1.5" />
        </g>
      ))}
    </svg>
  )
}

/** One section of the page outline: a header row that opens its settings. */
function SectionCard({
  name,
  summary,
  open,
  onToggle,
  lead,
  tools,
  dimmed,
  children,
  cardRef,
  block,
}: {
  name: string
  summary?: string
  open: boolean
  onToggle: () => void
  lead: ReactNode
  tools?: ReactNode
  dimmed?: boolean
  children?: ReactNode
  cardRef?: (el: HTMLLIElement | null) => void
  /** A movable block (found by the drag code). */
  block?: boolean
}) {
  return (
    <li
      ref={cardRef}
      data-block={block ? '' : undefined}
      className={`rounded-lg bg-white ${open ? 'ring-2 ring-brand-600' : 'ring-1 ring-slate-200'} ${dimmed ? 'opacity-40' : ''}`}
    >
      <div className="flex items-center gap-1 ps-1 pe-1">
        {lead}
        <button type="button" aria-expanded={open} onClick={onToggle} className="min-h-11 min-w-0 flex-1 py-1 text-start">
          <span className="block text-sm font-medium">{name}</span>
          {summary && <span className="block truncate text-xs text-slate-500">{summary}</span>}
        </button>
        {tools}
      </div>
      {open && children && <div className="space-y-4 border-t border-slate-100 p-3">{children}</div>}
    </li>
  )
}

/**
 * Block designer for the A4 invoice. The page is an outline of sections: the top of the page, the
 * item table and the totals stay in place; the sections after the totals are dragged (mouse or
 * finger, by the dots) or moved with the arrows. Selecting a section opens its settings and, with
 * `selected`/`onSelect`, outlines it on the preview (clicking the preview selects it too).
 */
export function InvoiceLayoutEditor({
  layout,
  onChange,
  taxInvoice,
  arabic,
  selected: selectedProp,
  onSelect,
}: {
  layout: InvoiceLayout
  onChange: (l: InvoiceLayout) => void
  taxInvoice: boolean
  arabic: boolean
  selected?: Section | null
  onSelect?: (s: Section | null) => void
}) {
  const { t } = useTranslation()
  const [own, setOwn] = useState<Section | null>('header')
  const selected = selectedProp === undefined ? own : selectedProp
  const select = (s: Section | null) => (onSelect ? onSelect(s) : setOwn(s))
  const toggle = (s: Section) => select(selected === s ? null : s)

  const set = (patch: Partial<InvoiceLayout>) => onChange({ ...layout, ...patch })
  const blocks = layout.blocks
  const sizeText = (s: Size) => t(`settings.layout.size.${s}`)
  const blockName = (b: LayoutBlock) => t(`settings.layout.blockNames.${b.type}`)

  const move = (from: number, to: number) => {
    const next = reorderBlock(blocks, from, to)
    if (next === blocks) return
    set({ blocks: next })
    select(selectionAfterMove(selected, from, to))
  }
  const remove = (i: number) => {
    set({ blocks: removeBlock(blocks, i) })
    select(selectionAfterRemove(selected, i))
  }
  const add = (type: LayoutBlock['type']) => {
    const next = addBlock(blocks, type)
    set({ blocks: next })
    select(blockSection(next.length - 1))
  }

  // A section selected on the preview scrolls into view here.
  const cards = useRef(new Map<string, HTMLLIElement>())
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    if (selected) cards.current.get(selected)?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [selected])
  const cardRef = (s: Section) => (el: HTMLLIElement | null) => {
    if (el) cards.current.set(s, el)
    else cards.current.delete(s)
  }

  // Drag and drop with pointer events (mouse, touch and pen alike), no library. `slot` is the gap the
  // block would land in: 0 = before the first block, blocks.length = after the last.
  const list = useRef<HTMLOListElement>(null)
  const [drag, setDrag] = useState<{ from: number; slot: number } | null>(null)
  const slotAt = (y: number) => {
    const items = Array.from(list.current?.querySelectorAll<HTMLElement>('[data-block]') ?? [])
    const k = items.findIndex((el) => {
      const r = el.getBoundingClientRect()
      return y < r.top + r.height / 2
    })
    return k === -1 ? items.length : k
  }
  const dragStart = (e: ReactPointerEvent<HTMLButtonElement>, i: number) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    setDrag({ from: i, slot: i })
  }
  const dragMove = (e: ReactPointerEvent) => {
    if (!drag) return
    const slot = slotAt(e.clientY)
    if (slot !== drag.slot) setDrag({ ...drag, slot })
  }
  const dragEnd = () => {
    if (!drag) return
    const to = drag.slot > drag.from ? drag.slot - 1 : drag.slot
    setDrag(null)
    move(drag.from, to)
  }
  const dropLine = (key: string) => <li key={key} aria-hidden="true" className="h-1 rounded-full bg-brand-600" />

  const fixedLead = (
    <span className="w-9 shrink-0 text-center text-[10px] leading-tight text-slate-400">{t('settings.layout.fixed')}</span>
  )
  const shownColumns = COLUMNS.filter((c) => (taxInvoice && TAX_COLUMNS.includes(c)) || layout.columns[c])

  return (
    <div className="space-y-3">
      <p className="text-xs text-slate-500">{t('settings.layout.designerHelp')}</p>

      <ol className="space-y-2">
        <SectionCard
          name={t('settings.layout.sections.header')}
          summary={t(`settings.layout.headers.${layout.header}`)}
          open={selected === 'header'}
          onToggle={() => toggle('header')}
          lead={fixedLead}
          cardRef={cardRef('header')}
        >
          <Choice
            label={t('settings.layout.header')}
            value={layout.header}
            options={HEADERS}
            text={(h) => t(`settings.layout.headers.${h}`)}
            onChange={(header) => set({ header })}
          />
          <div className="flex flex-wrap gap-6">
            <Choice
              label={t('settings.layout.logoSize')}
              value={layout.logo}
              options={SIZES}
              text={sizeText}
              onChange={(logo) => set({ logo })}
            />
            <Choice
              label={t('settings.layout.textSize')}
              value={layout.text}
              options={SIZES}
              text={sizeText}
              onChange={(text) => set({ text })}
            />
          </div>
          <fieldset>
            <legend className="text-sm font-medium text-slate-700">{t('settings.layout.seller')}</legend>
            <div className="grid grid-cols-2 gap-x-4">
              {SELLER_FIELDS.map((f) => (
                <Checkbox
                  key={f}
                  label={t(`settings.layout.sellerFields.${f}`)}
                  checked={layout.seller[f]}
                  onChange={(e) => set({ seller: { ...layout.seller, [f]: e.target.checked } })}
                />
              ))}
            </div>
            <p className="text-xs text-slate-500">{t('settings.layout.vatAlways')}</p>
          </fieldset>
        </SectionCard>

        <SectionCard
          name={t('settings.layout.sections.items')}
          summary={shownColumns.map((c) => t(`settings.layout.columnNames.${c}`)).join(' · ')}
          open={selected === 'items'}
          onToggle={() => toggle('items')}
          lead={fixedLead}
          cardRef={cardRef('items')}
        >
          <fieldset>
            <legend className="text-sm font-medium text-slate-700">{t('settings.layout.columns')}</legend>
            <div className="grid grid-cols-2 gap-x-4">
              {COLUMNS.map((c) => {
                const locked = taxInvoice && TAX_COLUMNS.includes(c)
                return (
                  <Checkbox
                    key={c}
                    label={t(`settings.layout.columnNames.${c}`)}
                    hint={locked ? t('settings.layout.requiredTax') : undefined}
                    checked={locked || layout.columns[c]}
                    disabled={locked}
                    onChange={(e) => set({ columns: { ...layout.columns, [c]: e.target.checked } })}
                  />
                )
              })}
            </div>
          </fieldset>
        </SectionCard>

        <SectionCard
          name={t('settings.layout.sections.totals')}
          open={selected === 'totals'}
          onToggle={() => toggle('totals')}
          lead={fixedLead}
          cardRef={cardRef('totals')}
        >
          <p className="text-sm text-slate-600">{t('settings.layout.totalsHelp')}</p>
        </SectionCard>
      </ol>

      <section>
        <h4 className="text-sm font-medium text-slate-700">{t('settings.layout.blocks')}</h4>
        <p className="mb-2 text-xs text-slate-500">{t('settings.layout.blocksHelp')}</p>
        {blocks.length === 0 && <p className="text-sm text-slate-500">{t('settings.layout.noBlocks')}</p>}
        <ol ref={list} className="space-y-2" onPointerMove={dragMove} onPointerUp={dragEnd} onPointerCancel={() => setDrag(null)}>
          {blocks.map((b, i) => {
            const s = blockSection(i)
            const summary =
              b.type === 'text'
                ? b.title_en || b.title_ar || b.body_en.slice(0, 60) || t('settings.layout.emptyText')
                : b.type === 'terms'
                  ? t('settings.layout.termsHint')
                  : b.type === 'footer'
                    ? t('settings.layout.footerHint')
                    : undefined
            return [
              drag && drag.slot === i && drag.from !== i && drag.from !== i - 1 ? dropLine(`d${i}`) : null,
              <SectionCard
                key={`b${i}`}
                block
                name={blockName(b)}
                summary={summary}
                open={selected === s}
                onToggle={() => toggle(s)}
                dimmed={drag?.from === i}
                cardRef={cardRef(s)}
                lead={
                  <button
                    type="button"
                    aria-label={t('settings.layout.drag', { name: blockName(b) })}
                    title={t('settings.layout.drag', { name: blockName(b) })}
                    onPointerDown={(e) => dragStart(e, i)}
                    className="flex min-h-11 w-9 shrink-0 cursor-grab touch-none items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-700 active:cursor-grabbing"
                  >
                    <Grip />
                  </button>
                }
                tools={
                  <>
                    <Button
                      variant="ghost"
                      className="px-2"
                      aria-label={t('settings.layout.moveUp')}
                      disabled={i === 0}
                      onClick={() => move(i, i - 1)}
                    >
                      ↑
                    </Button>
                    <Button
                      variant="ghost"
                      className="px-2"
                      aria-label={t('settings.layout.moveDown')}
                      disabled={i === blocks.length - 1}
                      onClick={() => move(i, i + 1)}
                    >
                      ↓
                    </Button>
                    <Button variant="ghost" className="px-2" onClick={() => remove(i)}>
                      {t('common.remove')}
                    </Button>
                  </>
                }
              >
                {b.type === 'text' ? (
                  <div className="space-y-2">
                    <TextField
                      label={t('settings.layout.titleEn')}
                      optional
                      maxLength={TITLE_MAX}
                      value={b.title_en}
                      onChange={(e) => set({ blocks: updateBlock(blocks, i, { title_en: e.target.value }) })}
                    />
                    <TextArea
                      label={t('settings.layout.bodyEn')}
                      optional
                      maxLength={BODY_MAX}
                      value={b.body_en}
                      onChange={(e) => set({ blocks: updateBlock(blocks, i, { body_en: e.target.value }) })}
                    />
                    {arabic && (
                      <>
                        <TextField
                          label={t('settings.layout.titleAr')}
                          optional
                          dir="rtl"
                          maxLength={TITLE_MAX}
                          value={b.title_ar}
                          onChange={(e) => set({ blocks: updateBlock(blocks, i, { title_ar: e.target.value }) })}
                        />
                        <TextArea
                          label={t('settings.layout.bodyAr')}
                          optional
                          dir="rtl"
                          maxLength={BODY_MAX}
                          value={b.body_ar}
                          onChange={(e) => set({ blocks: updateBlock(blocks, i, { body_ar: e.target.value }) })}
                        />
                      </>
                    )}
                  </div>
                ) : (
                  <p className="text-sm text-slate-600">{t(`settings.layout.blockHelp.${b.type}`)}</p>
                )}
              </SectionCard>,
            ]
          })}
          {drag && drag.slot === blocks.length && drag.from !== blocks.length - 1 && dropLine('end')}
        </ol>
        {addableBlocks(blocks).length > 0 && (
          <div className="mt-3">
            <div className="mb-1 text-xs font-medium text-slate-600">{t('settings.layout.addBlock')}</div>
            <div className="flex flex-wrap gap-2">
              {addableBlocks(blocks).map((type) => (
                <Button key={type} variant="secondary" onClick={() => add(type)}>
                  + {t(`settings.layout.blockNames.${type}`)}
                </Button>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
