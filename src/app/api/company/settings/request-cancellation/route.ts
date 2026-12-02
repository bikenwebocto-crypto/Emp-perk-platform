import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { createAuditLog } from '@/services/audit-log.service'
import { channels, collectEmailWarnings, publishBusinessToCompanyAdmins } from '@/services/business-notification.service'
import { notifyTeam } from '@/lib/internal-notifications'
import { companyCancellationToReview } from '@/emails/templates/internal'
import { getCompanyAdmin, handleApiError } from '../../helpers'

const error = (status: number, code: string, message: string) =>
  NextResponse.json({ success: false, error: { code, message } }, { status })

/** Latest cancellation request, so the settings page can show "pending review". */
export async function GET() {
  try {
    const { company } = await getCompanyAdmin({ allowInactive: true })
    const data = await prisma.companyCancellationRequest.findFirst({
      where: { companyId: company.id },
      orderBy: { createdAt: 'desc' },
    })
    return NextResponse.json({ success: true, data })
  } catch (cause) {
    return handleApiError(cause)
  }
}

/**
 * Files a cancellation REQUEST. The company stays ACTIVE until an admin
 * approves it (PATCH /api/admin/company-cancellation-requests/[id]).
 */
export async function POST(request: NextRequest) {
  try {
    const { company, companyAdmin } = await getCompanyAdmin()
    const body = await request.json().catch(() => ({}))
    const reason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 2000) : ''

    if (reason.length < 10) {
      return error(400, 'VALIDATION', 'Please provide a reason (at least 10 characters)')
    }

    const pending = await prisma.companyCancellationRequest.findFirst({
      where: { companyId: company.id, status: 'PENDING' },
      select: { id: true },
    })
    if (pending) return error(409, 'REQUEST_PENDING', 'A cancellation request is already awaiting review')

    let created
    try {
      created = await prisma.$transaction(async (tx) => {
        const row = await tx.companyCancellationRequest.create({
          data: { companyId: company.id, requestedById: companyAdmin.id, reason },
        })
        await createAuditLog({
          actorType: 'company_admin',
          actorId: companyAdmin.id,
          action: 'CANCELLATION_REQUESTED',
          entityType: 'COMPANY',
          entityId: company.id,
          metadata: { requestId: row.id, requestedBy: companyAdmin.id, reason },
        }, tx)
        return row
      })
    } catch (cause) {
      // Partial unique index: a concurrent submit already created the pending row.
      if (cause && typeof cause === 'object' && 'code' in cause && cause.code === 'P2002') {
        return error(409, 'REQUEST_PENDING', 'A cancellation request is already awaiting review')
      }
      throw cause
    }

    const requestedBy = [companyAdmin.firstName, companyAdmin.lastName].filter(Boolean).join(' ') || company.name
    const now = new Date()
    const team = await notifyTeam({
      email: companyCancellationToReview({
        companyId: company.id, companyName: company.name, requestDate: now, requestedBy, reason,
      }),
      title: `Company cancellation requested: ${company.name}`,
      message: 'Review this request before company access is ended.',
      priority: 'HIGH',
      channels: ['IN_APP'],
      referenceType: 'company_cancellation_request',
      referenceId: created.id,
      metadata: { companyId: company.id, reason, emailId: 'company-cancellation-request' },
    })
    const ack = await publishBusinessToCompanyAdmins(company.id, {
      type: 'SYSTEM',
      title: 'We received your cancellation request',
      message: 'Your request is awaiting review. Your account stays active until it is approved.',
      priority: 'HIGH',
      channels: channels('IN_APP'),
      referenceType: 'company_cancellation_request',
      referenceId: created.id,
    })

    return NextResponse.json(
      {
        success: true,
        data: created,
        message: 'Cancellation request submitted',
        emailWarnings: collectEmailWarnings(team, ack),
      },
      { status: 201 },
    )
  } catch (cause) {
    return handleApiError(cause)
  }
}
