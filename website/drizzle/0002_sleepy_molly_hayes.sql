CREATE TABLE `monitor_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`created` integer NOT NULL,
	`updated` integer NOT NULL,
	`state` text NOT NULL,
	`mode` text NOT NULL,
	`zip` text NOT NULL,
	`radius` integer NOT NULL,
	`scope` text NOT NULL,
	`done` integer DEFAULT 0 NOT NULL,
	`skus` integer DEFAULT 0 NOT NULL,
	`rows` integer DEFAULT 0 NOT NULL,
	`discovered` integer DEFAULT 0 NOT NULL,
	`detail` text
);
--> statement-breakpoint
CREATE INDEX `monitor_by_state` ON `monitor_runs` (`state`,`updated`);