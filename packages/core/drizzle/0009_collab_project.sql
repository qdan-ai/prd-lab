CREATE TABLE `collab_final_attempts` (
	`id` varchar(36) NOT NULL,
	`op_id` varchar(64) NOT NULL,
	`project_id` varchar(36) NOT NULL,
	`version_id` varchar(36) NOT NULL,
	`target_ref` varchar(255) NOT NULL,
	`target_created` int NOT NULL DEFAULT 0,
	`expected_old_oid` char(40),
	`new_oid` char(40) NOT NULL,
	`tag_name` varchar(255) NOT NULL,
	`tagger_time` bigint NOT NULL,
	`tag_message` mediumtext NOT NULL,
	`reviewer_id` varchar(36),
	`state` enum('executing','done','failed') NOT NULL DEFAULT 'executing',
	`fail_reason` text,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`finished_at` datetime(3),
	`version_id_done` varchar(36) GENERATED ALWAYS AS ((CASE WHEN `state` = 'done' THEN `version_id` END)) VIRTUAL,
	CONSTRAINT `collab_final_attempts_id` PRIMARY KEY(`id`),
	CONSTRAINT `collab_final_attempts_op_id_unique` UNIQUE(`op_id`),
	CONSTRAINT `collab_final_attempts_version_done_unique` UNIQUE(`version_id_done`)
);
--> statement-breakpoint
CREATE TABLE `collab_repos` (
	`project_id` varchar(36) NOT NULL,
	`status` enum('initializing','ready','failed') NOT NULL DEFAULT 'initializing',
	`state_rev` int NOT NULL DEFAULT 0,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `collab_repos_project_id` PRIMARY KEY(`project_id`)
);
--> statement-breakpoint
CREATE TABLE `collab_versions` (
	`id` varchar(36) NOT NULL,
	`project_id` varchar(36) NOT NULL,
	`series_id` varchar(36) NOT NULL,
	`kind` enum('primary','revision') NOT NULL,
	`source_final_id` varchar(36),
	`author_id` varchar(36) NOT NULL,
	`name` varchar(255) NOT NULL,
	`number` varchar(128) NOT NULL,
	`number_key` varchar(128) NOT NULL,
	`goal` text,
	`description` json,
	`state` enum('draft','pending','finalizing','final','abandoned') NOT NULL DEFAULT 'draft',
	`base_oid` char(40) NOT NULL,
	`submitted_oid` char(40),
	`last_reason` text,
	`rev` int NOT NULL DEFAULT 0,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `collab_versions_id` PRIMARY KEY(`id`),
	CONSTRAINT `collab_versions_project_number_unique` UNIQUE(`project_id`,`number_key`)
);
--> statement-breakpoint
ALTER TABLE `projects` MODIFY COLUMN `kind` enum('upload','repo','collab') NOT NULL DEFAULT 'upload';--> statement-breakpoint
ALTER TABLE `collab_final_attempts` ADD CONSTRAINT `collab_final_attempts_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `collab_final_attempts` ADD CONSTRAINT `collab_final_attempts_version_id_collab_versions_id_fk` FOREIGN KEY (`version_id`) REFERENCES `collab_versions`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `collab_final_attempts` ADD CONSTRAINT `collab_final_attempts_reviewer_id_users_id_fk` FOREIGN KEY (`reviewer_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `collab_repos` ADD CONSTRAINT `collab_repos_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `collab_versions` ADD CONSTRAINT `collab_versions_project_id_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `collab_versions` ADD CONSTRAINT `collab_versions_author_id_users_id_fk` FOREIGN KEY (`author_id`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `collab_final_attempts_project_idx` ON `collab_final_attempts` (`project_id`,`state`);--> statement-breakpoint
CREATE INDEX `collab_versions_series_idx` ON `collab_versions` (`series_id`);