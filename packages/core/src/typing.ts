/**
 * Static types in a definition (validation.md, "Static types in a
 * definition"): the static type of every root and local name at each
 * position the site walk visits, the types of the places values go, and the
 * comparison of a computed value's type with the type of its place
 * (expressions.md, "Compatible types").
 *
 * Types are attached to the site walk: the checker records the type of each
 * site as the walk reaches it, and a local name or an `item` is typed from
 * the site that gives its value, which the walk always reaches first. Every
 * type is computed once and kept, so typing costs time in proportion to the
 * definition.
 */
import { ANY, BOOLEAN, NULL, NUMBER, STRING, isKnown, listOf, mapOf, parsePath, unionAll } from '@openappdefinition/expr';
import type { MapType, StaticType } from '@openappdefinition/expr';
import { capabilityContract, capabilityEvent, catalogContext, controlContract, splitMemberRef } from './link.ts';
import type { Linked } from './link.ts';
import { stateKind } from './model.ts';
import type { ElementSource, LocalBinding, SiteContext } from './sites.ts';
import { definitionTypeContext } from './types.ts';
import type { StaticTypes, TypeContext } from './types.ts';
import { asArray, asObject, asString, entriesOf, isObject, keysOf, own } from './util.ts';
import type { Obj } from './util.ts';

// Union of many types

/** Parts a single union is built from; more are joined in groups, so a large union costs time in proportion to its parts. */
const UNION_GROUP = 32;

/**
 * The union of any number of types ("Union" in expressions.md). The union is
 * the same however its parts are grouped, so many parts are joined in groups
 * of a bounded size, which keeps a union of thousands of distinct parts from
 * costing time in proportion to the square of their number.
 */
export function unionMany(types: readonly StaticType[]): StaticType {
  const distinct: StaticType[] = [];
  const seen = new Set<StaticType>();
  for (const t of types) {
    if (t.kind === 'any') return ANY;
    if (t.kind === 'null' || seen.has(t)) continue;
    seen.add(t);
    distinct.push(t);
  }
  let level = distinct;
  while (level.length > UNION_GROUP) {
    const next: StaticType[] = [];
    for (let i = 0; i < level.length; i += UNION_GROUP) {
      const u = unionAll(level.slice(i, i + UNION_GROUP));
      if (u.kind === 'any') return ANY;
      next.push(u);
    }
    level = next;
  }
  return unionAll(level);
}

// Compatibility

/** Deepest nesting of pairs one comparison follows. Types from a document at most 256 levels deep stay far below it. */
export const MAX_COMPARE_DEPTH = 1000;
/** Pairs of types one comparison may examine that no earlier comparison decided. */
export const MAX_COMPARE_PAIRS = 1_000_000;
/** Pairs of types all the comparisons of one comparer may examine together. */
export const MAX_COMPARER_PAIRS = 10_000_000;

/** The result of comparing a value's type with a declared type: compatible, incompatible, or not decided because the comparison reached its limit. */
export type Compatibility = 'compatible' | 'incompatible' | 'incomplete';

class PairMap<V> {
  private readonly map = new Map<StaticType, Map<StaticType, V>>();

  get(a: StaticType, b: StaticType): V | undefined {
    return this.map.get(a)?.get(b);
  }

  set(a: StaticType, b: StaticType, v: V): void {
    let inner = this.map.get(a);
    if (inner === undefined) {
      inner = new Map();
      this.map.set(a, inner);
    }
    inner.set(b, v);
  }

  delete(a: StaticType, b: StaticType): void {
    this.map.get(a)?.delete(b);
  }
}

/**
 * Compares static types as "Compatible types" in expressions.md says. A
 * value type is incompatible with a declared type when both are known and
 * of different kinds, when both are lists whose element types are
 * incompatible, or when both are map types and a member the value names is
 * incompatible with the declared member of that name, or is not named by a
 * closed declared map, or is incompatible with the rest type of an open one.
 * A pair already being compared is taken as compatible.
 *
 * Results are kept across comparisons, so a definition that compares the
 * same large types at many places compares each pair of types once. A
 * result is kept only when it is certain: an incompatible pair always is,
 * and a compatible pair once no pair it assumed compatible is still being
 * compared.
 */
export class TypeComparer {
  private readonly known = new PairMap<boolean>();
  /** Pairs this comparer may still examine. */
  private budget: number;
  private readonly perCall: number;
  private examinedCount = 0;

  constructor(perCall: number = MAX_COMPARE_PAIRS, total: number = MAX_COMPARER_PAIRS) {
    this.perCall = perCall;
    this.budget = total;
  }

  /** Pairs examined so far, which grows with the comparisons not decided by earlier ones. */
  get examined(): number {
    return this.examinedCount;
  }

  compare(value: StaticType, declared: StaticType): Compatibility {
    const active = new PairMap<number>();
    const pending = new PairMap<number>();
    const pendingList: { v: StaticType; d: StaticType; low: number }[] = [];
    let serial = 0;
    let failed = false;
    let incomplete = false;
    let left = Math.min(this.perCall, this.budget);
    const known = this.known;

    // Returns the oldest pair still being compared that the result assumed
    // compatible (Infinity for none); sets `failed` when incompatible.
    const go = (v: StaticType, d: StaticType, depth: number): number => {
      if (!isKnown(v) || !isKnown(d)) return Infinity;
      if (v.kind !== d.kind) {
        failed = true;
        return Infinity;
      }
      if (v === d || (v.kind !== 'list' && v.kind !== 'map')) return Infinity;
      const k = known.get(v, d);
      if (k !== undefined) {
        if (!k) failed = true;
        return Infinity;
      }
      const a = active.get(v, d);
      if (a !== undefined) return a;
      const p = pending.get(v, d);
      if (p !== undefined) return p;
      if (depth >= MAX_COMPARE_DEPTH || left <= 0) {
        incomplete = true;
        return -1;
      }
      left--;
      const s = serial++;
      active.set(v, d, s);
      const mark = pendingList.length;
      let low = Infinity;
      if (v.kind === 'list') {
        low = Math.min(low, go(v.element, (d as typeof v).element, depth + 1));
      } else {
        const dm = d as MapType;
        for (const n of v.names()) {
          const vt = v.member(n) ?? ANY;
          const dt = dm.member(n);
          if (dt !== undefined) low = Math.min(low, go(vt, dt, depth + 1));
          else if (dm.closed) failed = true;
          else low = Math.min(low, go(vt, dm.rest, depth + 1));
          if (failed) break;
        }
      }
      active.delete(v, d);
      if (failed) {
        known.set(v, d, false);
        return Infinity;
      }
      if (low >= s) {
        // Nothing this pair assumed is still open: it and every pair below it that waited on it are compatible.
        known.set(v, d, true);
        let keep = mark;
        for (let i = mark; i < pendingList.length; i++) {
          const e = pendingList[i]!;
          pending.delete(e.v, e.d);
          if (e.low >= s) known.set(e.v, e.d, true);
          else {
            pendingList[keep++] = e;
            pending.set(e.v, e.d, e.low);
          }
        }
        pendingList.length = keep;
        return Infinity;
      }
      pendingList.push({ v, d, low });
      pending.set(v, d, low);
      return low;
    };

    const before = Math.min(this.perCall, this.budget);
    go(value, declared, 0);
    this.budget -= before - left;
    this.examinedCount += before - left;
    if (failed) return 'incompatible';
    return incomplete ? 'incomplete' : 'compatible';
  }
}

// Fixed types

const SOURCE_STATUS: MapType = mapOf({ status: STRING, error: mapOf({ code: STRING, message: STRING }), updatedAt: STRING, partial: BOOLEAN });
const AVAILABLE: MapType = mapOf({ available: BOOLEAN });
const FLOW_STATE: MapType = mapOf({ state: STRING });
const GRANT_STATUS: MapType = mapOf({ held: BOOLEAN, declined: BOOLEAN });
/** The static type of `error` in `onError` steps and in `orElse`. */
export const ERROR_TYPE: MapType = mapOf({ code: STRING, message: STRING });
/** The static type of `event` for a flow's events. */
export const FLOW_EVENT_TYPE: MapType = mapOf({ from: STRING, to: STRING, event: STRING, key: ANY });
/** The static type of `env`. */
export const ENV_TYPE: MapType = mapOf({
  now: STRING,
  today: STRING,
  timezone: STRING,
  locale: STRING,
  language: unionAll([STRING, NULL]),
  direction: STRING,
  currency: STRING,
  surface: STRING,
  invocation: STRING,
  online: BOOLEAN,
  host: mapOf({ name: STRING, version: STRING }),
});
/** The static type of `user`, whose `onBehalfOf` is the same type. */
export const USER_TYPE: MapType = mapOf({
  id: STRING,
  kind: STRING,
  name: STRING,
  roles: listOf(STRING),
  onBehalfOf: () => USER_TYPE,
  person: mapOf({ id: STRING, name: STRING }),
});
const EMPTY_MAP: MapType = mapOf({});

/** Whether a list of steps holds a `return` step at any depth (inside `if`, `each` and `onError` steps). */
function hasReturn(steps: unknown, depth: number): boolean {
  // A checked document is at most 256 levels deep, so this is never reached for one.
  if (!Array.isArray(steps) || depth > 256) return false;
  for (const step of steps) {
    if (!isObject(step)) continue;
    if (Object.hasOwn(step, 'return')) return true;
    for (const key of ['then', 'else', 'do', 'onError']) if (hasReturn(step[key], depth + 1)) return true;
  }
  return false;
}

/** The element type of a list type; `any` for anything else. */
export function elementOf(t: StaticType | undefined): StaticType {
  return t !== undefined && t.kind === 'list' ? t.element : ANY;
}

/** The value at a JSON Pointer of a document, or undefined. */
export function valueAt(doc: unknown, pointer: string): unknown {
  let current: unknown = doc;
  if (pointer === '') return current;
  for (const raw of pointer.slice(1).split('/')) {
    const token = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    current = Array.isArray(current) ? current[Number(token)] : own(current, token);
    if (current === undefined) return undefined;
  }
  return current;
}

/** The static type found by following names; `any` where it cannot be followed. */
export function typeAtNames(type: StaticType, names: readonly string[]): StaticType {
  let t = type;
  for (const n of names) t = t.kind === 'map' ? t.member(n) ?? (t.closed ? ANY : t.rest) : ANY;
  return t;
}

/** A cache of one value per key, computed on first use. */
class Cache<K, V> {
  private readonly map = new Map<K, V>();

  get(key: K, make: () => V): V {
    let v = this.map.get(key);
    if (v === undefined && !this.map.has(key)) {
      v = make();
      this.map.set(key, v);
    }
    return v as V;
  }
}

/**
 * The static types of the roots and local names of one linked definition,
 * and of the places its values go. Every type is computed once.
 */
export class DefinitionTypes {
  readonly linked: Linked;
  readonly stypes: StaticTypes;
  readonly root: TypeContext;
  readonly comparer = new TypeComparer();
  private readonly def: Obj;
  /** The type of each site the walk has typed, by pointer. */
  private readonly sites = new Map<string, StaticType>();
  private readonly bindingTypes = new WeakMap<LocalBinding, StaticType>();
  private readonly partContexts = new Map<Linked, TypeContext>();
  private readonly cache = new Cache<string, StaticType>();
  private readonly fieldMaps = new WeakMap<object, Map<TypeContext, MapType>>();

  constructor(linked: Linked, stypes: StaticTypes, root: TypeContext) {
    this.linked = linked;
    this.stypes = stypes;
    this.root = root;
    this.def = linked.definition as unknown as Obj;
  }

  // Contexts

  /** The type context of an included definition, one per part. */
  partContext(part: Linked): TypeContext {
    let ctx = this.partContexts.get(part);
    if (ctx === undefined) {
      ctx = definitionTypeContext(part);
      this.partContexts.set(part, ctx);
    }
    return ctx;
  }

  /** The static type of a type reference written in `ctx`. */
  fromRef(ref: unknown, ctx: TypeContext = this.root): StaticType {
    return ref === undefined ? ANY : this.stypes.fromRef(ref, ctx);
  }

  /** The closed map type of a field map written in `ctx`, the same object for the same field map. */
  fieldMap(fields: unknown, ctx: TypeContext = this.root): MapType {
    if (!isObject(fields)) return EMPTY_MAP;
    let byCtx = this.fieldMaps.get(fields);
    if (byCtx === undefined) {
      byCtx = new Map();
      this.fieldMaps.set(fields, byCtx);
    }
    let t = byCtx.get(ctx);
    if (t === undefined) {
      t = this.stypes.fieldMap(fields, ctx);
      byCtx.set(ctx, t);
    }
    return t;
  }

  /** The type of an optional type reference: `null` when it is absent. */
  outputOf(ref: unknown, ctx: TypeContext = this.root): StaticType {
    return ref === undefined ? NULL : this.fromRef(ref, ctx);
  }

  // Sites

  /** Records the static type of the site at `pointer`. */
  record(pointer: string, type: StaticType): void {
    this.sites.set(pointer, type);
  }

  /** The static type recorded for the site at `pointer`, if the walk has typed it. */
  typeAt(pointer: string): StaticType | undefined {
    return this.sites.get(pointer);
  }

  // Roots

  private stateEntries(): Obj {
    return asObject(own(this.def, 'state'));
  }

  /** `state`: a member for each state entry, typed by its `type`. */
  state(): StaticType {
    return this.cache.get('state', () => {
      const members = new Map<string, () => StaticType>();
      for (const [name, entry] of entriesOf(this.stateEntries())) members.set(name, () => this.fromRef(own(entry, 'type')));
      return mapOf(members);
    });
  }

  private sources(): StaticType {
    return this.cache.get('sources', () => {
      const members = new Map<string, StaticType>();
      for (const [name, entry] of entriesOf(this.stateEntries())) if (stateKind(entry) === 'sourced') members.set(name, SOURCE_STATUS);
      return mapOf(members);
    });
  }

  private capabilities(): StaticType {
    return this.cache.get('capabilities', () => mapOf(new Map(keysOf(own(this.def, 'capabilities')).map((k) => [k, AVAILABLE]))));
  }

  private flows(): StaticType {
    return this.cache.get('flows', () => {
      const members = new Map<string, StaticType>();
      for (const [name, flow] of entriesOf(own(this.def, 'flows'))) if (isObject(flow) && !Object.hasOwn(flow, 'over')) members.set(name, FLOW_STATE);
      return mapOf(members);
    });
  }

  private grants(): StaticType {
    return this.cache.get('grants', () => mapOf(new Map(keysOf(own(this.def, 'grants')).map((k) => [k, GRANT_STATUS]))));
  }

  /** `parts`: a member for each part, `{ state: S }` with what the part exports; `any` for a part that did not resolve. */
  private parts(): StaticType {
    return this.cache.get('parts', () => {
      const members = new Map<string, () => StaticType>();
      for (const name of keysOf(own(this.def, 'parts'))) {
        members.set(name, () => {
          const part = own(this.linked.parts, name) as Linked | undefined;
          if (part === undefined) return ANY;
          const ctx = this.partContext(part);
          const partState = asObject(own(part.definition, 'state'));
          const exported = new Map<string, () => StaticType>();
          for (const entry of asArray(own(own(part.definition, 'exports'), 'state'))) {
            if (typeof entry !== 'string' || exported.has(entry)) continue;
            exported.set(entry, () => (Object.hasOwn(partState, entry) ? this.fromRef(own(partState[entry], 'type'), ctx) : ANY));
          }
          return mapOf({ state: mapOf(exported) });
        });
      }
      return mapOf(members);
    });
  }

  /** The input field map of an action of this definition; `any` when there is no such action. */
  actionInput(name: string): StaticType {
    return this.cache.get(`input\u0000${name}`, () => {
      const action = own(own(this.def, 'actions'), name);
      return isObject(action) ? this.fieldMap(action['input']) : ANY;
    });
  }

  /**
   * The output type of an action of this definition (see `declaredOutput`);
   * `any` when there is no such action.
   */
  actionOutput(name: string): StaticType {
    return this.cache.get(`output\u0000${name}`, () => {
      const action = own(own(this.def, 'actions'), name);
      return isObject(action) ? this.declaredOutput(action) : ANY;
    });
  }

  /**
   * What an action gives back: its declared `output` type. When it declares
   * none, `null` if no step of the action is a `return`, at any depth, and
   * `any` otherwise, since such a `return` is not checked.
   */
  private declaredOutput(action: Obj, ctx: TypeContext = this.root): StaticType {
    if (action['output'] !== undefined) return this.fromRef(action['output'], ctx);
    return hasReturn(action['steps'], 0) ? ANY : NULL;
  }

  /**
   * The input field map and output of an action as `run` and `can` name it:
   * `name`, or `part.name` for an action a part exports (typed as declared
   * in the part). Undefined when it does not resolve.
   */
  actionRef(ref: string): { input: MapType; output: StaticType } | undefined {
    const dot = ref.indexOf('.');
    if (dot < 0) {
      const action = own(own(this.def, 'actions'), ref);
      return isObject(action) ? { input: this.fieldMap(action['input']), output: this.declaredOutput(action) } : undefined;
    }
    const part = own(this.linked.parts, ref.slice(0, dot)) as Linked | undefined;
    if (part === undefined) return undefined;
    const name = ref.slice(dot + 1);
    if (!asArray(own(own(part.definition, 'exports'), 'actions')).includes(name)) return undefined;
    const action = own(own(part.definition, 'actions'), name);
    if (!isObject(action)) return undefined;
    const ctx = this.partContext(part);
    return { input: this.fieldMap(action['input'], ctx), output: this.declaredOutput(action, ctx) };
  }

  /** The input field map and output of an operation `alias.operation`, in its catalog. Undefined when it does not resolve. */
  operation(ref: string, linked: Linked = this.linked): { input: MapType; output: StaticType; ctx: TypeContext } | undefined {
    const parts = splitMemberRef(ref);
    if (parts === undefined) return undefined;
    const match = capabilityContract(linked, parts.alias);
    const op = own(own(match?.contract.interface, 'operations'), parts.member);
    if (match === undefined || !isObject(op)) return undefined;
    const ctx = catalogContext(linked, match.catalog);
    return { input: this.fieldMap(op['input'], ctx), output: this.outputOf(op['output'], ctx), ctx };
  }

  /**
   * `input` in a grant condition: the union of the input field maps of the
   * operations, and the payload field maps of the events, the request
   * covers. `any` when its capability does not resolve.
   */
  private grantInput(linked: Linked, grant: unknown, key: string): StaticType {
    return this.cache.get(key, () => {
      const capability = asString(own(grant, 'capability'));
      if (capability === undefined) return ANY;
      const match = capabilityContract(linked, capability);
      if (match === undefined) return ANY;
      const ctx = catalogContext(linked, match.catalog);
      const scopes = asArray(own(grant, 'scopes'));
      const operations = own(grant, 'operations');
      const named = (name: string): boolean => !Array.isArray(operations) || operations.includes(name);
      const maps: StaticType[] = [];
      for (const [name, op] of entriesOf(own(match.contract.interface, 'operations'))) {
        if (scopes.includes(own(op, 'scope')) && named(name)) maps.push(this.fieldMap(own(op, 'input'), ctx));
      }
      for (const [name, ev] of entriesOf(own(match.contract.interface, 'events'))) {
        if (scopes.includes(own(ev, 'scope')) && named(name)) maps.push(this.fieldMap(own(ev, 'payload'), ctx));
      }
      return maps.length === 0 ? EMPTY_MAP : unionMany(maps);
    });
  }

  /** `view`: a member for each input field and state entry of the view; in a view state `initial`, the input fields only. */
  private view(name: string, inputsOnly: boolean): StaticType {
    return this.cache.get(`view\u0000${inputsOnly ? 'i' : 'a'}\u0000${name}`, () => {
      const decl = own(own(own(own(this.def, 'surfaces'), 'visual'), 'views'), name);
      if (!isObject(decl)) return ANY;
      const members = new Map<string, () => StaticType>();
      for (const [field, f] of entriesOf(decl['input'])) members.set(field, () => this.fromRef(own(f, 'type')));
      if (!inputsOnly) for (const [entry, e] of entriesOf(decl['state'])) members.set(entry, () => this.fromRef(own(e, 'type')));
      return mapOf(members);
    });
  }

  /** The static type at a path of names into state, such as a `changes` trigger or a collection; `any` where it cannot be followed. */
  statePath(path: unknown): StaticType {
    if (typeof path !== 'string') return ANY;
    let names: string[];
    try {
      names = parsePath(path);
    } catch {
      return ANY;
    }
    if (names[0] !== 'state') return ANY;
    return typeAtNames(this.state(), names.slice(1));
  }

  /** `event` in a rule, by its trigger (the table "Where event is in scope"). */
  private ruleEvent(rule: string): StaticType {
    return this.cache.get(`rule\u0000${rule}`, () => {
      const when = own(own(own(this.def, 'rules'), rule), 'when');
      if (Object.hasOwn(asObject(when), 'changes')) {
        const t = this.statePath(own(when, 'changes'));
        return mapOf({ previous: t, current: t });
      }
      const event = asString(own(when, 'event'));
      if (event === undefined) return ANY;
      if (event.startsWith('action:')) {
        const name = event.slice(7);
        if (!isObject(own(own(this.def, 'actions'), name))) return ANY;
        return mapOf({ input: () => this.actionInput(name), output: () => this.actionOutput(name) });
      }
      if (event.startsWith('flow:')) return isObject(own(own(this.def, 'flows'), event.slice(5))) ? FLOW_EVENT_TYPE : ANY;
      const member = splitMemberRef(event);
      // A part's event, or an event of a capability that does not resolve, is not typed.
      if (member === undefined || !Object.hasOwn(asObject(own(this.def, 'capabilities')), member.alias)) return ANY;
      const found = capabilityEvent(this.linked, event);
      if (found === undefined) return ANY;
      return this.fieldMap(own(found.event, 'payload'), catalogContext(this.linked, found.catalog));
    });
  }

  /** `event` in a visual event handler: the control event's payload field map. */
  private handlerEvent(control: string, event: string): StaticType {
    return this.cache.get(`handler\u0000${control}\u0000${event}`, () => {
      const match = controlContract(this.linked, control);
      if (match === undefined) return ANY;
      const decl = own(own(match.contract.interface, 'events'), event);
      if (!isObject(decl)) return ANY;
      return this.fieldMap(decl['payload'], catalogContext(this.linked, match.catalog));
    });
  }

  /** What `item` stands for: the element type of the list concerned. */
  element(source: ElementSource | undefined): StaticType {
    if (source === undefined) return ANY;
    return elementOf(this.typeAt(source.pointer));
  }

  /** The static type of a root name at a position, or undefined when it is not a root there. */
  rootType(name: string, ctx: SiteContext): StaticType | undefined {
    if (!ctx.roots.has(name)) return undefined;
    switch (name) {
      case 'state':
        return this.state();
      case 'sources':
        return this.sources();
      case 'capabilities':
        return this.capabilities();
      case 'flows':
        return this.flows();
      case 'parts':
        return this.parts();
      case 'grants':
        return this.grants();
      case 'user':
        return USER_TYPE;
      case 'env':
        return ENV_TYPE;
      case 'error':
        return ERROR_TYPE;
      case 'index':
        return NUMBER;
      case 'item':
        return this.element(ctx.element);
      case 'view':
        return ctx.view === undefined ? ANY : this.view(ctx.view, ctx.position === 'viewStateInitial');
      case 'input':
        return this.input(ctx);
      case 'output':
        return this.output(ctx);
      case 'event':
        if (ctx.handlerEvent !== undefined) return this.handlerEvent(ctx.handlerEvent.control, ctx.handlerEvent.event);
        if (ctx.announce !== undefined) return ctx.announce.startsWith('flow:') && isObject(own(own(this.def, 'flows'), ctx.announce.slice(5))) ? FLOW_EVENT_TYPE : ANY;
        if (ctx.rule !== undefined) return this.ruleEvent(ctx.rule);
        return ANY;
      default:
        return ANY;
    }
  }

  private intentAction(intent: string): string | undefined | null {
    const action = own(own(own(own(own(this.def, 'surfaces'), 'voice'), 'intents'), intent), 'action');
    if (action === undefined) return null;
    return asString(action);
  }

  private input(ctx: SiteContext): StaticType {
    if (ctx.intent !== undefined) {
      const action = this.intentAction(ctx.intent);
      if (action === null) return EMPTY_MAP;
      return action === undefined ? ANY : this.actionInput(action);
    }
    if (ctx.action !== undefined) return this.actionInput(ctx.action);
    if (ctx.grant !== undefined) return this.grantInput(this.linked, own(own(this.def, 'grants'), ctx.grant), `grant\u0000${ctx.grant}`);
    if (ctx.part !== undefined && ctx.partGrant !== undefined) {
      const part = own(this.linked.parts, ctx.part) as Linked | undefined;
      if (part === undefined) return ANY;
      return this.grantInput(part, own(own(part.definition, 'grants'), ctx.partGrant), `partGrant\u0000${ctx.part}\u0000${ctx.partGrant}`);
    }
    return ANY;
  }

  private output(ctx: SiteContext): StaticType {
    // An action's done message reads the value the action produced.
    if (ctx.position === 'doneMessage' && ctx.action !== undefined) return this.actionOutput(ctx.action);
    if (ctx.intent === undefined) return ANY;
    const action = this.intentAction(ctx.intent);
    if (action === null) return NULL;
    return action === undefined ? ANY : this.actionOutput(action);
  }

  // Local names

  /** The static type of a local name (the table of local names in validation.md). */
  binding(b: LocalBinding): StaticType {
    let t = this.bindingTypes.get(b);
    if (t === undefined) {
      t = this.bindingUncached(b);
      this.bindingTypes.set(b, t);
    }
    return t;
  }

  private bindingUncached(b: LocalBinding): StaticType {
    switch (b.kind) {
      case 'let':
        return b.source === undefined ? ANY : this.typeAt(b.source) ?? ANY;
      case 'each':
      case 'nodeEach':
      case 'sectionEach':
        return b.source === undefined ? ANY : elementOf(this.typeAt(b.source));
      case 'eachIndex':
      case 'nodeEachIndex':
      case 'sectionEachIndex':
        return NUMBER;
      case 'slot': {
        const match = b.slot === undefined ? undefined : controlContract(this.linked, b.slot.control);
        if (match === undefined || b.slot === undefined) return ANY;
        return this.fromRef(b.slot.type, catalogContext(this.linked, match.catalog));
      }
      case 'call':
      case 'run':
      case 'code': {
        const step = valueAt(this.def, b.owner);
        let t = this.stepOutput(b.kind, step);
        // A step with orElse binds the union of its output and its fallback.
        if (isObject(step) && Object.hasOwn(step, 'orElse')) t = unionMany([t, this.typeAt(`${b.owner}/orElse`) ?? ANY]);
        return t;
      }
      default:
        return ANY;
    }
  }

  private stepOutput(kind: 'call' | 'run' | 'code', step: unknown): StaticType {
    const ref = asString(own(step, kind));
    if (ref === undefined) return ANY;
    if (kind === 'call') return this.operation(ref)?.output ?? ANY;
    if (kind === 'run') return this.actionRef(ref)?.output ?? ANY;
    // A module's result is checked only against a declared output, so without one nothing is known of it.
    const mod = own(own(this.def, 'code'), ref);
    return isObject(mod) && mod['output'] !== undefined ? this.fromRef(mod['output']) : ANY;
  }

  /**
   * The types of the names an expression at this position can read: local
   * names first, then roots; undefined for any other name. Where the names
   * in scope cannot be known (inside a slot of a control that did not
   * resolve, whose variables may hide any name), every name is `any`.
   */
  scope(ctx: SiteContext): (name: string) => StaticType | undefined {
    if (ctx.open) return () => undefined;
    return (name) => {
      const b = ctx.findLocal(name);
      if (b !== undefined) return this.binding(b);
      return this.rootType(name, ctx);
    };
  }
}
