import { useTranslation } from 'react-i18next'
import { useBusiness } from '../app/business'
import { SubNav } from './ui'

/** Tabs shared by the POS, drawer, sales history, proformas and customers pages. */
export function SalesNav() {
  const { t } = useTranslation()
  const { can } = useBusiness()
  const items: { to: string; label: string; end: boolean }[] = []
  if (can('sale.create')) {
    items.push({ to: '/pos', label: t('pos.title'), end: true })
    items.push({ to: '/invoice/new', label: t('invoice.tab'), end: false })
    items.push({ to: '/pos/drawer', label: t('sessions.title'), end: false })
  }
  if (can('sale.view_all') || can('sale.view_own')) items.push({ to: '/sales', label: t('sales.title'), end: false })
  if (can('proforma.write') || can('sale.view_all')) items.push({ to: '/proformas', label: t('proformas.title'), end: false })
  if (can('customer.write')) items.push({ to: '/customers', label: t('customers.title'), end: false })
  if (can('sale.create') || can('device.manage')) items.push({ to: '/sync', label: t('sync.title'), end: false })
  return <SubNav items={items} />
}
