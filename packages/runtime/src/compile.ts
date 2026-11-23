/**
 * The compiled form of one definition: parsed expressions, dependency sets of
 * derived entries and sources, the order in which derived entries are
 * computed, and indexes of rules and flows by trigger. Built once per
 * definition; read-only afterwards.
 */
import { compileValue, parse, parsePath, references } from '@openappdefinition/expr';
import type { CompiledValue, Expr, PathSegment } from '@openappdefinition/expr';
import { joinPointer, operation, stateKind, triggerKind } from '@openappdefinition/core';
import type {
  Action,
  Definition,
  Flow,
  FlowState,
  Linked,
  OperationMatch,
  Rule,
  StateEntry,
  Transition,
  TypeRef,
} from '@openappdefinition/core';
import { addDuration, msFromIso } from './time.ts';
import { entries, hasOwn, isObject, own } from './util.ts';

/** Dependency keys: `state.<name>` for an entry, or a whole root such as `sources`, `flows`, `parts`, `env`, `user`, `capabilities`. */
export type Dep = string;

export const GROUP_ROOTS = ['sources', 'flows', 'parts', 'capabilities', 'grants', 'env', 'user'] as const;

/** Most strings each cache of a `Compiler` keeps; the oldest is forgotten first. */
export const COMPILE_CACHE_STRINGS = 10_000;

function remember<V>(map: Map<string, V>, key: string, value: V): void {
  if (map.size >= COMPILE_CACHE_STRINGS) {
    const oldest = map.keys().next();
    if (oldest.done !== true) map.delete(oldest.value);
  }
  map.set(key, value);
}

/**
 * Parsed expressions and compiled dynamic values. Values that are objects
 * are cached by identity and held weakly, so a caller that evaluates fresh
 * objects (a renderer building props) does not keep them alive. Strings are
 * cached by text in bounded maps. Other values are cheap and not cached.
 */
export class Compiler {
  private readonly exprs = new Map<string, Expr | Error>();
  private readonly strings = new Map<string, CompiledValue | Error>();
  private readonly objects = new WeakMap<object, CompiledValue | Error>();
  private readonly paths = new Map<string, readonly PathSegment[] | Error>();

  /** A parsed always-expression. Throws the syntax error (which `check` already ruled out). */
  expr(source: string): Expr {
    let hit = this.exprs.get(source);
    if (hit === undefined) {
      try {
        hit = parse(source);
      } catch (e) {
        hit = e instanceof Error ? e : new Error(String(e));
      }
      remember(this.exprs, source, hit);
    }
    if (hit instanceof Error) throw hit;
    return hit;
  }

  /** A compiled dynamic value, cached by identity for objects and by text for strings. */
  value(v: unknown): CompiledValue {
    const obj = typeof v === 'object' && v !== null ? v : undefined;
    let hit = obj !== undefined ? this.objects.get(obj) : typeof v === 'string' ? this.strings.get(v) : undefined;
    if (hit === undefined) {
      try {
        hit = compileValue(v);
      } catch (e) {
        hit = e instanceof Error ? e : new Error(String(e));
      }
      if (obj !== undefined) this.objects.set(obj, hit);
      else if (typeof v === 'string') remember(this.strings, v, hit);
    }
    if (hit instanceof Error) throw hit;
    return hit;
  }

  /** A parsed path that may hold selectors (core section 3.2). Throws the syntax error. */
  path(source: string): readonly PathSegment[] {
    let hit = this.paths.get(source);
    if (hit === undefined) {
      try {
        hit = Object.freeze(parsePath(source, { selectors: true }));
      } catch (e) {
        hit = e instanceof Error ? e : new Error(String(e));
      }
      remember(this.paths, source, hit);
    }
    if (hit instanceof Error) throw hit;
    return hit;
  }

  /** How many strings are cached, for tests. */
  get cachedStrings(): number {
    return this.exprs.size + this.strings.size + this.paths.size;
  }
}

/** The dependency keys an expression's references read. */
export function depsOf(paths: readonly string[][], out: Set<Dep> = new Set()): Set<Dep> {
  for (const p of paths) {
    const root = p[0];
    if (root === 'state') {
      if (p.length >= 2) out.add(`state.${p[1]}`);
      else out.add('state.*');
    } else if (root !== undefined && (GROUP_ROOTS as readonly string[]).includes(root)) {
      out.add(root);
    }
  }
  return out;
}

export function exprDeps(source: string, compiler: Compiler): Set<Dep> {
  try {
    return depsOf(references(compiler.expr(source)));
  } catch {
    return new Set();
  }
}

/** Dependency keys of every expression inside a dynamic value. */
export function valueDeps(value: unknown, compiler: Compiler, out: Set<Dep> = new Set()): Set<Dep> {
  const walk = (v: unknown): void => {
    if (typeof v === 'string') {
      if (v.startsWith('=') && !v.startsWith('==')) {
        try {
          depsOf(references(compiler.expr(v.slice(1))), out);
        } catch {
          // Unparseable expressions read nothing; check rejects them before a load.
        }
      }
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (isObject(v)) for (const k of Object.keys(v)) walk(v[k]);
  };
  walk(value);
  return out;
}

export interface EntryModel {
  name: string;
  kind: 'stored' | 'derived' | 'sourced';
  type: TypeRef;
  /** The entry sets `sensitive: true`. */
  sensitive: boolean;
  /** A derived entry that sets `sensitive: false`: its value may be shown, whatever it reads. */
  shown: boolean;
  scope: 'session' | 'device' | 'user' | 'shared';
  conflict: 'lastWrite' | 'merge' | 'reject';
  key?: string;
  initial?: unknown;
  derive?: string;
  deps: Set<Dep>;
  /** What a derived entry reads of its parts' exported state: `part.entry`, `part.*` for a whole part, `*` for every part. */
  partReads?: Set<string>;
  source?: SourceModel;
}

export interface SourceModel {
  call: string;
  alias: string;
  operation?: OperationMatch;
  with?: unknown;
  deps: Set<Dep>;
  every?: string;
  onOpen: boolean;
  onChange: boolean;
  events: string[];
  /** `source.when`, when given. */
  when?: string;
  /** What `when` reads (also in `deps`). */
  whenDeps: Set<Dep>;
  /** `source.pages`, 1 when not given. */
  pages: number;
  /** The operation's `paging`, when it declares one. */
  paging?: { cursor: string; next: string; items: string };
}

export interface RuleModel {
  name: string;
  rule: Rule;
  kind: 'becomes' | 'changes' | 'event' | 'every' | 'lifecycle';
  becomes?: string;
  initial: boolean;
  changes?: string[];
  event?: string;
  every?: string;
  /** An `every` trigger with `foreground: true`: it runs only while a surface is active, whatever grant is held. */
  foreground: boolean;
  lifecycle?: 'install' | 'open' | 'close';
}

export interface FlowModel {
  name: string;
  flow: Flow;
  collection?: { entry: string; path: string[]; key: string; field: string };
  initial: string;
  states: Record<string, FlowState>;
}

export interface NodeModel {
  definition: Definition;
  linked: Linked;
  compiler: Compiler;
  entries: Map<string, EntryModel>;
  /** Derived entry names in an order where each comes after what it reads. */
  derivedOrder: string[];
  actions: Map<string, Action>;
  rules: RuleModel[];
  /** Rules with an event trigger, by event name. */
  eventRules: Map<string, RuleModel[]>;
  flows: Map<string, FlowModel>;
  /** Names of events exported to the parent. */
  exportedEvents: Set<string>;
  exportedState: string[];
  exportedActions: Set<string>;
  /** Exported input name to path segments after `state`. */
  inputs: Map<string, string[]>;
  /** Capability event names (`alias.event`) used by rules and refresh occasions. */
  usedCapabilityEvents: Set<string>;
  /** For each action, the input fields that may flow into sensitive state, so audit records redact them. */
  sensitiveInputs: Map<string, Set<string>>;
  /**
   * What is sensitive (core section 7.3): entries that set `sensitive: true`,
   * and every derived entry that reads one, directly, through other derived
   * entries or through a part's exported state that is sensitive in the part,
   * unless it sets `sensitive: false`.
   */
  sensitiveClosure: Set<string>;
  /** Visual handlers by the JSON Pointer of the value under a node's `on/<event>`. */
  handlers: Map<string, { view: string; steps: unknown[] }>;
  /** Visual bindings by the JSON Pointer of an entry of a node's `bind` map. */
  binds: Map<string, { view: string; path: string }>;
}

/**
 * Every handler and binding in the visual views of a definition, keyed by
 * JSON Pointer. A renderer names them by pointer; the steps and paths always
 * come from the definition itself.
 */
function visualSites(def: Definition): { handlers: NodeModel['handlers']; binds: NodeModel['binds'] } {
  const handlers: NodeModel['handlers'] = new Map();
  const binds: NodeModel['binds'] = new Map();
  const visual = own(own(def, 'surfaces'), 'visual');
  const walk = (node: unknown, pointer: string, view: string, depth: number): void => {
    if (!isObject(node) || depth > 200) return;
    for (const [event, h] of entries(node['on'])) {
      const steps = Array.isArray(h) ? h : isObject(h) ? [h] : undefined;
      if (steps !== undefined) handlers.set(joinPointer(`${pointer}/on`, event), { view, steps });
    }
    for (const [prop, path] of entries(node['bind'])) {
      if (typeof path === 'string') binds.set(joinPointer(`${pointer}/bind`, prop), { view, path });
    }
    if (Array.isArray(node['children'])) node['children'].forEach((c, i) => walk(c, `${pointer}/children/${i}`, view, depth + 1));
    for (const [slot, t] of entries(node['slots'])) walk(t, joinPointer(`${pointer}/slots`, slot), view, depth + 1);
    walk(node['fallback'], `${pointer}/fallback`, view, depth + 1);
  };
  for (const [view, v] of entries(own(visual, 'views'))) walk(own(v, 'body'), joinPointer('/surfaces/visual/views', view, 'body'), view, 0);
  return { handlers, binds };
}

/**
 * What is sensitive in one definition: entries that set `sensitive: true`,
 * and derived entries that read one (directly, through other derived entries,
 * through `state` as a whole, or through a part's exported state that is
 * sensitive in the part), except a derived entry that sets `sensitive: false`.
 */
function sensitiveClosure(entriesMap: Map<string, EntryModel>, order: string[], parts: ReadonlyMap<string, ReadonlySet<string>>): Set<string> {
  const out = new Set([...entriesMap.values()].filter((e) => e.sensitive).map((e) => e.name));
  const partSensitive = (read: string): boolean => {
    if (read === '*') return [...parts.values()].some((s) => s.size > 0);
    const dot = read.indexOf('.');
    const set = parts.get(read.slice(0, dot));
    if (set === undefined) return false;
    const entry = read.slice(dot + 1);
    return entry === '*' ? set.size > 0 : set.has(entry);
  };
  // `order` puts each derived entry after what it reads; further passes only guard against a cycle check let through.
  for (let pass = 0; pass <= order.length; pass++) {
    let grew = false;
    for (const name of order) {
      const e = entriesMap.get(name)!;
      if (out.has(name) || e.shown) continue;
      const deps = e.deps;
      if (
        (deps.has('state.*') && out.size > 0) ||
        [...deps].some((d) => d.startsWith('state.') && out.has(d.slice(6))) ||
        [...(e.partReads ?? [])].some(partSensitive)
      ) {
        out.add(name);
        grew = true;
      }
    }
    if (!grew) break;
  }
  return out;
}

/** What an expression reads of the parts' exported state, as `EntryModel.partReads` names it. */
function partReadsOf(source: string, compiler: Compiler): Set<string> {
  const out = new Set<string>();
  try {
    for (const p of references(compiler.expr(source))) {
      if (p[0] !== 'parts') continue;
      if (p[1] === undefined) out.add('*');
      else if (p[2] === undefined || (p[2] === 'state' && p[3] === undefined)) out.add(`${p[1]}.*`);
      else if (p[2] === 'state') out.add(`${p[1]}.${p[3]}`);
    }
  } catch {
    // Unparseable expressions read nothing; check rejects them before a load.
  }
  return out;
}

function stateEntry(name: string, raw: StateEntry, linked: Linked, compiler: Compiler): EntryModel {
  const kind = stateKind(raw);
  const r = raw as unknown as Record<string, unknown>;
  const scopeRaw = own(r, 'scope');
  const scope = scopeRaw === 'session' || scopeRaw === 'device' || scopeRaw === 'shared' || scopeRaw === 'user' ? scopeRaw : 'user';
  const conflictRaw = own(r, 'conflict');
  const conflict = conflictRaw === 'merge' || conflictRaw === 'reject' ? conflictRaw : 'lastWrite';
  const e: EntryModel = {
    name,
    kind,
    type: (own(r, 'type') ?? 'any') as TypeRef,
    sensitive: own(r, 'sensitive') === true,
    shown: kind === 'derived' && own(r, 'sensitive') === false,
    // A sourced value belongs to a person (core section 7.1); a derived value has no place of its own.
    scope: kind === 'stored' ? scope : kind === 'sourced' ? 'user' : 'session',
    conflict,
    deps: new Set(),
  };
  const key = own(r, 'key');
  if (typeof key === 'string') e.key = key;
  if (kind === 'stored' && hasOwn(r, 'initial')) e.initial = r['initial'];
  if (kind === 'derived') {
    e.derive = String(own(r, 'derive'));
    e.deps = exprDeps(e.derive, compiler);
    if (e.deps.has('parts')) e.partReads = partReadsOf(e.derive, compiler);
  }
  if (kind === 'sourced') {
    const src = own(r, 'source');
    const call = String(own(src, 'call') ?? '');
    const refresh = own(src, 'refresh');
    const on = Array.isArray(own(refresh, 'on')) ? (own(refresh, 'on') as unknown[]).filter((x): x is string => typeof x === 'string') : undefined;
    const every = own(refresh, 'every');
    const when = own(src, 'when');
    const whenDeps = typeof when === 'string' ? exprDeps(when, compiler) : new Set<Dep>();
    const deps = valueDeps(own(src, 'with'), compiler);
    for (const d of whenDeps) deps.add(d);
    const pages = own(src, 'pages');
    const s: SourceModel = {
      call,
      alias: call.split('.')[0] ?? '',
      deps,
      whenDeps,
      pages: typeof pages === 'number' && Number.isInteger(pages) && pages >= 1 ? Math.min(pages, 50) : 1,
      onOpen: on === undefined ? true : on.includes('open'),
      onChange: on === undefined ? true : on.includes('change'),
      events: (on ?? []).filter((x) => x.includes('.')),
    };
    const op = operation(linked, call);
    if (op !== undefined) {
      s.operation = op;
      const paging = op.operation.paging as { cursor?: unknown; next?: unknown; items?: unknown } | undefined;
      if (isObject(paging) && typeof paging.cursor === 'string' && typeof paging.next === 'string' && typeof paging.items === 'string') {
        s.paging = { cursor: paging.cursor, next: paging.next, items: paging.items };
      }
    }
    if (hasOwn(src, 'with')) s.with = own(src, 'with');
    if (typeof every === 'string') s.every = every;
    if (typeof when === 'string') s.when = when;
    e.source = s;
  }
  return e;
}

/** Orders derived entries so each follows the derived entries it reads. Cycles (ruled out by `check`) are broken arbitrarily. */
function derivedOrder(entriesMap: Map<string, EntryModel>): string[] {
  const order: string[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (name: string): void => {
    if (state.get(name) !== undefined) return;
    state.set(name, 'visiting');
    const e = entriesMap.get(name);
    for (const d of e?.deps ?? []) {
      if (!d.startsWith('state.')) continue;
      const dep = d.slice(6);
      if (dep === '*') {
        for (const [other, oe] of entriesMap) if (oe.kind === 'derived' && other !== name) visit(other);
      } else if (entriesMap.get(dep)?.kind === 'derived') visit(dep);
    }
    state.set(name, 'done');
    order.push(name);
  };
  for (const [name, e] of entriesMap) if (e.kind === 'derived') visit(name);
  return order;
}

function ruleModel(name: string, rule: Rule): RuleModel {
  const when = rule.when as unknown as Record<string, unknown>;
  const kind = triggerKind(when) ?? 'event';
  const m: RuleModel = { name, rule, kind, initial: own(when, 'initial') === true, foreground: own(when, 'foreground') === true };
  if (kind === 'becomes') m.becomes = String(when['becomes']);
  if (kind === 'changes') {
    try {
      m.changes = parsePath(String(when['changes']));
    } catch {
      m.changes = [];
    }
  }
  if (kind === 'event') m.event = String(when['event']);
  if (kind === 'every') m.every = String(when['every']);
  if (kind === 'lifecycle') m.lifecycle = when['lifecycle'] as RuleModel['lifecycle'];
  return m;
}

function flowModel(name: string, flow: Flow): FlowModel {
  const m: FlowModel = { name, flow, initial: flow.initial, states: (flow.states ?? {}) as Record<string, FlowState> };
  const over = own(flow, 'over');
  if (isObject(over)) {
    let path: string[] = [];
    try {
      path = parsePath(String(over['collection']));
    } catch {
      path = [];
    }
    m.collection = { entry: path[1] ?? '', path: path.slice(2), key: String(over['key']), field: String(over['field']) };
  }
  return m;
}

/** Transitions for an event in a state, as a list. */
export function transitionsOf(state: FlowState | undefined, event: string): Transition[] {
  const t = own(own(state, 'on'), event);
  if (Array.isArray(t)) return t.filter(isObject) as unknown as Transition[];
  return isObject(t) ? [t as unknown as Transition] : [];
}

/** Input fields of an action whose values may reach sensitive state through its steps. */
function sensitiveInputFields(action: Action, sensitive: Set<string>, compiler: Compiler): Set<string> {
  const out = new Set<string>();
  const visit = (steps: unknown): void => {
    if (!Array.isArray(steps)) return;
    for (const step of steps) {
      if (!isObject(step)) continue;
      for (const kindKey of ['set', 'append', 'patch']) {
        const target = step[kindKey];
        if (typeof target !== 'string') continue;
        let entry: unknown;
        try {
          const segs = compiler.path(target);
          entry = segs[0] === 'state' ? segs[1] : undefined;
        } catch {
          entry = undefined;
        }
        if (typeof entry !== 'string' || !sensitive.has(entry)) continue;
        const valueKey = kindKey === 'set' ? 'to' : kindKey === 'append' ? 'value' : 'with';
        for (const d of collectInputRefs(step[valueKey], compiler)) out.add(d);
      }
      visit(step['then']);
      visit(step['else']);
      visit(step['do']);
      visit(step['onError']);
    }
  };
  visit(action.steps);
  return out;
}

function collectInputRefs(value: unknown, compiler: Compiler): string[] {
  const out: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === 'string' && v.startsWith('=') && !v.startsWith('==')) {
      try {
        for (const p of references(compiler.expr(v.slice(1)))) if (p[0] === 'input') out.push(p[1] ?? '*');
      } catch {
        // Unparseable: nothing to collect.
      }
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (isObject(v)) for (const k of Object.keys(v)) walk(v[k]);
  };
  walk(value);
  return out;
}

/**
 * Compiles one definition. `parts` gives, for each of its parts, the
 * exported state entries that are sensitive in the part, so that what the
 * definition derives from them is sensitive too.
 */
export function compileNode(linked: Linked, parts: ReadonlyMap<string, ReadonlySet<string>> = new Map()): NodeModel {
  const def = linked.definition;
  const compiler = new Compiler();
  const entriesMap = new Map<string, EntryModel>();
  for (const [name, raw] of entries(def.state)) entriesMap.set(name, stateEntry(name, raw as StateEntry, linked, compiler));
  const actions = new Map<string, Action>();
  for (const [name, a] of entries(def.actions)) actions.set(name, a as Action);
  const rules: RuleModel[] = [];
  const eventRules = new Map<string, RuleModel[]>();
  const usedEvents = new Set<string>();
  for (const [name, r] of entries(def.rules)) {
    const m = ruleModel(name, r as Rule);
    rules.push(m);
    if (m.kind === 'event' && m.event !== undefined) {
      const list = eventRules.get(m.event) ?? [];
      list.push(m);
      eventRules.set(m.event, list);
      if (/^[a-z][a-zA-Z0-9]*\.[a-z][a-zA-Z0-9]*$/.test(m.event)) usedEvents.add(m.event);
    }
  }
  for (const e of entriesMap.values()) for (const ev of e.source?.events ?? []) usedEvents.add(ev);
  const flows = new Map<string, FlowModel>();
  for (const [name, f] of entries(def.flows)) flows.set(name, flowModel(name, f as Flow));
  const exp = def.exports ?? {};
  const inputs = new Map<string, string[]>();
  for (const [name, path] of entries(exp.inputs)) {
    try {
      inputs.set(name, parsePath(String(path)).slice(1));
    } catch {
      // check rejects malformed paths.
    }
  }
  const sensitive = new Set([...entriesMap.values()].filter((e) => e.sensitive).map((e) => e.name));
  const sensitiveInputs = new Map<string, Set<string>>();
  if (sensitive.size > 0) for (const [name, a] of actions) sensitiveInputs.set(name, sensitiveInputFields(a, sensitive, compiler));
  const order = derivedOrder(entriesMap);
  const sites = visualSites(def);
  return {
    definition: def,
    linked,
    compiler,
    entries: entriesMap,
    derivedOrder: order,
    actions,
    rules,
    eventRules,
    flows,
    exportedEvents: new Set(exp.events ?? []),
    exportedState: [...(exp.state ?? [])],
    exportedActions: new Set(exp.actions ?? []),
    inputs,
    usedCapabilityEvents: usedEvents,
    sensitiveInputs,
    sensitiveClosure: sensitiveClosure(entriesMap, order, parts),
    handlers: sites.handlers,
    binds: sites.binds,
  };
}

/** Entries whose derived value must be recomputed when `changed` keys change, in compute order. */
export function affectedDerived(model: NodeModel, changed: ReadonlySet<Dep>): string[] {
  if (changed.size === 0) return [];
  const dirty = new Set<string>();
  const anyState = [...changed].some((d) => d.startsWith('state.'));
  for (const name of model.derivedOrder) {
    const e = model.entries.get(name)!;
    let hit = false;
    for (const d of e.deps) {
      if (changed.has(d) || (d === 'state.*' && anyState)) {
        hit = true;
        break;
      }
      if (d.startsWith('state.') && dirty.has(d.slice(6))) {
        hit = true;
        break;
      }
    }
    if (hit) dirty.add(name);
  }
  return model.derivedOrder.filter((n) => dirty.has(n));
}

/** Milliseconds of an ISO duration when added at `from`, at least `min`. */
export function intervalMs(duration: string, from: string, min: number): number {
  const end = addDuration(from, duration);
  const ms = end === undefined ? Number.NaN : msFromIso(end) - msFromIso(from);
  return Number.isFinite(ms) ? Math.max(ms, min) : Number.NaN;
}
