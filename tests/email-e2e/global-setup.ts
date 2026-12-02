import { execSync } from 'node:child_process'

const DB = process.env.EMAIL_E2E_DATABASE_URL ?? 'postgresql://postgres:password@localhost:54399/email_e2e'
const API = 'http://127.0.0.1:8025'

async function waitFor(what: string, probe: () => Promise<boolean>) {
  for (let i = 0; i < 60; i++) {
    try { if (await probe()) return } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error(`${what} not ready. Run: docker compose -f docker-compose.email-test.yml up -d`)
}

export default async function setup() {
  await waitFor('Mailpit', async () => (await fetch(`${API}/api/v1/info`)).ok)
  execSync('npx prisma migrate deploy', { stdio: 'inherit', env: { ...process.env, DATABASE_URL: DB, DIRECT_URL: DB } })
}
