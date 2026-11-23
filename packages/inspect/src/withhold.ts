/**
 * Which values written in a definition can end up in a sensitive entry, so
 * an explanation can leave them out (see "Sensitivity" and "Inspection,
 * explanation and audit" in core.md). A value reaches a sensitive entry when
 * a step writes it there, or writes something that reads it: an action's
 * input field, a flow event's payload field or a local name, followed
 * through `let`, `as`, `each` and the `with` of `run` and `send` to a fixed
 * point. Wherever the analysis cannot tell, it says "everything", so the
 * caller withholds.
 */
import { stepKind } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';
import { parse, references, valueExpressions } from '@openappdefinition/expr';
import { partExport, sensitivity } from './surface.ts';
import { asString, entriesOf, isObject, own } from './util.ts';
import type { Obj } from './util.ts';

/** A set of field names, or `'all'` when every field may reach a sensitive entry, or when that cannot be told. */
export type Reach = ReadonlySet<string> | 'all';

const NONE: ReadonlySet<string> = new Set();

/** The most passes over the definition before the analysis gives up and withholds everything. */
const MAX_PASSES = 64;
/** The most steps one list may hold, at any depth, before its analysis gives up. */
const MAX_STEPS = 4000;
const MAX_DEPTH = 40;

interface Refs {
  roots: [string, string | undefined][];
  /** True when a reference could not be read, so everything is assumed. */
  opaque: boolean;
}

function refsOf(value: unknown): Refs {
  const out: Refs = { roots: [], opaque: false };
  let sources: { source: string }[] = [];
  try {
    sources = valueExpressions(value);
  } catch {
    out.opaque = true;
    return out;
  }
  for (const { source } of sources) {
    try {
      for (const ref of references(parse(source))) out.roots.push([ref[0] ?? '', ref[1]]);
    } catch {
      out.opaque = true;
    }
  }
  return out;
}

function exprRefs(source: unknown): Refs {
  return typeof source === 'string' ? refsOf(`=${source}`) : { roots: [], opaque: false };
}

/** What one list of steps lets reach a sensitive entry. */
export interface StepsReach {
  /** Input fields (in an action) whose value may reach a sensitive entry. */
  inputs: Reach;
  /** Event payload fields (in a rule or flow) whose value may reach a sensitive entry. */
  events: Reach;
  /** Local names whose value may reach a sensitive entry. */
  locals: ReadonlySet<string>;
}

interface Env {
  linked: Linked;
  sensitive: ReadonlySet<string>;
  /** Whether `item` is an element of a sensitive collection. */
  itemSensitive: boolean;
  action: (name: string) => Reach;
  event: (flow: string, event: string) => Reach;
}

function add(target: Set<string> | 'all', name: string | undefined): Set<string> | 'all' {
  if (target === 'all') return target;
  if (name === undefined) return 'all';
  target.add(name);
  return target;
}

/** Follows a list of steps, at any depth, and works out what reaches a sensitive entry. */
export function stepsReach(steps: unknown, env: Env): StepsReach {
  const bindings = new Map<string, Refs[]>();
  const sinks: Refs[] = [];
  let count = 0;
  let opaque = false;
  const bind = (name: string | undefined, refs: Refs): void => {
    if (name === undefined) return;
    const list = bindings.get(name) ?? [];
    list.push(refs);
    bindings.set(name, list);
  };
  const sensitiveTarget = (path: unknown): boolean => {
    if (typeof path !== 'string') return false;
    if (path === 'item' || path.startsWith('item.') || path.startsWith('item[')) return env.itemSensitive;
    const m = /^state\.([A-Za-z][A-Za-z0-9]*)/.exec(path);
    return m !== null && env.sensitive.has(m[1]!);
  };
  /** The `with` of a `run` or `send`: each field that reaches a sensitive entry is a sink. */
  const feed = (value: unknown, reach: Reach): void => {
    if (reach !== 'all' && reach.size === 0) return;
    if (isObject(value) && reach !== 'all') {
      for (const [k, v] of entriesOf(value)) if (reach.has(k)) sinks.push(refsOf(v));
    } else if (value !== undefined) sinks.push(refsOf(value));
  };
  const visit = (list: unknown, depth: number): void => {
    if (!Array.isArray(list)) return;
    if (depth > MAX_DEPTH) {
      opaque = true;
      return;
    }
    for (const step of list) {
      if (++count > MAX_STEPS) {
        opaque = true;
        return;
      }
      if (!isObject(step)) continue;
      const kind = stepKind(step);
      switch (kind) {
        case 'set':
          if (sensitiveTarget(step['set'])) sinks.push(refsOf(step['to']));
          break;
        case 'append':
          if (sensitiveTarget(step['append'])) sinks.push(refsOf(step['value']));
          break;
        case 'patch':
          if (sensitiveTarget(step['patch'])) sinks.push(refsOf(step['with']));
          break;
        case 'let':
          bind(asString(step['let']), refsOf(step['to']));
          break;
        case 'call':
        case 'code':
          // An output may carry its input back, so the name stands for what was passed in.
          bind(asString(step['as']), refsOf(step['with']));
          break;
        case 'run': {
          const target = asString(step['run']) ?? '';
          const reach = env.action(target);
          feed(step['with'], reach);
          bind(asString(step['as']), refsOf(step['with']));
          break;
        }
        case 'send':
          feed(step['with'], env.event(asString(step['to']) ?? '', asString(step['send']) ?? ''));
          break;
        case 'each':
          bind(asString(step['as']), exprRefs(step['each']));
          bind(asString(step['indexAs']), exprRefs(step['each']));
          break;
        default:
          break;
      }
      for (const key of ['then', 'else', 'do', 'onError']) visit(step[key], depth + 1);
      if (kind === 'call' || kind === 'run' || kind === 'code') bind(asString(step['as']), refsOf(step['orElse']));
    }
  };
  visit(steps, 0);
  let inputs: Set<string> | 'all' = new Set();
  let events: Set<string> | 'all' = new Set();
  const locals = new Set<string>();
  if (opaque) return { inputs: 'all', events: 'all', locals: new Set(bindings.keys()) };
  const queue: Refs[] = [...sinks];
  while (queue.length > 0) {
    const refs = queue.pop()!;
    if (refs.opaque) {
      inputs = 'all';
      events = 'all';
    }
    for (const [root, field] of refs.roots) {
      if (root === 'input') inputs = add(inputs, field);
      else if (root === 'event') events = add(events, field);
      else if (bindings.has(root) && !locals.has(root)) {
        locals.add(root);
        queue.push(...bindings.get(root)!);
      }
    }
  }
  return { inputs, events, locals };
}

/** What may reach a sensitive entry, for every action and flow event of a definition. */
export interface Withholding {
  /** The input fields of an action (or `part.action`) whose value may reach a sensitive entry. */
  action(name: string): Reach;
  /** The payload fields of a flow event whose value may reach a sensitive entry. */
  event(flow: string, event: string): Reach;
}

const cache = new WeakMap<object, Map<string, Withholding>>();

/**
 * The withholding analysis of a definition, for a set of sensitive entries
 * (by default the definition's own). Parts are analysed in their own terms;
 * a part that did not resolve counts as "everything".
 */
export function withholding(linked: Linked, sensitive: ReadonlySet<string> = sensitivity(linked).sensitive, depth = 0): Withholding {
  const key = [...sensitive].sort().join('\u0000');
  let byKey = cache.get(linked);
  if (byKey === undefined) {
    byKey = new Map();
    cache.set(linked, byKey);
  }
  const known = byKey.get(key);
  if (known !== undefined) return known;
  const def = linked.definition as unknown as Obj;
  const actions = new Map<string, Reach>();
  const events = new Map<string, Reach>();
  const eventKey = (flow: string, event: string): string => `${flow}\u0000${event}`;
  const actionReach = (name: string): Reach => {
    if (name.includes('.')) {
      const found = partExport(linked, name, 'actions');
      if (found === undefined || depth >= 8) return 'all';
      return withholding(found.linked, sensitivity(found.linked).sensitive, depth + 1).action(found.name);
    }
    return actions.get(name) ?? NONE;
  };
  const eventReach = (flow: string, event: string): Reach => events.get(eventKey(flow, event)) ?? events.get(eventKey(flow, '*')) ?? NONE;
  const union = (a: Reach | undefined, b: Reach): Reach => {
    if (a === undefined) return b;
    if (a === 'all' || b === 'all') return 'all';
    return new Set([...a, ...b]);
  };
  const same = (a: Reach | undefined, b: Reach): boolean => {
    if (a === undefined) return b !== 'all' && b.size === 0;
    if (a === 'all' || b === 'all') return a === b;
    return a.size === b.size && [...a].every((x) => b.has(x));
  };
  const flows = entriesOf(own(def, 'flows'));
  let converged = false;
  for (let pass = 0; pass < MAX_PASSES && !converged; pass++) {
    converged = true;
    for (const [name, action] of entriesOf(own(def, 'actions'))) {
      const env: Env = { linked, sensitive, itemSensitive: false, action: actionReach, event: eventReach };
      const reach = stepsReach(own(action, 'steps'), env).inputs;
      if (!same(actions.get(name), reach)) {
        actions.set(name, reach);
        converged = false;
      }
    }
    for (const [flowName, flow] of flows) {
      const collection = asString(own(own(flow, 'over'), 'collection'));
      const m = collection === undefined ? null : /^state\.([A-Za-z][A-Za-z0-9]*)$/.exec(collection);
      const itemSensitive = m !== null && sensitive.has(m[1]!);
      const env: Env = { linked, sensitive, itemSensitive, action: actionReach, event: eventReach };
      const found = new Map<string, Reach>();
      const note = (event: string, reach: Reach): void => {
        found.set(event, union(found.get(event), reach));
      };
      for (const [, st] of entriesOf(own(flow, 'states'))) {
        // Entering or leaving a stage can follow any event, so its steps count for all of them.
        note('*', stepsReach(own(st, 'enter'), env).events);
        note('*', stepsReach(own(st, 'exit'), env).events);
        for (const [event, trs] of entriesOf(own(st, 'on'))) {
          for (const tr of Array.isArray(trs) ? trs : [trs]) note(event, stepsReach(own(tr, 'do'), env).events);
        }
      }
      const all = found.get('*') ?? NONE;
      for (const [event, reach] of found) {
        const k = eventKey(flowName, event);
        const value = event === '*' ? reach : union(reach, all);
        if (!same(events.get(k), value)) {
          events.set(k, value);
          converged = false;
        }
      }
    }
  }
  const out: Withholding = converged
    ? { action: (name) => actionReach(name), event: (flow, event) => eventReach(flow, event) }
    : { action: () => 'all', event: () => 'all' };
  byKey.set(key, out);
  return out;
}

/** Whether a field may reach a sensitive entry. */
export function reaches(reach: Reach, field: string): boolean {
  return reach === 'all' || reach.has(field);
}
