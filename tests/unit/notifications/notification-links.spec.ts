import { describe, expect, it } from 'vitest'
import { getNotificationHref } from '@/lib/notification-links'

describe('getNotificationHref', () => {
  const cancellation = { referenceType: 'company_cancellation_request', referenceId: 'request-1' }

  it('opens the company, not the request id, for a cancellation request', () => {
    expect(getNotificationHref('admin', { ...cancellation, companyId: 'company-1' })).toBe('/admin/companies/company-1')
  })

  it('falls back to the company list when the request has no company', () => {
    expect(getNotificationHref('admin', cancellation)).toBe('/admin/companies')
  })

  it.each(['complaint', 'application_ticket', 'offer_ticket'])('opens the employee complaint for %s', (referenceType) => {
    expect(getNotificationHref('employee', { referenceType, referenceId: 'c1' })).toBe('/employee/complaints/c1')
  })
})
