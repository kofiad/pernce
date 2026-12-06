-- The 3-decimal currencies of ISO 4217 get their third decimal (core
-- currencyDecimals): amounts were in hundredths, now they're in thousandths,
-- so they're multiplied by 10. Nothing is lost or rounded. Every other
-- currency keeps 2 decimals in storage, whole-unit ones (JPY, KRW, ...)
-- included, so their amounts don't change at all.
--
-- This must give exactly what core fromLegacyMinor() does (a test compares
-- them): every device converts its own copy, and sync converts older
-- records on the way in. For the same reason deleted rows are converted
-- too and updated_at stays. The currencies are listed rather than read from
-- anywhere: a migration can't change later.
--
-- All of it is one transaction (drizzle's migrate), so a failure anywhere
-- leaves the data as it was.

-- 1. Stop if an amount can't be held exactly: it isn't a whole number, or
-- it would be beyond JavaScript's safe integers once multiplied. The CHECK
-- fails for any row found. (BETWEEN, not abs(), which overflows.)
CREATE TABLE `__iso_decimals_check` (`found` integer, CONSTRAINT `an_amount_is_too_large_to_convert` CHECK (`found` IS NULL));--> statement-breakpoint
INSERT INTO `__iso_decimals_check` SELECT 1 FROM `accounts` WHERE `currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND') AND (typeof(`opening_balance`) <> 'integer' OR `opening_balance` NOT BETWEEN -900719925474099 AND 900719925474099) LIMIT 1;--> statement-breakpoint
INSERT INTO `__iso_decimals_check` SELECT 1 FROM `transactions` WHERE `currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND') AND (typeof(`amount`) <> 'integer' OR `amount` NOT BETWEEN -900719925474099 AND 900719925474099) LIMIT 1;--> statement-breakpoint
INSERT INTO `__iso_decimals_check` SELECT 1 FROM `transactions` WHERE `currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND') AND (typeof(`fee`) <> 'integer' OR `fee` NOT BETWEEN -900719925474099 AND 900719925474099) LIMIT 1;--> statement-breakpoint
INSERT INTO `__iso_decimals_check` SELECT 1 FROM `transactions` WHERE `transfer_currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND') AND `transfer_amount` IS NOT NULL AND (typeof(`transfer_amount`) <> 'integer' OR `transfer_amount` NOT BETWEEN -900719925474099 AND 900719925474099) LIMIT 1;--> statement-breakpoint
INSERT INTO `__iso_decimals_check` SELECT 1 FROM `budgets` WHERE `currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND') AND (typeof(`amount`) <> 'integer' OR `amount` NOT BETWEEN -900719925474099 AND 900719925474099) LIMIT 1;--> statement-breakpoint
DROP TABLE `__iso_decimals_check`;--> statement-breakpoint
-- 2. Convert.
UPDATE `accounts` SET `opening_balance` = `opening_balance` * 10 WHERE `currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND');--> statement-breakpoint
UPDATE `transactions` SET `amount` = `amount` * 10, `fee` = `fee` * 10 WHERE `currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND');--> statement-breakpoint
UPDATE `transactions` SET `transfer_amount` = `transfer_amount` * 10 WHERE `transfer_currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND') AND `transfer_amount` IS NOT NULL;--> statement-breakpoint
UPDATE `budgets` SET `amount` = `amount` * 10 WHERE `currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND');
