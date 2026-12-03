import { createHash } from 'crypto'
import { Prisma } from '@prisma/client'
import { signInviteToken } from '@/lib/auth/invite-token'
import { getAppUrl } from '@/lib/app-url'
import { emailService } from '@/lib/email/email'
import { isRecipientAllowed } from '@/lib/email/recipient-allowlist'
import { prisma } from '@/lib/prisma'
import { signOutAuthUsers } from '@/app/api/admin/accounts/helpers'
import * as mail from '@/emails/templates/company'
import { notifyTeam } from '@/lib/internal-notifications'
import { createAuditLog } from '@/services/audit-log.service'
import { CATCHUP_HOURS, MAX_ATTEMPTS, claim, complete, retryableDispatch, skip, type SchedulerResult } from '@/lib/merchant-email-scheduler'

/**
 * Company lifecycle emails run by the hourly cron endpoint (V1):
 *   C-04 set-password reminder (48h after C-03, original token, once)
 *   I-12 internal notice when the set-password link expires unused (72h)
 *   C-13 access ended (revoke employees + read-only first, then email)
 *   C-14 data deleted (only after deletion succeeded)
 * Each handler is independent and idempotent: duplicates are prevented by the
 * ScheduledEmailDispatch ledger (unique per emailId/subject/occurrence).
 * C-07, C-08 and C-18 are intentionally not implemented in V1.
 */
const HOUR = 60 * 60 * 1000
const READ_ONLY_DAYS = 30
const catchupMs = CATCHUP_HOURS * HOUR

type Handler = (now: Date, result: SchedulerResult) => Promise<void>

async function failedRetryIds(emailId: string, now: Date): Promise<string[]> {
  const rows = await prisma.scheduledEmailDispatch.findMany({
    where: { emailId, ...retryableDispatch(now) },
    select: { subjectId: true },
  })
  return rows.map((r) => r.subjectId)
}

/** Claim, send via a callback, and record the outcome. Never throws. */
async function dispatch(
  result: SchedulerResult,
  emailId: string,
  subjectId: string,
  occurrence: string,
  send: () => Promise<{ success: boolean; error?: unknown }>,
): Promise<boolean> {
  if (!(await claim(emailId, subjectId, occurrence))) return false
  result.attempted++
  try {
    const outcome = await send()
    if (!outcome.success) throw new Error(String(outcome.error ?? 'Email was not delivered'))
    await complete(emailId, subjectId, occurrence)
    result.delivered++
    return true
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    await complete(emailId, subjectId, occurrence, reason)
    result.failed++
    result.errors.push(`${emailId}:${subjectId}: ${reason}`)
    return false
  }
}

/**
 * True when this was already delivered under the old key (before the key
 * included the invite or cancellation it belongs to), so it is not resent.
 */
async function deliveredUnderOldKey(emailId: string, subjectId: string, occurrence: string, since?: Date | null): Promise<boolean> {
  const row = await prisma.scheduledEmailDispatch.findFirst({
    where: { emailId, subjectId, occurrence, status: 'DELIVERED', ...(since ? { createdAt: { gte: since } } : {}) },
    select: { id: true },
  })
  return !!row
}

/**
 * Sends to several people, tracking each one in the ledger so a retry only goes
 * to those who have not received it. Returns true when nothing is left to send.
 */
async function dispatchEach(
  result: SchedulerResult,
  emailId: string,
  subjectId: string,
  occurrence: string,
  recipients: Array<{ to: string; build: () => { subject: string; html: string } }>,
): Promise<boolean> {
  let settled = true
  for (const { to, build } of recipients) {
    // Staging guard: not claimed and not counted as a failure.
    if (!isRecipientAllowed(to)) {
      skip(result)
      settled = false
      continue
    }
    // Hashed so the ledger holds no email address.
    const key = `${occurrence}:${createHash('sha256').update(to.trim().toLowerCase()).digest('hex').slice(0, 16)}`
    const delivered = await dispatch(result, emailId, subjectId, key, () => {
      const email = build()
      return emailService.sendEmail({ to, subject: email.subject, html: email.html })
    })
    if (delivered) continue
    const row = await prisma.scheduledEmailDispatch.findFirst({
      where: { emailId, subjectId, occurrence: key },
      select: { status: true, attempts: true },
    })
    if (row?.status !== 'DELIVERED' && (row?.attempts ?? 0) < MAX_ATTEMPTS) settled = false
  }
  return settled
}

async function usedInvite(adminId: string, jti: string): Promise<boolean> {
  const used = await prisma.inviteTokenUse.findFirst({
    where: { OR: [{ jti }, { kind: 'company_admin', subjectId: adminId }] },
    select: { jti: true },
  })
  return !!used
}

// C-04 -------------------------------------------------------------------------
const sendC04: Handler = async (now, result) => {
  const retryIds = await failedRetryIds('C-04', now)
  const admins = await prisma.companyAdmin.findMany({
    where: {
      isActive: true,
      inviteStatus: 'SENT',
      inviteJti: { not: null },
      inviteExpiresAt: { gt: now }, // an expired link is I-12's concern, never a reminder
      company: { deletedAt: null },
      OR: [
        { inviteIssuedAt: { gte: new Date(now.getTime() - 48 * HOUR - catchupMs), lte: new Date(now.getTime() - 48 * HOUR) } },
        ...(retryIds.length ? [{ id: { in: retryIds } }] : []),
      ],
    },
    select: {
      id: true, firstName: true, inviteJti: true, inviteExpiresAt: true,
      account: { select: { email: true } }, company: { select: { name: true } },
    },
  })
  for (const admin of admins) {
    if (!admin.inviteJti || !admin.inviteExpiresAt) continue
    if (await usedInvite(admin.id, admin.inviteJti)) continue
    const to = admin.account?.email
    if (!to) {
      result.failed++
      result.errors.push(`C-04:${admin.id}: Company admin has no account email`)
      continue
    }
    // Re-sign the ORIGINAL token (same jti and expiry): no new token, no extended expiry.
    const token = signInviteToken(admin.id, to, 'company_admin', {
      jti: admin.inviteJti, exp: Math.floor(admin.inviteExpiresAt.getTime() / 1000),
    })
    const email = mail.c04SetPasswordReminder({
      firstName: admin.firstName, companyName: admin.company.name, loginEmail: to,
      setPasswordUrl: `${getAppUrl()}/auth/invite?t=${encodeURIComponent(token)}`, expiresAt: admin.inviteExpiresAt,
    })
    await dispatch(result, 'C-04', admin.id, '48h', () => emailService.sendEmail({ to, subject: email.subject, html: email.html }))
  }
}

// I-12 -------------------------------------------------------------------------
const sendI12: Handler = async (now, result) => {
  const retryIds = await failedRetryIds('I-12', now)
  const admins = await prisma.companyAdmin.findMany({
    where: {
      inviteStatus: 'SENT',
      inviteJti: { not: null },
      company: { deletedAt: null },
      OR: [
        { inviteExpiresAt: { gte: new Date(now.getTime() - catchupMs), lte: now } },
        ...(retryIds.length ? [{ id: { in: retryIds } }] : []),
      ],
    },
    select: {
      id: true, firstName: true, lastName: true, inviteJti: true, inviteIssuedAt: true, inviteExpiresAt: true,
      account: { select: { email: true } }, company: { select: { id: true, name: true } },
    },
  })
  for (const admin of admins) {
    if (!admin.inviteJti || !admin.inviteExpiresAt || admin.inviteExpiresAt > now) continue
    if (await usedInvite(admin.id, admin.inviteJti)) continue // used, so not "expired unused"
    const email = mail.i12PasswordLinkExpired({
      companyId: admin.company.id,
      companyName: admin.company.name, adminName: `${admin.firstName} ${admin.lastName}`.trim(),
      adminEmail: admin.account?.email ?? 'unknown', sentAt: admin.inviteIssuedAt ?? admin.inviteExpiresAt, expiredAt: admin.inviteExpiresAt,
    })
    await dispatch(result, 'I-12', admin.id, `expired:${admin.inviteJti}`, async () => {
      const outcome = await notifyTeam({
        email, title: email.subject, message: `Set-password link expired unused for ${admin.company.name}.`,
        priority: 'NORMAL', channels: ['IN_APP'],
        referenceType: 'company', referenceId: admin.company.id, metadata: { emailId: 'I-12', adminId: admin.id },
      })
      const sent = !outcome.warning && !!outcome.summary && outcome.summary.sent > 0 && !outcome.summary.failed.length
      return { success: sent, error: outcome.warning ?? 'Internal notification was not delivered' }
    })
  }
}

// C-13 -------------------------------------------------------------------------
async function endCompanyAccess(companyId: string, now: Date): Promise<void> {
  // Revoke employee access first; the company status stays CANCELLED so the
  // company dashboard is read-only (getCompanyAdmin allowInactive). Only then
  // is accessEndedAt recorded, so a failed run is retried from the top.
  const employees = await prisma.employee.findMany({
    where: { companyId, deletedAt: null, status: { in: ['ACTIVE', 'INVITED'] } },
    select: { id: true, accountId: true },
  })
  await prisma.$transaction(async (tx) => {
    await tx.employee.updateMany({ where: { id: { in: employees.map((e) => e.id) } }, data: { status: 'INACTIVE' } })
    await tx.company.update({ where: { id: companyId }, data: { accessEndedAt: now } })
    await createAuditLog({
      actorType: 'system', actorId: null, action: 'COMPANY_ACCESS_ENDED', entityType: 'COMPANY', entityId: companyId,
      metadata: { employeesRevoked: employees.length, readOnlyUntil: new Date(now.getTime() + READ_ONLY_DAYS * 24 * HOUR).toISOString() },
    }, tx)
  })
  await signOutAuthUsers(employees.map((e) => e.accountId).filter((id): id is string => !!id))
}

const sendC13: Handler = async (now, result) => {
  const due = await prisma.company.findMany({
    where: { status: 'CANCELLED', deletedAt: null, accessEndedAt: null, accessEndsAt: { lte: now } },
    select: { id: true },
  })
  for (const { id } of due) {
    try {
      await endCompanyAccess(id, now)
    } catch (error) {
      result.failed++
      result.errors.push(`C-13:${id}: access revocation failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const retryIds = await failedRetryIds('C-13', now)
  const companies = await prisma.company.findMany({
    where: {
      status: 'CANCELLED', deletedAt: null, dataDeletedAt: null,
      OR: [
        { accessEndedAt: { gte: new Date(now.getTime() - catchupMs), lte: now } },
        ...(retryIds.length ? [{ id: { in: retryIds } }] : []),
      ],
    },
    select: {
      id: true, name: true, accessEndedAt: true,
      companyAdmins: { where: { isActive: true }, select: { firstName: true, account: { select: { email: true } } } },
    },
  })
  for (const company of companies) {
    const endedAt = company.accessEndedAt
    if (!endedAt) continue // revocation not completed, so no email
    const recipients = company.companyAdmins.filter((a) => a.account?.email)
    if (!recipients.length) {
      result.failed++
      result.errors.push(`C-13:${company.id}: No company admin email`)
      continue
    }
    const deletionDate = new Date(endedAt.getTime() + READ_ONLY_DAYS * 24 * HOUR)
    if (await deliveredUnderOldKey('C-13', company.id, 'access-ended', endedAt)) continue
    // Keyed by endedAt so a later cancellation of the same company sends again.
    await dispatchEach(result, 'C-13', company.id, `access-ended:${endedAt.toISOString()}`, recipients.map((a) => ({
      to: a.account!.email,
      build: () => mail.c13AccessEnded({ firstName: a.firstName, companyName: company.name, accessEndedAt: endedAt, deletionDate }),
    })))
  }
}

// C-14 -------------------------------------------------------------------------
async function deleteCompanyData(companyId: string, now: Date): Promise<void> {
  const company = await prisma.company.findUniqueOrThrow({
    where: { id: companyId },
    select: { name: true, companyAdmins: { select: { firstName: true, account: { select: { email: true } } } } },
  })
  // Recipients are preserved BEFORE erasure so the notice can still be delivered.
  const recipients = company.companyAdmins
    .filter((a) => a.account?.email)
    .map((a) => ({ email: a.account!.email, firstName: a.firstName }))
  const people = await prisma.employee.findMany({ where: { companyId }, select: { id: true, accountId: true } })
  await prisma.$transaction(async (tx) => {
    await tx.companyDeletionNotice.upsert({
      where: { companyId },
      create: { companyId, companyName: company.name, recipients },
      update: {},
    })
    // Records referenced by financial/redemption history are anonymised, not dropped.
    await tx.employee.updateMany({
      where: { companyId },
      data: {
        firstName: 'Deleted', lastName: 'Employee', employeeId: null, department: null, jobTitle: null,
        phone: null, avatarUrl: null, status: 'INACTIVE', deletedAt: now, accountId: null,
      },
    })
    await tx.companyAdmin.updateMany({
      where: { companyId }, data: { firstName: 'Deleted', lastName: 'Admin', isActive: false, accountId: null },
    })
    await tx.company.update({
      where: { id: companyId },
      data: {
        phone: null, logoUrl: null, website: null, socialLinks: Prisma.DbNull, addressLine1: null, addressLine2: null,
        city: null, state: null, postalCode: null, notes: null, adminNote: null, taxId: null,
        deletedAt: now, dataDeletedAt: now,
      },
    })
    await createAuditLog({
      actorType: 'system', actorId: null, action: 'COMPANY_DATA_DELETED', entityType: 'COMPANY', entityId: companyId,
      metadata: { employeesAnonymised: people.length },
    }, tx)
  })
  await signOutAuthUsers(people.map((p) => p.accountId).filter((id): id is string => !!id))
}

const sendC14: Handler = async (now, result) => {
  const due = await prisma.company.findMany({
    where: {
      status: 'CANCELLED', deletedAt: null, dataDeletedAt: null,
      accessEndedAt: { lte: new Date(now.getTime() - READ_ONLY_DAYS * 24 * HOUR) },
    },
    select: { id: true },
  })
  for (const { id } of due) {
    try {
      await deleteCompanyData(id, now)
    } catch (error) {
      result.failed++
      result.errors.push(`C-14:${id}: deletion failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  // Only companies whose deletion succeeded have a notice row; retry covers failed sends.
  const retryIds = await failedRetryIds('C-14', now)
  const notices = await prisma.companyDeletionNotice.findMany({
    where: { OR: [{ createdAt: { gte: new Date(now.getTime() - catchupMs) } }, ...(retryIds.length ? [{ companyId: { in: retryIds } }] : [])] },
  })
  for (const notice of notices) {
    const recipients = Array.isArray(notice.recipients) ? (notice.recipients as Array<{ email: string; firstName?: string }>) : []
    if (!recipients.length) continue // already delivered and purged
    const settled = (await deliveredUnderOldKey('C-14', notice.companyId, 'data-deleted')) ||
      (await dispatchEach(result, 'C-14', notice.companyId, 'data-deleted', recipients.map((r) => ({
        to: r.email,
        build: () => mail.c14DataDeleted({ firstName: r.firstName, companyName: notice.companyName, deletedAt: notice.createdAt }),
      }))))
    // Recipient details are purged once nothing is left to send.
    if (settled) await prisma.companyDeletionNotice.update({ where: { id: notice.id }, data: { recipients: Prisma.DbNull } })
  }
}

export async function runCompanyEmailScheduler(): Promise<SchedulerResult> {
  const run = await prisma.scheduledEmailRun.create({ data: { scheduler: 'company-email-hourly' } })
  const result: SchedulerResult = {
    attempted: 0, delivered: 0, failed: 0, errors: [],
    skipped: {
      'C-07': 'Deferred beyond V1', 'C-08': 'Deferred beyond V1', 'C-18': 'Deferred beyond V1',
      'C-09': 'Event-based: sent when the team pauses a company',
    },
  }
  const now = new Date()
  // Independent handlers: one failing never blocks the others.
  const handlers: Array<[string, Handler]> = [['C-04', sendC04], ['I-12', sendI12], ['C-13', sendC13], ['C-14', sendC14]]
  for (const [name, handler] of handlers) {
    try {
      await handler(now, result)
    } catch (error) {
      result.failed++
      result.errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  await prisma.scheduledEmailRun.update({
    where: { id: run.id },
    data: {
      status: result.failed ? 'COMPLETED_WITH_ERRORS' : 'COMPLETED', finishedAt: new Date(),
      attempted: result.attempted, delivered: result.delivered, failed: result.failed, details: result as unknown as Prisma.InputJsonValue,
    },
  })
  return result
}
