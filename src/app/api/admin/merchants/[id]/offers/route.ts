import { hasEnded } from '@/lib/offers/end-date';
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getRepeatAfterHours } from "@/lib/redemption-tracking";
import { triggerOfferExpiry } from '@/lib/offer-expiry-trigger'
import { isForeverOffer } from "@/lib/offers/evergreen";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    triggerOfferExpiry() // background, never awaited
    const { id } = await params;

    const merchant = await prisma.merchant.findUnique({
      where: { id },
    });

    if (!merchant || merchant.deletedAt) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: "NOT_FOUND",
            message: "Merchant not found",
          },
        },
        { status: 404 },
      );
    }

    const offers = await prisma.merchantOffer.findMany({
      where: {
        merchantId: id,
        deletedAt: null,
      },
      orderBy: {
        createdAt: "desc",
      },
      select: {
        id: true,
        merchantId: true,
        categoryId: true,
        title: true,
        status: true,
        offerType: true,
        startDate: true,
        endDate: true,
        isForever: true,
        isFlash: true,

        content: {
          select: {
            description: true,
            shortDescription: true,
            termsAndConditions: true,
            imageUrls: true,
          },
        },

        pricing: {
          select: {
            configuration: true,
          },
        },

        capacity: {
          select: {
            redeemedCount: true,
            maxRedemptions: true,
          },
        },
        redemption:{
          select:{
            redemptionType:true,
            configuration:true,
            daysOfWeek:true,
            maxRedemptions:true,
          }
        },
        _count: {
          select: {
            redemptions: true,
          },
        },

        replacesOffer: {
          select: {
            id: true,
            title: true,
          },
        },

        review: {
          select: {
            submissionNotes: true,
            reviewNotes: true,
            rejectionReason: true,
          },
        },
      },
    });

    const data = offers.map((offer) => {
      const configuration =
        (offer.pricing?.configuration as Record<string, unknown> | null) ?? {};
        const pricing = (offer.pricing?.configuration as Record<string, unknown> | null) ?? {};
        const redemptionCfg = (offer.redemption?.configuration as Record<string, unknown> | null) ?? {};
      return {
        // Existing merchant table fields
        id: offer.id,
        title: offer.title,
        status: offer.status,
        offerType: offer.offerType,
        startDate: offer.startDate,
        endDate: offer.endDate,
        isForever: offer.isForever,
        isFlash: offer.isFlash,

        // Fields required by EditOfferModal / OfferForm
        description: offer.content?.description ?? "",
        shortDescription: offer.content?.shortDescription ?? "",
        termsAndConditions: offer.content?.termsAndConditions ?? "",
        imageUrls: offer.content?.imageUrls ?? [],

       
        discountValue: pricing.amount ?? "",
        discountMax: pricing.maximumDiscount ?? "",
        discountPercent: pricing.percent ?? "",
        minimumSpend: pricing.minimumSpend ?? "",
        maxRedemptions:   offer.capacity?.maxRedemptions ?? offer.redemption?.maxRedemptions ?? "",

        buyQuantity: pricing.buyQuantity ?? "",  buyItem: pricing.buyItem ?? "",
        getQuantity: pricing.getQuantity ?? "",
        freeItem: pricing.freeItem ?? "",
        maxFreeItems: pricing.maxFreeItems ?? "",

        daysOfWeek: offer.redemption?.daysOfWeek ?? [0, 1, 2, 3, 4, 5, 6],
        redemptionCode: redemptionCfg.code ?? "",
        redemptionInstructions: redemptionCfg.instructions ?? "",

        categoryId: offer.categoryId ?? "",
        submissionNotes: offer.review?.submissionNotes ?? "",

        redemptionType: offer.redemption?.redemptionType ?? "IN_STORE_QR",

        bookingUrl: redemptionCfg.bookingUrl ?? "",
        qrCodeUrl: redemptionCfg.qrCodeUrl ?? "",
        repeatAfterHours: getRepeatAfterHours(offer.redemption?.configuration),

        // Existing additional data
        _count: offer._count,
        replacesOffer: offer.replacesOffer,
        review: offer.review,
      };
    });

    const now = new Date();
    const hasLiveForever = offers.some(
      (o) => o.status === "LIVE" && !hasEnded(o.endDate, now) && isForeverOffer(o),
    );

    return NextResponse.json({
      success: true,
      data,
      hasLiveForever,
      meta: {
        total: data.length,
      },
    });
  } catch (error) {
    console.error("Merchant offers error:", error);

    return NextResponse.json(
      {
        success: false,
        error: {
          code: "INTERNAL",
          message: "Internal server error",
        },
      },
      { status: 500 },
    );
  }
}
