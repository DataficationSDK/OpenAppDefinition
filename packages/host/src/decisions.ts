/**
 * Checking what comes back from the page before it reaches the runtime. The
 * page is a less trusted place than this process: whatever it sends is
 * copied as plain JSON within a size budget. Only an explicit `false` is a
 * decline; a request left out of the answer, or answered with anything that
 * is neither `false` nor a narrowing of the request, stays unanswered.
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

/**
 * The decisions the runtime is given for a page's answer to an approval:
 * `false` for a request the answer declines explicitly, a copy of the answer
 * for one it allows as asked or narrower, and nothing for every other
 * request, which therefore stays unanswered (closing the sheet or the prompt
 * decides nothing). `malformed` is told how many values were neither `false`
 * nor a narrowing of their request, never what they were.
 */
export function validateDecisions(requests: readonly ApprovalRequest[], raw: unknown, malformed?: (count: number) => void): Record<string, Decision> {
  const out: Record<string, Decision> = {};
  const answer = isPlainObject(raw) ? raw : {};
  const seen = new Set<string>();
  const twice = new Set<string>();
  let bad = 0;
  for (const r of requests) {
    const key = requestKey(r);
    if (seen.has(key)) twice.add(key);
    seen.add(key);
  }
  for (const r of requests) {
    const key = requestKey(r);
    // Two requests with one key cannot be told apart; neither is answered.
    if (twice.has(key) || Object.hasOwn(out, key) || !Object.hasOwn(answer, key)) continue;
    const given = answer[key];
    if (given === false) {
      out[key] = false;
      continue;
    }
    const copy = isPlainObject(given) ? jsonCopy(given, MAX_DECISION_TEXT) : undefined;
    if (isPlainObject(copy) && isNarrowing(r, copy as Decision)) out[key] = copy as Decision;
    else bad++;
  }
  if (bad > 0 && malformed !== undefined) malformed(bad);
  return out;
}
