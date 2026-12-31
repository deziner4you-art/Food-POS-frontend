import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { IS_PUBLIC_KEY } from '../decorators';

// What a product costs us, and the margin on it, are never shown to visitors.
const PRIVATE_KEYS = new Set(['cost', 'margin_pct']);

export function stripCost(value: any): any {
  if (Array.isArray(value)) return value.map(stripCost);
  if (!value || typeof value !== 'object') return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value; // Date and friends
  const out: Record<string, any> = {};
  for (const [key, child] of Object.entries(value)) {
    if (!PRIVATE_KEYS.has(key)) out[key] = stripCost(child);
  }
  return out;
}

/** Applies to every @Public() route, including ones added later. */
@Injectable()
export class PublicCostInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    return isPublic ? next.handle().pipe(map(stripCost)) : next.handle();
  }
}
