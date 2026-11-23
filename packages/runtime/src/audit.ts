/**
 * Writes the runtime's audit records (core section 15) into the grants
 * package's audit log. Recording never fails an app: a record that cannot be
 * written is reported as a diagnostic, and a record whose cause is no longer
 * in the log is written without the link rather than not at all.
 */
import { REDACTED, redact } from '@openappdefinition/grants';
import type { AppRef, AuditInput, AuditKind, AuditLog, Principal } from '@openappdefinition/grants';
import type { AppError } from './errors.ts';
import { messageOf, toJson } from './util.ts';

export interface RecordInput {
  kind: AuditKind;
  principal?: Principal | null;
  surface?: 'visual' | 'voice' | 'agent' | null;
  cause?: string | undefined;
  data?: unknown;
  error?: AppError | undefined;
  /** Coalesce into the open record of `key` first appended less than `within` ago (`AuditLog.append`). */
  coalesce?: { key: string; within: string };
}

export class Auditor {
  readonly log: AuditLog;
  readonly app: AppRef;
  private readonly onProblem: (message: string) => void;

  constructor(log: AuditLog, app: AppRef, onProblem: (message: string) => void) {
    this.log = log;
    this.app = app;
    this.onProblem = onProblem;
  }

  /** Whether the log still holds a record of this instance with this id (not evicted, not another instance's). */
  holds(id: string): boolean {
    if (id === '') return false;
    const e = this.log.get(id);
    return e !== undefined && !('evicted' in e) && e.app !== null && e.app.id === this.app.id && e.app.instance === this.app.instance;
  }

  /** Appends a record and returns its id, or `''` when it could not be written. */
  record(input: RecordInput): string {
    let data: unknown = null;
    try {
      data = input.data === undefined ? null : toJson(input.data);
    } catch (e) {
      data = { unrecordable: messageOf(e) };
    }
    const base: AuditInput = { app: this.app, kind: input.kind, data, outcome: input.error === undefined ? 'ok' : 'error' };
    if (input.principal !== undefined && input.principal !== null) base.principal = auditPrincipal(input.principal);
    if (input.surface !== undefined) base.surface = input.surface;
    if (input.error !== undefined) base.error = { code: String(input.error.code).slice(0, 256) || 'action.failed', message: String(input.error.message).slice(0, 65536) };
    const opts = input.coalesce === undefined ? undefined : { coalesce: { key: JSON.stringify([this.app.id, this.app.instance, input.coalesce.key]), within: input.coalesce.within } };
    if (input.cause !== undefined && input.cause !== '') {
      try {
        return this.log.append({ ...base, cause: input.cause }, opts).id;
      } catch {
        // The cause may have been evicted; record without the link.
      }
    }
    try {
      return this.log.append(base, opts).id;
    } catch (e) {
      this.onProblem(`an audit record could not be written: ${messageOf(e)}`);
      return '';
    }
  }
}

/** The audit form of a principal: identity and the chain it acts for. */
export function auditPrincipal(p: Principal): { id: string; kind: Principal['kind']; name?: string; onBehalfOf?: unknown } {
  const out: { id: string; kind: Principal['kind']; name?: string; onBehalfOf?: unknown } = { id: p.id, kind: p.kind };
  if (typeof p.name === 'string') out.name = p.name;
  if (p.onBehalfOf !== null && p.onBehalfOf !== undefined) out.onBehalfOf = auditPrincipal(p.onBehalfOf);
  return out;
}

/** Redacts the given top-level fields of a value (or the whole value when `all`). */
export function redactFields(value: unknown, fields: Iterable<string>, all = false): unknown {
  if (all) return REDACTED;
  const list = [...fields];
  if (list.includes('*')) return REDACTED;
  if (list.length === 0) return value;
  try {
    return redact(value, list);
  } catch {
    return REDACTED;
  }
}

export { REDACTED };
