ALTER TABLE `merge_requests` ADD COLUMN `doc_identity` json;
--> statement-breakpoint
ALTER TABLE `merge_requests` ADD COLUMN `content_format` int NOT NULL DEFAULT 1;
