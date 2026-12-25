# Two-step login (TOTP) — FR-002 / O-03

Approved by the owner on 2026-12-25. Optional per user; no role is forced to use it until O-03 is answered.

## Behaviour

- A signed-in user turns it on under Account security: confirm password, scan the QR code, enter one code.
  Ten single-use recovery codes are shown once. Other sessions are signed out.
- Sign-in sends e-mail + password; if two-step login is on the API answers `MFA_REQUIRED`, and the client sends
  them again with `code` (6-digit app code or a recovery code). Wrong codes count toward the account lockout.
- Turning it off needs the password and a code. A user with `user.manage` over the person can reset it (lost phone),
  with a reason; this signs the person out everywhere.

## Changes

- Migration: `users.mfa_last_used_step` (blocks code replay), `users.mfa_recovery_codes` (SHA-256 hashes).
  The existing `mfa_enabled` / `mfa_secret` columns are used; the secret is sealed with `SECRETS_KEY`.
- API: `GET /auth/mfa`, `POST /auth/mfa/{setup,enable,disable}`, `POST /users/:id/mfa/reset`, `code` on login.
- Web: code step on sign-in, Account security page, reset button on Users. Mobile: code step on sign-in.

## Risks

- Without `SECRETS_KEY` nobody can turn it on (clear message). Losing the key leaves only recovery codes and admin reset.
- A platform admin with no phone and no recovery codes needs a database fix; keep the codes safe.
- Old mobile app builds cannot sign in to an account that has it on: ship the new APK first.

## Tests

RFC 6238 vectors (unit); setup, login, replay, recovery code, lockout, disable, admin reset (integration).
