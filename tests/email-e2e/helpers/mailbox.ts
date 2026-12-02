// Thin client over Mailpit's REST API: the mail as a real SMTP server received it.
const API = () => process.env.MAILPIT_API ?? 'http://127.0.0.1:8025'

export interface Mail {
  ID: string
  Subject: string
  To: { Address: string }[]
  From: { Address: string; Name: string }
  html: string
  text: string
  replyTo: string[]
  size: number
}

export async function clear() { await fetch(`${API()}/api/v1/messages`, { method: 'DELETE' }) }

export async function all(): Promise<Mail[]> {
  const list = (await (await fetch(`${API()}/api/v1/messages?limit=500`)).json()) as { messages: { ID: string }[] }
  return Promise.all(list.messages.map(async ({ ID }) => {
    const m = (await (await fetch(`${API()}/api/v1/message/${ID}`)).json()) as any
    return { ID, Subject: m.Subject, To: m.To, From: m.From, html: m.HTML ?? '', text: m.Text ?? '',
      replyTo: (m.ReplyTo ?? []).map((r: any) => r.Address), size: m.Size }
  }))
}

export async function to(address: string) {
  return (await all()).filter((m) => m.To.some((t) => t.Address.toLowerCase() === address.toLowerCase()))
}

export function links(m: Mail): string[] { return [...m.html.matchAll(/href="([^"]*)"/g)].map((x) => x[1].replace(/&amp;/g, '&')) }
