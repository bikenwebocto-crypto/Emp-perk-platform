# Running merchant reminders without AWS

The existing merchant reminder endpoint can be invoked by any external scheduler able to run Node.js 18 or later, such as a server's cron service or Windows Task Scheduler. Run `node scripts/run-merchant-reminders.mjs` every hour. Set `SCHEDULER_APP_URL` to the application origin and `CRON_SECRET` to the same secret configured on the application. Use HTTPS except for local testing. Store the secret in the scheduler's environment, not in the command line or source control.

The application must be running and reachable, its database migration applied, and its email provider configured. The command exits nonzero if the endpoint fails or reports failed sends. Monitor both command failures and `scheduled_email_runs`.

The existing job only covers M-04 and M-05; other merchant and company reminder flows are not implemented by this runner. Its existing one-hour selection windows can miss reminders if the scheduler or application is down during the window. Resolve catch-up handling before relying on it for production.
