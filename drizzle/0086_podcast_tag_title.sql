ALTER TABLE "titles" ADD COLUMN "tag_title" text;--> statement-breakpoint
-- Podcast episodes are named after their files now: names taken from tags go back to the file's (the next scan writes it), and the tags
-- are read again to fill tag_title.
UPDATE "titles" SET "name_source" = 'filename', "tags_attempted_at" = NULL, "tag_attempts" = 0, "metadata_status" = 'pending'
WHERE "box_folder_id" LIKE 'file:%' AND "library_id" IN (SELECT "id" FROM "libraries" WHERE "kind" = 'podcasts');
