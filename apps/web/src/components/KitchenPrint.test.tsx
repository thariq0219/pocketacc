import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import type { StationJob } from '../lib/print/kitchen'

/** Kitchen tickets print once by themselves; a failed station can be printed again. */
const printTicket = vi.fn()
vi.mock('../lib/print/helper', () => ({ printTicket: (...a: unknown[]) => printTicket(...a) }))
const { KitchenPrintStatus } = await import('./KitchenPrint')

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)

const ticket = (station: string) => ({
  station,
  orderNumber: '5',
  orderType: 'takeaway' as const,
  orderRef: null,
  invoice: 'INV-5',
  at: new Date(),
  lines: [],
})
const printer = { station_id: 's', branch_id: 'b', host: '192.168.1.50', port: 9100, paper_width: 80 as const, copies: 1 }

describe('kitchen print status', () => {
  it('prints each station once, reports failures and retries', async () => {
    const user = userEvent.setup()
    printTicket.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('printer_unreachable'))
    const jobs: StationJob[] = [
      { stationId: 'grill', ticket: ticket('Grill'), printer },
      { stationId: 'bar', ticket: ticket('Drinks'), printer },
      { stationId: 'cold', ticket: ticket('Cold'), printer: null },
    ]
    render(<KitchenPrintStatus jobs={jobs} />)
    expect(await screen.findByText(/printer not answering/)).toBeInTheDocument()
    expect(screen.getByText('printed')).toBeInTheDocument()
    expect(screen.getByText('No printer set for this branch')).toBeInTheDocument()
    expect(printTicket).toHaveBeenCalledTimes(2)
    printTicket.mockResolvedValueOnce(undefined)
    await user.click(screen.getByRole('button', { name: 'Print again' }))
    expect(await screen.findAllByText('printed')).toHaveLength(2)
    expect(printTicket).toHaveBeenCalledTimes(3)
  })
})
