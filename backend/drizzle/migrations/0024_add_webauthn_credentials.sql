CREATE TABLE IF NOT EXISTS `webauthn_credentials` (
  `id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  `admin_user_id` INTEGER NOT NULL REFERENCES `admin_users`(`id`) ON DELETE CASCADE,
  `credential_id` TEXT NOT NULL UNIQUE,
  `public_key` TEXT NOT NULL,
  `counter` INTEGER NOT NULL DEFAULT 0,
  `transports` TEXT,
  `device_type` TEXT NOT NULL,
  `backed_up` INTEGER NOT NULL DEFAULT 0,
  `name` TEXT NOT NULL,
  `created_at` TEXT NOT NULL,
  `last_used_at` TEXT
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_webauthn_admin_user` ON `webauthn_credentials` (`admin_user_id`);
