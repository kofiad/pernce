-- Currencies get their ISO 4217 decimals (core currencyDecimals); XOF and
-- XAF keep 2. Amounts were in hundredths in every currency. In 3-decimal
-- ones they're multiplied by 10. In 0-decimal ones they're divided by 100
-- and rounded, halves away from zero, which can't be undone. Amounts that
-- must be positive stay at least 1.
--
-- This must give exactly what core fromLegacyMinor() does (a test compares
-- them): every device converts its own copy, and sync converts older
-- records on the way in. So it's integer arithmetic (SQLite's division
-- drops the remainder), never ROUND. For the same reason, each value is
-- converted by itself, deleted rows too, updated_at stays, and no opening
-- balance is adjusted to make up for rounding. The currencies are listed
-- rather than read from anywhere: a migration can't change later.
--
-- All of it is one transaction (drizzle's migrate), so a failure anywhere
-- leaves the data as it was.

-- 1. Stop if an amount can't be held exactly: it isn't a whole number, or
-- it's beyond JavaScript's safe integers, before or after. The CHECK fails
-- for any row found. (BETWEEN, not abs(), which overflows.)
CREATE TABLE `__iso_decimals_check` (`found` integer, CONSTRAINT `an_amount_is_too_large_to_convert` CHECK (`found` IS NULL));--> statement-breakpoint
INSERT INTO `__iso_decimals_check` SELECT 1 FROM `accounts` WHERE `currency` IN ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XPF') AND (typeof(`opening_balance`) <> 'integer' OR `opening_balance` NOT BETWEEN -9007199254740991 AND 9007199254740991) LIMIT 1;--> statement-breakpoint
INSERT INTO `__iso_decimals_check` SELECT 1 FROM `accounts` WHERE `currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND') AND (typeof(`opening_balance`) <> 'integer' OR `opening_balance` NOT BETWEEN -900719925474099 AND 900719925474099) LIMIT 1;--> statement-breakpoint
INSERT INTO `__iso_decimals_check` SELECT 1 FROM `transactions` WHERE `currency` IN ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XPF') AND (typeof(`amount`) <> 'integer' OR `amount` NOT BETWEEN -9007199254740991 AND 9007199254740991) LIMIT 1;--> statement-breakpoint
INSERT INTO `__iso_decimals_check` SELECT 1 FROM `transactions` WHERE `currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND') AND (typeof(`amount`) <> 'integer' OR `amount` NOT BETWEEN -900719925474099 AND 900719925474099) LIMIT 1;--> statement-breakpoint
INSERT INTO `__iso_decimals_check` SELECT 1 FROM `transactions` WHERE `currency` IN ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XPF') AND (typeof(`fee`) <> 'integer' OR `fee` NOT BETWEEN -9007199254740991 AND 9007199254740991) LIMIT 1;--> statement-breakpoint
INSERT INTO `__iso_decimals_check` SELECT 1 FROM `transactions` WHERE `currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND') AND (typeof(`fee`) <> 'integer' OR `fee` NOT BETWEEN -900719925474099 AND 900719925474099) LIMIT 1;--> statement-breakpoint
INSERT INTO `__iso_decimals_check` SELECT 1 FROM `transactions` WHERE `transfer_currency` IN ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XPF') AND `transfer_amount` IS NOT NULL AND (typeof(`transfer_amount`) <> 'integer' OR `transfer_amount` NOT BETWEEN -9007199254740991 AND 9007199254740991) LIMIT 1;--> statement-breakpoint
INSERT INTO `__iso_decimals_check` SELECT 1 FROM `transactions` WHERE `transfer_currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND') AND `transfer_amount` IS NOT NULL AND (typeof(`transfer_amount`) <> 'integer' OR `transfer_amount` NOT BETWEEN -900719925474099 AND 900719925474099) LIMIT 1;--> statement-breakpoint
INSERT INTO `__iso_decimals_check` SELECT 1 FROM `budgets` WHERE `currency` IN ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XPF') AND (typeof(`amount`) <> 'integer' OR `amount` NOT BETWEEN -9007199254740991 AND 9007199254740991) LIMIT 1;--> statement-breakpoint
INSERT INTO `__iso_decimals_check` SELECT 1 FROM `budgets` WHERE `currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND') AND (typeof(`amount`) <> 'integer' OR `amount` NOT BETWEEN -900719925474099 AND 900719925474099) LIMIT 1;--> statement-breakpoint
DROP TABLE `__iso_decimals_check`;--> statement-breakpoint
-- 2. Keep every value that rounding changes.
INSERT INTO `precision_changes` (`collection`, `row_id`, `field`, `currency`, `old_value`, `new_value`, `deleted`)
SELECT 'account', `id`, 'openingBalance', `currency`, `opening_balance`, CASE WHEN `opening_balance` < 0 THEN -((50 - `opening_balance`) / 100) WHEN `opening_balance` > 0 THEN (`opening_balance` + 50) / 100 ELSE 0 END, `deleted`
FROM `accounts` WHERE `currency` IN ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XPF') AND `opening_balance` % 100 <> 0;--> statement-breakpoint
INSERT INTO `precision_changes` (`collection`, `row_id`, `field`, `currency`, `old_value`, `new_value`, `deleted`)
SELECT 'transaction', `id`, 'amount', `currency`, `amount`, CASE WHEN `amount` < 0 THEN -((50 - `amount`) / 100) WHEN `amount` > 0 THEN max(1, (`amount` + 50) / 100) ELSE 0 END, `deleted`
FROM `transactions` WHERE `currency` IN ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XPF') AND `amount` % 100 <> 0;--> statement-breakpoint
INSERT INTO `precision_changes` (`collection`, `row_id`, `field`, `currency`, `old_value`, `new_value`, `deleted`)
SELECT 'transaction', `id`, 'fee', `currency`, `fee`, CASE WHEN `fee` < 0 THEN -((50 - `fee`) / 100) WHEN `fee` > 0 THEN (`fee` + 50) / 100 ELSE 0 END, `deleted`
FROM `transactions` WHERE `currency` IN ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XPF') AND `fee` % 100 <> 0;--> statement-breakpoint
INSERT INTO `precision_changes` (`collection`, `row_id`, `field`, `currency`, `old_value`, `new_value`, `deleted`)
SELECT 'transaction', `id`, 'transferAmount', `transfer_currency`, `transfer_amount`, CASE WHEN `transfer_amount` < 0 THEN -((50 - `transfer_amount`) / 100) WHEN `transfer_amount` > 0 THEN max(1, (`transfer_amount` + 50) / 100) ELSE 0 END, `deleted`
FROM `transactions` WHERE `transfer_currency` IN ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XPF') AND `transfer_amount` % 100 <> 0;--> statement-breakpoint
INSERT INTO `precision_changes` (`collection`, `row_id`, `field`, `currency`, `old_value`, `new_value`, `deleted`)
SELECT 'budget', `id`, 'amount', `currency`, `amount`, CASE WHEN `amount` < 0 THEN -((50 - `amount`) / 100) WHEN `amount` > 0 THEN max(1, (`amount` + 50) / 100) ELSE 0 END, `deleted`
FROM `budgets` WHERE `currency` IN ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XPF') AND `amount` % 100 <> 0;--> statement-breakpoint
-- And the balances, worked out as core balanceDeltas() does.
INSERT INTO `precision_balances` (`account_id`, `currency`, `old_balance`, `new_balance`)
SELECT `id`, `currency`, (
  SELECT a.`opening_balance` + coalesce(sum(CASE
    WHEN t.`type` = 'income' THEN t.`amount`
    WHEN t.`type` = 'expense' THEN -t.`amount`
    WHEN t.`transfer_account_id` IS NULL OR t.`transfer_amount` IS NULL THEN 0
    ELSE (CASE WHEN t.`account_id` = a.`id` THEN -(t.`amount` + t.`fee`) ELSE 0 END)
       + (CASE WHEN t.`transfer_account_id` = a.`id` THEN t.`transfer_amount` ELSE 0 END)
  END), 0)
  FROM `accounts` a
  LEFT JOIN `transactions` t ON t.`deleted` = 0
    AND (t.`account_id` = a.`id` OR (t.`type` = 'transfer' AND t.`transfer_account_id` = a.`id`))
  WHERE a.`id` = `accounts`.`id`
), 0
FROM `accounts` WHERE `deleted` = 0 AND `currency` IN ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XPF');--> statement-breakpoint
-- 3. Convert.
UPDATE `accounts` SET `opening_balance` = `opening_balance` * 10 WHERE `currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND');--> statement-breakpoint
UPDATE `accounts` SET `opening_balance` = CASE WHEN `opening_balance` < 0 THEN -((50 - `opening_balance`) / 100) WHEN `opening_balance` > 0 THEN (`opening_balance` + 50) / 100 ELSE 0 END WHERE `currency` IN ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XPF');--> statement-breakpoint
UPDATE `transactions` SET `amount` = `amount` * 10 WHERE `currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND');--> statement-breakpoint
UPDATE `transactions` SET `amount` = CASE WHEN `amount` < 0 THEN -((50 - `amount`) / 100) WHEN `amount` > 0 THEN max(1, (`amount` + 50) / 100) ELSE 0 END WHERE `currency` IN ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XPF');--> statement-breakpoint
UPDATE `transactions` SET `fee` = `fee` * 10 WHERE `currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND');--> statement-breakpoint
UPDATE `transactions` SET `fee` = CASE WHEN `fee` < 0 THEN -((50 - `fee`) / 100) WHEN `fee` > 0 THEN (`fee` + 50) / 100 ELSE 0 END WHERE `currency` IN ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XPF');--> statement-breakpoint
UPDATE `transactions` SET `transfer_amount` = `transfer_amount` * 10 WHERE `transfer_currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND') AND `transfer_amount` IS NOT NULL;--> statement-breakpoint
UPDATE `transactions` SET `transfer_amount` = CASE WHEN `transfer_amount` < 0 THEN -((50 - `transfer_amount`) / 100) WHEN `transfer_amount` > 0 THEN max(1, (`transfer_amount` + 50) / 100) ELSE 0 END WHERE `transfer_currency` IN ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XPF') AND `transfer_amount` IS NOT NULL;--> statement-breakpoint
UPDATE `budgets` SET `amount` = `amount` * 10 WHERE `currency` IN ('BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND');--> statement-breakpoint
UPDATE `budgets` SET `amount` = CASE WHEN `amount` < 0 THEN -((50 - `amount`) / 100) WHEN `amount` > 0 THEN max(1, (`amount` + 50) / 100) ELSE 0 END WHERE `currency` IN ('BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XPF');--> statement-breakpoint
-- 4. Keep only the balances that changed.
UPDATE `precision_balances` SET `new_balance` = (
  SELECT a.`opening_balance` + coalesce(sum(CASE
    WHEN t.`type` = 'income' THEN t.`amount`
    WHEN t.`type` = 'expense' THEN -t.`amount`
    WHEN t.`transfer_account_id` IS NULL OR t.`transfer_amount` IS NULL THEN 0
    ELSE (CASE WHEN t.`account_id` = a.`id` THEN -(t.`amount` + t.`fee`) ELSE 0 END)
       + (CASE WHEN t.`transfer_account_id` = a.`id` THEN t.`transfer_amount` ELSE 0 END)
  END), 0)
  FROM `accounts` a
  LEFT JOIN `transactions` t ON t.`deleted` = 0
    AND (t.`account_id` = a.`id` OR (t.`type` = 'transfer' AND t.`transfer_account_id` = a.`id`))
  WHERE a.`id` = `precision_balances`.`account_id`
);--> statement-breakpoint
DELETE FROM `precision_balances` WHERE `old_balance` = `new_balance` * 100;--> statement-breakpoint
-- 5. Show the review if there's anything to see in it.
INSERT OR REPLACE INTO `meta` (`key`, `value`)
SELECT 'precision_review', 'pending' WHERE EXISTS (SELECT 1 FROM `precision_changes` WHERE `deleted` = 0);
