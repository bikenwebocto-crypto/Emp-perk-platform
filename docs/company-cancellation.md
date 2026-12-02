# Company cancellation (admin approval)

A company admin can only **request** cancellation. Nothing changes until an admin approves.

## Flow
1. Company admin: Settings > "Request cancellation" -> `POST /api/company/settings/request-cancellation` (reason, min 10 chars).
   - Creates a `company_cancellation_requests` row (`PENDING`) and an audit log `CANCELLATION_REQUESTED`.
   - Company stays `ACTIVE`; employees keep access.
   - One pending request per company (409 `REQUEST_PENDING`; also enforced by a partial unique index).
   - Team gets a bell + inbox email (`companyCancellationToReview`, no spec I-xx id yet). The company gets an in-app acknowledgement.
2. Admin: company detail page shows the request with Approve / Reject (admins who can manage company status) -> `PATCH /api/admin/company-cancellation-requests/[id]` `{ decision, reviewNote }`. List: `GET /api/admin/company-cancellation-requests[?companyId=]`.
   - **Approve**: company -> `CANCELLED`, `accessEndsAt = now`, `accessEndedAt = null`, status history, action-queue items completed, C-12 "cancellation confirmed" sent. The company scheduler then runs C-13 (access ended) and C-14 (data deleted) - see `src/lib/company-email-scheduler.ts`.
   - **Reject**: company stays `ACTIVE`; company admins are told, with the review note.
3. Direct `PATCH /api/admin/companies/[id]` with `status: CANCELLED` remains as an admin override and marks any pending request `APPROVED`.

## Merchant leave lifecycle
1. Merchant requests to leave; admin approves -> merchant `ARCHIVED`, `leftAt = now`, `readOnlyEndsAt = now + 30 days`. The account stays `ACTIVE` so the merchant can sign in.
2. During the window the middleware rejects non-GET `/api/merchant/*` calls with `MERCHANT_READ_ONLY` (notifications excepted), and the profile page shows a read-only banner.
3. Admin can restore the merchant inside the window (menu "Restore", or `PATCH /api/admin/merchants/[id]/manage` `{ action: 'restore' }`; `activate` on an archived-left merchant is treated as restore). It clears `leftAt`/`readOnlyEndsAt` and the merchant must submit a new evergreen offer.
4. After `readOnlyEndsAt` the merchant scheduler (`sendM23`) suspends the account, soft-deletes offers and branches, sets `dataDeletedAt`, then sends M-23. Redemption/financial records are kept.

## Related
- Merchant equivalent: `src/app/api/merchant/deactivation-request`, `src/app/api/admin/merchant-deactivation-requests`.
- Schedulers: `AWS_MERCHANT_EMAIL_SCHEDULER.md`, `NON_AWS_MERCHANT_SCHEDULER.md`.
- Mobile: a `CANCELLED` company returns `COMPANY_INACTIVE` (see `MOBILE_API_REFERENCE.txt`).
