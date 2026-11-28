/**
 * A demonstration provider for `com.example.expenses:claims`, the expense
 * system contract of the examples: it keeps the policy it is given, the
 * claims filed so far and every claim filed through it, and moves a filed
 * claim through review on the host's clock.
 *
 * Starting data:
 *
 * ```json
 * {
 *   "policy": { "version": "2026.10", "currency": "USD", "submitBy": 5, "limits": [] },
 *   "claims": [ { "id": "CLM-20431", "status": "paid", "submittedAt": "...", "total": 412.8, "currency": "USD", "references": [] } ],
 *   "review": [ { "after": "PT1M", "status": "approved" }, { "after": "PT2M", "status": "paid" } ]
 * }
 * ```
 *
 * `policy` is required; `claims` (the claims filed before) and `review` (what
 * happens to a claim filed, each step a delay after filing) are optional.
 */
import type { Catalog, TypeContext } from '@openappdefinition/core';
import { moveDates } from './dates.ts';
import { cents, delayProblem, demoProvider, idProblems, listProblems, seedShape } from './demo.ts';
import type { Announce, DemoData, DemoKind, DemoOptions, DemoProblem, DemoProvider, DemoSpec, Due } from './demo.ts';
import type { RecordValue } from './records.ts';
import { catalogTypeContext } from '@openappdefinition/core';
import { durationMs, fail, hasOwn, isObject, isoFromMs, jsonSize, msFromIso } from './util.ts';

export const EXPENSES_CONTRACT = 'com.example.expenses:claims';

/** The bounds of the demonstration expense system. */
export const EXPENSES_LIMITS = Object.freeze({
  /** Most claims the starting data may hold. */
  seedClaims: 500,
  /** Most claims that may be filed in one data set. */
  filedClaims: 200,
  /** Most lines on one claim. */
  lines: 100,
  /** Most bytes of one claim as filed (its input), as JSON. */
  claimBytes: 64 * 1024,
  /** Most steps of review. */
  reviewSteps: 3,
});

const REVIEW_STATUSES = ['approved', 'rejected', 'paid'] as const;
const KEYS = ['policy', 'claims', 'review'] as const;
const EXAMPLE = '{ "policy": { "version": "1", "currency": "USD", "submitBy": 5, "limits": [] } }';

interface Step {
  after: string;
  status: (typeof REVIEW_STATUSES)[number];
  note?: string;
}

function reviewProblems(review: unknown): DemoProblem[] {
  if (!Array.isArray(review)) return [{ at: 'review', message: 'review must be a list of steps, each { "after": "PT1M", "status": "paid" }' }];
  if (review.length > EXPENSES_LIMITS.reviewSteps) return [{ at: 'review', message: `review has at most ${EXPENSES_LIMITS.reviewSteps} steps, and this one has ${review.length}` }];
  const problems: DemoProblem[] = [];
  let last = 0;
  const seen = new Set<string>();
  review.forEach((step, i) => {
    const at = `review.${i}`;
    if (!isObject(step)) {
      problems.push({ at, message: 'each step of review is { "after": "<duration>", "status": "approved" | "rejected" | "paid", "note"?: "<text>" }' });
      return;
    }
    for (const k of Object.keys(step)) if (!['after', 'status', 'note'].includes(k)) problems.push({ at: `${at}.${k}`, message: `a step of review holds only after, status and note; remove ${k}` });
    const delay = delayProblem(step['after']);
    if (delay !== undefined) problems.push({ at: `${at}.after`, message: delay });
    else {
      const ms = durationMs(step['after']);
      if (ms <= last) problems.push({ at: `${at}.after`, message: 'each step of review comes later after filing than the one before it' });
      last = ms;
    }
    const status = step['status'];
    if (!(REVIEW_STATUSES as readonly unknown[]).includes(status)) problems.push({ at: `${at}.status`, message: 'a step of review moves a claim to approved, rejected or paid' });
    else {
      if (seen.has('rejected') || seen.has('paid')) problems.push({ at: `${at}.status`, message: 'a claim rejected or paid is settled: no step of review comes after it' });
      if (seen.has(status as string)) problems.push({ at: `${at}.status`, message: `a claim is ${String(status)} once` });
      seen.add(status as string);
    }
    if (hasOwn(step, 'note') && (typeof step['note'] !== 'string' || step['note'].length > 500)) problems.push({ at: `${at}.note`, message: 'a note is text of at most 500 characters' });
  });
  return problems;
}

function seedProblems(seed: unknown, ctx: TypeContext): DemoProblem[] {
  const problems = seedShape(seed, KEYS, ['policy'], EXAMPLE);
  if (!isObject(seed) || problems.some((p) => p.at === '' && !p.message.includes('needs'))) return problems;
  if (hasOwn(seed, 'policy')) problems.push(...listProblems(ctx, [seed['policy']], 'policy', 'Policy', 1, 'policy').map((p) => ({ ...p, at: p.at.replace(/^policy\.0/, 'policy') })));
  if (hasOwn(seed, 'claims')) {
    const claims = seed['claims'];
    const found = listProblems(ctx, claims, 'claims', 'Claim', EXPENSES_LIMITS.seedClaims, 'claims');
    problems.push(...found);
    if (found.length === 0 && Array.isArray(claims)) {
      problems.push(...idProblems(claims, 'claims', (c) => (isObject(c) ? c['id'] : undefined)));
      const currency = isObject(seed['policy']) ? seed['policy']['currency'] : undefined;
      claims.forEach((c, i) => {
        if (isObject(c) && c['currency'] !== currency) problems.push({ at: `claims.${i}.currency`, message: `a claim's total is in the policy currency, ${String(currency)}` });
      });
    }
  }
  if (hasOwn(seed, 'review')) problems.push(...reviewProblems(seed['review']));
  return problems;
}

/** How the ids of filed claims continue those of the starting data: the prefix and the digits of the highest numbered one. */
function idPattern(claims: { id: string }[]): { prefix: string; next: number; width: number } {
  let best: { prefix: string; next: number; width: number } | undefined;
  for (const c of claims) {
    const m = /^(.*?)(\d{1,15})$/.exec(c.id);
    if (m === null) continue;
    const n = Number(m[2]);
    if (best === undefined || n + 1 > best.next) best = { prefix: m[1]!, next: n + 1, width: m[2]!.length };
  }
  return best ?? { prefix: 'claim-', next: 1, width: 1 };
}

function claimRecord(claim: Record<string, unknown>, seq: number, more: Record<string, unknown> = {}): RecordValue {
  return { id: `claim:${String(claim['id'])}`, kind: 'claim', seq, claim, ...more } as RecordValue;
}

function policyOf(data: DemoData): Record<string, unknown> {
  const p = data.get('policy')?.['policy'];
  if (!isObject(p)) fail('the expense system has no policy');
  return p;
}

const spec: DemoSpec = {
  contract: EXPENSES_CONTRACT,
  idSuffix: 'expenses',
  operations: ['getPolicy', 'listClaims', 'submitClaim'],
  events: ['claimUpdated'],
  seedProblems,
  start(seed, ctx, _now, days) {
    const claims = (Array.isArray(seed['claims']) ? (moveDates(ctx, 'Claim[]', seed['claims'], days) as Record<string, unknown>[]) : []).map((c, i) => claimRecord(c, i));
    const policy = moveDates(ctx, 'Policy', seed['policy'], days);
    return {
      records: [{ id: 'policy', kind: 'policy', policy } as RecordValue, ...claims],
      meta: { ids: idPattern(claims.map((r) => r['claim'] as { id: string })), seq: claims.length, filed: 0, review: Array.isArray(seed['review']) ? seed['review'] : [] },
      due: [],
    };
  },
  async call(operation, input, data, now, caller) {
    switch (operation) {
      case 'getPolicy':
        return policyOf(data);
      case 'listClaims': {
        const since = typeof input['since'] === 'string' ? input['since'] : undefined;
        return data
          .all('claim')
          .filter((r) => since === undefined || String((r['claim'] as Record<string, unknown>)['submittedAt']).slice(0, 10) >= since)
          .sort((a, b) => {
            const at = (r: RecordValue): number => msFromIso(String((r['claim'] as Record<string, unknown>)['submittedAt']));
            return at(b) - at(a) || Number(b['seq']) - Number(a['seq']);
          })
          .map((r) => r['claim']);
      }
      case 'submitClaim': {
        const lines = input['lines'] as Record<string, unknown>[];
        if (lines.length === 0) fail('a claim needs at least one line');
        if (lines.length > EXPENSES_LIMITS.lines) fail(`a claim holds at most ${EXPENSES_LIMITS.lines} lines; file the rest as another claim`);
        const size = jsonSize(input);
        if (size > EXPENSES_LIMITS.claimBytes) fail(`a claim may take at most ${EXPENSES_LIMITS.claimBytes} bytes as JSON, and this one takes ${size}; file fewer lines or shorter text`);
        const policy = policyOf(data);
        const currency = policy['currency'];
        const other = lines.find((l) => l['currency'] !== currency);
        if (other !== undefined) fail(`every line of a claim is in the policy currency, ${String(currency)}; ${String(other['reference'])} is in ${String(other['currency'])}`);
        return caller.once.run(caller.app, caller.ctx, caller.identity, input, async () => {
          const filed = Number(data.meta['filed'] ?? 0);
          if (filed >= EXPENSES_LIMITS.filedClaims) fail(`this demonstration expense system keeps at most ${EXPENSES_LIMITS.filedClaims} filed claims, and holds that many; start the app again from its sample to file more`);
          const ids = (isObject(data.meta['ids']) ? data.meta['ids'] : { prefix: 'claim-', next: 1, width: 1 }) as { prefix: string; next: number; width: number };
          let n = ids.next;
          const idFor = (k: number): string => `${ids.prefix}${String(k).padStart(ids.width, '0')}`;
          while (data.get(`claim:${idFor(n)}`) !== null) n++;
          const claim = {
            id: idFor(n),
            status: 'submitted',
            submittedAt: isoFromMs(now),
            total: cents(lines.reduce((sum, l) => sum + (l['amount'] as number), 0)),
            currency,
            references: lines.map((l) => l['reference'] as string),
          };
          const review = (Array.isArray(data.meta['review']) ? data.meta['review'] : []) as Step[];
          const seq = Number(data.meta['seq'] ?? 0);
          data.put(claimRecord(claim, seq, { filedBy: caller.person, steps: review }));
          review.forEach((step, i) => data.schedule({ at: now + durationMs(step.after), ref: `${claim.id}#${i}` } satisfies Due));
          data.meta['ids'] = { ...ids, next: n + 1 };
          data.meta['seq'] = seq + 1;
          data.meta['filed'] = filed + 1;
          return claim;
        });
      }
    }
    return fail(`no operation ${operation}`);
  },
  due(ref, data): Announce[] {
    const hash = ref.lastIndexOf('#');
    const record = data.get(`claim:${ref.slice(0, hash)}`);
    const step = (record?.['steps'] as Step[] | undefined)?.[Number(ref.slice(hash + 1))];
    if (record === null || step === undefined) return [];
    const claim = { ...(record['claim'] as Record<string, unknown>), status: step.status, ...(step.note === undefined ? {} : { note: step.note }) };
    data.put({ ...record, claim } as RecordValue);
    return [{ event: 'claimUpdated', payload: { claim }, person: typeof record['filedBy'] === 'string' ? record['filedBy'] : data.person }];
  },
};

/** A demonstration provider of `com.example.expenses:claims`. */
export function expensesDemoProvider(options: DemoOptions): DemoProvider {
  return demoProvider(spec, options);
}

export const EXPENSES_DEMO: DemoKind = {
  contract: EXPENSES_CONTRACT,
  major: 1,
  holds: 'the policy, the claims filed before and how a filed claim is reviewed',
  seedProblems: (seed: unknown, catalog: Catalog) => seedProblems(seed, catalogTypeContext(catalog)),
  provider: expensesDemoProvider,
};
