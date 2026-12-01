CREATE TABLE `precision_balances` (
	`account_id` text PRIMARY KEY NOT NULL,
	`currency` text NOT NULL,
	`old_balance` integer NOT NULL,
	`new_balance` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `precision_changes` (
	`collection` text NOT NULL,
	`row_id` text NOT NULL,
	`field` text NOT NULL,
	`currency` text NOT NULL,
	`old_value` integer NOT NULL,
	`new_value` integer NOT NULL,
	`deleted` integer NOT NULL,
	PRIMARY KEY(`collection`, `row_id`, `field`, `old_value`)
);
