/**
 * What the values of a definition's views are computed from that is
 * sensitive (core section 7.3), told from the definition alone.
 *
 * The runtime does not follow a view's values from write to write: the
 * presenter holds view state and view input and passes them in, with the
 * event a control raised and the local names of a repeated node or a slot.
 * Their labels never come from what the presenter passes, only from the
 * definition:
 *
 * - A handler's `event` carries what the node that raised it and the nodes
 *   inside it were given: the labels of their props and of the entries
 *   their bindings name. A control reports only what it was given and what
 *   the person did with it. The `move` event of a `core:list` carries an
 *   item from another list of its move group, so it also carries what each
 *   list of the view that may share the group was given.
 * - A local name of a repeated node (`item`, `index`, or the names `as` and
 *   `indexAs` give) carries the label of the list it goes over, which
 *   carries the labels of the names around it that the list reads. A name
 *   a slot's template is given (one the slot's contract declares) carries
 *   what the control that owns the slot was given, whatever a repeat around
 *   the control calls its own names; the innermost name always wins, as it
 *   does for the presenter.
 * - A view state entry carries the labels of its `initial`, of every value
 *   the view's handlers write to it, and of every control bound to it; a
 *   view input, the labels of what each `navigate` to the view passes it.
 *   These read each other, so they are computed together until nothing
 *   changes.
 *
 * Where a label cannot be told (a value an action returns that cannot be
 * followed, a name the definition does not declare), the value counts as
 * computed from everything sensitive the definition can read.
 */
import { controlContract, joinPointer } from '@openappdefinition/core';
import type { AppNode } from './node.ts';
import { CLEAN, CLEAN_ENV, entryLabel, fieldLabel, fieldsOf, fieldsOfValue, join, labelOfExpr, labelOfValue, readableLabel, viewLabel } from './labels.ts';
import type { Fields, Label, LabelEnv } from './labels.ts';
import { entries, isObject, own } from './util.ts';

/** The labels a handler or a binding of a visual node is run with. */
export interface SiteLabels {
  /** The view whose handler or binding it is. */
  view: string;
  /** The event a handler receives (`event` of a binding is not used). */
  event: Label;
  /** The local names of the repeated nodes around the node. */
  locals: Readonly<Record<string, Label>>;
  /** Any other local name the presenter passes: one the definition does not declare there. */
  other: Label;
}

interface Computed {
  sites: Map<string, SiteLabels>;
  views: Map<string, Fields>;
}

const cache = new WeakMap<AppNode, Computed>();

/** The labels of a handler or binding, named by its JSON Pointer, or undefined for one the definition does not have. */
export function siteLabels(node: AppNode, pointer: string): SiteLabels | undefined {
  return computed(node).sites.get(pointer);
}

/** The labels of a view's inputs and view state entries, by name; a name the view does not declare counts as everything the definition can read. */
export function viewFields(node: AppNode, view: string): Fields {
  return computed(node).views.get(view) ?? fieldsOf(readableLabel(node));
}

/** The labels of the local names a presenter passes, as the definition gives them at a site. */
export function localsAt(site: SiteLabels | undefined, node: AppNode, names: readonly string[]): Record<string, Label> {
  const out: Record<string, Label> = {};
  for (const k of names) {
    const l = site === undefined ? readableLabel(node) : Object.hasOwn(site.locals, k) ? site.locals[k]! : site.other;
    Object.defineProperty(out, k, { value: l, enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/** Most passes over the views before the labels are taken as everything the definition can read. */
const MAX_PASSES = 64;
/** Deepest nesting of nodes, steps and actions followed. */
const MAX_DEPTH = 64;

function computed(node: AppNode): Computed {
  const hit = cache.get(node);
  if (hit !== undefined) return hit;
  const all = readableLabel(node);
  if (all.size === 0) {
    // Nothing the definition can read is sensitive: every value of its views is clean.
    const none: Computed = { sites: new Map(), views: new Map() };
    cache.set(node, none);
    return none;
  }
  const views = entries(own(own(node.model.definition.surfaces, 'visual'), 'views'));
  // Each view's inputs and state entries, by name, starting from nothing and growing to a fixed point.
  const state = new Map<string, Map<string, Label>>();
  const inputs = new Map<string, { names: Map<string, Label>; whole: Label }>();
  for (const [name, v] of views) {
    state.set(name, new Map(Object.keys(isObject(own(v, 'state')) ? (own(v, 'state') as object) : {}).map((k) => [k, CLEAN])));
    inputs.set(name, { names: new Map(Object.keys(isObject(own(v, 'input')) ? (own(v, 'input') as object) : {}).map((k) => [k, CLEAN])), whole: CLEAN });
  }
  const fieldsFor = (view: string): Fields => {
    const st = state.get(view);
    const inp = inputs.get(view);
    if (st === undefined || inp === undefined) return fieldsOf(all);
    const fields: Record<string, Label> = {};
    for (const [k, l] of inp.names) fields[k] = join(l, inp.whole);
    for (const [k, l] of st) fields[k] = l;
    // A name the view does not declare was not given by the definition.
    return { whole: all, fields };
  };
  let grew = true;
  let sites = new Map<string, SiteLabels>();
  let pass = 0;
  for (; grew && pass < MAX_PASSES; pass++) {
    grew = false;
    const add = (view: string, entry: string, l: Label): void => {
      const st = state.get(view);
      if (st === undefined || !st.has(entry) || l.size === 0) return;
      const before = st.get(entry)!;
      const after = join(before, l);
      if (after.size !== before.size) {
        st.set(entry, after);
        grew = true;
      }
    };
    const navigate = (target: string, f: Fields): void => {
      const inp = inputs.get(target);
      if (inp === undefined) return;
      const whole = join(inp.whole, f.whole);
      if (whole.size !== inp.whole.size) {
        inp.whole = whole;
        grew = true;
      }
      for (const [k, l] of Object.entries(f.fields)) {
        // A field the view does not declare is not one of its inputs; it still counts for the whole.
        const before = inp.names.get(k);
        if (before === undefined) {
          const w = join(inp.whole, l);
          if (w.size !== inp.whole.size) {
            inp.whole = w;
            grew = true;
          }
          continue;
        }
        const after = join(before, l);
        if (after.size !== before.size) {
          inp.names.set(k, after);
          grew = true;
        }
      }
    };
    sites = new Map();
    for (const [name, v] of views) {
      const viewEnv: LabelEnv = { ...CLEAN_ENV, view: fieldsFor(name) };
      for (const [entry, decl] of entries(own(v, 'state'))) add(name, entry, labelOfValue(node, own(decl, 'initial'), viewEnv));
      const ctx: Walk = { node, view: name, viewEnv, all, sites, add, navigate, movers: [], moves: [] };
      visualNode(ctx, own(v, 'body'), joinPointer('/surfaces/visual/views', name, 'body'), {}, 0);
      moveHandlers(ctx);
    }
  }
  const out: Computed = { sites, views: new Map() };
  if (grew) {
    // No fixed point within the bound: every value of every view counts as computed from everything.
    for (const s of sites.values()) Object.assign(s, { event: all, locals: Object.fromEntries(Object.keys(s.locals).map((k) => [k, all])), other: all });
    for (const [name] of views) out.views.set(name, fieldsOf(all));
  } else {
    for (const [name] of views) out.views.set(name, fieldsFor(name));
  }
  cache.set(node, out);
  return out;
}

interface Walk {
  node: AppNode;
  view: string;
  viewEnv: LabelEnv;
  all: Label;
  sites: Map<string, SiteLabels>;
  add: (view: string, entry: string, l: Label) => void;
  navigate: (target: string, f: Fields) => void;
  /** The lists of the view that name a move group: the group when it is written as a literal, and what each list was given. */
  movers: { group: string | null; given: Label }[];
  /** The `move` handlers of those lists, labelled once the whole view has been walked. */
  moves: { pointer: string; group: string | null; event: Label; locals: Record<string, Label>; steps: unknown[] }[];
}

const CORE_LIST = { catalog: 'org.openappdefinition.core', name: 'list' };

/** The literal move group of a `core:list` node; `null` when it is an expression, `undefined` when the node is no such list or names none. */
function moveGroupOf(w: Walk, n: Record<string, unknown>): string | null | undefined {
  const g = own(n['props'], 'moveGroup');
  if (g === undefined || typeof n['control'] !== 'string') return undefined;
  const match = controlContract(w.node.model.linked, n['control']);
  if (match === undefined || match.catalog.id !== CORE_LIST.catalog || match.name !== CORE_LIST.name) return undefined;
  if (typeof g !== 'string') return undefined;
  if (g.startsWith('==')) return g.slice(1);
  return g.startsWith('=') ? null : g;
}

/**
 * The `move` handlers of a view's lists. A moved item is an element of
 * another list of the group, so the event carries what every list of the
 * view that may share the group was given: each whose group is the same
 * literal, or is not a literal.
 */
function moveHandlers(w: Walk): void {
  for (const m of w.moves) {
    const event = join(m.event, ...w.movers.filter((o) => o.group === null || m.group === null || o.group === m.group).map((o) => o.given));
    w.sites.set(m.pointer, { view: w.view, event, locals: m.locals, other: w.all });
    const stepEnv: LabelEnv = { ...w.viewEnv, event: fieldsOf(event), locals: { ...m.locals }, item: Object.hasOwn(m.locals, 'item') ? m.locals['item']! : CLEAN };
    staticSteps(w.node, m.steps, stepEnv, { write: (path, l) => viewWrite(w, path, l), navigate: w.navigate }, 0);
  }
}

/**
 * One node of a view: its repeat, what it was given, its bindings and
 * handlers, then the nodes inside it. Returns what the node and the nodes
 * inside it were given, which is what an event of a node around it may carry.
 */
function visualNode(w: Walk, n: unknown, pointer: string, locals: Record<string, Label>, depth: number): Label {
  if (!isObject(n)) return CLEAN;
  if (depth > MAX_DEPTH) return w.all;
  // An embedded part view shows what the part can read.
  if (typeof n['part'] === 'string') {
    const child = w.node.children.get(n['part']);
    return child === undefined ? w.all : readableLabel(child);
  }
  const here: Record<string, Label> = { ...locals };
  const env = (): LabelEnv => ({ ...w.viewEnv, locals: here });
  const each = own(n, 'each');
  if (isObject(each)) {
    // The elements are what `in` gives, which carries the labels of the names around it that it reads.
    const list = typeof each['in'] === 'string' ? labelOfExpr(w.node, each['in'], env()) : w.all;
    here[typeof each['as'] === 'string' ? each['as'] : 'item'] = list;
    here[typeof each['indexAs'] === 'string' ? each['indexAs'] : 'index'] = list;
  }
  // What the control was given: its props, and the entries its bindings name.
  const given: Label[] = [];
  for (const [, value] of entries(n['props'])) given.push(labelOfValue(w.node, value, env()));
  const bound: { prop: string; path: string }[] = [];
  for (const [prop, path] of entries(n['bind'])) {
    if (typeof path !== 'string') continue;
    bound.push({ prop, path });
    given.push(pathLabel(w, path, env()));
  }
  const own_ = join(...given);
  // A control bound to a view state entry writes into it what the person did with what it was given.
  for (const b of bound) {
    const root = rootOf(w.node, b.path);
    if (root?.[0] === 'view' && root[1] !== undefined) w.add(w.view, root[1], own_);
  }
  const inside: Label[] = [own_];
  if (Array.isArray(n['children'])) n['children'].forEach((c, i) => inside.push(visualNode(w, c, `${pointer}/children/${i}`, here, depth + 1)));
  // A slot's template is given names by the control that owns the slot, from what the control was given.
  for (const [slot, t] of entries(n['slots'])) inside.push(visualNode(w, t, joinPointer(`${pointer}/slots`, slot), slotLocals(w, n['control'], slot, here, own_), depth + 1));
  inside.push(visualNode(w, n['fallback'], `${pointer}/fallback`, here, depth + 1));
  const event = join(...inside);
  for (const b of bound) w.sites.set(joinPointer(`${pointer}/bind`, b.prop), { view: w.view, event, locals: { ...here }, other: w.all });
  const group = moveGroupOf(w, n);
  if (group !== undefined) w.movers.push({ group, given: event });
  for (const [name, h] of entries(n['on'])) {
    const steps = Array.isArray(h) ? h : isObject(h) ? [h] : [];
    if (name === 'move' && group !== undefined) {
      w.moves.push({ pointer: joinPointer(`${pointer}/on`, name), group, event, locals: { ...here }, steps });
      continue;
    }
    const site: SiteLabels = { view: w.view, event, locals: { ...here }, other: w.all };
    w.sites.set(joinPointer(`${pointer}/on`, name), site);
    const stepEnv: LabelEnv = { ...w.viewEnv, event: fieldsOf(event), locals: { ...here }, item: Object.hasOwn(here, 'item') ? here['item']! : CLEAN };
    staticSteps(w.node, steps, stepEnv, { write: (path, l) => viewWrite(w, path, l), navigate: w.navigate }, 0);
  }
  return event;
}

/**
 * The local names inside a slot's template. The names the slot's contract
 * declares are given by the control that owns the slot, from what it was
 * given, and hide the same names of the repeats and slots around it; the
 * names around it that the slot does not declare keep their labels. Where
 * the contract cannot be found the names cannot be told, and every name
 * around counts as everything the definition can read (a name nothing
 * declares always does).
 */
function slotLocals(w: Walk, control: unknown, slot: string, around: Record<string, Label>, given: Label): Record<string, Label> {
  const match = typeof control === 'string' ? controlContract(w.node.model.linked, control) : undefined;
  const declared = own(own(match?.contract.interface, 'slots'), slot);
  const scope = own(declared, 'scope');
  const out: Record<string, Label> = {};
  if (!isObject(declared)) {
    for (const k of Object.keys(around)) Object.defineProperty(out, k, { value: w.all, enumerable: true, writable: true, configurable: true });
    return out;
  }
  for (const [k, l] of Object.entries(around)) Object.defineProperty(out, k, { value: l, enumerable: true, writable: true, configurable: true });
  for (const k of isObject(scope) ? Object.keys(scope) : []) Object.defineProperty(out, k, { value: given, enumerable: true, writable: true, configurable: true });
  return out;
}

/** The root of a path and the name after it, or undefined for one that does not parse. */
function rootOf(node: AppNode, path: string): string[] | undefined {
  try {
    const segs = node.model.compiler.path(path);
    return segs.slice(0, 2).map((s) => (typeof s === 'string' ? s : ''));
  } catch {
    return undefined;
  }
}

/** What a bound path shows: the entry it names, with what its selectors read. */
function pathLabel(w: Walk, path: string, env: LabelEnv): Label {
  let segs: ReturnType<AppNode['model']['compiler']['path']>;
  try {
    segs = w.node.model.compiler.path(path);
  } catch {
    return w.all;
  }
  const [root, name] = segs;
  const base = root === 'state' && typeof name === 'string' ? entryLabel(w.node, name) : root === 'view' && typeof name === 'string' ? viewLabel(env.view, name) : w.all;
  return join(base, ...segs.map((x) => (typeof x === 'string' ? CLEAN : labelOfExpr(w.node, x.expr, env, true))));
}

function viewWrite(w: Walk, path: string, l: Label): void {
  const root = rootOf(w.node, path);
  if (root?.[0] === 'view' && root[1] !== undefined && root[1] !== '') w.add(w.view, root[1], l);
}

interface StepVisit {
  write?: (path: string, label: Label) => void;
  navigate?: (target: string, f: Fields) => void;
  returned?: (label: Label) => void;
}

/**
 * Follows steps as written, without running them: what each value they
 * write, pass to `navigate` or return is computed from, with the names
 * `let`, `each` and the `as` of a step bind.
 */
function staticSteps(node: AppNode, steps: unknown, env: LabelEnv, visit: StepVisit, depth: number): void {
  if (!Array.isArray(steps)) return;
  let e: LabelEnv = env;
  const bind = (name: unknown, l: Label): void => {
    if (typeof name === 'string') e = { ...e, locals: { ...e.locals, [name]: l } };
  };
  for (const raw of steps) {
    if (!isObject(raw)) continue;
    const step = raw;
    if (depth > MAX_DEPTH) {
      visit.returned?.(readableLabel(node));
      continue;
    }
    const of = (v: unknown): Label => labelOfValue(node, v, e);
    if (typeof step['let'] === 'string') bind(step['let'], of(step['to']));
    else if (typeof step['set'] === 'string') visit.write?.(step['set'], of(step['to']));
    else if (typeof step['append'] === 'string') visit.write?.(step['append'], of(step['value']));
    else if (typeof step['patch'] === 'string') {
      // In `where` and `with`, `item` is the element being patched.
      const target = targetOf(node, step['patch'], e);
      visit.write?.(step['patch'], labelOfValue(node, step['with'], { ...e, item: target }));
    } else if ('if' in step) {
      staticSteps(node, step['then'], e, visit, depth + 1);
      staticSteps(node, step['else'], e, visit, depth + 1);
    } else if ('each' in step) {
      const list = of(step['each']);
      let inner: LabelEnv = { ...e, item: typeof step['as'] === 'string' ? e.item : list };
      const names: Record<string, Label> = {};
      if (typeof step['as'] === 'string') names[step['as']] = list;
      names[typeof step['indexAs'] === 'string' ? step['indexAs'] : 'index'] = list;
      inner = { ...inner, locals: { ...inner.locals, ...names } };
      staticSteps(node, step['do'], inner, visit, depth + 1);
    } else if (typeof step['navigate'] === 'string') {
      if (step['navigate'] !== 'back') visit.navigate?.(step['navigate'], fieldsOfValue(node, step['with'], e));
    } else if (typeof step['return'] !== 'undefined' && !('run' in step)) visit.returned?.(of(step['return']));
    else if ('run' in step || 'call' in step || 'code' in step) {
      const input = fieldsOfValue(node, step['with'], e);
      // A call's or code's output is computed from its input; an action's from what it returns.
      const out = 'run' in step ? runOutput(node, String(step['run']), input, depth + 1) : fieldLabel(input, undefined);
      // A failure may carry anything the work read.
      const error = readableLabel(node);
      if (Array.isArray(step['onError'])) staticSteps(node, step['onError'], { ...e, error }, visit, depth + 1);
      const orElse = 'orElse' in step ? labelOfValue(node, step['orElse'], { ...e, error }) : CLEAN;
      bind(step['as'], join(out, orElse));
    }
  }
}

/** What the value at the root of a write target is computed from. */
function targetOf(node: AppNode, path: string, env: LabelEnv): Label {
  const root = rootOf(node, path);
  if (root === undefined) return readableLabel(node);
  if (root[0] === 'state') return entryLabel(node, root[1]);
  if (root[0] === 'view') return viewLabel(env.view, root[1]);
  if (root[0] === 'item') return env.item;
  return readableLabel(node);
}

/** What the output of an action that a `run` step runs is computed from: the values its steps return. */
function runOutput(node: AppNode, target: string, input: Fields, depth: number): Label {
  if (depth > MAX_DEPTH) return readableLabel(node);
  const dot = target.indexOf('.');
  const at = dot < 0 ? node : node.children.get(target.slice(0, dot));
  const name = dot < 0 ? target : target.slice(dot + 1);
  if (at === undefined) return CLEAN;
  const action = own(own(at.model.definition, 'actions'), name);
  if (!isObject(action)) return CLEAN;
  const found: Label[] = [];
  staticSteps(at, action['steps'], { ...CLEAN_ENV, input }, { returned: (l) => found.push(l) }, depth);
  return join(...found);
}
