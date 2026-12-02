import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getCurrentUser } from '@/lib/supabase/server'
import { getMerchantFromSession } from '@/lib/merchant-session'
import { createAuditLog } from '@/services/audit-log.service'
import { channels, collectEmailWarnings, publishBusinessNotification, publishBusinessToAdmins } from '@/services/business-notification.service'
import { createPerfTimer } from '@/lib/perf'
import { findQueueItemId, notifyTeam } from '@/lib/internal-notifications'
import { i06ProfileChangeToReview } from '@/emails/templates/internal'
import { plainFieldList } from '@/emails/templates/merchant'
import { deleteImage } from '@/lib/upload/image'
import { mergeSocialLinks, validateSocialLinks } from '@/lib/social-links'

function unauthorized() {
  return NextResponse.json(
    { success: false, error: { code: 'UNAUTHORIZED', message: 'Unauthorized' } },
    { status: 401 }
  )
}
function notFound(message = 'Merchant not found') {
  return NextResponse.json(
    { success: false, error: { code: 'NOT_FOUND', message } },
    { status: 404 }
  )
}
function badRequest(message: string, details?: Record<string, string>) {
  return NextResponse.json(
    { success: false, error: { code: 'VALIDATION', message, details } },
    { status: 400 }
  )
}
function internalError(error: unknown) {
  console.error('Merchant profile API error:', error)
  return NextResponse.json(
    { success: false, error: { code: 'INTERNAL', message: 'Internal server error' } },
    { status: 500 }
  )
}

const IMMEDIATE_FIELDS = [
  'contactName',
  'contactPhone',
  'description',
  'website',
  'coverImageUrl',
  'socialLinks',
  'businessHours',
  'tags',
] as const

const APPROVAL_FIELDS = ['businessName', 'logoUrl'] as const

type ImmediateField = (typeof IMMEDIATE_FIELDS)[number]
type ApprovalField = (typeof APPROVAL_FIELDS)[number]

export async function GET() {
  const timer = createPerfTimer('GET /api/merchant/profile')
  timer.section('Authentication')
  try {
    const user = await getCurrentUser(timer)
    timer.point('getCurrentUser done, check role')
    if (!user || user.userType !== 'merchant') return unauthorized()
    const merchant = await getMerchantFromSession()
    timer.point('getMerchantFromSession done')
    if (!merchant) return notFound()

    timer.section('Database Queries')
    timer.point('merchant.findUnique + include + _count')
    const profile = await prisma.merchant.findUnique({
      where: { id: merchant.id },
      include: {
         account: { select: { email: true } },  
        category: { select: { id: true, name: true, slug: true, isActive: true } },
        // _count: { select: { offers: true, branches: true, redemptions: true } },
      },
    })
    if (!profile) return notFound()

    // averageRating intentionally removed from this response (deferred decision).
    // Business metrics live in the dedicated /business-overview endpoint.
    const { averageRating: _removedRating, ...profileData } = profile

    timer.section('Serialization')
    timer.point('NextResponse.json')
    timer.end()
    return NextResponse.json({ success: true, data: profileData })
  } catch (error) {
    timer.end()
    return internalError(error)
  }
}

export async function PATCH(request: NextRequest) {
  const timer = createPerfTimer('PATCH /api/merchant/profile')
  timer.section('Authentication')
  try {
    const user = await getCurrentUser(timer)
    timer.point('getCurrentUser done, check role')
    if (!user || user.userType !== 'merchant') return unauthorized()
    const merchant = await getMerchantFromSession()
    timer.point('getMerchantFromSession done')
    if (!merchant) return notFound()

    const body = await request.json()
    const {
      businessName, logoUrl, contactName, contactPhone,
      description, website, coverImageUrl, socialLinks, businessHours, tags, changeReason,
    } = body

    const errors: Record<string, string> = {}
    if (contactName !== undefined && (!contactName || contactName.trim().length < 2)) {
      errors.contactName = 'Contact name is required (min 2 characters)'
    }
    if (website !== undefined && website && !/^https?:\/\//i.test(website)) {
      errors.website = 'Website must be a valid URL (http/https)'
    }
    if (logoUrl !== undefined && logoUrl && !/^https?:\/\//i.test(logoUrl)) {
      errors.logoUrl = 'Logo URL must be a valid URL (http/https)'
    }
    if (socialLinks !== undefined) {
      const socialError = validateSocialLinks(socialLinks)
      if (socialError) errors.socialLinks = socialError
    }
    if (Object.keys(errors).length > 0) return badRequest('Validation failed', errors)

    timer.section('Database Queries')
    timer.point('merchant.findUnique (before snapshot)')
    const before = await prisma.merchant.findUnique({ where: { id: merchant.id } })
    if (!before) return notFound()

    const beforeSnapshot: Record<string, unknown> = {}
    const afterSnapshot: Record<string, unknown> = {}

    for (const f of [...IMMEDIATE_FIELDS, ...APPROVAL_FIELDS]) {
      const newVal = (body as any)[f]
      if (newVal === undefined) continue
      const oldVal = (before as any)[f]
      const a = oldVal === null || oldVal === undefined ? null : oldVal
      const b = newVal === null || newVal === undefined ? null : newVal
      if (JSON.stringify(a) !== JSON.stringify(b)) {
        beforeSnapshot[f] = a
        afterSnapshot[f] = b
      }
    }

    // Social links: merge the incoming partial over what's stored so editing
    // one platform keeps the others, then drop empty values.
    if ('socialLinks' in afterSnapshot) {
      afterSnapshot.socialLinks = (mergeSocialLinks(before.socialLinks, afterSnapshot.socialLinks) ?? null) as any
    }

    const hasImmediateChanges = IMMEDIATE_FIELDS.some((f) => f in afterSnapshot)
    const hasApprovalChanges = APPROVAL_FIELDS.some((f) => f in afterSnapshot)

    if (!hasImmediateChanges && !hasApprovalChanges) {
      timer.end()
      return NextResponse.json({ success: true, data: before, message: 'No changes' })
    }

    if (hasApprovalChanges && !changeReason) {
      return badRequest('A reason is required when changing business name, category, or logo', {
        changeReason: 'Please provide a reason for the requested change',
      })
    }

    // Track old cover image for cleanup after successful DB update
    const oldCoverUrl = before.coverImageUrl

    let changeRequestCreated = false
    await prisma.$transaction(async (tx) => {
      if (hasImmediateChanges) {
        timer.point('merchant.update (immediate fields)')
        const immediateUpdate: Record<string, unknown> = {}
        for (const f of IMMEDIATE_FIELDS) {
          if (f in afterSnapshot) immediateUpdate[f] = afterSnapshot[f]
        }
        await tx.merchant.update({ where: { id: merchant.id }, data: immediateUpdate })
      }

      timer.point('createAuditLog (PROFILE_UPDATED)')
      await createAuditLog({
        actorType: 'merchant',
        actorId: merchant.id,
        action: 'PROFILE_UPDATED',
        entityType: 'merchant',
        entityId: merchant.id,
        changes: { before: beforeSnapshot, after: afterSnapshot } as any,
        metadata: { hasApprovalChanges },
      }, tx)

      if (hasApprovalChanges) {
        timer.point('actionQueueItem.findFirst')
        // Branch-location requests share the PROFILE_EDIT_REQUEST type (they carry
        // metadata.branchId) — they must not block a profile request.
        const openItems = await tx.actionQueueItem.findMany({
          where: { referenceId: merchant.id, referenceType: 'merchant', type: 'PROFILE_EDIT_REQUEST', status: 'PENDING' },
          orderBy: { createdAt: 'desc' },
        })
        const existing = openItems.find((i) => !(i.metadata as Record<string, unknown> | null)?.branchId)

        if (existing) {
          // Merge the new request into the open one instead of dropping it.
          const prev = (existing.metadata as Record<string, any> | null) ?? {}
          const approvalFields = [
            ...new Set([
              ...((prev.approvalFields as string[] | undefined) ?? []),
              ...(APPROVAL_FIELDS as readonly string[]).filter((f) => f in afterSnapshot),
            ]),
          ]
          const requestedFields = { ...(prev.requestedFields ?? {}), ...afterSnapshot }
          const originalValues = { ...beforeSnapshot, ...(prev.originalValues ?? {}) }
          timer.point('actionQueueItem.update (merge into open request)')
          await tx.actionQueueItem.update({
            where: { id: existing.id },
            data: {
              description: `Merchant ${merchant.businessName} requested changes to: ${approvalFields.join(', ')}. Reason: ${changeReason}`,
              metadata: { ...prev, requestedFields, originalValues, approvalFields, reason: changeReason } as any,
            },
          })
          await createAuditLog({
            actorType: 'merchant', actorId: merchant.id, action: 'PROFILE_CHANGE_REQUESTED',
            entityType: 'merchant', entityId: merchant.id,
            changes: { before: beforeSnapshot, after: afterSnapshot } as any,
            metadata: { changeReason, mergedInto: existing.id },
          }, tx)
          changeRequestCreated = true
        } else {
          timer.point('actionQueueItem.create')
          await tx.actionQueueItem.create({
            data: {
              type: 'PROFILE_EDIT_REQUEST',
              title: `Profile change request: ${merchant.businessName}`,
              description: `Merchant ${merchant.businessName} requested changes to: ${(APPROVAL_FIELDS as readonly string[]).filter((f) => f in afterSnapshot).join(', ')}. Reason: ${changeReason}`,
              referenceId: merchant.id, referenceType: 'merchant', merchantId: merchant.id, status: 'PENDING', priority: 2,
              metadata: {
                queueType: 'PROFILE_EDIT_REQUEST', requestedFields: afterSnapshot, originalValues: beforeSnapshot,
                reason: changeReason, approvalFields: (APPROVAL_FIELDS as readonly string[]).filter((f) => f in afterSnapshot),
              } as any,
            },
          })

          timer.point('createAuditLog (PROFILE_CHANGE_REQUESTED)')
          await createAuditLog({
            actorType: 'merchant', actorId: merchant.id, action: 'PROFILE_CHANGE_REQUESTED',
            entityType: 'merchant', entityId: merchant.id,
            changes: { before: beforeSnapshot, after: afterSnapshot } as any,
            metadata: { changeReason },
          }, tx)
          changeRequestCreated = true
        }
      }
    })

    let emailWarnings: string[] = []
    if (changeRequestCreated) {
      const fields = (APPROVAL_FIELDS as readonly string[]).filter((f) => f in afterSnapshot).join(', ')
      emailWarnings = collectEmailWarnings(await publishBusinessNotification({
        type: 'PROFILE_UPDATED',
        title: `Profile change submitted: ${merchant.businessName}`,
        message: 'We received your profile change request. It will be reviewed by our team and you will be notified of the outcome.',
        priority: 'NORMAL',
        recipients: [{ role: 'merchant', id: merchant.id }],
        channels: channels('IN_APP', 'EMAIL'),
        referenceType: 'merchant',
        referenceId: merchant.id,
        metadata: { fields, changeReason },
        emailDetail: `Requested changes: ${fields}`,
      }))
      // I-06: bell + team inbox email.
      await notifyTeam({
        type: 'PROFILE_UPDATED',
        email: i06ProfileChangeToReview({
          itemId: await findQueueItemId(merchant.id, 'PROFILE_EDIT_REQUEST'),
          businessName: merchant.businessName,
          changedFields: plainFieldList((APPROVAL_FIELDS as readonly string[]).filter((f) => f in afterSnapshot)),
        }),
        title: `Profile change request: ${merchant.businessName}`,
        message: `Requested changes: ${fields}`,
        priority: 'NORMAL',
        channels: ['IN_APP'],
        referenceType: 'merchant',
        referenceId: merchant.id,
        metadata: { emailId: 'I-06' },
      })
    }

    // Clean up old images after successful DB update (immediate fields only)
    if (hasImmediateChanges && coverImageUrl !== undefined && oldCoverUrl && coverImageUrl !== oldCoverUrl) {
      deleteImage(oldCoverUrl, { bucket: 'offer-images' }).catch(() => {})
    }

    timer.point('merchant.findUnique (updated)')
    const updated = await prisma.merchant.findUnique({
      where: { id: merchant.id },
      include: {
        category: { select: { id: true, name: true, slug: true, isActive: true } },
        _count: { select: { offers: true, branches: true, redemptions: true } },
      },
    })

    timer.section('Serialization')
    timer.point('NextResponse.json')
    timer.end()
    if (!updated) return notFound()
    const { averageRating: _patchRemovedRating, ...updatedData } = updated
    return NextResponse.json({
      success: true, data: updatedData, requiresApproval: hasApprovalChanges,
      message: hasApprovalChanges
        ? 'Profile updated. Sensitive changes are pending admin approval.'
        : 'Profile updated successfully.',
      emailWarnings,
    })
  } catch (error) {
    timer.end()
    return internalError(error)
  }
}
