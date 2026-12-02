/**
 * Staging safety guard. When EMAIL_RECIPIENT_ALLOWLIST (comma-separated
 * domains, e.g. "mailinator.com") is set, mail may only go to those domains.
 * Unset/empty (production) means no restriction.
 */
export function getRecipientAllowlist(): string[] | null {
  const raw = process.env.EMAIL_RECIPIENT_ALLOWLIST
  if (!raw || !raw.trim()) return null
  const domains = raw.split(',').map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean)
  return domains.length ? domains : null
}

function addressOf(recipient: string): string {
  const match = recipient.match(/<([^>]+)>/)
  return (match?.[1] ?? recipient).trim().toLowerCase()
}

export function isRecipientAllowed(recipient: string): boolean {
  const allowlist = getRecipientAllowlist()
  if (!allowlist) return true
  const domain = addressOf(recipient).split('@').pop() ?? ''
  return allowlist.includes(domain)
}

export function filterAllowedRecipients(recipients: string | string[] | undefined): string[] | undefined {
  if (recipients === undefined) return undefined
  const list = Array.isArray(recipients) ? recipients : [recipients]
  return list.filter(isRecipientAllowed)
}
