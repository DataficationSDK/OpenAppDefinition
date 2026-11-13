/**
 * Shape checks for a resolved tree. A tree may come from a session served
 * in another process, so the painter does not assume the presenter's
 * guarantees: a node whose fields do not have the types the painter reads
 * is drawn as a placeholder, and values inside props are read through the
 * typed accessors below, which never return a value of another type.
 */
import type { Json, ViewNode } from '@openappdefinition/view';

export const MAX_KEY = 4096;
export const MAX_DEPTH = 200;

export function isPlain(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function stringList(v: unknown): boolean {
  return Array.isArray(v) && v.every((x) => typeof x === 'string');
}

/** Whether a value has the shape of a `ViewNode` in every field the painter reads. */
export function isNode(n: unknown): n is ViewNode {
  if (!isPlain(n)) return false;
  if (typeof n['key'] !== 'string' || n['key'].length === 0 || n['key'].length > MAX_KEY) return false;
  if (n['control'] !== null && (typeof n['control'] !== 'string' || n['control'].length > 512)) return false;
  if (!isPlain(n['props']) || !Array.isArray(n['children']) || !isPlain(n['slots'])) return false;
  if (typeof n['hidden'] !== 'boolean' || typeof n['disabled'] !== 'boolean') return false;
  if (!stringList(n['events']) || !stringList(n['handled']) || !stringList(n['degraded'])) return false;
  if (!isPlain(n['writable'])) return false;
  if (!Array.isArray(n['problems']) || !n['problems'].every((p) => isPlain(p) && typeof p['message'] === 'string' && typeof p['code'] === 'string')) return false;
  if (!Array.isArray(n['blocked']) || !n['blocked'].every((b) => isPlain(b) && typeof b['prop'] === 'string')) return false;
  const a = n['accessibility'];
  if (!isPlain(a) || typeof a['role'] !== 'string' || (a['label'] !== null && typeof a['label'] !== 'string')) return false;
  const r = n['replaced'];
  if (r !== null && !(isPlain(r) && typeof r['by'] === 'string' && typeof r['requested'] === 'string')) return false;
  for (const instances of Object.values(n['slots'])) {
    if (!Array.isArray(instances)) return false;
    for (const i of instances) if (!isPlain(i) || typeof i['id'] !== 'string' || !Array.isArray(i['nodes'])) return false;
  }
  return true;
}

/** Slot instances of a node, or none. */
export function slot(node: ViewNode, name: string): { id: string; nodes: ViewNode[] }[] {
  const s = Object.hasOwn(node.slots, name) ? node.slots[name] : undefined;
  return Array.isArray(s) ? s : [];
}

type Props = Readonly<Record<string, Json>>;

function own(p: Props, k: string): unknown {
  return isPlain(p) && Object.hasOwn(p, k) ? p[k] : undefined;
}

export function str(p: Props, k: string): string | undefined {
  const v = own(p, k);
  return typeof v === 'string' ? v : undefined;
}

export function num(p: Props, k: string): number | undefined {
  const v = own(p, k);
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

export function int(p: Props, k: string): number | undefined {
  const v = num(p, k);
  return v !== undefined && Number.isInteger(v) ? v : undefined;
}

export function bool(p: Props, k: string): boolean {
  return own(p, k) === true;
}

export function list(p: Props, k: string): Json[] {
  const v = own(p, k);
  return Array.isArray(v) ? (v as Json[]) : [];
}

/** The plain objects of a list. */
export function records(v: readonly Json[]): Record<string, Json>[] {
  return v.filter((x) => isPlain(x)) as Record<string, Json>[];
}

export function obj(p: Props, k: string): Record<string, Json> | undefined {
  const v = own(p, k);
  return isPlain(v) ? (v as Record<string, Json>) : undefined;
}

/** A field of an object from a tree, typed. */
export function field(o: unknown, k: string): unknown {
  return isPlain(o) && Object.hasOwn(o, k) ? o[k] : undefined;
}

export function fieldStr(o: unknown, k: string): string | undefined {
  const v = field(o, k);
  return typeof v === 'string' ? v : undefined;
}

export function fieldNum(o: unknown, k: string): number | undefined {
  const v = field(o, k);
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** One of the allowed words, or the default. */
export function oneOf<T extends string>(v: unknown, allowed: readonly T[], fallback: T): T {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fallback;
}
