import { notEndedBy } from '@/lib/offers/end-date';
import { isOtherCategoryName, selectableCategoryWhere } from '@/lib/categories';
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { createAuditLog } from "@/services/audit-log.service";
import { DeactivationReviewError, reviewMerchantDeactivation } from "@/services/merchant-deactivation.service";
import { BRANCH_ADDRESS_FIELDS } from "@/lib/branch-helpers";
import { getCurrentUser } from "@/lib/supabase/server";
import { getEntityKindFromReferenceType } from "@/lib/action-queue-types";
import { ensureOfferQRCode } from "@/lib/offer-qr";
import { replaceOverlappingEvergreenBranches, requiredBranchesError, resolveOfferBranches } from "@/lib/offers/channel.server";
import { branchSelectionFromConfig, channelUsesBranches } from "@/lib/offers/channel";
import { isEvergreenOffer, isEvergreenRange } from "@/lib/offers/evergreen";
import * as mail from '@/emails/templates/merchant';
import { merchantEmailBase } from '@/lib/merchant-emails';
import { BUSINESS_NOTIFICATION_TEMPLATES, channels, publishBusinessNotification, publishBusinessToAdmins, publishBusinessToCompanyAdmins, publishBusinessToAllEmployees, collectEmailWarnings } from '@/services/business-notification.service';

/**
 * Attach the in-store branches an offer's card can be used at, so the review
 * screen can list them. allBranches → every active In-store branch of the merchant.
 */
async function withRedemptionBranches<
  T extends { merchantId: string; redemption: { redemptionType: string | null; configuration: unknown } | null } | null,
>(offer: T) {
  if (!offer) return offer;
  const selection = branchSelectionFromConfig(
    offer.redemption?.redemptionType,
    offer.redemption?.configuration,
  );
  if (!channelUsesBranches(selection.channel)) {
    return { ...offer, redemptionChannel: selection.channel, redemptionBranches: [] };
  }
  const redemptionBranches = await resolveOfferBranches(offer.merchantId, selection, {
    id: true,
    name: true,
    addressLine1: true,
    addressLine2: true,
    city: true,
    state: true,
    postalCode: true,
    country: true,
    phone: true,
    isActive: true,
  });
  return {
    ...offer,
    redemptionChannel: selection.channel,
    redemptionAllBranches: selection.allBranches,
    redemptionBranches,
  };
}

function unauthorized() {
  return NextResponse.json(
    {
      success: false,
      error: { code: "UNAUTHORIZED", message: "Unauthorized" },
    },
    { status: 401 },
  );
}

function notFound(message = "Action queue item not found") {
  return NextResponse.json(
    { success: false, error: { code: "NOT_FOUND", message } },
    { status: 404 },
  );
}

function badRequest(message: string) {
  return NextResponse.json(
    { success: false, error: { code: "VALIDATION", message } },
    { status: 400 },
  );
}

function internalError(error: unknown) {
  console.error("Action Queue [id] API error:", error);
  return NextResponse.json(
    {
      success: false,
      error: { code: "INTERNAL", message: "Internal server error" },
    },
    { status: 500 },
  );
}

class OfferApprovalValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OfferApprovalValidationError";
  }
}

class CompanyActivationValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CompanyActivationValidationError";
  }
}

type EntityKind =
  | "MERCHANT"
  | "MERCHANT_OFFER"
  | "COMPANY"
  | "MERCHANT_DEACTIVATION"
  | "ISSUE"
  | "RENEWAL_ALERT"
  | "UNKNOWN";

function isOfferQueue(type: string): boolean {
  return [
    "FIRST_OFFER_APPROVAL",
    "OFFER_APPROVAL",
    "OFFER_REPLACEMENT",
    "OFFER_EDIT",
    "OFFER_REVIEW",
  ].includes(type);
}

async function loadEntity(queueItem: {
                                    id: string;
                                    referenceType: string;
                                    referenceId: string;
                                    type: string;
                                    metadata: any;
                                  }) 
  {
      const meta = (queueItem.metadata as Record<string, unknown> | null) ?? {};
      const kind: EntityKind = getEntityKindFromReferenceType(
        queueItem.referenceType,
      ) as EntityKind;
      const isReplacement = queueItem.type === "OFFER_REPLACEMENT";

      if (isOfferQueue(queueItem.type)) {
        const offerId =
          (meta.offerId as string | undefined) ??
          (meta.newOfferId as string | undefined) ??
          queueItem.referenceId;

        const offer = await prisma.merchantOffer.findFirst({
          where: {
            id: offerId,
            deletedAt: null,
          },
          include: {
            merchant: {
              select: {
                id: true,
                businessName: true,
                status: true,
                logoUrl: true,
                city: true,
                state: true,
                categoryId: true,
                category: { select: { id: true, name: true } },
                contactName: true,
                contactPhone: true,
                description: true,
                website: true,
                addressLine1: true,
                addressLine2: true,
                postalCode: true,
              },
            },
            content: true,
            pricing: true,
            redemption: true,
            capacity: true,
            review: true,
            analytics: true,
            replacesOffer: true,
          },
        });

        if (!offer) {
          return null;
        }

        if (isReplacement && meta.currentOfferId) {
          const currentOffer = await prisma.merchantOffer.findFirst({
            where: {
              id: meta.currentOfferId as string,
              deletedAt: null,
            },
            include: {
              merchant: {
                select: {
                  id: true,
                  businessName: true,
                  status: true,
                  logoUrl: true,
                  city: true,
                  state: true,
                  category: { select: { id: true, name: true } },
                },
              },
              content: { select: { shortDescription: true, description: true, imageUrls: true } },
              pricing: { select: { configuration: true } },
              redemption: { select: { redemptionType: true, configuration: true } },
              capacity: { select: { maxRedemptions: true, redeemedCount: true } },
            },
          });

          return {
            ...(await withRedemptionBranches(offer)),
            currentOffer: await withRedemptionBranches(currentOffer),
          };
        }

        return withRedemptionBranches(offer);
      }

    if (kind === "MERCHANT_OFFER") {
    const offerId =
      (meta.offerId as string | undefined) ??
      (meta.newOfferId as string | undefined) ??
      queueItem.referenceId;
    const offer = await prisma.merchantOffer.findFirst({
      where: { id: offerId, deletedAt: null },
      include: {
        merchant: {
          select: {
            id: true,
            businessName: true,
            status: true,
            logoUrl: true,
            city: true,
            state: true,
            categoryId: true,
            contactName: true,
            contactPhone: true,
            description: true,
            website: true,
            addressLine1: true,
            addressLine2: true,
            postalCode: true,
          },
        },
        content: true,
        pricing: true,
        redemption: true,
        review: true,
        analytics: true,
        replacesOffer: true,
      },
    });

    if (isReplacement && meta.currentOfferId) {
      const currentOffer = await prisma.merchantOffer.findFirst({
        where: { id: meta.currentOfferId as string, deletedAt: null },
        include: {
          merchant: {
            select: {
              id: true,
              businessName: true,
              status: true,
              logoUrl: true,
              city: true,
              state: true,
            },
          },
          content: { select: { shortDescription: true, description: true, imageUrls: true } },
          pricing: { select: { configuration: true } },
          redemption: { select: { redemptionType: true, configuration: true } },
        },
      });
      return {
        ...(await withRedemptionBranches(offer)),
        currentOffer: await withRedemptionBranches(currentOffer),
      };
    }
    return withRedemptionBranches(offer);
  }

  if (kind === "MERCHANT") {
    return prisma.merchant.findUnique({
      where: { id: queueItem.referenceId },
      include: { category: true },
    });
  }



  if (kind === "MERCHANT_DEACTIVATION") {
    return prisma.merchantDeactivationRequest.findUnique({
      where: { id: queueItem.referenceId },
      include: {
        merchant: {
          select: { id: true, businessName: true, status: true, contactName: true, contactPhone: true, city: true },
        },
      },
    });
  }

  if (kind === "COMPANY") {
    return prisma.company.findUnique({
      where: { id: queueItem.referenceId },
      include: {
        billing: true,
        _count: { select: { employees: true } },
      },
    });
  }

  if (kind === "ISSUE") {
    const issueId =
      (meta.issueId as string | undefined) ?? queueItem.referenceId;
    return prisma.issueReport.findUnique({
      where: { id: issueId },
      include: {
        merchant: {
          select: { id: true, businessName: true, status: true, city: true },
        },
        employee: { select: { id: true, firstName: true, lastName: true } },
      },
    });
  }

  if (kind === "RENEWAL_ALERT") {
    const alertId =
      (meta.alertId as string | undefined) ?? queueItem.referenceId;
    return prisma.renewalGamingAlert.findUnique({
      where: { id: alertId },
    });
  }

  return null;
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await getCurrentUser();
    if (!user || user.userType !== "admin") return unauthorized();

    const { id } = await params;

    const queueItem = await prisma.actionQueueItem.findUnique({
      where: { id },
      include: {
        merchant: { select: { id: true, businessName: true } },
      },
    });

    if (!queueItem) return notFound();

    const entity = await loadEntity(queueItem);
    const auditLogs = await prisma.auditLog.findMany({
      where: { entityType: "action_queue", entityId: id },
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        admin: { select: { id: true, firstName: true, lastName: true } },
      },
    });

    // Branch-scoped approvals do not deactivate a merchant-wide Evergreen.
    const liveEvergreen: { id: string; title: string } | null = null;
    const offerEntity = entity as any;

    // For the approve popup: where this Evergreen will be valid. Other
    // Evergreens may cover the remaining branches.
    let evergreenScope: {
      channel: string | null;
      allBranches: boolean;
      branches: string[];
      uncovered: string[];
    } | null = null;
    if (isOfferQueue(queueItem.type) && offerEntity?.id && offerEntity?.merchantId && isEvergreenOffer(offerEntity)) {
      evergreenScope = {
        channel: offerEntity.redemptionChannel ?? null,
        allBranches: !!offerEntity.redemptionAllBranches,
        branches: (offerEntity.redemptionBranches ?? []).map((b: { name: string }) => b.name),
        uncovered: [],
      };
    }

    return NextResponse.json({
      success: true,
      data: { queueItem, entity, auditLogs, liveEvergreen, evergreenScope },
    });
  } catch (error) {
    return internalError(error);
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    // console.log("=========================================");
    // console.log("[ACTION-QUEUE POST] Request received");
    // console.log("=========================================");

    const user = await getCurrentUser();
    // console.log("[ACTION-QUEUE POST] Authenticated user:", {
    //   userId: user?.id,
    //   userType: user?.userType,
    //   profileId: user?.profileId,
    // });
    if (!user || user.userType !== "admin") return unauthorized();

    const { id } = await params;
    const body = await request.json();
    const { action, rejectionReason, remark, edits } = body;

    // console.log("[ACTION-QUEUE POST] Request payload:", {
    //   queueItemId: id,
    //   action,
    //   hasRejectionReason: !!rejectionReason?.trim(),
    //   hasRemark: !!remark?.trim(),
    //   hasEdits: !!edits,
    // });

    if (!action) return badRequest("Action is required");

    const queueItem = await prisma.actionQueueItem.findUnique({
      where: { id },
    });
    if (!queueItem) return notFound();

    console.log("[ACTION-QUEUE POST] Queue item found:", {
      id: queueItem.id,
      type: queueItem.type,
      status: queueItem.status,
      referenceType: queueItem.referenceType,
      referenceId: queueItem.referenceId,
      metadata: queueItem.metadata,
    });

    if (queueItem.status === "COMPLETED" || queueItem.status === "FAILED") {
      console.error(
        "[ACTION-QUEUE POST] ❌ Queue item already finalized. Status:",
        queueItem.status,
      );
      return badRequest("This item has already been finalized");
    }

    if (!user.profileId) return badRequest("Admin profile not found");
    const adminId = user.profileId;
    const now = new Date();
    const emailWarnings: string[] = [];

    // Deactivations are reviewed by the shared service, which also closes this item.
    if (queueItem.type === "MERCHANT_DEACTIVATION") {
      if (action !== "APPROVE" && action !== "REJECT") {
        return badRequest("Deactivation requests can only be approved or rejected");
      }
      const note = typeof rejectionReason === "string" ? rejectionReason.trim().slice(0, 2000) : "";
      if (action === "REJECT" && !note) return badRequest("Rejection reason is required");
      try {
        const result = await reviewMerchantDeactivation(
          user,
          queueItem.referenceId,
          action === "APPROVE" ? "APPROVED" : "REJECTED",
          action === "REJECT" ? note : null,
        );
        return NextResponse.json({
          success: true,
          message: action === "APPROVE" ? "Item approved" : "Item rejected",
          emailWarnings: result.emailWarnings,
        });
      } catch (error) {
        if (error instanceof DeactivationReviewError) return badRequest(error.message);
        throw error;
      }
    }

    if (action === "APPROVE") {
      console.log("[ACTION-QUEUE POST] Action: APPROVE");
      try {
        await performApprove(queueItem, adminId, now, emailWarnings);
      } catch (error) {
        if (error instanceof OfferApprovalValidationError || error instanceof CompanyActivationValidationError) {
          return badRequest(error.message);
        }
        throw error;
      }
      return NextResponse.json({ success: true, message: "Item approved", emailWarnings });
    }

    if (action === "REJECT") {
      if (!rejectionReason?.trim())
        return badRequest("Rejection reason is required");
      await performReject(queueItem, adminId, rejectionReason.trim(), now, emailWarnings);
      return NextResponse.json({ success: true, message: "Item rejected", emailWarnings });
    }

    if (action === "REMARK") {
      if (queueItem.type === "PROFILE_EDIT_REQUEST") {
        return badRequest("Remarks are not supported for profile edit requests");
      }
      if (!remark?.trim()) return badRequest("Remark is required");
      await performRemark(queueItem, adminId, remark.trim());
      return NextResponse.json({ success: true, message: "Remark added" });
    }

    if (action === "EDIT_AND_APPROVE") {
      if (!edits || typeof edits !== "object")
        return badRequest("Edits object is required");
      try {
        await performEditAndApprove(queueItem, adminId, edits, now, emailWarnings);
      } catch (error) {
        if (error instanceof OfferApprovalValidationError || error instanceof CompanyActivationValidationError) {
          return badRequest(error.message);
        }
        throw error;
      }
      return NextResponse.json({
        success: true,
        message: "Item edited and approved",
        emailWarnings,
      });
    }

    return badRequest(`Unknown action: ${action}`);
  } catch (error) {
    return internalError(error);
  }
}

function isForeverOffer(offer: {
  isForever?: boolean | null;
  startDate: Date | string;
  endDate: Date | string | null;
}): boolean {
  return !!offer.isForever || offer.endDate === null || isEvergreenRange(offer.startDate, offer.endDate);
}

async function validateMerchantOfferApproval(
  tx: any,
  merchantId: string,
  upcomingOffer: {
    id: string;
    isForever?: boolean | null;
    startDate: Date | string;
    endDate: Date | string | null;
  },
  options: {
    isReplacement?: boolean;
    replacementTargetId?: string | null;
  } = {},
) {
  await tx.$queryRaw`SELECT id FROM "merchants" WHERE id = ${merchantId} FOR UPDATE`;

  const now = new Date();
  if (upcomingOffer.endDate != null && new Date(upcomingOffer.endDate) <= now) {
    throw new OfferApprovalValidationError(
      "This offer's end date has already passed. Update the end date before approving.",
    );
  }

  // Expiry runs lazily, so an offer can still be LIVE after its endDate.
  // Treat those as expired here so they never block or satisfy the policy.
  const liveOffers = await tx.merchantOffer.findMany({
    where: {
      merchantId,
      deletedAt: null,
      status: "LIVE",
      AND: [notEndedBy(now)],
    },
    select: {
      id: true,
      startDate: true,
      endDate: true,
      isForever: true,
      isFlash: true,
      replacesOfferId: true,
    },
  });

  type LiveOffer = {
    id: string;
    isForever?: boolean | null;
    startDate: Date | string;
    endDate: Date | string | null;
  };
  // Ignore the offer being approved in case it is already LIVE.
  const otherLiveOffers: LiveOffer[] = liveOffers.filter(
    (liveOffer: LiveOffer) => liveOffer.id !== upcomingOffer.id,
  );
  const isUpcomingForeverOffer = isForeverOffer(upcomingOffer);

  let replacementTarget: LiveOffer | null = null;
  if (options.isReplacement && options.replacementTargetId) {
    // otherLiveOffers is already scoped to this merchant and LIVE status.
    replacementTarget =
      otherLiveOffers.find(
        (liveOffer) => liveOffer.id === options.replacementTargetId,
      ) ?? null;
    if (!replacementTarget) {
      throw new OfferApprovalValidationError(
        "The offer being replaced must be a live offer belonging to this merchant.",
      );
    }
  }

  // Live offers that remain after the replacement target is retired.
  const remainingLiveOffers = otherLiveOffers.filter(
    (liveOffer) => liveOffer.id !== replacementTarget?.id,
  );
  const hasLiveForeverOffer = otherLiveOffers.some(isForeverOffer);
  const remainingHasForever = remainingLiveOffers.some(isForeverOffer);

  // Evergreens are branch-scoped: other live ones never block a new one. Any
  // branch overlap is handed over by replaceOverlappingEvergreenBranches.
  if (!isUpcomingForeverOffer && !remainingHasForever) {
    throw new OfferApprovalValidationError(
      hasLiveForeverOffer
        ? "A live Forever offer can only be replaced by another Forever offer."
        : "This merchant must have a live Forever offer before approving a regular or Flash offer.",
    );
  }
}

/** The branches the channel needs (C18) may have been removed since submission, or never existed. */
async function assertOfferBranchesExist(offer: {
  merchantId: string;
  redemption: { redemptionType: string | null; configuration: unknown } | null;
}) {
  if (!offer.redemption) return;
  const { channel } = branchSelectionFromConfig(offer.redemption.redemptionType, offer.redemption.configuration);
  const error = await requiredBranchesError(offer.merchantId, channel);
  if (error) {
    throw new OfferApprovalValidationError(
      `This offer can't be approved until the merchant fixes their branches. ${error}`,
    );
  }
}

async function performApprove(queueItem: any, adminId: string, now: Date, emailWarnings: string[] = []) {
  console.log("========================================");
  console.log("🔍 APPROVE ACTION QUEUE - START");
  console.log("========================================");
  console.log(`[${new Date().toISOString()}] Processing approval`);
  console.log({
    queueId: queueItem.id,
    type: queueItem.type,
    referenceType: queueItem.referenceType,
    referenceId: queueItem.referenceId,
    adminId,
    queueItemStatus: queueItem.status,
    queueItemMetadata: queueItem.metadata,
  });
  console.log("========================================");

  const meta = (queueItem.metadata as Record<string, any> | null) ?? {};

  const previousStatus = queueItem.status;

  try {
    // A replacement submitted from a draft is queued as FIRST_OFFER_APPROVAL
    // with currentOfferId; it must still retire the offer it replaces.
    const approvalType =
      queueItem.type === "FIRST_OFFER_APPROVAL" && meta.currentOfferId
        ? "OFFER_REPLACEMENT"
        : queueItem.type;

    switch (approvalType) {
      /**
       * Merchant application approval
       */
      case "NEW_MERCHANT_APPLICATION": {
        console.log("[NEW_MERCHANT_APPLICATION] Starting merchant approval...");
        console.log(
          `[NEW_MERCHANT_APPLICATION] Reference ID: ${queueItem.referenceId}`,
        );

        const merchant = await prisma.merchant.findUnique({
          where: { id: queueItem.referenceId },
        });

        if (!merchant) {
          console.error(
            `[NEW_MERCHANT_APPLICATION] ❌ Merchant not found: ${queueItem.referenceId}`,
          );
          throw new Error(`Merchant not found: ${queueItem.referenceId}`);
        }

        console.log(`[NEW_MERCHANT_APPLICATION] ✅ Merchant found:`, {
          id: merchant.id,
          businessName: merchant.businessName,
          status: merchant.status,
          email: merchant,
        });

        await prisma.merchant.update({
          where: { id: merchant.id },
          data: {
            status: "ACTIVE",
            approvedAt: now,
            approvedById: adminId,
          },
        });
        console.log(`[NEW_MERCHANT_APPLICATION] ✅ Merchant status updated`);

        await prisma.merchantStatusHistory.create({
          data: {
            merchantId: merchant.id,
            fromStatus: merchant.status,
            toStatus: "ACTIVE",
            changedBy: adminId,
            changedByType: "admin",
            reason: "Approved via action queue",
          },
        });
        console.log(`[NEW_MERCHANT_APPLICATION] ✅ Status history created`);

        break;
      }

      /**
       * First offer approval
       */
      case "FIRST_OFFER_APPROVAL": {
        // Replacement submissions store the offer as `newOfferId`; referenceId
        // is the merchant id for these items, so it is only a last resort.
        const offerId = meta.offerId ?? meta.newOfferId ?? queueItem.referenceId;

        console.log(`[FIRST_OFFER_APPROVAL] Starting offer approval...`);
        console.log(`[FIRST_OFFER_APPROVAL] Offer ID: ${offerId}`);

        const offer = await prisma.merchantOffer.findFirst({
          where: { id: offerId, deletedAt: null },
          include: {
            redemption: { select: { redemptionType: true, configuration: true } },
            merchant: { select: { category: { select: { name: true, isActive: true } } } },
          },
        });

        if (!offer) {
          console.error(`[FIRST_OFFER_APPROVAL] ❌ Offer not found or was deleted: ${offerId}`);
          throw new Error(`Offer not found or was deleted: ${offerId}`);
        }
        if (!offer.merchant.category?.isActive || isOtherCategoryName(offer.merchant.category.name)) {
          throw new OfferApprovalValidationError(
            'Assign an active platform category to the merchant before approving this offer.',
          );
        }

        await assertOfferBranchesExist(offer);

        console.log(`[FIRST_OFFER_APPROVAL] ✅ Offer found:`, {
          id: offer.id,
          title: offer.title,
          status: offer.status,
          merchantId: offer.merchantId,
        });

        const replacedEvergreen: { id: string; title: string } | null = null;
        await prisma.$transaction(async (tx) => {
          if (isEvergreenOffer(offer)) {
            await tx.$queryRaw`SELECT id FROM "merchants" WHERE id = ${offer.merchantId} FOR UPDATE`;
          }

          await validateMerchantOfferApproval(
            tx,
            offer.merchantId,
            {
              id: offer.id,
              isForever: offer.isForever,
              startDate: offer.startDate,
              endDate: offer.endDate,
            },
            {
              isReplacement: false,
              replacementTargetId: null,
            },
          );

          if (isEvergreenOffer(offer)) {
            await replaceOverlappingEvergreenBranches(tx, offer.merchantId, offer);
            // Do not report an offer-wide replacement: an older Evergreen may
            // still be live for its remaining branches.
            await tx.offerReplacementRequest.updateMany({
              where: { newOfferId: offer.id, status: { in: ["PENDING", "AWAITING_APPROVAL"] } },
              data: { status: "APPROVED", adminId, reviewedAt: now },
            });
          }
          await tx.merchantOffer.update({
            where: { id: offer.id },
            data: {
              status: "LIVE",
              liveAt: now,
              reviewedAt: now,
            },
          });

          await tx.offerReview.upsert({
            where: { offerId: offer.id },
            create: {
              offerId: offer.id,
              reviewedBy: adminId,
              reviewedAt: now,
            },
            update: {
              reviewedBy: adminId,
              reviewedAt: now,
            },
          });
        });
        console.log(`[FIRST_OFFER_APPROVAL] ✅ Offer updated to LIVE`);

        // Generate QR for IN_STORE_QR offers upon approval
        console.log('[FIRST_OFFER_APPROVAL] offer.redemptionType:', offer.redemption?.redemptionType);
        if (offer.redemption?.redemptionType === 'IN_STORE_QR') {
          console.log('[FIRST_OFFER_APPROVAL] ✅ IN_STORE_QR detected, triggering QR generation for offer:', offer.id);
          ensureOfferQRCode(offer.id).catch((err) =>
            console.error('[FIRST_OFFER_APPROVAL] QR generation failed:', err),
          )
        } else {
          console.log('[FIRST_OFFER_APPROVAL] ⏭️ Skipping QR (redemptionType !== IN_STORE_QR):', offer.redemption?.redemptionType);
        }

        await prisma.merchant.update({
          where: { id: offer.merchantId },
          data: {
            status: "ACTIVE",
            approvedAt: now,
            approvedById: adminId,
          },
        });
        console.log(`[FIRST_OFFER_APPROVAL] ✅ Merchant updated to ACTIVE`);

        const replaced = replacedEvergreen as { id: string; title: string } | null;

        // Spec email: M-09 flash approved, M-11 evergreen replaced, M-07 first evergreen live.
        const base = await merchantEmailBase(offer.merchantId);
        const approvalEmail = offer.isFlash && offer.startDate && offer.endDate
          ? mail.m09FlashApproved({ ...base, offerId: offer.id, offerTitle: offer.title, start: offer.startDate, end: offer.endDate })
          : replaced
            ? mail.m11ReplacementLive({ ...base, newOfferId: offer.id, newOfferTitle: offer.title, oldOfferTitle: replaced.title })
            : isEvergreenOffer(offer)
              ? mail.m07YouAreLive({ ...base, offerId: offer.id, offerTitle: offer.title, liveDate: now })
              : null;

        emailWarnings.push(...collectEmailWarnings(await publishBusinessNotification({
          ...BUSINESS_NOTIFICATION_TEMPLATES.offerApproved(offer.title),
          recipients: [{ role: 'merchant', id: offer.merchantId }],
          channels: channels('IN_APP', 'PUSH', 'EMAIL'),
          referenceType: 'merchant_offer',
          referenceId: offer.id,
          metadata: { approvedBy: adminId },
          actionUrl: `/merchant/offers/${offer.id}`,
          actionLabel: 'View offer',
          email: approvalEmail,
        })));

        if (replaced) {
          await publishBusinessNotification({
            type: 'OFFER_REPLACED',
            title: `Evergreen offer replaced: ${replaced.title}`,
            message: `Your Evergreen offer "${offer.title}" is now live. Your previous Evergreen offer "${replaced.title}" is now inactive.`,
            priority: 'HIGH',
            recipients: [{ role: 'merchant', id: offer.merchantId }],
            channels: channels('IN_APP', 'PUSH'),
            referenceType: 'merchant_offer',
            referenceId: offer.id,
            metadata: { replacedOfferId: replaced.id, approvedBy: adminId },
          });
        }

        // Event: New Offer Published — broadcast to all active employees.
        // Individual employees can opt out via notification preferences.
        await publishBusinessToAllEmployees({
          ...BUSINESS_NOTIFICATION_TEMPLATES.offerNowLive(offer.title),
          channels: channels('IN_APP', 'PUSH'),
          referenceType: 'merchant_offer',
          referenceId: offer.id,
          metadata: { merchantId: offer.merchantId, approvedBy: adminId },
        });

        break;
      }

      /**
       * Replacement offer approval
       */
      case "OFFER_REPLACEMENT": {
        const newOfferId =
          meta.newOfferId ?? meta.offerId ?? queueItem.referenceId;

        console.log(
          `[OFFER_REPLACEMENT] Starting replacement offer approval...`,
        );
        console.log(`[OFFER_REPLACEMENT] New Offer ID: ${newOfferId}`);

        const newOffer = await prisma.merchantOffer.findFirst({
          where: { id: newOfferId, deletedAt: null },
          include: {
            redemption: { select: { redemptionType: true, configuration: true } },
            merchant: { select: { category: { select: { name: true, isActive: true } } } },
          },
        });

        if (!newOffer) {
          console.error(
            `[OFFER_REPLACEMENT] ❌ Replacement offer not found or was deleted: ${newOfferId}`,
          );
          throw new Error(`Replacement offer not found or was deleted: ${newOfferId}`);
        }
        if (!newOffer.merchant.category?.isActive || isOtherCategoryName(newOffer.merchant.category.name)) {
          throw new OfferApprovalValidationError(
            'Assign an active platform category to the merchant before approving this offer.',
          );
        }

        await assertOfferBranchesExist(newOffer);

        console.log(`[OFFER_REPLACEMENT] ✅ New offer found:`, {
          id: newOffer.id,
          title: newOffer.title,
          status: newOffer.status,
          merchantId: newOffer.merchantId,
          replacesOfferId: newOffer.replacesOfferId,
        });

        const oldOfferId = meta.currentOfferId ?? newOffer.replacesOfferId;

        await prisma.$transaction(async (tx) => {
          if (isEvergreenOffer(newOffer)) {
            // Serialise the branch hand-off with every other Evergreen approval.
            await tx.$queryRaw`SELECT id FROM "merchants" WHERE id = ${newOffer.merchantId} FOR UPDATE`;
          }
          await validateMerchantOfferApproval(
            tx,
            newOffer.merchantId,
            {
              id: newOffer.id,
              isForever: newOffer.isForever,
              startDate: newOffer.startDate,
              endDate: newOffer.endDate,
            },
            {
              isReplacement: !!oldOfferId,
              replacementTargetId: oldOfferId ?? null,
            },
          );

          // The replaced offer is always archived, whichever branches the new one
          // covers. Done first, so the hand-over below skips it and its branch
          // list stays as it was.
          if (oldOfferId) {
            await tx.merchantOffer.update({ where: { id: oldOfferId }, data: { status: "ARCHIVED" } });
          }

          if (isEvergreenOffer(newOffer)) {
            await replaceOverlappingEvergreenBranches(tx, newOffer.merchantId, newOffer);
          }

          await tx.merchantOffer.update({
            where: { id: newOffer.id },
            data: {
              status: "LIVE",
              liveAt: now,
              reviewedAt: now,
            },
          });

          await tx.offerReview.upsert({
            where: { offerId: newOffer.id },
            create: {
              offerId: newOffer.id,
              reviewedBy: adminId,
              reviewedAt: now,
            },
            update: {
              reviewedBy: adminId,
              reviewedAt: now,
            },
          });

          await tx.offerReplacementRequest.updateMany({
            where: { newOfferId: newOffer.id, status: { in: ["PENDING", "AWAITING_APPROVAL"] } },
            data: { status: "APPROVED", adminId, reviewedAt: now },
          });
        });
        console.log(
          `[OFFER_REPLACEMENT] ✅ Replacement offer activated: ${newOffer.id}`,
        );

        // Spec email M-11 Replacement live.
        const oldOffer = oldOfferId
          ? await prisma.merchantOffer.findUnique({ where: { id: oldOfferId }, select: { title: true } })
          : null;
        emailWarnings.push(...collectEmailWarnings(await publishBusinessNotification({
          ...BUSINESS_NOTIFICATION_TEMPLATES.offerApproved(newOffer.title),
          recipients: [{ role: 'merchant', id: newOffer.merchantId }],
          channels: channels('IN_APP', 'PUSH', 'EMAIL'),
          referenceType: 'merchant_offer',
          referenceId: newOffer.id,
          metadata: { replacedOfferId: oldOfferId ?? null, approvedBy: adminId },
          actionUrl: `/merchant/offers/${newOffer.id}`,
          actionLabel: 'View offer',
          email: mail.m11ReplacementLive({
            ...(await merchantEmailBase(newOffer.merchantId)),
            newOfferId: newOffer.id,
            newOfferTitle: newOffer.title,
            oldOfferTitle: oldOffer?.title ?? 'your previous offer',
          }),
        })));
        await publishBusinessToAdmins({
          type: 'OFFER_REPLACED',
          title: `Offer replaced: ${newOffer.title}`,
          message: 'A replacement offer was approved and is now live.',
          priority: 'HIGH',
          channels: channels('IN_APP', 'PUSH'),
          referenceType: 'merchant_offer',
          referenceId: newOffer.id,
          metadata: { replacedOfferId: oldOfferId ?? null, approvedBy: adminId },
        });

        // Event: New Offer Published — the replacement offer is now live.
        await publishBusinessToAllEmployees({
          ...BUSINESS_NOTIFICATION_TEMPLATES.offerNowLive(newOffer.title),
          channels: channels('IN_APP', 'PUSH'),
          referenceType: 'merchant_offer',
          referenceId: newOffer.id,
          metadata: {
            merchantId: newOffer.merchantId,
            replacedOfferId: oldOfferId ?? null,
            approvedBy: adminId,
          },
        });

        // Generate QR for IN_STORE_QR replacement offers
        console.log('[OFFER_REPLACEMENT] newOffer.redemptionType:', newOffer.redemption?.redemptionType);
        if (newOffer.redemption?.redemptionType === 'IN_STORE_QR') {
          console.log('[OFFER_REPLACEMENT] ✅ IN_STORE_QR detected, triggering QR generation for new offer:', newOffer.id);
          ensureOfferQRCode(newOffer.id).catch((err) =>
            console.error('[OFFER_REPLACEMENT] QR generation failed:', err),
          )
        } else {
          console.log('[OFFER_REPLACEMENT] ⏭️ Skipping QR (redemptionType !== IN_STORE_QR):', newOffer.redemption?.redemptionType);
        }

        break;
      }

      /**
       * Company activation
       */
      case "COMPANY_ACTIVATION": {
        console.log(`[COMPANY_ACTIVATION] Starting company activation...`);
        console.log(
          `[COMPANY_ACTIVATION] Reference ID: ${queueItem.referenceId}`,
        );

        const company = await prisma.company.findUnique({
          where: { id: queueItem.referenceId },
        });

        if (!company) {
          console.error(
            `[COMPANY_ACTIVATION] ❌ Company not found: ${queueItem.referenceId}`,
          );
          throw new Error(`Company not found: ${queueItem.referenceId}`);
        }

        console.log(`[COMPANY_ACTIVATION] ✅ Company found:`, {
          id: company.id,
          name: company.name,
          status: company.status,
          email: company.email,
        });

        if (company.status === "PENDING") {
          await prisma.company.update({
            where: { id: company.id },
            data: { status: "APPROVED_PENDING_PAYMENT" },
          });
          console.log(`[COMPANY_ACTIVATION] ✅ Company approved; awaiting payment`);

          await prisma.companyStatusHistory.create({
            data: {
              companyId: company.id,
              fromStatus: company.status,
              toStatus: "APPROVED_PENDING_PAYMENT",
              changedBy: adminId,
              changedByType: "admin",
              reason: "Approved via action queue; awaiting payment confirmation",
            },
          });
          console.log(`[COMPANY_ACTIVATION] ✅ Status history created`);
        } else if (company.status !== "APPROVED_PENDING_PAYMENT" && company.status !== "ACTIVE") {
          throw new CompanyActivationValidationError("Company is no longer pending approval.");
        }

        break;
      }

  /**
 * Profile edit request approval (Merchant Profile Changes)
 */
case "PROFILE_EDIT_REQUEST": {
  if (meta.branchId) {
    await approveBranchLocationChange(queueItem, meta, adminId, emailWarnings);
    break;
  }
  console.log(`[PROFILE_EDIT_REQUEST] Starting profile edit approval...`);
  console.log(`[PROFILE_EDIT_REQUEST] Reference ID: ${queueItem.referenceId}`);
  console.log(`[PROFILE_EDIT_REQUEST] Meta:`, meta);

  const merchant = await prisma.merchant.findUnique({
    where: { id: queueItem.referenceId },
  });

  if (!merchant) {
    console.error(`[PROFILE_EDIT_REQUEST] ❌ Merchant not found: ${queueItem.referenceId}`);
    throw new Error(`Merchant not found: ${queueItem.referenceId}`);
  }

  console.log(`[PROFILE_EDIT_REQUEST] ✅ Merchant found:`, {
    id: merchant.id,
    businessName: merchant.businessName,
    status: merchant.status,
    logoUrl: merchant.logoUrl,
    categoryId: merchant.categoryId,
  });

  const requestedFields = meta.requestedFields || {};
  const originalValues = meta.originalValues || {};
  const approvalFields = meta.approvalFields || [];

  const ALLOWED_FIELDS = [
    'businessName',
    'categoryId',
    'logoUrl',
    'coverImageUrl',
    'description',
    'website',
    'contactName',
    'contactPhone',
    'socialLinks',
    'businessHours',
    'tags',
  ];

  const validFields = approvalFields.filter((field: string) =>
    ALLOWED_FIELDS.includes(field) && Object.keys(merchant).includes(field)
  );

  if (validFields.includes('categoryId') && requestedFields.categoryId != null) {
    const category = await prisma.category.findFirst({
      where: { id: requestedFields.categoryId, ...selectableCategoryWhere },
      select: { id: true },
    });
    if (!category) {
      throw new OfferApprovalValidationError('Select an active platform category for the merchant.')
    }
  }

  console.log(`[PROFILE_EDIT_REQUEST] Valid fields to update:`, validFields);

  // Build update data and simplified changes
  const updateData: Record<string, any> = {};
  const simplifiedChanges: Record<string, any> = {};

for (const field of validFields) {
  if (requestedFields[field] !== undefined) {
    const originalValue = originalValues[field] ?? (merchant as any)[field];
    const newValue = requestedFields[field];
    
    // Normalize values for comparison (handle null/undefined/empty string)
    const normalizedOriginal = originalValue || null;
    const normalizedNew = newValue || null;
    
    // Log for debugging
    console.log(`[PROFILE_EDIT_REQUEST] Field: ${field}`);
    console.log(`  Original: ${normalizedOriginal}`);
    console.log(`  New: ${normalizedNew}`);
    console.log(`  Equal: ${normalizedOriginal === normalizedNew}`);
    
    // Only store if actually changed
    if (normalizedOriginal !== normalizedNew) {
      updateData[field] = newValue;
      
      simplifiedChanges[field] = {
        from: originalValue ? 'changed' : 'null',
        to: newValue ? 'changed' : 'null',
        fieldType: typeof newValue,
      };
    }
  }
}

  if (Object.keys(updateData).length === 0) {
    console.warn(`[PROFILE_EDIT_REQUEST] ⚠️ No fields to update`);
    throw new Error('No fields to update');
  }

  console.log(`[PROFILE_EDIT_REQUEST] Simplified changes:`, simplifiedChanges);

  // Update merchant
  await prisma.merchant.update({
    where: { id: merchant.id },
    data: updateData,
  });
  console.log(`[PROFILE_EDIT_REQUEST] ✅ Merchant updated`);

  // ✅ Store simplified changes as JSON string (small data)
  const changesJSON = JSON.stringify({
    fields: Object.keys(simplifiedChanges),
    changes: simplifiedChanges,
    reason: meta.reason || "Profile edit approved via action queue",
    timestamp: new Date().toISOString(),
  });

  console.log(`[PROFILE_EDIT_REQUEST] Changes JSON (length: ${changesJSON.length}):`, changesJSON);

  // Create status history with simplified changes
  await prisma.merchantStatusHistory.create({
    data: {
      merchantId: merchant.id,
      fromStatus: merchant.status,
      toStatus: merchant.status,
      changedBy: adminId,
      changedByType: "admin",
      reason: meta.reason || "Profile edit approved via action queue",
    },
  });
  console.log(`[PROFILE_EDIT_REQUEST] ✅ Status history created with simplified changes`);

  emailWarnings.push(...collectEmailWarnings(await publishBusinessNotification({
    type: 'PROFILE_UPDATED',
    title: 'Your profile change request was approved',
    message: `Updated: ${Object.keys(updateData).join(', ')}`,
    priority: 'NORMAL',
    recipients: [{ role: 'merchant', id: merchant.id }],
    channels: channels('IN_APP', 'EMAIL'),
    referenceType: 'merchant',
    referenceId: merchant.id,
    metadata: { approvedBy: adminId, queueItemId: queueItem.id },
    emailDetail: `Updated: ${Object.keys(updateData).join(', ')}`,
    actionUrl: '/merchant/profile',
    actionLabel: 'View change requests',
    // Spec M-15 Profile update live.
    email: mail.m15ProfileUpdateLive({
      ...(await merchantEmailBase(merchant.id)),
      changedFields: mail.plainFieldList(Object.keys(updateData)),
    }),
  })));

  break;
}
      /**
       * Issue resolution
       */
      case "ISSUE_REVIEW": {
        const issueId = meta.issueId ?? queueItem.referenceId;

        console.log(`[ISSUE_REVIEW] Starting issue resolution...`);
        console.log(`[ISSUE_REVIEW] Issue ID: ${issueId}`);

        const issue = await prisma.issueReport.findUnique({
          where: { id: issueId },
        });

        if (!issue) {
          console.error(`[ISSUE_REVIEW] ❌ Issue not found: ${issueId}`);
          throw new Error(`Issue not found: ${issueId}`);
        }

        console.log(`[ISSUE_REVIEW] ✅ Issue found:`, {
          id: issue.id,
          status: issue.status,
          type: (issue as any)?.type,
        });

        await prisma.issueReport.update({
          where: { id: issueId },
          data: {
            status: "RESOLVED",
            resolvedAt: now,
            adminId,
          },
        });
        console.log(`[ISSUE_REVIEW] ✅ Issue resolved: ${issueId}`);

        break;
      }

      /**
       * Renewal alert
       */
      case "RENEWAL_ALERT": {
        const alertId = meta.alertId ?? queueItem.referenceId;

        console.log(`[RENEWAL_ALERT] Starting renewal alert dismissal...`);
        console.log(`[RENEWAL_ALERT] Alert ID: ${alertId}`);

        const alert = await prisma.renewalGamingAlert.findUnique({
          where: { id: alertId },
        });

        if (!alert) {
          console.error(`[RENEWAL_ALERT] ❌ Alert not found: ${alertId}`);
          throw new Error(`Alert not found: ${alertId}`);
        }

        console.log(`[RENEWAL_ALERT] ✅ Alert found:`, {
          id: alert.id,
          isDismissed: alert.isDismissed,
        });

        await prisma.renewalGamingAlert.update({
          where: { id: alertId },
          data: {
            isDismissed: true,
          },
        });
        console.log(`[RENEWAL_ALERT] ✅ Alert dismissed: ${alertId}`);

        break;
      }

      default: {
        console.error(
          `[UNSUPPORTED] ❌ Unsupported queue type: ${queueItem.type}`,
        );
        throw new Error(`Unsupported queue type: ${queueItem.type}`);
      }
    }

    console.log(`[ACTION] Updating queue item to COMPLETED...`);
    await prisma.$transaction(async (tx) => {
      await tx.actionQueueItem.update({
        where: { id: queueItem.id },
        data: {
          status: "COMPLETED",
          completedAt: now,
          metadata: {
            ...(queueItem.metadata ?? {}),
            approvedAt: now.toISOString(),
            approvedBy: adminId,
          },
        },
      });

      await createAuditLog({
        actorType: "admin",
        actorId: adminId,
        action: "ACTION_QUEUE_APPROVED",
        // Must match the read-side filter in the audit log API.
        entityType: "action_queue",
        entityId: queueItem.id,
        changes: {
          from: previousStatus,
          to: "COMPLETED",
          queueType: queueItem.type,
        } as any,
      }, tx);
    });
    console.log(`[ACTION] ✅ Queue item updated to COMPLETED`);
    console.log(`[AUDIT] ✅ Audit log created`);
    console.log("========================================");
    console.log(`✅ APPROVE ACTION QUEUE - SUCCESS`);
    console.log(`Queue ${queueItem.id} completed successfully`);
    console.log("========================================");
  } catch (error) {
    console.error("========================================");
    console.error(`❌ APPROVE ACTION QUEUE - ERROR`);
    console.error("========================================");
    console.error(`[${new Date().toISOString()}] Error occurred`);
    console.error(`Queue ID: ${queueItem.id}`);
    console.error(`Queue Type: ${queueItem.type}`);
    console.error(`Reference ID: ${queueItem.referenceId}`);
    console.error(`Admin ID: ${adminId}`);
    console.error(`Error:`, error);
    console.error(
      `Error stack:`,
      error instanceof Error ? error.stack : "No stack trace",
    );
    console.error("========================================");
    throw error;
  }
}

/**
 * Apply a held branch address change. Items created before changes were held
 * have no requestedFields: their change is already live, so there is nothing to write.
 */
async function approveBranchLocationChange(
  queueItem: any,
  meta: Record<string, any>,
  adminId: string,
  emailWarnings: string[],
) {
  const merchantId: string = queueItem.merchantId ?? queueItem.referenceId;
  const requested = (meta.requestedFields ?? {}) as Record<string, unknown>;
  const data: Record<string, unknown> = {};
  for (const field of BRANCH_ADDRESS_FIELDS) {
    if (field in requested) data[field] = requested[field] === "" ? null : requested[field];
  }

  if (Object.keys(data).length > 0) {
    const result = await prisma.merchantBranch.updateMany({
      where: { id: meta.branchId, merchantId, deletedAt: null },
      data,
    });
    if (result.count === 0) {
      throw new OfferApprovalValidationError("This branch no longer exists. Reject the request instead.");
    }
  }

  emailWarnings.push(...collectEmailWarnings(await publishBusinessNotification({
    type: 'PROFILE_UPDATED',
    title: `Your branch "${meta.branchName}" location change was approved`,
    message: 'The new location is now live.',
    priority: 'NORMAL',
    recipients: [{ role: 'merchant', id: merchantId }],
    channels: channels('IN_APP', 'EMAIL'),
    referenceType: 'merchant_branch',
    referenceId: meta.branchId,
    metadata: { approvedBy: adminId, queueItemId: queueItem.id },
  })));
}

async function performReject(
  queueItem: any,
  adminId: string,
  rejectionReason: string,
  now: Date,
  emailWarnings: string[] = [],
) {
  // Offer queue items are always offers, whatever referenceType they were
  // created with (some replacement items carry referenceType "merchant", which
  // would otherwise reject the whole merchant).
  const kind: EntityKind = (
    queueItem.type === "OFFER_REPLACEMENT" || queueItem.type === "FIRST_OFFER_APPROVAL"
      ? "MERCHANT_OFFER"
      : getEntityKindFromReferenceType(queueItem.referenceType)
  ) as EntityKind;
  const meta = (queueItem.metadata as Record<string, unknown> | null) ?? {};
  const previousStatus = queueItem.status;

  if (queueItem.type === "PROFILE_EDIT_REQUEST") {
    // A rejected change request only closes the request: the merchant keeps
    // its current status and profile. (referenceType is "merchant", so without
    // this branch the whole merchant would be marked REJECTED.)
    const merchantId = queueItem.merchantId ?? queueItem.referenceId;
    const subject = meta.branchName ? `branch "${meta.branchName}" location` : "profile";
    emailWarnings.push(...collectEmailWarnings(await publishBusinessNotification({
      type: 'PROFILE_UPDATED',
      title: `Your ${subject} change request was rejected`,
      message: `Reason: ${rejectionReason}`,
      priority: 'NORMAL',
      recipients: [{ role: 'merchant', id: merchantId }],
      channels: channels('IN_APP', 'EMAIL'),
      referenceType: 'merchant',
      referenceId: merchantId,
      metadata: { rejectedBy: adminId, rejectionReason, queueItemId: queueItem.id },
      emailDetail: `Reason: ${rejectionReason}`,
      actionUrl: '/merchant/profile',
      actionLabel: 'View change requests',
      // Spec M-16 Profile update not approved.
      email: mail.m16ProfileUpdateNotApproved({
        ...(await merchantEmailBase(merchantId)),
        changedFields: meta.branchName
          ? `the location of branch "${meta.branchName}"`
          : mail.plainFieldList(Object.keys((meta.changes as Record<string, unknown> | undefined) ?? {})) || 'your profile',
        reason: rejectionReason || 'Not provided',
      }),
    })));
  } else if (kind === "MERCHANT_OFFER") {
    const offerId =
      (meta.offerId as string | undefined) ??
      (meta.newOfferId as string | undefined) ??
      queueItem.referenceId;
    const offer = await prisma.merchantOffer.findFirst({
      where: { id: offerId, deletedAt: null },
    });
    if (offer) {
      await prisma.$transaction(async (tx) => {
        await tx.merchantOffer.update({
          where: { id: offer.id },
          data: {
            status: "REJECTED",
            reviewedAt: now,
          },
        });

        await tx.offerReview.upsert({
          where: { offerId: offer.id },
          create: {
            offerId: offer.id,
            reviewedBy: adminId,
            reviewedAt: now,
            rejectionReason: rejectionReason ?? null,
          },
          update: {
            reviewedBy: adminId,
            reviewedAt: now,
            rejectionReason: rejectionReason ?? null,
          },
        });

        await tx.offerReplacementRequest.updateMany({
          where: { newOfferId: offer.id, status: { in: ["PENDING", "AWAITING_APPROVAL"] } },
          data: {
            status: "REJECTED",
            adminId,
            adminNotes: rejectionReason ?? null,
            reviewedAt: now,
          },
        });
      });
      if (offer) {
        // Spec email: M-12 replacement, M-10 flash, M-08 evergreen not approved.
        const base = await merchantEmailBase(offer.merchantId);
        const reason = rejectionReason || 'Not provided';
        const oldOffer = offer.replacesOfferId
          ? await prisma.merchantOffer.findUnique({ where: { id: offer.replacesOfferId }, select: { title: true } })
          : null;
        const rejectionEmail = oldOffer
          ? mail.m12ReplacementNotApproved({ ...base, newOfferId: offer.id, newOfferTitle: offer.title, oldOfferTitle: oldOffer.title, reason })
          : offer.isFlash
            ? mail.m10FlashNotApproved({ ...base, offerId: offer.id, offerTitle: offer.title, reason })
            : isEvergreenOffer(offer)
              ? mail.m08EvergreenNeedsChange({ ...base, offerId: offer.id, offerTitle: offer.title, reason })
              : null;
        emailWarnings.push(...collectEmailWarnings(await publishBusinessNotification({
          email: rejectionEmail,
          ...BUSINESS_NOTIFICATION_TEMPLATES.offerRejected(offer.title),
          recipients: [{ role: 'merchant', id: offer.merchantId }],
          channels: channels('IN_APP', 'PUSH', 'EMAIL'),
          referenceType: 'merchant_offer',
          referenceId: offer.id,
          metadata: { rejectedBy: adminId, rejectionReason },
          emailDetail: rejectionReason ? `Reason: ${rejectionReason}` : null,
          actionUrl: `/merchant/offers/${offer.id}`,
          actionLabel: 'Review offer',
        })));
      }
    }
  } else if (kind === "MERCHANT") {
    const merchant = await prisma.merchant.findUnique({
      where: { id: queueItem.referenceId },
    });
      if (merchant) {
      await prisma.merchant.update({
        where: { id: merchant.id },
        data: { status: "REJECTED", rejectionReason },
        });
        emailWarnings.push(...collectEmailWarnings(await publishBusinessNotification({
          type: 'MERCHANT_REJECTED',
          title: `Merchant rejected: ${merchant.businessName}`,
          message: 'Your merchant registration was rejected. Review the provided reason for details.',
          priority: 'HIGH',
          recipients: [{ role: 'merchant', id: merchant.id }],
          channels: channels('IN_APP', 'PUSH', 'EMAIL'),
          referenceType: 'merchant',
          referenceId: merchant.id,
          metadata: { rejectedBy: adminId, rejectionReason },
          emailDetail: rejectionReason ? `Reason: ${rejectionReason}` : null,
        })));
    }
  } else if (kind === "COMPANY") {
    await prisma.company.update({
      where: { id: queueItem.referenceId },
      data: { status: "SUSPENDED" },
    });
    emailWarnings.push(...collectEmailWarnings(await publishBusinessToCompanyAdmins(queueItem.referenceId, {
      type: 'COMPANY_DISABLED',
      title: 'Company access suspended',
      message: 'Your company account has been suspended. Contact support for details.',
      priority: 'HIGH',
      channels: channels('IN_APP', 'PUSH', 'EMAIL'),
      referenceType: 'company',
      referenceId: queueItem.referenceId,
      metadata: { rejectedBy: adminId, rejectionReason },
      emailDetail: rejectionReason ? `Reason: ${rejectionReason}` : null,
    })));
  }

  await prisma.$transaction(async (tx) => {
    await tx.actionQueueItem.update({
      where: { id: queueItem.id },
      data: {
        status: "FAILED",
        completedAt: now,
        metadata: {
          ...((queueItem.metadata as any) ?? {}),
          rejectionReason,
          rejectedBy: adminId,
          rejectedAt: now.toISOString(),
        },
      },
    });

    await createAuditLog({
      actorType: "admin",
      actorId: adminId,
      action: "ACTION_QUEUE_REJECTED",
      entityType: "action_queue",
      entityId: queueItem.id,
      changes: {
        from: previousStatus,
        to: "FAILED",
        reason: rejectionReason,
        entityKind: kind,
      } as any,
    }, tx);
  });
}

async function performRemark(queueItem: any, adminId: string, remark: string) {
  const existingMeta = (queueItem.metadata as any) ?? {};
  const remarks = Array.isArray(existingMeta.remarks)
    ? existingMeta.remarks
    : [];
  remarks.push({ text: remark, by: adminId, at: new Date().toISOString() });

  // Offer remarks are also copied to OfferReview.adminNote, which the merchant
  // offer page shows. Only the latest remark is kept there (column is 500 chars).
  // FIRST_OFFER_APPROVAL / OFFER_REPLACEMENT items have referenceType "merchant"
  // (referenceId = merchant id), so the offer id comes from metadata; referenceId
  // is only an offer id when referenceType itself is an offer.
  const kind = getEntityKindFromReferenceType(queueItem.referenceType);
  const offerId =
    (existingMeta.newOfferId as string | undefined) ??
    (existingMeta.offerId as string | undefined) ??
    (kind === "MERCHANT_OFFER" ? queueItem.referenceId : null);
  const offer = offerId
    ? await prisma.merchantOffer.findFirst({
        where: { id: offerId, deletedAt: null },
        select: { id: true },
      })
    : null;

  await prisma.$transaction(async (tx) => {
    await tx.actionQueueItem.update({
      where: { id: queueItem.id },
      data: { metadata: { ...existingMeta, remarks } as any },
    });
    if (offer) {
      const adminNote = remark.substring(0, 500);
      await tx.offerReview.upsert({
        where: { offerId: offer.id },
        create: { offerId: offer.id, adminNote },
        update: { adminNote },
      });
    }

    await createAuditLog({
      actorType: "admin",
      actorId: adminId,
      action: "ACTION_QUEUE_REMARK_ADDED",
      entityType: "action_queue",
      entityId: queueItem.id,
      changes: { remark } as any,
    }, tx);
  });
}

async function performEditAndApprove(
  queueItem: any,
  adminId: string,
  edits: Record<string, unknown>,
  now: Date,
  emailWarnings: string[] = [],
) {
  const kind: EntityKind = getEntityKindFromReferenceType(
    queueItem.referenceType,
  ) as EntityKind;
  const meta = (queueItem.metadata as Record<string, unknown> | null) ?? {};

  const auditEdit = (tx?: Parameters<typeof createAuditLog>[1]) =>
    createAuditLog({
      actorType: "admin",
      actorId: adminId,
      action: "ACTION_QUEUE_EDITED",
      entityType: "action_queue",
      entityId: queueItem.id,
      changes: { edits, entityKind: kind } as any,
    }, tx);

  if (kind === "MERCHANT_OFFER") {
    const offerId =
      (meta.offerId as string | undefined) ??
      (meta.newOfferId as string | undefined) ??
      queueItem.referenceId;
    const allowed = [
      "title",
      "description",
      "shortDescription",
      "termsAndConditions",
      "discountValue",
      "discountPercent",
      "minimumSpend",
      "maxRedemptions",
      "startDate",
      "endDate",
    ];
    const updateData: Record<string, unknown> = {};
    for (const key of allowed) {
      if (
        edits[key] !== undefined &&
        edits[key] !== null &&
        edits[key] !== ""
      ) {
        updateData[key] = edits[key];
      }
    }
    const { maxRedemptions, ...merchantOfferEdits } = updateData;
    if (Object.keys(merchantOfferEdits).length > 0 || maxRedemptions !== undefined) {
      await prisma.$transaction(async (tx) => {
        if (Object.keys(merchantOfferEdits).length > 0) {
          await tx.merchantOffer.update({
            where: { id: offerId },
            data: { ...merchantOfferEdits } as any,
          });
        }
        if (maxRedemptions !== undefined) {
          const normalized = Number(maxRedemptions);
          await tx.offerRedemption.upsert({
            where: { offerId },
            create: { offerId, maxRedemptions: normalized, currentRedemptions: 0 },
            update: { maxRedemptions: normalized },
          });
          await tx.offerRedemptionCapacity.upsert({
            where: { offerId },
            create: { offerId, maxRedemptions: normalized, redeemedCount: 0 },
            update: { maxRedemptions: normalized },
          });
        }
        await auditEdit(tx);
      });
    } else {
      await auditEdit();
    }
  } else if (kind === "MERCHANT") {
    const allowed = [
      "businessName",
      "contactName",
      "contactPhone",
      "description",
      "email",
      "website",
      "city",
      "state",
      "addressLine1",
      "addressLine2",
      "postalCode",
    ];
    const updateData: Record<string, unknown> = {};
    for (const key of allowed) {
      if (
        edits[key] !== undefined &&
        edits[key] !== null &&
        edits[key] !== ""
      ) {
        updateData[key] = edits[key];
      }
    }
    if (Object.keys(updateData).length > 0) {
      await prisma.$transaction(async (tx) => {
        await tx.merchant.update({
          where: { id: queueItem.referenceId },
          data: { ...updateData } as any,
        });
        await auditEdit(tx);
      });
    } else {
      await auditEdit();
    }
  }

  await performApprove(queueItem, adminId, now, emailWarnings);
}
