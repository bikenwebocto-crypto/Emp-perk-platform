import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/supabase/server";
import { getMerchantFromSession } from '@/lib/merchant-session'
import { isEvergreenOffer } from '@/lib/offers/evergreen';
import { createAuditLog } from '@/services/audit-log.service';
import * as mail from '@/emails/templates/merchant';
import { merchantEmailBase } from '@/lib/merchant-emails';
import { notifyTeam } from '@/lib/internal-notifications';
import { i16FlashEndedEarly } from '@/emails/templates/internal';
import { channels, collectEmailWarnings, publishBusinessNotification, publishBusinessToAdmins } from '@/services/business-notification.service';

function unauthorized() {
  return NextResponse.json(
    { success: false, error: { code: "UNAUTHORIZED", message: "Unauthorized" } },
    { status: 401 },
  );
}

function notFound(msg = "Offer not found") {
  return NextResponse.json(
    { success: false, error: { code: "NOT_FOUND", message: msg } },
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
  console.error("Merchant offer revoke error:", error);
  return NextResponse.json(
    { success: false, error: { code: "INTERNAL", message: "Internal server error" } },
    { status: 500 },
  );
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await getCurrentUser();
  try {
    const merchant = await getMerchantFromSession();
    if (!merchant) return unauthorized();

    const { id } = await params;
    const body = await request.json().catch(() => ({}));
    const { reason } = body;

    if (!reason?.trim()) {
      return badRequest("Revocation reason is required");
    }

    const offer = await prisma.merchantOffer.findFirst({
      where: { id, merchantId: merchant.id, deletedAt: null },
    });

    if (!offer) return notFound();

    if (offer.status !== "LIVE") {
      return badRequest("Only live offers can be revoked");
    }
    // Evergreen = isForever flag, open-ended (null endDate) or a >=1-year range.
    // Checking only the flag let open-ended / long-range Evergreens be stopped.
    // Only Flash offers may be ended early by the merchant.
    if (isEvergreenOffer(offer) || !offer.isFlash) {
      return badRequest("Evergreen offers can't be stopped. Replace it with a new Evergreen offer instead.");
    }
    console.log(`Revoking offer ${id} for merchant ${merchant.id} by user ${user?.id ?? 'unknown'}`);
    await prisma.$transaction(async (tx) => {
      await tx.merchantOffer.update({
        where: { id },
        data: {
          status: "ARCHIVED",
          reviewedAt: new Date(),
        },
      });

      await tx.offerReview.upsert({
        where: { offerId: id },
        create: {
          offerId: id,
          reviewNotes: reason.trim(),
        },
        update: {
          reviewNotes: reason.trim(),
        },
      });

      await createAuditLog({
        actorType: 'merchant',
        merchantId: merchant.id,
        action: "OFFER_REVOKED",
        entityType: "MERCHANT_OFFER",
        entityId: id,
        metadata: { title: offer.title, reason: reason.trim(), previousStatus: offer.status },
      }, tx);
    });

    const merchantOutcome = await publishBusinessNotification({
      type: 'OFFER_EXPIRED',
      title: `Offer revoked: ${offer.title}`,
      message: 'Your offer has been revoked and is no longer visible to employees.',
      priority: 'HIGH',
      recipients: [{ role: 'merchant', id: merchant.id }],
      channels: channels('IN_APP', 'PUSH', 'EMAIL'),
      referenceType: 'merchant_offer',
      referenceId: id,
      metadata: { reason: reason.trim(), previousStatus: offer.status },
      emailDetail: `Reason: ${reason.trim()}`,
      actionUrl: `/merchant/offers/${id}`,
      actionLabel: 'View offer',
      // Spec M-29 Flash ended early.
      email: mail.m29FlashEndedEarly({
        ...(await merchantEmailBase(merchant.id)),
        offerTitle: offer.title,
        endedAt: new Date(),
      }),
    });
    // I-16: bell + team inbox email (flash offers only reach this code).
    const endedAt = new Date();
    await notifyTeam({
      type: 'OFFER_EXPIRED',
      email: i16FlashEndedEarly({
        merchantId: merchant.id,
        businessName: merchant.businessName,
        offerTitle: offer.title,
        endedAt,
        endDate: offer.endDate ?? endedAt,
      }),
      title: `Offer revoked by merchant: ${offer.title}`,
      message: `Reason: ${reason.trim()}`,
      priority: 'NORMAL',
      channels: ['IN_APP'],
      referenceType: 'merchant_offer',
      referenceId: id,
      metadata: { merchantId: merchant.id, reason: reason.trim(), emailId: 'I-16' },
    });

    return NextResponse.json({
      success: true,
      message: "Offer revoked successfully",
      emailWarnings: collectEmailWarnings(merchantOutcome),
    });
  } catch (error) {
    return internalError(error);
  }
}
