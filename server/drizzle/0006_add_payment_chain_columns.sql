ALTER TABLE "uploads" ADD COLUMN IF NOT EXISTS "payment_chain" varchar(10) NOT NULL DEFAULT 'sol';
ALTER TABLE "uploads" ADD COLUMN IF NOT EXISTS "payment_token" varchar(10) NOT NULL DEFAULT 'SOL';

ALTER TABLE "transaction" ADD COLUMN IF NOT EXISTS "payment_chain" varchar(10) NOT NULL DEFAULT 'sol';
ALTER TABLE "transaction" ADD COLUMN IF NOT EXISTS "payment_token" varchar(10) NOT NULL DEFAULT 'SOL';
