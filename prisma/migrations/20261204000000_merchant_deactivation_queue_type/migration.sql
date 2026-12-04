-- Merchant deactivation requests are reviewed in the admin Action Queue.
ALTER TYPE "ActionQueueType" ADD VALUE IF NOT EXISTS 'MERCHANT_DEACTIVATION';
