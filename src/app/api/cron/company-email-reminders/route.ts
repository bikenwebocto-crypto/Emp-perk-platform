import { NextRequest, NextResponse } from 'next/server'
import { hasValidCronSecret } from '@/lib/cron-auth'
import { runCompanyEmailScheduler } from '@/lib/company-email-scheduler'

// GET|POST /api/cron/company-email-reminders
// Run hourly with Authorization: Bearer <CRON_SECRET>.
// Executes C-04, I-12, C-13 and C-14 (V1). C-07, C-08 and C-18 are deferred.
async function handle(request: NextRequest) {
  if (!process.env.CRON_SECRET) {
    console.error('[CRON company-email-reminders] CRON_SECRET is not set')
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

  const result = await runCompanyEmailScheduler()
  return NextResponse.json({ success: result.failed === 0, ...result })
}

export const GET = handle
export const POST = handle
