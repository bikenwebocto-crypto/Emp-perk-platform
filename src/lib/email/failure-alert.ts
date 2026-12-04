import { escapeHtmlContent, renderTemplate } from '@/emails/renderer'
import { teamInboxRecipients } from '@/lib/internal-notifications'
import { prisma } from '@/lib/prisma'
import { NotificationService, type Recipient } from '@/services/notification.service'

/**
 * Tells admins that an email could not be delivered:
 *   - Perks & More team: TEAM_NOTIFICATION_EMAIL (or every active admin) + admin bell
 *   - Related admins: the company admins of a company admin / employee recipient,
 *     or the merchant of a merchant recipient
 * The bell is written first because the mail server may be what is failing.
 */

/** The same address + subject is reported once per window, so retries do not flood inboxes. */
const REPEAT_WINDOW_MS = 60 * 60 * 1000
const reported = new Map<string, number>()

export interface FailedEmail {
  to: string[]
  subject: string
  reason: string
}

/** Must be a send that does not raise alerts itself, otherwise a failing alert would loop. */
type Send = (message: { to: string; subject: string; html: string }) => Promise<unknown>

interface Related {
  recipients: Recipient[]
  emails: string[]
}

function addressOf(recipient: string): string {
  return (recipient.match(/<([^>]+)>/)?.[1] ?? recipient).trim().toLowerCase()
}

function isRepeat(key: string, now: number): boolean {
  for (const [k, at] of reported) if (now - at >= REPEAT_WINDOW_MS) reported.delete(k)
  if (reported.has(key)) return true
  reported.set(key, now)
  return false
}

async function relatedAdmins(addresses: string[]): Promise<Related> {
  const accounts = await prisma.account.findMany({
    where: { OR: addresses.map((email) => ({ email: { equals: email, mode: 'insensitive' as const } })) },
    select: {
      companyAdmins: { select: { companyId: true } },
      employees: { where: { deletedAt: null }, select: { companyId: true } },
      merchants: { where: { deletedAt: null }, select: { id: true } },
    },
  })

  const companyIds = [...new Set(accounts.flatMap((a) => [...a.companyAdmins, ...a.employees].map((p) => p.companyId)))]
  const companyAdmins = companyIds.length
    ? await prisma.companyAdmin.findMany({
        where: { companyId: { in: companyIds }, isActive: true },
        select: { id: true, account: { select: { email: true } } },
      })
    : []
  const merchantIds = accounts.flatMap((a) => a.merchants.map((m) => m.id))

  return {
    recipients: [
      ...companyAdmins.map((a): Recipient => ({ role: 'company_admin', id: a.id })),
      ...merchantIds.map((id): Recipient => ({ role: 'merchant', id })),
    ],
    // A merchant has a single account, which is the address that just failed: bell only.
    emails: companyAdmins.map((a) => a.account?.email).filter((e): e is string => !!e),
  }
}

async function teamEmails(): Promise<string[]> {
  const inbox = teamInboxRecipients()
  if (inbox.length) return inbox
  const profiles = await prisma.adminUser.findMany({ where: { isActive: true }, select: { accountId: true } })
  const accounts = await prisma.account.findMany({
    where: { authUserId: { in: profiles.map((p) => p.accountId).filter((id): id is string => !!id) } },
    select: { email: true },
  })
  return accounts.map((a) => a.email)
}

/** Runs one step; a failure is logged and the remaining steps still run. */
async function attempt<T>(step: string, run: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await run()
  } catch (error) {
    console.error(`[EmailFailureAlert] ${step} failed`, error instanceof Error ? error.message : error)
    return fallback
  }
}

/** Never throws: reporting a failure must not break the action that sent the email. */
export async function alertEmailFailure(failure: FailedEmail, send: Send): Promise<void> {
  const failed = failure.to.map(addressOf)
  if (isRepeat(`${[...failed].sort().join(',')}|${failure.subject}`, Date.now())) return

  const title = 'Email delivery failed'
  const message = `The email "${failure.subject}" to ${failed.join(', ')} was not delivered.`

  const related = await attempt('Related admin lookup', () => relatedAdmins(failed), { recipients: [], emails: [] })
  const admins = await attempt('Admin lookup', () => NotificationService.adminRecipients(), [])

  await attempt(
    'Bell notification',
    () =>
      NotificationService.publish({
        type: 'SYSTEM',
        recipients: [...admins, ...related.recipients],
        title,
        message,
        priority: 'HIGH',
        channels: ['IN_APP'],
        referenceType: 'email_failure',
      }),
    [],
  )

  const team = await attempt('Team address lookup', teamEmails, [])
  const teamSet = new Set(team.map(addressOf))
  // The provider error can name mail server details, so only the team sees it.
  const targets = [
    ...[...teamSet].map((to) => ({ to, detail: `Reason: ${failure.reason}` })),
    ...[...new Set(related.emails.map(addressOf))]
      .filter((to) => !teamSet.has(to))
      .map((to) => ({ to, detail: 'Please check the email address is correct, then send it again or contact support.' })),
  ].filter(({ to }) => !failed.includes(to))

  await Promise.all(
    targets.map(({ to, detail }) =>
      attempt(
        'Alert email',
        () =>
          send({
            to,
            subject: `${title}: ${failure.subject}`,
            html: renderTemplate(title, `<p>${escapeHtmlContent(message)}</p><p>${escapeHtmlContent(detail)}</p>`),
          }),
        undefined,
      ),
    ),
  )
}
