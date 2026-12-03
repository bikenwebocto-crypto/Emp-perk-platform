import { getAppUrl } from '@/lib/app-url'
import { emailService } from '@/lib/email/email'
import { createInviteToken } from '@/lib/auth/invite-token'
import { createAuditLog, type AuditLogInput } from '@/services/audit-log.service'
import { employeeWelcomeSetPassword } from '@/emails/templates/employee'

export const EMPLOYEE_INVITE_SENT_ACTION = 'EMPLOYEE_INVITE_SENT'
export const EMPLOYEE_INVITE_FAILED_ACTION = 'EMPLOYEE_INVITE_FAILED'

/**
 * Send the employee's single Welcome email with a single-use, 72h
 * set-password link via /auth/invite. Call after the employee row is
 * committed. Never throws.
 */
export async function sendEmployeeWelcome(params: {
  employeeId: string
  email: string
  firstName?: string | null
  companyName: string
  actorType: AuditLogInput['actorType']
  actorId?: string | null
}): Promise<{ success: boolean; error?: string }> {
  let result: { success: boolean; error?: string }
  try {
    const token = createInviteToken(params.employeeId, params.email, 'employee')
    const { subject, html } = employeeWelcomeSetPassword({
      firstName: params.firstName,
      companyName: params.companyName,
      loginEmail: params.email,
      setPasswordUrl: `${getAppUrl()}/auth/invite?t=${encodeURIComponent(token)}`,
    })
    const sent = await emailService.sendEmail({ to: params.email, subject, html })
    result = sent.success
      ? { success: true }
      : { success: false, error: String(sent.error ?? 'Email provider rejected the message') }
  } catch (err) {
    result = { success: false, error: err instanceof Error ? err.message : String(err) }
  }

  if (!result.success) console.error('[EMPLOYEE_WELCOME] email failed', params.email, result.error)

  try {
    await createAuditLog({
      actorType: params.actorType,
      actorId: params.actorId ?? null,
      action: result.success ? EMPLOYEE_INVITE_SENT_ACTION : EMPLOYEE_INVITE_FAILED_ACTION,
      entityType: 'employee',
      entityId: params.employeeId,
      metadata: { email: params.email, error: result.error ?? null },
    })
  } catch (err) {
    console.error('[EMPLOYEE_WELCOME] audit log failed', err)
  }

  return result
}
