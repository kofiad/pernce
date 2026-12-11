CREATE TABLE `email_codes` (
	`email` text NOT NULL,
	`purpose` text NOT NULL,
	`code_hash` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`email`, `purpose`)
);
--> statement-breakpoint
CREATE TABLE `sync_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`email` text NOT NULL,
	`account_public_key` text NOT NULL,
	`key_version` integer NOT NULL,
	`key_created_at` integer NOT NULL,
	`device_list` text NOT NULL,
	`device_list_sig` text NOT NULL,
	`list_version` integer NOT NULL,
	`needs_rotation` integer DEFAULT false NOT NULL,
	`wrapped_recovery` text NOT NULL,
	`seq` integer DEFAULT 0 NOT NULL,
	`pruned_seq` integer DEFAULT 0 NOT NULL,
	`storage_bytes` integer DEFAULT 0 NOT NULL,
	`recover_token_hash` text,
	`recover_expires_at` integer,
	`reset_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sync_accounts_email_idx` ON `sync_accounts` (`email`);--> statement-breakpoint
CREATE TABLE `sync_batches` (
	`account_id` text NOT NULL,
	`seq` integer NOT NULL,
	`key_version` integer NOT NULL,
	`device_id` text NOT NULL,
	`ciphertext` text NOT NULL,
	`size` integer NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`account_id`, `seq`),
	FOREIGN KEY (`account_id`) REFERENCES `sync_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sync_batches_created_idx` ON `sync_batches` (`created_at`);--> statement-breakpoint
CREATE TABLE `sync_devices` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`sign_public_key` text NOT NULL,
	`envelope_data` text NOT NULL,
	`envelope_seed` text NOT NULL,
	`head_key_version` integer,
	`head_chain` text,
	`head_sig` text,
	`last_auth_ts` integer DEFAULT 0 NOT NULL,
	`last_seen_at` integer,
	`idle_notified_at` integer,
	`handoff_requested_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `sync_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sync_devices_account_idx` ON `sync_devices` (`account_id`);--> statement-breakpoint
CREATE TABLE `sync_handoff_chunks` (
	`handoff_id` text NOT NULL,
	`n` integer NOT NULL,
	`data` text NOT NULL,
	`size` integer NOT NULL,
	PRIMARY KEY(`handoff_id`, `n`),
	FOREIGN KEY (`handoff_id`) REFERENCES `sync_handoffs`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `sync_handoffs` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`target_device_id` text NOT NULL,
	`source_device_id` text NOT NULL,
	`key_version` integer NOT NULL,
	`sealed_desc` text NOT NULL,
	`size` integer NOT NULL,
	`chunks` integer NOT NULL,
	`completed_at` integer,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `sync_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sync_handoffs_account_idx` ON `sync_handoffs` (`account_id`);--> statement-breakpoint
CREATE INDEX `sync_handoffs_target_idx` ON `sync_handoffs` (`target_device_id`);--> statement-breakpoint
CREATE TABLE `sync_key_transitions` (
	`account_id` text NOT NULL,
	`to_version` integer NOT NULL,
	`transition_bytes` text NOT NULL,
	`sig` text NOT NULL,
	PRIMARY KEY(`account_id`, `to_version`),
	FOREIGN KEY (`account_id`) REFERENCES `sync_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `sync_links` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`account_id` text,
	`poll_token_hash` text,
	`request` text,
	`mac` text,
	`approved_at` integer,
	`approval` text,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sync_reset_devices` (
	`device_id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`reset_at` integer NOT NULL
);
