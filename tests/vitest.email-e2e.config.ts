import { defineConfig } from 'vitest/config'
import path from 'path'

// Real Postgres + real SMTP (Mailpit). Nothing in the email path is mocked.
export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/email-e2e/**/*.spec.ts'],
    globalSetup: ['./tests/email-e2e/global-setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    reporters: ['verbose'],
    env: {
      DATABASE_URL: process.env.EMAIL_E2E_DATABASE_URL ?? 'postgresql://postgres:password@localhost:54399/email_e2e',
      DIRECT_URL: process.env.EMAIL_E2E_DATABASE_URL ?? 'postgresql://postgres:password@localhost:54399/email_e2e',
      SMTP_HOST: '127.0.0.1', SMTP_PORT: '1025', SMTP_SECURE: 'false', SMTP_USER: 'qa', SMTP_PASS: 'qa',
      SMTP_FROM: 'hello@perksandmore.com',
      CRON_SECRET: 'e2e-cron-secret', INVITE_TOKEN_SECRET: 'e2e-invite-secret',
      NEXT_PUBLIC_APP_URL: 'https://app.test', TEAM_NOTIFICATION_EMAIL: 'team@perks.test',
      MAILPIT_API: 'http://127.0.0.1:8025',
    },
  },
  resolve: { alias: { '@': path.resolve(__dirname, '..', 'src') } },
})
