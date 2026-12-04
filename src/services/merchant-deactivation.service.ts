import { prisma } from '@/lib/prisma'
import type { getCurrentUser } from '@/lib/supabase/server'
import { createAuditLog, fromCurrentUser } from '@/services/audit-log.service'
import { channels, collectEmailWarnings, publishBusinessNotification } from '@/services/business-notification.service'
import { merchantEmailBase } from '@/lib/merchant-emails'
import { notifyMerchantHidden } from '@/lib/internal-notifications'
import * as mail from '@/emails/templates/merchant'

type AdminUser = NonNullable<Awaited<ReturnType<typeof getCurrentUser>>>

export class DeactivationReviewError extends Error {
  constructor(public status: 404 | 409, public code: 'NOT_FOUND' | 'ALREADY_REVIEWED', message: string) {
    super(message)
    this.name = 'DeactivationReviewError'
  }
}

const alreadyReviewed = () => new DeactivationReviewError(409, 'ALREADY_REVIEWED', 'This request has already been reviewed')

/**
 * Approve or reject a merchant deactivation request. Used by both the Action
 * Queue and the Merchants page, so the request and its queue item stay in step.
 */
export async function reviewMerchantDeactivation(
  user: AdminUser,
  id: string,
  decision: 'APPROVED' | 'REJECTED',
  reviewNote: string | null,
) {
  const pending = await prisma.merchantDeactivationRequest.findUnique({
    where: { id }, include: { merchant: { select: { id: true, status: true } } },
  })
  if (!pending) throw new DeactivationReviewError(404, 'NOT_FOUND', 'Deactivation request not found')
  if (pending.status !== 'PENDING') throw alreadyReviewed()

  const now = new Date()
  const readOnlyEndsAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
  const updated = await prisma.$transaction(async (tx) => {
    // Claim the request so two admins can't both review it.
    const claimed = await tx.merchantDeactivationRequest.updateMany({
      where: { id, status: 'PENDING' },
      data: { status: decision, reviewedById: user.profileId, reviewNote, reviewedAt: now },
    })
    if (claimed.count === 0) throw alreadyReviewed()

    if (decision === 'APPROVED') {
      // 30-day read-only window: the account stays ACTIVE so the merchant can still sign in;
      // the merchant scheduler suspends it and deletes data once readOnlyEndsAt passes.
      await tx.merchant.update({ where: { id: pending.merchantId }, data: { status: 'ARCHIVED', leftAt: now, readOnlyEndsAt, dataDeletedAt: null } })
      await tx.merchantStatusHistory.create({ data: {
        merchantId: pending.merchantId, fromStatus: pending.merchant.status, toStatus: 'ARCHIVED',
        changedBy: user.profileId!, changedByType: 'admin', reason: pending.reason ?? 'Merchant requested account deactivation',
      } })
    }

    const queueStatus = decision === 'APPROVED' ? 'COMPLETED' : 'FAILED'
    const queueItems = await tx.actionQueueItem.findMany({
      where: { type: 'MERCHANT_DEACTIVATION', referenceId: id, status: { in: ['PENDING', 'IN_PROGRESS'] } },
      select: { id: true, status: true, metadata: true },
    })
    for (const item of queueItems) {
      await tx.actionQueueItem.update({
        where: { id: item.id },
        data: {
          status: queueStatus,
          completedAt: now,
          metadata: {
            ...((item.metadata as Record<string, unknown> | null) ?? {}),
            ...(decision === 'APPROVED'
              ? { approvedAt: now.toISOString(), approvedBy: user.profileId }
              : { rejectedAt: now.toISOString(), rejectedBy: user.profileId, rejectionReason: reviewNote }),
          },
        },
      })
      await createAuditLog(fromCurrentUser(user, decision === 'APPROVED' ? 'ACTION_QUEUE_APPROVED' : 'ACTION_QUEUE_REJECTED', 'action_queue', item.id, {
        changes: { from: item.status, to: queueStatus, queueType: 'MERCHANT_DEACTIVATION', reason: reviewNote },
      }), tx)
    }

    await createAuditLog(fromCurrentUser(user, decision === 'APPROVED' ? 'MERCHANT_DEACTIVATION_APPROVED' : 'MERCHANT_DEACTIVATION_REJECTED', 'merchant_deactivation_request', id, {
      changes: { merchantId: pending.merchantId, decision, reviewNote, previousMerchantStatus: pending.merchant.status },
    }), tx)
    return tx.merchantDeactivationRequest.findUnique({ where: { id } })
  })

  // I-13: an approved leave hides the merchant from the app.
  if (decision === 'APPROVED') {
    await notifyMerchantHidden({ merchantId: pending.merchantId, reason: 'The merchant has left Perks & More' })
  }
  const base = await merchantEmailBase(pending.merchantId)
  const email = decision === 'APPROVED'
    ? mail.m22RemovedFromApp({ ...base, date: now, readOnlyEndDate: readOnlyEndsAt })
    : { subject: 'Your request to leave Perks & More was not approved', html: `<p>Hello ${base.firstName},</p><p>We could not approve your deactivation request${reviewNote ? `: ${reviewNote}` : '.'}</p>` }
  const emailWarnings = collectEmailWarnings(await publishBusinessNotification({
    type: 'SYSTEM', title: decision === 'APPROVED' ? 'Your account has been deactivated' : 'Your deactivation request was not approved',
    message: decision === 'APPROVED' ? 'Your Perks & More merchant account is no longer active.' : (reviewNote || 'Contact support for more information.'),
    priority: 'HIGH', recipients: [{ role: 'merchant', id: pending.merchantId }], channels: channels('IN_APP', 'EMAIL'),
    referenceType: 'merchant_deactivation_request', referenceId: id, email,
  }))
  return { updated, emailWarnings }
}
