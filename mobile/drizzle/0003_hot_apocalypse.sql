CREATE TABLE `sync_oversized` (
	`id` text PRIMARY KEY NOT NULL,
	`collection` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sync_quarantine` (
	`id` text PRIMARY KEY NOT NULL,
	`collection` text NOT NULL,
	`hlc` text NOT NULL,
	`key_version` integer NOT NULL,
	`ciphertext` text,
	`reason` text NOT NULL
);
