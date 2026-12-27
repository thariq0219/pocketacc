import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocalName } from '../app/business'
import type { MenuData } from '../data/api/restaurant'
import {
  choiceProblems,
  chosenOptions,
  groupsFor,
  nameWithOptions,
  optionsTotal,
  ORDER_TYPES,
  toggleOption,
  type ChosenOption,
  type MenuGroup,
  type OrderDetails,
} from '../domain/menu'
import { Money } from '../domain/money'
import type { CachedItem } from '../lib/offline/db'
import { itemsInCategory } from '../lib/offline/menu'
import { Button, Modal, MoneyText, TextField } from './ui'

/** What the till adds to the cart: the item with its options (price already included) and note. */
export interface MenuPick {
  item: CachedItem
  label: string
  modifiers: ChosenOption[]
  note: string
  price: string
}

/** Order type buttons and the car / customer details field. */
export function OrderTypeBar({ value, onChange }: { value: OrderDetails; onChange: (v: OrderDetails) => void }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-2">
      <div role="radiogroup" aria-label={t('restaurant.orderType')} className="grid grid-cols-3 gap-2">
        {ORDER_TYPES.map((type) => (
          <button
            key={type}
            type="button"
            role="radio"
            aria-checked={value.type === type}
            onClick={() => onChange({ ...value, type })}
            className={`min-h-12 rounded-lg px-2 text-sm font-semibold ring-1 ${
              value.type === type ? 'bg-brand-600 text-white ring-brand-600' : 'bg-white text-slate-700 ring-slate-300'
            }`}
          >
            {t(`restaurant.types.${type}`)}
          </button>
        ))}
      </div>
      {value.type === 'car' && (
        <TextField
          label={t('restaurant.carDetails')}
          placeholder={t('restaurant.carPlaceholder')}
          maxLength={60}
          value={value.ref}
          onChange={(e) => onChange({ ...value, ref: e.target.value })}
        />
      )}
    </div>
  )
}

/** Category tabs and large product tiles from the device catalog (works offline). */
export function RestaurantMenu({
  businessId,
  menu,
  onPick,
}: {
  businessId: string
  menu: MenuData
  onPick: (pick: MenuPick) => void
}) {
  const { t } = useTranslation()
  const name = useLocalName()
  const categories = menu.categories.filter((c) => c.is_active)
  const [category, setCategory] = useState<string | null>(categories[0]?.id ?? null)
  const [items, setItems] = useState<CachedItem[]>([])
  const [choosing, setChoosing] = useState<{ item: CachedItem; groups: MenuGroup[] } | null>(null)

  useEffect(() => {
    let alive = true
    void itemsInCategory(businessId, category).then((rows) => alive && setItems(rows))
    return () => {
      alive = false
    }
  }, [businessId, category])

  const label = (i: CachedItem) => (i.product_en ? `${name(i.product_en, i.product_ar)} – ` : '') + name(i.name_en, i.name_ar)
  const tap = (item: CachedItem) => {
    const groups = groupsFor(item.product_id, menu.groups, menu.links)
    if (groups.length > 0 || item.open_price) setChoosing({ item, groups })
    else onPick({ item, label: label(item), modifiers: [], note: '', price: item.selling_price })
  }

  return (
    <div className="space-y-3">
      <nav aria-label={t('restaurant.categories')} className="flex gap-2 overflow-x-auto pb-1">
        {[
          ...categories.map((c) => ({ id: c.id as string | null, label: name(c.name_en, c.name_ar) })),
          { id: null, label: t('restaurant.other') },
        ].map((c) => (
          <button
            key={c.id ?? 'none'}
            type="button"
            aria-pressed={category === c.id}
            onClick={() => setCategory(c.id)}
            className={`min-h-11 shrink-0 rounded-full px-4 text-sm font-semibold ring-1 ${
              category === c.id ? 'bg-slate-900 text-white ring-slate-900' : 'bg-white text-slate-700 ring-slate-300'
            }`}
          >
            {c.label}
          </button>
        ))}
      </nav>
      {items.length === 0 ? (
        <p className="text-sm text-slate-500">{t('restaurant.noItems')}</p>
      ) : (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
          {items.map((i) => (
            <button
              key={i.key}
              type="button"
              onClick={() => tap(i)}
              className="flex min-h-20 flex-col justify-between rounded-xl bg-white p-3 text-start ring-1 ring-slate-200 hover:bg-brand-50 hover:ring-brand-300"
            >
              <span className="text-sm leading-tight font-semibold">{label(i)}</span>
              <span className="mt-1 text-xs text-slate-500">
                {i.open_price ? t('restaurant.priceAtSale') : <MoneyText value={i.selling_price} />}
              </span>
            </button>
          ))}
        </div>
      )}
      {choosing && (
        <OptionsModal
          label={label(choosing.item)}
          item={choosing.item}
          groups={choosing.groups}
          onClose={() => setChoosing(null)}
          onConfirm={(pick) => {
            onPick(pick)
            setChoosing(null)
          }}
        />
      )}
    </div>
  )
}

/** Choose the options of one item, add a kitchen note, see the price. */
export function OptionsModal({
  label,
  item,
  groups,
  onClose,
  onConfirm,
}: {
  label: string
  item: CachedItem
  groups: MenuGroup[]
  onClose: () => void
  onConfirm: (pick: MenuPick) => void
}) {
  const { t, i18n } = useTranslation()
  const name = useLocalName()
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [note, setNote] = useState('')
  const [openPrice, setOpenPrice] = useState('')
  const problems = choiceProblems(groups, chosen)
  const options = chosenOptions(groups, chosen)
  const base = item.open_price ? (/^\d+(\.\d{1,3})?$/.test(openPrice) ? openPrice : '0') : item.selling_price
  const price = Money.of(base).plus(optionsTotal(options)).toString()
  const priceOk = !item.open_price || !Money.of(base).isZero()

  const rule = (g: MenuGroup) =>
    g.min_select === g.max_select
      ? t('restaurant.chooseExactly', { n: g.max_select })
      : g.min_select > 0
        ? t('restaurant.chooseBetween', { min: g.min_select, max: g.max_select })
        : t('restaurant.chooseUpTo', { n: g.max_select })

  return (
    <Modal open title={label} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (problems.length > 0 || !priceOk) return
          onConfirm({
            item,
            label: nameWithOptions(label, options, i18n.language === 'ar' ? 'ar' : 'en'),
            modifiers: options,
            note: note.trim(),
            price,
          })
        }}
      >
        {item.open_price && (
          <TextField
            label={t('restaurant.price')}
            inputMode="decimal"
            ltr
            value={openPrice}
            onChange={(e) => setOpenPrice(e.target.value.replace(/[^\d.]/g, ''))}
            autoFocus
          />
        )}
        {groups.map((g) => (
          <fieldset key={g.id} className="space-y-2">
            <legend className="text-sm font-semibold">
              {name(g.name_en, g.name_ar)} <span className="font-normal text-slate-500">· {rule(g)}</span>
            </legend>
            <div className="grid grid-cols-2 gap-2">
              {g.options.map((o) => (
                <button
                  key={o.id}
                  type="button"
                  aria-pressed={chosen.has(o.id)}
                  onClick={() => setChosen(toggleOption(groups, chosen, o.id))}
                  className={`flex min-h-12 items-center justify-between gap-2 rounded-lg px-3 text-start text-sm ring-1 ${
                    chosen.has(o.id) ? 'bg-brand-50 font-semibold text-brand-900 ring-brand-500' : 'bg-white ring-slate-300'
                  }`}
                >
                  <span>{name(o.name_en, o.name_ar)}</span>
                  {!Money.of(o.price_delta).isZero() && (
                    <span className="text-xs text-slate-500">
                      +<MoneyText value={o.price_delta} />
                    </span>
                  )}
                </button>
              ))}
            </div>
            {problems.includes(g.id) && chosen.size > 0 && <p className="text-xs text-amber-700">{rule(g)}</p>}
          </fieldset>
        ))}
        <TextField
          label={t('restaurant.note')}
          placeholder={t('restaurant.notePlaceholder')}
          maxLength={140}
          optional
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <div className="flex items-center justify-between gap-2">
          <span className="text-lg font-bold">
            <MoneyText value={price} />
          </span>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={problems.length > 0 || !priceOk}>
              {t('restaurant.add')}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  )
}
