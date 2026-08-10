CREATE TABLE `workspace_states` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`source` text NOT NULL,
	`summary` text NOT NULL,
	`blob_key` text NOT NULL,
	`byte_size` integer NOT NULL,
	`schema_version` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_states_blob_key_unique` ON `workspace_states` (`blob_key`);--> statement-breakpoint
CREATE INDEX `idx_workspace_states_created_at` ON `workspace_states` (`created_at`);