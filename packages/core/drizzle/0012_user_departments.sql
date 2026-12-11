CREATE TABLE `departments` (
	`id` varchar(36) NOT NULL,
	`name` varchar(64) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `departments_id` PRIMARY KEY(`id`),
	CONSTRAINT `departments_name_unique` UNIQUE(`name`)
);
--> statement-breakpoint
CREATE TABLE `user_visible_departments` (
	`user_id` varchar(36) NOT NULL,
	`department_id` varchar(36) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `user_visible_departments_user_id_department_id_pk` PRIMARY KEY(`user_id`,`department_id`)
);
--> statement-breakpoint
ALTER TABLE `projects` ADD `department_id` varchar(36);--> statement-breakpoint
ALTER TABLE `users` ADD `department_id` varchar(36);--> statement-breakpoint
ALTER TABLE `users` ADD `team_view_scope` enum('own_dept','custom','all') DEFAULT 'own_dept' NOT NULL;--> statement-breakpoint
ALTER TABLE `user_visible_departments` ADD CONSTRAINT `user_visible_departments_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `user_visible_departments` ADD CONSTRAINT `user_visible_departments_department_id_departments_id_fk` FOREIGN KEY (`department_id`) REFERENCES `departments`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `user_visible_departments_dept_idx` ON `user_visible_departments` (`department_id`);--> statement-breakpoint
ALTER TABLE `projects` ADD CONSTRAINT `projects_department_id_departments_id_fk` FOREIGN KEY (`department_id`) REFERENCES `departments`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `users_department_id_departments_id_fk` FOREIGN KEY (`department_id`) REFERENCES `departments`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `projects_department_idx` ON `projects` (`department_id`);--> statement-breakpoint
CREATE INDEX `users_department_idx` ON `users` (`department_id`);--> statement-breakpoint
INSERT IGNORE INTO `departments` (`id`, `name`) VALUES
	('11000000-0000-4000-8000-000000000001', '开发一部'),
	('11000000-0000-4000-8000-000000000002', '开发二部'),
	('11000000-0000-4000-8000-000000000003', '开发三部'),
	('11000000-0000-4000-8000-000000000004', '开发四部'),
	('11000000-0000-4000-8000-000000000005', '开发五部'),
	('11000000-0000-4000-8000-000000000006', '开发六部'),
	('11000000-0000-4000-8000-000000000007', '开发七部'),
	('11000000-0000-4000-8000-000000000008', '开发八部'),
	('11000000-0000-4000-8000-000000000010', '开发十部'),
	('11000000-0000-4000-8000-000000000011', '综合产品部'),
	('11000000-0000-4000-8000-000000000012', '科技运营部'),
	('11000000-0000-4000-8000-000000000013', '数据运营管理部'),
	('11000000-0000-4000-8000-000000000014', '科技研发部');
