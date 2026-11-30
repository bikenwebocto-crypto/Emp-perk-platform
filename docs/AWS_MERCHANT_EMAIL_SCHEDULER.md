# AWS merchant email scheduler

The application exposes one internal endpoint: `POST /api/cron/merchant-email-reminders`.
It processes M-04 and M-05. It records M-14, M-23 and I-12 as skipped until their required application workflows and specification exist. Every invocation writes a `scheduled_email_runs` row. Each send uses `scheduled_email_dispatches`, whose unique `(emailId, subjectId, occurrence)` key prevents duplicate sends across retries and concurrent Lambda invocations.

## Required application environment

- `CRON_SECRET`: high-entropy shared secret. It must match the SecretString supplied to Lambda.
- `DATABASE_URL`, `NEXT_PUBLIC_APP_URL`, SMTP settings and existing Supabase settings: existing runtime requirements.

The endpoint accepts only `Authorization: Bearer <CRON_SECRET>` and compares values in constant time. It must be reachable from Lambda over HTTPS. Do not expose the endpoint through a cache that removes `Authorization`.

## AWS deployment dependency

AWS resources have **not** been deployed. An authorized AWS operator must package `infra/aws/merchant-email-scheduler/index.cjs` as a zip, upload it to an approved deployment bucket, create the supplied Secrets Manager secret, and deploy `infra/aws/merchant-email-scheduler/template.yaml` through the approved infrastructure process.

The CloudFormation template creates:

- a Node.js 20 Lambda that obtains `CRON_SECRET` from Secrets Manager at runtime;
- an EventBridge Scheduler schedule at the top of every hour in `Europe/Nicosia`;
- a Lambda execution role limited to CloudWatch Logs and the named secret;
- a Scheduler role limited to invoking this Lambda.

The secret can be either a plain secret value or JSON containing `CRON_SECRET`. The Lambda target URL is the deployed application URL plus `/api/cron/merchant-email-reminders`.

Apply the database migration before enabling the schedule. The build already runs `prisma generate`; deployment must also run normal Prisma migrations. Review CloudWatch Logs and `scheduled_email_runs` before enabling production delivery.
