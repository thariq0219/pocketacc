import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useBusiness, useUnits } from '../app/business'
import type { ProformaItem } from '../data/api/sales'
import { lineKey, toCartItem, type CartLine } from '../domain/cart'
import { ProductPicker, type PickedItem } from './ProductPicker'
import { QuickAddModal } from './QuickAddModal'
import { Alert, Button, Card, MoneyText, PageHeader } from './ui'

/**
 * Converting a proforma with one-off lines: invoices are made of catalog items, so each one-off
 * line is first turned into an item (quick add, with its name and price) or matched to an existing
 * one. It is then sold at the price approved on the proforma.
 */
export function ProformaOneOffs({
  number,
  lines,
  onDone,
}: {
  number: string
  lines: ProformaItem[]
  onDone: (mapped: Record<string, CartLine>) => void
}) {
  const { t } = useTranslation()
  const { businessId, canWrite } = useBusiness()
  const units = useUnits(businessId)
  const canCreate = canWrite('product.quick_add') || canWrite('product.write')
  const [picked, setPicked] = useState<Record<string, PickedItem>>({})
  const [creating, setCreating] = useState<ProformaItem | null>(null)

  const choose = (line: ProformaItem, item: PickedItem) => setPicked((p) => ({ ...p, [line.id]: item }))
  const done = lines.every((l) => picked[l.id])

  const finish = () => {
    const mapped: Record<string, CartLine> = {}
    for (const l of lines) {
      const item = picked[l.id]
      const allows = units.data?.find((u) => u.id === item.unit_id)?.allows_decimal ?? true
      mapped[l.id] = {
        ...toCartItem(item, allows),
        key: `${lineKey(item.product_id, item.variant_id)}:${l.line_no}`,
        quantity: l.quantity.replace(/\.?0+$/, ''),
        price: l.unit_price,
        discount: l.line_discount,
        fixed_price: true,
      }
    }
    onDone(mapped)
  }

  return (
    <>
      <PageHeader title={`${t('proformas.convertTitle')} · ${number}`} />
      <div className="space-y-3">
        <Alert tone="info">{t('proformas.convertHelp')}</Alert>
        {!canCreate && <Alert tone="warning">{t('proformas.cannotCreate')}</Alert>}
        {lines.map((l) => (
          <Card key={l.id} className="space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div className="font-medium">{l.name_en}</div>
              <div className="text-sm text-slate-600">
                {l.quantity.replace(/\.?0+$/, '')} × <MoneyText value={l.unit_price} />
              </div>
            </div>
            {picked[l.id] ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm text-emerald-700">{t('proformas.matched', { name: picked[l.id].label })}</span>
                <Button
                  variant="ghost"
                  onClick={() =>
                    setPicked((p) => {
                      const next = { ...p }
                      delete next[l.id]
                      return next
                    })
                  }
                >
                  {t('proformas.changeItem')}
                </Button>
              </div>
            ) : (
              <div className="space-y-2">
                {canCreate && <Button onClick={() => setCreating(l)}>{t('proformas.createItem')}</Button>}
                <p className="text-xs text-slate-500">{t('proformas.chooseItem')}</p>
                <ProductPicker businessId={businessId} onPick={(item) => choose(l, item)} />
              </div>
            )}
          </Card>
        ))}
        <div className="flex justify-end">
          <Button className="min-h-12" disabled={!done} onClick={finish}>
            {t('proformas.continue')}
          </Button>
        </div>
      </div>
      <QuickAddModal
        businessId={businessId}
        text={creating?.name_en ?? null}
        price={creating ? creating.unit_price : undefined}
        onClose={() => setCreating(null)}
        onAdded={(item) => {
          if (creating) choose(creating, item)
          setCreating(null)
        }}
      />
    </>
  )
}
