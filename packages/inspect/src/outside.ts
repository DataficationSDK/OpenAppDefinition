/**
 * Outside effects inside the existing permissions: every capability call a
 * definition's steps make, and every value it fetches from a capability,
 * together with the state entries marked `sensitive` that their inputs read
 * (directly, through derived values computed from them, or through local
 * names bound to them). The change explanation compares these between two
 * versions, because a new call can send information out through a
 * permission that did not change.
 */
import { parse, references, valueExpressions } from '@openappdefinition/expr';
import { stepKind } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';
import type { Text } from './model.ts';
import { cat, nm } from './text.ts';
import { asArray, asString, entriesOf, isObject, own } from './util.ts';
import type { Obj } from './util.ts';

/** A sensitive state entry an input reads, and the value it is read through when that is not the entry itself. */
export interface SensitiveRead {
  entry: string;
  via?: string;
}

export interface CallSite {
  /** Identifies where the call sits, so the same place can be found in another version. */
  owner: string;
  /** Who makes the call, in words, starting in lower case: "the action set goal". */
  label: Text;
  /** Pointer of the step in the definition. */
  pointer: string;
  ref: string;
  with: unknown;
  step: Obj;
  sensitive: SensitiveRead[];
  /** The action whose input the step can read, if any. */
  action?: string;
}

export interface SourceSite {
  entry: string;
  pointer: string;
  source: Obj;
  sensitive: SensitiveRead[];
}

interface Scope {
  locals: Map<string, SensitiveRead[]>;
  item: SensitiveRead[];
}

const MAX_DEPTH = 64;

function unique(reads: SensitiveRead[]): SensitiveRead[] {
  const seen = new Set<string>();
  return reads.filter((r) => {
    const key = `${r.entry}\u0000${r.via ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

class Tracer {
  private readonly state: Obj;
  private readonly memo = new Map<string, string[]>();

  constructor(linked: Linked) {
    const state = own(linked.definition, 'state');
    this.state = isObject(state) ? state : {};
  }

  /** The sensitive entries a state entry is, or is calculated from, following `derive` transitively. */
  roots(entry: string, visiting: Set<string> = new Set()): string[] {
    const cached = this.memo.get(entry);
    if (cached !== undefined) return cached;
    if (visiting.has(entry) || visiting.size > 256) return [];
    visiting.add(entry);
    const value = own(this.state, entry);
    const out: string[] = [];
    if (own(value, 'sensitive') === true) out.push(entry);
    const derive = own(value, 'derive');
    if (typeof derive === 'string') {
      for (const ref of this.paths(derive)) {
        if (ref[0] === 'state' && ref[1] !== undefined) for (const r of this.roots(ref[1], visiting)) if (!out.includes(r)) out.push(r);
      }
    }
    visiting.delete(entry);
    this.memo.set(entry, out);
    return out;
  }

  private paths(source: string): string[][] {
    try {
      return references(parse(source));
    } catch {
      return [];
    }
  }

  /** Sensitive reads of an expression in a scope. */
  expression(source: string, scope: Scope): SensitiveRead[] {
    const out: SensitiveRead[] = [];
    for (const ref of this.paths(source)) {
      const root = ref[0];
      if (root === undefined) continue;
      if (scope.locals.has(root)) out.push(...scope.locals.get(root)!);
      else if (root === 'state' && ref[1] !== undefined) {
        for (const r of this.roots(ref[1])) out.push(r === ref[1] ? { entry: r } : { entry: r, via: ref[1] });
      } else if (root === 'item') out.push(...scope.item);
    }
    return unique(out);
  }

  /** Sensitive reads of every expression in a dynamic value. */
  value(value: unknown, scope: Scope): SensitiveRead[] {
    if (value === undefined) return [];
    let sources: { source: string }[] = [];
    try {
      sources = valueExpressions(value);
    } catch {
      return [];
    }
    return unique(sources.flatMap((s) => this.expression(s.source, scope)));
  }
}

function esc(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

class Collector {
  readonly calls: CallSite[] = [];
  private readonly tracer: Tracer;
  private readonly linked: Linked;

  constructor(linked: Linked) {
    this.linked = linked;
    this.tracer = new Tracer(linked);
  }

  run(): void {
    const def = this.linked.definition as unknown as Obj;
    const empty = (): Scope => ({ locals: new Map(), item: [] });
    for (const [name, action] of entriesOf(own(def, 'actions'))) {
      this.steps(own(action, 'steps'), `/actions/${esc(name)}/steps`, { owner: `/actions/${esc(name)}`, label: cat('the action ', nm(name)), action: name }, empty(), 0);
    }
    for (const [name, rule] of entriesOf(own(def, 'rules'))) {
      this.steps(own(rule, 'do'), `/rules/${esc(name)}/do`, { owner: `/rules/${esc(name)}`, label: cat('the rule ', nm(name)) }, empty(), 0);
    }
    for (const [flowName, flow] of entriesOf(own(def, 'flows'))) {
      const collection = asString(own(own(flow, 'over'), 'collection'));
      const entry = collection !== undefined && collection.startsWith('state.') ? collection.split('.')[1] : undefined;
      const item: SensitiveRead[] = entry === undefined ? [] : this.tracer.roots(entry).map((r) => (r === entry ? { entry: r } : { entry: r, via: entry }));
      const scope = (): Scope => ({ locals: new Map(), item });
      for (const [stage, st] of entriesOf(own(flow, 'states'))) {
        const sp = `/flows/${esc(flowName)}/states/${esc(stage)}`;
        const process = cat('the ', nm(flowName), ' process');
        this.steps(own(st, 'enter'), `${sp}/enter`, { owner: `${sp}/enter`, label: cat(process, ', on arriving at the stage ', nm(stage), ',') }, scope(), 0);
        this.steps(own(st, 'exit'), `${sp}/exit`, { owner: `${sp}/exit`, label: cat(process, ', on leaving the stage ', nm(stage), ',') }, scope(), 0);
        for (const [event, transitions] of entriesOf(own(st, 'on'))) {
          const tp = `${sp}/on/${esc(event)}`;
          const label = cat(process, ', on the move on ', nm(event), ' from ', nm(stage), ',');
          if (Array.isArray(transitions)) transitions.forEach((tr, i) => this.steps(own(tr, 'do'), `${tp}/${i}/do`, { owner: `${tp}/${i}`, label }, scope(), 0));
          else this.steps(own(transitions, 'do'), `${tp}/do`, { owner: tp, label }, scope(), 0);
        }
        for (const [duration, tr] of entriesOf(own(st, 'after'))) {
          const ap = `${sp}/after/${esc(duration)}`;
          this.steps(own(tr, 'do'), `${ap}/do`, { owner: ap, label: cat(process, ', on the timed move from ', nm(stage), ',') }, scope(), 0);
        }
      }
    }
    for (const [view, v] of entriesOf(own(own(own(def, 'surfaces'), 'visual'), 'views'))) {
      const p = `/surfaces/visual/views/${esc(view)}`;
      this.node(own(v, 'body'), `${p}/body`, { owner: p, label: cat('the screen ', nm(view)) }, empty(), 0);
    }
  }

  private node(node: unknown, pointer: string, owner: Omit<CallSite, 'pointer' | 'ref' | 'with' | 'step' | 'sensitive'>, scope: Scope, depth: number): void {
    if (!isObject(node) || depth > MAX_DEPTH) return;
    let inner = scope;
    const each = node['each'];
    if (isObject(each) && typeof each['in'] === 'string') {
      const reads = this.tracer.expression(each['in'], scope);
      const as = asString(each['as']);
      inner = as === undefined ? { locals: scope.locals, item: reads } : { locals: new Map([...scope.locals, [as, reads]]), item: scope.item };
    }
    for (const [event, handler] of entriesOf(node['on'])) {
      const hp = `${pointer}/on/${esc(event)}`;
      if (Array.isArray(handler)) this.steps(handler, hp, owner, inner, depth + 1);
      else this.step(handler, hp, owner, { locals: new Map(inner.locals), item: inner.item }, depth + 1);
    }
    asArray(node['children']).forEach((child, i) => this.node(child, `${pointer}/children/${i}`, owner, inner, depth + 1));
    for (const [slot, template] of entriesOf(node['slots'])) this.node(template, `${pointer}/slots/${esc(slot)}`, owner, inner, depth + 1);
    this.node(node['fallback'], `${pointer}/fallback`, owner, inner, depth + 1);
  }

  private steps(steps: unknown, pointer: string, owner: Omit<CallSite, 'pointer' | 'ref' | 'with' | 'step' | 'sensitive'>, scope: Scope, depth: number): void {
    if (!Array.isArray(steps) || depth > MAX_DEPTH) return;
    const local: Scope = { locals: new Map(scope.locals), item: scope.item };
    steps.forEach((step, i) => this.step(step, `${pointer}/${i}`, owner, local, depth));
  }

  /** Walks one step; binds its `as` name in `scope` for the steps after it. */
  private step(step: unknown, p: string, owner: Omit<CallSite, 'pointer' | 'ref' | 'with' | 'step' | 'sensitive'>, scope: Scope, depth: number): void {
    if (!isObject(step)) return;
    const kind = stepKind(step);
    const as = asString(step['as']);
    switch (kind) {
      case 'call': {
        const site: CallSite = { ...owner, pointer: p, ref: asString(step['call']) ?? '', with: step['with'], step, sensitive: this.tracer.value(step['with'], scope) };
        this.calls.push(site);
        this.steps(step['onError'], `${p}/onError`, owner, scope, depth + 1);
        // A call's output comes from the service, not from the app's state.
        if (as !== undefined) scope.locals.set(as, []);
        return;
      }
      case 'run':
      case 'code': {
        const reads = this.tracer.value(step['with'], scope);
        this.steps(step['onError'], `${p}/onError`, owner, scope, depth + 1);
        if (as !== undefined) scope.locals.set(as, reads);
        return;
      }
      case 'if':
        this.steps(step['then'], `${p}/then`, owner, scope, depth + 1);
        this.steps(step['else'], `${p}/else`, owner, scope, depth + 1);
        return;
      case 'each': {
        const reads = typeof step['each'] === 'string' ? this.tracer.expression(step['each'], scope) : [];
        const inner: Scope = as === undefined ? { locals: scope.locals, item: reads } : { locals: new Map([...scope.locals, [as, reads]]), item: scope.item };
        this.steps(step['do'], `${p}/do`, owner, inner, depth + 1);
        return;
      }
      default:
        return;
    }
  }

  sources(): SourceSite[] {
    const out: SourceSite[] = [];
    for (const [entry, value] of entriesOf(own(this.linked.definition, 'state'))) {
      const source = own(value, 'source');
      if (!isObject(source)) continue;
      out.push({ entry, pointer: `/state/${esc(entry)}/source`, source, sensitive: this.tracer.value(source['with'], { locals: new Map(), item: [] }) });
    }
    return out;
  }
}

/** Every capability call in a definition's steps, with what sensitive state its inputs read. */
export function callSites(linked: Linked): CallSite[] {
  const c = new Collector(linked);
  try {
    c.run();
  } catch {
    // A malformed definition yields the calls found so far.
  }
  return c.calls;
}

/** Every state entry fetched from a capability, with what sensitive state its inputs read. */
export function sourceSites(linked: Linked): SourceSite[] {
  try {
    return new Collector(linked).sources();
  } catch {
    return [];
  }
}
