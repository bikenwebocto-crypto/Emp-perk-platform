# QA fix plan and collision check

Source: `01-Perks-and-More-QA-audit.pdf` (19 Nov 2026) plus the 20 Nov decisions.
Basis: the audit text and the earlier unit-test run. The code was not re-audited line by line.
Rule used: where two sources disagree, the later decision governs.

---

## Part 1. Collisions (decide these before coding)

| # | Collision | Where | Why it matters | Proposed resolution (needs product-owner confirmation) |
|---|---|---|---|---|
| C1 | **"Exactly one live evergreen" (req 27, ME-14) vs "every branch needs an evergreen: link to existing OR create a new one for that branch, needs approval" (20 Nov)** | ME-14, ME-17, ME-32 | A branch-specific evergreen means more than one evergreen per merchant. Fixing ME-14 as written blocks the 20 Nov flow. | Treat the rule as "one live evergreen **per branch**" and let several branches share one evergreen. |
| C2 | **Set-password link expires in 72h (20 Nov), but Route 1 step 3 and req 11/14 still say 7 days with reminders on day 3 and day 6** | ON-03, ON-14 | A day-6 reminder points at a link that died on day 3. | Use 72h, with reminders at 24h and 48h (or drop them), and keep "resend" in admin. |
| C3 | **Merchant has no account approval (20 Nov), but Route 2 step 3 and req 6 still have admin approve or reject a website application, with a reject email and reason** | ON-13, ON-16, SA-23, Route 2 | Building the Pending Approval flow contradicts the decision. | Website applications arrive as a lead or Pending item. The merchant can only go live after the first evergreen is approved. Keep reject-with-reason for the offer, and decide whether leads can also be rejected. |
| C4 | **"Hide Phase B incl. paid banners" vs "app hero banner carousel curated by admin" is V1 (req 81, 106)** | ME-22, SA-01 | Hiding the whole Banners menu kills the V1 carousel. | Hide only paid slots and booking (merchant booking and admin slot pricing). Keep admin carousel curation. |
| C5 | **"Hide campaign tools, Phase B" vs "Flash offers allowed, max 15 days, only while evergreen is live" (19 Nov brief)** | ME-01, ME-21, req 38 | A broad Phase B flag would hide Flash. | The flag covers campaign spend and paid placements only. Flash stays, with the 15-day cap and the evergreen-live gate. |
| C6 | **ME-18 "minimum 10% or €5 enforced" vs 20 Nov "minimum spend and maximum discount are optional"** | ME-18, `flat-discount-api.spec` | The 16 failing tests assert that minSpend is **required** (`minSpendRequired`, `discountRequired`). That contradicts the decision. | Do **not** just fix the fixture. Rewrite those tests to match: minSpend optional, discount > 0, and min 10% or €5 where specified. |
| C7 | **Promo code length: req 60 says 6 to 30 (13 for now), ME-15 says 6 to 13, 20 Nov says 3 to 13** | ME-15 | Three different minimums. | Use 3 to 13, uppercase alphanumeric. |
| C8 | **Merchant stops offers: 20 Nov says evergreen is not stoppable by the merchant but flash is; the Suggestions table still says "deactivate only, return needs approval"** | ME-13, ME-07 | The audit's own suggestion row is stale. | No evergreen deactivate or reactivate UI at all. Flash revoke stays. Remove the "on/off counter" idea. |
| C9 | **Branch "live at once" passes (req 50) vs "every branch needs an evergreen" (20 Nov)** | ME-32 | A branch with no evergreen is half-set-up. | The branch may go Active, but it is not offered or visible until it is linked to or creates an evergreen. |
| C10 | **Hiding self sign-up (ON-02, ON-17) vs invites that land on `/login?mode=signup`** | ON-03, ON-04, ON-14 | Hiding Sign up first breaks the current invite flow. | **Sequencing:** build the set-password page and https invite links first, then hide Sign up. |
| C11 | **Block company dashboard until paid (CA-05) vs company admin still needs to set a password and log in once** | CA-05, ON-03, ON-06 | The setup journey needs a login but no dashboard. | A "pending" landing page that reuses `COMPANY_ACCESS_PENDING_MESSAGE`, with no dashboard routes. |
| C12 | **"Block Activate until payment confirmed" (SA-02) vs "Billing is not available in this model" (no billing system)** | SA-02, CA-04 | There is nothing to check payment against. | Payment confirmation = a Super Admin marking `APPROVED_PENDING_PAYMENT` and then Active with an explicit confirm or override reason. The role gate is the real control. |
| C13 | **Company bulk upload is Phase B (CA-03) vs admin employee bulk upload is V1 (req 15, SA-27)** | CA-03 | A blunt flag would hide both. | Hide only the company-admin upload. Keep the admin upload and fix its company list. |
| C14 | **Billing tab: Doc 2 requires a read-only Billing tab (req 86, 95) vs CA-04 "not available in this model"** | CA-04 | Either build it or drop it from the V1 tab list. | Decision needed. Default: hide Billing until pricing exists, and mark req 95 as deferred. |
| C15 | **No merchant Verify step (req 65) vs a Voucher Verification page that exists** | req 65, Couldn't test | The page may be dead V1 scope. | Confirm with the product owner. If it isn't V1, hide it. |
| C16 | **MFA is not in the April docs (req 118), but Teams says admin MFA, CA-06 says company admins, and partners want phone ID** | SA-18, SA-19, CA-06, ON-11 | Scope differs by role. | Decision needed. Minimum: a working wrong-code error and recovery for admins. Passkey and company-admin MFA stay "to confirm". |
| C17 | **Replaced offer should be "archived" (req 33) but the code and UI use status REPLACED** | ME-04 | The labels disagree. | Keep REPLACED internally, but show it in the Archived tab with a complete timeline. |
| C18 | **Both channel branch rule: the code says Online needs no branch and Both needs only In-store, while the tests and audit say Both needs In-store and Online** | ME-16, ME-33 | A product call, and it interacts with "max one Online branch" (req 51). | Both = at least one In-store and the single Online branch. Online = the Online branch. |
| C19 | **Admin-created merchant "counts as approved" (19 Nov Route 1 step 2) vs not visible until the evergreen is approved (20 Nov)** | ON-16, ON-12 | "Approved" means two different things. | Account active, listing hidden. Only the first evergreen approval makes it live. One email only. |

Collisions C1, C3, C14, C16 and C18 need a product-owner answer before the related work starts. The others have a safe default above.

---

## Part 2. Fix plan by phase

### Phase 0. Test hygiene and decisions (about 1 day)
- Get the answers to C1, C3, C14, C16 and C18.
- Repair stale mocks: leads (`$transaction`), MFA recovery (`account.findFirst`), company list (`company`/`emailWarning`), redemption-capacity (read the SQL string).
- Rewrite the flat-discount tests to the 20 Nov rule (C6) instead of patching the fixture.
- Fix the demo-booking transition: CONFIRMED can go to CANCELLED.

### Phase 1. The four blockers
| Blocker | Fix | Touches |
|---|---|---|
| ME-12 First evergreen needs approval | The first evergreen is created as PENDING_REVIEW, not LIVE. Add an Action Queue item and a notification. The toast says "submitted for review". The merchant becomes visible only on approval. | `api/merchant/offers`, `[id]/submit`, `admin/action-queue/[id]`, `lib/offers/evergreen.ts` |
| ME-16 / ME-33 Both channel | Add Both to the offer form and the branch location type, with both redemption sections. Fix `missingBranchTypes` for Online and Both (C18). | `lib/offers/channel.ts`, `offer-form.tsx`, `BranchForm.tsx` |
| ME-17 Branch selection | All branches or specific ones, at least one required, plus link-or-create evergreen per branch (C1, C9). | offer form, offers API, `evergreen-coverage` |
| CA-05 / ON-07 / SA-02 Company gating | `canActivatePendingCompany` uses the role. Add a pending landing page for company admins. Block adding employees to a pending company. Block Activate without an explicit confirm. | `lib/access/company-access.ts`, company routes, `/company` layout |

### Phase 2. Onboarding and email (blocker 5 plus ON-01 to ON-23)
Order matters (C10):
1. Build the dedicated set-password and reset-password pages (confirm field, rules, success message), with 72h and 1h expiry (C2). Fixes ON-14, ON-18, ON-06.
2. One https invite email for merchants, companies and employees. It says "Welcome", not "Welcome back", uses hello@perksandmore.com and lists both app stores. Fixes ON-03, 04, 05, 08, 09, 15.
3. Fix lifecycle emails: one activation email with a link (ON-21), correct suspend, pause and reactivate emails (ON-20, ON-22), offer approved, rejected and revoked emails with the reason (ON-19, ME-05), one branded template with no "Priority" footer (ON-23).
4. Then hide Sign up on `/login` (ON-02, ON-17) and fix the copy per role (CC-07). Redirect the dead registration routes (ON-01) until the website route exists.
5. Remove the obsolete items: the separate "Merchant approved" email (ON-12) and the pending-approval login message (ON-13).

### Phase 3. Offer rules and merchant portal
- Evergreen: remove the end date (ME-13), block a second live evergreen on the server (ME-14, C1), remove any merchant deactivate control (C8).
- Delete limited to drafts (ME-02, done in the code). Make Save as Draft work (ME-10). Prefill the Replace form (ME-09).
- Remove the Regular type. Validate promo codes 3 to 13 uppercase (ME-15, C7). Add discount value checks (ME-18, C6).
- Fix "Invalid Date" in Archived (ME-03). Show REPLACED in Archived with a full timeline (ME-04, C17).
- Profile: a pending-review banner and keep the old name until approved (ME-28). Add inline errors and never wipe the phone (ME-25 to ME-27). Add the 14-category list (ME-29, SA-24).
- Support tickets are listed after submit (ME-34).

### Phase 4. Phase B hiding and admin hygiene
- A feature flag hides the paid banner booking, the campaign spend tile, the company bulk upload and Billing, but not Flash, the hero carousel, or the admin employee upload (C4, C5, C13, C14).
- Admin: confirm dialogs on approve, pause and resume (SA-03, SA-09). Audit log for every approval (SA-10). Notifications open the task and mark read (SA-28, ME-06, ME-08). Pending Approval names are clickable (SA-23).
- Fix `[object Object]` in branch names (SA-05), raw IDs and statuses (SA-13, CC-03), category list (SA-24).

### Phase 5. Polish and cross-cutting
- € everywhere (CC-02). DD/MM/YYYY and Asia/Nicosia with the zone shown (CC-04). Phone prefix and number format (SA-15, CC-08).
- Image size hints (SA-08, ME-30, ME-31). Bulk CSV template and preview (SA-26). https auto-prefix for website fields (SA-17, ME-11, ME-25).
- Company admin: remove savings (CA-01) and OTP wording (CA-02). Settings page (CA-10). Fix Near Stores (CA-07, CA-11).
- Speed (CC-05), accessibility (CC-06), sessions (CC-01), consistent seed data (SA-06).

### Phase 6. Retest
Rerun the 107 findings in a browser on staging, with the Mailinator email checks. The employee app and public website are still untested, so state that in the result.

---

## Part 3. Dependencies

```
Phase 0 decisions
  -> Phase 1 blockers (C1, C18 must be settled first)
  -> Phase 2 set-password pages  ->  hide Sign up
  -> Phase 3 offer rules (needs Phase 1 evergreen and branch model)
  -> Phase 4 flag + admin hygiene
  -> Phase 5 polish -> Phase 6 retest
```

## Part 4. Open questions for the product owner
1. One live evergreen per merchant or per branch? (C1)
2. What happens to website applications: lead only, or reject with a reason too? (C3)
3. Is Billing in V1, and what does "payment confirmed" mean without a billing system? (C12, C14)
4. MFA scope: admins only, or company admins too, and is the passkey option wanted? (C16)
5. Both channel: confirm that Both needs an In-store and the Online branch. (C18)
6. Is the Voucher Verification page in V1 or removed? (C15)
