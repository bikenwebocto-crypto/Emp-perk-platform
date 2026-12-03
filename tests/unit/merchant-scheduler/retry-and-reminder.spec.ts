// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Prisma } from '@prisma/client'

const db = vi.hoisted(() => ({
  prisma: {
    scheduledEmailRun: { create: vi.fn(), update: vi.fn(), findFirst: vi.fn() },
    scheduledEmailDispatch: { findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    merchant: { findMany: vi.fn(), findFirst: vi.fn() },
    inviteTokenUse: { findFirst: vi.fn(), findMany: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  },
  publish: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({ prisma: db.prisma }))
vi.mock('@/lib/merchant-emails', () => ({ merchantEmailBase: async () => ({ firstName: 'Mo', businessName: 'Cafe' }) }))
vi.mock('@/services/business-notification.service', () => ({
  channels: (...c: string[]) => c,
  publishBusinessNotification: db.publish,
}))
vi.mock('@/lib/internal-notifications', () => ({ notifyTeam: vi.fn() }))

import { claim, runMerchantEmailScheduler, MAX_ATTEMPTS } from '@/lib/merchant-email-scheduler'

const HOUR = 60 * 60 * 1000
const candidate = () => ({
  id: 'm1', inviteJti: 'jti-m1', inviteExpiresAt: new Date(Date.now() + 23 * HOUR), account: { email: 'mo@cafe.test' },
})

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  delete process.env.EMAIL_RECIPIENT_ALLOWLIST
  process.env.INVITE_TOKEN_SECRET = 'x'
  process.env.NEXT_PUBLIC_APP_URL = 'https://app.test'
  const p = db.prisma
  p.$transaction.mockImplementation(async (fn: any) => fn(p))
  p.$queryRaw.mockResolvedValue([{ locked: true }])
  p.scheduledEmailRun.create.mockResolvedValue({ id: 'r1', startedAt: new Date() })
  p.scheduledEmailDispatch.findMany.mockResolvedValue([])
  p.merchant.findMany.mockResolvedValue([])
  p.inviteTokenUse.findMany.mockResolvedValue([])
  db.publish.mockResolvedValue({ summary: { sent: 1, failed: [] } })
})

describe('claim', () => {
  it('reclaims failed or interrupted sends only below the attempt limit', async () => {
    db.prisma.scheduledEmailDispatch.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }))
    db.prisma.scheduledEmailDispatch.updateMany.mockResolvedValue({ count: 1 })
    expect(await claim('M-04', 'm1', '48h')).toBe(true)
    const { where } = db.prisma.scheduledEmailDispatch.updateMany.mock.calls[0][0]
    expect(where.attempts).toEqual({ lt: MAX_ATTEMPTS })
    expect(where.OR.map((c: any) => c.status)).toEqual(['FAILED', 'PROCESSING'])
  })
})

describe('merchant run', () => {
  it('M-04 sends the stored link and its real expiry', async () => {
    const merchant = candidate()
    db.prisma.merchant.findMany.mockResolvedValueOnce([merchant])
    await runMerchantEmailScheduler()
    const html: string = db.publish.mock.calls[0][0].email.html
    const token = decodeURIComponent(html.match(/invite\?t=([^"&\s]+)/)![1])
    const claims = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString())
    expect(claims).toMatchObject({ jti: 'jti-m1', exp: Math.floor(merchant.inviteExpiresAt.getTime() / 1000) })
  })

  it('email turned off is recorded as SKIPPED, not retried as a failure', async () => {
    db.prisma.merchant.findMany.mockResolvedValueOnce([candidate()])
    db.publish.mockResolvedValue({ summary: { sent: 0, failed: [], noRecipients: true }, warning: 'off' })
    const out: any = await runMerchantEmailScheduler()
    expect(out.result).toMatchObject({ attempted: 0, failed: 0, skippedCount: 1 })
    expect(db.prisma.scheduledEmailDispatch.update.mock.calls[0][0].data.status).toBe('SKIPPED')
  })

  it('one failing email type does not stop the others, and the run is FAILED', async () => {
    db.prisma.merchant.findMany.mockRejectedValueOnce(new Error('boom'))
    const out: any = await runMerchantEmailScheduler()
    expect(out.status).toBe('FAILED')
    // M-05 day 3, M-05 day 7, I-12 and M-23 still ran their queries.
    expect(db.prisma.merchant.findMany.mock.calls.length).toBe(5)
  })
})
