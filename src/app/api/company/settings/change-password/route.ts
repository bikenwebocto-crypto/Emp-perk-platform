import { NextRequest, NextResponse } from 'next/server'
import { createAuditLog } from '@/services/audit-log.service'
import { createClient } from '@/lib/supabase/server'
import { getCompanyAdmin, handleApiError } from '../../helpers'
import { getPasswordError } from '@/lib/validation/credentials'
import { emailService } from '@/lib/email/email'
import { c20PasswordChanged } from '@/emails/templates'

export async function POST(request: NextRequest) {
  try {
    const { companyAdmin, user } = await getCompanyAdmin()
    const body = await request.json()
    const { currentPassword, newPassword } = body

    if (!currentPassword || !newPassword) {
      return NextResponse.json(
        { success: false, error: { code: 'VALIDATION', message: 'Current password and new password are required' } },
        { status: 400 },
      )
    }

    const strengthError = getPasswordError(String(newPassword))
    if (strengthError) {
      return NextResponse.json(
        { success: false, error: { code: 'VALIDATION', message: strengthError } },
        { status: 400 },
      )
    }

    const supabase = await createClient()

    if (!user?.email) {
      return NextResponse.json(
        { success: false, error: { code: 'VALIDATION', message: 'Unable to verify current password: no session email' } },
        { status: 400 },
      )
    }

    // Re-authenticate with the provided current password before allowing
    // the change; otherwise anyone with an active session could change
    // the password without knowing the old one.
    const { error: verifyError } = await supabase.auth.signInWithPassword({
      email: user.email,
      password: currentPassword,
    })
    if (verifyError) {
      return NextResponse.json(
        { success: false, error: { code: 'INVALID_CURRENT_PASSWORD', message: 'Current password is incorrect' } },
        { status: 400 },
      )
    }

    const { error } = await supabase.auth.updateUser({ password: newPassword })
    if (error) {
      return NextResponse.json(
        { success: false, error: { code: 'VALIDATION', message: error.message } },
        { status: 400 },
      )
    }

    await createAuditLog({
      actorType: 'company_admin',
      actorId: companyAdmin.id,
      action: 'PASSWORD_CHANGED',
      entityType: 'COMPANY_ADMIN',
      entityId: companyAdmin.id,
    })

    // Security confirmation is deliberately sent after the password and audit
    // update succeed; a mail outage must not roll back a valid password change.
    if (user.email) {
      const email = c20PasswordChanged({ firstName: companyAdmin.firstName, changedAt: new Date() })
      const sent = await emailService.sendEmail({ to: user.email, subject: email.subject, html: email.html })
      if (!sent.success) console.error('Company password-change email failed:', sent.error)
    }

    return NextResponse.json({ success: true, message: 'Password changed successfully' })
  } catch (error) {
    return handleApiError(error)
  }
}
