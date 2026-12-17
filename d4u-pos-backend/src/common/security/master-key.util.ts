import { createHash, timingSafeEqual } from 'crypto';
import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';

/**
 * Recycle-bin "master key" check. The key comes ONLY from the environment
 * (RECYCLE_BIN_MASTER_KEY) — there is deliberately no built-in default. When it
 * is not configured the feature fails closed instead of accepting anything.
 */
export function assertMasterKey(provided: string | undefined | null, env: NodeJS.ProcessEnv = process.env): void {
  const expected = (env.RECYCLE_BIN_MASTER_KEY || '').trim();
  if (!expected) {
    throw new ServiceUnavailableException(
      'Recycle-bin master key is not configured on the server (set RECYCLE_BIN_MASTER_KEY).',
    );
  }
  const a = createHash('sha256').update(String(provided ?? '')).digest();
  const b = createHash('sha256').update(expected).digest();
  if (!timingSafeEqual(a, b)) {
    throw new UnauthorizedException('Invalid Master Key');
  }
}
