import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useBusiness } from '../app/business'
import { salesService, type BusinessProfile, type PosButton } from '../data/api/sales'
import { useErrorText } from './hooks'
import { ProductPicker } from './ProductPicker'
import { Alert, Button, Card, Code, EmptyState } from './ui'

const MAX = 24
const LABEL_MAX = 24

/** Sales screen quick buttons: items sold often, one tap (or Alt+1–9) to add them. */
export function PosButtonsCard({ profile }: { profile: BusinessProfile }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId, canWrite } = useBusiness()
  const writable = canWrite('settings.print') || canWrite('business.settings')
  const [buttons, setButtons] = useState<PosButton[]>(profile.settings?.pos_favourites ?? [])
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null)

  const save = useMutation({
    mutationFn: () =>
      salesService.updateSettings(businessId, {
        pos_favourites: buttons.map((b) => ({ sku: b.sku, label: b.label.trim() || b.sku.slice(0, LABEL_MAX) })),
      }),
    onSuccess: async () => {
      setMsg({ tone: 'success', text: t('common.saved') })
      await qc.invalidateQueries({ queryKey: ['business-profile', businessId] })
    },
    onError: (e) => setMsg({ tone: 'error', text: errorText(e) }),
  })

  const change = (next: PosButton[]) => {
    setMsg(null)
    setButtons(next)
  }

  return (
    <Card>
      <h2 className="mb-1 text-lg font-semibold">{t('settings.posButtons')}</h2>
      <p className="mb-3 text-sm text-slate-600">{t('settings.posButtonsHelp')}</p>
      {buttons.length === 0 ? (
        <EmptyState>{t('settings.posButtonsEmpty')}</EmptyState>
      ) : (
        <ol className="mb-3 divide-y divide-slate-100">
          {buttons.map((b, i) => (
            <li key={b.sku} className="flex flex-wrap items-center gap-2 py-2">
              <span className="w-12 text-xs text-slate-500">{i < 9 ? `Alt+${i + 1}` : ''}</span>
              <input
                aria-label={`${t('settings.posButtonText')} ${b.sku}`}
                className="min-h-11 w-40 rounded-lg border border-slate-300 bg-white px-2 text-sm"
                maxLength={LABEL_MAX}
                value={b.label}
                disabled={!writable}
                onChange={(e) => change(buttons.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
              />
              <Code>{b.sku}</Code>
              {writable && (
                <span className="ms-auto flex gap-1">
                  {i > 0 && (
                    <Button
                      variant="ghost"
                      aria-label={`${t('settings.moveUp')} ${b.label}`}
                      onClick={() => change([...buttons.slice(0, i - 1), b, buttons[i - 1], ...buttons.slice(i + 1)])}
                    >
                      ↑
                    </Button>
                  )}
                  <Button variant="ghost" onClick={() => change(buttons.filter((_, j) => j !== i))}>
                    {t('common.remove')}
                  </Button>
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
      {writable && buttons.length < MAX && (
        <div className="mb-3 space-y-1">
          <p className="text-sm text-slate-700">{t('settings.posButtonsAdd')}</p>
          <ProductPicker
            businessId={businessId}
            onPick={(item) => {
              if (buttons.some((b) => b.sku === item.sku)) return
              change([...buttons, { sku: item.sku, label: item.label.slice(0, LABEL_MAX) }])
            }}
          />
        </div>
      )}
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      {writable && (
        <Button className="mt-3" loading={save.isPending} onClick={() => save.mutate()}>
          {t('common.save')}
        </Button>
      )}
    </Card>
  )
}
