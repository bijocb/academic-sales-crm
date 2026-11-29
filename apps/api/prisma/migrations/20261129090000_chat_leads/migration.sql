-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "ActivityType" ADD VALUE 'MESSENGER';
ALTER TYPE "ActivityType" ADD VALUE 'INSTAGRAM';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "LeadChannel" ADD VALUE 'MESSENGER';
ALTER TYPE "LeadChannel" ADD VALUE 'INSTAGRAM';

-- CreateTable
CREATE TABLE "messaging_channels" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "waba_id" TEXT,
    "token_sealed" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "last_message_at" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "last_error_at" TIMESTAMPTZ(3),
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "messaging_channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversations" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "channel_id" UUID NOT NULL,
    "contact_external_id" TEXT NOT NULL,
    "contact_name" TEXT,
    "contact_phone" TEXT,
    "lead_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "qualification" JSONB,
    "referral" JSONB,
    "first_message_at" TIMESTAMPTZ(3) NOT NULL,
    "last_message_at" TIMESTAMPTZ(3) NOT NULL,
    "last_inbound_at" TIMESTAMPTZ(3),
    "converted_by_id" UUID,
    "converted_at" TIMESTAMPTZ(3),
    "dismissed_by_id" UUID,
    "dismissed_at" TIMESTAMPTZ(3),
    "dismiss_reason" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversation_messages" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "direction" TEXT NOT NULL,
    "external_id" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'TEXT',
    "text" TEXT,
    "sent_by_id" UUID,
    "status" TEXT NOT NULL,
    "error" TEXT,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "conversation_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "messaging_settings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "auto_qualify" BOOLEAN NOT NULL DEFAULT true,
    "keywords" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "updated_by_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "messaging_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "messaging_channels_organization_id_brand_id_idx" ON "messaging_channels"("organization_id", "brand_id");

-- CreateIndex
CREATE UNIQUE INDEX "messaging_channels_kind_external_id_key" ON "messaging_channels"("kind", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "messaging_channels_organization_id_id_key" ON "messaging_channels"("organization_id", "id");

-- CreateIndex
CREATE INDEX "conversations_organization_id_brand_id_status_last_message__idx" ON "conversations"("organization_id", "brand_id", "status", "last_message_at");

-- CreateIndex
CREATE INDEX "conversations_organization_id_lead_id_idx" ON "conversations"("organization_id", "lead_id");

-- CreateIndex
CREATE UNIQUE INDEX "conversations_channel_id_contact_external_id_key" ON "conversations"("channel_id", "contact_external_id");

-- CreateIndex
CREATE UNIQUE INDEX "conversations_organization_id_id_key" ON "conversations"("organization_id", "id");

-- CreateIndex
CREATE INDEX "conversation_messages_organization_id_conversation_id_occur_idx" ON "conversation_messages"("organization_id", "conversation_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "conversation_messages_conversation_id_external_id_key" ON "conversation_messages"("conversation_id", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "messaging_settings_brand_id_key" ON "messaging_settings"("brand_id");



-- Hand-written: integrity, append-only history, grants, RLS (A-054).
ALTER TABLE "messaging_channels" ADD CONSTRAINT "messaging_channels_brand_fkey" FOREIGN KEY ("organization_id", "brand_id") REFERENCES "brands"("organization_id", "id") ON DELETE RESTRICT;
ALTER TABLE "messaging_channels" ADD CONSTRAINT "messaging_channels_source_fkey" FOREIGN KEY ("organization_id", "source_id") REFERENCES "lead_sources"("organization_id", "id") ON DELETE RESTRICT;
ALTER TABLE "messaging_channels" ADD CONSTRAINT "messaging_channels_kind_chk" CHECK ("kind" IN ('WHATSAPP', 'MESSENGER', 'INSTAGRAM'));
ALTER TABLE "messaging_channels" ADD CONSTRAINT "messaging_channels_status_chk" CHECK ("status" IN ('ACTIVE', 'PAUSED'));
ALTER TABLE "messaging_channels" ADD CONSTRAINT "messaging_channels_waba_chk" CHECK ("kind" <> 'WHATSAPP' OR "waba_id" IS NOT NULL);

ALTER TABLE "conversations" ADD CONSTRAINT "conversations_channel_fkey" FOREIGN KEY ("organization_id", "channel_id") REFERENCES "messaging_channels"("organization_id", "id") ON DELETE RESTRICT;
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_brand_fkey" FOREIGN KEY ("organization_id", "brand_id") REFERENCES "brands"("organization_id", "id") ON DELETE RESTRICT;
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_lead_fkey" FOREIGN KEY ("organization_id", "lead_id") REFERENCES "leads"("organization_id", "id") ON DELETE RESTRICT;
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_status_chk" CHECK ("status" IN ('OPEN', 'LEAD', 'DISMISSED'));
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_lead_chk" CHECK (("status" = 'LEAD') = ("lead_id" IS NOT NULL));

ALTER TABLE "conversation_messages" ADD CONSTRAINT "conversation_messages_conversation_fkey" FOREIGN KEY ("organization_id", "conversation_id") REFERENCES "conversations"("organization_id", "id") ON DELETE RESTRICT;
ALTER TABLE "conversation_messages" ADD CONSTRAINT "conversation_messages_direction_chk" CHECK ("direction" IN ('IN', 'OUT'));
ALTER TABLE "conversation_messages" ADD CONSTRAINT "conversation_messages_status_chk" CHECK ("status" IN ('RECEIVED', 'SENT', 'FAILED'));

ALTER TABLE "messaging_settings" ADD CONSTRAINT "messaging_settings_brand_fkey" FOREIGN KEY ("organization_id", "brand_id") REFERENCES "brands"("organization_id", "id") ON DELETE RESTRICT;

CREATE TRIGGER conversation_messages_append_only BEFORE UPDATE OR DELETE ON "conversation_messages"
  FOR EACH ROW EXECUTE FUNCTION crm_block_mutation();

GRANT SELECT, INSERT, UPDATE ON "messaging_channels", "conversations", "messaging_settings" TO crm_app;
GRANT SELECT, INSERT ON "conversation_messages" TO crm_app;
REVOKE DELETE, TRUNCATE ON "messaging_channels", "conversations", "messaging_settings" FROM crm_app;
REVOKE UPDATE, DELETE, TRUNCATE ON "conversation_messages" FROM crm_app;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['messaging_channels','conversations','conversation_messages','messaging_settings']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (crm_rls_bypass() OR organization_id = crm_current_org()) '
      'WITH CHECK (crm_rls_bypass() OR organization_id = crm_current_org())', t);
  END LOOP;
END $$;
