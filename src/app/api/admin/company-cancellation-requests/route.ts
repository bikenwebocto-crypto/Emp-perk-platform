import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getCurrentUser } from '@/lib/supabase/server'

export async function GET(request: NextRequest) {
  const user = await getCurrentUser()
  if (!user || user.userType !== 'admin') {
    return NextResponse.json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } }, { status: 401 })
  }
  const companyId = request.nextUrl.searchParams.get('companyId') ?? undefined
  const data = await prisma.companyCancellationRequest.findMany({
    where: companyId ? { companyId } : undefined,
    orderBy: { createdAt: 'desc' },
    include: { company: { select: { id: true, name: true, email: true, status: true } } },
  })
  return NextResponse.json({ success: true, data })
}
