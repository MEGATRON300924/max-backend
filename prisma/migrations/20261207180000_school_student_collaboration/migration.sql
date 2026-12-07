ALTER TABLE "max_backend"."ecosystem_users"
  ADD COLUMN "username" TEXT;

CREATE UNIQUE INDEX "ecosystem_users_username_key"
  ON "max_backend"."ecosystem_users"("username");

CREATE TYPE "max_backend"."CollaborationScope" AS ENUM ('SAME_CLASS', 'SELECTED_CLASSES', 'SCHOOL_WIDE');
CREATE TYPE "max_backend"."SchoolProjectStatus" AS ENUM ('ACTIVE', 'COMPLETED', 'ARCHIVED');
CREATE TYPE "max_backend"."SchoolProjectMemberRole" AS ENUM ('CREATOR', 'MEMBER');
CREATE TYPE "max_backend"."SchoolProjectInvitationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'REVOKED', 'EXPIRED');
CREATE TYPE "max_backend"."SchoolDirectConversationStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

CREATE TABLE "max_backend"."school_collaboration_settings" (
  "id" UUID NOT NULL,
  "school_id" UUID NOT NULL,
  "student_direct_messaging" BOOLEAN NOT NULL DEFAULT FALSE,
  "student_direct_messaging_scope" "max_backend"."CollaborationScope" NOT NULL DEFAULT 'SAME_CLASS',
  "student_project_creation" BOOLEAN NOT NULL DEFAULT FALSE,
  "student_project_invitations" BOOLEAN NOT NULL DEFAULT FALSE,
  "student_project_scope" "max_backend"."CollaborationScope" NOT NULL DEFAULT 'SAME_CLASS',
  "student_cross_class_collaboration" BOOLEAN NOT NULL DEFAULT FALSE,
  "student_cross_class_scope" "max_backend"."CollaborationScope" NOT NULL DEFAULT 'SAME_CLASS',
  "student_academic_peer_sharing" BOOLEAN NOT NULL DEFAULT FALSE,
  "student_academic_peer_sharing_scope" "max_backend"."CollaborationScope" NOT NULL DEFAULT 'SAME_CLASS',
  "selected_classroom_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "school_collaboration_settings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "school_collaboration_settings_school_id_key"
  ON "max_backend"."school_collaboration_settings"("school_id");
ALTER TABLE "max_backend"."school_collaboration_settings"
  ADD CONSTRAINT "school_collaboration_settings_school_id_fkey"
  FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "max_backend"."school_projects" (
  "id" UUID NOT NULL,
  "school_id" UUID NOT NULL,
  "created_by_membership_id" UUID NOT NULL,
  "classroom_id" UUID,
  "name" VARCHAR(120) NOT NULL,
  "description" TEXT,
  "objectives" TEXT,
  "status" "max_backend"."SchoolProjectStatus" NOT NULL DEFAULT 'ACTIVE',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "school_projects_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "school_projects_school_id_status_updated_at_idx"
  ON "max_backend"."school_projects"("school_id", "status", "updated_at");
CREATE INDEX "school_projects_created_by_membership_id_status_idx"
  ON "max_backend"."school_projects"("created_by_membership_id", "status");
CREATE INDEX "school_projects_classroom_id_status_idx"
  ON "max_backend"."school_projects"("classroom_id", "status");
ALTER TABLE "max_backend"."school_projects"
  ADD CONSTRAINT "school_projects_school_id_fkey"
  FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_projects"
  ADD CONSTRAINT "school_projects_created_by_membership_id_fkey"
  FOREIGN KEY ("created_by_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_projects"
  ADD CONSTRAINT "school_projects_classroom_id_fkey"
  FOREIGN KEY ("classroom_id") REFERENCES "max_backend"."classrooms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "max_backend"."school_project_members" (
  "id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "membership_id" UUID NOT NULL,
  "role" "max_backend"."SchoolProjectMemberRole" NOT NULL DEFAULT 'MEMBER',
  "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "school_project_members_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "school_project_members_project_id_membership_id_key"
  ON "max_backend"."school_project_members"("project_id", "membership_id");
CREATE INDEX "school_project_members_membership_id_joined_at_idx"
  ON "max_backend"."school_project_members"("membership_id", "joined_at");
ALTER TABLE "max_backend"."school_project_members"
  ADD CONSTRAINT "school_project_members_project_id_fkey"
  FOREIGN KEY ("project_id") REFERENCES "max_backend"."school_projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_project_members"
  ADD CONSTRAINT "school_project_members_membership_id_fkey"
  FOREIGN KEY ("membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "max_backend"."school_project_invitations" (
  "id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "invitee_membership_id" UUID NOT NULL,
  "invited_by_membership_id" UUID NOT NULL,
  "status" "max_backend"."SchoolProjectInvitationStatus" NOT NULL DEFAULT 'PENDING',
  "expires_at" TIMESTAMP(3) NOT NULL,
  "accepted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "school_project_invitations_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "school_project_invitations_project_id_invitee_membership_id_key"
  ON "max_backend"."school_project_invitations"("project_id", "invitee_membership_id");
CREATE INDEX "school_project_invitations_invitee_membership_id_status_expires_at_idx"
  ON "max_backend"."school_project_invitations"("invitee_membership_id", "status", "expires_at");
ALTER TABLE "max_backend"."school_project_invitations"
  ADD CONSTRAINT "school_project_invitations_project_id_fkey"
  FOREIGN KEY ("project_id") REFERENCES "max_backend"."school_projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_project_invitations"
  ADD CONSTRAINT "school_project_invitations_invitee_membership_id_fkey"
  FOREIGN KEY ("invitee_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_project_invitations"
  ADD CONSTRAINT "school_project_invitations_invited_by_membership_id_fkey"
  FOREIGN KEY ("invited_by_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "max_backend"."school_project_messages" (
  "id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "sender_membership_id" UUID NOT NULL,
  "content" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "school_project_messages_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "school_project_messages_project_id_created_at_idx"
  ON "max_backend"."school_project_messages"("project_id", "created_at");
ALTER TABLE "max_backend"."school_project_messages"
  ADD CONSTRAINT "school_project_messages_project_id_fkey"
  FOREIGN KEY ("project_id") REFERENCES "max_backend"."school_projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_project_messages"
  ADD CONSTRAINT "school_project_messages_sender_membership_id_fkey"
  FOREIGN KEY ("sender_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "max_backend"."school_direct_conversations" (
  "id" UUID NOT NULL,
  "school_id" UUID NOT NULL,
  "participant_a_id" UUID NOT NULL,
  "participant_b_id" UUID NOT NULL,
  "status" "max_backend"."SchoolDirectConversationStatus" NOT NULL DEFAULT 'ACTIVE',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "school_direct_conversations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "school_direct_conversations_distinct_participants_check" CHECK ("participant_a_id" <> "participant_b_id")
);
CREATE UNIQUE INDEX "school_direct_conversations_school_id_participant_a_id_participant_b_id_key"
  ON "max_backend"."school_direct_conversations"("school_id", "participant_a_id", "participant_b_id");
CREATE INDEX "school_direct_conversations_participant_a_id_updated_at_idx"
  ON "max_backend"."school_direct_conversations"("participant_a_id", "updated_at");
CREATE INDEX "school_direct_conversations_participant_b_id_updated_at_idx"
  ON "max_backend"."school_direct_conversations"("participant_b_id", "updated_at");
ALTER TABLE "max_backend"."school_direct_conversations"
  ADD CONSTRAINT "school_direct_conversations_school_id_fkey"
  FOREIGN KEY ("school_id") REFERENCES "max_backend"."schools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_direct_conversations"
  ADD CONSTRAINT "school_direct_conversations_participant_a_id_fkey"
  FOREIGN KEY ("participant_a_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_direct_conversations"
  ADD CONSTRAINT "school_direct_conversations_participant_b_id_fkey"
  FOREIGN KEY ("participant_b_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "max_backend"."school_direct_messages" (
  "id" UUID NOT NULL,
  "conversation_id" UUID NOT NULL,
  "sender_membership_id" UUID NOT NULL,
  "content" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "school_direct_messages_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "school_direct_messages_conversation_id_created_at_idx"
  ON "max_backend"."school_direct_messages"("conversation_id", "created_at");
ALTER TABLE "max_backend"."school_direct_messages"
  ADD CONSTRAINT "school_direct_messages_conversation_id_fkey"
  FOREIGN KEY ("conversation_id") REFERENCES "max_backend"."school_direct_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "max_backend"."school_direct_messages"
  ADD CONSTRAINT "school_direct_messages_sender_membership_id_fkey"
  FOREIGN KEY ("sender_membership_id") REFERENCES "max_backend"."school_memberships"("id") ON DELETE CASCADE ON UPDATE CASCADE;
