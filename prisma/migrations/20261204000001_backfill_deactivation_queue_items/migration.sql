-- Queue items for requests already waiting. Separate migration: PostgreSQL cannot
-- use a new enum value in the transaction that adds it.
INSERT INTO "action_queue_items"
  ("id", "type", "title", "description", "referenceId", "referenceType", "status", "priority", "merchantId", "metadata", "createdAt", "updatedAt")
SELECT
  gen_random_uuid(),
  'MERCHANT_DEACTIVATION',
  LEFT('Deactivation request: ' || m."businessName", 255),
  COALESCE('Reason: ' || r."reason", 'The merchant asked to leave Perks & More.'),
  r."id",
  'merchant_deactivation_request',
  'PENDING',
  4,
  r."merchantId",
  jsonb_build_object('queueType', 'MERCHANT_DEACTIVATION', 'reason', r."reason"),
  r."createdAt",
  CURRENT_TIMESTAMP
FROM "merchant_deactivation_requests" r
JOIN "merchants" m ON m."id" = r."merchantId"
WHERE r."status" = 'PENDING'
  AND NOT EXISTS (
    SELECT 1 FROM "action_queue_items" q
    WHERE q."referenceId" = r."id" AND q."referenceType" = 'merchant_deactivation_request'
  );
