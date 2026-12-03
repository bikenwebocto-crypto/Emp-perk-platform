import { describe, expect, it } from 'vitest'
import { canCompanyAdminCallAdminApi } from '@/lib/access/account-access'

describe('Company Admin access to /api/admin', () => {
  it('allows only the bulk employee endpoints', () => {
    expect(canCompanyAdminCallAdminApi('COMPANY_ADMIN', '/api/admin/employees/bulk')).toBe(true)
    expect(canCompanyAdminCallAdminApi('COMPANY_ADMIN', '/api/admin/employees/bulk/validate')).toBe(true)
    expect(canCompanyAdminCallAdminApi('COMPANY_ADMIN', '/api/admin/employees')).toBe(false)
    expect(canCompanyAdminCallAdminApi('COMPANY_ADMIN', '/api/admin/employees/bulk/other')).toBe(false)
    expect(canCompanyAdminCallAdminApi('COMPANY_ADMIN', '/api/admin/companies')).toBe(false)
  })

  it('keeps other roles out', () => {
    for (const role of ['MERCHANT', 'EMPLOYEE', null, undefined]) {
      expect(canCompanyAdminCallAdminApi(role, '/api/admin/employees/bulk')).toBe(false)
    }
  })
})
