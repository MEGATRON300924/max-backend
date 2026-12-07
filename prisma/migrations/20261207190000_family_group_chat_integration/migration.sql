ALTER TABLE max_backend.group_chats
 ADD COLUMN IF NOT EXISTS group_type VARCHAR(12) NOT NULL DEFAULT 'USER',
 ADD COLUMN IF NOT EXISTS family_home_id UUID;
ALTER TABLE max_backend.group_chats
 ADD CONSTRAINT group_chats_type_check CHECK(group_type IN ('USER','FAMILY'));
CREATE UNIQUE INDEX IF NOT EXISTS group_chats_family_home_unique_idx ON max_backend.group_chats(family_home_id) WHERE family_home_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS group_chats_type_updated_idx ON max_backend.group_chats(group_type,updated_at DESC);