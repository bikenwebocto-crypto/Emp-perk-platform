import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { validateReplacement } from '@/lib/offer-replacement'
import { replaceOverlappingEvergreenBranches } from '@/lib/offers/channel.server'

const inStore = (branchIds: string[]) => ({
  id: 'red',
  redemptionType: 'VIRTUAL_CARD_AUTO_VERIFY',
  configuration: { channel: 'IN_STORE', allBranches: false, branchIds },
})
const online = { id: 'red', redemptionType: 'ONLINE_CODE', configuration: { channel: 'ONLINE' } }

const evergreen = (id: string, redemption: ReturnType<typeof inStore> | typeof online) => ({
  id,
  title: id,
  isForever: true,
  isFlash: false,
  startDate: new Date('2026-01-01'),
  endDate: null,
  redemption,
})

function fakeTx(live: unknown[]) {
  return {
    merchantBranch: { findMany: vi.fn().mockResolvedValue([{ id: 'a' }, { id: 'b' }]) },
    merchantOffer: { findMany: vi.fn().mockResolvedValue(live), update: vi.fn() },
    offerRedemption: { update: vi.fn() },
  }
}

describe('branch-scoped Evergreen hand-over', () => {
  it('leaves an Evergreen for another branch untouched', async () => {
    const tx = fakeTx([evergreen('old', inStore(['a']))])
    await replaceOverlappingEvergreenBranches(tx as never, 'm', evergreen('new', inStore(['b'])))
    expect(tx.merchantOffer.update).not.toHaveBeenCalled()
    expect(tx.offerRedemption.update).not.toHaveBeenCalled()
  })

  it('retires an Evergreen whose branches are all taken over', async () => {
    const tx = fakeTx([evergreen('old', inStore(['a']))])
    await replaceOverlappingEvergreenBranches(tx as never, 'm', evergreen('new', inStore(['a', 'b'])))
    expect(tx.merchantOffer.update).toHaveBeenCalledWith({ where: { id: 'old' }, data: { status: 'REPLACED' } })
  })

  it('retires an Online-only Evergreen that is explicitly replaced', async () => {
    const tx = fakeTx([evergreen('old', online)])
    await replaceOverlappingEvergreenBranches(tx as never, 'm', evergreen('new', online), 'old')
    expect(tx.merchantOffer.update).toHaveBeenCalledWith({ where: { id: 'old' }, data: { status: 'REPLACED' } })
  })
})

describe('replacing a replacement', () => {
  const db = (status: string) => ({
    merchantOffer: {
      findFirst: vi.fn().mockResolvedValue({ id: 'o', status, merchantId: 'm', review: { isReplacement: true } }),
    },
    offerReplacementRequest: { findFirst: vi.fn().mockResolvedValue(null) },
  })
  const args = { merchantId: 'm', targetOfferId: 'o' }

  it('is allowed once it is LIVE', async () => {
    await expect(validateReplacement(db('LIVE'), args)).resolves.toBeDefined()
  })

  it('is blocked while it awaits approval', async () => {
    await expect(validateReplacement(db('AWAITING_APPROVAL'), args)).rejects.toMatchObject({ code: 'CHAIN_NOT_ALLOWED' })
  })
})
