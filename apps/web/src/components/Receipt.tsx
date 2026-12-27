import { createContext, useContext, useEffect, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { ReceiptPaper } from '../data/api/sales'
import {
  defaultLayout,
  printedColumns,
  type Column,
  type InvoiceLayout,
  type LayoutBlock,
  type Size,
} from '../domain/invoiceLayout'
import type { PaymentReceiptModel, PaymentVoucherModel, ReceiptModel, StatementModel } from '../domain/receipt'
import { receiptDate } from '../domain/receipt'
import arReceipt from '../i18n/arReceipt'
import en from '../i18n/en'

/**
 * Printed documents, in English; with "Arabic on documents" on (seller.arabic) every label and name
 * also prints in Arabic. Always laid out left-to-right; Arabic text is set in RTL spans. Amounts use
 * Western digits.
 */
type Key = Exclude<keyof typeof en.receipt, 'method' | 'entryKind'>

const ArabicDocs = createContext(false)
const useArabic = () => useContext(ArabicDocs)
const WithArabic = ({ on, children }: { on: boolean; children: ReactNode }) => (
  <ArabicDocs.Provider value={on}>{children}</ArabicDocs.Provider>
)

function Bi({ k, vars, className }: { k: Key; vars?: Record<string, string>; className?: string }) {
  const fill = (s: string) => Object.entries(vars ?? {}).reduce((out, [n, v]) => out.replace(`{{${n}}}`, v), s)
  const arabic = useArabic()
  if (!arabic) return <span className={className}>{fill(en.receipt[k])}</span>
  return (
    <span className={className}>
      {fill(en.receipt[k])}
      {' · '}
      <span dir="rtl" lang="ar">
        {fill(arReceipt[k])}
      </span>
    </span>
  )
}

function BiMethod({ m }: { m: keyof typeof en.receipt.method }) {
  const arabic = useArabic()
  if (!arabic) return <span>{en.receipt.method[m]}</span>
  return (
    <span>
      {en.receipt.method[m]} ·{' '}
      <span dir="rtl" lang="ar">
        {arReceipt.method[m]}
      </span>
    </span>
  )
}

const Row = ({ label, value, strong }: { label: ReactNode; value: string; strong?: boolean }) => (
  <div className={`flex items-baseline justify-between gap-2 ${strong ? 'text-[1.15em] font-bold' : ''}`}>
    <span className="min-w-0">{label}</span>
    <span className="shrink-0 tabular-nums">{AMOUNT.test(value) ? grp(value) : value}</span>
  </div>
)

/** Thousands separators for printed amounts: "1250.000" → "1,250.000". */
const grp = (v: string) => {
  const [i, d] = v.split('.')
  return i.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (d === undefined ? '' : `.${d}`)
}
const AMOUNT = /^-?\d+(\.\d+)?$/

const nonZero = (v: string) => !/^-?0(\.0+)?$/.test(v)

const ALL_SELLER: InvoiceLayout['seller'] = { legal_name: true, address: true, mobile: true, cr: true }

function SellerBlock({
  r,
  center,
  show = ALL_SELLER,
}: {
  r: { seller: ReceiptModel['seller'] }
  center?: boolean
  show?: InvoiceLayout['seller']
}) {
  const arabic = useArabic()
  return (
    <div className={center ? 'text-center' : ''}>
      <div className="text-[1.2em] font-bold">{r.seller.name_en}</div>
      {arabic && r.seller.name_ar && (
        <div className="text-[1.15em] font-bold" dir="rtl" lang="ar">
          {r.seller.name_ar}
        </div>
      )}
      {show.legal_name && r.seller.legal_name && r.seller.legal_name !== r.seller.name_en && <div>{r.seller.legal_name}</div>}
      {show.address && r.seller.address && <div>{r.seller.address}</div>}
      {show.mobile && <div dir="ltr">{r.seller.mobile}</div>}
      {r.seller.vat_number && (
        <div>
          <Bi k="vatNo" />: <span dir="ltr">{r.seller.vat_number}</span>
        </div>
      )}
      {show.cr && r.seller.cr_number && (
        <div>
          <Bi k="crNo" />: <span dir="ltr">{r.seller.cr_number}</span>
        </div>
      )}
    </div>
  )
}

/** 80 mm / 58 mm thermal receipt. */
export function ThermalReceipt({ r, paper }: { r: ReceiptModel; paper: '80mm' | '58mm' }) {
  return (
    <WithArabic on={r.seller.arabic}>
      <ThermalBody r={r} paper={paper} />
    </WithArabic>
  )
}

function ThermalBody({ r, paper }: { r: ReceiptModel; paper: '80mm' | '58mm' }) {
  const arabic = useArabic()
  const width = paper === '58mm' ? 'w-[48mm] text-[10px]' : 'w-[72mm] text-[11px]'
  return (
    <div dir="ltr" className={`receipt mx-auto bg-white p-[2mm] leading-snug text-black ${width}`}>
      {r.showLogoOnReceipt && r.logo && (
        <img src={r.logo} alt="" className="mx-auto mb-1 max-h-[18mm] max-w-[60%] object-contain grayscale" />
      )}
      <SellerBlock r={r} center />
      <hr className="my-1.5 border-dashed border-black" />
      <div className="text-center text-[1.15em] font-bold">
        <Bi k={r.kind} />
      </div>
      {r.order && (
        <div className="my-1 text-center">
          <Bi k="order" />
          <div className="text-[2.6em] leading-none font-black">{r.order.number}</div>
          {r.order.type && <Bi k={r.order.type} className="block font-bold" />}
          {r.order.ref && <div>{r.order.ref}</div>}
        </div>
      )}
      {r.voided && (
        <div className="text-center font-bold">
          *** {en.receipt.voided}
          {arabic && ` · ${arReceipt.voided}`} ***
        </div>
      )}
      <Row label={<Bi k="number" />} value={r.number} />
      <Row label={<Bi k="date" />} value={receiptDate(r.issuedAt)} />
      <Row label={<Bi k="branch" />} value={r.seller.branch} />
      {r.originalNumber && <Row label={<Bi k="original" />} value={r.originalNumber} />}
      {r.validUntil && <Row label={<Bi k="validUntil" />} value={r.validUntil} />}
      {r.customer && (
        <>
          <hr className="my-1.5 border-dashed border-black" />
          <div>
            <Bi k="customer" />: {r.customer.name}
          </div>
          {r.customer.mobile && <div dir="ltr">{r.customer.mobile}</div>}
          {r.customer.vat_number && (
            <div>
              <Bi k="vatNo" />: <span dir="ltr">{r.customer.vat_number}</span>
            </div>
          )}
        </>
      )}
      <hr className="my-1.5 border-dashed border-black" />
      <ul className="space-y-1">
        {r.lines.map((l) => (
          <li key={l.no}>
            <div className="font-semibold">{l.name_en}</div>
            {arabic && l.name_ar && (
              <div dir="rtl" lang="ar">
                {l.name_ar}
              </div>
            )}
            {r.showSku && <div className="font-mono text-[0.9em]">{l.sku}</div>}
            <Row label={`${l.qty} × ${grp(l.unit_price)}`} value={l.total} />
            {nonZero(l.discount) && <Row label={<Bi k="discount" />} value={`-${grp(l.discount)}`} />}
          </li>
        ))}
      </ul>
      <hr className="my-1.5 border-dashed border-black" />
      <Row label={<Bi k="subtotal" />} value={r.totals.subtotal} />
      {nonZero(r.totals.discount) && <Row label={<Bi k="discount" />} value={`-${grp(r.totals.discount)}`} />}
      <Row label={<Bi k="taxable" />} value={r.totals.taxable} />
      {r.vatBreakdown
        .filter((v) => nonZero(v.vat) || r.kind === 'tax_invoice')
        .map((v) => (
          <Row key={v.rate} label={<Bi k="vatAt" vars={{ rate: v.rate }} />} value={v.vat} />
        ))}
      {nonZero(r.totals.rounding) && <Row label={<Bi k="rounding" />} value={r.totals.rounding} />}
      <Row strong label={<Bi k="grandTotal" />} value={`OMR ${grp(r.totals.total)}`} />
      {r.payments.length > 0 && <hr className="my-1.5 border-dashed border-black" />}
      {r.payments.map((p, i) => (
        <Row key={i} label={<BiMethod m={p.method} />} value={p.amount} />
      ))}
      {r.tendered && <Row label={<Bi k="tendered" />} value={r.tendered} />}
      {nonZero(r.change) && <Row label={<Bi k="change" />} value={r.change} />}
      {nonZero(r.balanceDue) && <Row strong label={<Bi k="balanceDue" />} value={r.balanceDue} />}
      {(r.footer_en || (arabic && r.footer_ar)) && (
        <>
          <hr className="my-1.5 border-dashed border-black" />
          {r.footer_en && <div className="text-center whitespace-pre-line">{r.footer_en}</div>}
          {arabic && r.footer_ar && (
            <div className="text-center whitespace-pre-line" dir="rtl" lang="ar">
              {r.footer_ar}
            </div>
          )}
        </>
      )}
      {r.qr && (
        <div className="mt-2">
          <QrBlock r={r} className="h-[24mm] w-[24mm]" />
        </div>
      )}
      <PoweredBy className="mt-2" />
    </div>
  )
}

function HeadLabel({ k }: { k: Key }) {
  const arabic = useArabic()
  return (
    <>
      <div>{en.receipt[k]}</div>
      {arabic && (
        <div dir="rtl" lang="ar">
          {arReceipt[k]}
        </div>
      )}
    </>
  )
}

/** The only PocketAcc mark on a printed document: one small line at the very end. */
function PoweredBy({ className = '' }: { className?: string }) {
  return <div className={`text-center text-[0.8em] text-slate-500 ${className}`}>{en.receipt.poweredBy}</div>
}

/** QR that opens the public copy of this document. */
function QrBlock({ r, className }: { r: ReceiptModel; className: string }) {
  if (!r.qr) return null
  return (
    <div className="flex flex-col items-center gap-0.5 text-center">
      <img src={r.qr} alt="" className={className} />
      <div className="text-[0.85em]">
        <Bi k="scanToView" />
      </div>
    </div>
  )
}

function Logo({ r, className }: { r: ReceiptModel; className: string }) {
  if (!r.logo) return null
  return <img src={r.logo} alt="" className={`object-contain ${className}`} />
}

function DocTitle({ r, color, center }: { r: ReceiptModel; color?: string; center?: boolean }) {
  const arabic = useArabic()
  return (
    <div className={center ? 'text-center' : 'text-end'} style={color ? { color } : undefined}>
      <div className="text-[22px] font-bold">{en.receipt[r.kind]}</div>
      {arabic && (
        <div className="text-[20px] font-bold" dir="rtl" lang="ar">
          {arReceipt[r.kind]}
        </div>
      )}
      {r.voided && (
        <div className="mt-1 text-[14px] font-bold">
          {en.receipt.voided}
          {arabic && ` · ${arReceipt.voided}`}
        </div>
      )}
    </div>
  )
}

function DocMeta({ r }: { r: ReceiptModel }) {
  return (
    <div className="space-y-0.5">
      <Row label={<Bi k="number" />} value={r.number} />
      <Row label={<Bi k="date" />} value={receiptDate(r.issuedAt)} />
      {r.validUntil && <Row label={<Bi k="validUntil" />} value={r.validUntil} />}
      {r.originalNumber && <Row label={<Bi k="original" />} value={r.originalNumber} />}
      <Row label={<Bi k="branch" />} value={r.seller.branch} />
    </div>
  )
}

function Buyer({ r, className, style }: { r: ReceiptModel; className: string; style?: CSSProperties }) {
  if (!r.customer) return null
  return (
    <div className={className} style={style}>
      <div className="font-semibold">
        <Bi k="buyer" />
      </div>
      <div>{r.customer.name}</div>
      {r.customer.mobile && <div dir="ltr">{r.customer.mobile}</div>}
      {r.customer.vat_number && (
        <div>
          <Bi k="vatNo" />: <span dir="ltr">{r.customer.vat_number}</span>
        </div>
      )}
    </div>
  )
}

type TableStyle = { head: string; headStyle?: CSSProperties; cell: string }

function Lines({ r, s, cols }: { r: ReceiptModel; s: TableStyle; cols: Record<Column, boolean> }) {
  const arabic = useArabic()
  const th = `px-1.5 py-1 text-start align-bottom font-semibold ${s.head}`
  const thEnd = `${th} text-end`
  const td = `px-1.5 py-1 align-top ${s.cell}`
  const tdEnd = `${td} text-end tabular-nums`
  const amountCols: { col: Column | null; k: Key; cell: (l: ReceiptModel['lines'][number]) => ReactNode }[] = [
    { col: null, k: 'qty', cell: (l) => l.qty },
    { col: 'unit_price', k: 'unitPrice', cell: (l) => grp(l.unit_price) },
    { col: 'discount', k: 'discount', cell: (l) => (nonZero(l.discount) ? grp(l.discount) : '') },
    { col: 'net', k: 'net', cell: (l) => grp(l.net) },
    {
      col: 'vat',
      k: 'vat',
      cell: (l) => (
        <>
          {grp(l.vat)}
          <div className="text-[9px]">{l.rate}%</div>
        </>
      ),
    },
    { col: null, k: 'total', cell: (l) => grp(l.total) },
  ]
  const shown = amountCols.filter((c) => c.col === null || cols[c.col])
  return (
    <table className="mt-4 w-full border-collapse">
      <thead>
        <tr style={s.headStyle}>
          {cols.no && <th className={th}>#</th>}
          <th className={th}>
            <HeadLabel k="description" />
          </th>
          {shown.map((c) => (
            <th key={c.k} className={thEnd}>
              <HeadLabel k={c.k} />
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {r.lines.map((l) => (
          <tr key={l.no} className="break-inside-avoid">
            {cols.no && <td className={td}>{l.no}</td>}
            <td className={td}>
              <div>{l.name_en}</div>
              {arabic && l.name_ar && (
                <div dir="rtl" lang="ar" className="text-start">
                  {l.name_ar}
                </div>
              )}
              {cols.sku && <div className="font-mono text-[10px]">{l.sku}</div>}
            </td>
            {shown.map((c) => (
              <td key={c.k} className={tdEnd}>
                {c.cell(l)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function Totals({ r, totalClass, totalStyle }: { r: ReceiptModel; totalClass: string; totalStyle?: CSSProperties }) {
  return (
    <div className="mt-3 flex items-start justify-between gap-6">
      <div className="pt-1">
        <QrBlock r={r} className="h-[26mm] w-[26mm]" />
      </div>
      <div className="w-[85mm] space-y-0.5">
        <Row label={<Bi k="subtotal" />} value={r.totals.subtotal} />
        {nonZero(r.totals.discount) && <Row label={<Bi k="discount" />} value={`-${grp(r.totals.discount)}`} />}
        <Row label={<Bi k="taxable" />} value={r.totals.taxable} />
        {r.vatBreakdown.map((v) => (
          <Row key={v.rate} label={<Bi k="vatAt" vars={{ rate: v.rate }} />} value={v.vat} />
        ))}
        {nonZero(r.totals.rounding) && <Row label={<Bi k="rounding" />} value={r.totals.rounding} />}
        <div className={totalClass} style={totalStyle}>
          <Row strong label={<Bi k="grandTotal" />} value={`OMR ${grp(r.totals.total)}`} />
        </div>
        {r.payments.map((p, i) => (
          <Row key={i} label={<BiMethod m={p.method} />} value={p.amount} />
        ))}
        {nonZero(r.balanceDue) && <Row strong label={<Bi k="balanceDue" />} value={r.balanceDue} />}
        <div className="pt-1 text-[10px]">
          <Bi k="amountsIn" vars={{ currency: 'OMR' }} />
        </div>
      </div>
    </div>
  )
}

const exact: CSSProperties = { printColorAdjust: 'exact', WebkitPrintColorAdjust: 'exact' }
const tint = (hex: string, alpha: string) => `${hex}${alpha}`

/** A4 invoice / credit note / proforma in the business's chosen design and layout. */
export function A4Invoice({ r }: { r: ReceiptModel }) {
  return (
    <WithArabic on={r.seller.arabic}>
      <A4Body r={r} />
    </WithArabic>
  )
}

/** What each design looks like; the layout decides what goes where. */
interface Look {
  exact: boolean
  topBar: boolean
  titleColor?: string
  logoM: string
  buyer: string
  buyerStyle?: CSSProperties
  table: TableStyle
  total: string
  totalStyle?: CSSProperties
  rule: string
  band: string
  bandStyle?: CSSProperties
}

function lookOf(r: ReceiptModel): Look {
  if (r.template === 'modern')
    return {
      exact: true,
      topBar: true,
      titleColor: r.accent,
      logoM: 'max-h-[24mm] max-w-[45mm]',
      buyer: 'rounded-md p-2',
      buyerStyle: { backgroundColor: tint(r.accent, '14'), borderInlineStart: `3px solid ${r.accent}` },
      table: { head: 'text-white', headStyle: { backgroundColor: r.accent }, cell: 'border-b border-slate-200' },
      total: 'rounded px-1 py-1 text-white',
      totalStyle: { backgroundColor: r.accent },
      rule: 'border-t border-slate-200',
      band: 'border-y-2',
      bandStyle: { borderColor: r.accent },
    }
  if (r.template === 'minimal')
    return {
      exact: true,
      topBar: false,
      logoM: 'max-h-[20mm] max-w-[50mm]',
      buyer: 'min-w-0',
      table: { head: 'border-b border-slate-400 text-slate-700', cell: 'border-b border-slate-100' },
      total: 'border-t border-slate-400 pt-1',
      rule: 'border-t border-slate-200',
      band: 'border-y border-slate-300',
    }
  return {
    exact: false,
    topBar: false,
    logoM: 'max-h-[22mm] max-w-[40mm]',
    buyer: 'rounded border border-black p-2',
    table: { head: 'border-b border-black', cell: 'border-b border-slate-300' },
    total: 'border-t border-black pt-1',
    rule: 'border-t border-slate-300',
    band: 'border-y border-black',
  }
}

const TEXT_SIZE: Record<Size, string> = { s: 'text-[10px]', m: 'text-[11px]', l: 'text-[12.5px]' }
const LOGO_SIZE: Record<Exclude<Size, 'm'>, string> = { s: 'max-h-[14mm] max-w-[30mm]', l: 'max-h-[34mm] max-w-[64mm]' }

function A4Body({ r }: { r: ReceiptModel }) {
  const look = lookOf(r)
  const layout = r.layout ?? defaultLayout(r.template, r.showSku)
  const cols = printedColumns(layout, r.kind === 'tax_invoice')
  const logo = layout.logo === 'm' ? look.logoM : LOGO_SIZE[layout.logo]
  const root = `receipt mx-auto w-[186mm] bg-white leading-snug text-black ${TEXT_SIZE[layout.text]}`
  const titleMeta = (
    <div>
      <DocTitle r={r} color={look.titleColor} />
      <div className="mt-2">
        <DocMeta r={r} />
      </div>
    </div>
  )
  const buyerRow = <Buyer r={r} className={`mt-4 ${look.buyer}`} style={look.buyerStyle} />

  return (
    <div dir="ltr" className={root} style={look.exact ? exact : undefined}>
      {look.topBar && <div className="mb-4 h-[3mm] rounded-sm" style={{ backgroundColor: r.accent }} />}
      {/* data-section: plain wrappers (no style) that let the layout designer find each part. */}
      <div data-section="header">
        {layout.header === 'split' && (
          <>
            <div className="flex items-start justify-between gap-6">
              <div className="flex items-start gap-3">
                <Logo r={r} className={logo} />
                <SellerBlock r={r} show={layout.seller} />
              </div>
              {titleMeta}
            </div>
            {buyerRow}
          </>
        )}
        {layout.header === 'stacked' && (
          <>
            {r.logo && (
              <div className="mb-3 flex justify-center">
                <Logo r={r} className={logo} />
              </div>
            )}
            <div className="flex items-start justify-between gap-6">
              <SellerBlock r={r} show={layout.seller} />
              {titleMeta}
            </div>
            {buyerRow}
          </>
        )}
        {layout.header === 'centered' && (
          <>
            <div className="flex flex-col items-center gap-1 text-center">
              <Logo r={r} className={logo} />
              <SellerBlock r={r} show={layout.seller} center />
            </div>
            <div className={`mt-5 py-2 ${look.band}`} style={look.bandStyle}>
              <DocTitle r={r} color={look.titleColor} center />
            </div>
            <div className="mt-3 flex items-start justify-between gap-6">
              <Buyer r={r} className={look.buyer} style={look.buyerStyle} />
              <div className="ms-auto w-[80mm]">
                <DocMeta r={r} />
              </div>
            </div>
          </>
        )}
      </div>
      <div data-section="items">
        <Lines r={r} s={look.table} cols={cols} />
      </div>
      <div data-section="totals">
        <Totals r={r} totalClass={look.total} totalStyle={look.totalStyle} />
      </div>
      {layout.blocks.map((b, i) => (
        <div key={i} data-section={`block-${i}`}>
          <LayoutBlockView r={r} b={b} rule={look.rule} />
        </div>
      ))}
      <PoweredBy className="mt-6" />
    </div>
  )
}

function Bilingual({ en: e, ar: a, className }: { en: string; ar: string; className?: string }) {
  const arabic = useArabic()
  return (
    <>
      {e && <div className={`whitespace-pre-line ${className ?? ''}`}>{e}</div>}
      {arabic && a && (
        <div className={`whitespace-pre-line ${className ?? ''}`} dir="rtl" lang="ar">
          {a}
        </div>
      )}
    </>
  )
}

function LayoutBlockView({ r, b, rule }: { r: ReceiptModel; b: LayoutBlock; rule: string }) {
  const arabic = useArabic()
  const has = (e: string, a: string) => Boolean(e || (arabic && a))
  if (b.type === 'terms') {
    if (!has(r.terms_en, r.terms_ar)) return null
    return (
      <div className={`mt-6 break-inside-avoid pt-2 ${rule}`}>
        <div className="font-semibold">
          <Bi k="terms" />
        </div>
        <Bilingual en={r.terms_en} ar={r.terms_ar} />
      </div>
    )
  }
  if (b.type === 'footer') {
    if (!has(r.footer_en, r.footer_ar)) return null
    return (
      <div className={`mt-6 pt-2 text-center ${rule}`}>
        <Bilingual en={r.footer_en} ar={r.footer_ar} />
      </div>
    )
  }
  if (b.type === 'signature') {
    return (
      <div className="mt-14 flex justify-between gap-10 break-inside-avoid">
        {(['receivedBy', 'authorisedSignature'] as const).map((k) => (
          <div key={k} className="w-[70mm] border-t border-black pt-1 text-center">
            <Bi k={k} />
          </div>
        ))}
      </div>
    )
  }
  if (!has(b.title_en, b.title_ar) && !has(b.body_en, b.body_ar)) return null
  return (
    <div className={`mt-6 break-inside-avoid pt-2 ${rule}`}>
      <Bilingual en={b.title_en} ar={b.title_ar} className="font-semibold" />
      <Bilingual en={b.body_en} ar={b.body_ar} />
    </div>
  )
}

export function PrintDocument({ r, paper }: { r: ReceiptModel; paper: ReceiptPaper }) {
  return paper === 'a4' ? <A4Invoice r={r} /> : <ThermalReceipt r={r} paper={paper} />
}

/**
 * Renders its children straight into <body> for printing only (hidden on screen). While mounted,
 * everything else on the page is removed from print, and the page size suits the paper.
 */
export function PrintPortal({ paper, children }: { paper: ReceiptPaper; children: ReactNode }) {
  useEffect(() => {
    document.body.classList.add('has-print-root')
    return () => document.body.classList.remove('has-print-root')
  }, [])
  const page = paper === 'a4' ? '@page { size: A4; margin: 0; }' : '@page { margin: 0; }'
  return createPortal(
    <div className={`print-root print-area print-only ${paper === 'a4' ? 'paper-a4' : 'paper-roll'}`}>
      <style media="print">{page}</style>
      {children}
    </div>,
    document.body,
  )
}

/** Payment receipt (RCV-…) for money received against a customer's credit; roll or A4. */
export function PaymentReceiptDoc({ r }: { r: PaymentReceiptModel }) {
  return (
    <WithArabic on={r.seller.arabic}>
      <PaymentReceiptBody r={r} />
    </WithArabic>
  )
}

function PaymentReceiptBody({ r }: { r: PaymentReceiptModel }) {
  const a4 = r.paper === 'a4'
  const width = a4 ? 'w-[186mm] text-[12px]' : r.paper === '58mm' ? 'w-[48mm] text-[10px]' : 'w-[72mm] text-[11px]'
  return (
    <div dir="ltr" className={`receipt mx-auto bg-white p-[2mm] leading-snug text-black ${width}`}>
      {r.showLogo && r.logo && (
        <img
          src={r.logo}
          alt=""
          className={`mx-auto mb-1 object-contain ${a4 ? 'max-h-[22mm] max-w-[50mm]' : 'max-h-[18mm] max-w-[60%] grayscale'}`}
        />
      )}
      <SellerBlock r={r} center />
      <hr className="my-1.5 border-dashed border-black" />
      <div className="text-center text-[1.15em] font-bold">
        <Bi k="paymentReceipt" />
      </div>
      {r.voided && (
        <div className="text-center font-bold">
          <Bi k="voided" />
        </div>
      )}
      <div className="mt-1 space-y-0.5">
        <Row label={<Bi k="number" />} value={r.number} />
        <Row label={<Bi k="date" />} value={receiptDate(r.issuedAt)} />
        {r.seller.branch && <Row label={<Bi k="branch" />} value={r.seller.branch} />}
      </div>
      <hr className="my-1.5 border-dashed border-black" />
      <div>
        <Bi k="receivedFrom" />:
      </div>
      <div className="font-bold" dir="auto">
        {r.customer.name}
      </div>
      {r.customer.mobile && <div dir="ltr">{r.customer.mobile}</div>}
      <hr className="my-1.5 border-dashed border-black" />
      <Row strong label={<Bi k="amountReceived" />} value={`OMR ${grp(r.amount)}`} />
      <Row label={<Bi k="paidBy" />} value={en.receipt.method[r.method]} />
      {r.reference && <Row label={<Bi k="reference" />} value={r.reference} />}
      {r.allocations.length > 0 && (
        <>
          <div className="mt-1.5 font-semibold">
            <Bi k="appliedTo" />
          </div>
          {r.allocations.map((a) => (
            <Row key={a.invoice_number} label={<span dir="ltr">{a.invoice_number}</span>} value={a.amount} />
          ))}
        </>
      )}
      {r.balance !== null && (
        <>
          <hr className="my-1.5 border-dashed border-black" />
          <Row strong label={<Bi k="balanceRemaining" />} value={r.balance} />
        </>
      )}
      <PoweredBy className="mt-2" />
    </div>
  )
}

const isoDate = (d: string) => d.split('-').reverse().join('/')

/** Payment voucher (PV-…) for money paid to a supplier; roll or A4, with signature lines. */
export function PaymentVoucherDoc({ r }: { r: PaymentVoucherModel }) {
  return (
    <WithArabic on={r.seller.arabic}>
      <PaymentVoucherBody r={r} />
    </WithArabic>
  )
}

function PaymentVoucherBody({ r }: { r: PaymentVoucherModel }) {
  const a4 = r.paper === 'a4'
  const width = a4 ? 'w-[186mm] text-[12px]' : r.paper === '58mm' ? 'w-[48mm] text-[10px]' : 'w-[72mm] text-[11px]'
  return (
    <div dir="ltr" className={`receipt mx-auto bg-white p-[2mm] leading-snug text-black ${width}`}>
      {r.showLogo && r.logo && (
        <img
          src={r.logo}
          alt=""
          className={`mx-auto mb-1 object-contain ${a4 ? 'max-h-[22mm] max-w-[50mm]' : 'max-h-[18mm] max-w-[60%] grayscale'}`}
        />
      )}
      <SellerBlock r={r} center />
      <hr className="my-1.5 border-dashed border-black" />
      <div className="text-center text-[1.15em] font-bold">
        <Bi k="paymentVoucher" />
      </div>
      <div className="mt-1 space-y-0.5">
        <Row label={<Bi k="number" />} value={r.number} />
        <Row label={<Bi k="date" />} value={isoDate(r.paidAt)} />
      </div>
      <hr className="my-1.5 border-dashed border-black" />
      <div>
        <Bi k="paidTo" />:
      </div>
      <div className="font-bold" dir="auto">
        {r.supplier.name}
      </div>
      {r.supplier.mobile && <div dir="ltr">{r.supplier.mobile}</div>}
      {r.supplier.vat_number && (
        <div>
          <Bi k="vatNo" />: <span dir="ltr">{r.supplier.vat_number}</span>
        </div>
      )}
      <hr className="my-1.5 border-dashed border-black" />
      <Row strong label={<Bi k="amountPaid" />} value={`OMR ${grp(r.amount)}`} />
      <Row label={<Bi k="paidBy" />} value={en.receipt.method[r.method]} />
      {r.reference && <Row label={<Bi k="reference" />} value={r.reference} />}
      {r.against?.number && <Row label={<Bi k="againstBill" />} value={r.against.number} />}
      {r.against?.supplier_invoice_no && <Row label={<Bi k="supplierInvoice" />} value={r.against.supplier_invoice_no} />}
      {r.notes && (
        <div className="mt-1">
          <Bi k="notes" />: <span dir="auto">{r.notes}</span>
        </div>
      )}
      {r.balance !== null && (
        <>
          <hr className="my-1.5 border-dashed border-black" />
          <Row strong label={<Bi k="balanceOwed" />} value={r.balance} />
        </>
      )}
      <div className={`grid gap-4 ${a4 ? 'mt-12 grid-cols-2' : 'mt-8'}`}>
        {(['preparedBy', 'receiverSignature'] as const).map((k) => (
          <div key={k} className={a4 ? '' : 'mt-4'}>
            <div className="border-t border-black pt-1 text-center text-[0.9em]">
              <Bi k={k} />
            </div>
          </div>
        ))}
      </div>
      <PoweredBy className="mt-3" />
    </div>
  )
}

/** Statement of account for a period (A4), for customers and suppliers. */
export function StatementDoc({ s }: { s: StatementModel }) {
  return (
    <WithArabic on={s.seller.arabic}>
      <StatementBody s={s} />
    </WithArabic>
  )
}

function StatementBody({ s }: { s: StatementModel }) {
  const arabic = useArabic()
  const th = 'border-b border-black px-1.5 py-1 text-start align-bottom font-semibold'
  const thEnd = `${th} text-end`
  const td = 'border-b border-slate-300 px-1.5 py-1 align-top'
  const tdEnd = `${td} text-end tabular-nums`
  const money = (v: string | null) => (v === null ? '' : grp(v))
  return (
    <div dir="ltr" className="receipt mx-auto w-[186mm] bg-white text-[11px] leading-snug text-black">
      <div className="flex items-start justify-between gap-6">
        <div className="flex items-start gap-3">
          {s.logo && <img src={s.logo} alt="" className="max-h-[22mm] max-w-[40mm] object-contain" />}
          <SellerBlock r={s} />
        </div>
        <div className="text-end">
          <div className="text-[22px] font-bold">{en.receipt.statement}</div>
          {arabic && (
            <div className="text-[20px] font-bold" dir="rtl" lang="ar">
              {arReceipt.statement}
            </div>
          )}
          <div className="mt-2">
            <Bi k="date" />: {receiptDate(s.issuedAt)}
          </div>
          <div>
            <Bi k="period" />: {s.from ? `${isoDate(s.from)} – ${isoDate(s.to)}` : <Bi k="allDates" />}
            {!s.from && ` – ${isoDate(s.to)}`}
          </div>
        </div>
      </div>
      <div className="mt-4 rounded border border-black p-2">
        <div className="font-semibold">
          <Bi k={s.party === 'customer' ? 'customer' : 'supplier'} />
        </div>
        <div className="text-[13px] font-bold" dir="auto">
          {s.name}
        </div>
        {s.mobile && <div dir="ltr">{s.mobile}</div>}
        {s.vat_number && (
          <div>
            <Bi k="vatNo" />: <span dir="ltr">{s.vat_number}</span>
          </div>
        )}
      </div>
      <table className="mt-4 w-full border-collapse">
        <thead>
          <tr>
            <th className={th}>
              <Bi k="date" />
            </th>
            <th className={th}>
              <Bi k="details" />
            </th>
            <th className={thEnd}>
              <Bi k="debit" />
            </th>
            <th className={thEnd}>
              <Bi k="credit" />
            </th>
            <th className={thEnd}>
              <Bi k="runningBalance" />
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className={td}>{s.from ? isoDate(s.from) : ''}</td>
            <td className={`${td} font-semibold`}>
              <Bi k="openingBalance" />
            </td>
            <td className={tdEnd} />
            <td className={tdEnd} />
            <td className={`${tdEnd} font-semibold`}>{grp(s.opening)}</td>
          </tr>
          {s.entries.map((e, i) => (
            <tr key={i}>
              <td className={`${td} whitespace-nowrap`}>{isoDate(e.date)}</td>
              <td className={td}>
                {en.receipt.entryKind[e.kind]}
                {arabic && (
                  <>
                    {' · '}
                    <span dir="rtl" lang="ar">
                      {arReceipt.entryKind[e.kind]}
                    </span>
                  </>
                )}{' '}
                {e.number && <span dir="ltr">{e.number}</span>}
                {e.note && <div className="text-[0.9em] text-slate-600">{e.note}</div>}
              </td>
              <td className={tdEnd}>{money(e.debit)}</td>
              <td className={tdEnd}>{money(e.credit)}</td>
              <td className={tdEnd}>{grp(e.balance)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="ms-auto mt-3 w-[80mm]">
        <Row strong label={<Bi k="closingBalance" />} value={`OMR ${grp(s.closing)}`} />
      </div>
      <PoweredBy className="mt-6" />
    </div>
  )
}
