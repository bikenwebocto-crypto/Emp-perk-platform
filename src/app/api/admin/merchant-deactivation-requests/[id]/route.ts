import { NextRequest, NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/supabase/server'
import { DeactivationReviewError, reviewMerchantDeactivation } from '@/services/merchant-deactivation.service'

const error = (status: number, code: string, message: string) => NextResponse.json({ success: false, error: { code, message } }, { status })

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getCurrentUser()
    if (!user || user.userType !== 'admin' || !user.profileId) return error(401, 'UNAUTHORIZED', 'Unauthorized')
    const { id } = await params
    const body = await request.json()
    const decision = body?.decision
    if (decision !== 'APPROVED' && decision !== 'REJECTED') return error(400, 'VALIDATION', 'decision must be APPROVED or REJECTED')
    const reviewNote = typeof body?.reviewNote === 'string' ? body.reviewNote.trim().slice(0, 2000) : null
    const { updated, emailWarnings } = await reviewMerchantDeactivation(user, id, decision, reviewNote)
    return NextResponse.json({ success: true, data: updated, emailWarnings })
  } catch (cause) {
    if (cause instanceof DeactivationReviewError) return error(cause.status, cause.code, cause.message)
    console.error('Review merchant deactivation request error:', cause)
    return error(500, 'INTERNAL', 'Unable to review deactivation request')
  }
}
