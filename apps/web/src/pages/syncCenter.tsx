import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useAuth } from '../app/AuthProvider'
import { refreshStock, useBranches, useBusiness, useLocalName } from '../app/business'
import { AppLayout } from '../app/layouts'
import { useErrorText } from '../components/hooks'
import { SalesNav } from '../components/SalesNav'
import { Alert, Badge, Button, Card, Code, EmptyState, MoneyText, PageHeader, SupportText, Table, Td, Th } from '../components/ui'
import { deviceService } from '../data/api/devices'
import { businessService } from '../data/api/services'
import { receiptDate } from '../domain/receipt'
import { refreshCatalog } from '../lib/offline/catalog'
import type { OutboxEntry, SyncState } from '../lib/offline/db'
import { offlineHoursLeft, reuseDevice } from '../lib/offline/device'
import { useCatalogInfo, useLocalDevices, useOnline, useOutbox } from '../lib/offline/hooks'
import { retryEntry, syncOutbox } from '../lib/offline/sync'

const tones: Record<SyncState, 'slate' | 'green' | 'amber' | 'red' | 'sky'> = {
  pending: 'amber',
  synchronizing: 'sky',
  synced: 'green',
  failed: 'amber',
  requires_attention: 'red',
}

/**
 * Sync Center (docs/OFFLINE_SYNC.md §8): sales made offline and their state, this browser's
 * tills, and for owners the list of registered devices with revoke.
 */
export function SyncCenterPage() {
  const { t } = useTranslation()
  const errorText = useErrorText()
  const qc = useQueryClient()
  const { businessId, can } = useBusiness()
  const { session } = useAuth()
  const userId = session?.user.id ?? ''
  const online = useOnline()
  const outbox = useOutbox(businessId)
  const catalog = useCatalogInfo(businessId)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const unsynced = outbox.filter((e) => e.state !== 'synced')

  const sync = useMutation({
    mutationFn: () =>
      syncOutbox(businessId, userId, {
        onSynced: () =>
          void Promise.all([qc.invalidateQueries({ queryKey: ['sales', businessId] }), refreshStock(qc, businessId)]),
      }),
    networkMode: 'always',
    onMutate: () => setError(''),
    onSuccess: (r) => setNotice(t('sync.report', { synced: r.synced, failed: r.failed, attention: r.attention })),
    onError: (e) => setError(errorText(e)),
  })

  const reload = useMutation({
    mutationFn: () => refreshCatalog(businessId, true),
    onMutate: () => setError(''),
    onSuccess: (r) => setNotice(t('sync.catalogDone', { count: r.items })),
    onError: (e) => setError(errorText(e)),
  })

  // A file with every unsynced sale, for support or bookkeeping if a device must be replaced.
  const exportJson = () => {
    const blob = new Blob([JSON.stringify(unsynced, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `pocketacc-unsynced-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <AppLayout>
      <PageHeader
        title={t('sync.title')}
        actions={
          <div className="flex flex-wrap gap-2">
            {unsynced.length > 0 && (
              <Button variant="secondary" onClick={exportJson}>
                {t('sync.export')}
              </Button>
            )}
            <Button onClick={() => sync.mutate()} disabled={!online || sync.isPending}>
              {t('sync.syncNow')}
            </Button>
          </div>
        }
      />
      <SalesNav />
      <div className="space-y-4">
        {!online && <Alert tone="warning">{t('sync.offlineHelp')}</Alert>}
        {error && <Alert>{error}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}

        <Card>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold">{t('sync.catalog')}</h2>
              <p className="text-sm text-slate-600">
                {catalog
                  ? t('sync.catalogInfo', {
                      items: catalog.items,
                      customers: catalog.customers,
                      time: receiptDate(catalog.synced_at),
                    })
                  : t('sync.catalogNone')}
              </p>
            </div>
            <Button variant="secondary" onClick={() => reload.mutate()} disabled={!online || reload.isPending}>
              {t('sync.refreshCatalog')}
            </Button>
          </div>
          <ThisBrowserDevices businessId={businessId} canManage={can('device.manage')} online={online} />
        </Card>

        <Card>
          <h2 className="mb-2 font-semibold">{t('sync.queue')}</h2>
          {outbox.length === 0 ? (
            <EmptyState>{t('sync.empty')}</EmptyState>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>{t('sync.number')}</Th>
                  <Th>{t('sync.madeAt')}</Th>
                  <Th end>{t('sync.total')}</Th>
                  <Th>{t('sync.state')}</Th>
                  <Th />
                </tr>
              </thead>
              <tbody>
                {outbox.map((e) => (
                  <OutboxRow key={e.id} e={e} mine={e.user_id === userId} />
                ))}
              </tbody>
            </Table>
          )}
        </Card>

        {can('device.manage') && <DeviceList businessId={businessId} />}
      </div>
    </AppLayout>
  )
}

function OutboxRow({ e, mine }: { e: OutboxEntry; mine: boolean }) {
  const { t } = useTranslation()
  const flags = e.result?.flags ?? []
  return (
    <tr>
      <Td>
        <Code>{e.invoice_number}</Code>
      </Td>
      <Td>{receiptDate(e.created_at)}</Td>
      <Td end>
        <MoneyText value={e.grand_total} />
      </Td>
      <Td>
        <div className="space-y-1">
          <Badge tone={tones[e.state]}>{t(`sync.states.${e.state}`)}</Badge>
          {e.last_error && e.state !== 'synced' && (
            <p className="text-xs text-slate-600">{t(`errors.${e.last_error}`, { defaultValue: t('errors.generic') })}</p>
          )}
          {/* The online attempt had reached the server: it kept its own number. */}
          {e.result && e.result.invoice_number !== e.invoice_number && (
            <p className="text-xs text-slate-600">{t('sync.savedAs', { number: e.result.invoice_number })}</p>
          )}
          {!mine && e.state !== 'synced' && <p className="text-xs text-slate-600">{t('sync.otherUser')}</p>}
          {flags.length > 0 && (
            <p className="text-xs text-amber-800">{flags.map((f) => t(`sync.flags.${f}`, { defaultValue: f })).join(' · ')}</p>
          )}
        </div>
      </Td>
      <Td end>
        {(e.state === 'failed' || e.state === 'requires_attention') && (
          <Button variant="secondary" onClick={() => void retryEntry(e.id)}>
            {t('sync.retry')}
          </Button>
        )}
      </Td>
    </tr>
  )
}

function ThisBrowserDevices({ businessId, canManage, online }: { businessId: string; canManage: boolean; online: boolean }) {
  const { t } = useTranslation()
  const name = useLocalName()
  const errorText = useErrorText()
  const qc = useQueryClient()
  const reuse = useMutation({
    mutationFn: (branchId: string) => reuseDevice(businessId, branchId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['devices', businessId] }),
  })
  const branches = useBranches(businessId)
  const devices = useLocalDevices(businessId)
  const [now] = useState(() => new Date())
  if (devices.length === 0) return <p className="mt-3 text-sm text-slate-600">{t('sync.noDevice')}</p>
  return (
    <ul className="mt-3 space-y-2">
      {devices.map((d) => {
        const b = branches.data?.find((x) => x.id === d.branch_id)
        return (
          <li key={d.id} className="rounded-lg p-3 text-sm ring-1 ring-slate-200">
            <div className="flex flex-wrap items-center gap-2">
              <Code>{d.code}</Code>
              <span className="font-medium">{b ? name(b.name_en, b.name_ar) : ''}</span>
              {d.status !== 'active' && <Badge tone="red">{t('sync.revoked')}</Badge>}
            </div>
            <p className="mt-1 text-slate-600">
              {t('sync.deviceInfo', {
                numbers: d.numbers.length,
                hours: Math.floor(offlineHoursLeft(d, now)),
                time: receiptDate(d.last_online_at),
              })}
            </p>
            {d.status !== 'active' && canManage && (
              <Button
                className="mt-2"
                variant="secondary"
                disabled={!online || reuse.isPending}
                onClick={() => {
                  if (window.confirm(t('sync.useAgainConfirm'))) reuse.mutate(d.branch_id)
                }}
              >
                {t('sync.useAgain')}
              </Button>
            )}
          </li>
        )
      })}
      {reuse.data && (
        <li>
          <Alert tone="success">{t('sync.usedAgain', { code: reuse.data.code })}</Alert>
        </li>
      )}
      {reuse.isError && (
        <li>
          <Alert>{errorText(reuse.error)}</Alert>
        </li>
      )}
    </ul>
  )
}

function DeviceList({ businessId }: { businessId: string }) {
  const { t } = useTranslation()
  const name = useLocalName()
  const errorText = useErrorText()
  const qc = useQueryClient()
  const branches = useBranches(businessId)
  const list = useQuery({ queryKey: ['devices', businessId], queryFn: () => deviceService.list(businessId) })
  const sub = useQuery({
    queryKey: ['subscription', businessId],
    queryFn: () => businessService.currentSubscription(businessId),
    retry: false,
  })
  const active = (list.data ?? []).filter((d) => d.status === 'active').length
  const limit = sub.data?.max_devices
  const revoke = useMutation({
    mutationFn: (id: string) => deviceService.revoke(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['devices', businessId] }),
  })
  return (
    <Card>
      <h2 className="font-semibold">{t('sync.devices')}</h2>
      <p className="mb-2 text-sm text-slate-600">{t('sync.devicesHelp')}</p>
      {list.data && limit !== undefined && (
        <p className={`mb-2 text-sm font-semibold ${active >= limit ? 'text-amber-700' : 'text-slate-700'}`}>
          {t('sync.devicesUsed', { used: active, limit })}
          {active >= limit && (
            <>
              {' '}
              <SupportText text={t('sync.devicesFull')} />
            </>
          )}
        </p>
      )}
      {list.isError && <Alert>{errorText(list.error)}</Alert>}
      {revoke.isError && <Alert>{errorText(revoke.error)}</Alert>}
      {list.data && list.data.length === 0 && <EmptyState>{t('sync.noDevices')}</EmptyState>}
      {list.data && list.data.length > 0 && (
        <Table>
          <thead>
            <tr>
              <Th>{t('sync.device')}</Th>
              <Th>{t('sync.branch')}</Th>
              <Th>{t('sync.lastSeen')}</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {list.data.map((d) => {
              const b = branches.data?.find((x) => x.id === d.branch_id)
              return (
                <tr key={d.id}>
                  <Td>
                    <Code>{d.device_code}</Code> {d.label}
                  </Td>
                  <Td>{b ? name(b.name_en, b.name_ar) : ''}</Td>
                  <Td>{d.last_seen_at ? receiptDate(d.last_seen_at) : '—'}</Td>
                  <Td end>
                    {d.status === 'active' ? (
                      <Button
                        variant="secondary"
                        disabled={revoke.isPending}
                        onClick={() => window.confirm(t('sync.revokeConfirm', { code: d.device_code })) && revoke.mutate(d.id)}
                      >
                        {t('sync.revoke')}
                      </Button>
                    ) : (
                      <Badge tone="red">{t('sync.revoked')}</Badge>
                    )}
                  </Td>
                </tr>
              )
            })}
          </tbody>
        </Table>
      )}
    </Card>
  )
}
