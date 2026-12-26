import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { StatementModel } from '../domain/receipt'
import { PrintPortal, StatementDoc } from './Receipt'
import { PdfShareButton } from './SalePrint'
import { Button } from './ui'

/**
 * Print / share a statement of account (A4). The print copy is mounted only while printing, so
 * it never competes with another document on the same page.
 */
export function StatementToolbar({ model, disabled }: { model: StatementModel; disabled?: boolean }) {
  const { t } = useTranslation()
  const [printing, setPrinting] = useState(false)

  useEffect(() => {
    if (!printing) return
    const done = () => setPrinting(false)
    window.addEventListener('afterprint', done, { once: true })
    // Let the portal lay out first.
    const timer = setTimeout(() => window.print(), 150)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('afterprint', done)
    }
  }, [printing])

  const name = `${t('statement.fileName')}-${model.name}-${model.to}`
  return (
    <div className="no-print flex flex-wrap items-center gap-2">
      <Button variant="secondary" onClick={() => setPrinting(true)} disabled={disabled || printing}>
        {t('statement.print')}
      </Button>
      <PdfShareButton fileName={name}>
        <StatementDoc s={model} />
      </PdfShareButton>
      {printing && (
        <PrintPortal paper="a4">
          <StatementDoc s={model} />
        </PrintPortal>
      )}
    </div>
  )
}

/** From / to date inputs for a statement period (empty "from" = since the first entry). */
export function PeriodPicker({ from, to, onChange }: { from: string; to: string; onChange: (from: string, to: string) => void }) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="text-sm">
        <span className="mb-1 block font-medium text-slate-700">{t('statement.from')}</span>
        <input
          type="date"
          value={from}
          max={to}
          onChange={(e) => onChange(e.target.value, to)}
          className="min-h-11 rounded-lg px-3 ring-1 ring-slate-300"
        />
      </label>
      <label className="text-sm">
        <span className="mb-1 block font-medium text-slate-700">{t('statement.to')}</span>
        <input
          type="date"
          value={to}
          min={from || undefined}
          onChange={(e) => e.target.value && onChange(from, e.target.value)}
          className="min-h-11 rounded-lg px-3 ring-1 ring-slate-300"
        />
      </label>
      {from && (
        <Button variant="ghost" onClick={() => onChange('', to)}>
          {t('statement.allDates')}
        </Button>
      )}
    </div>
  )
}
