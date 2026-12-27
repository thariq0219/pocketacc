import {
  useEffect,
  useId,
  useRef,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react'
import { useTranslation } from 'react-i18next'
import { NavLink } from 'react-router-dom'
import type { Language } from '../i18n'
import { formatMoney, formatQty } from '../i18n/format'
import type { Tone } from './status'

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost'

export function Button({
  variant = 'primary',
  loading,
  className,
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; loading?: boolean }) {
  const styles: Record<ButtonVariant, string> = {
    primary: 'bg-brand-700 text-on-brand hover:bg-brand-800 disabled:bg-slate-400',
    secondary: 'bg-white text-slate-800 ring-1 ring-slate-300 hover:bg-slate-50',
    danger: 'bg-red-600 text-on-brand hover:bg-red-700 disabled:bg-slate-400',
    ghost: 'text-brand-700 hover:bg-brand-50',
  }
  return (
    <button
      className={cx(
        'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 disabled:cursor-not-allowed',
        styles[variant],
        className,
      )}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading && <span className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden />}
      {children}
    </button>
  )
}

interface FieldProps {
  label: string
  error?: string
  hint?: string
  optional?: boolean
}

function FieldWrapper({ id, label, error, hint, optional, children }: FieldProps & { id: string; children: ReactNode }) {
  const { t } = useTranslation()
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium text-slate-700">
        {label}
        {optional && <span className="ms-1 font-normal text-slate-400">({t('common.optional')})</span>}
      </label>
      {children}
      {hint && !error && (
        <p id={`${id}-hint`} className="text-xs text-slate-500">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-xs text-red-600" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

const inputClass = (error?: string) =>
  cx(
    'block min-h-11 w-full rounded-lg border bg-white px-3 text-base shadow-sm focus:outline-none focus:ring-2 sm:text-sm',
    error ? 'border-red-400 focus:ring-red-200' : 'border-slate-300 focus:border-brand-600 focus:ring-brand-100',
  )

export function TextField({
  label,
  error,
  hint,
  optional,
  ltr,
  ...rest
}: FieldProps & InputHTMLAttributes<HTMLInputElement> & { ltr?: boolean }) {
  const id = useId()
  return (
    <FieldWrapper id={id} label={label} error={error} hint={hint} optional={optional}>
      <input
        id={id}
        className={cx(inputClass(error), ltr && 'ltr-code')}
        dir={ltr ? 'ltr' : undefined}
        aria-invalid={Boolean(error) || undefined}
        aria-describedby={error ? `${id}-error` : hint ? `${id}-hint` : undefined}
        {...rest}
      />
    </FieldWrapper>
  )
}

export function SelectField({
  label,
  error,
  hint,
  optional,
  children,
  ...rest
}: FieldProps & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId()
  return (
    <FieldWrapper id={id} label={label} error={error} hint={hint} optional={optional}>
      <select id={id} className={inputClass(error)} aria-invalid={Boolean(error) || undefined} {...rest}>
        {children}
      </select>
    </FieldWrapper>
  )
}

export function Checkbox({ label, hint, ...rest }: { label: string; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId()
  return (
    <div className="flex min-h-11 items-center gap-3">
      <input id={id} type="checkbox" className="size-5 rounded border-slate-300 text-brand-700 focus:ring-brand-600" {...rest} />
      <label htmlFor={id} className="text-sm text-slate-700">
        {label}
        {hint && <span className="block text-xs text-slate-500">{hint}</span>}
      </label>
    </div>
  )
}

export function Alert({ tone = 'error', children }: { tone?: 'error' | 'info' | 'success' | 'warning'; children: ReactNode }) {
  const tones = {
    error: 'bg-red-50 text-red-800 ring-red-200',
    info: 'bg-sky-50 text-sky-800 ring-sky-200',
    success: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
    warning: 'bg-amber-50 text-amber-900 ring-amber-200',
  }
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={cx('rounded-lg px-4 py-3 text-sm ring-1', tones[tone])}>
      {children}
    </div>
  )
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-200', className)}>{children}</div>
}

export function Spinner() {
  const { t } = useTranslation()
  return (
    <div className="flex min-h-[50vh] items-center justify-center" role="status">
      <span className="size-8 animate-spin rounded-full border-4 border-brand-600 border-t-transparent" aria-hidden />
      <span className="sr-only">{t('common.loading')}</span>
    </div>
  )
}

export function Badge({ children, tone = 'slate' }: { children: ReactNode; tone?: Tone }) {
  const tones = {
    slate: 'bg-slate-100 text-slate-700',
    green: 'bg-emerald-100 text-emerald-800',
    amber: 'bg-amber-100 text-amber-900',
    red: 'bg-red-100 text-red-800',
    sky: 'bg-sky-100 text-sky-800',
  }
  return (
    <span className={cx('inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium', tones[tone])}>{children}</span>
  )
}

export function TextArea({ label, error, optional, ...rest }: FieldProps & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId()
  return (
    <FieldWrapper id={id} label={label} error={error} optional={optional}>
      <textarea id={id} rows={3} className={cx(inputClass(error), 'py-2')} {...rest} />
    </FieldWrapper>
  )
}

export function PageHeader({ title, actions, children }: { title: string; actions?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-4 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">{title}</h1>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </div>
  )
}

/** Secondary navigation (tabs) between related pages. */
export function SubNav({ items }: { items: { to: string; label: string; end?: boolean }[] }) {
  return (
    <nav className="mb-4 flex flex-wrap gap-1 border-b border-slate-200">
      {items.map((i) => (
        <NavLink
          key={i.to}
          to={i.to}
          end={i.end}
          className={({ isActive }) =>
            cx(
              '-mb-px min-h-11 content-center border-b-2 px-3 text-sm font-medium',
              isActive ? 'border-brand-700 text-brand-800' : 'border-transparent text-slate-600 hover:text-slate-900',
            )
          }
        >
          {i.label}
        </NavLink>
      ))}
    </nav>
  )
}

export function Table({ children }: { children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-2xl bg-white shadow-sm ring-1 ring-slate-200">
      <table className="min-w-full divide-y divide-slate-200 text-sm">{children}</table>
    </div>
  )
}

export function Th({ children, end }: { children?: ReactNode; end?: boolean }) {
  return (
    <th scope="col" className={cx('whitespace-nowrap px-3 py-2 font-semibold text-slate-600', end ? 'text-end' : 'text-start')}>
      {children}
    </th>
  )
}

export function Td({ children, end, className }: { children?: ReactNode; end?: boolean; className?: string }) {
  return <td className={cx('px-3 py-2 align-middle', end && 'text-end tabular-nums', className)}>{children}</td>
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">{children}</div>
  )
}

export function Pagination({
  offset,
  limit,
  total,
  onChange,
}: {
  offset: number
  limit: number
  total: number
  onChange: (offset: number) => void
}) {
  const { t } = useTranslation()
  if (total <= limit) return null
  return (
    <div className="mt-3 flex items-center justify-between gap-2 text-sm text-slate-600">
      <span>{t('common.range', { from: offset + 1, to: Math.min(offset + limit, total), total })}</span>
      <div className="flex gap-2">
        <Button variant="secondary" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>
          {t('common.previous')}
        </Button>
        <Button variant="secondary" disabled={offset + limit >= total} onClick={() => onChange(offset + limit)}>
          {t('common.next')}
        </Button>
      </div>
    </div>
  )
}

/** Accessible modal built on <dialog>. */
export function Modal({
  open,
  title,
  onClose,
  children,
  wide = false,
}: {
  open: boolean
  title: string
  onClose: () => void
  children: ReactNode
  /** Nearly the whole screen, for a full-size document preview. */
  wide?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal()
    if (!open && d.open) d.close()
  }, [open])
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      className={`m-auto w-full ${wide ? 'max-w-[calc(100vw-1rem)] sm:max-w-[230mm]' : 'max-w-lg'} rounded-2xl p-0 shadow-xl backdrop:bg-black/50`}
      aria-labelledby="modal-title"
    >
      {open && (
        <div className="space-y-4 p-6">
          <h2 id="modal-title" className="text-lg font-semibold">
            {title}
          </h2>
          {children}
        </div>
      )}
    </dialog>
  )
}

/** Money for display only; the value stays a decimal string. */
export function MoneyText({
  value,
  currency = 'OMR',
  decimals = 3,
}: {
  value: string | null | undefined
  currency?: string
  decimals?: number
}) {
  const { i18n } = useTranslation()
  if (value === null || value === undefined || value === '') return <span className="text-slate-400">—</span>
  return <span className="tabular-nums">{formatMoney(value, currency, decimals, i18n.language as Language)}</span>
}

export function QtyText({ value, className }: { value: string | null | undefined; className?: string }) {
  const { i18n } = useTranslation()
  if (value === null || value === undefined) return <span className="text-slate-400">—</span>
  return <span className={cx('tabular-nums', className)}>{formatQty(value, i18n.language as Language)}</span>
}

/** Codes (SKU, barcode, document numbers) always render LTR with Western digits. */
export function Code({ children }: { children: ReactNode }) {
  return (
    <span dir="ltr" className="ltr-code font-mono text-xs">
      {children}
    </span>
  )
}

export const SUPPORT_EMAIL = 'hello@pocketacc.app'

/** Text with the PocketAcc support address made into an email link. */
export function SupportText({ text }: { text: string }) {
  const at = text.indexOf(SUPPORT_EMAIL)
  if (at < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, at)}
      <a href={`mailto:${SUPPORT_EMAIL}`} className="font-medium underline" dir="ltr">
        {SUPPORT_EMAIL}
      </a>
      {text.slice(at + SUPPORT_EMAIL.length)}
    </>
  )
}
