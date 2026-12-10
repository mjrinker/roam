CREATE TABLE "player_debug_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"owner_kind" text NOT NULL,
	"owner_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"user_agent" text,
	"events" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "player_debug_logs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "player_debug_logs_created_idx" ON "player_debug_logs" USING btree ("created_at");