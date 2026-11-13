/** Principals as callers hand them in: checked and copied before the runtime trusts them. */
import type { Principal } from '@openappdefinition/grants';
import { isObject } from './util.ts';

/** A clean copy of a principal, or undefined when it lacks an id or a known kind. */
export function normalizePrincipal(p: unknown, depth = 0): Principal | undefined {
  if (depth > 16) return undefined;
  if (!isObject(p) || typeof p['id'] !== 'string' || p['id'] === '') return undefined;
  const kind = p['kind'];
  if (kind !== 'person' && kind !== 'agent' && kind !== 'app') return undefined;
  const roles = Array.isArray(p['roles']) ? p['roles'].filter((r): r is string => typeof r === 'string') : [];
  const out: Principal = { id: p['id'], kind, roles, onBehalfOf: null };
  if (typeof p['name'] === 'string') out.name = p['name'];
  const behalf = p['onBehalfOf'];
  if (behalf !== null && behalf !== undefined) {
    const b = normalizePrincipal(behalf, depth + 1);
    if (b === undefined) return undefined;
    out.onBehalfOf = b;
  }
  return out;
}

