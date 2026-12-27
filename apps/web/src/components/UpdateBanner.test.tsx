import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { setUpdateReady } from '../lib/appUpdate'
import { UpdateBanner } from './UpdateBanner'

beforeAll(async () => {
  await i18n.changeLanguage('en')
})
afterEach(cleanup)

describe('UpdateBanner', () => {
  it('appears when a new version is ready and applies it', async () => {
    render(<UpdateBanner />)
    expect(screen.queryByRole('status')).toBeNull()
    const update = vi.fn(async () => undefined)
    act(() => setUpdateReady(update))
    await userEvent.setup().click(screen.getByRole('button', { name: 'Update now' }))
    expect(update).toHaveBeenCalledOnce()
  })
})
