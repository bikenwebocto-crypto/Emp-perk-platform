import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getCurrentUser } from '@/lib/supabase/server'

export async function GET() {
  const user = await getCurrentUser()
  if (!user || user.userType !== 'admin') {
    return NextResponse.json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, { status: 401 })
  }
  const data = await prisma.merchantDeactivationRequest.findMany({
    orderBy: { createdAt: 'desc' },
    include: { merchant: { select: { id: true, businessName: true, contactName: true, account: { select: { email: true } } } } },
  })
  return NextResponse.json({ success: true, data })
}
