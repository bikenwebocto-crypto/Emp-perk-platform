'use strict'

// Lambda target for EventBridge Scheduler. It retrieves the shared scheduler
// secret at invocation time and invokes the application's internal cron route.
const { SecretsManagerClient, GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager')

const client = new SecretsManagerClient({})
let cachedSecret

async function cronSecret() {
  if (cachedSecret) return cachedSecret
  const arn = process.env.CRON_SECRET_ARN
  if (!arn) throw new Error('CRON_SECRET_ARN is not configured')
  const response = await client.send(new GetSecretValueCommand({ SecretId: arn }))
  if (!response.SecretString) throw new Error('Scheduler secret has no SecretString value')
  try {
    const parsed = JSON.parse(response.SecretString)
    cachedSecret = parsed.CRON_SECRET ?? parsed.cronSecret
  } catch {
    cachedSecret = response.SecretString
  }
  if (!cachedSecret || typeof cachedSecret !== 'string') throw new Error('Scheduler secret does not contain CRON_SECRET')
  return cachedSecret
}

exports.handler = async () => {
  const endpoint = process.env.MERCHANT_EMAIL_CRON_URL
  if (!endpoint?.startsWith('https://')) throw new Error('MERCHANT_EMAIL_CRON_URL must be an HTTPS URL')

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { authorization: `Bearer ${await cronSecret()}`, accept: 'application/json' },
    signal: AbortSignal.timeout(55_000),
  })
  const body = await response.text()
  if (!response.ok) throw new Error(`Merchant email cron returned ${response.status}: ${body.slice(0, 1000)}`)
  console.log(JSON.stringify({ event: 'merchant_email_scheduler_complete', response: body.slice(0, 4000) }))
  return { statusCode: response.status, body }
}
