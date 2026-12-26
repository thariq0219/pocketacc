import { useQueries, useQueryClient } from '@tanstack/react-query'
import JsBarcode from 'jsbarcode'
import Papa from 'papaparse'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'
import { useBusiness, useLocalName } from '../app/business'
import { AppLayout } from '../app/layouts'
import { useErrorText } from '../components/hooks'
import { ProductPicker, type PickedItem } from '../components/ProductPicker'
import { Alert, Badge, Button, Card, Checkbox, Code, EmptyState, MoneyText, PageHeader, Table, Td, Th } from '../components/ui'
import { catalogService, type ImportResult, type ImportRow } from '../data/api/catalog'
import { chunk, TEMPLATE_COLUMNS, templateCsv, toImportRows } from '../domain/importMapping'
import { isValidEan13 } from '../domain/lines'
import { CatalogNav } from './products'

const BATCH = 500
const MAX_ROWS = 20_000

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}

async function readTable(file: File): Promise<unknown[][]> {
  if (/\.xlsx$/i.test(file.name)) {
    const { readSheet } = await import('read-excel-file/browser')
    // parseNumber keeps cell numbers as exact strings (no binary floats for prices)
    return readSheet<string>(file, 1, { parseNumber: (s) => s })
  }
  const text = await file.text()
  const parsed = Papa.parse<string[]>(text, { skipEmptyLines: 'greedy' })
  return parsed.data
}

// ---------------------------------------------------------------------------
// CSV / Excel import
// ---------------------------------------------------------------------------
export function ImportPage() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId, canWrite } = useBusiness()
  const [rows, setRows] = useState<ImportRow[]>([])
  const [fileName, setFileName] = useState('')
  const [missing, setMissing] = useState<string[]>([])
  const [updateExisting, setUpdateExisting] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [error, setError] = useState('')
  // Excel saves long numbers in CSV as 6.29E+12: the barcode digits are gone.
  const scientific = rows.filter((r) => /^\d+([.,]\d+)?e\+?\d+$/i.test(r.barcode ?? '')).length

  const onFile = async (file: File) => {
    setError('')
    setResult(null)
    setMissing([])
    setFileName(file.name)
    try {
      const { rows: parsed, fields } = toImportRows(await readTable(file))
      // Only the name is required: a blank SKU is made from the name by the server.
      setMissing(fields.includes('name_en') ? [] : ['name_en'])
      if (parsed.length === 0) {
        setRows([])
        return setError(t('importer.noRows'))
      }
      if (parsed.length > MAX_ROWS) {
        setRows([])
        return setError(t('importer.tooMany', { max: MAX_ROWS }))
      }
      setRows(parsed)
    } catch {
      setRows([])
      setError(t('importer.unreadable'))
    }
  }

  const run = async () => {
    setError('')
    const total: ImportResult = { created: 0, updated: 0, errors: [] }
    const batches = chunk(rows, BATCH)
    setProgress({ done: 0, total: rows.length })
    try {
      for (const [i, batch] of batches.entries()) {
        const r = await catalogService.importProducts(businessId, batch, updateExisting)
        total.created += r.created
        total.updated += r.updated
        // server rows are 1-based within the batch; +1 more for the header line in the file
        total.errors.push(...r.errors.map((e) => ({ ...e, row: e.row + i * BATCH + 1 })))
        setProgress({ done: Math.min((i + 1) * BATCH, rows.length), total: rows.length })
      }
      setResult(total)
      await qc.invalidateQueries({ queryKey: ['products', businessId] })
      await qc.invalidateQueries({ queryKey: ['categories', businessId] })
      await qc.invalidateQueries({ queryKey: ['brands', businessId] })
    } catch (e) {
      setResult(total)
      setError(errorText(e))
    } finally {
      setProgress(null)
    }
  }

  if (!canWrite('product.import')) {
    return (
      <AppLayout>
        <Alert>{t('errors.forbidden')}</Alert>
      </AppLayout>
    )
  }

  return (
    <AppLayout>
      <PageHeader
        title={t('importer.title')}
        actions={
          <Button variant="secondary" onClick={() => download('pocketacc-products-template.csv', templateCsv())}>
            {t('importer.template')}
          </Button>
        }
      />
      <CatalogNav />
      <Card className="space-y-4">
        <p className="text-sm text-slate-600">{t('importer.intro')}</p>
        <ColumnGuide />
        <label className="inline-flex min-h-11 cursor-pointer items-center rounded-lg px-4 text-sm font-semibold text-brand-700 ring-1 ring-slate-300 hover:bg-slate-50">
          {fileName || t('importer.chooseFile')}
          <input
            type="file"
            accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void onFile(f)
            }}
          />
        </label>
        {scientific > 0 && <Alert tone="warning">{t('importer.scientificBarcodes', { count: scientific })}</Alert>}
        {missing.length > 0 && <Alert>{t('importer.missingColumns', { columns: missing.join(', ') })}</Alert>}
        {rows.length > 0 && (
          <>
            <p className="text-sm font-medium">{t('importer.rows', { count: rows.length })}</p>
            <Table>
              <thead className="bg-slate-50">
                <tr>
                  <Th>{t('products.sku')}</Th>
                  <Th>{t('common.nameEn')}</Th>
                  <Th>{t('products.category')}</Th>
                  <Th>{t('products.barcodes')}</Th>
                  <Th end>{t('products.sellingPrice')}</Th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.slice(0, 10).map((r, i) => (
                  <tr key={i}>
                    <Td>
                      <Code>{r.sku}</Code>
                    </Td>
                    <Td>{r.name_en}</Td>
                    <Td>{r.category}</Td>
                    <Td>{r.barcode && <Code>{r.barcode}</Code>}</Td>
                    <Td end>{r.selling_price}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <Checkbox
              label={t('importer.updateExisting')}
              checked={updateExisting}
              onChange={(e) => setUpdateExisting(e.target.checked)}
            />
            <div className="flex items-center justify-end gap-3">
              {progress && <span className="text-sm text-slate-600">{t('importer.progress', progress)}</span>}
              <Button loading={progress !== null} disabled={missing.length > 0} onClick={() => void run()}>
                {t('importer.start')}
              </Button>
            </div>
          </>
        )}
        {error && <Alert>{error}</Alert>}
        {result && (
          <div className="space-y-3">
            <Alert tone={result.errors.length ? 'warning' : 'success'}>
              {t('importer.result', { created: result.created, updated: result.updated, errors: result.errors.length })}
            </Alert>
            {result.errors.length > 0 && (
              <>
                <Button
                  variant="secondary"
                  onClick={() =>
                    download(
                      'pocketacc-import-errors.csv',
                      Papa.unparse(
                        result.errors.map((e) => ({
                          row: e.row,
                          sku: e.sku,
                          error: t(`errors.${e.error}`, { defaultValue: e.error }),
                        })),
                      ),
                    )
                  }
                >
                  {t('importer.downloadErrors')}
                </Button>
                <Table>
                  <thead className="bg-slate-50">
                    <tr>
                      <Th>{t('importer.row')}</Th>
                      <Th>{t('products.sku')}</Th>
                      <Th>{t('importer.problem')}</Th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {result.errors.slice(0, 200).map((e) => (
                      <tr key={e.row}>
                        <Td>{e.row}</Td>
                        <Td>{e.sku && <Code>{e.sku}</Code>}</Td>
                        <Td>{t(`errors.${e.error}`, { defaultValue: e.error })}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </>
            )}
          </div>
        )}
      </Card>
    </AppLayout>
  )
}

// ---------------------------------------------------------------------------
// Barcode labels
// ---------------------------------------------------------------------------
export function BarcodeSvg({ value }: { value: string }) {
  const ref = useRef<SVGSVGElement>(null)
  useEffect(() => {
    if (!ref.current) return
    try {
      JsBarcode(ref.current, value, {
        format: isValidEan13(value) ? 'EAN13' : 'CODE128',
        width: 1.4,
        height: 38,
        fontSize: 11,
        margin: 0,
        displayValue: true,
      })
    } catch {
      // characters CODE128 cannot encode: leave the SVG empty, the text is printed below
    }
  }, [value])
  return <svg ref={ref} role="img" aria-label={value} className="max-w-full" />
}

interface LabelItem {
  product_id: string
  variant_id: string | null
  copies: number
}

export function LabelsPage() {
  const { t } = useTranslation()
  const name = useLocalName()
  const { businessId } = useBusiness()
  const [params] = useSearchParams()
  const [items, setItems] = useState<LabelItem[]>(() =>
    (params.get('ids') ?? '')
      .split(',')
      .filter(Boolean)
      .map((id) => ({ product_id: id, variant_id: null, copies: 1 })),
  )
  const [showName, setShowName] = useState(true)
  const [showPrice, setShowPrice] = useState(true)
  const ids = [...new Set(items.map((i) => i.product_id))]
  const details = useQueries({
    queries: ids.map((id) => ({ queryKey: ['product', id], queryFn: () => catalogService.get(id) })),
  })
  const detail = (id: string) => details[ids.indexOf(id)]?.data

  // Expand variant products into one label row per active variant when added without a variant.
  const labels = items.flatMap((it) => {
    const d = detail(it.product_id)
    if (!d) return []
    const variants = d.has_variants
      ? d.variants.filter((v) => v.is_active && (it.variant_id === null || v.id === it.variant_id))
      : [null]
    return variants.map((v) => ({
      key: `${it.product_id}:${v?.id ?? ''}`,
      item: it,
      title: v ? `${name(d.name_en, d.name_ar)} – ${name(v.name_en, v.name_ar ?? null)}` : name(d.name_en, d.name_ar),
      code: (v ? (v.barcodes[0] ?? v.sku) : (d.barcodes[0] ?? d.sku)) as string,
      price: (v?.selling_price ?? d.selling_price) as string,
    }))
  })

  const add = (p: PickedItem) =>
    setItems((s) =>
      s.some((x) => x.product_id === p.product_id && x.variant_id === p.variant_id)
        ? s
        : [...s, { product_id: p.product_id, variant_id: p.variant_id, copies: 1 }],
    )
  const setCopies = (it: LabelItem, copies: number) =>
    setItems((s) => s.map((x) => (x === it ? { ...x, copies: Math.max(0, Math.min(500, copies)) } : x)))

  return (
    <AppLayout>
      <div className="no-print">
        <PageHeader
          title={t('labels.title')}
          actions={
            <Button onClick={() => window.print()} disabled={labels.length === 0}>
              {t('labels.print')}
            </Button>
          }
        />
        <CatalogNav />
        <Card className="mb-4 space-y-3">
          <p className="text-sm text-slate-600">{t('labels.intro')}</p>
          <ProductPicker businessId={businessId} onPick={add} />
          <div className="flex flex-wrap gap-4">
            <Checkbox label={t('labels.showName')} checked={showName} onChange={(e) => setShowName(e.target.checked)} />
            <Checkbox label={t('labels.showPrice')} checked={showPrice} onChange={(e) => setShowPrice(e.target.checked)} />
          </div>
          {labels.length === 0 ? (
            <EmptyState>{t('labels.empty')}</EmptyState>
          ) : (
            <ul className="divide-y divide-slate-100">
              {labels.map((l) => (
                <li key={l.key} className="flex min-h-11 items-center justify-between gap-3">
                  <span className="text-sm">
                    {l.title} <Code>{l.code}</Code>
                  </span>
                  <span className="flex items-center gap-2">
                    <label className="text-xs text-slate-500" htmlFor={`copies-${l.key}`}>
                      {t('labels.copies')}
                    </label>
                    <input
                      id={`copies-${l.key}`}
                      type="number"
                      min={0}
                      max={500}
                      dir="ltr"
                      className="min-h-11 w-20 rounded-lg border border-slate-300 px-2 text-end"
                      value={l.item.copies}
                      onChange={(e) => setCopies(l.item, Number(e.target.value))}
                    />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <div className="print-area grid grid-cols-[repeat(auto-fill,50mm)] gap-[2mm]">
        {labels.flatMap((l) =>
          Array.from({ length: l.item.copies }, (_, i) => (
            <div
              key={`${l.key}-${i}`}
              className="label flex h-[30mm] w-[50mm] flex-col items-center justify-center overflow-hidden rounded border border-slate-300 bg-white p-[1.5mm] text-center"
            >
              {showName && <div className="line-clamp-1 w-full text-[8pt] font-semibold">{l.title}</div>}
              <BarcodeSvg value={l.code} />
              {showPrice && (
                <div className="text-[9pt] font-bold">
                  <MoneyText value={l.price} />
                </div>
              )}
            </div>
          )),
        )}
      </div>
    </AppLayout>
  )
}

/** Which columns the import understands, which are required, and what goes in them. */
function ColumnGuide() {
  const { t } = useTranslation()
  return (
    <details className="rounded-xl ring-1 ring-slate-200" open>
      <summary className="min-h-11 cursor-pointer content-center px-4 text-sm font-semibold">{t('importer.guideTitle')}</summary>
      <div className="px-4 pb-4">
        <Table>
          <thead className="bg-slate-50">
            <tr>
              <Th>{t('importer.column')}</Th>
              <Th>{t('importer.requiredQ')}</Th>
              <Th>{t('importer.meaning')}</Th>
              <Th>{t('importer.example')}</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {TEMPLATE_COLUMNS.map((c) => (
              <tr key={c.key}>
                <Td>
                  <Code>{c.key}</Code>
                </Td>
                <Td>
                  <Badge tone={c.required ? 'red' : 'slate'}>{t(c.required ? 'importer.required' : 'common.optional')}</Badge>
                </Td>
                <Td className="text-slate-600">{t(`importer.columns.${c.key}`)}</Td>
                <Td>{c.examples[0] && <Code>{c.examples[0]}</Code>}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
        <ul className="mt-3 list-disc space-y-1 ps-5 text-xs text-slate-600">
          <li>{t('importer.noteExamples')}</li>
          <li>{t('importer.noteNumbers')}</li>
          <li>{t('importer.noteExcel')}</li>
        </ul>
      </div>
    </details>
  )
}
