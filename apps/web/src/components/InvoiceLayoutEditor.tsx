import { useTranslation } from 'react-i18next'
import {
  addableBlocks,
  addBlock,
  BODY_MAX,
  COLUMNS,
  HEADERS,
  moveBlock,
  removeBlock,
  SELLER_FIELDS,
  SIZES,
  TAX_COLUMNS,
  TITLE_MAX,
  updateBlock,
  type InvoiceLayout,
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

/** Edits the structure of the A4 invoice: header, details shown, table columns and closing blocks. */
export function InvoiceLayoutEditor({
  layout,
  onChange,
  taxInvoice,
  arabic,
}: {
  layout: InvoiceLayout
  onChange: (l: InvoiceLayout) => void
  taxInvoice: boolean
  arabic: boolean
}) {
  const { t } = useTranslation()
  const set = (patch: Partial<InvoiceLayout>) => onChange({ ...layout, ...patch })
  const blocks = layout.blocks
  const sizeText = (s: Size) => t(`settings.layout.size.${s}`)

  return (
    <div className="space-y-4">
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

      <section>
        <h4 className="text-sm font-medium text-slate-700">{t('settings.layout.blocks')}</h4>
        <p className="mb-2 text-xs text-slate-500">{t('settings.layout.blocksHelp')}</p>
        <ol className="space-y-2">
          {blocks.map((b, i) => (
            <li key={i} className="rounded-lg p-2 ring-1 ring-slate-200">
              <div className="flex items-center gap-1">
                <span className="min-w-0 flex-1 text-sm font-medium">{t(`settings.layout.blockNames.${b.type}`)}</span>
                <Button
                  variant="ghost"
                  aria-label={t('settings.layout.moveUp')}
                  disabled={i === 0}
                  onClick={() => set({ blocks: moveBlock(blocks, i, -1) })}
                >
                  ↑
                </Button>
                <Button
                  variant="ghost"
                  aria-label={t('settings.layout.moveDown')}
                  disabled={i === blocks.length - 1}
                  onClick={() => set({ blocks: moveBlock(blocks, i, 1) })}
                >
                  ↓
                </Button>
                <Button variant="ghost" onClick={() => set({ blocks: removeBlock(blocks, i) })}>
                  {t('common.remove')}
                </Button>
              </div>
              {b.type === 'terms' && <p className="text-xs text-slate-500">{t('settings.layout.termsHint')}</p>}
              {b.type === 'footer' && <p className="text-xs text-slate-500">{t('settings.layout.footerHint')}</p>}
              {b.type === 'text' && (
                <div className="mt-2 space-y-2">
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
              )}
            </li>
          ))}
        </ol>
        <div className="mt-2 flex flex-wrap gap-2">
          {addableBlocks(blocks).map((type) => (
            <Button key={type} variant="secondary" onClick={() => set({ blocks: addBlock(blocks, type) })}>
              + {t(`settings.layout.blockNames.${type}`)}
            </Button>
          ))}
        </div>
      </section>
    </div>
  )
}
