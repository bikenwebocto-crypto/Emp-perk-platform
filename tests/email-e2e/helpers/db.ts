import { randomUUID } from 'node:crypto'
import { prisma } from '@/lib/prisma'

export { prisma }

export async function resetDb() {
  // Safety: TRUNCATE ... CASCADE must never touch a real database.
  const url = process.env.DATABASE_URL ?? ''
  if (!/(localhost|127\.0\.0\.1)/.test(url) || !/email_e2e|_test/.test(url)) {
    throw new Error('resetDb refused: DATABASE_URL is not a local email_e2e/_test database')
  }
  const rows = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT LIKE '\_prisma%'`
  if (rows.length) await prisma.$executeRawUnsafe(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(',')} RESTART IDENTITY CASCADE`)
}

export const hoursAgo = (h: number, now = new Date()) => new Date(now.getTime() - h * 3600_000)

export async function makeMerchant(o: {
  email?: string; contactName?: string; businessName?: string; createdAt?: Date
  status?: 'ACTIVE' | 'PENDING' | 'SUSPENDED' | 'INACTIVE'; deleted?: boolean; withAccount?: boolean
} = {}) {
  const id = randomUUID()
  const email = o.email ?? `merchant-${id.slice(0, 8)}@perks.test`
  if (o.withAccount !== false) {
    await prisma.account.create({ data: { authUserId: id, email, role: 'MERCHANT', profileType: 'MERCHANT', status: 'ACTIVE' } })
  }
  const merchant = await prisma.merchant.create({
    data: {
      id, businessName: o.businessName ?? 'Cafe Test', slug: `cafe-${id.slice(0, 8)}`, contactName: o.contactName ?? 'Maria Pavlou',
      status: o.status ?? 'PENDING', accountId: o.withAccount === false ? null : id,
      createdAt: o.createdAt ?? new Date(), deletedAt: o.deleted ? new Date() : null,
    },
  })
  return { merchant, email }
}

export async function recordInviteSent(merchantId: string, at: Date) {
  // M-04 re-signs the stored link, which is valid for 72h from when it was sent.
  await prisma.merchant.update({
    where: { id: merchantId },
    data: { inviteJti: `jti-${merchantId}`, inviteIssuedAt: at, inviteExpiresAt: new Date(at.getTime() + 72 * 3600_000) },
  })
  await prisma.auditLog.create({
    data: { actorType: 'ADMIN', merchantId, action: 'MERCHANT_INVITE_SENT', entityType: 'merchant', entityId: merchantId, createdAt: at },
  })
}
