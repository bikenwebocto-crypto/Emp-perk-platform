import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { createAuditLog } from '@/services/audit-log.service'
import { getCompanyAdmin, handleApiError } from '../../helpers'
import { mergeSocialLinks, validateSocialLinks } from '@/lib/social-links'
import { emailService } from '@/lib/email/email'
import { c17EmailDomainChanged } from '@/emails/templates'

// GET /api/company/settings/profile
// Returns the logged-in company admin's own company profile + billing.
// Uses the permissive guard so a PAUSED/SUSPENDED company can still READ
// its status (to see "why"), while PATCH keeps the strict guard.
export async function GET() {
  try {
    const { company } = await getCompanyAdmin({ allowInactive: true })

    const billing = await prisma.companyBilling.findUnique({
      where: { companyId: company.id },
      select: {
        plan: true,
        billingStatus: true,
        renewalDate: true,
        isTrial: true,
        trialEndsAt: true,
      },
    })

    return NextResponse.json({ success: true, data: { ...company, billing } })
  } catch (error) {
    return handleApiError(error)
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const { company, companyAdmin } = await getCompanyAdmin()
    const body = await request.json()
    const {
      name, phone, website, addressLine1, addressLine2, city, state,
      postalCode, country, industry, approvedDomain, taxId, logoUrl, socialLinks,
    } = body

    if (socialLinks !== undefined) {
      const socialError = validateSocialLinks(socialLinks)
      if (socialError) {
        return NextResponse.json(
          { success: false, error: { code: 'VALIDATION', message: socialError } },
          { status: 400 },
        )
      }
    }

    const updatable: any = {}
    if (name !== undefined) updatable.name = name
    if (phone !== undefined) updatable.phone = phone
    if (website !== undefined) updatable.website = website
    if (addressLine1 !== undefined) updatable.addressLine1 = addressLine1
    if (addressLine2 !== undefined) updatable.addressLine2 = addressLine2
    if (city !== undefined) updatable.city = city
    if (state !== undefined) updatable.state = state
    if (postalCode !== undefined) updatable.postalCode = postalCode
    if (country !== undefined) updatable.country = country
    if (industry !== undefined) updatable.industry = industry
    if (approvedDomain !== undefined) updatable.approvedDomain = approvedDomain
    if (taxId !== undefined) updatable.taxId = taxId
    if (logoUrl !== undefined) updatable.logoUrl = logoUrl
    if (socialLinks !== undefined) updatable.socialLinks = mergeSocialLinks(company.socialLinks, socialLinks) ?? null

    if (Object.keys(updatable).length === 0) {
      return NextResponse.json(
        { success: false, error: { code: 'VALIDATION', message: 'No fields to update' } },
        { status: 400 },
      )
    }

    const updated = await prisma.$transaction(async (tx) => {
      const result = await tx.company.update({
        where: { id: company.id },
        data: updatable,
      })

      await createAuditLog({
        actorType: 'company_admin',
        actorId: companyAdmin.id,
        companyId: company.id,
        action: 'PROFILE_UPDATED',
        entityType: 'COMPANY',
        entityId: company.id,
        changes: updatable,
        metadata: { updatedBy: companyAdmin.id },
      }, tx)

      return result
    })

    if (approvedDomain !== undefined && updated.approvedDomain !== company.approvedDomain) {
      const account = companyAdmin.accountId
        ? await prisma.account.findUnique({ where: { authUserId: companyAdmin.accountId }, select: { email: true } })
        : null
      if (account?.email && updated.approvedDomain) {
        const email = c17EmailDomainChanged({
          firstName: companyAdmin.firstName,
          companyName: updated.name,
          domain: updated.approvedDomain,
          date: new Date(),
        })
        const sent = await emailService.sendEmail({ to: account.email, subject: email.subject, html: email.html })
        if (!sent.success) console.error('Approved-domain change email failed:', sent.error)
      }
    }

    return NextResponse.json({ success: true, data: updated })
  } catch (error) {
    return handleApiError(error)
  }
}
