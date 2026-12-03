import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/email/email', () => ({ emailService: { sendEmail: vi.fn() } }))
vi.mock('@/services/audit-log.service', () => ({ createAuditLog: vi.fn() }))

import { emailService } from '@/lib/email/email'
import { createAuditLog } from '@/services/audit-log.service'
import { verifyInviteToken } from '@/lib/auth/invite-token'
import { sendEmployeeWelcome } from '@/services/employee-invitation.service'

const params = {
  employeeId: '11111111-1111-1111-1111-111111111111',
  email: 'jane@example.com',
  firstName: 'Jane',
  companyName: 'Acme',
  actorType: 'admin' as const,
}

describe('sendEmployeeWelcome', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    process.env.INVITE_TOKEN_SECRET = 'test-secret'
    process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.com'
    vi.mocked(emailService.sendEmail).mockResolvedValue({ success: true } as never)
  })

  it('sends one email with a 72h employee set-password link', async () => {
    expect(await sendEmployeeWelcome(params)).toEqual({ success: true })

    expect(emailService.sendEmail).toHaveBeenCalledTimes(1)
    const { html } = vi.mocked(emailService.sendEmail).mock.calls[0]![0] as { html: string }
    const token = decodeURIComponent(html.match(/auth\/invite\?t=([^"&<]+)/)![1]!)
    const payload = verifyInviteToken(token)!
    expect(payload).toMatchObject({ kind: 'employee', adminId: params.employeeId, email: params.email })
    expect(payload.exp - Math.floor(Date.now() / 1000)).toBeGreaterThan(71 * 3600)
  })

  it('reports a failed send without throwing, even if the audit log fails', async () => {
    vi.mocked(emailService.sendEmail).mockResolvedValue({ success: false, error: 'rejected' } as never)
    vi.mocked(createAuditLog).mockRejectedValue(new Error('db down'))

    expect(await sendEmployeeWelcome(params)).toEqual({ success: false, error: 'rejected' })
  })
})
