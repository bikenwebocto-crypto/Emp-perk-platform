import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getCurrentUser } from '@/lib/supabase/server'
import { createAuditLog, fromCurrentUser } from '@/services/audit-log.service'
import {
  channels,
  collectEmailWarnings,
  notifyCompanyStatusChange,
  publishBusinessToCompanyAdmins,
} from '@/services/business-notification.service'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const error = (status: number, code: string, message: string) =>
  NextResponse.json({ success: false, error: { code, message } }, { status })

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getCurrentUser()
    if (!user || user.userType !== 'admin' || !user.profileId) return error(401, 'UNAUTHORIZED', 'Unauthorized')
    const adminId = user.profileId
    const { id } = await params
    const body = await request.json().catch(() => ({}))
    const decision = body?.decision
    if (decision !== 'APPROVED' && decision !== 'REJECTED') return error(400, 'VALIDATION', 'decision must be APPROVED or REJECTED')
    const reviewNote = typeof body?.reviewNote === 'string' ? body.reviewNote.trim().slice(0, 2000) : null

    const pending = await prisma.companyCancellationRequest.findUnique({
      where: { id },
      include: { company: { select: { id: true, name: true, status: true, deletedAt: true } } },
    })
    if (!pending) return error(404, 'NOT_FOUND', 'Cancellation request not found')
    if (pending.status !== 'PENDING') return error(409, 'ALREADY_REVIEWED', 'This request has already been reviewed')
    if (pending.company.deletedAt) return error(404, 'NOT_FOUND', 'Company not found')

    const now = new Date()
    const previousStatus = pending.company.status
    const approving = decision === 'APPROVED'

    const updated = await prisma.$transaction(async (tx) => {
      // Guarded update: only one reviewer can flip a PENDING row.
      const claimed = await tx.companyCancellationRequest.updateMany({
        where: { id, status: 'PENDING' },
        data: { status: decision, reviewedById: adminId, reviewNote, reviewedAt: now },
      })
      if (claimed.count === 0) return null

      if (approving && previousStatus !== 'CANCELLED') {
        await tx.company.update({
          where: { id: pending.companyId },
          data: { status: 'CANCELLED', accessEndsAt: now, accessEndedAt: null },
        })
        await tx.companyStatusHistory.create({
          data: {
            companyId: pending.companyId,
            fromStatus: previousStatus,
            toStatus: 'CANCELLED',
            changedBy: adminId,
            changedByType: 'admin',
            reason: pending.reason,
          },
        })
        await tx.actionQueueItem.updateMany({
          where: { referenceId: pending.companyId, referenceType: 'company', status: 'PENDING' },
          data: { status: 'COMPLETED', completedAt: now },
        })
      }

      await createAuditLog(fromCurrentUser(
        user,
        approving ? 'COMPANY_CANCELLATION_APPROVED' : 'COMPANY_CANCELLATION_REJECTED',
        'company_cancellation_request',
        id,
        { changes: { companyId: pending.companyId, decision, reviewNote, previousCompanyStatus: previousStatus } },
      ), tx)
      return tx.companyCancellationRequest.findUnique({ where: { id } })
    })
    if (!updated) return error(409, 'ALREADY_REVIEWED', 'This request has already been reviewed')

    let outcome
    if (approving) {
      // Sends C-12 "cancellation confirmed" to the company admins.
      outcome = await notifyCompanyStatusChange({
        companyId: pending.companyId,
        companyName: pending.company.name,
        previousStatus,
        status: 'CANCELLED',
        reason: pending.reason,
        firstActivation: false,
      })
    } else {
      outcome = await publishBusinessToCompanyAdmins(pending.companyId, {
        type: 'SYSTEM',
        title: 'Your cancellation request was not approved',
        message: reviewNote || 'Your account stays active. Contact support for more information.',
        priority: 'HIGH',
        channels: channels('IN_APP', 'EMAIL'),
        referenceType: 'company_cancellation_request',
        referenceId: id,
        email: {
          subject: 'Your request to cancel Perks & More was not approved',
          html: `<p>Hello,</p><p>We could not approve the cancellation request for ${esc(pending.company.name)}${reviewNote ? `: ${esc(reviewNote)}` : '.'} Your account stays active.</p>`,
        },
      })
    }

    return NextResponse.json({ success: true, data: updated, emailWarnings: collectEmailWarnings(outcome) })
  } catch (cause) {
    console.error('Review company cancellation request error:', cause)
    return error(500, 'INTERNAL', 'Unable to review cancellation request')
  }
}
