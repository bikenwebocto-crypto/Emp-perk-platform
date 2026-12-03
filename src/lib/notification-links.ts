export type NotificationRole = 'admin' | 'merchant' | 'company' | 'employee'

export interface NotificationLinkInput {
  type?: string | null
  referenceType: string | null
  referenceId: string | null
  /** Set by the admin API when referenceId is not itself the company id. */
  companyId?: string | null
}

/** Derive the dashboard role from a notifications API URL or a page path. */
export function getNotificationRole(urlOrPath: string): NotificationRole {
  if (urlOrPath.includes('/admin')) return 'admin'
  if (urlOrPath.includes('/merchant')) return 'merchant'
  if (urlOrPath.includes('/company')) return 'company'
  return 'employee'
}

const enc = encodeURIComponent

/**
 * Where a notification should take the user (the page where they can act on it).
 * Returns null when there is nowhere sensible to go.
 */
export function getNotificationHref(role: NotificationRole, n: NotificationLinkInput): string | null {
  const ref = n.referenceType?.toLowerCase().replace(/-/g, '_') ?? null
  const id = n.referenceId

  switch (role) {
    case 'admin':
      switch (ref) {
        case 'merchant':
          return id ? `/admin/merchants/${enc(id)}` : '/admin/merchants'
        case 'company':
          return id ? `/admin/companies/${enc(id)}` : '/admin/companies'
        case 'company_billing':
          return id ? `/admin/billing/${enc(id)}` : '/admin/billing'
        case 'company_cancellation_request':
          // referenceId is the request id, not the company id.
          return n.companyId ? `/admin/companies/${enc(n.companyId)}` : '/admin/companies'
        case 'complaint':
        case 'application_ticket':
        case 'offer_ticket':
          return id ? `/admin/complaints/${enc(id)}` : '/admin/complaints'
        case 'lead':
          return id ? `/admin/leads/${enc(id)}` : '/admin/leads'
        case 'demo_booking':
          return '/admin/demo-bookings'
        case 'employee':
          return '/admin/employees'
        case 'merchant_offer':
        case 'offer':
        case 'offer_replacement':
        case 'issue':
        case 'merchant_deactivation_request':
        case 'merchant_branch':
          return '/admin/action-queue'
        default:
          return null
      }
    case 'merchant':
      switch (ref) {
        case 'merchant_offer':
        case 'offer':
          return id ? `/merchant/offers/${enc(id)}` : '/merchant/offers'
        case 'offer_replacement':
          return '/merchant/offers'
        case 'merchant_branch':
          return id ? `/merchant/branches/${enc(id)}` : '/merchant/branches'
        case 'merchant':
        case 'merchant_scheduled_email':
          return '/merchant/profile'
        case 'merchant_deactivation_request':
          return '/merchant/settings'
        case 'complaint':
        case 'application_ticket':
        case 'offer_ticket':
          return id ? `/merchant/complaints/${enc(id)}` : '/merchant/complaints'
        case 'issue':
          return '/merchant/issues'
        case 'redemption':
          return '/merchant/redemptions'
        default:
          return null
      }
    case 'company':
      switch (ref) {
        case 'company_billing':
        case 'launch_pack':
        case 'billing_reminder':
          return '/company/billing'
        case 'company':
          return '/company/details'
        case 'company_cancellation_request':
          return '/company/settings'
        case 'complaint':
          return id ? `/company/complaints/${enc(id)}` : '/company/complaints'
        case 'employee':
          return '/company/employees'
        default:
          return null
      }
    case 'employee':
      switch (ref) {
        case 'complaint':
        case 'application_ticket':
        case 'offer_ticket':
          return id ? `/employee/complaints/${enc(id)}` : '/employee/complaints'
        case 'saved_offer':
          return '/employee/saved'
        case 'offer':
        case 'merchant_offer':
          return '/employee/offers'
        case 'redemption':
          return '/employee/redemptions'
        default:
          return null
      }
  }
}
