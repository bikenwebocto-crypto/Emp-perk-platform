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

import { runMerchantEmailScheduler } from '@/lib/merchant-email-scheduler'
import { filterAllowedRecipients } from '@/lib/email/recipient-allowlist'

const merchant = (email: string) => ({
  id: 'm1', businessName: 'Cafe', account: { email },
  inviteJti: 'jti-m1', inviteExpiresAt: new Date(Date.now() + 23 * 3600_000),
})

function setup(candidate: ReturnType<typeof merchant>) {
  const p = db.prisma
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  p.$transaction.mockImplementation(async (fn: any) => fn(p))
  p.$queryRaw.mockResolvedValue([{ locked: true }])
  p.scheduledEmailRun.findFirst.mockResolvedValue(null)
  p.scheduledEmailRun.create.mockResolvedValue({ id: 'r1', startedAt: new Date() })
  p.scheduledEmailRun.update.mockResolvedValue({})
  p.scheduledEmailDispatch.findMany.mockResolvedValue([])
  p.scheduledEmailDispatch.update.mockResolvedValue({})
  p.inviteTokenUse.findFirst.mockResolvedValue(null)
  p.inviteTokenUse.findMany.mockResolvedValue([])
  // M-04 candidate on the first merchant.findMany; all other lists empty.
  p.merchant.findMany.mockReset()
  p.merchant.findMany.mockResolvedValueOnce([candidate]).mockResolvedValue([])
  p.merchant.findFirst.mockResolvedValue({ account: { email: candidate.account.email } })
  db.publish.mockResolvedValue({ summary: { sent: 1, failed: [] } })
  process.env.INVITE_TOKEN_SECRET = 'x'
  process.env.NEXT_PUBLIC_APP_URL = 'https://app.test'
}

describe('idempotency', () => {
  beforeEach(() => { delete process.env.EMAIL_RECIPIENT_ALLOWLIST })

  it('second run: unique violation (P2002) is a skip, nothing re-sent', async () => {
    setup(merchant('mo@cafe.test'))
    db.prisma.scheduledEmailDispatch.create.mockResolvedValueOnce({})
    const first: any = await runMerchantEmailScheduler()
    expect(first.result.delivered).toBe(1)

    setup(merchant('mo@cafe.test'))
    db.publish.mockClear()
    db.prisma.scheduledEmailDispatch.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }))
    db.prisma.scheduledEmailDispatch.updateMany.mockResolvedValue({ count: 0 })
    const second: any = await runMerchantEmailScheduler()
    expect(second.result).toMatchObject({ delivered: 0, attempted: 0, skippedCount: 1 })
    expect(db.publish).not.toHaveBeenCalled()
  })

  it('returns run_in_progress when the advisory lock is held or a fresh RUNNING row exists', async () => {
    setup(merchant('mo@cafe.test'))
    db.prisma.$queryRaw.mockResolvedValue([{ locked: false }])
    expect(await runMerchantEmailScheduler()).toEqual({ skipped: 'run_in_progress' })
    db.prisma.$queryRaw.mockResolvedValue([{ locked: true }])
    db.prisma.scheduledEmailRun.findFirst.mockResolvedValue({ id: 'other' })
    expect(await runMerchantEmailScheduler()).toEqual({ skipped: 'run_in_progress' })
    expect(db.prisma.scheduledEmailRun.create).not.toHaveBeenCalled()
  })
})

describe('EMAIL_RECIPIENT_ALLOWLIST', () => {
  it('helper: unset = unrestricted; set = only listed domains', () => {
    delete process.env.EMAIL_RECIPIENT_ALLOWLIST
    expect(filterAllowedRecipients(['a@gmail.com'])).toEqual(['a@gmail.com'])
    process.env.EMAIL_RECIPIENT_ALLOWLIST = 'mailinator.com, @Example.org'
    expect(filterAllowedRecipients(['a@gmail.com', 'b@MAILINATOR.com', 'Bob <c@example.org>', 'd@evil.mailinator.com.x']))
      .toEqual(['b@MAILINATOR.com', 'Bob <c@example.org>'])
  })

  it('scheduler skips non-allowlisted merchants without claiming or sending', async () => {
    setup(merchant('real@gmail.com'))
    process.env.EMAIL_RECIPIENT_ALLOWLIST = 'mailinator.com'
    const out: any = await runMerchantEmailScheduler()
    expect(out.result).toMatchObject({ delivered: 0, attempted: 0, failed: 0, skippedCount: 1 })
    expect(db.prisma.scheduledEmailDispatch.create).not.toHaveBeenCalled()
    expect(db.publish).not.toHaveBeenCalled()
    delete process.env.EMAIL_RECIPIENT_ALLOWLIST
  })

  it('scheduler sends to allowlisted merchants', async () => {
    setup(merchant('qa@mailinator.com'))
    process.env.EMAIL_RECIPIENT_ALLOWLIST = 'mailinator.com'
    db.prisma.scheduledEmailDispatch.create.mockResolvedValue({})
    const out: any = await runMerchantEmailScheduler()
    expect(out.result.delivered).toBe(1)
    delete process.env.EMAIL_RECIPIENT_ALLOWLIST
  })
})
