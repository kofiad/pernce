CREATE TABLE `sync_outbox_batches` (
	`device_seq` integer PRIMARY KEY NOT NULL,
	`plaintext` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sync_relay_quarantine` (
	`id` text PRIMARY KEY NOT NULL,
	`collection` text NOT NULL,
	`hlc` text NOT NULL,
	`deleted` integer NOT NULL,
	`payload` text NOT NULL,
	`reason` text NOT NULL
);
