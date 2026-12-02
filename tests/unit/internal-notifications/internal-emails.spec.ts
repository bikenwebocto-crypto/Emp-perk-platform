import { beforeEach, describe, expect, it, vi } from 'vitest'

process.env.NEXT_PUBLIC_APP_URL = 'https://portal.example.com'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))
const sendEmail = vi.fn()
vi.mock('@/lib/email/email', () => ({ emailService: { sendEmail: (...a: unknown[]) => sendEmail(...a) } }))
const publishBusinessToAdmins = vi.fn()
vi.mock('@/services/business-notification.service', () => ({
  channels: (...c: string[]) => c,
  emailWarningFor: (summary: { failed: unknown[] } | null) => (!summary ? 'not sent' : summary.failed.length ? 'failed' : null),
  publishBusinessToAdmins: (...a: unknown[]) => publishBusinessToAdmins(...a),
}))

import * as internal from '@/emails/templates/internal'
import { notifyTeam, teamInboxRecipients } from '@/lib/internal-notifications'

const D = new Date('2026-03-10T09:30:00Z')

beforeEach(() => {
  process.env.NEXT_PUBLIC_APP_URL = 'https://portal.example.com'
  delete process.env.TEAM_NOTIFICATION_EMAIL
  sendEmail.mockReset()
  publishBusinessToAdmins.mockReset()
})

describe('internal email format (Figma "04 Email flows")', () => {
  const all = [
    internal.i01NewMerchantSignUp({ merchantId: 'm1', businessName: 'Cafe', category: 'Food', city: 'Limassol', signedUpAt: D }),
    internal.i03EvergreenToApprove({ itemId: 'q1', businessName: 'Cafe', offerTitle: '10% off', submittedAt: D }),
    internal.i04FlashToApprove({ itemId: 'q1', businessName: 'Cafe', offerTitle: 'Flash', startDate: new Date('2026-03-12T00:00:00Z'), endDate: new Date('2026-03-13T00:00:00Z'), now: D }),
    internal.i05ReplacementToApprove({ itemId: 'q1', businessName: 'Cafe', oldOfferTitle: 'Old', newOfferTitle: 'New' }),
    internal.i06ProfileChangeToReview({ itemId: 'q1', businessName: 'Cafe', changedFields: 'business name and logo' }),
    internal.i08MerchantLeaving({ merchantId: 'm1', businessName: 'Cafe', requestDate: D, loggedBy: 'Cafe (in the app)', removalDate: new Date('2026-03-13T00:00:00Z') }),
    internal.i12OnboardingStalled({ kind: 'merchant', recordId: 'm1', name: 'Cafe', stepMissing: 'set a password', since: D }),
    internal.i13MerchantHidden({ merchantId: 'm1', businessName: 'Cafe', hiddenAt: D, reason: 'The merchant has left Perks & More' }),
    internal.i16FlashEndedEarly({ merchantId: 'm1', businessName: 'Cafe', offerTitle: 'Flash', endedAt: D, endDate: new Date('2026-03-13T00:00:00Z') }),
  ]

  it.each(all.map((m, i) => [i, m] as const))('email %i uses the team layout, greeting, sign-off and admin footer', (_i, mail) => {
    expect(mail.html).toContain('Team notification')
    expect(mail.html).toMatch(/Hello( team)?,/)
    expect(mail.html).toContain('The Perks &amp; More team')
    expect(mail.html).toContain('You are receiving this because you have a Perks &amp; More platform admin account.')
  })

  it('uses the Figma subjects', () => {
    expect(all.map((m) => m.subject)).toEqual([
      'New merchant sign-up: Cafe',
      'Evergreen offer to approve: Cafe',
      'Flash offer to approve: Cafe',
      'Replacement to approve: Cafe',
      'Profile change to review: Cafe',
      'Merchant leaving: Cafe, removal on 13 March 2026',
      'Onboarding stalled: Cafe',
      'Cafe is no longer in the app',
      'Flash offer ended early: Cafe',
    ])
  })

  it('deep-links buttons to the admin screens', () => {
    expect(all[0].html).toContain('https://portal.example.com/admin/merchants/m1')
    expect(all[1].html).toContain('https://portal.example.com/admin/action-queue/q1')
    expect(all[4].html).toContain('https://portal.example.com/admin/action-queue/q1')
    expect(all[6].html).toContain('https://portal.example.com/admin/merchants/m1')
    expect(all[8].html).toContain('https://portal.example.com/admin/merchants/m1?tab=offers')
  })

  it('opens the whole queue when the item id is unknown', () => {
    const mail = internal.i03EvergreenToApprove({ businessName: 'Cafe', offerTitle: 'x', submittedAt: D })
    expect(mail.html).toContain('https://portal.example.com/admin/action-queue"')
  })

  it('I-13 greets the team and gives the reason', () => {
    expect(all[7].html).toContain('Hello team,')
    expect(all[7].html).toContain('Reason: The merchant has left Perks &amp; More.')
  })

  it('I-04 says how many days until the flash starts', () => {
    expect(all[2].html).toContain('Starts in 2 days.')
  })

  it('I-03 mentions branch names only for a branch evergreen', () => {
    const branch = internal.i03EvergreenToApprove({ businessName: 'Cafe', offerTitle: 'x', submittedAt: D, branchNames: 'Paphos, Larnaca' })
    expect(branch.html).toContain('Branch evergreen: Paphos, Larnaca go live when you approve it.')
    expect(all[1].html).toContain('First evergreen: the merchant is not live until you approve it.')
  })

  it('escapes merchant-supplied text', () => {
    const mail = internal.i03EvergreenToApprove({ businessName: '<script>x</script>', offerTitle: '"><b>', submittedAt: D })
    expect(mail.html).not.toContain('<script>x</script>')
    expect(mail.html).toContain('&lt;script&gt;')
  })
})

describe('addWorkingDays', () => {
  it('skips weekends', () => {
    // Wed 11 Mar 2026 + 3 working days = Mon 16 Mar 2026
    const result = internal.addWorkingDays(new Date(2026, 2, 11), 3)
    expect(result.getFullYear()).toBe(2026)
    expect(result.getMonth()).toBe(2)
    expect(result.getDate()).toBe(16)
  })
})

describe('notifyTeam', () => {
  const opts = {
    email: { subject: 'S', html: '<p>H</p>' },
    title: 'T',
    message: 'M',
    channels: ['IN_APP' as const],
    referenceType: 'merchant',
    referenceId: 'm1',
  }

  it('parses the comma-separated team inbox', () => {
    process.env.TEAM_NOTIFICATION_EMAIL = ' a@x.com , b@x.com ,'
    expect(teamInboxRecipients()).toEqual(['a@x.com', 'b@x.com'])
  })

  it('with an inbox: bell only per admin, one email to the inbox', async () => {
    process.env.TEAM_NOTIFICATION_EMAIL = 'team@x.com'
    sendEmail.mockResolvedValue({ success: true })
    publishBusinessToAdmins.mockResolvedValue({ summary: null, warning: null })
    const outcome = await notifyTeam(opts)
    expect(publishBusinessToAdmins.mock.calls[0][0].channels).toEqual(['IN_APP'])
    expect(sendEmail).toHaveBeenCalledTimes(1)
    expect(sendEmail).toHaveBeenCalledWith({ to: ['team@x.com'], subject: 'S', html: '<p>H</p>' })
    expect(outcome.warning).toBeNull()
    expect(outcome.summary?.sent).toBe(1)
  })

  it('with an inbox: reports a warning when the email fails', async () => {
    process.env.TEAM_NOTIFICATION_EMAIL = 'team@x.com'
    sendEmail.mockResolvedValue({ success: false, error: 'smtp down' })
    publishBusinessToAdmins.mockResolvedValue({ summary: null, warning: null })
    const outcome = await notifyTeam(opts)
    expect(outcome.warning).toBe('failed')
    expect(outcome.summary?.sent).toBe(0)
  })

  it('without an inbox: falls back to emailing active admins with the template', async () => {
    publishBusinessToAdmins.mockResolvedValue({ summary: { requested: true, attempted: 1, sent: 1, failed: [], noRecipients: false }, warning: null })
    await notifyTeam(opts)
    expect(sendEmail).not.toHaveBeenCalled()
    const call = publishBusinessToAdmins.mock.calls[0][0]
    expect(call.channels).toEqual(['IN_APP', 'EMAIL'])
    expect(call.email).toEqual(opts.email)
  })

  it('never throws', async () => {
    process.env.TEAM_NOTIFICATION_EMAIL = 'team@x.com'
    publishBusinessToAdmins.mockRejectedValue(new Error('db down'))
    const outcome = await notifyTeam(opts)
    expect(outcome.summary).toBeNull()
    expect(outcome.warning).toBe('not sent')
  })
})
