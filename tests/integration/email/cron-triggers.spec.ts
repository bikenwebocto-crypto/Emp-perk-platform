import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { startSmtpSink } from './smtp-sink'

const db = vi.hoisted(() => ({
  prisma: {
    scheduledEmailRun: { create: vi.fn(), update: vi.fn(), findFirst: vi.fn() },
    scheduledEmailDispatch: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    companyAdmin: { findMany: vi.fn(), updateMany: vi.fn() },
    company: { findMany: vi.fn(), update: vi.fn(), findUniqueOrThrow: vi.fn() },
    employee: { findMany: vi.fn(), updateMany: vi.fn() },
    merchant: { findMany: vi.fn(), findFirst: vi.fn() },
    inviteTokenUse: { findFirst: vi.fn(), findMany: vi.fn() },
    companyDeletionNotice: { findMany: vi.fn(), upsert: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
  },
}))
vi.mock('@/lib/prisma', () => ({ prisma: db.prisma }))
vi.mock('@/services/audit-log.service', () => ({ createAuditLog: vi.fn() }))
vi.mock('@/app/api/admin/accounts/helpers', () => ({ signOutAuthUsers: vi.fn() }))
vi.mock('@/lib/merchant-emails', () => ({ merchantEmailBase: async () => ({ firstName: 'Mo', businessName: 'Cafe Test' }) }))
// Notification layer is DB-backed; forward its EMAIL payload to the REAL smtp client.
vi.mock('@/services/business-notification.service', async () => {
  const { emailService } = await import('@/lib/email/email')
  return {
    channels: (...c: string[]) => c,
    emailWarningFor: (s: { failed: unknown[] } | null) => (!s ? 'not sent' : s.failed.length ? 'failed' : null),
    publishBusinessToAdmins: vi.fn(async () => ({ summary: { sent: 1, failed: [] } })),
    publishBusinessNotification: vi.fn(async (o: any) => {
      const r = await emailService.sendEmail({ to: 'merchant@perks.test', subject: o.email.subject, html: o.email.html })
      return { summary: { sent: r.success ? 1 : 0, failed: r.success ? [] : ['x'] }, warning: r.error }
    }),
  }
})

import { POST as merchantCron } from '@/app/api/cron/merchant-email-reminders/route'
import { GET as companyCron } from '@/app/api/cron/company-email-reminders/route'

const H = 3600_000
const req = (path: string, secret?: string) =>
  new NextRequest(`http://localhost${path}`, { headers: secret ? { authorization: `Bearer ${secret}` } : {} })

describe('cron triggers -> scheduler -> real SMTP', () => {
  const sink: Awaited<ReturnType<typeof startSmtpSink>> = {} as any
  beforeAll(async () => { Object.assign(sink, await startSmtpSink()); sink.useAsSmtp() })
  afterAll(() => sink.close())

  beforeEach(() => {
    sink.clear()
    process.env.CRON_SECRET = 'qa-secret'
    process.env.INVITE_TOKEN_SECRET = 'qa-invite'
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.test'
    const p = db.prisma
    p.scheduledEmailRun.create.mockResolvedValue({ id: 'r1', startedAt: new Date() })
    p.scheduledEmailRun.findFirst.mockResolvedValue(null)
    p.$queryRaw.mockResolvedValue([{ locked: true }])
    p.scheduledEmailRun.update.mockResolvedValue({})
    p.scheduledEmailDispatch.findMany.mockResolvedValue([])
    p.scheduledEmailDispatch.create.mockResolvedValue({})
    p.scheduledEmailDispatch.update.mockResolvedValue({})
    p.companyAdmin.findMany.mockResolvedValue([])
    p.company.findMany.mockResolvedValue([])
    p.employee.findMany.mockResolvedValue([])
    p.merchant.findMany.mockResolvedValue([])
    p.inviteTokenUse.findFirst.mockResolvedValue(null)
    p.inviteTokenUse.findMany.mockResolvedValue([])
    p.merchant.findFirst.mockResolvedValue(null)
    p.companyDeletionNotice.findMany.mockResolvedValue([])
    p.$transaction.mockImplementation(async (fn: any) => fn(p))
  })

  it.each([['merchant', merchantCron, '/api/cron/merchant-email-reminders'], ['company', companyCron, '/api/cron/company-email-reminders']] as const)(
    '%s cron rejects missing/wrong secret and sends nothing', async (_n, handler, path) => {
      expect((await handler(req(path))).status).toBe(401)
      expect((await handler(req(path, 'wrong'))).status).toBe(401)
      expect(sink.mails).toHaveLength(0)
    })

  it('cron fails closed when CRON_SECRET is not configured', async () => {
    delete process.env.CRON_SECRET
    expect((await merchantCron(req('/api/cron/merchant-email-reminders', 'x'))).status).toBe(500)
  })

  const invitedMerchant = { id: 'm1', inviteJti: 'jti-m1', inviteExpiresAt: new Date(Date.now() + 23 * H), account: { email: 'mo@cafe.test' } }

  it('merchant cron: M-04 reminder is triggered and lands in the inbox with a set-password link', async () => {
    db.prisma.merchant.findMany.mockResolvedValueOnce([invitedMerchant]).mockResolvedValue([])
    const res = await merchantCron(req('/api/cron/merchant-email-reminders', 'qa-secret'))
    const body = await res.json()
    expect(body).toMatchObject({ sent: 1, failed: 0 })
    expect(sink.mails).toHaveLength(1)
    expect(sink.mails[0].subject).toMatch(/password/i)
    expect(sink.mails[0].html).toMatch(/https:\/\/app\.test\/auth\/invite\?t=/)
  })

  it('merchant cron: M-05 evergreen reminders trigger for day 3 and day 7', async () => {
    db.prisma.merchant.findMany.mockResolvedValueOnce([]) // M-04
      .mockResolvedValueOnce([{ id: 'm1', businessName: 'Cafe Test' }]) // day 3
      .mockResolvedValueOnce([{ id: 'm2', businessName: 'Cafe Two' }]) // day 7
    const body = await (await merchantCron(req('/api/cron/merchant-email-reminders', 'qa-secret'))).json()
    expect(body.sent).toBe(2)
    expect(sink.mails).toHaveLength(2)
  })

  it('merchant cron: I-12 onboarding-stalled goes to the team inbox with an admin link', async () => {
    process.env.TEAM_NOTIFICATION_EMAIL = 'team@perks.test'
    const sentAt = new Date(Date.now() - 80 * H)
    // M-04 none, M-05 day 3 / day 7 none, then the I-12 link-expired candidate
    db.prisma.merchant.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]).mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'm9', businessName: 'Cafe Nine', account: { email: 'n@x.test' }, audits: [{ createdAt: sentAt }] }])
      .mockResolvedValue([])
    const body = await (await merchantCron(req('/api/cron/merchant-email-reminders', 'qa-secret'))).json()
    delete process.env.TEAM_NOTIFICATION_EMAIL
    expect(body.failed).toBe(0)
    const i12 = sink.mails.filter((m: any) => /Onboarding stalled/.test(m.subject))
    expect(i12).toHaveLength(1)
    expect(i12[0].to).toEqual(['team@perks.test'])
    expect(i12[0].html).toContain('https://app.test/admin/merchants/m9')
  })

  it('merchant cron: nothing due -> no email', async () => {
    const body = await (await merchantCron(req('/api/cron/merchant-email-reminders', 'qa-secret'))).json()
    expect(body).toMatchObject({ eligible: 0, sent: 0 })
    expect(sink.mails).toHaveLength(0)
  })

  it('merchant cron: already-claimed reminder is not re-sent (dedupe)', async () => {
    const { Prisma } = await import('@prisma/client')
    db.prisma.merchant.findMany.mockResolvedValueOnce([invitedMerchant]).mockResolvedValue([])
    db.prisma.scheduledEmailDispatch.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: 'x' }))
    db.prisma.scheduledEmailDispatch.updateMany.mockResolvedValue({ count: 0 })
    await merchantCron(req('/api/cron/merchant-email-reminders', 'qa-secret'))
    expect(sink.mails).toHaveLength(0)
  })

  it('merchant cron: SMTP outage is recorded as failure (and retried later), not swallowed', async () => {
    const port = process.env.SMTP_PORT
    process.env.SMTP_PORT = '1' // refuse connection
    db.prisma.merchant.findMany.mockResolvedValueOnce([invitedMerchant]).mockResolvedValue([])
    const body = await (await merchantCron(req('/api/cron/merchant-email-reminders', 'qa-secret'))).json()
    process.env.SMTP_PORT = port
    expect(body.failed).toBeGreaterThan(0)
    expect(body.failed).toBe(1)
    expect(db.prisma.scheduledEmailDispatch.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) }),
    )
  })

  it('company cron: C-04 reminder is triggered and delivered', async () => {
    db.prisma.companyAdmin.findMany.mockResolvedValueOnce([{
      id: 'a1', firstName: 'Ann', lastName: 'Lee', inviteJti: 'jti-1',
      inviteIssuedAt: new Date(Date.now() - 49 * H), inviteExpiresAt: new Date(Date.now() + 23 * H),
      account: { email: 'ann@co.test' }, company: { id: 'c1', name: 'Co' },
    }]).mockResolvedValue([])
    const body = await (await companyCron(req('/api/cron/company-email-reminders', 'qa-secret'))).json()
    expect(body.delivered).toBe(1)
    expect(sink.mails).toHaveLength(1)
    expect(sink.mails[0].to).toEqual(['ann@co.test'])
    expect(sink.mails[0].html).toMatch(/auth\/invite\?t=/)
  })
})
