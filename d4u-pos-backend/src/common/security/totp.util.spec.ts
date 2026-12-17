import {
  base32Decode,
  base32Encode,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  hotp,
  otpauthUri,
  verifyTotp,
} from './totp.util';

describe('totp.util', () => {
  // RFC 4226 Appendix D test vectors (secret "12345678901234567890").
  const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));
  it('matches the RFC 4226 HOTP vectors', () => {
    const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    expected.forEach((code, i) => expect(hotp(RFC_SECRET, i)).toBe(code));
  });

  it('matches the RFC 6238 TOTP vector (t=59 -> 287082 for 6 digits)', () => {
    expect(verifyTotp(RFC_SECRET, '287082', { nowMs: 59_000, window: 0 })).toBe(1);
  });

  it('base32 round-trips', () => {
    const s = generateTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Encode(base32Decode(s))).toBe(s);
  });

  it('accepts +/-1 step drift, rejects further', () => {
    const now = 1_700_000_000_000;
    const step = Math.floor(now / 30000);
    const code = hotp(RFC_SECRET, step);
    expect(verifyTotp(RFC_SECRET, code, { nowMs: now })).toBe(step);
    expect(verifyTotp(RFC_SECRET, code, { nowMs: now + 30_000 })).toBe(step);
    expect(verifyTotp(RFC_SECRET, code, { nowMs: now + 90_000 })).toBeNull();
  });

  it('rejects malformed codes', () => {
    ['', 'abcdef', '12345', '1234567', null as any].forEach((c) =>
      expect(verifyTotp(RFC_SECRET, c)).toBeNull(),
    );
  });

  it('builds an otpauth URI authenticator apps accept', () => {
    const uri = otpauthUri('D4U POS', 'owner@x.com', 'ABC234');
    expect(uri.startsWith('otpauth://totp/D4U%20POS%3Aowner%40x.com?')).toBe(true);
    expect(uri).toContain('secret=ABC234');
    expect(uri).toContain('issuer=D4U+POS');
  });

  it('recovery codes are unique, readable and hash case/dash-insensitively', () => {
    const codes = generateRecoveryCodes(10);
    expect(new Set(codes).size).toBe(10);
    codes.forEach((c) => expect(c).toMatch(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/));
    expect(hashRecoveryCode(codes[0])).toBe(hashRecoveryCode(codes[0].toLowerCase().replace('-', ' ')));
  });
});
