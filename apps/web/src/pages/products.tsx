import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { useArabicDocs, useBrands, useBusiness, useCategories, useLocalName, useTaxes, useUnits } from '../app/business'
import { AppLayout } from '../app/layouts'
import { useDebounced, useErrorText } from '../components/hooks'
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Code,
  EmptyState,
  Modal,
  MoneyText,
  PageHeader,
  Pagination,
  QtyText,
  SelectField,
  Spinner,
  SubNav,
  Table,
  Td,
  TextArea,
  TextField,
  Th,
} from '../components/ui'
import { catalogService, type ProductDetail, type ProductInput, type VariantInput } from '../data/api/catalog'
import { toAppError } from '../data/api/errors'
import { parseDecimal } from '../domain/lines'
import { Money } from '../domain/money'

const PAGE = 50
const SKU_RE = /^[A-Za-z0-9._/-]{1,40}$/

export function CatalogNav() {
  const { t } = useTranslation()
  const { can, membership } = useBusiness()
  const items = [{ to: '/products', label: t('nav.products'), end: true }]
  if (can('product.write')) items.push({ to: '/products/catalog', label: t('nav.catalog'), end: false })
  if (membership.edition === 'restaurant') items.push({ to: '/products/options', label: t('nav.menuOptions'), end: false })
  if (can('product.import')) items.push({ to: '/products/import', label: t('nav.import'), end: false })
  items.push({ to: '/products/labels', label: t('nav.labels'), end: false })
  return <SubNav items={items} />
}

// ---------------------------------------------------------------------------
// Product list
// ---------------------------------------------------------------------------
export function ProductsPage() {
  const { t } = useTranslation()
  const name = useLocalName()
  const navigate = useNavigate()
  const { businessId, canWrite } = useBusiness()
  const categories = useCategories(businessId)
  const [query, setQuery] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [status, setStatus] = useState<'active' | 'inactive' | 'all'>('active')
  const [offset, setOffset] = useState(0)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [bulkOpen, setBulkOpen] = useState(false)
  const q = useDebounced(query.trim())

  const list = useQuery({
    queryKey: ['products', businessId, q, categoryId, status, offset],
    queryFn: () => catalogService.search(businessId, { query: q, categoryId, status, limit: PAGE, offset }),
    placeholderData: (prev) => prev,
  })
  const catName = (id: string | null) => {
    const c = categories.data?.find((x) => x.id === id)
    return c ? name(c.name_en, c.name_ar) : ''
  }
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s)
      if (n.has(id)) n.delete(id)
      else n.add(id)
      return n
    })

  return (
    <AppLayout>
      <PageHeader
        title={t('products.title')}
        actions={
          <>
            {canWrite('price.bulk_update') && (
              <Button variant="secondary" onClick={() => setBulkOpen(true)} disabled={selected.size === 0 && !categoryId}>
                {t('products.bulkPrices')}
              </Button>
            )}
            {canWrite('product.write') && <Button onClick={() => navigate('/products/new')}>{t('products.new')}</Button>}
          </>
        }
      />
      <CatalogNav />
      <div className="mb-4 grid gap-3 sm:grid-cols-[2fr_1fr_1fr]">
        <TextField
          label={t('common.search')}
          placeholder={t('products.searchPlaceholder')}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setOffset(0)
          }}
        />
        <SelectField
          label={t('products.category')}
          value={categoryId}
          onChange={(e) => {
            setCategoryId(e.target.value)
            setOffset(0)
          }}
        >
          <option value="">{t('common.all')}</option>
          {categories.data?.map((c) => (
            <option key={c.id} value={c.id}>
              {name(c.name_en, c.name_ar)}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={t('common.status')}
          value={status}
          onChange={(e) => {
            setStatus(e.target.value as typeof status)
            setOffset(0)
          }}
        >
          <option value="active">{t('common.active')}</option>
          <option value="inactive">{t('common.inactive')}</option>
          <option value="all">{t('common.all')}</option>
        </SelectField>
      </div>

      {list.isError && <Alert>{t(`errors.${toAppError(list.error).key}`)}</Alert>}
      {list.isPending ? (
        <Spinner />
      ) : list.data && list.data.items.length === 0 ? (
        <EmptyState>{t('products.empty')}</EmptyState>
      ) : (
        <>
          <Table>
            <thead className="bg-slate-50">
              <tr>
                {canWrite('price.bulk_update') && (
                  <Th>
                    <span className="sr-only">{t('common.select')}</span>
                  </Th>
                )}
                <Th>{t('common.name')}</Th>
                <Th>{t('products.sku')}</Th>
                <Th>{t('products.category')}</Th>
                <Th end>{t('products.sellingPrice')}</Th>
                <Th end>{t('products.onHand')}</Th>
                <Th>{t('common.status')}</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {list.data?.items.map((p) => {
                const onHand = Money.of(p.on_hand)
                const low = p.track_stock && !onHand.isNegative() && onHand.compare(p.min_stock) <= 0
                return (
                  <tr key={p.id} className="hover:bg-slate-50">
                    {canWrite('price.bulk_update') && (
                      <Td>
                        <input
                          type="checkbox"
                          className="size-5"
                          aria-label={t('common.select')}
                          checked={selected.has(p.id)}
                          onChange={() => toggle(p.id)}
                        />
                      </Td>
                    )}
                    <Td>
                      <Link to={`/products/${p.id}`} className="font-medium text-brand-800 hover:underline">
                        {name(p.name_en, p.name_ar)}
                      </Link>
                      {p.has_variants && <span className="ms-2 text-xs text-slate-500">({t('products.variants')})</span>}
                    </Td>
                    <Td>
                      <Code>{p.sku}</Code>
                    </Td>
                    <Td>{catName(p.category_id)}</Td>
                    <Td end>
                      <MoneyText value={p.selling_price} />
                    </Td>
                    <Td end>
                      {p.track_stock ? (
                        <span className="inline-flex items-center gap-2">
                          {onHand.isNegative() ? (
                            <Badge tone="red">{t('stock.filter.negative')}</Badge>
                          ) : onHand.isZero() ? (
                            <Badge tone="amber">{t('stock.filter.out')}</Badge>
                          ) : (
                            low && <Badge tone="amber">{t('stock.filter.low')}</Badge>
                          )}
                          <QtyText value={p.on_hand} />
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </Td>
                    <Td>
                      <Badge tone={p.is_active ? 'green' : 'slate'}>{t(p.is_active ? 'common.active' : 'common.inactive')}</Badge>
                    </Td>
                  </tr>
                )
              })}
            </tbody>
          </Table>
          <Pagination offset={offset} limit={PAGE} total={list.data?.total ?? 0} onChange={setOffset} />
        </>
      )}
      <BulkPriceModal
        open={bulkOpen}
        onClose={() => setBulkOpen(false)}
        productIds={[...selected]}
        categoryId={categoryId || null}
        categoryName={catName(categoryId || null)}
        onDone={() => setSelected(new Set())}
      />
    </AppLayout>
  )
}

function BulkPriceModal({
  open,
  onClose,
  productIds,
  categoryId,
  categoryName,
  onDone,
}: {
  open: boolean
  onClose: () => void
  productIds: string[]
  categoryId: string | null
  categoryName: string
  onDone: () => void
}) {
  const { t } = useTranslation()
  const { businessId } = useBusiness()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const [field, setField] = useState<'selling_price' | 'wholesale_price'>('selling_price')
  const [mode, setMode] = useState<'set' | 'percent' | 'amount'>('percent')
  const [value, setValue] = useState('')
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)
  const useSelection = productIds.length > 0

  const run = useMutation({
    mutationFn: () => {
      const v = parseDecimal(value, mode === 'set' ? 3 : 4, { allowNegative: mode !== 'set' })
      if (v === null) throw new Error('invalid')
      return catalogService.bulkUpdatePrices({
        business_id: businessId,
        field,
        mode,
        value: v,
        ...(useSelection ? { product_ids: productIds } : { category_id: categoryId }),
      })
    },
    onSuccess: (count) => {
      setResult({ ok: true, text: t('products.bulkDone', { count }) })
      void qc.invalidateQueries({ queryKey: ['products', businessId] })
      onDone()
    },
    onError: (e) => setResult({ ok: false, text: e.message === 'invalid' ? t('errors.invalid_number') : errorText(e) }),
  })

  return (
    <Modal
      open={open}
      title={t('products.bulkPrices')}
      onClose={() => {
        setResult(null)
        onClose()
      }}
    >
      <p className="text-sm text-slate-600">
        {useSelection
          ? t('products.bulkSelected', { count: productIds.length })
          : t('products.bulkCategory', { name: categoryName })}
      </p>
      <SelectField label={t('products.bulkField')} value={field} onChange={(e) => setField(e.target.value as typeof field)}>
        <option value="selling_price">{t('products.sellingPrice')}</option>
        <option value="wholesale_price">{t('products.wholesalePrice')}</option>
      </SelectField>
      <SelectField label={t('products.bulkModeLabel')} value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
        <option value="percent">{t('products.bulkMode.percent')}</option>
        <option value="amount">{t('products.bulkMode.amount')}</option>
        <option value="set">{t('products.bulkMode.set')}</option>
      </SelectField>
      <TextField
        label={t('products.bulkValue')}
        inputMode="decimal"
        ltr
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      {result && <Alert tone={result.ok ? 'success' : 'error'}>{result.text}</Alert>}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          {t('common.close')}
        </Button>
        <Button loading={run.isPending} onClick={() => run.mutate()} disabled={!value}>
          {t('common.apply')}
        </Button>
      </div>
    </Modal>
  )
}

// ---------------------------------------------------------------------------
// Product editor
// ---------------------------------------------------------------------------
interface VariantForm {
  id?: string
  sku: string
  name_en: string
  name_ar: string
  selling_price: string
  purchase_price: string
  barcodes: string
  is_active: boolean
}

interface ProductForm {
  sku: string
  name_en: string
  name_ar: string
  category_id: string
  brand_id: string
  unit_id: string
  description: string
  selling_price: string
  wholesale_price: string
  purchase_price: string
  price_includes_vat: boolean
  tax_code: string
  min_stock: string
  warranty_months: string
  warranty_notes: string
  image_path: string | null
  track_stock: boolean
  open_price: boolean
  is_active: boolean
  has_variants: boolean
  barcodes: string[]
  variants: VariantForm[]
}

const emptyForm = (unitId: string, taxCode: string): ProductForm => ({
  sku: '',
  name_en: '',
  name_ar: '',
  category_id: '',
  brand_id: '',
  unit_id: unitId,
  description: '',
  selling_price: '',
  wholesale_price: '',
  purchase_price: '',
  price_includes_vat: true,
  tax_code: taxCode,
  min_stock: '0',
  warranty_months: '',
  warranty_notes: '',
  image_path: null,
  track_stock: true,
  open_price: false,
  is_active: true,
  has_variants: false,
  barcodes: [],
  variants: [],
})

const fromDetail = (d: ProductDetail): ProductForm => ({
  sku: d.sku,
  name_en: d.name_en,
  name_ar: d.name_ar ?? '',
  category_id: d.category_id ?? '',
  brand_id: d.brand_id ?? '',
  unit_id: d.unit_id,
  description: d.description ?? '',
  selling_price: d.selling_price,
  wholesale_price: d.wholesale_price ?? '',
  purchase_price: d.purchase_price ?? '',
  price_includes_vat: d.price_includes_vat,
  tax_code: d.tax_code,
  min_stock: d.min_stock,
  warranty_months: d.warranty_months === null ? '' : String(d.warranty_months),
  warranty_notes: d.warranty_notes ?? '',
  image_path: d.image_path ?? null,
  track_stock: d.track_stock,
  open_price: d.open_price ?? false,
  is_active: d.is_active,
  has_variants: d.has_variants,
  barcodes: d.barcodes,
  variants: d.variants.map((v) => ({
    id: v.id,
    sku: v.sku,
    name_en: v.name_en,
    name_ar: v.name_ar ?? '',
    selling_price: v.selling_price ?? '',
    purchase_price: v.purchase_price ?? '',
    barcodes: v.barcodes.join(', '),
    is_active: v.is_active,
  })),
})

type Errors = Partial<Record<string, string>>

function validate(f: ProductForm): Errors {
  const e: Errors = {}
  if (!f.name_en.trim()) e.name_en = 'required'
  if (f.sku.trim() && !SKU_RE.test(f.sku.trim())) e.sku = 'invalid_sku'
  if (parseDecimal(f.selling_price || '0', 3) === null) e.selling_price = 'invalid_number'
  if (f.wholesale_price && parseDecimal(f.wholesale_price, 3) === null) e.wholesale_price = 'invalid_number'
  if (f.purchase_price && parseDecimal(f.purchase_price, 4) === null) e.purchase_price = 'invalid_number'
  if (parseDecimal(f.min_stock || '0', 3) === null) e.min_stock = 'invalid_number'
  if (f.warranty_months && !/^\d{1,3}$/.test(f.warranty_months)) e.warranty_months = 'invalid_number'
  if (f.has_variants) {
    if (f.variants.length === 0) e.variants = 'variants_required'
    f.variants.forEach((v, i) => {
      if ((v.sku.trim() && !SKU_RE.test(v.sku.trim())) || !v.name_en.trim()) e[`variant_${i}`] = 'invalid_variant'
      if (v.selling_price && parseDecimal(v.selling_price, 3) === null) e[`variant_${i}`] = 'invalid_number'
      if (v.purchase_price && parseDecimal(v.purchase_price, 4) === null) e[`variant_${i}`] = 'invalid_number'
    })
  }
  return e
}

const splitCodes = (s: string) =>
  s
    .split(/[,\s]+/)
    .map((x) => x.trim())
    .filter(Boolean)

function toInput(businessId: string, f: ProductForm, id?: string, version?: number): ProductInput {
  const dec = (s: string, d: number) => (s.trim() === '' ? null : parseDecimal(s, d))
  return {
    business_id: businessId,
    id,
    version,
    sku: f.sku.trim(),
    name_en: f.name_en.trim(),
    name_ar: f.name_ar.trim() || null,
    category_id: f.category_id || null,
    brand_id: f.brand_id || null,
    unit_id: f.unit_id,
    description: f.description.trim() || null,
    selling_price: dec(f.selling_price, 3) ?? '0',
    wholesale_price: dec(f.wholesale_price, 3),
    purchase_price: dec(f.purchase_price, 4),
    price_includes_vat: f.price_includes_vat,
    tax_code: f.tax_code,
    min_stock: dec(f.min_stock, 3) ?? '0',
    warranty_months: f.warranty_months || null,
    warranty_notes: f.warranty_notes.trim() || null,
    image_path: f.image_path,
    has_variants: f.has_variants,
    track_stock: f.track_stock,
    open_price: f.open_price,
    is_active: f.is_active,
    barcodes: f.has_variants ? [] : f.barcodes,
    variants: f.has_variants
      ? f.variants.map((v): VariantInput => ({
          id: v.id,
          sku: v.sku.trim(),
          name_en: v.name_en.trim(),
          name_ar: v.name_ar.trim() || null,
          selling_price: dec(v.selling_price, 3),
          purchase_price: dec(v.purchase_price, 4),
          is_active: v.is_active,
          barcodes: splitCodes(v.barcodes),
        }))
      : [],
  }
}

export function ProductEditorPage() {
  const { id } = useParams()
  const { businessId } = useBusiness()
  const detail = useQuery({
    queryKey: ['product', id],
    queryFn: () => catalogService.get(id!),
    enabled: Boolean(id),
  })
  const units = useUnits(businessId)
  const taxes = useTaxes(businessId)
  const { t } = useTranslation()

  if ((id && detail.isPending) || units.isPending || taxes.isPending) return <Spinner />
  if (detail.isError)
    return (
      <AppLayout>
        <Alert>{t(`errors.${toAppError(detail.error).key}`)}</Alert>
      </AppLayout>
    )
  const pcs = units.data?.find((u) => u.code === 'pcs')?.id ?? units.data?.[0]?.id ?? ''
  const std = taxes.data?.find((x) => x.is_default)?.code ?? 'STD'
  return (
    <ProductEditor
      key={`${id ?? 'new'}-${detail.data?.version ?? 0}`}
      detail={detail.data ?? null}
      initial={detail.data ? fromDetail(detail.data) : emptyForm(pcs, std)}
    />
  )
}

function ProductEditor({ detail, initial }: { detail: ProductDetail | null; initial: ProductForm }) {
  const { t } = useTranslation()
  const name = useLocalName()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId, canWrite, can } = useBusiness()
  const arabic = useArabicDocs()
  const units = useUnits(businessId)
  const taxes = useTaxes(businessId)
  const categories = useCategories(businessId)
  const brands = useBrands(businessId)
  const [f, setF] = useState<ProductForm>(initial)
  const [errors, setErrors] = useState<Errors>({})
  const [serverError, setServerError] = useState('')
  const [saved, setSaved] = useState(false)
  const [newCode, setNewCode] = useState('')
  const editable = canWrite('product.write')
  const set = <K extends keyof ProductForm>(k: K, v: ProductForm[K]) => {
    setF((s) => ({ ...s, [k]: v }))
    setSaved(false)
  }
  const err = (k: string) => (errors[k] ? t(`errors.${errors[k]}`) : undefined)

  const save = useMutation({
    mutationFn: () => catalogService.save(toInput(businessId, f, detail?.id, detail?.version)),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ['products', businessId] })
      await qc.invalidateQueries({ queryKey: ['product', r.id] })
      setSaved(true)
      if (!detail) navigate(`/products/${r.id}`, { replace: true })
    },
    onError: (e) => setServerError(errorText(e)),
  })

  const generate = useMutation({
    mutationFn: () => catalogService.generateBarcode(businessId),
    onSuccess: (code) => set('barcodes', [...f.barcodes, code]),
    onError: (e) => setServerError(errorText(e)),
  })

  const upload = useMutation({
    mutationFn: (file: File) => catalogService.uploadImage(businessId, file),
    onSuccess: (path) => set('image_path', path),
    onError: (e) => setServerError(errorText(e)),
  })

  const onSubmit = (e: FormEvent) => {
    e.preventDefault()
    setServerError('')
    const v = validate(f)
    setErrors(v)
    if (Object.keys(v).length === 0) save.mutate()
  }

  const addCode = () => {
    const c = newCode.trim().toUpperCase()
    if (c && !f.barcodes.includes(c)) set('barcodes', [...f.barcodes, c])
    setNewCode('')
  }

  const setVariant = (i: number, patch: Partial<VariantForm>) =>
    set(
      'variants',
      f.variants.map((v, j) => (j === i ? { ...v, ...patch } : v)),
    )

  const locked = Boolean(detail?.has_movements)

  return (
    <AppLayout>
      <PageHeader
        title={detail ? name(detail.name_en, detail.name_ar) : t('products.new')}
        actions={
          detail && (
            <>
              {can('report.inventory') && (
                <Link to={`/stock/movements/${detail.id}`} className="text-sm font-semibold text-brand-700 hover:underline">
                  {t('stock.movements')}
                </Link>
              )}
              <Link to={`/products/labels?ids=${detail.id}`} className="text-sm font-semibold text-brand-700 hover:underline">
                {t('labels.print')}
              </Link>
            </>
          )
        }
      />
      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <fieldset disabled={!editable} className="space-y-4">
          <Card className="space-y-4">
            <h2 className="font-semibold">{t('products.basics')}</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField
                label={t('common.nameEn')}
                value={f.name_en}
                onChange={(e) => set('name_en', e.target.value)}
                error={err('name_en')}
                required
              />
              {arabic && (
                <TextField
                  label={t('common.nameAr')}
                  value={f.name_ar}
                  onChange={(e) => set('name_ar', e.target.value)}
                  dir="rtl"
                  lang="ar"
                  optional
                />
              )}
              <TextField
                label={t('products.sku')}
                value={f.sku}
                onChange={(e) => set('sku', e.target.value)}
                error={err('sku')}
                hint={t('products.skuHint')}
                ltr
                optional
              />
              <SelectField label={t('products.unit')} value={f.unit_id} onChange={(e) => set('unit_id', e.target.value)}>
                {units.data
                  ?.filter((u) => u.is_active)
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {name(u.name_en, u.name_ar)}
                    </option>
                  ))}
              </SelectField>
              <SelectField
                label={t('products.category')}
                value={f.category_id}
                onChange={(e) => set('category_id', e.target.value)}
                optional
              >
                <option value="">{t('products.noCategory')}</option>
                {categories.data
                  ?.filter((c) => c.is_active || c.id === f.category_id)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {name(c.name_en, c.name_ar)}
                    </option>
                  ))}
              </SelectField>
              <SelectField
                label={t('products.brand')}
                value={f.brand_id}
                onChange={(e) => set('brand_id', e.target.value)}
                optional
              >
                <option value="">{t('products.noBrand')}</option>
                {brands.data
                  ?.filter((b) => b.is_active || b.id === f.brand_id)
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
              </SelectField>
            </div>
            <TextArea
              label={t('products.description')}
              value={f.description}
              onChange={(e) => set('description', e.target.value)}
              optional
            />
            <Checkbox label={t('common.active')} checked={f.is_active} onChange={(e) => set('is_active', e.target.checked)} />
          </Card>

          <Card className="space-y-4">
            <h2 className="font-semibold">{t('products.pricing')}</h2>
            <div className="grid gap-4 sm:grid-cols-3">
              <TextField
                label={t('products.sellingPrice')}
                inputMode="decimal"
                ltr
                value={f.selling_price}
                onChange={(e) => set('selling_price', e.target.value)}
                error={err('selling_price')}
              />
              <TextField
                label={t('products.wholesalePrice')}
                inputMode="decimal"
                ltr
                value={f.wholesale_price}
                onChange={(e) => set('wholesale_price', e.target.value)}
                error={err('wholesale_price')}
                optional
              />
              <TextField
                label={t('products.purchasePrice')}
                inputMode="decimal"
                ltr
                value={f.purchase_price}
                onChange={(e) => set('purchase_price', e.target.value)}
                error={err('purchase_price')}
                hint={t('products.purchasePriceHint')}
                optional
              />
              <SelectField label={t('products.taxCode')} value={f.tax_code} onChange={(e) => set('tax_code', e.target.value)}>
                {taxes.data?.map((x) => (
                  <option key={x.code} value={x.code}>
                    {name(x.name_en, x.name_ar)} ({x.rate}%)
                  </option>
                ))}
              </SelectField>
            </div>
            <Checkbox
              label={t('products.priceIncludesVat')}
              checked={f.price_includes_vat}
              onChange={(e) => set('price_includes_vat', e.target.checked)}
            />
            <Checkbox
              label={t('products.openPrice')}
              checked={f.open_price}
              onChange={(e) => set('open_price', e.target.checked)}
            />
            <p className="-mt-2 text-xs text-slate-500">{t('products.openPriceHelp')}</p>
          </Card>

          <Card className="space-y-4">
            <h2 className="font-semibold">{t('products.stockAndWarranty')}</h2>
            <Checkbox
              label={t('products.trackStock')}
              checked={f.track_stock}
              disabled={locked}
              onChange={(e) => set('track_stock', e.target.checked)}
            />
            <div className="grid gap-4 sm:grid-cols-3">
              <TextField
                label={t('products.minStock')}
                inputMode="decimal"
                ltr
                value={f.min_stock}
                onChange={(e) => set('min_stock', e.target.value)}
                error={err('min_stock')}
                hint={t('products.minStockHint')}
              />
              <TextField
                label={t('products.warrantyMonths')}
                inputMode="numeric"
                ltr
                value={f.warranty_months}
                onChange={(e) => set('warranty_months', e.target.value)}
                error={err('warranty_months')}
                optional
              />
              <TextField
                label={t('products.warrantyNotes')}
                value={f.warranty_notes}
                onChange={(e) => set('warranty_notes', e.target.value)}
                optional
              />
            </div>
          </Card>

          <Card className="space-y-4">
            <h2 className="font-semibold">{t('products.image')}</h2>
            <ProductImage path={f.image_path} />
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex min-h-11 cursor-pointer items-center rounded-lg px-4 text-sm font-semibold text-brand-700 ring-1 ring-slate-300 hover:bg-slate-50">
                {upload.isPending ? t('common.loading') : t('products.uploadImage')}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="sr-only"
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    if (!file) return
                    if (file.size > 2 * 1024 * 1024) return setServerError(t('errors.image_too_large'))
                    upload.mutate(file)
                  }}
                />
              </label>
              {f.image_path && (
                <Button type="button" variant="ghost" onClick={() => set('image_path', null)}>
                  {t('products.removeImage')}
                </Button>
              )}
            </div>
          </Card>

          <Card className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">{t('products.variantsAndBarcodes')}</h2>
              <Checkbox
                label={t('products.hasVariants')}
                checked={f.has_variants}
                disabled={locked}
                onChange={(e) => {
                  set('has_variants', e.target.checked)
                  if (e.target.checked && f.variants.length === 0)
                    set('variants', [
                      {
                        sku: f.sku.trim() ? `${f.sku.trim()}-1` : '',
                        name_en: '',
                        name_ar: '',
                        selling_price: '',
                        purchase_price: '',
                        barcodes: '',
                        is_active: true,
                      },
                    ])
                }}
              />
            </div>
            {locked && <p className="text-xs text-slate-500">{t('products.lockedVariantMode')}</p>}

            {!f.has_variants ? (
              <div className="space-y-2">
                <div className="flex flex-wrap gap-2">
                  {f.barcodes.map((c) => (
                    <span key={c} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-3 py-1">
                      <Code>{c}</Code>
                      {editable && (
                        <button
                          type="button"
                          className="ms-1 text-slate-500 hover:text-red-600"
                          aria-label={`${t('common.remove')} ${c}`}
                          onClick={() =>
                            set(
                              'barcodes',
                              f.barcodes.filter((x) => x !== c),
                            )
                          }
                        >
                          ×
                        </button>
                      )}
                    </span>
                  ))}
                  {f.barcodes.length === 0 && <span className="text-sm text-slate-500">{t('products.noBarcodes')}</span>}
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-48 flex-1">
                    <TextField
                      label={t('products.addBarcode')}
                      value={newCode}
                      ltr
                      onChange={(e) => setNewCode(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          addCode()
                        }
                      }}
                      hint={t('products.scanHint')}
                    />
                  </div>
                  <Button type="button" variant="secondary" onClick={addCode}>
                    {t('common.add')}
                  </Button>
                  <Button type="button" variant="secondary" loading={generate.isPending} onClick={() => generate.mutate()}>
                    {t('products.generateBarcode')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {err('variants') && <Alert>{err('variants')}</Alert>}
                {f.variants.map((v, i) => (
                  <div key={v.id ?? i} className="grid gap-3 rounded-xl p-3 ring-1 ring-slate-200 sm:grid-cols-6">
                    <TextField
                      label={t('products.sku')}
                      ltr
                      value={v.sku}
                      onChange={(e) => setVariant(i, { sku: e.target.value })}
                    />
                    <TextField
                      label={t('products.variantName')}
                      value={v.name_en}
                      onChange={(e) => setVariant(i, { name_en: e.target.value })}
                    />
                    {arabic && (
                      <TextField
                        label={t('common.nameAr')}
                        dir="rtl"
                        value={v.name_ar}
                        onChange={(e) => setVariant(i, { name_ar: e.target.value })}
                        optional
                      />
                    )}
                    <TextField
                      label={t('products.sellingPrice')}
                      inputMode="decimal"
                      ltr
                      value={v.selling_price}
                      placeholder={f.selling_price}
                      onChange={(e) => setVariant(i, { selling_price: e.target.value })}
                      hint={t('products.variantPriceHint')}
                    />
                    <TextField
                      label={t('products.purchasePrice')}
                      inputMode="decimal"
                      ltr
                      value={v.purchase_price}
                      onChange={(e) => setVariant(i, { purchase_price: e.target.value })}
                      optional
                    />
                    <TextField
                      label={t('products.barcodes')}
                      ltr
                      value={v.barcodes}
                      onChange={(e) => setVariant(i, { barcodes: e.target.value })}
                      hint={t('products.barcodesHint')}
                      optional
                    />
                    <div className="flex items-center justify-between gap-2 sm:col-span-6">
                      <Checkbox
                        label={t('common.active')}
                        checked={v.is_active}
                        onChange={(e) => setVariant(i, { is_active: e.target.checked })}
                      />
                      {!v.id && (
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() =>
                            set(
                              'variants',
                              f.variants.filter((_, j) => j !== i),
                            )
                          }
                        >
                          {t('common.remove')}
                        </Button>
                      )}
                    </div>
                    {errors[`variant_${i}`] && (
                      <p className="text-xs text-red-600 sm:col-span-6" role="alert">
                        {t(`errors.${errors[`variant_${i}`]}`)}
                      </p>
                    )}
                  </div>
                ))}
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    set('variants', [
                      ...f.variants,
                      {
                        sku: f.sku.trim() ? `${f.sku.trim()}-${f.variants.length + 1}` : '',
                        name_en: '',
                        name_ar: '',
                        selling_price: '',
                        purchase_price: '',
                        barcodes: '',
                        is_active: true,
                      },
                    ])
                  }
                >
                  {t('products.addVariant')}
                </Button>
              </div>
            )}
          </Card>
        </fieldset>

        {detail && detail.stock.length > 0 && <StockByBranch detail={detail} />}

        {serverError && <Alert>{serverError}</Alert>}
        {saved && <Alert tone="success">{t('common.saved')}</Alert>}
        {Object.keys(errors).length > 0 && <Alert>{t('errors.fix_form')}</Alert>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => navigate('/products')}>
            {t('common.back')}
          </Button>
          {editable && (
            <Button type="submit" loading={save.isPending}>
              {t('common.save')}
            </Button>
          )}
        </div>
      </form>
    </AppLayout>
  )
}

function StockByBranch({ detail }: { detail: ProductDetail }) {
  const { t } = useTranslation()
  const name = useLocalName()
  const { businessId } = useBusiness()
  const branches = useQuery({ queryKey: ['branches', businessId], queryFn: () => catalogService.branches(businessId) })
  const branchName = (id: string) => {
    const b = branches.data?.find((x) => x.id === id)
    return b ? name(b.name_en, b.name_ar) : ''
  }
  const variantName = (id: string | null) => {
    const v = detail.variants.find((x) => x.id === id)
    return v ? name(v.name_en, v.name_ar ?? null) : ''
  }
  return (
    <Card>
      <h2 className="mb-3 font-semibold">{t('products.onHand')}</h2>
      <ul className="space-y-1 text-sm">
        {detail.stock.map((s) => (
          <li key={`${s.branch_id}-${s.variant_id}`} className="flex justify-between gap-3">
            <span>
              {branchName(s.branch_id)}
              {s.variant_id && <span className="text-slate-500"> · {variantName(s.variant_id)}</span>}
            </span>
            <QtyText value={s.on_hand} className={Money.of(s.on_hand).isNegative() ? 'font-semibold text-red-700' : ''} />
          </li>
        ))}
      </ul>
    </Card>
  )
}

function ProductImage({ path }: { path: string | null }) {
  const { t } = useTranslation()
  const url = useQuery({
    queryKey: ['image', path],
    queryFn: () => catalogService.imageUrl(path!),
    enabled: Boolean(path),
    staleTime: 30 * 60_000,
  })
  if (!path) return <p className="text-sm text-slate-500">{t('products.noImage')}</p>
  if (!url.data) return <div className="size-32 animate-pulse rounded-xl bg-slate-100" />
  return <img src={url.data} alt="" className="size-32 rounded-xl object-cover ring-1 ring-slate-200" />
}

// ---------------------------------------------------------------------------
// Categories & brands
// ---------------------------------------------------------------------------
export function CatalogMastersPage() {
  const { t } = useTranslation()
  return (
    <AppLayout>
      <PageHeader title={t('catalog.title')} />
      <CatalogNav />
      <div className="grid gap-4 lg:grid-cols-2">
        <CategoriesCard />
        <BrandsCard />
      </div>
    </AppLayout>
  )
}

function CategoriesCard() {
  const { t } = useTranslation()
  const name = useLocalName()
  const arabic = useArabicDocs()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId, canWrite } = useBusiness()
  const categories = useCategories(businessId)
  const [edit, setEdit] = useState<{
    id?: string
    name_en: string
    name_ar: string
    parent_id: string
    is_active: boolean
  } | null>(null)
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: () => catalogService.saveCategory({ ...edit!, business_id: businessId }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['categories', businessId] })
      setEdit(null)
    },
    onError: (e) => setError(errorText(e)),
  })
  const parentName = (id: string | null) => {
    const p = categories.data?.find((c) => c.id === id)
    return p ? name(p.name_en, p.name_ar) : ''
  }

  return (
    <Card className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">{t('catalog.categories')}</h2>
        {canWrite('product.write') && (
          <Button variant="secondary" onClick={() => setEdit({ name_en: '', name_ar: '', parent_id: '', is_active: true })}>
            {t('catalog.addCategory')}
          </Button>
        )}
      </div>
      {categories.data?.length === 0 && <EmptyState>{t('catalog.noCategories')}</EmptyState>}
      <ul className="divide-y divide-slate-100">
        {categories.data?.map((c) => (
          <li key={c.id} className="flex min-h-11 items-center justify-between gap-3">
            <span>
              {c.parent_id && <span className="text-slate-500">{parentName(c.parent_id)} › </span>}
              {name(c.name_en, c.name_ar)}
              {!c.is_active && <Badge>{t('common.inactive')}</Badge>}
            </span>
            {canWrite('product.write') && (
              <Button
                variant="ghost"
                onClick={() =>
                  setEdit({
                    id: c.id,
                    name_en: c.name_en,
                    name_ar: c.name_ar ?? '',
                    parent_id: c.parent_id ?? '',
                    is_active: c.is_active,
                  })
                }
              >
                {t('common.edit')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      <Modal open={edit !== null} title={edit?.id ? t('common.edit') : t('catalog.addCategory')} onClose={() => setEdit(null)}>
        {edit && (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault()
              setError('')
              if (edit.name_en.trim()) save.mutate()
            }}
          >
            <TextField
              label={t('common.nameEn')}
              value={edit.name_en}
              onChange={(e) => setEdit({ ...edit, name_en: e.target.value })}
              required
            />
            {arabic && (
              <TextField
                label={t('common.nameAr')}
                dir="rtl"
                value={edit.name_ar}
                onChange={(e) => setEdit({ ...edit, name_ar: e.target.value })}
                optional
              />
            )}
            <SelectField
              label={t('catalog.parent')}
              value={edit.parent_id}
              onChange={(e) => setEdit({ ...edit, parent_id: e.target.value })}
            >
              <option value="">{t('catalog.none')}</option>
              {categories.data
                ?.filter((c) => c.id !== edit.id && !c.parent_id)
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    {name(c.name_en, c.name_ar)}
                  </option>
                ))}
            </SelectField>
            <Checkbox
              label={t('common.active')}
              checked={edit.is_active}
              onChange={(e) => setEdit({ ...edit, is_active: e.target.checked })}
            />
            {error && <Alert>{error}</Alert>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setEdit(null)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" loading={save.isPending}>
                {t('common.save')}
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </Card>
  )
}

function BrandsCard() {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId, canWrite } = useBusiness()
  const brands = useBrands(businessId)
  const [edit, setEdit] = useState<{ id?: string; name: string; is_active: boolean } | null>(null)
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: () => catalogService.saveBrand({ ...edit!, business_id: businessId }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['brands', businessId] })
      setEdit(null)
    },
    onError: (e) => setError(errorText(e)),
  })

  return (
    <Card className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">{t('catalog.brands')}</h2>
        {canWrite('product.write') && (
          <Button
            variant="secondary"
            onClick={() => {
              setError('')
              setEdit({ name: '', is_active: true })
            }}
          >
            {t('catalog.addBrand')}
          </Button>
        )}
      </div>
      {brands.data?.length === 0 && <EmptyState>{t('catalog.noBrands')}</EmptyState>}
      <ul className="divide-y divide-slate-100">
        {brands.data?.map((b) => (
          <li key={b.id} className="flex min-h-11 items-center justify-between gap-3">
            <span>
              {b.name} {!b.is_active && <Badge>{t('common.inactive')}</Badge>}
            </span>
            {canWrite('product.write') && (
              <Button variant="ghost" onClick={() => setEdit({ id: b.id, name: b.name, is_active: b.is_active })}>
                {t('common.edit')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      <Modal open={edit !== null} title={edit?.id ? t('common.edit') : t('catalog.addBrand')} onClose={() => setEdit(null)}>
        {edit && (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault()
              if (edit.name.trim()) save.mutate()
            }}
          >
            <TextField
              label={t('common.name')}
              value={edit.name}
              onChange={(e) => setEdit({ ...edit, name: e.target.value })}
              required
            />
            <Checkbox
              label={t('common.active')}
              checked={edit.is_active}
              onChange={(e) => setEdit({ ...edit, is_active: e.target.checked })}
            />
            {error && <Alert>{error}</Alert>}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setEdit(null)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" loading={save.isPending}>
                {t('common.save')}
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </Card>
  )
}
