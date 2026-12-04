'use client'

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { StatusBadge } from '@/components/shared/status-badge'
import type { ReviewComponentProps } from './types'

/** `entity` is the MerchantDeactivationRequest with its merchant. */
export function MerchantDeactivationReview({ entity }: ReviewComponentProps) {
  const merchant = entity?.merchant
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Deactivation request</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-semibold">{merchant?.businessName}</p>
          {merchant?.status && <StatusBadge status={merchant.status} />}
        </div>
        <p className="text-muted-foreground">
          {[merchant?.contactName, merchant?.contactPhone, merchant?.city].filter(Boolean).join(' · ')}
        </p>
        <p><span className="font-medium">Reason:</span> {entity?.reason || 'Not provided'}</p>
        <p className="text-muted-foreground">
          Approving removes the merchant from the app now. They keep read-only access for 30 days.
        </p>
      </CardContent>
    </Card>
  )
}
