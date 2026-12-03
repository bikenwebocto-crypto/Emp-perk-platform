// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const run = vi.hoisted(() => vi.fn())
vi.mock('@/lib/merchant-email-scheduler', () => ({ runMerchantEmailScheduler: run }))

import * as route from '@/app/api/cron/merchant-email-reminders/route'

const req = (auth?: string) =>
  new NextRequest('http://localhost/api/cron/merchant-email-reminders', {
    method: 'POST',
    headers: auth ? { authorization: auth } : {},
  })

describe('POST /api/cron/merchant-email-reminders', () => {
  beforeEach(() => {
    process.env.CRON_SECRET = 'test-secret'
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('exports only POST (other methods get 405 from Next.js)', () => {
    expect(Object.keys(route).filter((k) => ['GET', 'PUT', 'PATCH', 'DELETE'].includes(k))).toEqual([])
    expect(route.runtime).toBe('nodejs')
    expect(route.dynamic).toBe('force-dynamic')
  })

  it('401 without header', async () => {
    expect((await route.POST(req())).status).toBe(401)
    expect(run).not.toHaveBeenCalled()
  })

  it('401 with wrong secret (including different length)', async () => {
    expect((await route.POST(req('Bearer nope'))).status).toBe(401)
    expect((await route.POST(req('Bearer test-secreT'))).status).toBe(401)
  })

  it('500 and never fails open when CRON_SECRET is unset or empty', async () => {
    delete process.env.CRON_SECRET
    expect((await route.POST(req('Bearer anything'))).status).toBe(500)
    process.env.CRON_SECRET = ''
    expect((await route.POST(req('Bearer '))).status).toBe(500)
    expect(console.error).toHaveBeenCalledWith('[CRON merchant-email-reminders] CRON_SECRET not configured')
    expect(run).not.toHaveBeenCalled()
  })

  it('200 with the run summary', async () => {
    run.mockResolvedValue({
      runId: 'r1', startedAt: new Date('2026-12-02T10:00:00Z'), status: 'COMPLETED_WITH_ERRORS',
      result: { attempted: 3, delivered: 2, failed: 1, skippedCount: 4, skipped: {}, errors: [] },
    })
    const res = await route.POST(req('Bearer test-secret'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(Object.keys(body).sort()).toEqual(['eligible', 'failed', 'finishedAt', 'runId', 'sent', 'skipped', 'startedAt', 'success'])
    expect(body).toMatchObject({ success: false, runId: 'r1', eligible: 7, sent: 2, skipped: 4, failed: 1 })
  })

  it('500 when the run is FAILED, so the scheduler notices', async () => {
    run.mockResolvedValue({
      runId: 'r1', startedAt: new Date(), status: 'FAILED',
      result: { attempted: 0, delivered: 0, failed: 1, skipped: {}, errors: ['M-04: boom'] },
    })
    const res = await route.POST(req('Bearer test-secret'))
    expect(res.status).toBe(500)
    expect((await res.json()).success).toBe(false)
  })

  it('200 { skipped: "run_in_progress" } when another run holds the lock', async () => {
    run.mockResolvedValue({ skipped: 'run_in_progress' })
    const res = await route.POST(req('Bearer test-secret'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ skipped: 'run_in_progress' })
  })
})
