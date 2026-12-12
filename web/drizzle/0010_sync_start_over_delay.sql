CREATE TABLE `sync_pending_start_over` (
	`account_id` text PRIMARY KEY NOT NULL,
	`account_public_key` text NOT NULL,
	`key_version` integer NOT NULL,
	`device_list` text NOT NULL,
	`device_list_sig` text NOT NULL,
	`wrapped_recovery` text NOT NULL,
	`device_id` text NOT NULL,
	`envelope_data` text NOT NULL,
	`envelope_seed` text NOT NULL,
	`start_over_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `sync_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
