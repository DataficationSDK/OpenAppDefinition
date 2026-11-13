/**
 * Which audit records an agent may read (core section 15: the record must
 * be readable by agents that hold access), and how much of each.
 *
 * Which records: an agent with full access to the instance sees every
 * record of the instance; any other agent sees the records whose acting
 * principal is exactly itself and every record those caused, directly or
 * through a chain of causes.
 *
 * How much: only the records of the agent's own invocations (an action it
 * started, its result, and refusals of its calls) are returned in full: the
 * agent supplied that input and already received that output. Every other
 * visible record is returned as an outline that says what happened and
 * carries no values. The outline is built from an allowlist of fields per
 * record kind, so a field the runtime adds later is withheld until it is
 * listed here.
 */
import type { AppRef, AuditEntry, AuditKind, AuditPrincipal, AuditRecord, Principal } from '@openappdefinition/grants';
import type { AgentHost } from './types.ts';

const MAX_CHAIN = 4096;
const MAX_BEHALF = 16;
const MAX_NAME = 256;
const MAX_LIST = 256;

/** Whether a recorded principal is exactly this principal: same id, kind and `onBehalfOf` chain. */
export function samePrincipal(recorded: AuditPrincipal | undefined, p: Principal): boolean {
  let a: AuditPrincipal | undefined = recorded;
  let b: Principal | null = p;
  for (let depth = 0; depth <= MAX_BEHALF; depth++) {
    if (a === undefined || b === null) return a === undefined && b === null;
    if (a.id !== b.id || a.kind !== b.kind) return false;
    a = a.onBehalfOf;
    b = b.onBehalfOf;
  }
  return false;
}

/** A record reduced to what happened, with no values. */
export interface AuditOutline {
  id: string;
  at: string;
  kind: AuditKind;
  principal?: AuditPrincipal;
  surface?: string | null;
  cause?: string;
  outcome: 'ok' | 'error';
  error?: { code: string };
  data: Record<string, unknown>;
  /** Present and true on an outline, so a reader knows the record was reduced. */
  outline: true;
}

export interface VisibleAudit {
  /** Oldest first: full records of the agent's own invocations and outlines of the rest. */
  records: (AuditRecord | AuditOutline)[];
  /** Visible records left out because only the most recent are returned. */
  omitted: number;
}

type FieldKind = 'name' | 'path' | 'names' | 'changes' | 'flag';

/**
 * The fields of `data` an outline keeps, per record kind, and what each must
 * look like. Every one is a name from the definition or the runtime's own
 * vocabulary (an action, rule, flow, stage, event, capability alias,
 * operation, code module, phase, trigger, part path, or the names of the
 * entries that changed), never a value.
 */
const OUTLINE_FIELDS: Record<AuditKind, Record<string, FieldKind>> = {
  action: { action: 'name', part: 'path', phase: 'name' },
  state: { part: 'path', phase: 'name', changes: 'changes', events: 'names', discarded: 'flag' },
  rule: { rule: 'name', part: 'path', phase: 'name', trigger: 'name' },
  flow: { flow: 'name', part: 'path', from: 'name', to: 'name', event: 'name' },
  operation: { capability: 'name', operation: 'name', event: 'name', source: 'name', part: 'path' },
  code: { module: 'name', part: 'path' },
  egress: { part: 'path' },
  lifecycle: { event: 'name' },
  'grant.issue': {},
  'grant.delegate': {},
  'grant.revoke': {},
  'grant.deny': { check: 'name', action: 'name', resource: 'name', capability: 'name', scope: 'name', request: 'name', module: 'name', part: 'path' },
  access: {},
};

function isName(v: unknown): v is string {
  return typeof v === 'string' && v.length <= MAX_NAME;
}

function names(v: unknown): string[] | undefined {
  if (!Array.isArray(v) || v.length > MAX_LIST || !v.every(isName)) return undefined;
  return [...v];
}

function field(kind: FieldKind, v: unknown): unknown {
  switch (kind) {
    case 'name':
      return isName(v) || v === null ? v : undefined;
    case 'path':
    case 'names':
      return names(v);
    case 'flag':
      return typeof v === 'boolean' ? v : undefined;
    case 'changes': {
      // `{ <part path joined by dots>: ["state.goal", "flows.review", ...] }`: names of what changed.
      if (v === null || typeof v !== 'object' || Array.isArray(v)) return undefined;
      const out: Record<string, string[]> = {};
      let count = 0;
      for (const key of Object.keys(v)) {
        if (++count > MAX_LIST || !isName(key)) return undefined;
        const list = names((v as Record<string, unknown>)[key]);
        if (list === undefined) return undefined;
        Object.defineProperty(out, key, { value: list, enumerable: true, writable: true, configurable: true });
      }
      return out;
    }
  }
}

function copyPrincipal(p: AuditPrincipal | undefined, depth = 0): AuditPrincipal | undefined {
  if (p === undefined || depth > MAX_BEHALF) return undefined;
  const out: AuditPrincipal = { id: p.id, kind: p.kind };
  if (typeof p.name === 'string') out.name = p.name;
  const behalf = copyPrincipal(p.onBehalfOf, depth + 1);
  if (behalf !== undefined) out.onBehalfOf = behalf;
  return out;
}

/** The outline of a record: what happened, by whom, when and with what outcome, and no values. */
export function outline(r: AuditRecord): AuditOutline {
  const data: Record<string, unknown> = {};
  const allowed = Object.hasOwn(OUTLINE_FIELDS, r.kind) ? OUTLINE_FIELDS[r.kind] : {};
  const source = r.data !== null && typeof r.data === 'object' && !Array.isArray(r.data) ? (r.data as Record<string, unknown>) : {};
  for (const [name, kind] of Object.entries(allowed)) {
    if (!Object.hasOwn(source, name)) continue;
    const v = field(kind, source[name]);
    if (v !== undefined) data[name] = v;
  }
  const out: AuditOutline = { id: r.id, at: r.at, kind: r.kind, outcome: r.outcome, data, outline: true };
  const principal = copyPrincipal(r.principal);
  if (principal !== undefined) out.principal = principal;
  if (r.surface !== undefined) out.surface = r.surface;
  if (r.cause !== undefined) out.cause = r.cause;
  if (r.error !== undefined) out.error = { code: r.error.code };
  return out;
}

function phaseOf(r: AuditEntry): unknown {
  const data = 'data' in r ? r.data : undefined;
  return data !== null && typeof data === 'object' ? (data as Record<string, unknown>)['phase'] : undefined;
}

function sameAction(a: AuditEntry, b: AuditEntry): boolean {
  const da = 'data' in a ? (a.data as Record<string, unknown> | null) : null;
  const db = 'data' in b ? (b.data as Record<string, unknown> | null) : null;
  if (da === null || db === null || typeof da !== 'object' || typeof db !== 'object') return false;
  return da['action'] === db['action'] && JSON.stringify(da['part'] ?? []) === JSON.stringify(db['part'] ?? []);
}

/**
 * Whether a record is one of the agent's own invocations: an action record
 * the agent started from outside (it has no cause), or the result record of
 * such an invocation. Records of actions run by other actions, of capability
 * calls and of code runs also name the agent as principal, but their inputs
 * and outputs are computed by the app, so they are outlined.
 */
function ownInvocation(audit: AgentHost['audit'], r: AuditRecord, principal: Principal): boolean {
  if (r.kind !== 'action' || !samePrincipal(r.principal, principal)) return false;
  if (r.cause === undefined) return true;
  let c: AuditEntry | undefined;
  try {
    c = audit.get(r.cause);
  } catch {
    return false;
  }
  return (
    c !== undefined &&
    !('evicted' in c) &&
    c.kind === 'action' &&
    c.cause === undefined &&
    samePrincipal(c.principal, principal) &&
    phaseOf(c) === 'invoke' &&
    phaseOf(r) === 'result' &&
    sameAction(c, r)
  );
}

/**
 * The records of the instance this agent may read, oldest first, at most
 * `max` of the most recent. `full` is whether the agent holds access to
 * every action and every resource.
 */
export function visibleAudit(audit: AgentHost['audit'], app: AppRef, principal: Principal, full: boolean, max: number): VisibleAudit {
  let all: AuditRecord[];
  try {
    all = audit.query({ app: { id: app.id, instance: app.instance } });
  } catch {
    return { records: [], omitted: 0 };
  }
  let visible: AuditRecord[];
  if (full) {
    visible = all;
  } else {
    const memo = new Map<string, boolean>();
    const reaches = (start: string): boolean => {
      const path: string[] = [];
      let cur: string | undefined = start;
      let result = false;
      while (cur !== undefined && path.length < MAX_CHAIN) {
        const known = memo.get(cur);
        if (known !== undefined) {
          result = known;
          break;
        }
        path.push(cur);
        let entry: AuditEntry | undefined;
        try {
          entry = audit.get(cur);
        } catch {
          entry = undefined;
        }
        if (entry === undefined) break;
        if (samePrincipal(entry.principal, principal)) {
          result = true;
          break;
        }
        cur = entry.cause;
      }
      for (const id of path) memo.set(id, result);
      return result;
    };
    visible = all.filter((r) => reaches(r.id));
  }
  const recent = visible.slice(Math.max(0, visible.length - max));
  const records = recent.map((r) => (ownInvocation(audit, r, principal) ? r : outline(r)));
  return { records, omitted: visible.length - recent.length };
}
