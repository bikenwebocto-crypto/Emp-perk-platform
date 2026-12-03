import { Prisma } from '@prisma/client'
import { getRecipientAllowlist, isRecipientAllowed } from '@/lib/email/recipient-allowlist'
import { getAppUrl } from '@/lib/app-url'
import { signInviteToken, INVITE_TTL_HOURS } from '@/lib/auth/invite-token'
import { merchantEmailBase } from '@/lib/merchant-emails'
import { prisma } from '@/lib/prisma'
import * as mail from '@/emails/templates/merchant'
import { i12OnboardingStalled, type InternalEmail } from '@/emails/templates/internal'
import { notifyTeam } from '@/lib/internal-notifications'
import { channels, publishBusinessNotification } from '@/services/business-notification.service'

const SCHEDULER = 'merchant-email-hourly'
export const RETRY_AFTER_MS = 15 * 60 * 1000
/** A send still PROCESSING after this long was interrupted (crash or deploy). */
export const PROCESSING_STALE_MS = 30 * 60 * 1000
export const MAX_ATTEMPTS = 5

export interface SchedulerResult {
  attempted: number
  delivered: number
  failed: number
  skipped: Record<string, string>
  errors: string[]
  /** Candidates skipped: already dispatched (dedupe) or not on the recipient allowlist. */
  skippedCount?: number
}

export const RUN_STALE_AFTER_MS = 15 * 60 * 1000

export function skip(result: SchedulerResult): void {
  result.skippedCount = (result.skippedCount ?? 0) + 1
}

// Catch-up lookback: reminders missed during downtime are sent on later runs.
// Safe because claim() dedupes per email/subject/occurrence. Bounded so that
// pre-existing merchants are not mass-mailed.
export const CATCHUP_HOURS = 72

/** Ledger rows that may be sent again: failed or interrupted, below the attempt limit. */
export function retryableDispatch(now: Date): Prisma.ScheduledEmailDispatchWhereInput {
  return {
    attempts: { lt: MAX_ATTEMPTS },
    OR: [
      { status: 'FAILED', updatedAt: { lte: new Date(now.getTime() - RETRY_AFTER_MS) } },
      { status: 'PROCESSING', updatedAt: { lte: new Date(now.getTime() - PROCESSING_STALE_MS) } },
    ],
  }
}

export async function claim(emailId: string, subjectId: string, occurrence: string): Promise<boolean> {
  try {
    await prisma.scheduledEmailDispatch.create({
      data: { emailId, subjectId, occurrence },
    })
    return true
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error
  }

  const retried = await prisma.scheduledEmailDispatch.updateMany({
    where: { emailId, subjectId, occurrence, ...retryableDispatch(new Date()) },
    data: { status: 'PROCESSING', attempts: { increment: 1 }, lastError: null },
  })
  return retried.count === 1
}

export async function complete(emailId: string, subjectId: string, occurrence: string, error?: string): Promise<void> {
  await prisma.scheduledEmailDispatch.update({
    where: { emailId_subjectId_occurrence: { emailId, subjectId, occurrence } },
    data: error
      ? { status: 'FAILED', lastError: error.slice(0, 2000) }
      : { status: 'DELIVERED', deliveredAt: new Date(), lastError: null },
  })
}

/** Final state for a message that must not be sent (the recipient turned email off). */
async function markSkipped(emailId: string, subjectId: string, occurrence: string, reason: string): Promise<void> {
  await prisma.scheduledEmailDispatch.update({
    where: { emailId_subjectId_occurrence: { emailId, subjectId, occurrence } },
    data: { status: 'SKIPPED', lastError: reason },
  })
}

async function deliver(
  result: SchedulerResult,
  input: { emailId: 'M-04' | 'M-05' | 'M-23'; merchantId: string; occurrence: string; title: string; message: string; email: mail.MerchantEmail },
): Promise<void> {
  // Staging guard: checked before claiming so a skipped merchant stays eligible later.
  if (getRecipientAllowlist()) {
    const owner = await prisma.merchant.findFirst({ where: { id: input.merchantId }, select: { account: { select: { email: true } } } })
    const address = owner?.account?.email
    if (!address || !isRecipientAllowed(address)) {
      console.warn('[merchant-email-scheduler] skipped', { emailId: input.emailId, subjectId: input.merchantId, reason: 'not_allowlisted' })
      skip(result)
      return
    }
  }
  if (!(await claim(input.emailId, input.merchantId, input.occurrence))) { skip(result); return }
  result.attempted++
  try {
    const outcome = await publishBusinessNotification({
      type: 'SYSTEM',
      title: input.title,
      message: input.message,
      priority: 'NORMAL',
      recipients: [{ role: 'merchant', id: input.merchantId }],
      channels: channels('EMAIL'),
      referenceType: 'merchant_scheduled_email',
      referenceId: input.merchantId,
      metadata: { emailId: input.emailId, occurrence: input.occurrence },
      email: input.email,
    })
    if (outcome.summary?.noRecipients) {
      await markSkipped(input.emailId, input.merchantId, input.occurrence, 'email_disabled')
      result.attempted--
      skip(result)
      return
    }
    if (outcome.warning || !outcome.summary || outcome.summary.failed.length || outcome.summary.sent !== 1) {
      const reason = outcome.warning ?? 'Email was not delivered to the merchant'
      await complete(input.emailId, input.merchantId, input.occurrence, reason)
      result.failed++
      result.errors.push(`${input.emailId}:${input.merchantId}: ${reason}`)
      console.error('[merchant-email-scheduler] dispatch failed', { emailId: input.emailId, subjectId: input.merchantId, reason })
      return
    }
    await complete(input.emailId, input.merchantId, input.occurrence)
    result.delivered++
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    await complete(input.emailId, input.merchantId, input.occurrence, reason)
    result.failed++
    result.errors.push(`${input.emailId}:${input.merchantId}: ${reason}`)
    console.error('[merchant-email-scheduler] dispatch failed', { emailId: input.emailId, subjectId: input.merchantId, reason })
  }
}

/**
 * M-04: 48h after the welcome email, while its set-password link is still valid.
 * The link is re-signed from the stored jti and expiry, so it is the same link.
 */
async function sendM04(now: Date, result: SchedulerResult): Promise<void> {
  const start = new Date(now.getTime() - (48 + CATCHUP_HOURS) * 60 * 60 * 1000)
  const end = new Date(now.getTime() - 48 * 60 * 60 * 1000)
  const retryIds = (await prisma.scheduledEmailDispatch.findMany({
    where: { emailId: 'M-04', ...retryableDispatch(now) },
    select: { subjectId: true },
  })).map((dispatch) => dispatch.subjectId)
  const merchants = await prisma.merchant.findMany({
    where: {
      deletedAt: null,
      status: { in: ['ACTIVE', 'PENDING'] },
      accountId: { not: null },
      inviteJti: { not: null },
      inviteExpiresAt: { gt: now },
      OR: [
        { inviteIssuedAt: { gte: start, lte: end } },
        ...(retryIds.length ? [{ id: { in: retryIds } }] : []),
      ],
    },
    select: { id: true, inviteJti: true, inviteExpiresAt: true, account: { select: { email: true } } },
  })
  for (const merchant of merchants) {
    try {
      const { inviteJti, inviteExpiresAt } = merchant
      if (!inviteJti || !inviteExpiresAt) continue
      const used = await prisma.inviteTokenUse.findFirst({
        where: { kind: 'merchant', subjectId: merchant.id }, select: { jti: true },
      })
      if (used) continue
      const emailAddress = merchant.account?.email
      if (!emailAddress) {
        result.errors.push(`M-04:${merchant.id}: Merchant has no account email`)
        result.failed++
        continue
      }
      const token = signInviteToken(merchant.id, emailAddress, 'merchant', {
        jti: inviteJti, exp: Math.floor(inviteExpiresAt.getTime() / 1000),
      })
      const base = await merchantEmailBase(merchant.id)
      await deliver(result, {
        emailId: 'M-04', merchantId: merchant.id, occurrence: '48h',
        title: 'M-04 set-password reminder',
        message: 'Set your password to activate your merchant sign-in.',
        email: mail.m04SetPasswordReminder({
          ...base,
          loginEmail: emailAddress,
          setPasswordUrl: `${getAppUrl()}/auth/invite?t=${encodeURIComponent(token)}`,
          expiresAt: inviteExpiresAt,
        }),
      })
    } catch (error) {
      result.failed++
      result.errors.push(`M-04:${merchant.id}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
}

async function sendM05(now: Date, result: SchedulerResult): Promise<void> {
  for (const reminder of [{ day: 3, hours: 72 }, { day: 7, hours: 168 }]) {
    const start = new Date(now.getTime() - (reminder.hours + CATCHUP_HOURS) * 60 * 60 * 1000)
    const end = new Date(now.getTime() - reminder.hours * 60 * 60 * 1000)
    const retryIds = (await prisma.scheduledEmailDispatch.findMany({
      where: { emailId: 'M-05', occurrence: `day-${reminder.day}`, ...retryableDispatch(now) },
      select: { subjectId: true },
    })).map((dispatch) => dispatch.subjectId)
    const merchants = await prisma.merchant.findMany({
      where: {
        deletedAt: null, status: { in: ['ACTIVE', 'PENDING'] },
        OR: [
          { createdAt: { gte: start, lt: end } },
          ...(retryIds.length ? [{ id: { in: retryIds } }] : []),
        ],
        offers: { none: { submittedAt: { not: null }, deletedAt: null, OR: [{ isForever: true }, { endDate: null }] } },
      }, select: { id: true, businessName: true },
    })
    for (const merchant of merchants) {
      await deliver(result, {
        emailId: 'M-05', merchantId: merchant.id, occurrence: `day-${reminder.day}`,
        title: `M-05 day ${reminder.day} evergreen reminder`,
        message: `Submit an evergreen offer for ${merchant.businessName}.`,
        email: mail.m05SubmitEvergreenReminder(await merchantEmailBase(merchant.id)),
      })
    }
  }
}

/** Sends one internal I-12 notification, once per merchant and occurrence. */
async function deliverI12(
  result: SchedulerResult,
  input: { merchantId: string; occurrence: string; businessName: string; email: InternalEmail },
): Promise<void> {
  if (!(await claim('I-12', input.merchantId, input.occurrence))) { skip(result); return }
  result.attempted++
  try {
    const outcome = await notifyTeam({
      email: input.email,
      title: input.email.subject,
      message: `Onboarding stalled for ${input.businessName}.`,
      priority: 'NORMAL',
      channels: ['IN_APP'],
      referenceType: 'merchant',
      referenceId: input.merchantId,
      metadata: { emailId: 'I-12', occurrence: input.occurrence },
    })
    if (outcome.warning || !outcome.summary || outcome.summary.failed.length || outcome.summary.sent < 1) {
      const reason = outcome.warning ?? 'Internal notification was not delivered'
      await complete('I-12', input.merchantId, input.occurrence, reason)
      result.failed++
      result.errors.push(`I-12:${input.merchantId}: ${reason}`)
      return
    }
    await complete('I-12', input.merchantId, input.occurrence)
    result.delivered++
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    await complete('I-12', input.merchantId, input.occurrence, reason)
    result.failed++
    result.errors.push(`I-12:${input.merchantId}: ${reason}`)
  }
}

/**
 * I-12 Onboarding stalled (merchant):
 *  - the 72-hour set-password link expired unused, or
 *  - no evergreen offer 7 days after the merchant set a password.
 */
async function sendI12(now: Date, result: SchedulerResult): Promise<void> {
  const HOUR = 60 * 60 * 1000
  const expiredStart = new Date(now.getTime() - (INVITE_TTL_HOURS + CATCHUP_HOURS) * HOUR)
  const expiredEnd = new Date(now.getTime() - INVITE_TTL_HOURS * HOUR)
  const invited = await prisma.merchant.findMany({
    where: {
      deletedAt: null,
      status: { in: ['ACTIVE', 'PENDING'] },
      accountId: { not: null },
      audits: { some: { action: 'MERCHANT_INVITE_SENT', createdAt: { gte: expiredStart, lt: expiredEnd } } },
    },
    select: {
      id: true,
      businessName: true,
      account: { select: { email: true } },
      audits: { where: { action: 'MERCHANT_INVITE_SENT' }, orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true } },
    },
  })
  for (const merchant of invited) {
    const sentAt = merchant.audits[0]?.createdAt
    // A newer invite was sent after this window: that link has not expired yet.
    if (!sentAt || sentAt < expiredStart || sentAt >= expiredEnd) continue
    const used = await prisma.inviteTokenUse.findFirst({ where: { kind: 'merchant', subjectId: merchant.id }, select: { jti: true } })
    if (used) continue
    await deliverI12(result, {
      merchantId: merchant.id,
      occurrence: `link-expired:${sentAt.toISOString()}`,
      businessName: merchant.businessName,
      email: i12OnboardingStalled({
        kind: 'merchant',
        recordId: merchant.id,
        name: merchant.businessName,
        stepMissing: 'set a password',
        since: sentAt,
      }),
    })
  }

  const noOfferStart = new Date(now.getTime() - (168 + CATCHUP_HOURS) * HOUR)
  const noOfferEnd = new Date(now.getTime() - 168 * HOUR)
  const passwordSet = await prisma.inviteTokenUse.findMany({
    where: { kind: 'merchant', usedAt: { gte: noOfferStart, lt: noOfferEnd } },
    select: { subjectId: true, usedAt: true },
  })
  for (const use of passwordSet) {
    const merchant = await prisma.merchant.findFirst({
      where: {
        id: use.subjectId,
        deletedAt: null,
        status: { in: ['ACTIVE', 'PENDING'] },
        offers: { none: { submittedAt: { not: null }, deletedAt: null, OR: [{ isForever: true }, { endDate: null }] } },
      },
      select: { id: true, businessName: true },
    })
    if (!merchant) continue
    await deliverI12(result, {
      merchantId: merchant.id,
      occurrence: 'no-evergreen-7d',
      businessName: merchant.businessName,
      email: i12OnboardingStalled({
        kind: 'merchant',
        recordId: merchant.id,
        name: merchant.businessName,
        stepMissing: 'submitted an evergreen offer',
        since: use.usedAt,
      }),
    })
  }
}

/**
 * M-23 Account closed: when the 30-day read-only window after an approved leave
 * request has ended, close the account (login blocked, offers and branches
 * removed, dataDeletedAt recorded) and only then send the email. The close step is
 * idempotent, so a failed email is retried on a later run. Financial records
 * (redemptions) are never touched; they are kept for 7 years.
 */
async function sendM23(now: Date, result: SchedulerResult): Promise<void> {
  const due = await prisma.merchant.findMany({
    where: { status: 'ARCHIVED', leftAt: { not: null }, readOnlyEndsAt: { lte: now } },
    select: { id: true, accountId: true, dataDeletedAt: true },
  })
  for (const merchant of due) {
    try {
      if (!merchant.dataDeletedAt) {
        await prisma.$transaction(async (tx) => {
          if (merchant.accountId) await tx.account.update({ where: { authUserId: merchant.accountId }, data: { status: 'SUSPENDED' } })
          await tx.merchantOffer.updateMany({ where: { merchantId: merchant.id, deletedAt: null }, data: { deletedAt: now } })
          await tx.merchantBranch.updateMany({ where: { merchantId: merchant.id, deletedAt: null }, data: { deletedAt: now } })
          await tx.merchant.update({ where: { id: merchant.id }, data: { dataDeletedAt: now } })
        })
      }
    } catch (error) {
      result.failed++
      result.errors.push(`M-23:${merchant.id}: closure failed: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    await deliver(result, {
      emailId: 'M-23', merchantId: merchant.id, occurrence: 'closed',
      title: 'M-23 account closed', message: 'Your Perks & More account is closed.',
      email: mail.m23AccountClosed(await merchantEmailBase(merchant.id)),
    })
  }
}

/**
 * Starts a run unless one is already in progress. A transaction-scoped advisory
 * lock serialises the check-and-insert (safe on PgBouncer transaction mode: it
 * is released at commit and never held across the run); the RUNNING row then
 * blocks overlapping runs. RUNNING rows older than RUN_STALE_AFTER_MS are
 * treated as crashed and ignored.
 */
async function startRun() {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<Array<{ locked: boolean }>>`SELECT pg_try_advisory_xact_lock(hashtext(${SCHEDULER})) AS locked`
    if (!rows[0]?.locked) return null
    const active = await tx.scheduledEmailRun.findFirst({
      where: { scheduler: SCHEDULER, status: 'RUNNING', startedAt: { gt: new Date(Date.now() - RUN_STALE_AFTER_MS) } },
      select: { id: true },
    })
    if (active) return null
    return tx.scheduledEmailRun.create({ data: { scheduler: SCHEDULER } })
  }, { maxWait: 5000, timeout: 10000 })
}

/** FAILED: a whole email type could not run. COMPLETED_WITH_ERRORS: individual sends failed. */
export type MerchantRunStatus = 'COMPLETED' | 'COMPLETED_WITH_ERRORS' | 'FAILED'

export type MerchantRunOutcome =
  | { runId: string; startedAt: Date; status: MerchantRunStatus; result: SchedulerResult }
  | { skipped: 'run_in_progress' }

export async function runMerchantEmailScheduler(): Promise<MerchantRunOutcome> {
  const run = await startRun()
  if (!run) return { skipped: 'run_in_progress' }
  const result: SchedulerResult = {
    attempted: 0, delivered: 0, failed: 0,
    skipped: {
      'M-14': 'No offer-removal state or removal event exists in the application.',
    }, errors: [],
  }
  const now = new Date()
  // Independent handlers: one failing never blocks the others.
  const handlers = [['M-04', sendM04], ['M-05', sendM05], ['I-12', sendI12], ['M-23', sendM23]] as const
  let crashed = false
  for (const [name, handler] of handlers) {
    try {
      await handler(now, result)
    } catch (error) {
      crashed = true
      result.failed++
      result.errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
      console.error('[merchant-email-scheduler] handler failed', { name, error })
    }
  }
  const status: MerchantRunStatus = crashed ? 'FAILED' : result.failed ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED'
  await prisma.scheduledEmailRun.update({
    where: { id: run.id },
    data: { status, finishedAt: new Date(), attempted: result.attempted, delivered: result.delivered, failed: result.failed, details: result as any },
  })
  return { runId: run.id, startedAt: run.startedAt, status, result }
}
