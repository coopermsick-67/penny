CREATE TABLE `verifications` (
	`id` text PRIMARY KEY NOT NULL,
	`store` text NOT NULL,
	`sku` text NOT NULL,
	`at` integer,
	`day` text NOT NULL,
	`outcome` text NOT NULL,
	`price` integer,
	`note` text,
	`file` text,
	`legacy` integer NOT NULL,
	`forecast` text
);
--> statement-breakpoint
CREATE INDEX `v_pair` ON `verifications` (`store`,`sku`,`at`);--> statement-breakpoint
CREATE INDEX `v_order` ON `verifications` (`day`,`at`);--> statement-breakpoint
CREATE TABLE `clearance_events` (
	`id` text PRIMARY KEY NOT NULL,
	`store` text NOT NULL,
	`sku` text NOT NULL,
	`at` integer NOT NULL,
	`local` integer NOT NULL,
	`base` integer NOT NULL,
	`source` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `sale_pair` ON `clearance_events` (`store`,`sku`,`at`);--> statement-breakpoint
CREATE TABLE `discovery_history` (
	`id` text PRIMARY KEY NOT NULL,
	`sku` text,
	`kind` text NOT NULL,
	`code` text NOT NULL,
	`at` integer,
	`source` text NOT NULL,
	`payload` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `discover_sku` ON `discovery_history` (`sku`,`at`);--> statement-breakpoint
CREATE TABLE `scan_failures` (
	`id` text PRIMARY KEY NOT NULL,
	`job` text NOT NULL,
	`at` integer NOT NULL,
	`source` text NOT NULL,
	`detail` text NOT NULL,
	`attempt` integer
);
--> statement-breakpoint
CREATE INDEX `err_date` ON `scan_failures` (`at`);--> statement-breakpoint
CREATE TABLE `product_identifiers` (
	`sku` text NOT NULL,
	`kind` text NOT NULL,
	`code` text NOT NULL,
	PRIMARY KEY(`kind`, `code`, `sku`)
);
--> statement-breakpoint
CREATE INDEX `ident_sku` ON `product_identifiers` (`sku`);--> statement-breakpoint
CREATE TABLE `inventory_observations` (
	`id` text PRIMARY KEY NOT NULL,
	`store` text NOT NULL,
	`sku` text NOT NULL,
	`at` integer NOT NULL,
	`qty` integer,
	`status` text,
	`source` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `inventory_pair` ON `inventory_observations` (`store`,`sku`,`at`);--> statement-breakpoint
CREATE TABLE `scan_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`start` integer NOT NULL,
	`updated` integer NOT NULL,
	`state` text NOT NULL,
	`mode` text NOT NULL,
	`scope` text NOT NULL,
	`total` integer NOT NULL,
	`done` integer NOT NULL,
	`stores` integer NOT NULL,
	`ok` integer NOT NULL,
	`failed` integer NOT NULL,
	`flags` integer NOT NULL,
	`deals` integer NOT NULL,
	`covered` integer NOT NULL,
	`lease` integer NOT NULL,
	`info` text
);
--> statement-breakpoint
CREATE INDEX `jobs_by_date` ON `scan_jobs` (`start`);--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`at` integer NOT NULL,
	`store` text NOT NULL,
	`sku` text NOT NULL,
	`message` text NOT NULL,
	`seen` integer DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX `n_date` ON `notifications` (`at`);--> statement-breakpoint
CREATE TABLE `store_products` (
	`store` text NOT NULL,
	`sku` text NOT NULL,
	`first` integer NOT NULL,
	`at` integer NOT NULL,
	`local` integer,
	`base` integer,
	`online` integer,
	`flag` integer NOT NULL,
	`aisle` text,
	`bay` text,
	`qty` integer,
	`stock` text,
	`source` text NOT NULL,
	`status` text,
	`issue` text,
	`drops` integer NOT NULL,
	`corroboration` integer NOT NULL,
	`previous` integer,
	`stockAt` integer,
	`locationAt` integer,
	`note` text,
	PRIMARY KEY(`store`, `sku`)
);
--> statement-breakpoint
CREATE INDEX `store_date` ON `store_products` (`store`,`at`);--> statement-breakpoint
CREATE INDEX `pair_sku` ON `store_products` (`sku`,`store`);--> statement-breakpoint
CREATE INDEX `signal_date` ON `store_products` (`flag`,`at`);--> statement-breakpoint
CREATE TABLE `preferences` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `price_observations` (
	`id` text PRIMARY KEY NOT NULL,
	`store` text NOT NULL,
	`sku` text NOT NULL,
	`at` integer NOT NULL,
	`source` text NOT NULL,
	`local` integer,
	`base` integer,
	`online` integer,
	`status` text,
	`flag` integer,
	`aisle` text,
	`bay` text,
	`qty` integer,
	`stock` text,
	`note` text,
	`trust` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `obs_by_pair` ON `price_observations` (`store`,`sku`,`at`);--> statement-breakpoint
CREATE INDEX `obs_by_time` ON `price_observations` (`at`);--> statement-breakpoint
CREATE INDEX `obs_by_sku` ON `price_observations` (`sku`,`at`);--> statement-breakpoint
CREATE TABLE `products` (
	`sku` text PRIMARY KEY NOT NULL,
	`name` text,
	`brand` text,
	`dept` text,
	`model` text,
	`internet` text,
	`upc` text,
	`image` text,
	`source` text NOT NULL,
	`priority` integer DEFAULT 0,
	`link` text,
	`online` integer,
	`webAt` integer,
	`valid` integer DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX `p_name` ON `products` (`name`);--> statement-breakpoint
CREATE INDEX `p_priority` ON `products` (`priority`,`sku`);--> statement-breakpoint
CREATE TABLE `scan_queue` (
	`id` text PRIMARY KEY NOT NULL,
	`job` text NOT NULL,
	`store` text NOT NULL,
	`priority` integer NOT NULL,
	`attempt` integer NOT NULL,
	`ready` integer NOT NULL,
	`state` text NOT NULL,
	`total` integer NOT NULL,
	`checked` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `next_work` ON `scan_queue` (`job`,`state`,`ready`,`priority`);--> statement-breakpoint
CREATE TABLE `score_history` (
	`id` text PRIMARY KEY NOT NULL,
	`store` text NOT NULL,
	`sku` text NOT NULL,
	`at` integer NOT NULL,
	`version` text NOT NULL,
	`penny` integer NOT NULL,
	`availability` integer NOT NULL,
	`trip` integer NOT NULL,
	`label` text NOT NULL,
	`evidenceAt` integer
);
--> statement-breakpoint
CREATE INDEX `score_pair` ON `score_history` (`store`,`sku`,`at`);--> statement-breakpoint
CREATE TABLE `penny_signals` (
	`id` text PRIMARY KEY NOT NULL,
	`store` text NOT NULL,
	`sku` text NOT NULL,
	`at` integer NOT NULL,
	`kind` text NOT NULL,
	`source` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `sig_pair` ON `penny_signals` (`store`,`sku`,`at`);--> statement-breakpoint
CREATE TABLE `data_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`lastOk` integer,
	`lastTry` integer,
	`status` text NOT NULL,
	`note` text
);
--> statement-breakpoint
CREATE TABLE `stores` (
	`store` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`address` text NOT NULL,
	`city` text NOT NULL,
	`state` text NOT NULL,
	`zip` text NOT NULL,
	`lat` real NOT NULL,
	`lon` real NOT NULL,
	`hours` text,
	`link` text,
	`source` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `geo` ON `stores` (`lat`,`lon`);--> statement-breakpoint
CREATE TABLE `watchlists` (
	`store` text NOT NULL,
	`sku` text NOT NULL,
	`at` integer NOT NULL,
	PRIMARY KEY(`store`, `sku`)
);
