-- CreateTable
CREATE TABLE "telephony_settings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "recording_enabled" BOOLEAN NOT NULL DEFAULT false,
    "consent_text" TEXT NOT NULL,
    "analysis_enabled" BOOLEAN NOT NULL DEFAULT false,
    "retention_days" INTEGER NOT NULL DEFAULT 365,
    "inbound_numbers" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "fallback_number" TEXT,
    "quality_rubric" JSONB NOT NULL,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "telephony_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "call_sessions" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "lead_id" UUID,
    "user_id" UUID,
    "direction" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "client_ref" TEXT NOT NULL,
    "provider_ref" TEXT,
    "customer_phone" TEXT,
    "status" TEXT NOT NULL DEFAULT 'STARTED',
    "activity_id" UUID,
    "started_at" TIMESTAMPTZ(3) NOT NULL,
    "ended_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "call_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "call_recordings" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "activity_id" UUID NOT NULL,
    "storage_key" TEXT,
    "content_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "duration_sec" INTEGER,
    "consent_announced" BOOLEAN NOT NULL,
    "recorded_at" TIMESTAMPTZ(3) NOT NULL,
    "delete_after" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "call_recordings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "call_analyses" (
    "id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "activity_id" UUID NOT NULL,
    "user_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "language" TEXT,
    "transcript" TEXT,
    "summary" TEXT,
    "next_step" TEXT,
    "suggestions" JSONB,
    "quality" JSONB,
    "quality_score" INTEGER,
    "stt_provider" TEXT,
    "model" TEXT,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "applied_at" TIMESTAMPTZ(3),
    "applied_by_id" UUID,
    "call_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "call_analyses_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "telephony_settings_brand_id_key" ON "telephony_settings"("brand_id");

-- CreateIndex
CREATE UNIQUE INDEX "call_sessions_activity_id_key" ON "call_sessions"("activity_id");

-- CreateIndex
CREATE INDEX "call_sessions_organization_id_lead_id_idx" ON "call_sessions"("organization_id", "lead_id");

-- CreateIndex
CREATE UNIQUE INDEX "call_sessions_provider_client_ref_key" ON "call_sessions"("provider", "client_ref");

-- CreateIndex
CREATE UNIQUE INDEX "call_recordings_activity_id_key" ON "call_recordings"("activity_id");

-- CreateIndex
CREATE INDEX "call_recordings_organization_id_delete_after_idx" ON "call_recordings"("organization_id", "delete_after");

-- CreateIndex
CREATE UNIQUE INDEX "call_analyses_activity_id_key" ON "call_analyses"("activity_id");

-- CreateIndex
CREATE INDEX "call_analyses_organization_id_brand_id_call_at_idx" ON "call_analyses"("organization_id", "brand_id", "call_at");

-- CreateIndex
CREATE INDEX "call_analyses_organization_id_user_id_call_at_idx" ON "call_analyses"("organization_id", "user_id", "call_at");



-- Hand-written: integrity, grants, RLS (A-055).
ALTER TABLE "telephony_settings" ADD CONSTRAINT "telephony_settings_brand_fkey" FOREIGN KEY ("organization_id", "brand_id") REFERENCES "brands"("organization_id", "id") ON DELETE RESTRICT;
ALTER TABLE "telephony_settings" ADD CONSTRAINT "telephony_settings_retention_chk" CHECK ("retention_days" BETWEEN 7 AND 3650);

ALTER TABLE "call_sessions" ADD CONSTRAINT "call_sessions_brand_fkey" FOREIGN KEY ("organization_id", "brand_id") REFERENCES "brands"("organization_id", "id") ON DELETE RESTRICT;
ALTER TABLE "call_sessions" ADD CONSTRAINT "call_sessions_lead_fkey" FOREIGN KEY ("organization_id", "lead_id") REFERENCES "leads"("organization_id", "id") ON DELETE RESTRICT;
ALTER TABLE "call_sessions" ADD CONSTRAINT "call_sessions_user_fkey" FOREIGN KEY ("organization_id", "user_id") REFERENCES "users"("organization_id", "id") ON DELETE RESTRICT;
ALTER TABLE "call_sessions" ADD CONSTRAINT "call_sessions_activity_fkey" FOREIGN KEY ("activity_id") REFERENCES "activities"("id") ON DELETE RESTRICT;
ALTER TABLE "call_sessions" ADD CONSTRAINT "call_sessions_direction_chk" CHECK ("direction" IN ('OUT', 'IN'));
ALTER TABLE "call_sessions" ADD CONSTRAINT "call_sessions_status_chk" CHECK ("status" IN ('STARTED', 'ENDED', 'FAILED'));

ALTER TABLE "call_recordings" ADD CONSTRAINT "call_recordings_lead_fkey" FOREIGN KEY ("organization_id", "lead_id") REFERENCES "leads"("organization_id", "id") ON DELETE RESTRICT;
ALTER TABLE "call_recordings" ADD CONSTRAINT "call_recordings_activity_fkey" FOREIGN KEY ("activity_id") REFERENCES "activities"("id") ON DELETE RESTRICT;
ALTER TABLE "call_recordings" ADD CONSTRAINT "call_recordings_size_chk" CHECK ("size_bytes" >= 0);

ALTER TABLE "call_analyses" ADD CONSTRAINT "call_analyses_lead_fkey" FOREIGN KEY ("organization_id", "lead_id") REFERENCES "leads"("organization_id", "id") ON DELETE RESTRICT;
ALTER TABLE "call_analyses" ADD CONSTRAINT "call_analyses_activity_fkey" FOREIGN KEY ("activity_id") REFERENCES "activities"("id") ON DELETE RESTRICT;
ALTER TABLE "call_analyses" ADD CONSTRAINT "call_analyses_status_chk" CHECK ("status" IN ('PENDING', 'DONE', 'FAILED', 'SKIPPED', 'DELETED'));
ALTER TABLE "call_analyses" ADD CONSTRAINT "call_analyses_score_chk" CHECK ("quality_score" IS NULL OR "quality_score" BETWEEN 0 AND 100);

GRANT SELECT, INSERT, UPDATE ON "telephony_settings", "call_sessions", "call_recordings", "call_analyses" TO crm_app;
REVOKE DELETE, TRUNCATE ON "telephony_settings", "call_sessions", "call_recordings", "call_analyses" FROM crm_app;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['telephony_settings','call_sessions','call_recordings','call_analyses']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (crm_rls_bypass() OR organization_id = crm_current_org()) '
      'WITH CHECK (crm_rls_bypass() OR organization_id = crm_current_org())', t);
  END LOOP;
END $$;
