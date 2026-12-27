import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useBranches, useBusiness, useLocalName } from '../app/business'
import { AppLayout } from '../app/layouts'
import { useErrorText } from '../components/hooks'
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Modal,
  MoneyText,
  PageHeader,
  SelectField,
  Spinner,
  TextField,
} from '../components/ui'
import { restaurantService, type KitchenStation, type MenuData } from '../data/api/restaurant'
import { supabase } from '../data/api/supabaseClient'
import { unwrap } from '../data/api/services'
import type { MenuGroup } from '../domain/menu'
import { useMenu } from '../lib/offline/menu'
import { HELPER_DOWNLOAD, helperStatus, printTicket } from '../lib/print/helper'
import type { KitchenPrinter } from '../data/api/restaurant'
import { CatalogNav } from './products'

const PRICE = /^\d{1,4}(\.\d{1,3})?$/
const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/

const useMenuProducts = (businessId: string) =>
  useQuery({
    queryKey: ['menu-products', businessId],
    queryFn: async () =>
      ((await unwrap(
        supabase
          .from('products')
          .select('id, name_en, name_ar')
          .eq('business_id', businessId)
          .eq('is_active', true)
          .order('name_en')
          .limit(1000),
      )) ?? []) as { id: string; name_en: string; name_ar: string | null }[],
  })

// ---------------------------------------------------------------------------
// Menu options (Products › Menu options)
// ---------------------------------------------------------------------------
export function MenuOptionsPage() {
  const { t } = useTranslation()
  const name = useLocalName()
  const errorText = useErrorText()
  const { businessId, canWrite } = useBusiness()
  const menu = useMenu(businessId)
  const [editing, setEditing] = useState<MenuGroup | 'new' | null>(null)
  const canEdit = canWrite('product.write')

  const rule = (g: MenuGroup) =>
    g.min_select === g.max_select
      ? t('restaurant.chooseExactly', { n: g.max_select })
      : g.min_select > 0
        ? t('restaurant.chooseBetween', { min: g.min_select, max: g.max_select })
        : t('restaurant.chooseUpTo', { n: g.max_select })

  return (
    <AppLayout>
      <PageHeader
        title={t('restaurant.optionsTitle')}
        actions={canEdit && <Button onClick={() => setEditing('new')}>{t('restaurant.newGroup')}</Button>}
      />
      <CatalogNav />
      <p className="mb-3 text-sm text-slate-600">{t('restaurant.optionsHelp')}</p>
      {menu.isError && <Alert>{errorText(menu.error)}</Alert>}
      {!menu.data ? (
        <Spinner />
      ) : menu.data.groups.length === 0 ? (
        <EmptyState>{t('restaurant.noGroups')}</EmptyState>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {menu.data.groups.map((g) => {
            const products = menu.data.links.filter((l) => l.group_id === g.id).length
            return (
              <Card key={g.id}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="font-semibold">
                      {name(g.name_en, g.name_ar)} {!g.is_active && <Badge>{t('common.inactive')}</Badge>}
                    </h2>
                    <p className="text-xs text-slate-500">
                      {rule(g)} · {t('restaurant.productsCount', { count: products })}
                    </p>
                  </div>
                  {canEdit && (
                    <Button variant="secondary" onClick={() => setEditing(g)}>
                      {t('common.edit')}
                    </Button>
                  )}
                </div>
                <ul className="mt-2 flex flex-wrap gap-1.5 text-sm">
                  {g.options
                    .filter((o) => o.is_active)
                    .map((o) => (
                      <li key={o.id} className="rounded-full bg-slate-100 px-2.5 py-0.5">
                        {name(o.name_en, o.name_ar)}
                        {Number(o.price_delta) > 0 && (
                          <span className="text-slate-500">
                            {' '}
                            +<MoneyText value={o.price_delta} />
                          </span>
                        )}
                      </li>
                    ))}
                </ul>
              </Card>
            )
          })}
        </div>
      )}
      {editing && menu.data && (
        <GroupModal group={editing === 'new' ? null : editing} menu={menu.data} onClose={() => setEditing(null)} />
      )}
    </AppLayout>
  )
}

type OptionRow = { id?: string; name_en: string; name_ar: string; price_delta: string }

function GroupModal({ group, menu, onClose }: { group: MenuGroup | null; menu: MenuData; onClose: () => void }) {
  const { t } = useTranslation()
  const name = useLocalName()
  const errorText = useErrorText()
  const qc = useQueryClient()
  const { businessId } = useBusiness()
  const products = useMenuProducts(businessId)
  const [nameEn, setNameEn] = useState(group?.name_en ?? '')
  const [nameAr, setNameAr] = useState(group?.name_ar ?? '')
  const [min, setMin] = useState(String(group?.min_select ?? 0))
  const [max, setMax] = useState(String(group?.max_select ?? 1))
  const [active, setActive] = useState(group?.is_active ?? true)
  const [options, setOptions] = useState<OptionRow[]>(
    group
      ? group.options
          .filter((o) => o.is_active)
          .map((o) => ({ id: o.id, name_en: o.name_en, name_ar: o.name_ar ?? '', price_delta: o.price_delta }))
      : [{ name_en: '', name_ar: '', price_delta: '0' }],
  )
  const before = new Set(group ? menu.links.filter((l) => l.group_id === group.id).map((l) => l.product_id) : [])
  const [offered, setOffered] = useState<Set<string>>(before)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const minN = Number(min)
  const maxN = Number(max)
  const rows = options.filter((o) => o.name_en.trim())
  const invalid =
    !nameEn.trim() ||
    rows.length === 0 ||
    !Number.isInteger(minN) ||
    !Number.isInteger(maxN) ||
    minN < 0 ||
    maxN < 1 ||
    minN > maxN ||
    maxN > 20 ||
    rows.some((o) => !PRICE.test(o.price_delta || '0'))

  const setRow = (i: number, patch: Partial<OptionRow>) => setOptions(options.map((o, j) => (j === i ? { ...o, ...patch } : o)))

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (invalid) return
    setBusy(true)
    setError('')
    try {
      const id = await restaurantService.saveGroup({
        ...(group ? { id: group.id } : {}),
        business_id: businessId,
        name_en: nameEn.trim(),
        name_ar: nameAr.trim() || null,
        min_select: minN,
        max_select: maxN,
        sort_order: group?.sort_order ?? menu.groups.length,
        is_active: active,
        options: rows.map((o) => ({
          ...(o.id ? { id: o.id } : {}),
          name_en: o.name_en.trim(),
          name_ar: o.name_ar.trim() || null,
          price_delta: o.price_delta || '0',
        })),
      })
      // Each product keeps its other groups; this one is added at the end or taken out.
      const changed = [...new Set([...before, ...offered])].filter((p) => before.has(p) !== offered.has(p))
      for (const productId of changed) {
        const current = menu.links
          .filter((l) => l.product_id === productId && l.group_id !== id)
          .sort((a, b) => a.sort_order - b.sort_order)
          .map((l) => l.group_id)
        await restaurantService.setProductGroups(businessId, productId, offered.has(productId) ? [...current, id] : current)
      }
      await qc.invalidateQueries({ queryKey: ['menu', businessId] })
      onClose()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open title={group ? t('restaurant.editGroup') : t('restaurant.newGroup')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => void submit(e)}>
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            label={t('restaurant.groupName')}
            placeholder={t('restaurant.groupNameHint')}
            value={nameEn}
            maxLength={60}
            onChange={(e) => setNameEn(e.target.value)}
            required
          />
          <TextField
            label={t('restaurant.groupNameAr')}
            value={nameAr}
            maxLength={60}
            optional
            dir="rtl"
            onChange={(e) => setNameAr(e.target.value)}
          />
          <TextField
            label={t('restaurant.minSelect')}
            hint={t('restaurant.minHint')}
            inputMode="numeric"
            value={min}
            onChange={(e) => setMin(e.target.value.replace(/\D/g, ''))}
          />
          <TextField
            label={t('restaurant.maxSelect')}
            inputMode="numeric"
            value={max}
            onChange={(e) => setMax(e.target.value.replace(/\D/g, ''))}
          />
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">{t('restaurant.options')}</legend>
          {options.map((o, i) => (
            <div key={o.id ?? `new-${i}`} className="grid grid-cols-[1fr_6rem_auto] items-end gap-2">
              <TextField
                label={t('restaurant.optionName')}
                value={o.name_en}
                maxLength={60}
                onChange={(e) => setRow(i, { name_en: e.target.value })}
              />
              <TextField
                label={t('restaurant.extraPrice')}
                inputMode="decimal"
                ltr
                value={o.price_delta}
                error={PRICE.test(o.price_delta || '0') ? undefined : t('errors.invalid_price')}
                onChange={(e) => setRow(i, { price_delta: e.target.value.replace(/[^\d.]/g, '') })}
              />
              <Button
                type="button"
                variant="ghost"
                aria-label={t('common.remove')}
                onClick={() => setOptions(options.filter((_, j) => j !== i))}
              >
                ✕
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="secondary"
            onClick={() => setOptions([...options, { name_en: '', name_ar: '', price_delta: '0' }])}
          >
            {t('restaurant.addOption')}
          </Button>
        </fieldset>
        <fieldset className="space-y-1">
          <legend className="text-sm font-semibold">{t('restaurant.offeredWith')}</legend>
          {!products.data ? (
            <Spinner />
          ) : (
            <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2">
              {products.data.map((p) => (
                <Checkbox
                  key={p.id}
                  label={name(p.name_en, p.name_ar)}
                  checked={offered.has(p.id)}
                  onChange={(e) => {
                    const next = new Set(offered)
                    if (e.target.checked) next.add(p.id)
                    else next.delete(p.id)
                    setOffered(next)
                  }}
                />
              ))}
            </div>
          )}
        </fieldset>
        <Checkbox label={t('restaurant.groupActive')} checked={active} onChange={(e) => setActive(e.target.checked)} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" disabled={invalid || busy}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

// ---------------------------------------------------------------------------
// Kitchen stations (Settings, Restaurant edition)
// ---------------------------------------------------------------------------
export function KitchenStationsCard() {
  const { t } = useTranslation()
  const name = useLocalName()
  const errorText = useErrorText()
  const { businessId } = useBusiness()
  const branches = useBranches(businessId)
  const menu = useMenu(businessId)
  const [branchId, setBranchId] = useState('')
  const [editing, setEditing] = useState<KitchenStation | 'new' | null>(null)
  const branch = branchId || branches.data?.[0]?.id || ''

  return (
    <Card>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">{t('restaurant.stationsTitle')}</h2>
          <p className="text-sm text-slate-600">{t('restaurant.stationsHelp')}</p>
        </div>
        <Button variant="secondary" onClick={() => setEditing('new')} disabled={!branch}>
          {t('restaurant.addStation')}
        </Button>
      </div>
      <HelperStatus />
      {(branches.data?.length ?? 0) > 1 && (
        <div className="mt-3 max-w-xs">
          <SelectField label={t('pos.branchLabel')} value={branch} onChange={(e) => setBranchId(e.target.value)}>
            {branches.data?.map((b) => (
              <option key={b.id} value={b.id}>
                {name(b.name_en, b.name_ar)}
              </option>
            ))}
          </SelectField>
        </div>
      )}
      {menu.isError && <Alert>{errorText(menu.error)}</Alert>}
      {menu.data && menu.data.stations.length === 0 && (
        <p className="mt-3 text-sm text-slate-500">{t('restaurant.noStations')}</p>
      )}
      <ul className="mt-3 divide-y divide-slate-100">
        {menu.data?.stations.map((s) => {
          const printer = menu.data.printers.find((p) => p.station_id === s.id && p.branch_id === branch)
          const cats = menu.data.categories.filter((c) => c.kitchen_station_id === s.id)
          return (
            <li key={s.id} className="flex items-start justify-between gap-2 py-2">
              <div className="text-sm">
                <div className="font-medium">
                  {s.name} {!s.is_active && <Badge>{t('common.inactive')}</Badge>}
                </div>
                <div className="text-slate-500">
                  {cats.length ? cats.map((c) => name(c.name_en, c.name_ar)).join(', ') : t('restaurant.noCategories')}
                </div>
                <div className="text-slate-500" dir="ltr">
                  {printer ? `${printer.host}:${printer.port} · ${printer.paper_width} mm` : t('restaurant.noPrinter')}
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <Button variant="ghost" onClick={() => setEditing(s)}>
                  {t('common.edit')}
                </Button>
                {printer && s.is_active && <TestPrint station={s.name} printer={printer} />}
              </div>
            </li>
          )
        })}
      </ul>
      {editing && menu.data && (
        <StationModal
          station={editing === 'new' ? null : editing}
          branchId={branch}
          menu={menu.data}
          onClose={() => setEditing(null)}
        />
      )}
    </Card>
  )
}

function StationModal({
  station,
  branchId,
  menu,
  onClose,
}: {
  station: KitchenStation | null
  branchId: string
  menu: MenuData
  onClose: () => void
}) {
  const { t } = useTranslation()
  const name = useLocalName()
  const errorText = useErrorText()
  const qc = useQueryClient()
  const { businessId } = useBusiness()
  const printer = station ? menu.printers.find((p) => p.station_id === station.id && p.branch_id === branchId) : undefined
  const [stationName, setStationName] = useState(station?.name ?? '')
  const [cats, setCats] = useState<Set<string>>(
    new Set(station ? menu.categories.filter((c) => c.kitchen_station_id === station.id).map((c) => c.id) : []),
  )
  const [host, setHost] = useState(printer?.host ?? '')
  const [port, setPort] = useState(String(printer?.port ?? 9100))
  const [width, setWidth] = useState<58 | 80>(printer?.paper_width ?? 80)
  const [copies, setCopies] = useState(String(printer?.copies ?? 1))
  const [active, setActive] = useState(station?.is_active ?? true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const portN = Number(port)
  const hostOk = !host.trim() || HOST.test(host.trim())
  const invalid = !stationName.trim() || !hostOk || !(portN >= 1 && portN <= 65535) || !['1', '2', '3'].includes(copies)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (invalid) return
    setBusy(true)
    setError('')
    try {
      await restaurantService.saveStation({
        ...(station ? { id: station.id } : {}),
        business_id: businessId,
        branch_id: branchId,
        name: stationName.trim(),
        sort_order: station?.sort_order ?? menu.stations.length,
        is_active: active,
        category_ids: [...cats],
        printer: host.trim() ? { host: host.trim(), port: portN, paper_width: width, copies: Number(copies) } : null,
      })
      await qc.invalidateQueries({ queryKey: ['menu', businessId] })
      onClose()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  // A category already printed at another station moves here when ticked.
  const otherStation = (stationId: string | null) => menu.stations.find((s) => s.id === stationId && s.id !== station?.id)

  return (
    <Modal open title={station ? t('restaurant.editStation') : t('restaurant.addStation')} onClose={onClose}>
      <form className="space-y-4" onSubmit={(e) => void submit(e)}>
        {error && <Alert>{error}</Alert>}
        <TextField
          label={t('restaurant.stationName')}
          placeholder={t('restaurant.stationNameHint')}
          maxLength={40}
          value={stationName}
          onChange={(e) => setStationName(e.target.value)}
          required
        />
        <fieldset className="space-y-1">
          <legend className="text-sm font-semibold">{t('restaurant.stationCategories')}</legend>
          {menu.categories.filter((c) => c.is_active).length === 0 && (
            <p className="text-sm text-slate-500">{t('restaurant.noCategoriesYet')}</p>
          )}
          {menu.categories
            .filter((c) => c.is_active)
            .map((c) => {
              const other = otherStation(c.kitchen_station_id)
              return (
                <Checkbox
                  key={c.id}
                  label={name(c.name_en, c.name_ar)}
                  hint={other && !cats.has(c.id) ? t('restaurant.printsAt', { station: other.name }) : undefined}
                  checked={cats.has(c.id)}
                  onChange={(e) => {
                    const next = new Set(cats)
                    if (e.target.checked) next.add(c.id)
                    else next.delete(c.id)
                    setCats(next)
                  }}
                />
              )
            })}
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">{t('restaurant.printer')}</legend>
          <p className="text-xs text-slate-500">{t('restaurant.printerHelp')}</p>
          <div className="grid grid-cols-[1fr_6rem] gap-2">
            <TextField
              label={t('restaurant.printerAddress')}
              placeholder="192.168.1.50"
              ltr
              value={host}
              error={hostOk ? undefined : t('errors.invalid_printer')}
              onChange={(e) => setHost(e.target.value)}
            />
            <TextField
              label={t('restaurant.port')}
              inputMode="numeric"
              ltr
              value={port}
              onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))}
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <SelectField
              label={t('restaurant.paper')}
              value={String(width)}
              onChange={(e) => setWidth(e.target.value === '58' ? 58 : 80)}
            >
              <option value="80">80 mm</option>
              <option value="58">58 mm</option>
            </SelectField>
            <SelectField label={t('restaurant.copies')} value={copies} onChange={(e) => setCopies(e.target.value)}>
              <option value="1">1</option>
              <option value="2">2</option>
              <option value="3">3</option>
            </SelectField>
          </div>
        </fieldset>
        <Checkbox label={t('restaurant.stationActive')} checked={active} onChange={(e) => setActive(e.target.checked)} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" disabled={invalid || busy}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}

/** Whether the PocketAcc Print helper runs on this PC, with the download when it does not. */
function HelperStatus() {
  const { t } = useTranslation()
  const [status, setStatus] = useState<{ ok: boolean; version?: string } | null>(null)
  const check = () => {
    setStatus(null)
    void helperStatus().then(setStatus)
  }
  useEffect(() => {
    void helperStatus().then(setStatus)
  }, [])
  if (!status) return <p className="mt-3 text-sm text-slate-500">{t('restaurant.helperChecking')}</p>
  if (status.ok)
    return <p className="mt-3 text-sm text-emerald-700">{t('restaurant.helperOk', { version: status.version ?? '' })}</p>
  return (
    <div className="mt-3">
      <Alert tone="warning">
        <p>{t('restaurant.helperMissing')}</p>
        <ol className="mt-1 list-decimal ps-5">
          <li>
            <a href={HELPER_DOWNLOAD} className="font-semibold underline">
              {t('restaurant.helperDownload')}
            </a>
          </li>
          <li>{t('restaurant.helperRun')}</li>
          <li>{t('restaurant.helperAllow')}</li>
        </ol>
        <Button variant="secondary" className="mt-2" onClick={check}>
          {t('restaurant.helperCheckAgain')}
        </Button>
      </Alert>
    </div>
  )
}

function TestPrint({ station, printer }: { station: string; printer: KitchenPrinter }) {
  const { t } = useTranslation()
  const [state, setState] = useState<'idle' | 'busy' | 'ok' | string>('idle')
  const run = async () => {
    setState('busy')
    try {
      await printTicket(
        printer,
        {
          station,
          orderNumber: '0',
          orderType: null,
          orderRef: t('restaurant.testTicket'),
          invoice: 'TEST',
          at: new Date(),
          lines: [{ product_id: 'test', qty: '1', name: 'PocketAcc', name_ar: 'تجربة الطباعة', options: [], note: null }],
        },
        (type) => t(`restaurant.types.${type}`),
      )
      setState('ok')
    } catch (e) {
      setState(e instanceof Error ? e.message : 'print_failed')
    }
  }
  return (
    <div className="text-end text-xs">
      <Button variant="secondary" disabled={state === 'busy'} onClick={() => void run()}>
        {t('restaurant.testPrint')}
      </Button>
      {state === 'ok' && <div className="text-emerald-700">{t('restaurant.printed')}</div>}
      {state !== 'idle' && state !== 'busy' && state !== 'ok' && (
        <div className="text-red-700">{t(`restaurant.printErrors.${state}`)}</div>
      )}
    </div>
  )
}
