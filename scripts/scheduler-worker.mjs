// Separate container that invokes the application's cron endpoints on startup
// and then at a fixed hourly cadence. Run as a SINGLE replica.
const appUrl = process.env.SCHEDULER_APP_URL
const secret = process.env.CRON_SECRET
if (!appUrl || !secret) {
  console.error('SCHEDULER_APP_URL and CRON_SECRET are required')
  process.exit(1)
}

const INTERVAL_MS = 60 * 60 * 1000
const MAX_CONSECUTIVE_FAILURES = Number(process.env.SCHEDULER_MAX_FAILURES || 3)

const jobs = [
  { name: 'merchant-email-reminders', path: '/api/cron/merchant-email-reminders', method: 'POST' },
  { name: 'company-email-reminders', path: '/api/cron/company-email-reminders', method: 'POST' },
  { name: 'expire-offers', path: '/api/cron/expire-offers', method: 'POST' },
  { name: 'audit-health', path: '/api/cron/audit-health', method: 'GET' },
].map((job) => {
  const url = new URL(job.path, appUrl)
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid scheduler URL')
  return { ...job, url, failures: 0 }
})

const controller = new AbortController()
const stop = () => controller.abort()
process.on('SIGTERM', stop)
process.on('SIGINT', stop)

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    controller.signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
  })
}

async function runJob(job) {
  try {
    const response = await fetch(job.url, {
      method: job.method,
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]),
    })
    const text = await response.text()
    let body
    try { body = JSON.parse(text) } catch { body = { raw: text.slice(0, 500) } }
    if (!response.ok || body.success === false) {
      job.failures++
      console.error(`[${job.name}] failed (${response.status}):`, JSON.stringify(body))
    } else {
      job.failures = 0
      console.log(`[${job.name}] ok:`, JSON.stringify(body))
    }
  } catch (error) {
    if (controller.signal.aborted) return
    job.failures++
    console.error(`[${job.name}] request failed:`, error.message)
  }
}

let next = Date.now()
while (!controller.signal.aborted) {
  for (const job of jobs) {
    if (controller.signal.aborted) break
    await runJob(job)
  }
  // Exit non-zero after repeated failures so the orchestrator restarts/alerts.
  // audit-health only reports a problem; restarting the worker would not fix it.
  if (jobs.some((job) => job.name !== 'audit-health' && job.failures >= MAX_CONSECUTIVE_FAILURES)) {
    console.error('Repeated job failures; exiting for restart')
    process.exit(1)
  }
  // Fixed cadence: no drift from run duration.
  next += INTERVAL_MS
  if (next < Date.now()) next = Date.now() + INTERVAL_MS
  await sleep(next - Date.now())
}
console.log('Scheduler stopped')
