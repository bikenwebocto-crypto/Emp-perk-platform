import { getAppUrl } from '@/lib/app-url'
import { SIGN_OFF, button, escapeHtmlContent as e, p, renderLayout } from '@/emails/renderer'

// Internal team notifications from spec "04 Email flows" (I-xx). Sent to the
// Perks & More team inbox (see src/lib/internal-notifications.ts), never to
// merchants or companies. Wording, subjects and button links follow the Figma
// frames. Each function returns { subject, html }.

export interface InternalEmail {
  subject: string
  html: string
}

const AUDIENCE = 'You are receiving this because you have a Perks & More platform admin account.'
const TZ = 'Europe/Nicosia'
const date = (d: Date) => d.toLocaleDateString('en-GB', { timeZone: TZ, day: 'numeric', month: 'long', year: 'numeric' })
const time = (d: Date) => d.toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' })
const url = (path: string) => `${getAppUrl()}${path}`

/** Add working days (Mon to Fri) to a date. */
export function addWorkingDays(from: Date, days: number): Date {
  const result = new Date(from)
  let left = days
  while (left > 0) {
    result.setDate(result.getDate() + 1)
    const day = result.getDay()
    if (day !== 0 && day !== 6) left--
  }
  return result
}

/** Admin screens the buttons open (paths from the Figma "Target screen" notes). */
export const ADMIN_PATHS = {
  merchant: (merchantId: string) => `/admin/merchants/${encodeURIComponent(merchantId)}`,
  merchantOffers: (merchantId: string) => `/admin/merchants/${encodeURIComponent(merchantId)}?tab=offers`,
  company: (companyId: string) => `/admin/companies/${encodeURIComponent(companyId)}`,
  /** A single queue item, or the whole queue when the item id is unknown. */
  queueItem: (itemId?: string | null) =>
    itemId ? `/admin/action-queue/${encodeURIComponent(itemId)}` : '/admin/action-queue',
} as const

function build(
  subject: string,
  preheader: string,
  body: string,
  label: string,
  href: string,
  greeting = 'Hello,',
): InternalEmail {
  return {
    subject,
    html: renderLayout(p(e(greeting)) + body + button(label, url(href)) + SIGN_OFF, {
      preheader,
      audienceNote: AUDIENCE,
      headerLabel: 'Team notification',
    }),
  }
}

// I-01 New merchant sign-up
export function i01NewMerchantSignUp(d: {
  merchantId: string
  businessName: string
  category?: string | null
  city?: string | null
  signedUpAt: Date
}) {
  const where = [d.category, d.city].filter(Boolean).join(', ')
  return build(
    `New merchant sign-up: ${d.businessName}`,
    `${d.businessName} signed up on the website.`,
    p(
      `${e(d.businessName)}${where ? ` (${e(where)})` : ''} signed up on ${e(date(d.signedUpAt))} at ${e(time(d.signedUpAt))} and has been sent the Welcome email. ` +
        'For information only: there is no account approval. The merchant goes live once you approve their evergreen offer (I-03).',
    ),
    'Open merchant',
    ADMIN_PATHS.merchant(d.merchantId),
  )
}

// I-03 Evergreen to approve
export function i03EvergreenToApprove(d: {
  itemId?: string | null
  businessName: string
  offerTitle: string
  submittedAt: Date
  /** Set for a branch evergreen offer. */
  branchNames?: string | null
}) {
  const tail = d.branchNames
    ? `Branch evergreen: ${e(d.branchNames)} go live when you approve it.`
    : 'First evergreen: the merchant is not live until you approve it.'
  return build(
    `Evergreen offer to approve: ${d.businessName}`,
    `${d.businessName} submitted an evergreen offer.`,
    p(`${e(d.businessName)} submitted the evergreen offer ${e(d.offerTitle)} on ${e(date(d.submittedAt))}. ${tail}`),
    'Review offer',
    ADMIN_PATHS.queueItem(d.itemId),
  )
}

// I-04 Flash to approve
export function i04FlashToApprove(d: {
  itemId?: string | null
  businessName: string
  offerTitle: string
  startDate: Date
  endDate: Date
  now?: Date
}) {
  const now = d.now ?? new Date()
  const daysToStart = Math.max(0, Math.ceil((d.startDate.getTime() - now.getTime()) / 86_400_000))
  return build(
    `Flash offer to approve: ${d.businessName}`,
    `${d.businessName} submitted a flash offer.`,
    p(`${e(d.offerTitle)}, ${e(date(d.startDate))} to ${e(date(d.endDate))}. Starts in ${daysToStart} ${daysToStart === 1 ? 'day' : 'days'}.`),
    'Review offer',
    ADMIN_PATHS.queueItem(d.itemId),
  )
}

// I-05 Replacement to approve
export function i05ReplacementToApprove(d: {
  itemId?: string | null
  businessName: string
  oldOfferTitle: string
  newOfferTitle: string
}) {
  return build(
    `Replacement to approve: ${d.businessName}`,
    `${d.businessName} wants to replace an offer.`,
    p(`${e(d.businessName)} wants to replace ${e(d.oldOfferTitle)} with ${e(d.newOfferTitle)}. The current offer stays live until you decide.`),
    'Review replacement',
    ADMIN_PATHS.queueItem(d.itemId),
  )
}

// I-06 Profile change to review
export function i06ProfileChangeToReview(d: { itemId?: string | null; businessName: string; changedFields: string }) {
  return build(
    `Profile change to review: ${d.businessName}`,
    `${d.businessName} asked for a profile change.`,
    p(`Requested change to ${e(d.changedFields)}. The current profile stays live until you decide.`),
    'Review change',
    ADMIN_PATHS.queueItem(d.itemId),
  )
}

// I-08 Merchant leaving
export function i08MerchantLeaving(d: {
  merchantId: string
  businessName: string
  requestDate: Date
  /** Who logged the request: a team member, or the merchant when they asked in the app. */
  loggedBy: string
  removalDate: Date
  /** Action Queue item to review, when the merchant asked in the app. */
  itemId?: string | null
}) {
  return build(
    `Merchant leaving: ${d.businessName}, removal on ${date(d.removalDate)}`,
    `${d.businessName} asked to leave Perks & More.`,
    p(
      `Request received ${e(date(d.requestDate))}, logged by ${e(d.loggedBy)}. Removal is due by ${e(date(d.removalDate))}, ` +
        'within 3 working days of the request. A reminder is sent on that day if it has not been confirmed.',
    ),
    'Open removal',
    d.itemId ? ADMIN_PATHS.queueItem(d.itemId) : ADMIN_PATHS.merchant(d.merchantId),
  )
}

// Company cancellation to review (no spec I-xx id yet; mirrors I-08 for merchants)
export function companyCancellationToReview(d: {
  companyId: string
  companyName: string
  requestDate: Date
  requestedBy: string
  reason: string
}) {
  return build(
    `Company cancellation to review: ${d.companyName}`,
    `${d.companyName} asked to cancel.`,
    p(
      `${e(d.companyName)} asked to cancel on ${e(date(d.requestDate))}, requested by ${e(d.requestedBy)}. ` +
        'Nothing changes until you decide: the company stays active and employees keep access.',
    ) + p(`Reason: ${e(d.reason)}`),
    'Review request',
    ADMIN_PATHS.company(d.companyId),
  )
}

// I-12 Onboarding stalled
export function i12OnboardingStalled(d: {
  kind: 'merchant' | 'company'
  recordId: string
  /** Business or company name. */
  name: string
  /** What has not happened, e.g. "set a password" or "submitted an evergreen offer". */
  stepMissing: string
  since: Date
}) {
  return build(
    `Onboarding stalled: ${d.name}`,
    `${d.name} has not ${d.stepMissing}.`,
    p(`${e(d.name)} has not ${e(d.stepMissing)} since ${e(date(d.since))}. Resend the link or contact them.`),
    'Open record',
    d.kind === 'merchant' ? ADMIN_PATHS.merchant(d.recordId) : ADMIN_PATHS.company(d.recordId),
  )
}

// I-13 Merchant hidden
export function i13MerchantHidden(d: { merchantId: string; businessName: string; hiddenAt: Date; reason: string }) {
  return build(
    `${d.businessName} is no longer in the app`,
    `${d.businessName} is hidden from the employee app.`,
    p(`${e(d.businessName)} is hidden from the employee app.`) +
      p(`Hidden since ${e(date(d.hiddenAt))}. Reason: ${e(d.reason)}.`),
    'Open merchant',
    ADMIN_PATHS.merchant(d.merchantId),
    'Hello team,',
  )
}

// I-16 Flash ended early
export function i16FlashEndedEarly(d: {
  merchantId: string
  businessName: string
  offerTitle: string
  endedAt: Date
  endDate: Date
}) {
  return build(
    `Flash offer ended early: ${d.businessName}`,
    `${d.businessName} ended a flash offer early.`,
    p(
      `${e(d.businessName)} ended the flash offer ${e(d.offerTitle)} on ${e(date(d.endedAt))} at ${e(time(d.endedAt))}, ` +
        `before its end date ${e(date(d.endDate))}. For information only.`,
    ),
    'Open offer',
    ADMIN_PATHS.merchantOffers(d.merchantId),
  )
}
