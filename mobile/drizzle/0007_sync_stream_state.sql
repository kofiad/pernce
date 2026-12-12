CREATE TABLE `sync_stream_state` (
	`collection` text NOT NULL,
	`id` text NOT NULL,
	`hlc` text NOT NULL,
	`key_version` integer NOT NULL,
	`deleted` integer NOT NULL,
	`payload_hash` text NOT NULL,
	PRIMARY KEY(`collection`, `id`)
);
