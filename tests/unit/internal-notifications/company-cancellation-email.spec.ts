import { describe, expect, it } from 'vitest'

process.env.NEXT_PUBLIC_APP_URL = 'https://portal.example.com'

import { companyCancellationToReview } from '@/emails/templates/internal'

describe('companyCancellationToReview', () => {
  const mail = companyCancellationToReview({
    companyId: 'c1',
    companyName: 'Acme <Ltd>',
    requestDate: new Date('2026-03-10T09:30:00Z'),
    requestedBy: 'Jane Doe',
    reason: 'Budget <script>',
  })

  it('names the company and links to the admin company page', () => {
    expect(mail.subject).toBe('Company cancellation to review: Acme <Ltd>')
    expect(mail.html).toContain('https://portal.example.com/admin/companies/c1')
  })

  it('states nothing changes until decided and escapes user text', () => {
    expect(mail.html).toContain('Nothing changes until you decide')
    expect(mail.html).not.toContain('<script>')
    expect(mail.html).not.toContain('Acme <Ltd>')
  })
})
