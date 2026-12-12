ALTER TABLE `sync_devices` ADD `head_applied_seq` integer;--> statement-breakpoint
ALTER TABLE `sync_devices` ADD `head_digest` text;--> statement-breakpoint
-- Issue #40: head reports and key transitions are now pernce-head-v2 and
-- pernce-rotate-v2, and nothing signed in v1 is accepted. Clear every sync
-- account. Each device is remembered as reset, so it gets account_reset
-- (link again) rather than device_removed.
INSERT INTO `sync_reset_devices` (`device_id`, `account_id`, `reset_at`)
  SELECT `id`, `account_id`, CAST((julianday('now') - 2440587.5) * 86400000 AS integer) FROM `sync_devices` WHERE true
  ON CONFLICT (`device_id`) DO UPDATE SET `account_id` = excluded.`account_id`, `reset_at` = excluded.`reset_at`;--> statement-breakpoint
DELETE FROM `sync_handoff_chunks`;--> statement-breakpoint
DELETE FROM `sync_handoffs`;--> statement-breakpoint
DELETE FROM `sync_batches`;--> statement-breakpoint
DELETE FROM `sync_links`;--> statement-breakpoint
DELETE FROM `sync_key_transitions`;--> statement-breakpoint
DELETE FROM `sync_devices`;--> statement-breakpoint
DELETE FROM `sync_accounts`;
