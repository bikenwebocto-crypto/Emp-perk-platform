# QA retest report (code-level), 1 Dec 2026

Baseline: staging audit of 19 Nov 2026 (107 findings, result FAIL).
Branch: `dev` @ e88f1b4.

## Scope and limits
This retest ran against the codebase only: typecheck, the unit suite and targeted code inspection.
The live staging site, the emails and the employee app were not exercised.
A PASS here does not replace a browser retest on staging.

## Automated results
| Check | Result |
|---|---|
| `npm run typecheck` | PASS, no errors |
| Unit tests (`tests/vitest.config.ts`) | **FAIL**: 28 failed, 525 passed (553), in 9 of 36 files |

### Failing test files
| File | Failures | Likely cause |
|---|---|---|
| tests/unit/offers/flat-discount-api.spec.ts | 16 | The API now returns "Your business category must be assigned…" before the discount checks. The fixture merchant has no category, so this is probably stale test setup. It still means the discount validation is not covered. |
| src/lib/offers/channel.test.ts | 2 | Channel and Both logic. Needs a look, because Both is a launch blocker (ME-16). |
| tests/unit/mfa-recovery/mfa-recovery.routes.spec.ts | 3 | MFA recovery routes (SA-18/19). |
| tests/unit/leads/admin-leads-api.spec.ts | 2 | Admin leads API. |
| tests/unit/access/company-access.spec.ts | 1 | Company access gating (CA-05). |
| tests/unit/admin/company-activation.spec.ts | 1 | Company activation gating (SA-02). |
| tests/unit/admin/company-list-activation.spec.ts | 1 | Same gating, list path. |
| tests/unit/demo-bookings/status.spec.ts | 1 | Demo bookings status. |
| tests/unit/redemptions/redemption-capacity.spec.ts | 1 | Capacity SQL assertion reads a Prisma object as a string. This is a test problem, not a product bug. |

## Spot checks against the audit
| Finding | Code evidence | Status |
|---|---|---|
| ON-05 support@example.com | No occurrence in `src` | Looks fixed (confirm in a sent email) |
| CC-02 `$` / `£` | No hard-coded `$`/`£` found in `src` | Looks fixed (confirm in the UI) |
| ME-02 Offer delete | DELETE only allows never-submitted drafts and soft-deletes | Looks fixed |
| ME-16 / ME-33 Both channel | Present in `src/lib/offers/channel.ts`, `branch-helpers.ts` and `offer-form.tsx`, but 2 channel tests fail | Implemented, **not green** |
| ME-12 First evergreen needs approval | Status flow (`AWAITING_APPROVAL`) exists, but the live path was not traced | **Unverified** |
| ME-17 Branch selection | `evergreen-coverage.test.ts` exists; UI not checked | **Unverified** |
| CA-05 / ON-07 / SA-02 Payment gating | Gating helpers exist, but 3 related tests fail | **Not green** |
| ME-22 Paid banners hidden | `merchant/banners/page.tsx` still exists with no visible flag or redirect | **Likely still open** |
| ME-01 / CA-03 / CA-04 Phase B items | Not checked | Unverified |

## Verdict
**Still FAIL, with no further claim possible until the above is resolved.**
- Typecheck is clean and 95% of unit tests pass. That does not support a PASS, because the failing areas are exactly the blockers: Both channel, company payment gating and MFA.
- Ten audit areas could not be confirmed from the code. Examples are ME-12, ME-17, ME-22 and the email and onboarding flow (ON-01 to ON-23).

## To reach PASS
1. Fix or update the 28 failing tests, starting with channel, company-access and company-activation. Then confirm the product behaviour matches.
2. Re-seed the flat-discount fixture with a category so the validation tests actually run.
3. Hide the merchant Banners page, the campaign spend tile and the company bulk upload (Phase B).
4. Confirm ME-12 and ME-17 in the code path or the UI.
5. Deploy to staging and rerun the 107-finding list in a browser, including the email checks with Mailinator.
