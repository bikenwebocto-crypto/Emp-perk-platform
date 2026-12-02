import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getCurrentUser } from '@/lib/supabase/server'
import { isEvergreenOffer } from '@/lib/offers/evergreen'
import { createAuditLog } from '@/services/audit-log.service'
import { merchantEmailBase } from '@/lib/merchant-emails'
import { notifyMerchantHidden } from '@/lib/internal-notifications'
import * as mail from '@/emails/templates/merchant'
import { channels, collectEmailWarnings, publishBusinessNotification } from '@/services/business-notification.service'

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string; offerId: string }> }) {
  const user = await getCurrentUser()
  if (!user || user.userType !== 'admin') return NextResponse.json({ error: { message: 'Unauthorized' } }, { status: 401 })
  const { id, offerId } = await params
  const body = await request.json().catch(() => ({}))
  const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
  if (!reason) return NextResponse.json({ error: { message: 'Revocation reason is required' } }, { status: 400 })
  try {
    const offer = await prisma.merchantOffer.findFirst({ where: { id: offerId, merchantId: id, deletedAt: null } })
    if (!offer) return NextResponse.json({ error: { message: 'Offer not found' } }, { status: 404 })
    if (offer.status !== 'LIVE') {
      return NextResponse.json({ error: { message: 'Only live offers can be revoked.' } }, { status: 400 })
    }
    const now = new Date()
    const changed = await prisma.$transaction(async (tx) => {
      const result = await tx.merchantOffer.updateMany({ where: { id: offerId, merchantId: id, status: 'LIVE', deletedAt: null }, data: { status: 'ARCHIVED', reviewedAt: now } })
      if (!result.count) return false
      await tx.offerReview.upsert({ where: { offerId }, create: { offerId, reviewNotes: reason }, update: { reviewNotes: reason } })
      // Audit-log adminId references AdminUser.id, not the Supabase auth user id.
      await createAuditLog({ actorType: 'admin', actorId: user.profileId, merchantId: id, action: 'OFFER_REVOKED', entityType: 'MERCHANT_OFFER', entityId: offerId, metadata: { title: offer.title, reason, previousStatus: offer.status } }, tx)
      return true
    })
    if (!changed) return NextResponse.json({ error: { message: 'Offer is no longer live.' } }, { status: 409 })
    // I-13: if that was the live evergreen, the merchant is now hidden from the app.
    if (isEvergreenOffer(offer)) {
      await notifyMerchantHidden({ merchantId: id, reason: 'The live evergreen offer was removed by the team', onlyIfNoLiveEvergreen: true })
    }
    try {
    const outcome = await publishBusinessNotification({
      type: 'OFFER_EXPIRED', title: `Offer revoked: ${offer.title}`,
      message: `Your offer has been revoked. Reason: ${reason}`,
      priority: 'HIGH', recipients: [{ role: 'merchant', id }], channels: channels('IN_APP', 'PUSH', 'EMAIL'),
      referenceType: 'merchant_offer', referenceId: offerId, metadata: { reason },
      actionUrl: `/merchant/offers/${offerId}`, actionLabel: 'View offer',
      email: mail.m13OfferRemoved({ ...(await merchantEmailBase(id)), offerId, offerTitle: offer.title, reason, date: now, wasEvergreen: isEvergreenOffer(offer) }),
    })
    return NextResponse.json({ success: true, emailWarnings: collectEmailWarnings(outcome) })
    } catch (error) {
      console.error('Offer revoked but merchant notification failed:', error)
      return NextResponse.json({ success: true, emailWarnings: ['The offer was revoked, but the merchant notification could not be sent.'] })
    }
  } catch (error) {
    console.error('Admin offer revoke error:', error)
    return NextResponse.json({ error: { message: 'Failed to revoke offer' } }, { status: 500 })
  }
}
