CREATE TABLE `sync_superseded_tokens` (
	`token_hash` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `sync_sessions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sync_superseded_tokens_session_idx` ON `sync_superseded_tokens` (`session_id`);--> statement-breakpoint
DROP INDEX `sync_sessions_superseded_token_idx`;--> statement-breakpoint
ALTER TABLE `sync_sessions` DROP COLUMN `superseded_token_hash`;