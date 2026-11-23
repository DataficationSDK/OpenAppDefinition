/**
 * What a value was computed from that is sensitive (core section 7.3).
 *
 * A **label** is the set of sensitive entries a value was computed from,
 * each named by its part path and entry name (`pin`, `budget.saved`);
 * empty when it was computed from nothing sensitive. A value is computed
 * from what its expression refers to (expressions.md, "Static analysis"),
 * except the tests of conditional expressions: the result of
 * `state.secret > 100 ? 'a' : 'b'` is not computed from `state.secret`. A
 * reference to a sensitive entry (or to the whole `state`, or to a part's
 * exported state that is sensitive in the part) adds that entry; a
 * reference to a local name, an `input` field, an `event` field, `error` or
 * `item` adds the label that value carries. A stored entry that is not
 * sensitive adds nothing, whatever was written to it.
 *
 * Labels decide what the audit log records in full and what it redacts,
 * value by value, and what message an agent is told.
 */
import { references, valueExpressions } from '@openappdefinition/expr';
import type { Expr } from '@openappdefinition/expr';
import type { Compiler } from './compile.ts';
import type { AppNode } from './node.ts';
import { REDACTED } from './audit.ts';
import { define, isObject } from './util.ts';

export type Label = ReadonlySet<string>;

export const CLEAN: Label = Object.freeze(new Set<string>()) as Label;

/** The labels of a value's top-level fields, and of anything in it no field accounts for. */
export interface Fields {
  whole: Label;
  fields: Readonly<Record<string, Label>>;
}

export const CLEAN_FIELDS: Fields = Object.freeze({ whole: CLEAN, fields: Object.freeze({}) });

/** What the labels of the names in scope are, where an expression is evaluated. */
export interface LabelEnv {
  locals: Readonly<Record<string, Label>>;
  input: Fields;
  event: Fields;
  error: Label;
  item: Label;
  /**
   * `view.<name>`, which the runtime does not follow from write to write:
   * the label of each view input and view state entry, as the definition
   * gives it (`viewlabels.ts`). A name not listed counts as `whole`.
   */
  view: Fields;
}

export const CLEAN_ENV: LabelEnv = Object.freeze({ locals: Object.freeze({}), input: CLEAN_FIELDS, event: CLEAN_FIELDS, error: CLEAN, item: CLEAN, view: CLEAN_FIELDS });

export function isClean(l: Label | undefined): boolean {
  return l === undefined || l.size === 0;
}

/** The union of labels. */
export function join(...ls: (Label | undefined)[]): Label {
  let out: Set<string> | undefined;
  let only: Label | undefined;
  for (const l of ls) {
    if (l === undefined || l.size === 0) continue;
    if (only === undefined && out === undefined) {
      only = l;
      continue;
    }
    if (out === undefined) out = new Set(only);
    for (const x of l) out.add(x);
  }
  return out ?? only ?? CLEAN;
}

/** The label of a field (`input.x`), or of the whole value when no field is named. */
export function fieldLabel(f: Fields, name: string | undefined): Label {
  if (name === undefined) return join(f.whole, ...Object.values(f.fields));
  return join(f.whole, Object.hasOwn(f.fields, name) ? f.fields[name] : undefined);
}

/** The label of `view.<name>`, or of the whole `view` when no name is given; a name `f` does not list counts as `f.whole`. */
export function viewLabel(f: Fields, name: string | undefined): Label {
  if (name !== undefined && Object.hasOwn(f.fields, name)) return f.fields[name]!;
  return join(f.whole, ...Object.values(f.fields));
}

/** The labels of a value whose fields all carry one label. */
export function fieldsOf(label: Label): Fields {
  return label.size === 0 ? CLEAN_FIELDS : { whole: label, fields: {} };
}

/** An entry's name in a label: its part path and name. */
export function qualified(node: AppNode, entry: string): string {
  return [...node.path, entry].join('.');
}

/** The label of a node's sensitive entry, or nothing for an entry that is not sensitive. */
export function entryLabel(node: AppNode, entry: string | undefined): Label {
  return entry !== undefined && node.model.sensitiveClosure.has(entry) ? new Set([qualified(node, entry)]) : CLEAN;
}

/** Every sensitive entry of a node: what reading its whole `state` reads. */
export function nodeLabel(node: AppNode): Label {
  const c = node.model.sensitiveClosure;
  return c.size === 0 ? CLEAN : new Set([...c].map((e) => qualified(node, e)));
}

const readableCache = new WeakMap<AppNode, Label>();

/**
 * Everything sensitive a definition can read: its own sensitive entries,
 * the exported state of each part that is sensitive in the part, and, for a
 * part that exports an action, everything that part can read, since the
 * action's output may be computed from it. A value whose label cannot be
 * known counts as computed from all of it.
 */
export function readableLabel(node: AppNode): Label {
  const hit = readableCache.get(node);
  if (hit !== undefined) return hit;
  const found: Label[] = [nodeLabel(node)];
  for (const child of node.children.values()) {
    for (const e of child.model.exportedState) if (child.model.sensitiveClosure.has(e)) found.push(new Set([qualified(child, e)]));
    if (child.model.exportedActions.size > 0) found.push(readableLabel(child));
  }
  const out = join(...found);
  readableCache.set(node, out);
  return out;
}

const valueRefCache = new WeakMap<Compiler, Map<string, readonly string[][]>>();
const fullRefCache = new WeakMap<Compiler, Map<string, readonly string[][]>>();

/** An expression with the test of every conditional replaced by `null`: what its value is computed from. */
function withoutTests(e: unknown): unknown {
  if (e === null || typeof e !== 'object') return e;
  if (Array.isArray(e)) return e.map(withoutTests);
  const node = e as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(node)) out[k] = node['kind'] === 'conditional' && k === 'test' ? { kind: 'literal', pos: node['pos'], value: null } : withoutTests(node[k]);
  return out;
}

function refsOf(compiler: Compiler, source: string, full: boolean): readonly string[][] {
  const caches = full ? fullRefCache : valueRefCache;
  let cache = caches.get(compiler);
  if (cache === undefined) {
    cache = new Map();
    caches.set(compiler, cache);
  }
  let hit = cache.get(source);
  if (hit === undefined) {
    try {
      const expr = compiler.expr(source);
      hit = references(full ? expr : (withoutTests(expr) as Expr));
    } catch {
      hit = [];
    }
    if (cache.size > 10_000) cache.clear();
    cache.set(source, hit);
  }
  return hit;
}

/** The label of what references read. */
export function labelOfRefs(node: AppNode, refs: readonly string[][], env: LabelEnv): Label {
  const found: Label[] = [];
  for (const p of refs) {
    const [root, a, b, c] = p;
    switch (root) {
      case 'state':
      case 'sources':
        found.push(a === undefined ? nodeLabel(node) : entryLabel(node, a));
        break;
      case 'parts':
        for (const [name, child] of node.children) {
          if (a !== undefined && a !== name) continue;
          if (b !== undefined && b !== 'state') continue;
          for (const e of child.model.exportedState) if ((c === undefined || c === e) && child.model.sensitiveClosure.has(e)) found.push(new Set([qualified(child, e)]));
        }
        break;
      case 'input':
        found.push(fieldLabel(env.input, a));
        break;
      case 'event':
        found.push(fieldLabel(env.event, a));
        break;
      case 'error':
        found.push(env.error);
        break;
      case 'item':
        // A presenter passes the element of a repeated node as a local name `item`.
        found.push(join(env.item, Object.hasOwn(env.locals, 'item') ? env.locals['item'] : undefined));
        break;
      case 'view':
        found.push(viewLabel(env.view, a));
        break;
      default:
        if (root !== undefined && Object.hasOwn(env.locals, root)) found.push(env.locals[root]!);
    }
  }
  return join(...found);
}

/** The label of an expression's value; with `full`, of everything it reads, its conditions included (for its errors). */
export function labelOfExpr(node: AppNode, source: string, env: LabelEnv, full = false): Label {
  if (node.model.sensitiveClosure.size === 0 && node.children.size === 0 && envClean(env)) return CLEAN;
  return labelOfRefs(node, refsOf(node.model.compiler, source, full), env);
}

function envClean(env: LabelEnv): boolean {
  return env === CLEAN_ENV || (isClean(env.error) && isClean(env.item) && isClean(fieldLabel(env.view, undefined)) && isClean(fieldLabel(env.input, undefined)) && isClean(fieldLabel(env.event, undefined)) && Object.values(env.locals).every(isClean));
}

/** The label of a dynamic value: the union of the labels of the expressions in it. */
export function labelOfValue(node: AppNode, value: unknown, env: LabelEnv, full = false): Label {
  if (value === undefined || value === null) return CLEAN;
  if (typeof value === 'string') return value.startsWith('=') && !value.startsWith('==') ? labelOfExpr(node, value.slice(1), env, full) : CLEAN;
  if (typeof value !== 'object') return CLEAN;
  const found: Label[] = [];
  try {
    for (const x of valueExpressions(value)) found.push(labelOfExpr(node, x.source, env, full));
  } catch {
    return readableLabel(node);
  }
  return join(...found);
}

/** The labels of a dynamic value's top-level fields, when it is written as a map; otherwise of the value as a whole. */
export function fieldsOfValue(node: AppNode, value: unknown, env: LabelEnv): Fields {
  if (!isObject(value)) return fieldsOf(labelOfValue(node, value, env));
  const fields: Record<string, Label> = {};
  let any = false;
  for (const k of Object.keys(value)) {
    const l = labelOfValue(node, value[k], env);
    if (l.size > 0) {
      fields[k] = l;
      any = true;
    }
  }
  return any ? { whole: CLEAN, fields } : CLEAN_FIELDS;
}

/** The labels of a value whose fields carry the given labels (`{ input, output }` of `action:<name>`). */
export function fieldsFrom(fields: Record<string, Label>): Fields {
  const kept: Record<string, Label> = {};
  let any = false;
  for (const k of Object.keys(fields)) {
    if (fields[k]!.size > 0) {
      kept[k] = fields[k]!;
      any = true;
    }
  }
  return any ? { whole: CLEAN, fields: kept } : CLEAN_FIELDS;
}

/** An input as recorded: each field computed from a sensitive value redacted, every other field in full. */
export function labelledInput(input: unknown, labels: Fields): unknown {
  if (!isClean(labels.whole)) return REDACTED;
  const names = Object.keys(labels.fields);
  if (names.length === 0) return input;
  if (!isObject(input)) return REDACTED;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(input)) define(out, k, isClean(labels.fields[k]) ? input[k] : REDACTED);
  return out;
}
