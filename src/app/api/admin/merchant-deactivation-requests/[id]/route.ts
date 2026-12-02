import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getCurrentUser } from '@/lib/supabase/server'
import { createAuditLog, fromCurrentUser } from '@/services/audit-log.service'
import { channels, collectEmailWarnings, publishBusinessNotification } from '@/services/business-notification.service'
import { merchantEmailBase } from '@/lib/merchant-emails'
import { notifyMerchantHidden } from '@/lib/internal-notifications'
import * as mail from '@/emails/templates/merchant'

const error = (status: number, code: string, message: string) => NextResponse.json({ success: false, error: { code, message } }, { status })

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getCurrentUser()
    if (!user || user.userType !== 'admin' || !user.profileId) return error(401, 'UNAUTHORIZED', 'Unauthorized')
    const { id } = await params
    const body = await request.json()
    const decision = body?.decision
    if (decision !== 'APPROVED' && decision !== 'REJECTED') return error(400, 'VALIDATION', 'decision must be APPROVED or REJECTED')
    const reviewNote = typeof body?.reviewNote === 'string' ? body.reviewNote.trim().slice(0, 2000) : null
    const pending = await prisma.merchantDeactivationRequest.findUnique({
      where: { id }, include: { merchant: { select: { id: true, status: true, accountId: true, businessName: true } } },
    })
    if (!pending) return error(404, 'NOT_FOUND', 'Deactivation request not found')
    if (pending.status !== 'PENDING') return error(409, 'ALREADY_REVIEWED', 'This request has already been reviewed')
    const now = new Date()
    const readOnlyEndsAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
    const updated = await prisma.$transaction(async (tx) => {
      const result = await tx.merchantDeactivationRequest.update({
        where: { id }, data: { status: decision, reviewedById: user.profileId, reviewNote, reviewedAt: now },
      })
      if (decision === 'APPROVED') {
        // 30-day read-only window: the account stays ACTIVE so the merchant can still sign in;
        // the merchant scheduler suspends it and deletes data once readOnlyEndsAt passes.
        await tx.merchant.update({ where: { id: pending.merchantId }, data: { status: 'ARCHIVED', leftAt: now, readOnlyEndsAt, dataDeletedAt: null } })
        await tx.merchantStatusHistory.create({ data: {
          merchantId: pending.merchantId, fromStatus: pending.merchant.status, toStatus: 'ARCHIVED',
          changedBy: user.profileId!, changedByType: 'admin', reason: pending.reason ?? 'Merchant requested account deactivation',
        } })
      }
      await createAuditLog(fromCurrentUser(user, decision === 'APPROVED' ? 'MERCHANT_DEACTIVATION_APPROVED' : 'MERCHANT_DEACTIVATION_REJECTED', 'merchant_deactivation_request', id, {
        changes: { merchantId: pending.merchantId, decision, reviewNote, previousMerchantStatus: pending.merchant.status },
      }), tx)
      return result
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
    return NextResponse.json({ success: true, data: updated, emailWarnings })
  } catch (cause) {
    console.error('Review merchant deactivation request error:', cause)
    return error(500, 'INTERNAL', 'Unable to review deactivation request')
  }
}
