import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { getMerchantFromSession } from '@/lib/merchant-session'
import { activeInStoreBranchWhere } from '@/lib/branch-helpers'
import { branchSelectionFromConfig, withBranchSelection, withChannelDetails } from '@/lib/offers/channel'
import { getLinkableEvergreens } from '@/lib/offers/channel.server'
import { getBranchCoverageStatuses } from '@/lib/offers/visible-merchants'
import { createAuditLog } from '@/services/audit-log.service'

type Context = { params: Promise<{ id: string }> }

function fail(status: number, message: string) {
  return NextResponse.json({ success: false, error: { message } }, { status })
}

/** The signed-in merchant and their active in-store branch, or an error response. */
async function load(context: Context) {
  const merchant = await getMerchantFromSession()
  if (!merchant) return { error: fail(401, 'Unauthorized') }
  const { id } = await context.params
  const branch = await prisma.merchantBranch.findFirst({
    where: { ...activeInStoreBranchWhere(merchant.id), id },
    select: { id: true, name: true, branchType: true },
  })
  if (!branch) return { error: fail(404, 'Active in-store branch not found') }
  const { statuses } = await getBranchCoverageStatuses(merchant.id, [branch])
  return { merchant, branch, covered: statuses.get(branch.id) === 'COVERED' }
}

/** Live Evergreen offers this uncovered branch can be added to. */
export async function GET(_request: NextRequest, context: Context) {
  const ctx = await load(context)
  if (ctx.error) return ctx.error
  const offers = ctx.covered ? [] : await getLinkableEvergreens(ctx.merchant.id)
  return NextResponse.json({ success: true, data: offers.map((o) => ({ id: o.id, title: o.title })) })
}

/** Add this branch to the chosen live Evergreen (live at once). */
export async function POST(request: NextRequest, context: Context) {
  const ctx = await load(context)
  if (ctx.error) return ctx.error
  // One Evergreen per branch.
  if (ctx.covered) return fail(409, 'This branch is already covered by a live Evergreen offer.')

  const body = await request.json().catch(() => null)
  const offer = (await getLinkableEvergreens(ctx.merchant.id)).find((o) => o.id === body?.offerId)
  if (!offer?.redemption) return fail(400, 'Choose one of your live Evergreen offers.')

  const selection = branchSelectionFromConfig(offer.redemption.redemptionType, offer.redemption.configuration)
  const configuration = withChannelDetails(
    withBranchSelection((offer.redemption.configuration ?? {}) as Record<string, unknown>, {
      ...selection,
      allBranches: false,
      branchIds: Array.from(new Set([...selection.branchIds, ctx.branch.id])),
    }),
  )
  const redemptionId = offer.redemption.id
  await prisma.$transaction(async (tx) => {
    await tx.offerRedemption.update({
      where: { id: redemptionId },
      data: { configuration: configuration as Prisma.InputJsonValue },
    })
    await createAuditLog({
      actorType: 'merchant',
      actorId: ctx.merchant.id,
      action: 'BRANCH_LINKED_TO_EVERGREEN',
      entityType: 'merchant_offer',
      entityId: offer.id,
      changes: { branchId: ctx.branch.id, branchName: ctx.branch.name },
    }, tx)
  })

  return NextResponse.json({ success: true })
}
