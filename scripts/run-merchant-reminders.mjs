// Invoke the existing protected endpoint from any scheduler with Node.js 18+.
const baseUrl = process.env.SCHEDULER_APP_URL
const secret = process.env.CRON_SECRET
if (!baseUrl || !secret) {
  console.error('Set SCHEDULER_APP_URL and CRON_SECRET before running the scheduler.')
  process.exit(1)
}
try {
  const url = new URL('/api/cron/merchant-email-reminders', baseUrl)
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('The application URL must use HTTPS unless it is localhost.')
  }
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(120000),
  })
  const result = await response.json()
  console.log(JSON.stringify(result))
  if (!response.ok || result.failed > 0) process.exitCode = 1
} catch (error) {
  console.error('Merchant reminder invocation failed:', error.message)
  process.exitCode = 1
}
