CREATE TABLE `account` (
	`id` integer PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	`iv` blob NOT NULL,
	`ciphertext` blob NOT NULL
);
