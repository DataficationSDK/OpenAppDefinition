/**
 * What the adapter passes on of the audit records the runtime gives the
 * agent's session (`App.audit`, core section 15, "Who reads the audit log").
 * The runtime decides which records the agent sees and which of them are in
 * full; the adapter never adds to that. It passes on no more than this:
 *
 * - In full, only `action` records: the agent's own invocations, their
 *   results and its refused calls, whose input it supplied and whose output
 *   it received. Any other record the runtime gives in full is passed on as
 *   the runtime's own outline of it.
 * - Of an outline, its id, time, instance, kind, cause, outcome and error
 *   code, and of its `data` only the names listed below for its kind. A
 *   field not listed is withheld until it is.
 * - No record the log let go of.
 */
import { outline } from '@openappdefinition/grants';
import type { AuditKind, AuditRecord } from '@openappdefinition/grants';

/** The members of an outline's `data` passed on, per record kind: names only, never a value. */
const OUTLINE_DATA: Readonly<Record<AuditKind, readonly string[]>> = {
  action: ['action', 'part', 'phase'],
  operation: ['capability', 'operation', 'part'],
  event: ['capability', 'event', 'part'],
  egress: ['part'],
  code: ['module', 'part'],
  rule: ['rule', 'part', 'phase'],
  flow: ['flow', 'part', 'from', 'to'],
  handler: ['part'],
  timer: ['rule', 'flow', 'source', 'part'],
  state: ['part'],
  lifecycle: ['event'],
  update: ['check'],
  access: [],
  'grant.issue': [],
  'grant.delegate': [],
  'grant.revoke': [],
  'grant.deny': ['check', 'request', 'part', 'capability', 'scope', 'module', 'action', 'resource'],
};

const OUTLINE_MEMBERS = ['id', 'outline', 'at', 'app', 'kind', 'cause', 'outcome', 'error'] as const;

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * One record as the adapter passes it on, or undefined to leave it out. A
 * record in full that is not an `action` record becomes the runtime's
 * outline of it; every outline is then cut to the members above.
 */
export function narrowRecord(record: unknown): unknown {
  if (!isObject(record) || record['evicted'] === true) return undefined;
  const kind = record['kind'];
  if (typeof kind !== 'string' || !Object.hasOwn(OUTLINE_DATA, kind)) return undefined;
  let r: Record<string, unknown> = record;
  if (r['outline'] !== true) {
    if (kind === 'action') return r;
    try {
      r = outline(record as unknown as AuditRecord) as unknown as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }
  const out: Record<string, unknown> = {};
  for (const m of OUTLINE_MEMBERS) if (Object.hasOwn(r, m)) out[m] = r[m];
  if (isObject(out['error'])) out['error'] = { code: String(out['error']['code']) };
  const data: Record<string, unknown> = {};
  const given = isObject(r['data']) ? r['data'] : {};
  for (const name of OUTLINE_DATA[kind as AuditKind]) if (Object.hasOwn(given, name)) data[name] = given[name];
  out['data'] = data;
  out['outline'] = true;
  return out;
}
