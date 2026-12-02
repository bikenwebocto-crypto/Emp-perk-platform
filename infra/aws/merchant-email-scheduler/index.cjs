'use strict'

// Lambda target for EventBridge Scheduler (Node.js 20, CommonJS, no extra deps).
// Fetches the shared cron secret from Secrets Manager (cached while warm) and
// POSTs to the application's merchant-email-reminders endpoint.
const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager')

const TIMEOUT_MS = 25_000
const client = new SecretsManagerClient({})
let cachedSecret

async function cronSecret() {
  if (cachedSecret) return cachedSecret
  const arn = process.env.CRON_SECRET_ARN
  if (!arn) throw new Error('CRON_SECRET_ARN is not configured')
  const response = await client.send(new GetSecretValueCommand({ SecretId: arn }))
  if (!response.SecretString) throw new Error('Scheduler secret has no SecretString value')
  let value = response.SecretString
  try {
    const parsed = JSON.parse(response.SecretString)
    if (parsed && typeof parsed === 'object') value = parsed.CRON_SECRET ?? parsed.cronSecret
  } catch {
    // Plain-string secret.
  }
  if (!value || typeof value !== 'string') throw new Error('Scheduler secret does not contain CRON_SECRET')
  cachedSecret = value
  return cachedSecret
}

exports.handler = async () => {
  const endpoint = process.env.MERCHANT_EMAIL_CRON_URL
  if (!endpoint?.startsWith('https://')) throw new Error('MERCHANT_EMAIL_CRON_URL must be an HTTPS URL')

  const secret = await cronSecret()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  let response
  let body
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json', accept: 'application/json' },
      body: '{}',
      signal: controller.signal,
    })
    body = await response.text()
  } catch (error) {
    const reason = error?.name === 'AbortError' ? `timed out after ${TIMEOUT_MS}ms` : (error?.cause?.code ?? error?.message ?? String(error))
    console.error(JSON.stringify({ event: 'merchant_email_scheduler_error', reason }))
    throw new Error(`Merchant email cron request failed: ${reason}`)
  } finally {
    clearTimeout(timer)
  }

  console.log(JSON.stringify({ event: 'merchant_email_scheduler_response', status: response.status, response: body.slice(0, 2000) }))
  if (!response.ok) throw new Error(`Merchant email cron returned ${response.status}`)
  return { statusCode: response.status, body }
}
