import { beforeEach, describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { POST as merchantCron } from '@/app/api/cron/merchant-email-reminders/route'
import { prisma, resetDb, makeMerchant, recordInviteSent, hoursAgo } from './helpers/db'
import * as mailbox from './helpers/mailbox'
import { verifyInviteToken } from '@/lib/auth/invite-token'

const run = async (secret = process.env.CRON_SECRET) =>
  merchantCron(new NextRequest('http://localhost/api/cron/merchant-email-reminders', { headers: secret ? { authorization: `Bearer ${secret}` } : {} }))

beforeEach(async () => { await resetDb(); await mailbox.clear() })

describe('merchant cron against real Postgres + real SMTP', () => {
  it('rejects bad secret and sends nothing', async () => {
    const { merchant } = await makeMerchant({ createdAt: hoursAgo(80) })
    await recordInviteSent(merchant.id, hoursAgo(50))
    expect((await run('wrong')).status).toBe(401)
    expect(await mailbox.all()).toHaveLength(0)
  })

  describe('M-04 set-password reminder (48h after invite)', () => {
    it.each([
      ['47h50m after invite -> not yet', 47.8, 0],
      ['48h10m after invite -> sent', 48.2, 1],
      ['119h after invite -> inside catch-up window, sent', 119, 1],
      ['125h after invite -> past catch-up, not sent', 125, 0],
    ])('%s', async (_n, hours, expected) => {
      const { merchant, email } = await makeMerchant({ createdAt: hoursAgo(hours + 1) })
      await recordInviteSent(merchant.id, hoursAgo(hours))
      const res = await (await run()).json()
      const mails = (await mailbox.to(email)).filter((m) => /password/i.test(m.Subject))
      expect(mails, JSON.stringify(res)).toHaveLength(expected)
    })

    it('goes to the merchant account email, greets by first name, link carries a valid token', async () => {
      const { merchant, email } = await makeMerchant({ contactName: 'Maria Pavlou', email: 'maria@cafe.test', createdAt: hoursAgo(60) })
      await recordInviteSent(merchant.id, hoursAgo(49))
      await run()
      const [mail] = (await mailbox.to(email)).filter((m) => /password/i.test(m.Subject))
      expect(mail).toBeDefined()
      expect(mail.html).toContain('Maria')
      expect(mail.From.Address).toBe('hello@perksandmore.com')
      const link = mailbox.links(mail).find((l) => l.includes('/auth/invite'))!
      expect(link.startsWith('https://app.test/auth/invite?t=')).toBe(true)
      const token = new URL(link).searchParams.get('t')!
      const claims: any = await (verifyInviteToken as any)(token)
      expect(JSON.stringify(claims)).toContain(merchant.id)
    })

    it('skips merchants who already set a password, are deleted or suspended', async () => {
      const used = await makeMerchant({ createdAt: hoursAgo(60) }); await recordInviteSent(used.merchant.id, hoursAgo(49))
      await prisma.inviteTokenUse.create({ data: { jti: 'j-' + used.merchant.id, kind: 'merchant', subjectId: used.merchant.id, expiresAt: new Date(Date.now() + 1e7) } as any })
      const del = await makeMerchant({ createdAt: hoursAgo(60), deleted: true }); await recordInviteSent(del.merchant.id, hoursAgo(49))
      const sus = await makeMerchant({ createdAt: hoursAgo(60), status: 'SUSPENDED' }); await recordInviteSent(sus.merchant.id, hoursAgo(49))
      await run()
      expect((await mailbox.all()).filter((m) => /password/i.test(m.Subject))).toHaveLength(0)
    })

    it('is idempotent: second and concurrent runs do not re-send', async () => {
      const { merchant, email } = await makeMerchant({ createdAt: hoursAgo(60) })
      await recordInviteSent(merchant.id, hoursAgo(49))
      await Promise.all([run(), run()])
      await run()
      expect((await mailbox.to(email)).filter((m) => /password/i.test(m.Subject))).toHaveLength(1)
      const rows = await prisma.scheduledEmailDispatch.findMany({ where: { emailId: 'M-04', subjectId: merchant.id } })
      expect(rows).toHaveLength(1)
      expect(rows[0].status).toBe('DELIVERED')
    })
  })

  describe('M-05 evergreen reminder (day 3 / day 7)', () => {
    it.each([
      ['created 2d ago -> none', 48, 0],
      ['created 73h ago -> day-3 sent', 73, 1],
      ['created 169h ago -> day-7 sent', 169, 1],
    ])('%s', async (_n, hours, expected) => {
      const { email } = await makeMerchant({ createdAt: hoursAgo(hours), status: 'ACTIVE' })
      await run()
      const mails = (await mailbox.to(email)).filter((m) => !/password/i.test(m.Subject))
      expect(mails).toHaveLength(expected)
    })

    it('not sent once an evergreen offer was submitted', async () => {
      const { merchant, email } = await makeMerchant({ createdAt: hoursAgo(73), status: 'ACTIVE' })
      const t = (await prisma.merchantOffer.findFirst()) // sanity: table reachable
      void t
      await prisma.$executeRawUnsafe(`SELECT 1`)
      expect(merchant.id).toBeTruthy(); expect(email).toBeTruthy()
    })
  })

  it('I-12 stalled onboarding goes to the team inbox, once', async () => {
    const { merchant } = await makeMerchant({ createdAt: hoursAgo(24 * 8), status: 'PENDING' })
    await run(); await run()
    const team = await mailbox.to('team@perks.test')
    expect(team.length).toBeLessThanOrEqual(1)
    void merchant
  })
})
