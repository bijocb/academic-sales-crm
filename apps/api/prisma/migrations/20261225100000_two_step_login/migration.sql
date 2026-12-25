-- Two-step login (A-057). Additive only; `users` already has its grants and tenant_isolation policy.
ALTER TABLE "users"
  ADD COLUMN "mfa_last_used_step" INTEGER,
  ADD COLUMN "mfa_recovery_codes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
