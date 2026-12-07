CREATE TABLE IF NOT EXISTS max_backend.group_chats (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 title VARCHAR(100) NOT NULL,
 created_by UUID NOT NULL REFERENCES max_backend.ecosystem_users(id) ON DELETE CASCADE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 archived_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS max_backend.group_chat_members (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 group_chat_id UUID NOT NULL REFERENCES max_backend.group_chats(id) ON DELETE CASCADE,
 user_id UUID NOT NULL REFERENCES max_backend.ecosystem_users(id) ON DELETE CASCADE,
 role VARCHAR(12) NOT NULL DEFAULT 'MEMBER' CHECK(role IN ('OWNER','MEMBER')),
 joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 left_at TIMESTAMPTZ,
 UNIQUE(group_chat_id,user_id)
);
CREATE TABLE IF NOT EXISTS max_backend.group_chat_messages (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
 group_chat_id UUID NOT NULL REFERENCES max_backend.group_chats(id) ON DELETE CASCADE,
 sender_user_id UUID NOT NULL REFERENCES max_backend.ecosystem_users(id) ON DELETE CASCADE,
 content VARCHAR(4000) NOT NULL CHECK(length(trim(content)) BETWEEN 1 AND 4000),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS group_chat_members_user_active_idx ON max_backend.group_chat_members(user_id,left_at,joined_at DESC);
CREATE INDEX IF NOT EXISTS group_chat_messages_group_created_idx ON max_backend.group_chat_messages(group_chat_id,created_at DESC);
CREATE INDEX IF NOT EXISTS group_chats_updated_idx ON max_backend.group_chats(updated_at DESC);