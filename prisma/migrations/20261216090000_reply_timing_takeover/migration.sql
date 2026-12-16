-- Reply delay and reply hours, and who took over a chat.
ALTER TABLE "saas_workspaces" ADD COLUMN "reply_delay_sec" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "saas_workspaces" ADD COLUMN "reply_hours_mode" TEXT NOT NULL DEFAULT 'always';
ALTER TABLE "saas_workspaces" ADD COLUMN "work_days" INTEGER[] DEFAULT ARRAY[1, 2, 3, 4, 5, 6]::INTEGER[];
ALTER TABLE "saas_workspaces" ADD COLUMN "work_start" TEXT NOT NULL DEFAULT '09:00';
ALTER TABLE "saas_workspaces" ADD COLUMN "work_end" TEXT NOT NULL DEFAULT '18:00';

ALTER TABLE "mns_sessions" ADD COLUMN "taken_over_at" TIMESTAMP(3);
ALTER TABLE "mns_sessions" ADD COLUMN "taken_over_by" TEXT NOT NULL DEFAULT '';
ALTER TABLE "mns_sessions" ADD COLUMN "reply_due_at" TIMESTAMP(3);
ALTER TABLE "mns_sessions" ADD COLUMN "reply_since" TIMESTAMP(3);
-- Chats a person is already handling are not "waiting"
UPDATE "mns_sessions" SET "taken_over_at" = "updated_at" WHERE "is_agent_paused" = true AND "handoff_at" IS NULL;

CREATE INDEX "mns_sessions_reply_due_at_idx" ON "mns_sessions"("reply_due_at");
