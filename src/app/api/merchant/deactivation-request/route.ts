import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getCurrentUser } from '@/lib/supabase/server'
import { getMerchantFromSession } from '@/lib/merchant-session'
import { createAuditLog, fromCurrentUser } from '@/services/audit-log.service'
import { channels, collectEmailWarnings, publishBusinessNotification, publishBusinessToAdmins } from '@/services/business-notification.service'
import { merchantEmailBase } from '@/lib/merchant-emails'
import { notifyTeam } from '@/lib/internal-notifications'
import { addWorkingDays, i08MerchantLeaving } from '@/emails/templates/internal'
import * as mail from '@/emails/templates/merchant'

const error = (status: number, code: string, message: string) =>
  NextResponse.json({ success: false, error: { code, message } }, { status })

export async function GET() {
  const user = await getCurrentUser()
  if (!user || user.userType !== 'merchant') return error(401, 'UNAUTHORIZED', 'Unauthorized')
  const merchant = await getMerchantFromSession()
  if (!merchant) return error(404, 'NOT_FOUND', 'Merchant not found')
  const request = await prisma.merchantDeactivationRequest.findFirst({
    where: { merchantId: merchant.id }, orderBy: { createdAt: 'desc' },
  })
  return NextResponse.json({ success: true, data: request })
}

export async function POST(request: NextRequest) {
  try {
    const user = await getCurrentUser()
    if (!user || user.userType !== 'merchant') return error(401, 'UNAUTHORIZED', 'Unauthorized')
    const merchant = await getMerchantFromSession()
    if (!merchant) return error(404, 'NOT_FOUND', 'Merchant not found')
    if (merchant.status !== 'ACTIVE' && merchant.status !== 'PAUSED') {
      return error(409, 'INVALID_STATE', 'Only an active or paused merchant can request deactivation')
    }
    const body = await request.json().catch(() => ({}))
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 2000) : null
    const existing = await prisma.merchantDeactivationRequest.findFirst({
      where: { merchantId: merchant.id, status: 'PENDING' }, select: { id: true },
    })
    if (existing) return error(409, 'REQUEST_PENDING', 'A deactivation request is already awaiting review')

    let queueItemId: string | null = null
    const deactivation = await prisma.$transaction(async (tx) => {
      const created = await tx.merchantDeactivationRequest.create({ data: { merchantId: merchant.id, reason } })
      await createAuditLog(fromCurrentUser(user, 'MERCHANT_DEACTIVATION_REQUESTED', 'merchant_deactivation_request', created.id, {
        changes: { merchantId: merchant.id, reason },
      }), tx)
      const queueItem = await tx.actionQueueItem.create({
        data: {
          type: 'MERCHANT_DEACTIVATION',
          title: `Deactivation request: ${merchant.businessName}`.slice(0, 255),
          description: reason ? `Reason: ${reason}` : 'The merchant asked to leave Perks & More.',
          referenceId: created.id, referenceType: 'merchant_deactivation_request',
          merchantId: merchant.id, status: 'PENDING', priority: 4,
          metadata: { queueType: 'MERCHANT_DEACTIVATION', reason },
        },
      })
      queueItemId = queueItem.id
      return created
    })

    const base = await merchantEmailBase(merchant.id)
    const now = new Date()
    // 3 working days, as M-21 and I-08 promise.
    const removalDate = addWorkingDays(now, 3)
    const emailWarnings = collectEmailWarnings(await publishBusinessNotification({
      type: 'SYSTEM', title: 'We received your deactivation request',
      message: 'Your request to leave Perks & More is awaiting review.', priority: 'HIGH',
      recipients: [{ role: 'merchant', id: merchant.id }], channels: channels('IN_APP', 'EMAIL'),
      referenceType: 'merchant_deactivation_request', referenceId: deactivation.id,
      email: mail.m21LeaveRequestReceived({ ...base, requestDate: now, removalDate }),
    }))
    // I-08: bell + team inbox email.
    await notifyTeam({
      email: i08MerchantLeaving({
        itemId: queueItemId, merchantId: merchant.id, businessName: base.businessName, requestDate: now,
        loggedBy: `${base.businessName} (in the app)`, removalDate,
      }),
      title: `Merchant deactivation requested: ${base.businessName}`,
      message: 'Review this request before merchant access is disabled.', priority: 'HIGH',
      channels: ['IN_APP'], referenceType: 'merchant_deactivation_request', referenceId: deactivation.id,
      metadata: { merchantId: merchant.id, reason, emailId: 'I-08' },
    })
    return NextResponse.json({ success: true, data: deactivation, message: 'Deactivation request submitted', emailWarnings }, { status: 201 })
  } catch (cause) {
    console.error('Merchant deactivation request error:', cause)
    return error(500, 'INTERNAL', 'Unable to submit deactivation request')
  }
}
