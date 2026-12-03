import { describe, expect, it, vi } from 'vitest'
import { NOT_SENT_REASON, NO_RESPONSE_REASON, uploadInChunks, type BulkChunk } from '@/lib/employees/bulk-chunks'

const makeRows = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ clientId: `c${i}`, name: `N ${i}`, email: `e${i}@x.com` }))

const ok = async ({ rows }: BulkChunk) => ({
  summary: { total: rows.length, created: rows.length, failed: 0 },
  results: rows.map((r) => ({ clientId: r.clientId, email: r.email, status: 'CREATED' as const })),
})

describe('uploadInChunks', () => {
  it('splits rows and marks only the last request as final', async () => {
    const send = vi.fn(ok)
    const res = await uploadInChunks(makeRows(45), send)
    expect(send.mock.calls.map(([c]) => c.rows.length)).toEqual([20, 20, 5])
    expect(send.mock.calls.map(([c]) => c.final)).toEqual([
      undefined,
      undefined,
      { previousCreated: 40, previousFailed: 0 },
    ])
    expect(res.summary).toEqual({ total: 45, created: 45, failed: 0 })
  })

  it('keeps earlier results when a later request fails', async () => {
    const send = vi.fn(ok).mockImplementationOnce(ok).mockRejectedValueOnce(new Error('timeout'))
    const res = await uploadInChunks(makeRows(45), send)
    expect(send).toHaveBeenCalledTimes(2)
    expect(res.summary).toEqual({ total: 45, created: 20, failed: 25 })
    expect(res.results[20]!.reason).toBe(NO_RESPONSE_REASON)
    expect(res.results[40]!.reason).toBe(NOT_SENT_REASON)
  })

  it('throws when the first request fails', async () => {
    await expect(uploadInChunks(makeRows(5), () => Promise.reject(new Error('Forbidden')))).rejects.toThrow('Forbidden')
  })
})
