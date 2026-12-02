# Merchant email scheduler (Lambda + EventBridge Scheduler)

Hourly (Europe/Nicosia) EventBridge schedule -> Lambda -> `POST /api/cron/merchant-email-reminders`.
Roles are unnamed, so `--capabilities CAPABILITY_IAM` is enough. The Lambda only needs `index.cjs`.

All commands are PowerShell, run from this folder. Replace the `<...>` placeholders.

## Package and upload
```powershell
Compress-Archive -Path index.cjs -DestinationPath function.zip -Force
aws s3 cp function.zip s3://<LAMBDA_CODE_BUCKET>/merchant-email-scheduler/function.zip
```

## Deploy / update
```powershell
aws cloudformation deploy `
  --stack-name perks-staging-merchant-email-scheduler `
  --template-file template.yaml `
  --capabilities CAPABILITY_IAM `
  --parameter-overrides `
    MerchantEmailCronUrl=https://<STAGING_HOST>/api/cron/merchant-email-reminders `
    CronSecretArn=<CRON_SECRET_ARN> `
    LambdaCodeBucket=<LAMBDA_CODE_BUCKET> `
    LambdaCodeKey=merchant-email-scheduler/function.zip `
    ScheduleState=DISABLED
```
After re-uploading a changed zip, also run:
`aws lambda update-function-code --function-name perks-staging-merchant-email-scheduler-merchant-email-scheduler --s3-bucket <LAMBDA_CODE_BUCKET> --s3-key merchant-email-scheduler/function.zip`

## Invoke manually
```powershell
aws lambda invoke --function-name perks-staging-merchant-email-scheduler-merchant-email-scheduler out.json; Get-Content out.json
aws logs tail /aws/lambda/perks-staging-merchant-email-scheduler-merchant-email-scheduler --since 10m
```

## Disable / enable
Re-run `deploy` with `ScheduleState=DISABLED` (or `ENABLED`).

## Delete
```powershell
aws cloudformation delete-stack --stack-name perks-staging-merchant-email-scheduler
```
