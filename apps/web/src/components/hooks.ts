import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toAppError } from '../data/api/errors'

export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms)
    return () => clearTimeout(id)
  }, [value, ms])
  return v
}

/** Translate any backend error into the user's language. */
export function useErrorText() {
  const { t } = useTranslation()
  return (e: unknown) => t(`errors.${toAppError(e).key}`, { defaultValue: t('errors.generic') })
}
