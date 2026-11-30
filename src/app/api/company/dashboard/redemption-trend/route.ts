import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getCompanyAdmin, handleApiError } from '../../helpers'

const TZ = 'Asia/Nicosia'
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_DAYS = 366
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

// YYYY-MM-DD of an instant in Asia/Nicosia
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })

function badRequest(message: string) {
  return NextResponse.json({ success: false, error: { code: 'VALIDATION_ERROR', message } }, { status: 400 })
}

/**
 * GET /api/company/dashboard/redemption-trend?from=YYYY-MM-DD&to=YYYY-MM-DD
 * Daily redemption counts for the admin's company, bucketed by Asia/Nicosia calendar day.
 * Defaults to the current month (1st → today). Counts only: no savings, discount, offer or merchant data.
 */
export async function GET(req: NextRequest) {
  try {
    const { company } = await getCompanyAdmin()

    const todayKey = dayKey.format(new Date())
    const from = req.nextUrl.searchParams.get('from') ?? `${todayKey.slice(0, 8)}01`
    const to = req.nextUrl.searchParams.get('to') ?? todayKey

    if (!ISO_DATE.test(from) || !ISO_DATE.test(to)) return badRequest('from and to must be YYYY-MM-DD')
    const fromUtc = Date.parse(`${from}T00:00:00Z`)
    const toUtc = Date.parse(`${to}T00:00:00Z`)
    if (Number.isNaN(fromUtc) || Number.isNaN(toUtc)) return badRequest('Invalid date')
    if (fromUtc > toUtc) return badRequest('from must be on or before to')
    const dayCount = Math.round((toUtc - fromUtc) / DAY_MS) + 1
    if (dayCount > MAX_DAYS) return badRequest(`Range cannot exceed ${MAX_DAYS} days`)

    // Nicosia is UTC+2/+3, so a ±1 day window around the UTC dates covers every local day; exact bucketing below.
    const rows = await prisma.redemption.findMany({
      where: {
        companyId: company.id,
        redeemedAt: { gte: new Date(fromUtc - DAY_MS), lt: new Date(toUtc + 2 * DAY_MS) },
      },
      select: { redeemedAt: true },
    })

    const counts = new Map<string, number>()
    for (let i = 0; i < dayCount; i++) {
      counts.set(new Date(fromUtc + i * DAY_MS).toISOString().slice(0, 10), 0)
    }
    for (const r of rows) {
      if (!r.redeemedAt) continue
      const key = dayKey.format(r.redeemedAt)
      if (counts.has(key)) counts.set(key, counts.get(key)! + 1)
    }

    const days = Array.from(counts, ([date, count]) => ({ date, count }))
    return NextResponse.json({
      success: true,
      data: { from, to, timezone: TZ, total: days.reduce((s, d) => s + d.count, 0), days },
    })
  } catch (error) {
    return handleApiError(error)
  }
}
