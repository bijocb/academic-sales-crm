import { totpAt } from '../src/auth/totp';
import {
  createOrgFixture,
  createTestContext,
  createUser,
  OrgFixture,
  PASSWORD,
  TestContext,
} from './helpers';

const H = { 'x-crm-client': 'mobile' };
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('Two-step login', () => {
  let ctx: TestContext;
  let fx: OrgFixture;

  beforeAll(async () => {
    process.env.SECRETS_KEY = 'ab'.repeat(32);
    ctx = await createTestContext();
    fx = await createOrgFixture(ctx.owner, 'mfa');
    await createUser(ctx.owner, fx, 'admin@mfa.test', [
      { role: 'ORG_ADMIN', scope: 'ORGANIZATION' },
    ]);
  });
  afterAll(() => ctx.close());

  const login = (email: string, code?: string, password = PASSWORD) =>
    ctx.http().post('/api/v1/auth/login').set(H).send({ email, password, code });
  const post = (token: string, path: string, body: object) =>
    ctx.http().post(`/api/v1${path}`).set(H).set(auth(token)).send(body);
  /** The code for the current step, after moving the clock on so it has not been used. */
  const nextCode = (secret: string) => {
    ctx.clock.advance(30_000);
    return totpAt(secret, Math.floor(ctx.clock.now().getTime() / 30_000));
  };

  async function enrol(email: string) {
    await createUser(ctx.owner, fx, email, [
      { role: 'SALES_EXECUTIVE', scope: 'TEAM', brand: 'B1' },
    ]);
    const token = (await login(email).expect(200)).body.accessToken as string;
    const setup = await post(token, '/auth/mfa/setup', { password: PASSWORD }).expect(200);
    const secret = setup.body.secret as string;
    const enabled = await post(token, '/auth/mfa/enable', { code: nextCode(secret) }).expect(200);
    return { token, secret, recovery: enabled.body.recoveryCodes as string[] };
  }

  it('stores the secret sealed and the recovery codes hashed', async () => {
    const { secret, recovery } = await enrol('a@mfa.test');
    const row = await ctx.owner.user.findUniqueOrThrow({ where: { email: 'a@mfa.test' } });
    expect(row.mfaEnabled).toBe(true);
    expect(row.mfaSecret).not.toContain(secret);
    expect(recovery).toHaveLength(10);
    expect(row.mfaRecoveryCodes).not.toContain(recovery[0]);
  });

  it('asks for a code and accepts each code only once', async () => {
    const { secret } = await enrol('b@mfa.test');
    const asked = await login('b@mfa.test').expect(401);
    expect(asked.body.error.code).toBe('MFA_REQUIRED');
    const code = nextCode(secret);
    await login('b@mfa.test', code).expect(200);
    const replay = await login('b@mfa.test', code).expect(401);
    expect(replay.body.error.code).toBe('INVALID_MFA_CODE');
  });

  it('does not reveal two-step login to a wrong password', async () => {
    await enrol('c@mfa.test');
    const res = await login('c@mfa.test', undefined, 'wrong-password-1').expect(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('spends a recovery code once', async () => {
    const { recovery } = await enrol('d@mfa.test');
    await login('d@mfa.test', recovery[0].toUpperCase()).expect(200);
    await login('d@mfa.test', recovery[0]).expect(401);
  });

  it('locks the account after repeated wrong codes', async () => {
    const { secret } = await enrol('e@mfa.test');
    for (let i = 0; i < 5; i++) await login('e@mfa.test', 'zzzzzz').expect(401);
    const res = await login('e@mfa.test', nextCode(secret)).expect(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('turns off only with password and code', async () => {
    const { token, secret } = await enrol('f@mfa.test');
    await post(token, '/auth/mfa/disable', { password: PASSWORD, code: 'zzzzzz' }).expect(400);
    await post(token, '/auth/mfa/disable', { password: PASSWORD, code: nextCode(secret) }).expect(
      204,
    );
    await login('f@mfa.test').expect(200);
  });

  it('lets an administrator reset it, and signs the person out', async () => {
    const { token } = await enrol('g@mfa.test');
    const user = await ctx.owner.user.findUniqueOrThrow({ where: { email: 'g@mfa.test' } });
    const admin = (await login('admin@mfa.test').expect(200)).body.accessToken as string;
    await post(token, `/users/${user.id}/mfa/reset`, { reason: 'Not allowed' }).expect(403);
    await post(admin, `/users/${user.id}/mfa/reset`, { reason: 'Lost phone' }).expect(204);
    await ctx.http().get('/api/v1/auth/me').set(auth(token)).expect(401);
    await login('g@mfa.test').expect(200);
  });
});
