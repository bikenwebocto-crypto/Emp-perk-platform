import { timingSafeEqual } from 'crypto'
import type { NextRequest } from 'next/server'

/** Constant-time authentication for internal scheduler endpoints. */
export function hasValidCronSecret(request: NextRequest): boolean {
  const configured = process.env.CRON_SECRET
  const authorization = request.headers.get('authorization')
  if (!configured || !authorization) return false

  const expected = Buffer.from(`Bearer ${configured}`)
  const given = Buffer.from(authorization)
  return expected.length === given.length && timingSafeEqual(expected, given)
}
