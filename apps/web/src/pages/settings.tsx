import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useBranches, useBusiness, useBusinessProfile } from '../app/business'
import { arabicDocs } from '../domain/receipt'
import { AppLayout } from '../app/layouts'
import { DocumentDesignCard } from '../components/DocumentDesign'
import { PosButtonsCard } from '../components/PosButtonsCard'
import { KitchenStationsCard } from './restaurant'
import { useDebounced, useErrorText } from '../components/hooks'
import {
  Alert,
  Button,
  Card,
  Checkbox,
  PageHeader,
  SelectField,
  Spinner,
  SupportText,
  TextArea,
  TextField,
} from '../components/ui'
import { AppError } from '../data/api/errors'
import { salesService, type BusinessProfile, type NumberingSetting, type ReceiptPaper } from '../data/api/sales'
import { formatDocumentNumber, templateError } from '../domain/numbering'
import { normalizeMobile } from '../domain/validation'
import { businessAddress, ROOT_DOMAIN, suggestSubdomain, validSubdomain } from '../lib/tenantHost'

export function SettingsPage() {
  const { t } = useTranslation()
  const errorText = useErrorText()
  const { businessId, membership } = useBusiness()
  const profile = useBusinessProfile(businessId)
  // Simple accounts sell outside the app: no sales-screen buttons or cash drawer.
  const simple = membership.edition === 'simple'
  return (
    <AppLayout>
      <PageHeader title={t('settings.title')} />
      {profile.isError && <Alert>{errorText(profile.error)}</Alert>}
      {!profile.data ? (
        <Spinner />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <ProfileCard key={`p-${profile.dataUpdatedAt}`} profile={profile.data} />
          <AddressCard profile={profile.data} />
          <ReceiptCard key={`r-${profile.dataUpdatedAt}`} profile={profile.data} simple={simple} />
          {!simple && <PosButtonsCard key={`b-${profile.dataUpdatedAt}`} profile={profile.data} />}
          {membership.edition === 'restaurant' && (
            <div className="lg:col-span-2">
              <KitchenStationsCard />
            </div>
          )}
          <div className="lg:col-span-2">
            <DocumentDesignCard key={`d-${profile.dataUpdatedAt}`} profile={profile.data} />
          </div>
          <div className="lg:col-span-2">
            <NumberingCard timeZone={profile.data.timezone} />
          </div>
        </div>
      )}
    </AppLayout>
  )
}

function ProfileCard({ profile }: { profile: BusinessProfile }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId, canWrite } = useBusiness()
  const writable = canWrite('business.settings')
  const [f, setF] = useState({
    name_en: profile.name_en,
    name_ar: profile.name_ar ?? '',
    legal_name: profile.legal_name ?? '',
    cr_number: profile.cr_number ?? '',
    vat_registered: profile.vat_registered,
    vat_number: profile.vat_number ?? '',
    mobile: profile.mobile,
    email: profile.email,
    line1: profile.address?.line1 ?? '',
    city: profile.address?.city ?? '',
  })
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null)
  const save = useMutation({
    mutationFn: async () => {
      const mobile = normalizeMobile(f.mobile)
      if (!/^\+[1-9]\d{6,14}$/.test(mobile)) throw new AppError('invalid_mobile')
      if (f.vat_registered && !/^[0-9A-Za-z]{5,20}$/.test(f.vat_number.trim())) throw new AppError('invalid_vat')
      await salesService.updateBusiness(businessId, {
        name_en: f.name_en.trim(),
        name_ar: f.name_ar.trim() || null,
        legal_name: f.legal_name.trim() || null,
        cr_number: f.cr_number.trim() || null,
        vat_registered: f.vat_registered,
        vat_number: f.vat_number.trim().toUpperCase() || null,
        mobile,
        email: f.email.trim().toLowerCase(),
        address: { line1: f.line1.trim() || undefined, city: f.city.trim() || undefined },
      })
    },
    onSuccess: async () => {
      setMsg({ tone: 'success', text: t('common.saved') })
      await qc.invalidateQueries({ queryKey: ['business-profile', businessId] })
    },
    onError: (e) => setMsg({ tone: 'error', text: errorText(e) }),
  })
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setMsg(null)
    save.mutate()
  }
  return (
    <Card>
      <h2 className="mb-3 text-lg font-semibold">{t('settings.profile')}</h2>
      <form className="space-y-3" onSubmit={submit} noValidate>
        <fieldset disabled={!writable} className="space-y-3">
          <TextField label={t('common.nameEn')} value={f.name_en} onChange={set('name_en')} />
          {arabicDocs(profile.settings) && (
            <TextField label={t('common.nameAr')} optional value={f.name_ar} onChange={set('name_ar')} dir="rtl" />
          )}
          <TextField label={t('settings.legalName')} optional value={f.legal_name} onChange={set('legal_name')} />
          <TextField label={t('settings.crNumber')} optional value={f.cr_number} onChange={set('cr_number')} ltr />
          <Checkbox
            label={t('settings.vatRegistered')}
            checked={f.vat_registered}
            onChange={(e) => setF({ ...f, vat_registered: e.target.checked })}
          />
          {f.vat_registered && (
            <TextField label={t('settings.vatNumber')} value={f.vat_number} onChange={set('vat_number')} ltr />
          )}
          <TextField label={t('common.mobile')} value={f.mobile} onChange={set('mobile')} inputMode="tel" ltr />
          <TextField label={t('common.email')} type="email" value={f.email} onChange={set('email')} ltr />
          <TextField label={t('settings.addressLine')} optional value={f.line1} onChange={set('line1')} />
          <TextField label={t('settings.city')} optional value={f.city} onChange={set('city')} />
        </fieldset>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        {writable && (
          <Button type="submit" loading={save.isPending}>
            {t('common.save')}
          </Button>
        )}
      </form>
    </Card>
  )
}

/** The business's own address, e.g. bliss.pocketacc.app: branded sign-in for the owner and staff. */
function AddressCard({ profile }: { profile: BusinessProfile }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId, canWrite } = useBusiness()
  const writable = canWrite('business.settings')
  const current = profile.subdomain ?? null
  const [name, setName] = useState(() => current ?? suggestSubdomain(profile.name_en))
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null)
  const clean = name.trim().toLowerCase()
  const q = useDebounced(clean)
  const valid = validSubdomain(clean)
  const check = useQuery({
    queryKey: ['subdomain-check', businessId, q],
    queryFn: () => salesService.subdomainAvailable(businessId, q),
    enabled: writable && validSubdomain(q) && q !== current,
  })
  const status = !clean || clean === current ? null : !valid ? 'invalid' : q === clean ? (check.data ?? null) : null

  const save = useMutation({
    mutationFn: (value: string) => salesService.setSubdomain(businessId, value),
    onSuccess: async (saved) => {
      setMsg({ tone: 'success', text: t('settings.address.saved', { address: `${saved}.${ROOT_DOMAIN}` }) })
      await qc.invalidateQueries({ queryKey: ['business-profile', businessId] })
    },
    onError: (e) => setMsg({ tone: 'error', text: errorText(e) }),
  })

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setMsg(null)
    if (!valid) return setMsg({ tone: 'error', text: t('errors.invalid_subdomain') })
    // An address is permanent: only PocketAcc support can change it later.
    if (!window.confirm(t('settings.address.confirm', { address: `${clean}.${ROOT_DOMAIN}` }))) return
    save.mutate(clean)
  }

  return (
    <Card>
      <h2 className="font-semibold">{t('settings.address.title')}</h2>
      <p className="mb-3 text-sm text-slate-600">{t('settings.address.help')}</p>
      {current && (
        <p className="mb-3 text-sm">
          {t('settings.address.current')}{' '}
          <a
            href={businessAddress(current)}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-brand-700 underline"
            dir="ltr"
          >
            {current}.{ROOT_DOMAIN}
          </a>
        </p>
      )}
      {current ? (
        <>
          <p className="text-sm text-slate-600">
            <SupportText text={t('settings.address.locked')} />
          </p>
          {msg && (
            <div className="mt-3">
              <Alert tone={msg.tone}>{msg.text}</Alert>
            </div>
          )}
        </>
      ) : (
        <form onSubmit={submit} className="space-y-3" noValidate>
          <label className="block text-sm font-medium text-slate-700" htmlFor="shop-address">
            {t('settings.address.label')}
          </label>
          <div className="flex items-center gap-1" dir="ltr">
            <span className="text-sm text-slate-500">https://</span>
            <input
              id="shop-address"
              className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-base sm:text-sm"
              value={name}
              disabled={!writable}
              maxLength={30}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => {
                setMsg(null)
                setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))
              }}
            />
            <span className="shrink-0 text-sm text-slate-500">.{ROOT_DOMAIN}</span>
          </div>
          {status && (
            <p className={`text-sm ${status === 'ok' ? 'text-emerald-700' : 'text-red-700'}`} role="status">
              {t(`settings.address.status.${status}`)}
            </p>
          )}
          {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
          {writable && (
            <div className="flex flex-wrap gap-2">
              <Button type="submit" loading={save.isPending} disabled={!valid || status === 'taken' || status === 'reserved'}>
                {t('common.save')}
              </Button>
            </div>
          )}
        </form>
      )}
    </Card>
  )
}

function ReceiptCard({ profile, simple }: { profile: BusinessProfile; simple: boolean }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId, canWrite } = useBusiness()
  const canPrint = canWrite('settings.print') || canWrite('business.settings')
  const canGeneral = canWrite('business.settings')
  const s = profile.settings ?? {}
  const [paper, setPaper] = useState<ReceiptPaper>(s.receipt_paper ?? '80mm')
  const [footerEn, setFooterEn] = useState(s.receipt_footer_en ?? '')
  const [footerAr, setFooterAr] = useState(s.receipt_footer_ar ?? '')
  const [showSku, setShowSku] = useState(s.receipt_show_sku === true)
  const [requireSession, setRequireSession] = useState(s.require_cash_session !== false)
  const [arabic, setArabic] = useState(arabicDocs(s))
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null)
  const save = useMutation({
    mutationFn: () =>
      salesService.updateSettings(businessId, {
        ...(canPrint
          ? {
              receipt_paper: paper,
              receipt_footer_en: footerEn.trim(),
              receipt_footer_ar: footerAr.trim(),
              receipt_show_sku: showSku,
            }
          : {}),
        ...(canGeneral ? { require_cash_session: requireSession, documents_arabic: arabic } : {}),
      }),
    onSuccess: async () => {
      setMsg({ tone: 'success', text: t('common.saved') })
      await qc.invalidateQueries({ queryKey: ['business-profile', businessId] })
    },
    onError: (e) => setMsg({ tone: 'error', text: errorText(e) }),
  })
  return (
    <Card>
      <h2 className="mb-3 text-lg font-semibold">{t('settings.receipts')}</h2>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          setMsg(null)
          save.mutate()
        }}
      >
        <fieldset disabled={!canPrint} className="space-y-3">
          <SelectField label={t('settings.paper')} value={paper} onChange={(e) => setPaper(e.target.value as ReceiptPaper)}>
            {(['80mm', '58mm', 'a4'] as const).map((p) => (
              <option key={p} value={p}>
                {t(`settings.paperOptions.${p}`)}
              </option>
            ))}
          </SelectField>
          <TextArea
            label={t('settings.footerEn')}
            optional
            maxLength={300}
            value={footerEn}
            onChange={(e) => setFooterEn(e.target.value)}
          />
          {arabic && (
            <TextArea
              label={t('settings.footerAr')}
              optional
              maxLength={300}
              dir="rtl"
              value={footerAr}
              onChange={(e) => setFooterAr(e.target.value)}
            />
          )}
          <Checkbox label={t('settings.showSku')} checked={showSku} onChange={(e) => setShowSku(e.target.checked)} />
        </fieldset>
        <fieldset disabled={!canGeneral} className="space-y-3">
          <Checkbox
            label={t('settings.arabicDocs')}
            hint={t('settings.arabicDocsHint')}
            checked={arabic}
            onChange={(e) => setArabic(e.target.checked)}
          />
          {!simple && (
            <Checkbox
              label={t('settings.requireSession')}
              checked={requireSession}
              onChange={(e) => setRequireSession(e.target.checked)}
            />
          )}
        </fieldset>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        {(canPrint || canGeneral) && (
          <Button type="submit" loading={save.isPending}>
            {t('common.save')}
          </Button>
        )}
      </form>
    </Card>
  )
}

function NumberingCard({ timeZone }: { timeZone: string }) {
  const { t } = useTranslation()
  const errorText = useErrorText()
  const { businessId, canWrite } = useBusiness()
  const rows = useQuery({ queryKey: ['numbering', businessId], queryFn: () => salesService.numbering(businessId) })
  const branches = useBranches(businessId)
  const branchCode = branches.data?.[0]?.code ?? 'B01'
  const writable = canWrite('settings.numbering')
  return (
    <Card>
      <h2 className="mb-1 text-lg font-semibold">{t('settings.numbering')}</h2>
      <p className="mb-1 text-sm text-slate-600">{t('settings.numberingNote')}</p>
      <p className="mb-3 text-xs text-slate-500" dir="ltr">
        {t('settings.tokensHelp')}
      </p>
      {rows.isError && <Alert>{errorText(rows.error)}</Alert>}
      {!rows.data ? (
        <Spinner />
      ) : (
        <div className="divide-y divide-slate-100">
          {rows.data.map((n) => (
            <NumberingRow
              key={`${n.doc_type}:${n.template}:${n.scope}:${n.reset}:${n.start_value}`}
              row={n}
              writable={writable}
              timeZone={timeZone}
              branchCode={branchCode}
            />
          ))}
        </div>
      )}
    </Card>
  )
}

function NumberingRow({
  row,
  writable,
  timeZone,
  branchCode,
}: {
  row: NumberingSetting
  writable: boolean
  timeZone: string
  branchCode: string
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId } = useBusiness()
  const [f, setF] = useState({ ...row, start_value: String(row.start_value) })
  const [now] = useState(() => new Date())
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null)
  const problem = templateError(f.template, f.scope, f.reset)
  const start = Number(f.start_value)
  const startOk = Number.isInteger(start) && start >= 1
  const dirty =
    f.template !== row.template || f.scope !== row.scope || f.reset !== row.reset || f.start_value !== String(row.start_value)
  const save = useMutation({
    mutationFn: () => salesService.updateNumbering(businessId, { ...f, start_value: start }),
    onSuccess: async () => {
      setMsg({ tone: 'success', text: t('common.saved') })
      await qc.invalidateQueries({ queryKey: ['numbering', businessId] })
    },
    onError: (e) => setMsg({ tone: 'error', text: errorText(e) }),
  })
  const preview = problem ? '—' : formatDocumentNumber(f.template, { seq: startOk ? start : 1, date: now, timeZone, branchCode })
  return (
    <form
      className="grid gap-3 py-3 sm:grid-cols-[10rem_1fr_11rem_9rem_7rem_auto] sm:items-end"
      onSubmit={(e) => {
        e.preventDefault()
        setMsg(null)
        if (!problem && startOk) save.mutate()
      }}
    >
      <div className="text-sm font-medium sm:pb-3">{t(`settings.docTypes.${row.doc_type}`, { defaultValue: row.doc_type })}</div>
      <TextField
        label={t('settings.template')}
        value={f.template}
        disabled={!writable}
        error={problem ? t(`errors.${problem}`) : undefined}
        hint={problem ? undefined : `${t('settings.preview')}: ${preview}`}
        onChange={(e) => setF({ ...f, template: e.target.value.trim() })}
        ltr
      />
      <SelectField
        label={t('settings.scope')}
        value={f.scope}
        disabled={!writable}
        onChange={(e) => setF({ ...f, scope: e.target.value as NumberingSetting['scope'] })}
      >
        <option value="business">{t('settings.scopes.business')}</option>
        <option value="branch">{t('settings.scopes.branch')}</option>
      </SelectField>
      <SelectField
        label={t('settings.reset')}
        value={f.reset}
        disabled={!writable}
        onChange={(e) => setF({ ...f, reset: e.target.value as NumberingSetting['reset'] })}
      >
        <option value="never">{t('settings.resets.never')}</option>
        <option value="yearly">{t('settings.resets.yearly')}</option>
        <option value="monthly">{t('settings.resets.monthly')}</option>
      </SelectField>
      <TextField
        label={t('settings.startValue')}
        inputMode="numeric"
        value={f.start_value}
        disabled={!writable}
        error={startOk ? undefined : t('errors.invalid_number')}
        onChange={(e) => setF({ ...f, start_value: e.target.value.replace(/\D/g, '') })}
        ltr
      />
      <div className="sm:pb-0.5">
        {writable && dirty && (
          <Button type="submit" loading={save.isPending} disabled={Boolean(problem) || !startOk}>
            {t('common.save')}
          </Button>
        )}
      </div>
      {msg && (
        <div className="sm:col-span-6">
          <Alert tone={msg.tone}>{msg.text}</Alert>
        </div>
      )}
    </form>
  )
}
