import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getCurrentUser } from '@/lib/supabase/server'
import { createAuditLog, fromCurrentUser } from '@/services/audit-log.service'
import * as mail from '@/emails/templates/merchant'
import type { MerchantEmail } from '@/emails/templates/merchant'
import { merchantEmailBase } from '@/lib/merchant-emails'
import { channels, collectEmailWarnings, publishBusinessNotification, publishBusinessToAdmins } from '@/services/business-notification.service'

function unauthorized() {
  return NextResponse.json(
    { success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } },
    { status: 401 },
  )
}

function notFound(entity: string) {
  return NextResponse.json(
    { success: false, error: { code: 'NOT_FOUND', message: `${entity} not found` } },
    { status: 404 },
  )
}

function badRequest(message: string) {
  return NextResponse.json(
    { success: false, error: { code: 'VALIDATION', message } },
    { status: 400 },
  )
}

function internalError(error: unknown) {
  console.error('Merchant manage error:', error)
  return NextResponse.json(
    { success: false, error: { code: 'INTERNAL', message: 'Internal server error' } },
    { status: 500 },
  )
}

// PATCH /api/admin/merchants/[id]/manage
// Quick-action body: { action: 'priority' | 'feature' | 'homepage' | 'suspend' | 'activate' | 'pause' | 'restore', value?: any }
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await getCurrentUser()
    if (!user || user.userType !== 'admin') return unauthorized()
    if (!user.profileId) return unauthorized()
    const adminId = user.profileId

    const { id } = await params
    const body = await request.json()
    let action = body?.action as string | undefined

    if (!action) return badRequest('action is required')

    const existing = await prisma.merchant.findUnique({ where: { id } })
    if (!existing || existing.deletedAt) return notFound('Merchant')

    // "Reactivate" on a merchant who left Perks & More is a restore (window rules apply).
    if (action === 'activate' && existing.status === 'ARCHIVED' && existing.leftAt) action = 'restore'

    const reason = typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim() : null
    const data: Record<string, unknown> = {}
    let auditLabel = ''
    let auditChanges: Record<string, unknown> = {}

    switch (action) {
      case 'priority': {
        const value = body?.value
        if (typeof value !== 'number' || !Number.isFinite(value)) {
          return badRequest('value must be a number for priority')
        }
        data.displayPriority = Math.max(0, Math.floor(value))
        auditLabel = 'MERCHANT_PRIORITY_CHANGED'
        auditChanges = { from: existing.displayPriority ?? 0, to: data.displayPriority }
        break
      }
      case 'feature': {
        const value = body?.value
        if (typeof value !== 'boolean') return badRequest('value must be a boolean for feature')
        data.isFeatured = value
        auditLabel = value ? 'MERCHANT_FEATURED' : 'MERCHANT_UNFEATURED'
        auditChanges = { isFeatured: value }
        break
      }
      case 'homepage': {
        const value = body?.value
        if (typeof value !== 'boolean') return badRequest('value must be a boolean for homepage')
        data.isHomepageMerchant = value
        auditLabel = value ? 'MERCHANT_HOMEPAGE_ENABLED' : 'MERCHANT_HOMEPAGE_DISABLED'
        auditChanges = { isHomepageMerchant: value }
        break
      }
      case 'suspend': {
        if (!reason) return badRequest('reason is required to suspend a merchant')
        data.status = 'SUSPENDED'
        data.rejectionReason = reason
        auditLabel = 'MERCHANT_SUSPENDED'
        auditChanges = { from: existing.status, to: 'SUSPENDED', reason }
        break
      }
      case 'restore': {
        // Bring back a merchant who left, but only inside the 30-day read-only window.
        if (existing.status !== 'ARCHIVED' || !existing.leftAt) return badRequest('Only a merchant who left Perks & More can be restored')
        if (existing.dataDeletedAt || !existing.readOnlyEndsAt || existing.readOnlyEndsAt.getTime() <= Date.now()) {
          return badRequest('The 30-day read-only window has ended; this merchant can no longer be restored')
        }
        data.status = 'ACTIVE'
        data.leftAt = null
        data.readOnlyEndsAt = null
        auditLabel = 'MERCHANT_RESTORED'
        auditChanges = { from: existing.status, to: 'ACTIVE', leftAt: existing.leftAt }
        break
      }
      case 'activate': {
        if (existing.dataDeletedAt) return badRequest('This merchant\'s data has been deleted and it cannot be reactivated')
        data.status = 'ACTIVE'
        data.approvedAt = existing.approvedAt ?? new Date()
        data.liveAt = existing.liveAt ?? new Date()
        data.onboardingStep = 'COMPLETE'
        auditLabel = 'MERCHANT_ACTIVATED'
        auditChanges = { status: 'ACTIVE' }
        break
      }
      case 'pause': {
        if (!reason) return badRequest('reason is required to pause a merchant')
        data.status = 'PAUSED'
        auditLabel = 'MERCHANT_PAUSED'
        auditChanges = { from: existing.status, to: 'PAUSED', reason }
        break
      }
      default:
        return badRequest(`Unknown action: ${action}`)
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (data.status && data.status !== existing.status) {
        await tx.merchantStatusHistory.create({
          data: {
            merchantId: id,
            fromStatus: existing.status,
            toStatus: data.status as any,
            changedBy: adminId,
            changedByType: 'admin',
            reason,
          },
        })
      }

      const result = await tx.merchant.update({
        where: { id },
        data: data as any,
        select: {
          id: true,
          businessName: true,
          status: true,
          isFeatured: true,
          isHomepageMerchant: true,
          displayPriority: true,
          accountId: true,
        },
      })

      const nextAccountStatus =
        result.status === 'ACTIVE'
          ? 'ACTIVE'
          : result.status === 'PAUSED'
            ? 'INACTIVE'
            : result.status === 'SUSPENDED' || result.status === 'ARCHIVED' || result.status === 'REJECTED'
              ? 'SUSPENDED'
              : result.status === 'PENDING'
                ? 'PENDING'
                : undefined

      if (result.accountId && nextAccountStatus) {
        await tx.account.update({
          where: { authUserId: result.accountId },
          data: { status: nextAccountStatus },
        })
      }

      await createAuditLog(
        fromCurrentUser(user, auditLabel, 'merchant', id, {
          changes: auditChanges,
        }),
        tx,
      )

      return result
    })

    const emailWarnings: string[] = []
    const statusChanged = updated.status !== existing.status
    if (statusChanged && (action === 'suspend' || action === 'activate' || action === 'pause')) {
      const suspended = action === 'suspend'
      const content = {
        suspend: {
          title: `Merchant suspended: ${existing.businessName}`,
          message: 'Your merchant account has been suspended. Your offers are no longer visible. Contact support for details.',
          priority: 'URGENT' as const,
        },
        pause: {
          title: `Merchant account paused: ${existing.businessName}`,
          message: 'Your merchant account has been paused. Your offers are hidden from employees until it is reactivated. Contact support for details.',
          priority: 'HIGH' as const,
        },
        activate: {
          title: `Merchant reactivated: ${existing.businessName}`,
          message: 'Your merchant account is active again. Sign in to manage your offers.',
          priority: 'HIGH' as const,
        },
      }[action]

      // Spec emails: M-19 suspended, M-17 paused, M-20 suspension lifted, M-18 listing live again.
      const base = await merchantEmailBase(id)
      const now = new Date()
      const why = reason ?? 'Not provided'
      let email: MerchantEmail | null = null
      if (action === 'suspend') email = mail.m19AccountSuspended({ ...base, date: now, reason: why })
      else if (action === 'pause') email = mail.m17ListingPaused({ ...base, date: now, reason: why })
      else if (existing.status === 'SUSPENDED') {
        const liveEvergreen = await prisma.merchantOffer.count({
          where: { merchantId: id, deletedAt: null, status: 'LIVE', isForever: true },
        })
        email = mail.m20SuspensionLifted({ ...base, date: now, hasLiveEvergreen: liveEvergreen > 0 })
      } else if (existing.status === 'PAUSED') email = mail.m18ListingLiveAgain({ ...base, date: now })

      emailWarnings.push(...collectEmailWarnings(await publishBusinessNotification({
        email,
        type: action === 'activate' ? 'SYSTEM' : 'COMPANY_DISABLED',
        ...content,
        recipients: [{ role: 'merchant', id }],
        channels: channels('IN_APP', 'PUSH', 'EMAIL'),
        referenceType: 'merchant',
        referenceId: id,
        metadata: { previousStatus: existing.status, status: updated.status, reason },
        emailDetail: reason ? `Reason: ${reason}` : null,
        ...(action === 'activate' ? { actionUrl: '/login', actionLabel: 'Sign in' } : {}),
      })))
      if (suspended) {
        await publishBusinessToAdmins({
          type: 'COMPANY_DISABLED',
          title: `Merchant suspended: ${existing.businessName}`,
          message: 'A merchant account was suspended.',
          priority: 'URGENT',
          channels: channels('IN_APP', 'PUSH', 'EMAIL'),
          referenceType: 'merchant',
          referenceId: id,
          metadata: { previousStatus: existing.status, reason },
        })
      }
    }

    if (action === 'restore') {
      emailWarnings.push(...collectEmailWarnings(await publishBusinessNotification({
        email: null,
        type: 'SYSTEM',
        title: `Welcome back: ${existing.businessName}`,
        message: 'Your merchant account has been restored. Sign in and submit a new evergreen offer for approval to go live again.',
        priority: 'HIGH',
        recipients: [{ role: 'merchant', id }],
        channels: channels('IN_APP'),
        referenceType: 'merchant',
        referenceId: id,
        metadata: { previousStatus: existing.status, status: updated.status },
      })))
    }

    return NextResponse.json({
      success: true,
      data: updated,
      message: `Merchant ${action} updated successfully`,
      emailWarnings,
    })
  } catch (error) {
    return internalError(error)
  }
}
