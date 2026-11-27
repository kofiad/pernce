ALTER TABLE `sync_sessions` ADD `superseded_token_hash` text;--> statement-breakpoint
CREATE INDEX `sync_sessions_superseded_token_idx` ON `sync_sessions` (`superseded_token_hash`);