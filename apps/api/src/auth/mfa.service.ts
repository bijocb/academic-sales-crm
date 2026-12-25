import { Inject, Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Clock } from '../common/clock';
import { Db, Tx } from '../db/db.service';
import { AuditService } from '../audit/audit.service';
import { APP_CONFIG, AppConfig } from '../config';
import { badRequest } from '../common/errors';
import { SecretBox } from '../common/secret-box';
import { sha256, verifyPassword } from './crypto';
import { matchTotp, newTotpSecret, otpauthUri } from './totp';
import type { Principal } from './principal';

const RECOVERY_CODE_COUNT = 10;

/** `ABCDE-12345` as shown; hashed without the dash and in lower case. */
const normalize = (code: string) => code.replace(/[\s-]/g, '').toLowerCase();
const newRecoveryCode = () => {
  const hex = randomBytes(5).toString('hex');
  return `${hex.slice(0, 5)}-${hex.slice(5)}`;
};

interface MfaUser {
  id: string;
  organizationId: string | null;
  mfaSecret: string | null;
}

@Injectable()
export class MfaService {
  private readonly box: SecretBox | null;

  constructor(
    private readonly db: Db,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.box = config.SECRETS_KEY ? new SecretBox(config.SECRETS_KEY) : null;
  }

  async status(p: Principal) {
    // system(): the caller's own account (platform admins have no tenant).
    const user = await this.db.system((tx) =>
      tx.user.findUniqueOrThrow({
        where: { id: p.userId },
        select: { mfaEnabled: true, mfaRecoveryCodes: true },
      }),
    );
    return {
      available: this.box !== null,
      enabled: user.mfaEnabled,
      recoveryCodesLeft: user.mfaEnabled ? user.mfaRecoveryCodes.length : 0,
    };
  }

  /** Stores a new secret without switching anything on; `enable` confirms it with a code. */
  async setup(p: Principal, password: string) {
    const box = this.box;
    if (!box)
      throw badRequest(
        'MFA_NOT_AVAILABLE',
        'Two-step login is not set up on this server yet (SECRETS_KEY is missing)',
      );
    const user = await this.requirePassword(p, password);
    if (user.mfaEnabled) throw badRequest('MFA_ALREADY_ENABLED', 'Two-step login is already on');
    const secret = newTotpSecret();
    await this.db.system(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { mfaSecret: box.seal(secret), mfaLastUsedStep: null },
      });
    });
    return { secret, otpauthUri: otpauthUri(secret, user.email) };
  }

  /** Returns the recovery codes — the only time they are ever readable. */
  async enable(p: Principal, code: string) {
    const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    const ok = await this.db.system(async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: p.userId } });
      if (user.mfaEnabled || !(await this.useTotp(tx, user, code))) return false;
      await tx.user.update({
        where: { id: user.id },
        data: {
          mfaEnabled: true,
          mfaRecoveryCodes: recoveryCodes.map((c) => sha256(normalize(c))),
        },
      });
      await tx.session.updateMany({
        where: { userId: user.id, revokedAt: null, familyId: { not: p.familyId } },
        data: { revokedAt: this.clock.now(), revokeReason: 'mfa_enabled' },
      });
      await this.record(tx, p.organizationId, 'auth.mfa_enabled', user.id);
      return true;
    });
    if (!ok) throw badRequest('INVALID_MFA_CODE', 'That code is not valid. Try the next one.');
    return { recoveryCodes };
  }

  async disable(p: Principal, password: string, code: string) {
    await this.requirePassword(p, password);
    const ok = await this.db.system(async (tx) => {
      const user = await tx.user.findUniqueOrThrow({ where: { id: p.userId } });
      if (!user.mfaEnabled || !(await this.verify(tx, user, code))) return false;
      await this.clear(tx, user.id);
      await this.record(tx, p.organizationId, 'auth.mfa_disabled', user.id);
      return true;
    });
    if (!ok) throw badRequest('INVALID_MFA_CODE', 'That code is not valid');
  }

  /** Accepts an app code or a recovery code, and uses it up. */
  async verify(tx: Tx, user: MfaUser, code: string): Promise<boolean> {
    if (await this.useTotp(tx, user, code)) return true;
    const hash = sha256(normalize(code));
    // One statement, so two requests cannot both spend the same code.
    const spent = await tx.$executeRaw`
      UPDATE users SET mfa_recovery_codes = array_remove(mfa_recovery_codes, ${hash})
      WHERE id = ${user.id}::uuid AND ${hash} = ANY(mfa_recovery_codes)`;
    if (spent !== 1) return false;
    await this.audit.record(tx, {
      organizationId: user.organizationId,
      actorUserId: user.id,
      action: 'auth.mfa_recovery_code_used',
      entityType: 'user',
      entityId: user.id,
    });
    return true;
  }

  /** Removes the secret and recovery codes (own disable, or an administrator's reset). */
  async clear(tx: Tx, userId: string): Promise<void> {
    await tx.user.update({
      where: { id: userId },
      data: { mfaEnabled: false, mfaSecret: null, mfaLastUsedStep: null, mfaRecoveryCodes: [] },
    });
  }

  private async useTotp(tx: Tx, user: MfaUser, code: string): Promise<boolean> {
    if (!this.box || !user.mfaSecret) return false;
    const step = matchTotp(this.box.open(user.mfaSecret), code.trim(), this.clock.now());
    if (step === null) return false;
    // Each time step is accepted once: a code seen over someone's shoulder cannot be replayed.
    const { count } = await tx.user.updateMany({
      where: { id: user.id, OR: [{ mfaLastUsedStep: null }, { mfaLastUsedStep: { lt: step } }] },
      data: { mfaLastUsedStep: step },
    });
    return count === 1;
  }

  private async requirePassword(p: Principal, password: string) {
    const user = await this.db.system((tx) =>
      tx.user.findUniqueOrThrow({ where: { id: p.userId } }),
    );
    if (!user.passwordHash || !(await verifyPassword(user.passwordHash, password)))
      throw badRequest('INVALID_CURRENT_PASSWORD', 'Current password is incorrect');
    return user;
  }

  private record(tx: Tx, organizationId: string | null, action: string, userId: string) {
    return this.audit.record(tx, {
      organizationId,
      actorUserId: userId,
      action,
      entityType: 'user',
      entityId: userId,
    });
  }
}
