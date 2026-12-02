import net from 'net'
import type { AddressInfo } from 'net'

export interface CapturedMail {
  from: string
  to: string[]
  raw: string
  subject: string
  html: string
  headers: Record<string, string>
}

function decodeQP(s: string): string {
  return s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
}

function decodeHeader(v: string): string {
  return v.replace(/=\?utf-8\?([bq])\?([^?]*)\?=/gi, (_, enc: string, txt: string) =>
    enc.toLowerCase() === 'b'
      ? Buffer.from(txt, 'base64').toString('utf8')
      : Buffer.from(decodeQP(txt.replace(/_/g, ' ')), 'latin1').toString('utf8'),
  )
}

/** Minimal parser: headers + the text/html part (handles base64 / quoted-printable). */
function parse(raw: string): Pick<CapturedMail, 'subject' | 'html' | 'headers'> {
  const [head, ...rest] = raw.split(/\r?\n\r?\n/)
  const unfold = head.replace(/\r?\n[ \t]+/g, ' ')
  const headers: Record<string, string> = {}
  for (const line of unfold.split(/\r?\n/)) {
    const i = line.indexOf(':')
    if (i > 0) headers[line.slice(0, i).toLowerCase()] = decodeHeader(line.slice(i + 1).trim())
  }
  const body = rest.join('\n\n')
  const boundary = /boundary="?([^";\s]+)"?/i.exec(headers['content-type'] ?? '')?.[1]
  const parts = boundary ? body.split('--' + boundary) : [raw]
  let html = ''
  for (const part of parts) {
    const [ph, ...pb] = part.split(/\r?\n\r?\n/)
    if (!/content-type:\s*text\/html/i.test(ph)) continue
    let content = pb.join('\n\n')
    if (/content-transfer-encoding:\s*base64/i.test(ph)) content = Buffer.from(content.replace(/\s+/g, ''), 'base64').toString('utf8')
    else if (/content-transfer-encoding:\s*quoted-printable/i.test(ph)) content = Buffer.from(decodeQP(content), 'latin1').toString('utf8')
    html = content
  }
  return { subject: headers['subject'] ?? '', html, headers }
}

/** In-process SMTP server that records every message. No external service, no manual steps. */
export async function startSmtpSink() {
  const mails: CapturedMail[] = []
  const server = net.createServer((socket) => {
    let from = ''
    let to: string[] = []
    let data: string[] | null = null
    let buf = ''
    const send = (s: string) => socket.write(s + '\r\n')
    send('220 sink ESMTP')
    socket.on('data', (chunk) => {
      buf += chunk.toString('latin1')
      let idx: number
      while ((idx = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        if (data) {
          if (line === '.') {
            const raw = data.join('\r\n')
            mails.push({ from, to, raw, ...parse(raw) })
            data = null
            send('250 OK queued')
          } else data.push(line.startsWith('..') ? line.slice(1) : line)
          continue
        }
        const cmd = line.toUpperCase()
        if (cmd.startsWith('EHLO')) { socket.write('250-sink\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n') }
        else if (cmd.startsWith('HELO')) send('250 sink')
        else if (cmd.startsWith('AUTH PLAIN')) send('235 OK')
        else if (cmd.startsWith('AUTH LOGIN')) send('334 VXNlcm5hbWU6')
        else if (cmd.startsWith('MAIL FROM')) { from = /<([^>]*)>/.exec(line)?.[1] ?? ''; to = []; send('250 OK') }
        else if (cmd.startsWith('RCPT TO')) { to.push(/<([^>]*)>/.exec(line)?.[1] ?? ''); send('250 OK') }
        else if (cmd === 'DATA') { data = []; send('354 go ahead') }
        else if (cmd === 'QUIT') { send('221 bye'); socket.end() }
        else if (cmd === 'RSET' || cmd === 'NOOP') send('250 OK')
        else if (/^[A-Za-z0-9+/=]+$/.test(line)) send(/^[A-Za-z0-9+/=]{20,}$/.test(line) ? '235 OK' : '334 UGFzc3dvcmQ6') // AUTH LOGIN steps
        else send('250 OK')
      }
    })
    socket.on('error', () => {})
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as AddressInfo).port
  return {
    port,
    mails,
    clear: () => { mails.length = 0 },
    /** Point the app's real SMTP client (nodemailer) at this sink. */
    useAsSmtp() {
      Object.assign(process.env, {
        SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), SMTP_SECURE: 'false',
        SMTP_USER: 'qa', SMTP_PASS: 'qa', SMTP_FROM: 'qa@perks.test',
      })
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  }
}
