import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startSmtpSink } from './smtp-sink'
import * as merchant from '@/emails/templates/merchant'
import * as company from '@/emails/templates/company'
import * as internal from '@/emails/templates/internal'
import { emailService } from '@/lib/email/email'

// Superset fixture: every template reads only the keys it needs.
const D = new Date('2026-12-01T10:00:00Z')
const fixture: Record<string, unknown> = {
  firstName: 'Ann', businessName: 'Cafe Test', companyName: 'Acme Test', loginEmail: 'ann@x.test',
  setPasswordUrl: 'https://app.test/auth/invite?t=abc', offerId: 'o1', offerTitle: 'Free Coffee',
  newOfferId: 'o2', newOfferTitle: 'New Deal', oldOfferTitle: 'Old Deal', failedRule: 'rule', reason: 'because',
  branchNames: 'Nicosia', changedFields: 'business name and logo', invoiceNumber: 'INV-1', amount: '€10.00',
  domain: 'acme.test', adminName: 'Ann Lee', adminEmail: 'ann@x.test', addedCount: 3, skippedCount: 1,
  companyId: 'c1', merchantId: 'm1', itemId: 'q1', category: 'Food', city: 'Limassol', kind: 'merchant', recordId: 'm1',
  name: 'Cafe Test', stepMissing: 'set a password', loggedBy: 'Cafe Test (in the app)',
  wasEvergreen: true, hasLiveEvergreen: true,
  ...Object.fromEntries(['expiresAt', 'liveDate', 'start', 'end', 'date', 'requestDate', 'removalDate', 'readOnlyEndDate',
    'hiddenSince', 'endedAt', 'submittedAt', 'dueDate', 'changedAt', 'accessEndDate', 'accessEndedAt', 'deletionDate',
    'deletedAt', 'sentAt', 'expiredAt', 'signedUpAt', 'since', 'startDate', 'endDate', 'now', 'hiddenAt'].map((k) => [k, D])),
}

const builders = [...Object.entries(merchant), ...Object.entries(company), ...Object.entries(internal)]
  .filter(([name, fn]) => typeof fn === 'function' && /^(m|c|i)\d\d/i.test(name)) as [string, (d: any) => { subject: string; html: string }][]

describe('email templates delivered over real SMTP', () => {
  const sink: Awaited<ReturnType<typeof startSmtpSink>> = {} as any
  beforeAll(async () => {
    Object.assign(sink, await startSmtpSink())
    sink.useAsSmtp()
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.test'
  })
  afterAll(() => sink.close())

  it('discovers the template set', () => expect(builders.length).toBeGreaterThan(30))

  it.each(builders)('%s renders, sends and arrives intact', async (name, build) => {
    sink.clear()
    const mail = build(fixture)
    const res = await emailService.sendEmail({ to: 'qa-recipient@perks.test', subject: mail.subject, html: mail.html })
    expect(res.success, res.error).toBe(true)
    expect(sink.mails).toHaveLength(1)
    const got = sink.mails[0]
    expect(got.to).toEqual(['qa-recipient@perks.test'])
    expect(got.subject).toBe(mail.subject)
    expect(got.subject.length).toBeGreaterThan(3)
    expect(got.html).not.toMatch(/undefined|\[object|NaN|Invalid Date|\$\{/)
    // No relative/broken links: every href is absolute https or mailto.
    for (const m of got.html.matchAll(/href="([^"]*)"/g)) expect(m[1]).toMatch(/^(https?:\/\/|mailto:|tel:)/)
  })
})
