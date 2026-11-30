// A separate container invokes the application scheduler on startup and hourly.
const appUrl = process.env.SCHEDULER_APP_URL
const secret = process.env.CRON_SECRET
if (!appUrl || !secret) {
  console.error('SCHEDULER_APP_URL and CRON_SECRET are required')
  process.exit(1)
}
const endpoint = new URL('/api/cron/merchant-email-reminders', appUrl)
if (!['http:', 'https:'].includes(endpoint.protocol)) throw new Error('Invalid scheduler URL')
let stopping = false
process.on('SIGTERM', () => { stopping = true })
process.on('SIGINT', () => { stopping = true })
while (!stopping) {
  try {
    const response = await fetch(endpoint, { method: 'POST', headers: { Authorization: `Bearer ${secret}` }, signal: AbortSignal.timeout(120000) })
    const result = await response.json()
    if (!response.ok || !result.success) console.error('Scheduler run failed:', JSON.stringify(result))
    else console.log('Scheduler run completed:', JSON.stringify(result))
  } catch (error) {
    console.error('Scheduler request failed:', error.message)
  }
  if (!stopping) await new Promise(resolve => setTimeout(resolve, 60 * 60 * 1000))
}
