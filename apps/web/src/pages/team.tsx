import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useBranches, useBusiness, useLocalName } from '../app/business'
import { AppLayout } from '../app/layouts'
import { useErrorText } from '../components/hooks'
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  EmptyState,
  Modal,
  PageHeader,
  SelectField,
  Spinner,
  SupportText,
  TextField,
} from '../components/ui'
import { inviteLink, teamService, type TeamMember, type TeamRole } from '../data/api/team'
import { formatDate } from '../i18n/format'
import type { Language } from '../i18n'

/**
 * Staff: invite people with a role, change roles and branch access, suspend or re-activate.
 * Each business has a user limit (members + open invitations); PocketAcc raises it on request.
 */
export function TeamPage() {
  const { t, i18n } = useTranslation()
  const lang = i18n.language as Language
  const qc = useQueryClient()
  const errorText = useErrorText()
  const { businessId, canWrite } = useBusiness()
  const localName = useLocalName()
  const branches = useBranches(businessId)
  const team = useQuery({ queryKey: ['team', businessId], queryFn: () => teamService.overview(businessId) })
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<TeamMember | null>(null)
  const writable = canWrite('user.manage')
  const activeBranches = (branches.data ?? []).filter((b) => b.is_active)
  const branchNames = (ids: string[] | null) =>
    ids === null
      ? t('team.allBranches')
      : ids
          .map((id) => {
            const b = activeBranches.find((x) => x.id === id)
            return b ? localName(b.name_en, b.name_ar) : '—'
          })
          .join(', ')
  const roleName = (r: { role_name_en: string; role_name_ar: string; role_code: string }) =>
    t(`business.roles.${r.role_code}`, { defaultValue: lang === 'ar' ? r.role_name_ar : r.role_name_en })

  const refresh = () => qc.invalidateQueries({ queryKey: ['team', businessId] })
  const act = useMutation({
    mutationFn: (fn: () => Promise<void>) => fn(),
    onSuccess: refresh,
    onError: (e) => setError(errorText(e)),
  })
  const run = (fn: () => Promise<void>) => {
    setError('')
    act.mutate(fn)
  }

  const d = team.data
  const full = d?.limit !== null && d !== undefined && d.used >= (d.limit ?? Infinity)

  return (
    <AppLayout>
      <PageHeader title={t('team.title')} />
      {team.isError && <Alert>{errorText(team.error)}</Alert>}
      {error && (
        <div className="mb-3">
          <Alert>{error}</Alert>
        </div>
      )}
      {team.isPending ? (
        <Spinner />
      ) : (
        d && (
          <div className="space-y-4">
            <Card>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm text-slate-600">{t('team.usage')}</div>
                  <div className="text-2xl font-bold">{t('team.usageCount', { used: d.used, limit: d.limit ?? '∞' })}</div>
                </div>
                {full && <Badge tone="amber">{t('team.full')}</Badge>}
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full bg-brand-600"
                  style={{ width: `${d.limit ? Math.min(100, Math.round((d.used / d.limit) * 100)) : 0}%` }}
                />
              </div>
              <p className="mt-2 text-xs text-slate-500">
                <SupportText text={t('team.limitHelp')} />
              </p>
            </Card>

            {writable && !full && <InviteCard roles={d.roles} branches={activeBranches} onDone={refresh} />}
            {writable && full && (
              <Alert tone="warning">
                <SupportText text={t('team.fullHelp')} />
              </Alert>
            )}

            <Card>
              <h2 className="mb-2 font-semibold">{t('team.members')}</h2>
              <ul className="divide-y divide-slate-100">
                {d.members.map((m) => (
                  <li key={m.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{m.full_name || m.email}</span>
                        {m.is_me && <Badge tone="sky">{t('team.you')}</Badge>}
                        <Badge tone={m.status === 'active' ? 'green' : 'red'}>{t(`team.status.${m.status}`)}</Badge>
                      </div>
                      <div className="text-sm text-slate-600">
                        <span dir="ltr">{m.email}</span> · {roleName(m)} · {branchNames(m.branch_ids)}
                      </div>
                    </div>
                    {writable && m.manageable && (
                      <div className="flex flex-wrap gap-2">
                        <Button variant="secondary" onClick={() => setEditing(m)}>
                          {t('common.edit')}
                        </Button>
                        <Button
                          variant={m.status === 'active' ? 'ghost' : 'secondary'}
                          disabled={act.isPending}
                          onClick={() => {
                            if (
                              m.status === 'active' &&
                              !window.confirm(t('team.suspendConfirm', { name: m.full_name || m.email }))
                            )
                              return
                            run(() => teamService.setStatus(m.id, m.status === 'active' ? 'suspended' : 'active'))
                          }}
                        >
                          {m.status === 'active' ? t('team.suspend') : t('team.activate')}
                        </Button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </Card>

            <Card>
              <h2 className="mb-2 font-semibold">{t('team.pending')}</h2>
              {d.invitations.length === 0 ? (
                <EmptyState>{t('team.noPending')}</EmptyState>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {d.invitations.map((i) => (
                    <li key={i.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                      <div>
                        <div className="font-medium" dir="ltr">
                          {i.email}
                        </div>
                        <div className="text-sm text-slate-600">
                          {roleName(i)} · {t('team.expires', { date: formatDate(i.expires_at, lang) })}
                        </div>
                      </div>
                      {writable && (
                        <Button variant="ghost" onClick={() => run(() => teamService.revoke(i.id))}>
                          {t('team.revoke')}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </div>
        )
      )}
      {editing && d && (
        <EditMemberModal
          member={editing}
          roles={d.roles}
          branches={activeBranches}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null)
            await refresh()
          }}
        />
      )}
    </AppLayout>
  )
}

type BranchOption = { id: string; name_en: string; name_ar: string | null }

function BranchChoice({
  branches,
  value,
  onChange,
}: {
  branches: BranchOption[]
  value: string[] | null
  onChange: (v: string[] | null) => void
}) {
  const { t } = useTranslation()
  const localName = useLocalName()
  if (branches.length < 2) return null
  return (
    <fieldset className="space-y-1">
      <legend className="text-sm text-slate-700">{t('team.branches')}</legend>
      <Checkbox label={t('team.allBranches')} checked={value === null} onChange={(e) => onChange(e.target.checked ? null : [])} />
      {value !== null &&
        branches.map((b) => (
          <Checkbox
            key={b.id}
            label={localName(b.name_en, b.name_ar)}
            checked={value.includes(b.id)}
            onChange={(e) => onChange(e.target.checked ? [...value, b.id] : value.filter((x) => x !== b.id))}
          />
        ))}
    </fieldset>
  )
}

function RoleSelect({ roles, value, onChange }: { roles: TeamRole[]; value: string; onChange: (v: string) => void }) {
  const { t, i18n } = useTranslation()
  const role = roles.find((r) => r.code === value)
  return (
    <div>
      <SelectField label={t('team.role')} value={value} onChange={(e) => onChange(e.target.value)}>
        {roles.map((r) => (
          <option key={r.code} value={r.code}>
            {t(`business.roles.${r.code}`, { defaultValue: i18n.language === 'ar' ? r.name_ar : r.name_en })}
          </option>
        ))}
      </SelectField>
      {role && (
        <p className="mt-1 text-xs text-slate-500">
          {t(`team.roleHelp.${role.code}`, { defaultValue: t('team.roleHelp.custom', { n: role.permissions.length }) })}
        </p>
      )}
    </div>
  )
}

function InviteCard({ roles, branches, onDone }: { roles: TeamRole[]; branches: BranchOption[]; onDone: () => void }) {
  const { t } = useTranslation()
  const errorText = useErrorText()
  const { businessId } = useBusiness()
  const [email, setEmail] = useState('')
  const [role, setRole] = useState(roles.find((r) => r.code === 'cashier')?.code ?? roles[0]?.code ?? '')
  const [branchIds, setBranchIds] = useState<string[] | null>(null)
  const [link, setLink] = useState('')
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const invite = useMutation({
    mutationFn: () => teamService.invite(businessId, email.trim().toLowerCase(), role, branchIds),
    onSuccess: (token) => {
      setLink(inviteLink(token))
      onDone()
    },
    onError: (e) => setError(errorText(e)),
  })
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setError('')
    setLink('')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError(t('errors.invalid_email'))
    if (branchIds !== null && branchIds.length === 0) return setError(t('team.pickBranch'))
    invite.mutate()
  }
  const message = t('team.inviteMessage', { link })
  return (
    <Card>
      <h2 className="mb-1 font-semibold">{t('team.invite')}</h2>
      <p className="mb-3 text-sm text-slate-600">{t('team.inviteHelp')}</p>
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2" noValidate>
        <TextField label={t('auth.email')} type="email" value={email} onChange={(e) => setEmail(e.target.value)} ltr />
        <RoleSelect roles={roles} value={role} onChange={setRole} />
        <div className="sm:col-span-2">
          <BranchChoice branches={branches} value={branchIds} onChange={setBranchIds} />
        </div>
        {error && (
          <div className="sm:col-span-2">
            <Alert>{error}</Alert>
          </div>
        )}
        <div className="sm:col-span-2">
          <Button type="submit" loading={invite.isPending}>
            {t('team.createInvite')}
          </Button>
        </div>
      </form>
      {link && (
        <div className="mt-4 space-y-2 rounded-xl bg-emerald-50 p-3">
          <p className="text-sm text-emerald-900">{t('team.inviteReady', { email })}</p>
          <input
            readOnly
            value={link}
            dir="ltr"
            className="w-full rounded-lg border border-emerald-200 bg-white px-2 py-2 text-xs"
          />
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                void navigator.clipboard?.writeText(link).then(() => setCopied(true))
              }}
            >
              {copied ? t('team.copied') : t('team.copyLink')}
            </Button>
            <a
              className="inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-semibold ring-1 ring-slate-300 hover:bg-slate-50"
              href={`https://wa.me/?text=${encodeURIComponent(message)}`}
              target="_blank"
              rel="noreferrer"
            >
              {t('team.shareWhatsApp')}
            </a>
          </div>
          <p className="text-xs text-emerald-900">{t('team.inviteOnce')}</p>
        </div>
      )}
    </Card>
  )
}

function EditMemberModal({
  member,
  roles,
  branches,
  onClose,
  onSaved,
}: {
  member: TeamMember
  roles: TeamRole[]
  branches: BranchOption[]
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const { t } = useTranslation()
  const errorText = useErrorText()
  const [role, setRole] = useState(member.role_code)
  const [branchIds, setBranchIds] = useState<string[] | null>(member.branch_ids)
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: async () => {
      if (role !== member.role_code) await teamService.setRole(member.id, role)
      if (JSON.stringify(branchIds) !== JSON.stringify(member.branch_ids)) await teamService.setBranches(member.id, branchIds)
    },
    onSuccess: onSaved,
    onError: (e) => setError(errorText(e)),
  })
  // A role the editor may not grant (e.g. a manager looking at an owner) is still shown.
  const options = roles.some((r) => r.code === member.role_code)
    ? roles
    : [{ code: member.role_code, name_en: member.role_name_en, name_ar: member.role_name_ar, permissions: [] }, ...roles]
  return (
    <Modal open title={member.full_name || member.email} onClose={onClose}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          setError('')
          if (branchIds !== null && branchIds.length === 0) return setError(t('team.pickBranch'))
          save.mutate()
        }}
      >
        <RoleSelect roles={options} value={role} onChange={setRole} />
        <BranchChoice branches={branches} value={branchIds} onChange={setBranchIds} />
        {error && <Alert>{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
