/**
 * Checking what comes back from the page before it reaches the runtime. The
 * page is a less trusted place than this process: whatever it sends is
 * copied as plain JSON within a size budget, and a decision that is not a
 * decline or a narrowing of its request becomes a decline.
 */
import { isNarrowing, requestKey } from '@openappdefinition/web';
import type { ApprovalRequest, Decision } from '@openappdefinition/runtime';

const MAX_DECISION_TEXT = 16 * 1024;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
}

/** A fresh JSON copy of a value, or undefined when it is not JSON data or too large. */
export function jsonCopy(value: unknown, maxText: number): unknown {
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    return undefined;
  }
  if (text === undefined || text.length > maxText) return undefined;
  return JSON.parse(text) as unknown;
}

/** The decisions the runtime is given for a page's answer to an approval: every request keyed, each `false` or a narrowing. */
export function validateDecisions(requests: readonly ApprovalRequest[], raw: unknown): Record<string, Decision> {
  const out: Record<string, Decision> = {};
  const answer = isPlainObject(raw) ? raw : {};
  for (const r of requests) {
    const key = requestKey(r);
    if (Object.hasOwn(out, key)) {
      // Two requests with one key cannot be told apart; neither is approved.
      out[key] = false;
      continue;
    }
    const given = Object.hasOwn(answer, key) ? answer[key] : false;
    if (given === false || !isPlainObject(given)) {
      out[key] = false;
      continue;
    }
    const copy = jsonCopy(given, MAX_DECISION_TEXT);
    out[key] = isPlainObject(copy) && isNarrowing(r, copy as Decision) ? (copy as Decision) : false;
  }
  return out;
}

/** A page's answer to a confirmation: only `true` confirms. */
export function validateConfirmation(raw: unknown): boolean {
  return raw === true;
}
