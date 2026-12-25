import { base32Decode, base32Encode, matchTotp, newTotpSecret, totpAt } from './totp';

// RFC 6238 appendix B (SHA-1), last six digits of the published eight-digit values.
const SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('TOTP', () => {
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1234567890, '005924'],
    [2000000000, '279037'],
  ])('matches the RFC vector at %i s', (seconds, code) => {
    expect(totpAt(SECRET, Math.floor(seconds / 30))).toBe(code);
  });

  it('round-trips base32', () => {
    const secret = newTotpSecret();
    expect(secret).toHaveLength(32);
    expect(base32Encode(base32Decode(secret))).toBe(secret);
  });

  it('allows one step of drift and no more', () => {
    const now = new Date(1_234_567_890_000);
    const step = Math.floor(1_234_567_890 / 30);
    expect(matchTotp(SECRET, totpAt(SECRET, step - 1), now)).toBe(step - 1);
    expect(matchTotp(SECRET, totpAt(SECRET, step + 1), now)).toBe(step + 1);
    expect(matchTotp(SECRET, totpAt(SECRET, step - 2), now)).toBeNull();
    expect(matchTotp(SECRET, 'abcdef', now)).toBeNull();
  });
});
