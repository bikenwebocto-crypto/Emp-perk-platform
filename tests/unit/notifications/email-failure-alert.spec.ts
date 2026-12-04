import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  account: { findMany: vi.fn() },
  companyAdmin: { findMany: vi.fn() },
  adminUser: { findMany: vi.fn() },
}))
const notifications = vi.hoisted(() => ({ adminRecipients: vi.fn(), publish: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: db }))
vi.mock('@/services/notification.service', () => ({ NotificationService: notifications }))
vi.mock('@/lib/internal-notifications', () => ({ teamInboxRecipients: () => ['team@example.com'] }))

import { alertEmailFailure } from '@/lib/email/failure-alert'

const send = vi.fn()
const sentTo = () => send.mock.calls.map(([m]) => m.to)

beforeEach(() => {
  vi.clearAllMocks()
  db.account.findMany.mockResolvedValue([{ companyAdmins: [], employees: [{ companyId: 'c1' }], merchants: [] }])
  db.companyAdmin.findMany.mockResolvedValue([{ id: 'ca1', account: { email: 'boss@acme.com' } }])
  notifications.adminRecipients.mockResolvedValue([{ role: 'admin', id: 'a1' }])
  notifications.publish.mockResolvedValue([])
})

describe('alertEmailFailure', () => {
  it('alerts the team and the company admins, hiding the provider error from the latter', async () => {
    await alertEmailFailure({ to: ['emp@acme.com'], subject: 'Invite', reason: 'ECONNREFUSED' }, send)

    expect(sentTo()).toEqual(['team@example.com', 'boss@acme.com'])
    expect(send.mock.calls[0][0].html).toContain('ECONNREFUSED')
    expect(send.mock.calls[1][0].html).not.toContain('ECONNREFUSED')
    expect(notifications.publish.mock.calls[0][0]).toMatchObject({
      channels: ['IN_APP'],
      recipients: [{ role: 'admin', id: 'a1' }, { role: 'company_admin', id: 'ca1' }],
    })
  })

  it('does not email the address that failed', async () => {
    await alertEmailFailure({ to: ['Boss@acme.com'], subject: 'Welcome', reason: 'x' }, send)
    expect(sentTo()).toEqual(['team@example.com'])
  })

  it('reports the same address and subject only once', async () => {
    const failure = { to: ['emp@acme.com'], subject: 'Reminder', reason: 'x' }
    await alertEmailFailure(failure, send)
    await alertEmailFailure(failure, send)
    expect(notifications.publish).toHaveBeenCalledTimes(1)
  })

  it('still emails the team when lookups and the bell fail, and never throws', async () => {
    db.account.findMany.mockRejectedValue(new Error('db down'))
    notifications.publish.mockRejectedValue(new Error('db down'))
    send.mockRejectedValueOnce(new Error('smtp down'))

    await expect(alertEmailFailure({ to: ['a@b.com'], subject: 'Down', reason: 'x' }, send)).resolves.toBeUndefined()
    expect(sentTo()).toEqual(['team@example.com'])
  })
})
