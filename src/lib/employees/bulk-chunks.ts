/**
 * Sends a bulk employee upload as several small requests so that no single
 * request outlives a proxy / load balancer timeout.
 */

import type { BulkRowInput } from '@/lib/employees/bulk-validate'
import type { BulkCreateResponse } from '@/hooks/queries/use-employees'

export const BULK_CHUNK_SIZE = 20

export const NO_RESPONSE_REASON =
  'No confirmation from the server. This employee may have been added; check the employee list before retrying.'
export const NOT_SENT_REASON = 'Not uploaded because an earlier batch failed.'

export interface BulkChunk {
  rows: BulkRowInput[]
  /** Set on the last request only: totals of the earlier ones, for the summary email. */
  final?: { previousCreated: number; previousFailed: number }
}

/**
 * Sends `rows` in order, one chunk at a time. A failure on the first chunk is
 * thrown. A later failure stops the upload and reports the unconfirmed rows as
 * FAILED, so the results of the earlier chunks are not lost.
 */
export async function uploadInChunks(
  rows: BulkRowInput[],
  send: (chunk: BulkChunk) => Promise<BulkCreateResponse>,
  onProgress?: (done: number) => void,
): Promise<BulkCreateResponse> {
  const results: BulkCreateResponse['results'] = []
  let created = 0

  for (let start = 0; start < rows.length; start += BULK_CHUNK_SIZE) {
    const end = start + BULK_CHUNK_SIZE
    const final =
      end >= rows.length ? { previousCreated: created, previousFailed: results.length - created } : undefined
    try {
      const res = await send({ rows: rows.slice(start, end), final })
      results.push(...res.results)
      created += res.summary.created
    } catch (err) {
      if (start === 0) throw err
      results.push(
        ...rows.slice(start).map((r, i) => ({
          clientId: r.clientId,
          sourceRow: r.sourceRow,
          email: r.email,
          status: 'FAILED' as const,
          reason: i < BULK_CHUNK_SIZE ? NO_RESPONSE_REASON : NOT_SENT_REASON,
        })),
      )
      break
    }
    onProgress?.(results.length)
  }

  return { summary: { total: results.length, created, failed: results.length - created }, results }
}
