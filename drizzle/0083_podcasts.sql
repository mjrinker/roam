ALTER TYPE "public"."library_kind" ADD VALUE 'podcasts';--> statement-breakpoint
CREATE TABLE "podcasts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"library_id" uuid NOT NULL,
	"source" text NOT NULL,
	"source_key" text NOT NULL,
	"name" text NOT NULL,
	"sort_key" text NOT NULL,
	"author" text,
	"description" text,
	"artwork_url" text,
	"artwork_source" text,
	"artwork_image_hash" text,
	"artwork_read_at" timestamp with time zone,
	"website_url" text,
	"feed_url" text,
	"apple_id" integer,
	"match_status" text DEFAULT 'pending' NOT NULL,
	"match_attempts" integer DEFAULT 0 NOT NULL,
	"match_attempted_at" timestamp with time zone,
	"fetched_at" timestamp with time zone,
	"fetch_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "podcasts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "viewer_podcast_prefs" (
	"viewer_id" uuid NOT NULL,
	"podcast_id" uuid NOT NULL,
	"speed" real,
	"oldest_first" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "viewer_podcast_prefs_viewer_id_podcast_id_pk" PRIMARY KEY("viewer_id","podcast_id")
);
--> statement-breakpoint
ALTER TABLE "viewer_podcast_prefs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "titles" ADD COLUMN "podcast_id" uuid;--> statement-breakpoint
ALTER TABLE "titles" ADD COLUMN "released_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "titles" ADD COLUMN "released_at_source" text;--> statement-breakpoint
ALTER TABLE "podcasts" ADD CONSTRAINT "podcasts_library_id_libraries_id_fk" FOREIGN KEY ("library_id") REFERENCES "public"."libraries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "viewer_podcast_prefs" ADD CONSTRAINT "viewer_podcast_prefs_viewer_id_viewers_id_fk" FOREIGN KEY ("viewer_id") REFERENCES "public"."viewers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "viewer_podcast_prefs" ADD CONSTRAINT "viewer_podcast_prefs_podcast_id_podcasts_id_fk" FOREIGN KEY ("podcast_id") REFERENCES "public"."podcasts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "podcasts_library_source_idx" ON "podcasts" USING btree ("library_id","source","source_key");--> statement-breakpoint
CREATE INDEX "podcasts_library_sort_idx" ON "podcasts" USING btree ("library_id","sort_key");--> statement-breakpoint
ALTER TABLE "titles" ADD CONSTRAINT "titles_podcast_id_podcasts_id_fk" FOREIGN KEY ("podcast_id") REFERENCES "public"."podcasts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "titles_podcast_idx" ON "titles" USING btree ("podcast_id","released_at" DESC NULLS LAST);