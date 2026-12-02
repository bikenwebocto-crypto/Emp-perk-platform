import { prisma } from '@/lib/prisma'
import { emailService } from '@/lib/email/email'
import { i03EvergreenToApprove, i04FlashToApprove, i05ReplacementToApprove, i13MerchantHidden, type InternalEmail } from '@/emails/templates/internal'
import { isEvergreenOffer } from '@/lib/offers/evergreen'
import type { NotificationType } from '@/types/notification'
import {
  channels as buildChannels,
  emailWarningFor,
  publishBusinessToAdmins,
  type EmailOutcome,
} from '@/services/business-notification.service'
import type { PublishNotificationOptions } from '@/services/notification.service'

/**
 * Perks & More team inbox for internal notifications (spec I-xx).
 * TEAM_NOTIFICATION_EMAIL may hold several comma-separated addresses.
 */
export function teamInboxRecipients(): string[] {
  return (process.env.TEAM_NOTIFICATION_EMAIL ?? '')
    .split(',')
    .map((address) => address.trim())
    .filter(Boolean)
}

export interface NotifyTeamOptions {
  /** Notification type for the bell. Default: SYSTEM. */
  type?: NotificationType
  /** Spec email (I-xx). Sent once to the team inbox. */
  email: InternalEmail
  title: string
  message: string
  priority?: PublishNotificationOptions['priority']
  /** Non-email channels for the Super Admin bell. Default: IN_APP. */
  channels?: Array<'IN_APP' | 'PUSH'>
  referenceType: string
  referenceId: string
  metadata?: Record<string, unknown>
}

/**
 * Internal team notification: Super Admin bell + Action Queue as before, plus
 * the spec email to the team inbox.
 *
 * - TEAM_NOTIFICATION_EMAIL set: one email to the inbox.
 * - Not set: falls back to emailing every active admin account, and logs a
 *   warning, so the notification is never silently dropped.
 *
 * Never throws: a notification failure must not fail the business action.
 */
export async function notifyTeam(options: NotifyTeamOptions): Promise<EmailOutcome> {
  const inbox = teamInboxRecipients()
  const bell = options.channels?.length ? options.channels : (['IN_APP'] as const)

  try {
    if (!inbox.length) {
      console.warn('[InternalNotifications] TEAM_NOTIFICATION_EMAIL is not set; emailing active admins instead')
      return await publishBusinessToAdmins({
        type: options.type ?? 'SYSTEM',
        title: options.title,
        message: options.message,
        priority: options.priority ?? 'NORMAL',
        channels: buildChannels(...bell, 'EMAIL'),
        referenceType: options.referenceType,
        referenceId: options.referenceId,
        metadata: options.metadata,
        email: options.email,
      })
    }

    await publishBusinessToAdmins({
      type: options.type ?? 'SYSTEM',
      title: options.title,
      message: options.message,
      priority: options.priority ?? 'NORMAL',
      channels: buildChannels(...bell),
      referenceType: options.referenceType,
      referenceId: options.referenceId,
      metadata: options.metadata,
    })

    const result = await emailService.sendEmail({
      to: inbox,
      subject: options.email.subject,
      html: options.email.html,
    })
    const summary = {
      requested: true,
      attempted: inbox.length,
      sent: result.success ? inbox.length : 0,
      failed: result.success
        ? []
        : inbox.map((address) => ({
            role: 'admin' as const,
            recipientId: address,
            email: address,
            reason: result.error ?? 'Email provider rejected the message',
          })),
      noRecipients: false,
    }
    if (!result.success) {
      console.error('[InternalNotifications] Team email not delivered', { subject: options.email.subject, reason: result.error })
    }
    return { summary, warning: emailWarningFor(summary, options.title) }
  } catch (error) {
    console.error('[InternalNotifications] notifyTeam failed', {
      title: options.title,
      referenceType: options.referenceType,
      referenceId: options.referenceId,
      reason: error instanceof Error ? error.message : String(error),
    })
    return { summary: null, warning: emailWarningFor(null, options.title) }
  }
}

/**
 * Newest pending Action Queue item of a type for a merchant, so the email
 * button opens that item. Null when none is found (the button then opens the
 * queue).
 */
export async function findQueueItemId(
  merchantId: string,
  type: 'FIRST_OFFER_APPROVAL' | 'OFFER_REPLACEMENT' | 'PROFILE_EDIT_REQUEST',
): Promise<string | null> {
  try {
    const item = await prisma.actionQueueItem.findFirst({
      where: { merchantId, type, status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    })
    return item?.id ?? null
  } catch (error) {
    console.error('[InternalNotifications] Queue item lookup failed', error)
    return null
  }
}

/**
 * I-03 (evergreen) or I-04 (flash): a merchant offer passed the automatic
 * checks and is waiting for approval. Regular offers (neither evergreen nor
 * flash) have no spec email, so they only get the bell notification.
 * Replacements are handled by notifyReplacementToApprove (I-05).
 */
export async function notifyOfferToApprove(offerId: string): Promise<EmailOutcome | null> {
  try {
    const offer = await prisma.merchantOffer.findUnique({
      where: { id: offerId },
      select: {
        title: true, isFlash: true, isForever: true, startDate: true, endDate: true, merchantId: true,
        merchant: { select: { businessName: true } },
      },
    })
    if (!offer) return null
    const businessName = offer.merchant?.businessName ?? 'A merchant'
    const itemId = await findQueueItemId(offer.merchantId, 'FIRST_OFFER_APPROVAL')
    const base = {
      title: `Offer submitted for approval: ${offer.title}`,
      message: `${businessName} submitted an offer that is waiting for review.`,
      priority: 'HIGH' as const,
      channels: ['IN_APP', 'PUSH'] as Array<'IN_APP' | 'PUSH'>,
      referenceType: 'merchant_offer',
      referenceId: offerId,
      metadata: { merchantId: offer.merchantId },
    }
    if (offer.isFlash && offer.endDate) {
      return await notifyTeam({
        ...base,
        email: i04FlashToApprove({ itemId, businessName, offerTitle: offer.title, startDate: offer.startDate, endDate: offer.endDate }),
        metadata: { ...base.metadata, emailId: 'I-04' },
      })
    }
    if (isEvergreenOffer(offer)) {
      return await notifyTeam({
        ...base,
        email: i03EvergreenToApprove({ itemId, businessName, offerTitle: offer.title, submittedAt: new Date() }),
        metadata: { ...base.metadata, emailId: 'I-03' },
      })
    }
    return await publishBusinessToAdmins({
      type: 'SYSTEM', title: base.title, message: base.message, priority: base.priority,
      channels: buildChannels(...base.channels), referenceType: base.referenceType,
      referenceId: base.referenceId, metadata: base.metadata,
    })
  } catch (error) {
    console.error('[InternalNotifications] notifyOfferToApprove failed', { offerId, error })
    return null
  }
}

/** I-05: a replacement offer passed the checks and is waiting for approval. */
export async function notifyReplacementToApprove(params: {
  merchantId: string
  newOfferId: string
  currentOfferId: string
}): Promise<EmailOutcome | null> {
  try {
    const [merchant, newOffer, oldOffer] = await Promise.all([
      prisma.merchant.findUnique({ where: { id: params.merchantId }, select: { businessName: true } }),
      prisma.merchantOffer.findUnique({ where: { id: params.newOfferId }, select: { title: true } }),
      prisma.merchantOffer.findUnique({ where: { id: params.currentOfferId }, select: { title: true } }),
    ])
    const businessName = merchant?.businessName ?? 'A merchant'
    const itemId = await findQueueItemId(params.merchantId, 'OFFER_REPLACEMENT')
    return await notifyTeam({
      type: 'OFFER_REPLACEMENT_ADMIN_PENDING',
      email: i05ReplacementToApprove({
        itemId, businessName,
        oldOfferTitle: oldOffer?.title ?? 'the current offer',
        newOfferTitle: newOffer?.title ?? 'a new offer',
      }),
      title: 'New offer replacement awaiting review',
      message: `${businessName} has submitted a replacement offer. Open the action queue to review.`,
      priority: 'HIGH',
      channels: ['IN_APP', 'PUSH'],
      referenceType: 'offer_replacement',
      referenceId: params.newOfferId,
      metadata: { merchantId: params.merchantId, emailId: 'I-05' },
    })
  } catch (error) {
    console.error('[InternalNotifications] notifyReplacementToApprove failed', { ...params, error })
    return null
  }
}

/**
 * I-13: the merchant is hidden from the employee app. Pass
 * `onlyIfNoLiveEvergreen` when the trigger was an offer removal, so the team
 * is only told when no other evergreen keeps the merchant visible.
 */
export async function notifyMerchantHidden(params: {
  merchantId: string
  reason: string
  onlyIfNoLiveEvergreen?: boolean
}): Promise<EmailOutcome | null> {
  try {
    if (params.onlyIfNoLiveEvergreen) {
      const live = await prisma.merchantOffer.findMany({
        where: { merchantId: params.merchantId, status: 'LIVE', deletedAt: null },
        select: { isForever: true, isFlash: true, startDate: true, endDate: true },
      })
      if (live.some((offer) => isEvergreenOffer(offer))) return null
    }
    const merchant = await prisma.merchant.findUnique({
      where: { id: params.merchantId },
      select: { businessName: true },
    })
    const businessName = merchant?.businessName ?? 'A merchant'
    return await notifyTeam({
      email: i13MerchantHidden({ merchantId: params.merchantId, businessName, hiddenAt: new Date(), reason: params.reason }),
      title: `${businessName} is no longer in the app`,
      message: `Reason: ${params.reason}`,
      priority: 'HIGH',
      channels: ['IN_APP'],
      referenceType: 'merchant',
      referenceId: params.merchantId,
      metadata: { merchantId: params.merchantId, emailId: 'I-13' },
    })
  } catch (error) {
    console.error('[InternalNotifications] notifyMerchantHidden failed', { ...params, error })
    return null
  }
}
