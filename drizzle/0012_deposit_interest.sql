ALTER TABLE "accounts" ADD COLUMN "start_on" date;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "tenor_months" integer;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "aro" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "interest_schedule" text DEFAULT 'maturity' NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "interest_tax" double precision DEFAULT 20 NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "interest_amount" bigint;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "payout_account_id" integer;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "interest_paid_through" date;