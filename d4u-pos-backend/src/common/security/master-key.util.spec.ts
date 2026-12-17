import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { assertMasterKey } from './master-key.util';

describe('assertMasterKey', () => {
  it('fails closed when no key is configured (no hardcoded default)', () => {
    expect(() => assertMasterKey('MASTER_2026', {} as any)).toThrow(ServiceUnavailableException);
    expect(() => assertMasterKey('', { RECYCLE_BIN_MASTER_KEY: '  ' } as any)).toThrow(ServiceUnavailableException);
  });
  it('rejects the old hardcoded value and wrong/missing keys', () => {
    const env = { RECYCLE_BIN_MASTER_KEY: 's3cret-xyz' } as any;
    expect(() => assertMasterKey('MASTER_2026', env)).toThrow(UnauthorizedException);
    expect(() => assertMasterKey(undefined, env)).toThrow(UnauthorizedException);
  });
  it('accepts the configured key', () => {
    expect(() => assertMasterKey('s3cret-xyz', { RECYCLE_BIN_MASTER_KEY: 's3cret-xyz' } as any)).not.toThrow();
  });
});
