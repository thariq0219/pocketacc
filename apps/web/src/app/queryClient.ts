import { QueryClient } from '@tanstack/react-query'
import { hydrateQueries, persistQueries } from '../lib/offline/persist'

export const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 15_000, retry: 1, refetchOnWindowFocus: false } },
})

/** Restore the data saved for offline use, then keep saving it. Never blocks start-up for long. */
export async function startQueryCache() {
  persistQueries(queryClient)
  await Promise.race([hydrateQueries(queryClient).catch(() => undefined), new Promise((r) => setTimeout(r, 1500))])
}
