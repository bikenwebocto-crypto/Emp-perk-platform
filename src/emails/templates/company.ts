import { getAppUrl } from '@/lib/app-url'
import { SIGN_OFF, button, escapeHtmlContent as e, p, renderLayout } from '@/emails/renderer'

export interface CompanyEmail { subject: string; html: string }

const AUDIENCE = 'You are receiving this because you have a Perks & More company account.'
const TZ = 'Europe/Nicosia'
const date = (value: Date) => value.toLocaleDateString('en-GB', { timeZone: TZ, day: 'numeric', month: 'long', year: 'numeric' })
const time = (value: Date) => value.toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' })
const url = (path: string) => `${getAppUrl()}${path}`
const build = (subject: string, preheader: string, body: string): CompanyEmail => ({
  subject,
  html: renderLayout(body + SIGN_OFF, { preheader, audienceNote: AUDIENCE }),
})
const hi = (name?: string | null) => p(`Hi ${e(name?.trim().split(/\s+/)[0] || 'there')},`)

export function c01EnquiryReceived(d: { firstName?: string | null; companyName: string; submittedAt: Date }) {
  return build('Thanks for your interest in Perks & More', 'We will be in touch within 2 business days.', hi(d.firstName) +
    p(`Thank you for your interest in Perks & More for ${e(d.companyName)}. We have received your enquiry of ${e(date(d.submittedAt))}.`) +
    p('A member of our team will contact you within 2 business days to talk through the plan and next steps.'))
}

export function c02EnquiryNotTakenForward(d: { firstName?: string | null; companyName: string; reason: string }) {
  return build('Your Perks & More enquiry', `An update on your enquiry for ${d.companyName}.`, hi(d.firstName) +
    p(`Thank you for your interest in Perks & More. After looking at your enquiry we are not able to offer ${e(d.companyName)} an account at this time.`) +
    p(`The reason: ${e(d.reason)}`) + p('If things change, you are welcome to get in touch again at hello@perksandmore.com.'))
}

export function c03WelcomeSetPassword(d: { firstName?: string | null; companyName: string; loginEmail: string; setPasswordUrl: string; expiresAt?: Date }) {
  const expiry = d.expiresAt ?? new Date(Date.now() + 72 * 60 * 60 * 1000)
  return build(`Welcome to Perks & More, ${d.companyName}`, 'Set your password. Your dashboard opens once payment is confirmed.', hi(d.firstName) +
    p(`Welcome to Perks & More. We have set up ${e(d.companyName)} and you are its company admin.`) +
    p(`You will sign in with this email address: <strong>${e(d.loginEmail)}</strong>`) +
    p('Step 1: set your password now with the button below.') +
    p('Step 2: we send your annual invoice separately. Your dashboard and your employees’ access open as soon as we confirm payment, and we will email you when that happens.') +
    p(`This link works once and expires after 72 hours, on ${e(date(expiry))} at ${e(time(expiry))} Cyprus time. If it has expired, use “Send me a new link” on the page that opens.`) +
    button('Set your password', d.setPasswordUrl, 'This link works once and expires after 72 hours.'))
}

export function c05CompanyLive(d: { firstName?: string | null; companyName: string; liveDate: Date }) {
  return build(`${d.companyName} is now live on Perks & More`, 'Your dashboard is open and your employees can start using their perks.', hi(d.firstName) +
    p(`We have received your payment and ${e(d.companyName)} is now active on Perks & More from ${e(date(d.liveDate))}.`) +
    p('Your employees can sign in to the app with their work email. In your dashboard you can see who has joined, add new employees and download your data.') +
    p('Getting started: 1. Check your employee list. 2. Add anyone who is missing. 3. Let your team know to download the app.') +
    button('Open your dashboard', url('/company')))
}

export function c06EmployeesAdded(d: { firstName?: string | null; companyName: string; addedCount: number; skippedCount?: number }) {
  return build(`${d.addedCount} employees added to Perks & More`, 'Your team has been invited to the app.', hi(d.firstName) +
    p(`We have added ${e(String(d.addedCount))} employees from ${e(d.companyName)} to Perks & More on ${e(date(new Date()))}. Each of them has received an invitation to download the app.`) +
    (d.skippedCount ? p(`${e(String(d.skippedCount))} rows were not added, for example because the email did not match your company domain or was already registered. You can see them in your dashboard.`) : '') +
    button('View employees', url('/company/employees?filter=recently-added')))
}

export function c07InvoiceOverdue(d: { firstName?: string | null; invoiceNumber: string; amount: string; dueDate: Date }) {
  return build('Your Perks & More invoice is overdue', `Invoice ${d.invoiceNumber} is now overdue.`, hi(d.firstName) +
    p(`Our records show invoice ${e(d.invoiceNumber)} for ${e(d.amount)} (incl. 19% VAT), due on ${e(date(d.dueDate))}, has not been paid yet.`))
}

export function c09AccessPaused(d: { firstName?: string | null; companyName: string; reason: string; date: Date }) {
  return build(`Access to Perks & More is paused for ${d.companyName}`, 'Your employees cannot use the app while access is paused.', hi(d.firstName) + p(`We have paused access to Perks & More for ${e(d.companyName)} on ${e(date(d.date))}.`) + p(`The reason: ${e(d.reason)}`) + p('While access is paused your employees cannot use the app. You can still sign in to your dashboard in read-only mode.') + p('To restore access, reply to this email or write to hello@perksandmore.com.') + button('View your account', url('/company')))
}

export function c10AccessRestored(d: { firstName?: string | null; companyName: string; date: Date }) {
  return build('Access to Perks & More is restored', 'Your employees can use the app again.', hi(d.firstName) + p(`Good news. Access to Perks & More for ${e(d.companyName)} is restored from ${e(date(d.date))}. Your employees can sign in to the app again and your dashboard is fully available.`) + button('Open your dashboard', url('/company')))
}

export function c11AccountSuspended(d: { firstName?: string | null; companyName: string; reason: string; date: Date }) {
  return build('Your Perks & More account is suspended', `Access for ${d.companyName} is suspended.`, hi(d.firstName) + p(`We have suspended the Perks & More account for ${e(d.companyName)} on ${e(date(d.date))}. Your employees cannot use the app while the account is suspended. You can still sign in to your dashboard in read-only mode.`) + p(`The reason: ${e(d.reason)}`) + p('To discuss this, reply to this email or write to hello@perksandmore.com.') + button('View your account', url('/company')))
}

export function c12CancellationConfirmed(d: { firstName?: string | null; companyName: string; accessEndDate: Date; readOnlyEndDate: Date }) {
  return build('Your Perks & More cancellation is confirmed', `Access for your employees ends on ${date(d.accessEndDate)}.`, hi(d.firstName) +
    p(`We have cancelled the Perks & More subscription for ${e(d.companyName)} as you asked.`) +
    p(`Your employees can keep using the app until ${e(date(d.accessEndDate))}. After that date your dashboard stays available in read-only mode for 30 days, until ${e(date(d.readOnlyEndDate))}, so you can download your data. Then your company data is deleted.`) +
    p(`If this is a mistake, reply to this email before ${e(date(d.accessEndDate))}.`) +
    button('Download your data', url('/company/settings#download-data')))
}

export function c17EmailDomainChanged(d: { firstName?: string | null; companyName: string; domain: string; date: Date }) {
  const domain = d.domain.replace(/^@/, '')
  return build('Your approved employee email domain has changed', `New employees must use an email ending in @${domain}.`, hi(d.firstName) + p(`We have updated the approved email domain for ${e(d.companyName)} to <strong>@${e(domain)}</strong> on ${e(date(d.date))}.`) + p(`From now on, new employees you add must have a work email ending in <strong>@${e(domain)}</strong>. Existing employees are not affected.`) + button('View employees', url('/company/employees')))
}

export function c20PasswordChanged(d: { firstName?: string | null; changedAt: Date }) {
  return build('Your Perks & More password was changed', 'If this was not you, contact us now.', hi(d.firstName) + p(`Your password was changed on ${e(date(d.changedAt))} at ${e(time(d.changedAt))} Cyprus time. You have been signed out on your other devices.`) + p('If this was not you, contact hello@perksandmore.com immediately.'))
}
