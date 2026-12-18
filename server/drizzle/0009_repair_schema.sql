-- On Neon, migrate.ts used to record migrations without running them, and some
-- databases were created without it, so the ledger says nothing about which tables
-- and columns exist. This brings any of those states to schema.ts. Every statement
-- is a no-op where there is nothing to repair, and none drops or rewrites rows.
DO $$ BEGIN
	IF to_regclass('uploads') IS NULL AND to_regclass('deposit') IS NOT NULL THEN
		ALTER TABLE "deposit" RENAME TO "uploads";
	END IF;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "config" (
	"id" integer PRIMARY KEY NOT NULL,
	"admin_key" varchar(44) NOT NULL,
	"rate_per_byte_per_day" real NOT NULL,
	"min_duration_days" integer NOT NULL,
	"withdrawal_wallet" varchar(255) NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "uploads" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"deposit_key" varchar(44) NOT NULL,
	"content_cid" text NOT NULL,
	"duration_days" integer NOT NULL,
	"deposit_amount" bigint NOT NULL,
	"deposit_slot" integer NOT NULL,
	"last_claimed_slot" integer NOT NULL,
	"created_at" date DEFAULT '2025-01-01' NOT NULL,
	"expires_at" date DEFAULT '2025-10-22'
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "transaction" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"deposit_id" integer NOT NULL CONSTRAINT "transaction_deposit_id_uploads_id_fk" REFERENCES "uploads"("id") ON DELETE cascade,
	"content_cid" text NOT NULL,
	"transaction_hash" varchar(255) NOT NULL CONSTRAINT "transaction_transaction_hash_unique" UNIQUE,
	"transaction_type" varchar(20) NOT NULL,
	"amount_in_lamports" bigint NOT NULL,
	"duration_days" integer NOT NULL,
	"created_at" date DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "usage" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"snapshot_date" date DEFAULT now() NOT NULL,
	"total_bytes_stored" bigint NOT NULL,
	"total_active_uploads" integer NOT NULL,
	"storacha_reported_bytes" bigint,
	"storacha_plan_limit" bigint,
	"utilization_percentage" real,
	"created_at" date DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "usage_comparison" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"comparison_date" date DEFAULT now() NOT NULL,
	"our_calculated_bytes" bigint NOT NULL,
	"storacha_reported_bytes" bigint NOT NULL,
	"discrepancy_bytes" bigint NOT NULL,
	"discrepancy_percentage" real NOT NULL,
	"status" varchar(20) DEFAULT 'ok' NOT NULL,
	"notes" text,
	"created_at" date DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "usage_alerts" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"alert_type" varchar(50) NOT NULL,
	"alert_level" varchar(20) NOT NULL,
	"utilization_percentage" real,
	"bytes_stored" bigint,
	"plan_limit" bigint,
	"message" text NOT NULL,
	"resolved" date,
	"created_at" date DEFAULT now() NOT NULL
);--> statement-breakpoint
ALTER TABLE "config" ADD COLUMN IF NOT EXISTS "filecoin_wallet" varchar(42);--> statement-breakpoint
DO $$ BEGIN
	IF (SELECT atttypid FROM pg_attribute WHERE attrelid = to_regclass('config') AND attname = 'rate_per_byte_per_day') = 'integer'::regtype THEN
		ALTER TABLE "config" ALTER COLUMN "rate_per_byte_per_day" TYPE real;
	END IF;
END $$;--> statement-breakpoint
ALTER TABLE "uploads"
	ADD COLUMN IF NOT EXISTS "user_email" varchar(255),
	ADD COLUMN IF NOT EXISTS "file_name" text,
	ADD COLUMN IF NOT EXISTS "file_type" varchar(100),
	ADD COLUMN IF NOT EXISTS "file_size" bigint,
	ADD COLUMN IF NOT EXISTS "transaction_hash" varchar(255),
	ADD COLUMN IF NOT EXISTS "deletion_status" varchar(20) DEFAULT 'active' NOT NULL,
	ADD COLUMN IF NOT EXISTS "warning_sent_at" date,
	ADD COLUMN IF NOT EXISTS "payment_chain" varchar(10) DEFAULT 'sol',
	ADD COLUMN IF NOT EXISTS "payment_token" varchar(10) DEFAULT 'SOL';--> statement-breakpoint
ALTER TABLE "transaction"
	ADD COLUMN IF NOT EXISTS "payment_chain" varchar(10) DEFAULT 'sol',
	ADD COLUMN IF NOT EXISTS "payment_token" varchar(10) DEFAULT 'SOL';--> statement-breakpoint
-- 0006 made these NOT NULL, schema.ts does not
ALTER TABLE "uploads"
	ALTER COLUMN "payment_chain" DROP NOT NULL,
	ALTER COLUMN "payment_token" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "transaction"
	ALTER COLUMN "payment_chain" DROP NOT NULL,
	ALTER COLUMN "payment_token" DROP NOT NULL;
