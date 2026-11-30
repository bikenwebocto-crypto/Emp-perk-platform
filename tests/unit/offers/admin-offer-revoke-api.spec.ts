import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    merchantOffer: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  },
}))
vi.mock('@/lib/supabase/server', () => ({ getCurrentUser: vi.fn() }))
vi.mock('@/services/audit-log.service', () => ({ createAuditLog: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/offers/evergreen', () => ({ isEvergreenOffer: vi.fn().mockReturnValue(false) }))
vi.mock('@/lib/merchant-emails', () => ({ merchantEmailBase: vi.fn().mockResolvedValue({}) }))
vi.mock('@/emails/templates/merchant', () => ({ m13OfferRemoved: vi.fn().mockReturnValue({}) }))
vi.mock('@/services/business-notification.service', () => ({
  channels: vi.fn().mockReturnValue([]),
  collectEmailWarnings: vi.fn().mockReturnValue([]),
  publishBusinessNotification: vi.fn().mockResolvedValue({}),
}))

import { prisma } from '@/lib/prisma'
import { getCurrentUser } from '@/lib/supabase/server'
import { createAuditLog } from '@/services/audit-log.service'
import { POST } from '@/app/api/admin/merchants/[id]/offers/[offerId]/revoke/route'

const db = prisma as any
const merchantId = '677c7635-5358-4c3a-b314-aba420874b19'
const offerId = 'f3977c3d-1215-42bb-83bf-2f58b5c19091'
const adminProfileId = '75ce4491-752e-4a99-8f0f-f6f5b173eddd'

beforeEach(() => {
  vi.clearAllMocks()
  ;(getCurrentUser as any).mockResolvedValue({
    id: 'a2f6e1d7-6e4c-467a-a73e-4df8bbb7fa95', // Supabase auth user id
    profileId: adminProfileId, // AdminUser.id
    userType: 'admin',
  })
  db.merchantOffer.findFirst.mockResolvedValue({ id: offerId, title: 'Lunch offer', status: 'LIVE' })
  db.$transaction.mockImplementation(async (callback: any) => callback({
    merchantOffer: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
    offerReview: { upsert: vi.fn().mockResolvedValue({}) },
  }))
})

describe('POST /api/admin/merchants/[id]/offers/[offerId]/revoke', () => {
  it('writes the AdminUser profile id to the audit log, not the auth user id', async () => {
    const response = await POST(
      new Request('http://localhost/revoke', { method: 'POST', body: JSON.stringify({ reason: 'Policy breach' }) }) as any,
      { params: Promise.resolve({ id: merchantId, offerId }) },
    )

    expect(response.status).toBe(200)
    expect(createAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({ actorType: 'admin', actorId: adminProfileId, action: 'OFFER_REVOKED' }),
      expect.anything(),
    )
  })
})
