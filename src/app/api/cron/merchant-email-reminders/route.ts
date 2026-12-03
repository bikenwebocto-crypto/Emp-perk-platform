import { NextRequest, NextResponse } from 'next/server'
import { hasValidCronSecret } from '@/lib/cron-auth'
import { runMerchantEmailScheduler } from '@/lib/merchant-email-scheduler'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// POST /api/cron/merchant-email-reminders
// Run hourly with Authorization: Bearer <CRON_SECRET>. Only POST is exported,
// so Next.js answers every other method with 405.
// Executes M-04, M-05 and I-12 where their source business state exists.
export async function POST(request: NextRequest) {
  if (!process.env.CRON_SECRET) {
    console.error('[CRON merchant-email-reminders] CRON_SECRET not configured')
    return new NextResponse(null, { status: 500 })
  }
  if (!hasValidCronSecret(request)) {
    return new NextResponse(null, { status: 401 })
  }

  console.log('[CRON merchant-email-reminders] run start')
  const outcome = await runMerchantEmailScheduler()

  if ('skipped' in outcome) {
    console.log('[CRON merchant-email-reminders] skipped', { reason: outcome.skipped })
    return NextResponse.json({ skipped: outcome.skipped })
  }

  const { result } = outcome
  const skipped = result.skippedCount ?? 0
  const summary = {
    success: outcome.status !== 'FAILED' && result.failed === 0,
    runId: outcome.runId,
    startedAt: outcome.startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    eligible: result.attempted + skipped,
    sent: result.delivered,
    skipped,
    failed: result.failed,
  }
  console.log('[CRON merchant-email-reminders] run end', summary)
  // A non-2xx status is what makes the Lambda and the worker raise an alert.
  return NextResponse.json(summary, { status: outcome.status === 'FAILED' ? 500 : 200 })
}
