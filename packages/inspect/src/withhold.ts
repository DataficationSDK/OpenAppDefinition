/**
 * Which values written in a definition can become the value of a sensitive
 * entry, so an explanation, a change summary and a manifest can leave them
 * out (see "Sensitivity" and "Inspection, explanation and audit" in
 * core.md). This is the one analysis every place that prints a written value
 * asks; where it cannot follow a value, it answers that the value reaches.
 *
 * The analysis works on slots: the places a value can sit between being
 * written and being stored. An action's input field, a flow event's payload
 * field, the payload of an app event, the output of an action, a stored or
 * derived state entry, a view's state or input, and the same inside each
 * included app. A slot reaches when what is put in it may end up in a
 * sensitive entry; every step, rule, handler and binding adds an edge "if
 * this slot reaches, so do these", and the edges are followed to a fixed
 * point.
 */
import { stepKind } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';
import { parse, references, valueExpressions } from '@openappdefinition/expr';
import { partOf, sensitivity } from './surface.ts';
import { asString, entriesOf, isObject, keysOf, own } from './util.ts';
import type { Obj } from './util.ts';

/** A set of field names, or `'all'` when every field may reach a sensitive entry, or when that cannot be told. */
export type Reach = ReadonlySet<string> | 'all';

/** Where a list of steps sits, which decides what `input`, `event`, `view` and `return` stand for. */
export type Origin =
  | { kind: 'action'; name: string }
  | { kind: 'rule'; name: string }
  | { kind: 'flow'; flow: string; event?: string }
  | { kind: 'view'; view: string }
  | { kind: 'unknown' };

const S = '\u0000';
const SINK = 'sink';

/** Slot names. A field of `*` stands for the whole value. */
const slots = {
  input: (action: string, field = '*'): string => `in${S}${action}${S}${field}`,
  event: (flow: string, event: string, field = '*'): string => `ev${S}${flow}${S}${event}${S}${field}`,
  emitted: (name: string, field = '*'): string => `emit${S}${name}${S}${field}`,
  output: (action: string): string => `out${S}${action}`,
  state: (entry: string): string => `st${S}${entry}`,
  viewState: (view: string, entry: string): string => `vs${S}${view}${S}${entry}`,
  viewInput: (view: string, field = '*'): string => `vi${S}${view}${S}${field}`,
  part: (part: string, inner: string): string => `part${S}${part}${S}${inner}`,
};

/** The most edge evaluations one analysis may spend before it gives up and lets everything reach. */
const MAX_WORK = 4_000_000;
const MAX_STEPS = 20000;
const MAX_DEPTH = 40;
const MAX_PART_DEPTH = 8;

/** What an expression or dynamic value reads, as slots and local names. */
interface Refs {
  slots: string[];
  locals: string[];
  /** True when it cannot be read, so it is taken to reach everything. */
  opaque: boolean;
}

/** "When `fires` holds, everything `refs` reads reaches." */
interface Edge {
  fires: () => boolean;
  refs: Refs;
}

interface ListFacts {
  edges: Edge[];
  bindings: Map<string, Refs[]>;
  opaque: boolean;
}

/** The analysis of one definition. */
export interface Withholding {
  /** Whether a value written into this target path (`state.x`, `view.x`, `item`) may become the value of a sensitive entry. */
  target(path: unknown, origin: Origin, itemEntry?: string): boolean;
  /** Whether an action's input field may reach a sensitive entry; `part.action` for a part's exported action. */
  input(action: string, field: string): boolean;
  /** The input fields of an action that may reach, or `'all'`. */
  action(name: string): Reach;
  /** Whether a payload field of a flow event may reach. */
  event(flow: string, event: string, field: string): boolean;
  /** Whether a payload field of an app event raised by `emit` may reach, through a rule that handles it. */
  emitted(name: string, field: string): boolean;
  /** Whether the output of an action may reach. */
  output(action: string): boolean;
  /** Whether a stored or derived entry's value may reach a sensitive entry (or is one). */
  state(entry: string): boolean;
  viewState(view: string, entry: string): boolean;
  viewInput(view: string, field: string): boolean;
  /** Whether a value given to a part's exported input may reach a sensitive entry inside the part. */
  partInput(part: string, input: string): boolean;
  /** The local names bound in a list of steps whose value may reach. */
  locals(steps: unknown, origin: Origin, outer?: ReadonlyMap<string, readonly string[]>): ReadonlySet<string>;
  /** True when the analysis gave up, so every written value is taken to reach. */
  readonly gaveUp: boolean;
}

class Analysis implements Withholding {
  private readonly linked: Linked;
  private readonly sensitive: ReadonlySet<string>;
  private readonly def: Obj;
  private readonly depth: number;
  private readonly reached = new Set<string>([SINK]);
  gaveUp = false;
  private readonly viewStates = new Map<string, Set<string>>();
  private readonly flowItems = new Map<string, string | undefined>();
  private readonly children = new Map<string, { seeds: Set<string>; result: Analysis | undefined }>();

  constructor(linked: Linked, sensitive: ReadonlySet<string>, seeds: Iterable<string>, depth: number) {
    this.linked = linked;
    this.sensitive = sensitive;
    this.def = (isObject(linked.definition) ? linked.definition : {}) as unknown as Obj;
    this.depth = depth;
    for (const s of seeds) this.reached.add(s);
    for (const [view, v] of entriesOf(own(own(own(this.def, 'surfaces'), 'visual'), 'views'))) this.viewStates.set(view, new Set(keysOf(own(v, 'state'))));
    for (const [flow, f] of entriesOf(own(this.def, 'flows'))) {
      const collection = asString(own(own(f, 'over'), 'collection'));
      const m = collection === undefined ? null : /^state\.([A-Za-z][A-Za-z0-9]*)$/.exec(collection);
      this.flowItems.set(flow, m === null ? undefined : m[1]);
    }
    this.solve();
  }

  // Slots

  private has(slot: string): boolean {
    if (this.gaveUp) return true;
    if (slot.startsWith(`part${S}`)) {
      const rest = slot.slice(5);
      const cut = rest.indexOf(S);
      const child = this.child(rest.slice(0, cut));
      return child === undefined || child.has(rest.slice(cut + 1));
    }
    if (this.reached.has(slot)) return true;
    // A whole value reaches when it is stored as a whole.
    const star = slot.replace(/\u0000[^\u0000]*$/, `${S}*`);
    return star !== slot && this.reached.has(star);
  }

  private add(slot: string): boolean {
    if (this.reached.has(slot)) return false;
    this.reached.add(slot);
    return true;
  }

  /** The analysis of a part, given what this definition lets reach into it. */
  private child(part: string): Analysis | undefined {
    if (this.depth >= MAX_PART_DEPTH) return undefined;
    const seeds = new Set<string>();
    const prefix = `part${S}${part}${S}`;
    for (const s of this.reached) if (s.startsWith(prefix)) seeds.add(s.slice(prefix.length));
    const known = this.children.get(part);
    if (known !== undefined && known.seeds.size === seeds.size && [...seeds].every((s) => known.seeds.has(s))) return known.result;
    const linked = Object.hasOwn(own(this.def, 'parts') as object ?? {}, part) ? partOf(this.linked, part) : undefined;
    const result = linked === undefined ? undefined : new Analysis(linked, sensitivity(linked).sensitive, seeds, this.depth + 1);
    this.children.set(part, { seeds, result });
    return result;
  }

  /** The slot a write to `path` fills, or `SINK` for a sensitive entry. */
  private targetSlot(path: unknown, origin: Origin, itemEntry?: string): string | undefined {
    if (typeof path !== 'string') return undefined;
    const item = /^item(\.|\[|$)/.test(path);
    if (item) {
      const entry = itemEntry ?? (origin.kind === 'flow' ? this.flowItems.get(origin.flow) : undefined);
      if (entry === undefined) return undefined;
      return this.sensitive.has(entry) ? SINK : slots.state(entry);
    }
    const m = /^(state|view)\.([A-Za-z][A-Za-z0-9]*)/.exec(path);
    if (m === null) return undefined;
    if (m[1] === 'state') return this.sensitive.has(m[2]!) ? SINK : slots.state(m[2]!);
    return origin.kind === 'view' ? this.viewSlot(origin.view, m[2]!) : undefined;
  }

  private viewSlot(view: string, name: string): string {
    return this.viewStates.get(view)?.has(name) === true ? slots.viewState(view, name) : slots.viewInput(view, name);
  }

  /** The slot a reference reads, or undefined when it reads nothing written in the definition. */
  private refSlot(ref: string[], origin: Origin, ruleEvent: string | undefined): string | undefined {
    const [root, a, b] = ref;
    switch (root) {
      case 'state':
        return a === undefined ? undefined : slots.state(a);
      case 'input':
        return origin.kind === 'action' ? slots.input(origin.name, a) : undefined;
      case 'view':
        return origin.kind === 'view' && a !== undefined ? this.viewSlot(origin.view, a) : origin.kind === 'view' ? slots.viewInput(origin.view) : undefined;
      case 'event': {
        if (origin.kind === 'flow') return slots.event(origin.flow, origin.event ?? '*', a);
        if (origin.kind !== 'rule' || ruleEvent === undefined) return undefined;
        if (ruleEvent.startsWith('action:')) {
          const action = ruleEvent.slice(7);
          if (a === 'input') return slots.input(action, b);
          if (a === 'output') return slots.output(action);
          return a === undefined ? slots.input(action) : undefined;
        }
        if (ruleEvent.startsWith('flow:')) return undefined;
        const dot = ruleEvent.indexOf('.');
        if (dot > 0) {
          const part = ruleEvent.slice(0, dot);
          if (Object.hasOwn(own(this.def, 'parts') as object ?? {}, part)) return slots.part(part, slots.emitted(ruleEvent.slice(dot + 1), a));
          return undefined;
        }
        return slots.emitted(ruleEvent, a);
      }
      case 'item':
        if (origin.kind === 'flow') {
          const entry = this.flowItems.get(origin.flow);
          return entry === undefined ? undefined : slots.state(entry);
        }
        return undefined;
      case 'parts':
        return a !== undefined && b === 'state' && ref[3] !== undefined ? slots.part(a, slots.state(ref[3])) : undefined;
      default:
        return undefined;
    }
  }

  private refsOfSources(sources: string[], origin: Origin, ruleEvent: string | undefined, bound: (name: string) => boolean): Refs {
    const out: Refs = { slots: [], locals: [], opaque: false };
    for (const source of sources) {
      let refs: string[][];
      try {
        refs = references(parse(source));
      } catch {
        out.opaque = true;
        continue;
      }
      for (const ref of refs) {
        const root = ref[0] ?? '';
        if (bound(root)) out.locals.push(root);
        else {
          const slot = this.refSlot(ref, origin, ruleEvent);
          if (slot !== undefined) out.slots.push(slot);
        }
      }
    }
    return out;
  }

  private valueRefs(value: unknown, origin: Origin, ruleEvent: string | undefined, bound: (name: string) => boolean): Refs {
    let sources: string[] = [];
    try {
      sources = valueExpressions(value).map((s) => s.source);
    } catch {
      return { slots: [], locals: [], opaque: true };
    }
    return this.refsOfSources(sources, origin, ruleEvent, bound);
  }

  // Facts of a list of steps

  /** The edges and local bindings of a list of steps, at any depth. */
  listFacts(steps: unknown, origin: Origin, ruleEvent: string | undefined, outer?: ReadonlyMap<string, readonly string[]>): ListFacts {
    const facts: ListFacts = { edges: [], bindings: new Map(), opaque: false };
    // Names bound anywhere in the list count as locals; a name used before it is bound is not valid, so this only errs towards reaching.
    const names = new Set<string>(outer?.keys() ?? []);
    let count = 0;
    const collect = (list: unknown, depth: number): void => {
      if (!Array.isArray(list) || depth > MAX_DEPTH) {
        if (depth > MAX_DEPTH) facts.opaque = true;
        return;
      }
      for (const step of list) {
        if (++count > MAX_STEPS) {
          facts.opaque = true;
          return;
        }
        if (!isObject(step)) continue;
        const kind = stepKind(step);
        if (kind === 'let') names.add(asString(step['let']) ?? '');
        for (const key of ['as', 'indexAs']) if (typeof step[key] === 'string') names.add(step[key] as string);
        if (kind === 'each' && step['as'] === undefined) names.add('item');
        for (const key of ['then', 'else', 'do', 'onError']) collect(step[key], depth + 1);
      }
    };
    collect(steps, 0);
    for (const [name, sources] of outer ?? []) {
      facts.bindings.set(name, [this.refsOfSources([...sources], origin, ruleEvent, (n) => names.has(n) && n !== name)]);
    }
    const bound = (name: string): boolean => names.has(name);
    const refs = (value: unknown): Refs => this.valueRefs(value, origin, ruleEvent, bound);
    const exprRefs = (source: unknown): Refs => (typeof source === 'string' ? this.refsOfSources([source], origin, ruleEvent, bound) : { slots: [], locals: [], opaque: false });
    const bind = (name: unknown, r: Refs): void => {
      if (typeof name !== 'string') return;
      const list = facts.bindings.get(name) ?? [];
      list.push(r);
      facts.bindings.set(name, list);
    };
    const edge = (fires: () => boolean, r: Refs): void => {
      facts.edges.push({ fires, refs: r });
    };
    /** Each field of a `with`: a field whose slot reaches makes what it reads reach; a whole computed `with` reaches when any field does. */
    const feed = (value: unknown, slotOf: (field: string) => string): void => {
      if (value === undefined) return;
      if (isObject(value)) {
        for (const [k, v] of entriesOf(value)) edge(() => this.has(slotOf(k)), refs(v));
      } else edge(() => this.anyField(slotOf), refs(value));
    };
    count = 0;
    const visit = (list: unknown, depth: number): void => {
      if (!Array.isArray(list) || depth > MAX_DEPTH) return;
      for (const step of list) {
        if (++count > MAX_STEPS) return;
        if (!isObject(step)) continue;
        const kind = stepKind(step);
        switch (kind) {
          case 'set':
          case 'append':
          case 'patch': {
            const target = this.targetSlot(step[kind], origin);
            const value = kind === 'set' ? step['to'] : kind === 'append' ? step['value'] : step['with'];
            if (target !== undefined) edge(() => this.has(target), refs(value));
            break;
          }
          case 'let':
            bind(step['let'], refs(step['to']));
            break;
          case 'call':
          case 'code': {
            // An output may carry its input back, and a code module cannot be followed, so the name stands for what was passed in.
            const r = refs(step['with']);
            bind(step['as'], r);
            break;
          }
          case 'run': {
            const target = asString(step['run']) ?? '';
            const dot = target.indexOf('.');
            const slotOf = (field: string): string => (dot > 0 ? slots.part(target.slice(0, dot), slots.input(target.slice(dot + 1), field)) : slots.input(target, field));
            feed(step['with'], slotOf);
            if (dot > 0) bind(step['as'], { ...refs(step['with']), slots: [...refs(step['with']).slots, slots.part(target.slice(0, dot), slots.output(target.slice(dot + 1)))] });
            else bind(step['as'], { slots: [slots.output(target)], locals: [], opaque: false });
            break;
          }
          case 'send': {
            const flow = asString(step['to']) ?? '';
            const event = asString(step['send']) ?? '';
            feed(step['with'], (field) => slots.event(flow, event, field));
            break;
          }
          case 'emit': {
            const name = asString(step['emit']) ?? '';
            feed(step['with'], (field) => slots.emitted(name, field));
            break;
          }
          case 'navigate': {
            const view = asString(step['navigate']) ?? '';
            feed(step['with'], (field) => slots.viewInput(view, field));
            break;
          }
          case 'return':
            if (origin.kind === 'action') {
              const out = slots.output(origin.name);
              edge(() => this.has(out), refs(step['return']));
            }
            break;
          case 'each': {
            const r = exprRefs(step['each']);
            bind(typeof step['as'] === 'string' ? step['as'] : 'item', r);
            break;
          }
          default:
            break;
        }
        if (kind === 'call' || kind === 'run' || kind === 'code') {
          if (Object.hasOwn(step, 'orElse')) bind(step['as'], refs(step['orElse']));
        }
        for (const key of ['then', 'else', 'do', 'onError']) visit(step[key], depth + 1);
      }
    };
    visit(steps, 0);
    return facts;
  }

  /** Whether any field of a value fed into `slotOf` reaches. */
  private anyField(slotOf: (field: string) => string): boolean {
    const whole = slotOf('*');
    if (this.gaveUp || this.has(whole)) return true;
    if (whole.startsWith(`part${S}`)) {
      const rest = whole.slice(5);
      const cut = rest.indexOf(S);
      const child = this.child(rest.slice(0, cut));
      if (child === undefined) return true;
      const inner = rest.slice(cut + 1);
      const prefix = inner.slice(0, -1);
      return child.gaveUp || [...child.reached].some((x) => x.startsWith(prefix));
    }
    const prefix = whole.slice(0, -1);
    for (const x of this.reached) if (x.startsWith(prefix)) return true;
    return false;
  }

  /** Follows the edges of one list; returns the locals that reach and whether anything new reached. */
  private propagate(facts: ListFacts): { locals: Set<string>; changed: boolean } {
    const locals = new Set<string>();
    let changed = false;
    const queue: Refs[] = [];
    for (const e of facts.edges) if (e.fires()) queue.push(e.refs);
    while (queue.length > 0) {
      const r = queue.pop()!;
      if (r.opaque) {
        this.gaveUp = true;
        changed = true;
      }
      for (const s of r.slots) if (this.add(s)) changed = true;
      for (const name of r.locals) {
        if (locals.has(name)) continue;
        locals.add(name);
        queue.push(...(facts.bindings.get(name) ?? []));
      }
    }
    if (facts.opaque) {
      this.gaveUp = true;
      changed = true;
    }
    return { locals, changed };
  }

  // The whole definition

  private lists(): { steps: unknown; origin: Origin; ruleEvent?: string; outer?: Map<string, string[]> }[] {
    const out: { steps: unknown; origin: Origin; ruleEvent?: string; outer?: Map<string, string[]> }[] = [];
    for (const [name, action] of entriesOf(own(this.def, 'actions'))) out.push({ steps: own(action, 'steps'), origin: { kind: 'action', name } });
    for (const [name, rule] of entriesOf(own(this.def, 'rules'))) out.push({ steps: own(rule, 'do'), origin: { kind: 'rule', name }, ruleEvent: asString(own(own(rule, 'when'), 'event')) });
    for (const [flow, f] of entriesOf(own(this.def, 'flows'))) {
      for (const [, st] of entriesOf(own(f, 'states'))) {
        out.push({ steps: own(st, 'enter'), origin: { kind: 'flow', flow } });
        out.push({ steps: own(st, 'exit'), origin: { kind: 'flow', flow } });
        for (const [event, trs] of entriesOf(own(st, 'on'))) for (const tr of Array.isArray(trs) ? trs : [trs]) out.push({ steps: own(tr, 'do'), origin: { kind: 'flow', flow, event } });
        for (const [, tr] of entriesOf(own(st, 'after'))) out.push({ steps: own(tr, 'do'), origin: { kind: 'flow', flow, event: '*' } });
      }
    }
    for (const [view, v] of entriesOf(own(own(own(this.def, 'surfaces'), 'visual'), 'views'))) {
      const walk = (node: unknown, outer: Map<string, string[]>, depth: number): void => {
        if (!isObject(node) || depth > 64) return;
        let scope = outer;
        const each = node['each'];
        if (isObject(each) && typeof each['in'] === 'string') {
          scope = new Map(outer);
          scope.set(asString(each['as']) ?? 'item', [each['in']]);
        }
        for (const [, handler] of entriesOf(node['on'])) out.push({ steps: Array.isArray(handler) ? handler : [handler], origin: { kind: 'view', view }, outer: scope });
        for (const child of Array.isArray(node['children']) ? node['children'] : []) walk(child, scope, depth + 1);
        for (const [, slot] of entriesOf(node['slots'])) walk(slot, scope, depth + 1);
        walk(node['fallback'], scope, depth + 1);
      };
      walk(own(v, 'body'), new Map(), 0);
    }
    return out;
  }

  /** Edges that belong to no list of steps: derived entries, view state and part inputs. */
  private definitionEdges(): Edge[] {
    const out: Edge[] = [];
    const none = (): boolean => false;
    const unknown: Origin = { kind: 'unknown' };
    for (const [name, entry] of entriesOf(own(this.def, 'state'))) {
      const derive = own(entry, 'derive');
      if (typeof derive === 'string') out.push({ fires: () => this.has(slots.state(name)), refs: this.refsOfSources([derive], unknown, undefined, none) });
    }
    for (const [view, v] of entriesOf(own(own(own(this.def, 'surfaces'), 'visual'), 'views'))) {
      for (const [name, entry] of entriesOf(own(v, 'state'))) {
        const initial = own(entry, 'initial');
        if (initial !== undefined) out.push({ fires: () => this.has(slots.viewState(view, name)), refs: this.valueRefs(initial, { kind: 'view', view }, undefined, none) });
      }
    }
    for (const [part, p] of entriesOf(own(this.def, 'parts'))) {
      for (const [key, value] of entriesOf(own(p, 'with'))) out.push({ fires: () => this.partInput(part, key), refs: this.valueRefs(value, unknown, undefined, none) });
    }
    return out;
  }

  private solve(): void {
    const lists = this.lists().map((l) => this.listFacts(l.steps, l.origin, l.ruleEvent, l.outer));
    const extra: ListFacts = { edges: this.definitionEdges(), bindings: new Map(), opaque: false };
    const all = [...lists, extra];
    // Each pass carries a value at least one list further, so as many passes as there are lists reach the fixed point.
    const passes = all.length + 2;
    const perPass = all.reduce((n, f) => n + f.edges.length + 1, 0);
    let converged = false;
    let work = 0;
    for (let pass = 0; pass < passes && !converged && !this.gaveUp; pass++) {
      work += perPass;
      if (work > MAX_WORK) break;
      converged = true;
      // Alternating the direction carries a value along a chain of actions in either order within a few passes.
      for (const facts of pass % 2 === 0 ? all : [...all].reverse()) if (this.propagate(facts).changed) converged = false;
    }
    if (!converged) this.gaveUp = true;
  }

  // Questions

  target(path: unknown, origin: Origin, itemEntry?: string): boolean {
    const slot = this.targetSlot(path, origin, itemEntry);
    return slot !== undefined && this.has(slot);
  }

  input(action: string, field: string): boolean {
    const dot = action.indexOf('.');
    if (dot > 0) return this.has(slots.part(action.slice(0, dot), slots.input(action.slice(dot + 1), field)));
    return this.has(slots.input(action, field));
  }

  action(name: string): Reach {
    if (this.gaveUp) return 'all';
    const dot = name.indexOf('.');
    if (dot > 0) {
      const child = this.child(name.slice(0, dot));
      return child === undefined ? 'all' : child.action(name.slice(dot + 1));
    }
    if (this.reached.has(slots.input(name))) return 'all';
    const prefix = `in${S}${name}${S}`;
    const out = new Set<string>();
    for (const s of this.reached) if (s.startsWith(prefix)) out.add(s.slice(prefix.length));
    return out;
  }

  event(flow: string, event: string, field: string): boolean {
    return this.has(slots.event(flow, event, field)) || this.has(slots.event(flow, '*', field));
  }

  emitted(name: string, field: string): boolean {
    return this.has(slots.emitted(name, field));
  }

  output(action: string): boolean {
    return this.has(slots.output(action));
  }

  state(entry: string): boolean {
    return this.sensitive.has(entry) || this.has(slots.state(entry));
  }

  viewState(view: string, entry: string): boolean {
    return this.has(slots.viewState(view, entry));
  }

  viewInput(view: string, field: string): boolean {
    return this.has(slots.viewInput(view, field));
  }

  partInput(part: string, input: string): boolean {
    if (this.gaveUp) return true;
    const linked = Object.hasOwn(own(this.def, 'parts') as object ?? {}, part) ? partOf(this.linked, part) : undefined;
    if (linked === undefined || this.depth >= MAX_PART_DEPTH) return true;
    const path = asString(own(own(own(linked.definition, 'exports'), 'inputs'), input));
    const m = path === undefined ? null : /^state\.([A-Za-z][A-Za-z0-9]*)/.exec(path);
    if (m === null) return true;
    const child = this.child(part);
    return child === undefined || child.state(m[1]!);
  }

  locals(steps: unknown, origin: Origin, outer?: ReadonlyMap<string, readonly string[]>): ReadonlySet<string> {
    const ruleEvent = origin.kind === 'rule' ? asString(own(own(own(own(this.def, 'rules'), origin.name), 'when'), 'event')) : undefined;
    const facts = this.listFacts(steps, origin, ruleEvent, outer === undefined ? undefined : new Map([...outer].map(([k, v]) => [k, [...v]])));
    if (this.gaveUp) return new Set(facts.bindings.keys());
    // The edges are followed on a copy, so asking never changes the answer the analysis gave.
    const locals = new Set<string>();
    const queue: Refs[] = facts.edges.filter((e) => e.fires()).map((e) => e.refs);
    while (queue.length > 0) {
      const r = queue.pop()!;
      for (const name of r.locals) {
        if (locals.has(name)) continue;
        locals.add(name);
        queue.push(...(facts.bindings.get(name) ?? []));
      }
    }
    return locals;
  }
}

const cache = new WeakMap<object, Map<string, Withholding>>();

/**
 * The withholding analysis of a definition, for a set of sensitive entries
 * (by default the definition's own effective ones). Included apps are
 * analysed in their own terms, with what this definition lets reach into
 * them; one that did not resolve, or lies deeper than 8 levels, counts as
 * reaching.
 */
export function withholding(linked: Linked, sensitive: ReadonlySet<string> = sensitivity(linked).sensitive): Withholding {
  const key = [...sensitive].sort().join(S);
  let byKey = cache.get(linked);
  if (byKey === undefined) {
    byKey = new Map();
    cache.set(linked, byKey);
  }
  const known = byKey.get(key);
  if (known !== undefined) return known;
  const out = new Analysis(linked, sensitive, [], 0);
  byKey.set(key, out);
  return out;
}

/** Whether a field may reach a sensitive entry. */
export function reaches(reach: Reach, field: string): boolean {
  return reach === 'all' || reach.has(field);
}

/** The origin of the steps of an action, rule, flow move or view, for asking the analysis. */
export function originOf(kind: 'action' | 'rule' | 'view', name: string): Origin {
  return kind === 'view' ? { kind, view: name } : { kind, name };
}
