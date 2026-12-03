import { SIGN_OFF, button, escapeHtmlContent as e, p, renderLayout } from '@/emails/renderer'

const AUDIENCE = 'You are receiving this because your employer added you to Perks & More.'

/** Employee welcome: login email + one-time 72h set-password link. */
export function employeeWelcomeSetPassword(d: {
  firstName?: string | null
  companyName: string
  loginEmail: string
  setPasswordUrl: string
}) {
  const body =
    p(`Hi ${e(d.firstName?.trim() || 'there')},`) +
    p(`Welcome to Perks &amp; More. ${e(d.companyName)} has created your account.`) +
    p(`Your sign-in email is <strong>${e(d.loginEmail)}</strong>.`) +
    button('Set your password', d.setPasswordUrl) +
    p('After setting your password, download the Perks &amp; More mobile app and sign in there. Employee accounts cannot sign in on the website.') +
    p('The link can be used once and expires after 72 hours. If it has expired, please contact us.')

  return {
    subject: 'Welcome to Perks & More',
    html: renderLayout(body + SIGN_OFF, { preheader: 'Set your password to get started.', audienceNote: AUDIENCE }),
  }
}
