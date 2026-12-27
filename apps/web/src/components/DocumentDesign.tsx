import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useBusiness, useBusinessLogo } from '../app/business'
import { salesService, type BusinessProfile, type InvoiceTemplate } from '../data/api/sales'
import { arabicDocs, DEFAULT_ACCENT, safeAccent, safeTemplate, sellerOf, type ReceiptModel } from '../domain/receipt'
import { asSection, cleanLayout, defaultLayout, safeLayout, type InvoiceLayout, type Section } from '../domain/invoiceLayout'
import { AppError } from '../data/api/errors'
import { squareIcon } from '../lib/appIcon'
import { qrDataUrl } from '../lib/pdf'
import { ROOT_DOMAIN } from '../lib/tenantHost'
import { useErrorText } from './hooks'
import { FitToWidth } from './FitToWidth'
import { InvoiceLayoutEditor } from './InvoiceLayoutEditor'
import { A4Invoice } from './Receipt'
import { Alert, Button, Card, Checkbox, Modal, TextArea } from './ui'

const ACCENTS = [DEFAULT_ACCENT, '#1d4ed8', '#7c3aed', '#be123c', '#c2410c', '#1f2937']
const TEMPLATES: InvoiceTemplate[] = ['classic', 'modern', 'minimal']

/** Sample document for the live preview, built from the business's own details. */
function sampleModel(
  p: BusinessProfile,
  d: Pick<ReceiptModel, 'logo' | 'template' | 'accent' | 'terms_en' | 'terms_ar' | 'qr' | 'layout'>,
): ReceiptModel {
  return {
    kind: p.vat_registered ? 'tax_invoice' : 'invoice',
    validUntil: null,
    number: 'INV-2026-000123',
    issuedAt: '2026-12-25T09:30:00Z',
    originalNumber: null,
    voided: false,
    seller: sellerOf(p, 'Main'),
    customer: { name: 'Customer name', mobile: '+968 9000 0000', vat_number: null },
    lines: [
      {
        no: 1,
        name_en: 'Screen repair',
        name_ar: 'إصلاح الشاشة',
        sku: 'SRV-01',
        qty: '1',
        unit_price: '15.000',
        discount: '0.000',
        net: '14.286',
        vat: '0.714',
        rate: '5',
        total: '15.000',
      },
      {
        no: 2,
        name_en: 'Charger 20W',
        name_ar: 'شاحن 20 واط',
        sku: 'CHG-20',
        qty: '2',
        unit_price: '3.150',
        discount: '0.000',
        net: '6.000',
        vat: '0.300',
        rate: '5',
        total: '6.300',
      },
    ],
    vatBreakdown: [{ rate: '5', taxable: '20.286', vat: '1.014' }],
    totals: { subtotal: '21.300', discount: '0.000', taxable: '20.286', vat: '1.014', rounding: '0.000', total: '21.300' },
    payments: [{ method: 'cash', amount: '21.300' }],
    tendered: null,
    change: '0.000',
    paid: '21.300',
    balanceDue: '0.000',
    footer_en: String(p.settings?.receipt_footer_en ?? ''),
    footer_ar: String(p.settings?.receipt_footer_ar ?? ''),
    showSku: false,
    paper: 'a4',
    showLogoOnReceipt: true,
    publicToken: null,
    showQr: true,
    ...d,
  }
}

export function DocumentDesignCard({ profile }: { profile: BusinessProfile }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId, canWrite } = useBusiness()
  const canPrint = canWrite('settings.print') || canWrite('business.settings')
  const canGeneral = canWrite('business.settings')
  const { logo } = useBusinessLogo(businessId)
  const s = profile.settings ?? {}
  const icon = useQuery({
    queryKey: ['business-logo', s.app_icon_path],
    queryFn: () => salesService.logoDataUrl(s.app_icon_path!),
    enabled: Boolean(s.app_icon_path),
    staleTime: Infinity,
  })
  const [template, setTemplate] = useState<InvoiceTemplate>(safeTemplate(s.invoice_template))
  const [accent, setAccent] = useState(safeAccent(s.invoice_accent))
  const [termsEn, setTermsEn] = useState(String(s.invoice_terms_en ?? ''))
  const [termsAr, setTermsAr] = useState(String(s.invoice_terms_ar ?? ''))
  const [showLogo, setShowLogo] = useState(s.receipt_show_logo !== false)
  const [showQr, setShowQr] = useState(s.invoice_qr !== false)
  const [layout, setLayout] = useState<InvoiceLayout | null>(safeLayout(s.invoice_layout))
  // The section open in the layout designer, outlined on the preview.
  const [section, setSection] = useState<Section | null>('header')
  const sampleQr = useQuery({
    queryKey: ['qr', 'sample'],
    queryFn: () => qrDataUrl('https://pocketacc.app/i/sample'),
    staleTime: Infinity,
  })
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null)

  const refresh = () => qc.invalidateQueries({ queryKey: ['business-profile', businessId] })
  const done = async () => {
    setMsg({ tone: 'success', text: t('common.saved') })
    await refresh()
  }
  const fail = (e: unknown) => setMsg({ tone: 'error', text: errorText(e) })

  // The home-screen icon is made from the logo; a logo the browser cannot draw just has none.
  const makeIcon = async (logoImage: Blob | string) => {
    const icon = await squareIcon(logoImage).catch(() => null)
    return icon ? salesService.uploadAppIcon(businessId, icon) : null
  }
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const path = await salesService.uploadLogo(businessId, file)
      const icon = await makeIcon(file)
      await salesService.updateSettings(businessId, { logo_path: path, app_icon_path: icon })
    },
    onSuccess: done,
    onError: fail,
  })
  const removeLogo = useMutation({
    mutationFn: () => salesService.updateSettings(businessId, { logo_path: null, app_icon_path: null }),
    onSuccess: done,
    onError: fail,
  })
  const iconFromLogo = useMutation({
    mutationFn: async () => {
      const icon = logo ? await makeIcon(logo) : null
      if (!icon) throw new AppError('image_unreadable')
      await salesService.updateSettings(businessId, { app_icon_path: icon })
    },
    onSuccess: done,
    onError: fail,
  })
  const save = useMutation({
    mutationFn: () =>
      salesService.updateSettings(businessId, {
        invoice_template: template,
        invoice_accent: accent,
        invoice_terms_en: termsEn.trim(),
        invoice_terms_ar: termsAr.trim(),
        receipt_show_logo: showLogo,
        invoice_qr: showQr,
        // Sent only when used, so saving works on a server without migration 42.
        ...(layout || s.invoice_layout != null ? { invoice_layout: layout ? cleanLayout(layout) : null } : {}),
      }),
    onSuccess: done,
    onError: fail,
  })

  const [fullPreview, setFullPreview] = useState(false)
  const preview = sampleModel(profile, {
    logo,
    template,
    accent,
    terms_en: termsEn.trim(),
    terms_ar: termsAr.trim(),
    qr: showQr ? (sampleQr.data ?? null) : null,
    layout,
  })

  return (
    <Card>
      <h2 className="mb-1 text-lg font-semibold">{t('settings.design')}</h2>
      <p className="mb-4 text-sm text-slate-600">{t('settings.designHelp')}</p>
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-5">
          {/* Logo */}
          <section className="space-y-2">
            <h3 className="font-semibold">{t('settings.logo')}</h3>
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex h-20 w-32 items-center justify-center rounded-lg bg-white p-1 ring-1 ring-slate-200">
                {logo ? (
                  <img src={logo} alt={t('settings.logo')} className="max-h-full max-w-full object-contain" />
                ) : (
                  <span className="text-xs text-slate-400">{t('settings.noLogo')}</span>
                )}
              </div>
              {canGeneral && (
                <div className="flex flex-wrap gap-2">
                  <label className="inline-flex min-h-11 cursor-pointer items-center rounded-lg px-4 text-sm font-semibold ring-1 ring-slate-300 hover:bg-slate-50">
                    {upload.isPending ? t('settings.uploading') : t('settings.uploadLogo')}
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="sr-only"
                      disabled={upload.isPending}
                      onChange={(e) => {
                        const file = e.target.files?.[0]
                        e.target.value = ''
                        if (!file) return
                        setMsg(null)
                        if (file.size > 2 * 1024 * 1024) return setMsg({ tone: 'error', text: t('errors.image_too_large') })
                        upload.mutate(file)
                      }}
                    />
                  </label>
                  {s.logo_path && (
                    <Button variant="ghost" onClick={() => removeLogo.mutate()} loading={removeLogo.isPending}>
                      {t('common.remove')}
                    </Button>
                  )}
                </div>
              )}
            </div>
            <p className="text-xs text-slate-500">{t('settings.logoHint')}</p>
            {logo && (
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <div className="h-14 w-14 shrink-0 overflow-hidden rounded-xl bg-white ring-1 ring-slate-200">
                  {icon.data ? (
                    <img src={icon.data} alt={t('settings.appIcon')} className="h-full w-full" />
                  ) : (
                    <span className="sr-only">{t('settings.noAppIcon')}</span>
                  )}
                </div>
                <div className="min-w-0 flex-1 text-xs text-slate-600">
                  <div className="font-medium text-slate-800">{t('settings.appIcon')}</div>
                  {t(profile.subdomain ? 'settings.appIconHelp' : 'settings.appIconNeedsAddress', {
                    address: profile.subdomain ? `${profile.subdomain}.${ROOT_DOMAIN}` : '',
                  })}
                </div>
                {canGeneral && !s.app_icon_path && (
                  <Button variant="secondary" loading={iconFromLogo.isPending} onClick={() => iconFromLogo.mutate()}>
                    {t('settings.makeAppIcon')}
                  </Button>
                )}
              </div>
            )}
          </section>

          <fieldset disabled={!canPrint} className="space-y-5">
            <Checkbox
              label={t('settings.showLogoOnReceipt')}
              checked={showLogo}
              onChange={(e) => setShowLogo(e.target.checked)}
            />
            <Checkbox label={t('settings.invoiceQr')} checked={showQr} onChange={(e) => setShowQr(e.target.checked)} />
            <p className="-mt-3 text-xs text-slate-500">{t('settings.invoiceQrHelp')}</p>

            {/* Template */}
            <section className="space-y-2">
              <h3 className="font-semibold">{t('settings.designTemplate')}</h3>
              <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label={t('settings.designTemplate')}>
                {TEMPLATES.map((k) => (
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={template === k}
                    onClick={() => setTemplate(k)}
                    className={`rounded-xl p-2 text-sm ring-1 ${
                      template === k
                        ? 'bg-brand-50 font-semibold text-brand-800 ring-2 ring-brand-600'
                        : 'ring-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    <TemplateThumb kind={k} accent={accent} />
                    <span className="mt-1 block">{t(`settings.templates.${k}`)}</span>
                  </button>
                ))}
              </div>
            </section>

            {/* Colour */}
            <section className="space-y-2">
              <h3 className="font-semibold">{t('settings.accent')}</h3>
              <div className="flex flex-wrap items-center gap-2">
                {ACCENTS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setAccent(c)}
                    aria-label={c}
                    aria-pressed={accent.toLowerCase() === c}
                    className={`h-9 w-9 rounded-full ring-offset-2 ${accent.toLowerCase() === c ? 'ring-2 ring-slate-800' : ''}`}
                    style={{ backgroundColor: c }}
                  />
                ))}
                <label className="flex items-center gap-2 text-sm text-slate-600">
                  {t('settings.customColour')}
                  <input
                    type="color"
                    value={accent}
                    onChange={(e) => setAccent(safeAccent(e.target.value))}
                    className="h-9 w-12 cursor-pointer rounded border border-slate-300 bg-white"
                  />
                </label>
              </div>
            </section>

            {/* Layout */}
            <section className="space-y-2">
              <h3 className="font-semibold">{t('settings.layout.title')}</h3>
              <Checkbox
                label={t('settings.layout.own')}
                hint={t('settings.layout.ownHelp')}
                checked={layout !== null}
                onChange={(e) => setLayout(e.target.checked ? defaultLayout(template, s.receipt_show_sku === true) : null)}
              />
              <Button variant="secondary" onClick={() => setFullPreview(true)}>
                {t('settings.previewFull')}
              </Button>
              {layout && (
                <InvoiceLayoutEditor
                  layout={layout}
                  onChange={setLayout}
                  selected={section}
                  onSelect={setSection}
                  taxInvoice={profile.vat_registered}
                  arabic={arabicDocs(profile.settings)}
                />
              )}
            </section>

            <TextArea
              label={t('settings.termsEn')}
              optional
              maxLength={600}
              value={termsEn}
              onChange={(e) => setTermsEn(e.target.value)}
            />
            {arabicDocs(profile.settings) && (
              <TextArea
                label={t('settings.termsAr')}
                optional
                maxLength={600}
                dir="rtl"
                value={termsAr}
                onChange={(e) => setTermsAr(e.target.value)}
              />
            )}
          </fieldset>
          {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
          {canPrint && (
            <Button
              onClick={() => {
                setMsg(null)
                save.mutate()
              }}
              loading={save.isPending}
            >
              {t('common.save')}
            </Button>
          )}
        </div>

        {/* Live preview */}
        <div className="lg:sticky lg:top-4 lg:self-start">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="font-semibold">{t('settings.designPreview')}</h3>
            <Button variant="ghost" onClick={() => setFullPreview(true)}>
              {t('settings.previewFull')}
            </Button>
          </div>
          {/* Scaled to the panel's width; a long invoice scrolls inside the panel. */}
          {layout && <p className="mb-2 text-xs text-slate-500">{t('settings.layout.previewHint')}</p>}
          {/* Mouse shortcut only (the designer is the accessible way): a click selects that section. */}
          <div
            dir="ltr"
            className="max-h-[80vh] overflow-y-auto rounded-lg bg-slate-100 p-3"
            aria-hidden="true"
            onClick={(e) => {
              if (!layout) return
              const el = (e.target as HTMLElement).closest('[data-section]')
              const picked = asSection(el?.getAttribute('data-section'), layout.blocks.length)
              if (picked) setSection(picked)
            }}
          >
            {layout && (
              <style>{`.design-preview [data-section]{cursor:pointer}.design-preview [data-section]:hover{outline:1px dashed #94a3b8;outline-offset:2px}${
                section ? `.design-preview [data-section="${section}"]{outline:2px solid #0f766e;outline-offset:2px}` : ''
              }`}</style>
            )}
            <div className="design-preview bg-white shadow-sm">
              <FitToWidth>
                {/* The printed page: A4 width with the same 12 mm margin as on paper. */}
                <div className="w-[210mm] p-[12mm]">
                  <A4Invoice r={preview} />
                </div>
              </FitToWidth>
            </div>
          </div>
        </div>
      </div>
      <Modal open={fullPreview} title={t('settings.previewTitle')} onClose={() => setFullPreview(false)} wide>
        <p className="text-sm text-slate-600">{t('settings.previewHelp')}</p>
        <div dir="ltr" className="max-h-[75vh] overflow-auto rounded-lg bg-slate-100 p-3">
          <div className="mx-auto w-[210mm] bg-white p-[12mm] shadow">
            <A4Invoice r={preview} />
          </div>
        </div>
        <div className="flex justify-end">
          <Button onClick={() => setFullPreview(false)}>{t('common.close')}</Button>
        </div>
      </Modal>
    </Card>
  )
}

/** Tiny schematic of each design. */
function TemplateThumb({ kind, accent }: { kind: InvoiceTemplate; accent: string }) {
  const bar = 'block h-1 rounded bg-slate-300'
  return (
    <span className="block h-20 rounded-md bg-white p-1.5 ring-1 ring-slate-200" aria-hidden="true">
      {kind === 'modern' && <span className="mb-1 block h-1.5 rounded" style={{ backgroundColor: accent }} />}
      <span className={`flex ${kind === 'minimal' ? 'justify-center' : 'justify-between'} gap-1`}>
        <span className="block h-3 w-5 rounded bg-slate-200" />
        {kind !== 'minimal' && (
          <span className="block h-2 w-6 rounded" style={{ backgroundColor: kind === 'modern' ? accent : '#94a3b8' }} />
        )}
      </span>
      <span
        className="mt-1.5 block h-1.5 rounded"
        style={{ backgroundColor: kind === 'modern' ? accent : kind === 'classic' ? '#334155' : '#e2e8f0' }}
      />
      <span className={`mt-1 ${bar}`} />
      <span className={`mt-1 ${bar}`} />
      <span className={`mt-1 ${bar} w-2/3`} />
    </span>
  )
}
