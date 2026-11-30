CREATE TABLE `fx_history` (
	`date` text NOT NULL,
	`currency` text NOT NULL,
	`rate_to_usd` text,
	`source` text,
	PRIMARY KEY(`currency`, `date`)
);
