'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { showToast } from '@/hooks/use-toast'

/** For an uncovered branch: add it to a live Evergreen, or create one for it. */
export function LinkEvergreen({ branchId }: { branchId: string }) {
  const queryClient = useQueryClient()
  const [saving, setSaving] = useState(false)
  const url = `/api/merchant/branches/${branchId}/evergreen`
  const { data: offers = [] } = useQuery({
    queryKey: ['branch-linkable-evergreens', branchId],
    queryFn: async (): Promise<{ id: string; title: string }[]> => {
      const res = await fetch(url)
      return res.ok ? (await res.json()).data : []
    },
  })

  const link = async (offerId: string) => {
    setSaving(true)
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ offerId }),
    })
    if (res.ok) {
      showToast({ type: 'success', title: 'Branch added to your Evergreen offer' })
      // The branch page is read again so its coverage banner updates.
      await queryClient.invalidateQueries()
    } else {
      const json = await res.json().catch(() => null)
      showToast({ type: 'error', title: 'Could not add the branch', description: json?.error?.message })
    }
    setSaving(false)
  }

  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {offers.map((o) => (
        <Button key={o.id} size="sm" variant="outline" disabled={saving} onClick={() => link(o.id)}>
          Add to &quot;{o.title}&quot;
        </Button>
      ))}
      <Link href="/merchant/offers/create">
        <Button size="sm" variant="outline">Create new Evergreen offer</Button>
      </Link>
    </div>
  )
}
