-- Per-chat scoping for WhatsApp messages. Groups are opt-in: with an empty
-- allowlist no group is processed. Private chats remain unrestricted by
-- default; a non-empty allowlist restricts them to the listed JIDs.
ALTER TABLE `whatsapp_connections` ADD COLUMN `process_private_chats` INTEGER NOT NULL DEFAULT 1;
ALTER TABLE `whatsapp_connections` ADD COLUMN `allowed_group_jids` TEXT NOT NULL DEFAULT '[]';
ALTER TABLE `whatsapp_connections` ADD COLUMN `allowed_private_jids` TEXT NOT NULL DEFAULT '[]';
