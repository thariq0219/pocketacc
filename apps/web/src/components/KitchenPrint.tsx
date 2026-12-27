import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { OrderType } from '../domain/menu'
import { printTicket } from '../lib/print/helper'
import type { StationJob } from '../lib/print/kitchen'
import { Button } from './ui'

type State = 'printing' | 'printed' | 'no_printer' | { error: string }

/** Kitchen tickets of a paid order: printed once automatically, each station can be retried. */
export function KitchenPrintStatus({ jobs }: { jobs: StationJob[] }) {
  const { t } = useTranslation()
  const [states, setStates] = useState<Record<string, State>>({})
  const started = useRef<StationJob[] | null>(null)
  const print = (job: StationJob) => runJob(job, setStates, (type) => t(`restaurant.types.${type}`))

  useEffect(() => {
    if (started.current === jobs) return
    started.current = jobs
    // One station after another: a single helper and often a single network.
    void (async () => {
      for (const job of jobs) await runJob(job, setStates, (type) => t(`restaurant.types.${type}`))
    })()
  }, [jobs, t])

  if (jobs.length === 0) return null
  return (
    <section aria-label={t('restaurant.kitchenTickets')} className="space-y-1 rounded-lg border border-slate-200 p-3 text-sm">
      <h3 className="font-semibold">{t('restaurant.kitchenTickets')}</h3>
      <ul className="space-y-1">
        {jobs.map((job) => {
          const st = states[job.stationId] ?? 'printing'
          return (
            <li key={job.stationId} className="flex items-center justify-between gap-2">
              <span>
                {job.ticket.station}: {st === 'printing' && <span className="text-slate-500">{t('restaurant.printing')}</span>}
                {st === 'printed' && <span className="text-emerald-700">{t('restaurant.printed')}</span>}
                {st === 'no_printer' && <span className="text-amber-700">{t('restaurant.noPrinter')}</span>}
                {typeof st === 'object' && <span className="text-red-700">{t(`restaurant.printErrors.${st.error}`)}</span>}
              </span>
              {typeof st === 'object' && (
                <Button variant="secondary" onClick={() => void print(job)}>
                  {t('restaurant.retry')}
                </Button>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

async function runJob(
  job: StationJob,
  setStates: (f: (s: Record<string, State>) => Record<string, State>) => void,
  typeLabel: (t: OrderType) => string,
) {
  if (!job.printer) {
    setStates((s) => ({ ...s, [job.stationId]: 'no_printer' }))
    return
  }
  setStates((s) => ({ ...s, [job.stationId]: 'printing' }))
  try {
    await printTicket(job.printer, job.ticket, typeLabel)
    setStates((s) => ({ ...s, [job.stationId]: 'printed' }))
  } catch (e) {
    setStates((s) => ({ ...s, [job.stationId]: { error: e instanceof Error ? e.message : 'print_failed' } }))
  }
}
