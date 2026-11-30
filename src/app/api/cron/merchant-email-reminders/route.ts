import { NextRequest, NextResponse } from 'next/server'
import { hasValidCronSecret } from '@/lib/cron-auth'
import { runMerchantEmailScheduler } from '@/lib/merchant-email-scheduler'

// GET|POST /api/cron/merchant-email-reminders
// Run hourly with Authorization: Bearer <CRON_SECRET>.
// Executes M-04, M-05, M-14, M-23 and I-12 where their source business state exists.
async function handle(request: NextRequest) {
  if (!process.env.CRON_SECRET) {
    console.error('[CRON merchant-email-reminders] CRON_SECRET is not set')
    return NextResponse.json(
      { success: false, error: { code: 'NOT_CONFIGURED', message: 'CRON_SECRET is not set' } },
      { status: 500 },
    )
  }
  if (!hasValidCronSecret(request)) {
    return NextResponse.json(
      { success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } },
      { status: 401 },
    )
  }

  const result = await runMerchantEmailScheduler()
  return NextResponse.json({ success: result.failed === 0, ...result })
}

export const GET = handle
export const POST = handle
