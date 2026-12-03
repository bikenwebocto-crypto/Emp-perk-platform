import { beforeEach, describe, expect, it, vi } from 'vitest'

const H = 60 * 60 * 1000
const db = vi.hoisted(() => ({
  prisma: {
    scheduledEmailRun: { create: vi.fn(), update: vi.fn() },
    scheduledEmailDispatch: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    companyAdmin: { findMany: vi.fn(), updateMany: vi.fn() },
    company: { findMany: vi.fn(), update: vi.fn(), findUniqueOrThrow: vi.fn() },
    employee: { findMany: vi.fn(), updateMany: vi.fn() },
    inviteTokenUse: { findFirst: vi.fn() },
    companyDeletionNotice: { findMany: vi.fn(), upsert: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
  },
  sendEmail: vi.fn(),
  publish: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: db.prisma }))
vi.mock('@/lib/email/email', () => ({ emailService: { sendEmail: db.sendEmail } }))
vi.mock('@/services/business-notification.service', () => ({
  channels: (...c: string[]) => c,
  publishBusinessToAdmins: db.publish,
  publishBusinessNotification: vi.fn(),
}))
vi.mock('@/services/audit-log.service', () => ({ createAuditLog: vi.fn() }))
vi.mock('@/app/api/admin/accounts/helpers', () => ({ signOutAuthUsers: vi.fn() }))
vi.mock('@/lib/app-url', () => ({ getAppUrl: () => 'http://app.test' }))

import { runCompanyEmailScheduler } from '@/lib/company-email-scheduler'

function reset() {
  process.env.INVITE_TOKEN_SECRET = 'test-secret'
  const p = db.prisma
  p.scheduledEmailRun.create.mockResolvedValue({ id: 'run1' })
  p.scheduledEmailRun.update.mockResolvedValue({})
  p.scheduledEmailDispatch.findMany.mockResolvedValue([])
  p.scheduledEmailDispatch.findFirst.mockResolvedValue(null)
  p.scheduledEmailDispatch.create.mockResolvedValue({})
  p.scheduledEmailDispatch.update.mockResolvedValue({})
  p.companyAdmin.findMany.mockResolvedValue([])
  p.company.findMany.mockResolvedValue([])
  p.employee.findMany.mockResolvedValue([])
  p.inviteTokenUse.findFirst.mockResolvedValue(null)
  p.companyDeletionNotice.findMany.mockResolvedValue([])
  p.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(p))
  db.sendEmail.mockResolvedValue({ success: true })
  db.publish.mockResolvedValue({ summary: { sent: 1, failed: [] } })
}

const admin = (over = {}) => ({
  id: 'a1', firstName: 'Ann', lastName: 'Lee', inviteJti: 'jti-1',
  inviteIssuedAt: new Date(Date.now() - 49 * H), inviteExpiresAt: new Date(Date.now() + 23 * H),
  account: { email: 'ann@co.test' }, company: { id: 'c1', name: 'Co' }, ...over,
})

describe('company email scheduler', () => {
  beforeEach(reset)

  it('does not enable deferred emails', async () => {
    const r = await runCompanyEmailScheduler()
    expect(Object.keys(r.skipped)).toEqual(expect.arrayContaining(['C-07', 'C-08', 'C-18']))
    expect(db.sendEmail).not.toHaveBeenCalled()
  })

  it('C-04 reuses the original token (same jti) and is sent once', async () => {
    db.prisma.companyAdmin.findMany.mockResolvedValueOnce([admin()])
    const r = await runCompanyEmailScheduler()
    expect(r.delivered).toBe(1)
    const html: string = db.sendEmail.mock.calls[0][0].html
    const token = decodeURIComponent(html.match(/invite\?t=([^"&\s]+)/)![1])
    expect(JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString()).jti).toBe('jti-1')
    expect(db.prisma.scheduledEmailDispatch.create).toHaveBeenCalledWith({ data: { emailId: 'C-04', subjectId: 'a1', occurrence: '48h' } })
  })

  it('C-04 skips when password already set (token used)', async () => {
    db.prisma.companyAdmin.findMany.mockResolvedValueOnce([admin()])
    db.prisma.inviteTokenUse.findFirst.mockResolvedValue({ jti: 'jti-1' })
    await runCompanyEmailScheduler()
    expect(db.sendEmail).not.toHaveBeenCalled()
  })

  it('duplicate run does not resend (ledger unique violation)', async () => {
    const { Prisma } = await import('@prisma/client')
    db.prisma.companyAdmin.findMany.mockResolvedValueOnce([admin()])
    db.prisma.scheduledEmailDispatch.create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }),
    )
    db.prisma.scheduledEmailDispatch.updateMany.mockResolvedValue({ count: 0 })
    await runCompanyEmailScheduler()
    expect(db.sendEmail).not.toHaveBeenCalled()
  })

  it('I-12 notifies internal team when link expired unused', async () => {
    db.prisma.companyAdmin.findMany
      .mockResolvedValueOnce([]) // C-04
      .mockResolvedValueOnce([admin({ inviteExpiresAt: new Date(Date.now() - H) })])
    const r = await runCompanyEmailScheduler()
    expect(db.publish).toHaveBeenCalledTimes(1)
    expect(r.delivered).toBe(1)
  })

  it('C-13 revokes employees before emailing, only after revocation', async () => {
    const order: string[] = []
    db.prisma.company.findMany
      .mockResolvedValueOnce([{ id: 'c1' }])
      .mockResolvedValueOnce([{ id: 'c1', name: 'Co', accessEndedAt: new Date(), companyAdmins: [{ firstName: 'Ann', account: { email: 'ann@co.test' } }] }])
    db.prisma.employee.findMany.mockResolvedValue([{ id: 'e1', accountId: 'x' }])
    db.prisma.employee.updateMany.mockImplementation(async () => { order.push('revoke'); return {} })
    db.sendEmail.mockImplementation(async () => { order.push('email'); return { success: true } })
    await runCompanyEmailScheduler()
    expect(order).toEqual(['revoke', 'email'])
  })

  it('C-14 sends only after successful deletion', async () => {
    const order: string[] = []
    db.prisma.company.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'c1' }])
    db.prisma.company.findUniqueOrThrow.mockResolvedValue({ name: 'Co', companyAdmins: [{ firstName: 'Ann', account: { email: 'ann@co.test' } }] })
    db.prisma.company.update.mockImplementation(async () => { order.push('delete'); return {} })
    db.prisma.companyDeletionNotice.findMany.mockResolvedValue([
      { id: 'n1', companyId: 'c1', companyName: 'Co', createdAt: new Date(), recipients: [{ email: 'ann@co.test', firstName: 'Ann' }] },
    ])
    db.sendEmail.mockImplementation(async () => { order.push('email'); return { success: true } })
    await runCompanyEmailScheduler()
    expect(order).toEqual(['delete', 'email'])
    expect(db.prisma.companyDeletionNotice.update).toHaveBeenCalled() // recipients purged after delivery
  })

  const endedCompany = (accessEndedAt: Date) => ({
    id: 'c1', name: 'Co', accessEndedAt,
    companyAdmins: [{ firstName: 'Ann', account: { email: 'ann@co.test' } }, { firstName: 'Bo', account: { email: 'bo@co.test' } }],
  })
  const keys = () => db.prisma.scheduledEmailDispatch.create.mock.calls.map((c) => c[0].data.occurrence as string)

  it('C-13 tracks each recipient, keyed by the cancellation it belongs to', async () => {
    db.prisma.scheduledEmailDispatch.create.mockClear()
    db.sendEmail.mockClear()
    const endedAt = new Date()
    db.prisma.company.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([endedCompany(endedAt)])
    db.sendEmail.mockResolvedValueOnce({ success: true }).mockResolvedValueOnce({ success: false, error: 'bounce' })
    const r = await runCompanyEmailScheduler()
    expect(r).toMatchObject({ delivered: 1, failed: 1 })
    expect(new Set(keys()).size).toBe(2)
    for (const key of keys()) {
      expect(key).toContain(`access-ended:${endedAt.toISOString()}:`)
      expect(key).not.toContain('@')
      expect(key.length).toBeLessThanOrEqual(128)
    }
  })

  it('C-13 already delivered under the old key is not resent', async () => {
    db.sendEmail.mockClear()
    db.prisma.company.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([endedCompany(new Date())])
    db.prisma.scheduledEmailDispatch.findFirst.mockResolvedValueOnce({ id: 'old' })
    await runCompanyEmailScheduler()
    expect(db.sendEmail).not.toHaveBeenCalled()
  })

  it('non-allowlisted recipients are skipped, not failed or claimed', async () => {
    db.prisma.scheduledEmailDispatch.create.mockClear()
    db.sendEmail.mockClear()
    process.env.EMAIL_RECIPIENT_ALLOWLIST = 'mailinator.com'
    db.prisma.company.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([endedCompany(new Date())])
    const r = await runCompanyEmailScheduler()
    delete process.env.EMAIL_RECIPIENT_ALLOWLIST
    expect(r).toMatchObject({ attempted: 0, failed: 0, skippedCount: 2 })
    expect(db.sendEmail).not.toHaveBeenCalled()
    expect(db.prisma.scheduledEmailDispatch.create).not.toHaveBeenCalled()
  })

  it('C-14 does not email when deletion fails', async () => {
    db.prisma.company.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'c1' }])
    db.prisma.company.findUniqueOrThrow.mockRejectedValue(new Error('boom'))
    const r = await runCompanyEmailScheduler()
    expect(r.failed).toBe(1)
    expect(db.sendEmail).not.toHaveBeenCalled()
  })
})
