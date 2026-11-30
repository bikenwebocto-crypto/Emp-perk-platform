# Running merchant reminders without AWS

The existing merchant reminder endpoint can be invoked by any external scheduler able to run Node.js 18 or later, such as a server's cron service or Windows Task Scheduler. Run `node scripts/run-merchant-reminders.mjs` every hour. Set `SCHEDULER_APP_URL` to the application origin and `CRON_SECRET` to the same secret configured on the application. Use HTTPS except for local testing. Store the secret in the scheduler's environment, not in the command line or source control.

The application must be running and reachable, its database migration applied, and its email provider configured. The command exits nonzero if the endpoint fails or reports failed sends. Monitor both command failures and `scheduled_email_runs`.

Catch-up: M-04 and M-05 look back an extra 72 hours (CATCHUP_HOURS) and rely on per-subject dedupe, so reminders missed during downtime of up to 72 hours are sent on the next run. The worker also calls expire-offers and audit-health hourly, and exits after 3 consecutive failures so the orchestrator restarts it. Run a single replica (see docker-compose.scheduler.yml). M-14, M-23 and merchant I-12 remain unimplemented.

## Company emails (V1)

`POST /api/cron/company-email-reminders` (hourly, same bearer `CRON_SECRET`, called by the scheduler worker) runs four independent handlers: C-04 set-password reminder (48h after C-03, re-signs the original token, once), I-12 internal notice when the setup link expires unused, C-13 access ended (employees revoked and `accessEndedAt` recorded before the email), and C-14 data deleted (sent only after deletion; recipients are kept in `company_deletion_notices` until delivery, then purged). Duplicates are prevented by `scheduled_email_dispatches`. C-07, C-08 and C-18 are not enabled. Apply migration `20261201000000_company_email_scheduler` first. Companies cancelled before it have no `accessEndsAt` and are not processed.
