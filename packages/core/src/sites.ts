/**
 * A walk over every expression, dynamic value and path in a definition, with
 * the scope that applies at each position (validation.md, "Expression
 * scope"): which root names are present, which local names are bound and
 * where, which element `item` and `index` stand for, and which functions
 * limited by position may be called. The checker and hosts share it, and
 * static types are attached to the same structure.
 */
import { RESERVED_ROOTS } from '@openappdefinition/expr';
import { controlContract } from './link.ts';
import type { Linked } from './link.ts';
import { isNavigationGroup, stepKind } from './model.ts';
import { joinPointer } from './pointer.ts';
import { asArray, asString, entriesOf, isObject, own } from './util.ts';
import type { Obj } from './util.ts';

/**
 * The kind of position an expression site is at, one for each row of the
 * table of roots in validation.md. `step` covers every expression, dynamic
 * value and path inside steps (of an action, a rule, a flow or a visual
 * handler); the context says which.
 */
export type SitePosition =
  | 'capabilityConfig'
  | 'grantWhere'
  | 'partGrantWhere'
  | 'stateInitial'
  | 'derive'
  | 'sourceWith'
  | 'sourceWhen'
  | 'allow'
  | 'requireThat'
  | 'requireMessage'
  | 'confirmMessage'
  | 'doneMessage'
  | 'step'
  | 'ruleIf'
  | 'becomes'
  | 'changes'
  | 'transitionIf'
  | 'transitionAllow'
  | 'collection'
  | 'partWith'
  | 'exportInput'
  | 'navigationLabel'
  | 'navigationWhen'
  | 'navigationWith'
  | 'navigationCount'
  | 'navigationEach'
  | 'navigationGroup'
  | 'viewTitle'
  | 'viewStateInitial'
  | 'node'
  | 'greeting'
  | 'reply'
  | 'announce';

/** How a local name was bound. */
export type BindingKind = 'call' | 'run' | 'code' | 'let' | 'each' | 'eachIndex' | 'nodeEach' | 'nodeEachIndex' | 'sectionEach' | 'sectionEachIndex' | 'slot';

/** A local name in scope, with where it was bound. */
export interface LocalBinding {
  name: string;
  kind: BindingKind;
  /**
   * JSON Pointer of the key that binds the name in the definition: the `as`,
   * `let` or `indexAs` of a step, or the `each/as` or `each/indexAs` of a
   * node or a navigation section. For a slot scope variable, the pointer of
   * the node's slot.
   */
  pointer: string;
  /** JSON Pointer of the step, node or navigation section that binds the name. */
  owner: string;
  /**
   * For `each`, `nodeEach` and `sectionEach`, the pointer of the list expression whose
   * elements the name stands for. For `let`, the pointer of its `to`.
   */
  source?: string;
  /** For a slot scope variable: the control (`alias:name`), the slot and the declared type reference. */
  slot?: { control: string; slot: string; type: unknown };
}

/**
 * What `item` stands for where it is a root. An `each` that names its element
 * with `as` but not its position adds only `index`, and `item` keeps
 * standing for what it stood for outside.
 */
export interface ElementSource {
  /**
   * `each`: an `each` step without `as`; `nodeEach`: a node's `each` without
   * `as`; `sectionEach`: a navigation section's `each` without `as`;
   * `remove` and `patch`: the element under test in `where` and, for
   * `patch`, in `with`; `flow`: the element of a collection flow.
   */
  kind: 'each' | 'nodeEach' | 'sectionEach' | 'remove' | 'patch' | 'flow';
  /**
   * The pointer of the list: the `each` expression, the `each/in` of a node
   * or a navigation section,
   * the target path of the `remove` or `patch`, or the flow's
   * `over/collection`.
   */
  pointer: string;
}

export interface ExpressionSite {
  /** JSON Pointer of the value in the definition. */
  pointer: string;
  /** `expression`: written without `=`; `dynamic`: a dynamic value; `path`: a location. */
  kind: 'expression' | 'dynamic' | 'path';
  value: unknown;
  position: SitePosition;
  /**
   * Root names present at this position. For a path, the roots its
   * selectors see.
   */
  roots: string[];
  /** Names of the local names in scope (bound by `as`, `let`, `indexAs`, and slot scope variables). Computed when read. */
  readonly locals: readonly string[];
  /** The local names in scope with where each was bound, outermost first; a later one hides an earlier one of the same name. Computed when read. */
  readonly bindings: readonly LocalBinding[];
  /** The innermost local name in scope, linked to the ones outside it; null when none is. */
  scope: LocalScope | null;
  /** Whether `random()` and `uuid()` may be called here. */
  effects: boolean;
  /** Whether `can()` and `canSend()` may be called here. */
  questions: boolean;
  /** For a path: what it names. `write` is a step target, `bind` a binding, `state` a state path that takes no selectors. */
  pathKind?: 'write' | 'bind' | 'state';
}

/** Every root name an expression can read (core.md, "Expression scope"). Local names may not be one of them. */
export const ROOT_NAMES: readonly string[] = RESERVED_ROOTS;

/** The base roots: present wherever `state` is, except a view state `initial`. */
export const BASE_ROOTS: readonly string[] = ['env', 'state', 'sources', 'capabilities', 'flows', 'parts', 'grants', 'user'];

/**
 * The local names in scope at a position, as a chain from the innermost
 * binding outwards. Contexts share their chains, so a walk costs time
 * proportional to the definition however many names are in scope.
 */
export interface LocalScope {
  readonly binding: LocalBinding;
  readonly parent: LocalScope | null;
}

/** What a position knows beyond its roots, for the checks that use it. */
export interface SiteContext {
  position: SitePosition;
  roots: ReadonlySet<string>;
  /** Names of the local names in scope, outermost first, each once. Computed when read, in time proportional to the scope. */
  readonly locals: readonly string[];
  /** The local names in scope with where each was bound, outermost first. Computed when read, in time proportional to the scope. */
  readonly bindings: readonly LocalBinding[];
  /** The innermost local name in scope, linked to the ones outside it; null when none is. */
  scope: LocalScope | null;
  /**
   * The binding a local name refers to here (the innermost one of that
   * name), or undefined. Answers in constant time while the walk is at this
   * position, and by following `scope` otherwise.
   */
  findLocal(name: string): LocalBinding | undefined;
  /** Whether `random()` and `uuid()` may be called. */
  effects: boolean;
  /** Whether `can()` and `canSend()` may be called. */
  questions: boolean;
  /** What `item` stands for, when it is a root. */
  element?: ElementSource;
  /** The action whose guard, requirement, confirmation or steps this is. */
  action?: string;
  /** The rule whose trigger, guard or steps this is. */
  rule?: string;
  /** The flow, and whether it is a collection flow, for transitions and state steps. */
  flow?: string;
  collectionFlow?: boolean;
  /** The view this node, handler or view state entry belongs to. */
  view?: string;
  /** The pointer of the node this site belongs to. */
  node?: string;
  /** The grant request whose `where` this is (in this definition). */
  grant?: string;
  /** The part whose `with` or grant adjustment this is. */
  part?: string;
  /** The grant request of the part whose adjustment's `where` this is. */
  partGrant?: string;
  /** The voice intent whose `reply` this is. */
  intent?: string;
  /** The voice announcement key whose value this is. */
  announce?: string;
  /** True inside a visual event handler. */
  handler: boolean;
  /** In a visual event handler: the node pointer, the control and the event name. */
  handlerEvent?: { node: string; control: string; event: string };
  /**
   * True where the names in scope cannot be known, such as inside a slot of
   * a control whose contract did not resolve. Root checks are skipped.
   */
  open: boolean;
}

export interface SiteVisitor {
  site?(site: ExpressionSite, ctx: SiteContext): void;
  step?(step: Obj, pointer: string, ctx: SiteContext): void;
  node?(node: Obj, pointer: string, ctx: SiteContext): void;
  /** A local name bound by `as`, `let` or `indexAs` (on a step or a node's `each`). */
  local?(name: string, pointer: string, binding: LocalBinding): void;
}

/** Positions where `user` is a root but `can()` and `canSend()` may not be called, because they would ask about themselves. */
const NO_QUESTIONS: ReadonlySet<SitePosition> = new Set<SitePosition>(['derive', 'allow', 'requireThat', 'transitionIf', 'transitionAllow']);

/** The bindings in scope during a walk, by name, innermost last, and the innermost scope. */
interface LiveScope {
  top: LocalScope | null;
  byName: Map<string, LocalBinding[]>;
}

const bindingLists = new WeakMap<LocalScope, readonly LocalBinding[]>();
const nameLists = new WeakMap<LocalScope, readonly string[]>();

/** The bindings of a scope chain, outermost first. */
export function scopeBindings(scope: LocalScope | null): readonly LocalBinding[] {
  if (scope === null) return [];
  let list = bindingLists.get(scope);
  if (list === undefined) {
    const out: LocalBinding[] = [];
    for (let s: LocalScope | null = scope; s !== null; s = s.parent) out.push(s.binding);
    list = out.reverse();
    bindingLists.set(scope, list);
  }
  return list;
}

function scopeNames(scope: LocalScope | null): readonly string[] {
  if (scope === null) return [];
  let names = nameLists.get(scope);
  if (names === undefined) {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const b of scopeBindings(scope)) if (!seen.has(b.name)) {
      seen.add(b.name);
      out.push(b.name);
    }
    names = out;
    nameLists.set(scope, names);
  }
  return names;
}

const LIVE = Symbol('live scope');

/** Shared behaviour of every context: the local names are computed from the scope chain only when read. */
const CONTEXT_PROTO = {
  get locals(): readonly string[] {
    return scopeNames((this as unknown as SiteContext).scope);
  },
  get bindings(): readonly LocalBinding[] {
    return scopeBindings((this as unknown as SiteContext).scope);
  },
  findLocal(this: SiteContext & { [LIVE]?: LiveScope }, name: string): LocalBinding | undefined {
    const live = this[LIVE];
    if (live !== undefined && live.top === this.scope) {
      const list = live.byName.get(name);
      return list === undefined || list.length === 0 ? undefined : list[list.length - 1];
    }
    for (let s = this.scope; s !== null; s = s.parent) if (s.binding.name === name) return s.binding;
    return undefined;
  },
};

type Change = Partial<Omit<SiteContext, 'roots' | 'locals' | 'bindings' | 'findLocal'>> & { addRoots?: string[] };

function ctxWith(base: SiteContext, change: Change): SiteContext {
  const { addRoots, ...rest } = change;
  const next = Object.assign(Object.create(CONTEXT_PROTO) as SiteContext, base, rest);
  if (addRoots !== undefined) next.roots = new Set([...base.roots, ...addRoots]);
  next.questions = next.roots.has('user') && !NO_QUESTIONS.has(next.position);
  return next;
}

/**
 * Deepest nesting of step lists and nodes the walk follows. A document is at
 * most 256 levels deep and each level of steps or nodes takes at least two,
 * so a checked document never reaches it.
 */
const MAX_DEPTH = 256;

class Walker {
  private readonly linked: Linked;
  private readonly v: SiteVisitor;
  private readonly live: LiveScope = { top: null, byName: new Map() };

  constructor(linked: Linked, visitor: SiteVisitor) {
    this.linked = linked;
    this.v = visitor;
  }

  /** A context with more local names in scope. Every push is undone by a `pop` of as many names when the walk leaves their scope. */
  private push(ctx: SiteContext, bind: readonly LocalBinding[], change: Change = {}): SiteContext {
    let scope = ctx.scope;
    for (const binding of bind) {
      scope = { binding, parent: scope };
      let list = this.live.byName.get(binding.name);
      if (list === undefined) {
        list = [];
        this.live.byName.set(binding.name, list);
      }
      list.push(binding);
    }
    if (bind.length > 0) this.live.top = scope;
    return ctxWith(ctx, { ...change, scope });
  }

  private pop(count: number): void {
    for (let i = 0; i < count; i++) {
      const top = this.live.top;
      if (top === null) return;
      this.live.byName.get(top.binding.name)?.pop();
      this.live.top = top.parent;
    }
  }

  private emit(kind: ExpressionSite['kind'], value: unknown, pointer: string, ctx: SiteContext, pathKind?: ExpressionSite['pathKind']): void {
    if (value === undefined) return;
    if (kind !== 'dynamic' && typeof value !== 'string') return;
    const scope = ctx.scope;
    const site: ExpressionSite = {
      pointer,
      kind,
      value,
      position: ctx.position,
      roots: [...ctx.roots],
      get locals() {
        return scopeNames(scope);
      },
      get bindings() {
        return scopeBindings(scope);
      },
      scope,
      // A path's selectors are not step expressions.
      effects: kind === 'path' ? false : ctx.effects,
      questions: ctx.questions,
    };
    if (pathKind !== undefined) site.pathKind = pathKind;
    this.v.site?.(site, ctx);
  }

  private bindLocal(binding: LocalBinding): LocalBinding {
    this.v.local?.(binding.name, binding.pointer, binding);
    return binding;
  }

  run(): void {
    const def = this.linked.definition;
    const base = Object.assign(Object.create(CONTEXT_PROTO) as SiteContext, { scope: null, [LIVE]: this.live });
    const top = (position: SitePosition, roots: readonly string[], extra: Partial<SiteContext> = {}): SiteContext =>
      ctxWith(base, { position, roots: new Set(roots), effects: false, questions: false, handler: false, open: false, ...extra });

    for (const [alias, cap] of entriesOf(own(def, 'capabilities'))) {
      this.emit('dynamic', own(cap, 'config'), joinPointer('/capabilities', alias, 'config'), top('capabilityConfig', ['env']));
    }
    for (const [name, grant] of entriesOf(own(def, 'grants'))) {
      this.emit('expression', own(grant, 'where'), joinPointer('/grants', name, 'where'), top('grantWhere', ['input', 'env'], { grant: name }));
    }
    for (const [name, entry] of entriesOf(own(def, 'state'))) {
      const p = joinPointer('/state', name);
      this.emit('dynamic', own(entry, 'initial'), `${p}/initial`, top('stateInitial', ['env']));
      this.emit('expression', own(entry, 'derive'), `${p}/derive`, top('derive', BASE_ROOTS));
      const source = own(entry, 'source');
      this.emit('dynamic', own(source, 'with'), `${p}/source/with`, top('sourceWith', BASE_ROOTS));
      this.emit('expression', own(source, 'when'), `${p}/source/when`, top('sourceWhen', BASE_ROOTS));
    }
    for (const [name, action] of entriesOf(own(def, 'actions'))) {
      const p = joinPointer('/actions', name);
      const roots = [...BASE_ROOTS, 'input'];
      this.emit('expression', own(action, 'allow'), `${p}/allow`, top('allow', roots, { action: name }));
      asArray(own(action, 'require')).forEach((req, i) => {
        this.emit('expression', own(req, 'that'), `${p}/require/${i}/that`, top('requireThat', roots, { action: name }));
        this.emit('dynamic', own(req, 'message'), `${p}/require/${i}/message`, top('requireMessage', roots, { action: name }));
      });
      this.emit('dynamic', own(own(action, 'confirm'), 'message'), `${p}/confirm/message`, top('confirmMessage', roots, { action: name }));
      // What is said once the action has been done also sees the value it produced.
      this.emit('dynamic', own(own(action, 'done'), 'message'), `${p}/done/message`, top('doneMessage', [...roots, 'output'], { action: name }));
      this.steps(own(action, 'steps'), `${p}/steps`, top('step', roots, { action: name, effects: true }), 0);
    }
    for (const [name, rule] of entriesOf(own(def, 'rules'))) {
      const p = joinPointer('/rules', name);
      const when = own(rule, 'when');
      this.emit('expression', own(when, 'becomes'), `${p}/when/becomes`, top('becomes', BASE_ROOTS, { rule: name }));
      this.emit('path', own(when, 'changes'), `${p}/when/changes`, top('changes', BASE_ROOTS, { rule: name }), 'state');
      const roots = [...BASE_ROOTS, 'event'];
      this.emit('expression', own(rule, 'if'), `${p}/if`, top('ruleIf', roots, { rule: name }));
      this.steps(own(rule, 'do'), `${p}/do`, top('step', roots, { rule: name, effects: true }), 0);
    }
    for (const [name, flow] of entriesOf(own(def, 'flows'))) {
      const p = joinPointer('/flows', name);
      const over = own(flow, 'over');
      const collection = isObject(over);
      this.emit('path', own(over, 'collection'), `${p}/over/collection`, top('collection', BASE_ROOTS, { flow: name }), 'state');
      const roots = [...BASE_ROOTS, 'event', ...(collection ? ['item', 'index'] : [])];
      const extra: Partial<SiteContext> = { flow: name, collectionFlow: collection };
      if (collection) extra.element = { kind: 'flow', pointer: `${p}/over/collection` };
      const stepCtx = top('step', roots, { ...extra, effects: true });
      for (const [stateName, st] of entriesOf(own(flow, 'states'))) {
        const sp = joinPointer(`${p}/states`, stateName);
        this.steps(own(st, 'enter'), `${sp}/enter`, stepCtx, 0);
        this.steps(own(st, 'exit'), `${sp}/exit`, stepCtx, 0);
        const transition = (t: unknown, tp: string): void => {
          if (!isObject(t)) return;
          this.emit('expression', t['if'], `${tp}/if`, top('transitionIf', roots, extra));
          this.emit('expression', t['allow'], `${tp}/allow`, top('transitionAllow', roots, extra));
          this.steps(t['do'], `${tp}/do`, stepCtx, 0);
        };
        for (const [event, transitions] of entriesOf(own(st, 'on'))) {
          const tp = joinPointer(`${sp}/on`, event);
          if (Array.isArray(transitions)) transitions.forEach((t, i) => transition(t, `${tp}/${i}`));
          else transition(transitions, tp);
        }
        for (const [duration, t] of entriesOf(own(st, 'after'))) transition(t, joinPointer(`${sp}/after`, duration));
      }
    }
    for (const [name, part] of entriesOf(own(def, 'parts'))) {
      const p = joinPointer('/parts', name);
      for (const [key, value] of entriesOf(own(part, 'with'))) this.emit('dynamic', value, joinPointer(`${p}/with`, key), top('partWith', BASE_ROOTS, { part: name }));
      for (const [g, att] of entriesOf(own(part, 'grants'))) {
        this.emit('expression', own(att, 'where'), joinPointer(`${p}/grants`, g, 'where'), top('partGrantWhere', ['input', 'env'], { part: name, partGrant: g }));
      }
    }
    for (const [key, path] of entriesOf(own(own(def, 'exports'), 'inputs'))) {
      this.emit('path', path, joinPointer('/exports/inputs', key), top('exportInput', ['state']), 'state');
    }
    const surfaces = own(def, 'surfaces');
    const visual = own(surfaces, 'visual');
    // A main section's fields see the base roots and the names its each binds, and no view; a group's heading and condition see the base roots only.
    asArray(own(visual, 'navigation')).forEach((entry, i) => {
      const p = `/surfaces/visual/navigation/${i}`;
      if (!isNavigationGroup(entry)) {
        this.section(entry, p, top('navigationLabel', BASE_ROOTS));
        return;
      }
      this.emit('dynamic', own(entry, 'group'), `${p}/group`, top('navigationGroup', BASE_ROOTS));
      this.emit('expression', own(entry, 'when'), `${p}/when`, top('navigationWhen', BASE_ROOTS));
      asArray(own(entry, 'sections')).forEach((section, j) => {
        if (!isNavigationGroup(section)) this.section(section, `${p}/sections/${j}`, top('navigationLabel', BASE_ROOTS));
      });
    });
    for (const [viewName, view] of entriesOf(own(visual, 'views'))) {
      const p = joinPointer('/surfaces/visual/views', viewName);
      for (const [entry, decl] of entriesOf(own(view, 'state'))) {
        this.emit('dynamic', own(decl, 'initial'), joinPointer(`${p}/state`, entry, 'initial'), top('viewStateInitial', ['env', 'state', 'user', 'view'], { view: viewName }));
      }
      const roots = [...BASE_ROOTS, 'view'];
      this.emit('dynamic', own(view, 'title'), `${p}/title`, top('viewTitle', roots, { view: viewName }));
      this.node(own(view, 'body'), `${p}/body`, top('node', roots, { view: viewName }), 0);
    }
    const voice = own(surfaces, 'voice');
    this.emit('dynamic', own(voice, 'greeting'), '/surfaces/voice/greeting', top('greeting', BASE_ROOTS));
    for (const [name, intent] of entriesOf(own(voice, 'intents'))) {
      this.emit('dynamic', own(intent, 'reply'), joinPointer('/surfaces/voice/intents', name, 'reply'), top('reply', [...BASE_ROOTS, 'input', 'output'], { intent: name }));
    }
    for (const [key, value] of entriesOf(own(voice, 'announce'))) {
      this.emit('dynamic', value, joinPointer('/surfaces/voice/announce', key), top('announce', [...BASE_ROOTS, 'event'], { announce: key }));
    }
  }

  /** A main section: its `each`, whose names its other fields see, then its label, condition, input and count. */
  section(section: unknown, p: string, base: SiteContext): void {
    if (!isObject(section)) return;
    const each = section['each'];
    let inner = base;
    let bound = 0;
    if (isObject(each)) {
      this.emit('expression', each['in'], `${p}/each/in`, ctxWith(base, { position: 'navigationEach' }));
      const as = asString(each['as']);
      const indexAs = asString(each['indexAs']);
      const bind: LocalBinding[] = [];
      if (as !== undefined) bind.push(this.bindLocal({ name: as, kind: 'sectionEach', pointer: `${p}/each/as`, owner: p, source: `${p}/each/in` }));
      if (indexAs !== undefined) bind.push(this.bindLocal({ name: indexAs, kind: 'sectionEachIndex', pointer: `${p}/each/indexAs`, owner: p, source: `${p}/each/in` }));
      const change: Change = { addRoots: [...(as === undefined ? ['item'] : []), ...(indexAs === undefined ? ['index'] : [])] };
      if (as === undefined) change.element = { kind: 'sectionEach', pointer: `${p}/each/in` };
      inner = this.push(base, bind, change);
      bound = bind.length;
      this.emit('expression', each['key'], `${p}/each/key`, ctxWith(inner, { position: 'navigationEach' }));
    }
    this.emit('dynamic', section['label'], `${p}/label`, ctxWith(inner, { position: 'navigationLabel' }));
    this.emit('expression', section['when'], `${p}/when`, ctxWith(inner, { position: 'navigationWhen' }));
    this.emit('dynamic', section['with'], `${p}/with`, ctxWith(inner, { position: 'navigationWith' }));
    this.emit('dynamic', section['count'], `${p}/count`, ctxWith(inner, { position: 'navigationCount' }));
    this.pop(bound);
  }

  steps(steps: unknown, pointer: string, ctx: SiteContext, depth: number): void {
    if (!Array.isArray(steps) || depth > MAX_DEPTH) return;
    let scope = ctx;
    let bound = 0;
    steps.forEach((step, i) => {
      const binding = this.step(step, `${pointer}/${i}`, scope, depth);
      if (binding !== undefined) {
        scope = this.push(scope, [binding]);
        bound++;
      }
    });
    this.pop(bound);
  }

  /** Walks one step; returns the local name it binds for later steps. */
  step(step: unknown, p: string, ctx: SiteContext, depth: number): LocalBinding | undefined {
    if (!isObject(step) || depth > MAX_DEPTH) return undefined;
    this.v.step?.(step, p, ctx);
    const kind = stepKind(step);
    const element = (k: 'remove' | 'patch'): SiteContext => ctxWith(ctx, { addRoots: ['item', 'index'], element: { kind: k, pointer: `${p}/${k}` } });
    switch (kind) {
      case 'set':
        this.emit('path', step['set'], `${p}/set`, ctx, 'write');
        this.emit('dynamic', step['to'], `${p}/to`, ctx);
        return undefined;
      case 'append':
        this.emit('path', step['append'], `${p}/append`, ctx, 'write');
        this.emit('dynamic', step['value'], `${p}/value`, ctx);
        return undefined;
      case 'remove':
        this.emit('path', step['remove'], `${p}/remove`, ctx, 'write');
        this.emit('expression', step['where'], `${p}/where`, element('remove'));
        return undefined;
      case 'patch': {
        this.emit('path', step['patch'], `${p}/patch`, ctx, 'write');
        const inner = element('patch');
        this.emit('expression', step['where'], `${p}/where`, inner);
        this.emit('dynamic', step['with'], `${p}/with`, Object.hasOwn(step, 'where') ? inner : ctx);
        return undefined;
      }
      case 'let': {
        this.emit('dynamic', step['to'], `${p}/to`, ctx);
        const name = asString(step['let']);
        return name === undefined ? undefined : this.bindLocal({ name, kind: 'let', pointer: `${p}/let`, owner: p, source: `${p}/to` });
      }
      case 'call':
      case 'run':
      case 'code': {
        this.emit('dynamic', step['with'], `${p}/with`, ctx);
        if (kind === 'call') this.emit('dynamic', step['once'], `${p}/once`, ctx);
        const failing = ctxWith(ctx, { addRoots: ['error'] });
        this.steps(step['onError'], `${p}/onError`, failing, depth + 1);
        this.emit('dynamic', step['orElse'], `${p}/orElse`, failing);
        const as = asString(step['as']);
        return as === undefined ? undefined : this.bindLocal({ name: as, kind, pointer: `${p}/as`, owner: p });
      }
      case 'refresh':
        this.emit('path', step['refresh'], `${p}/refresh`, ctx, 'state');
        return undefined;
      case 'send':
        this.emit('dynamic', step['key'], `${p}/key`, ctx);
        this.emit('dynamic', step['with'], `${p}/with`, ctx);
        return undefined;
      case 'emit':
        this.emit('dynamic', step['with'], `${p}/with`, ctx);
        return undefined;
      case 'if':
        this.emit('expression', step['if'], `${p}/if`, ctx);
        this.steps(step['then'], `${p}/then`, ctx, depth + 1);
        this.steps(step['else'], `${p}/else`, ctx, depth + 1);
        return undefined;
      case 'each': {
        this.emit('expression', step['each'], `${p}/each`, ctx);
        const as = asString(step['as']);
        const indexAs = asString(step['indexAs']);
        const bind: LocalBinding[] = [];
        if (as !== undefined) bind.push(this.bindLocal({ name: as, kind: 'each', pointer: `${p}/as`, owner: p, source: `${p}/each` }));
        if (indexAs !== undefined) bind.push(this.bindLocal({ name: indexAs, kind: 'eachIndex', pointer: `${p}/indexAs`, owner: p, source: `${p}/each` }));
        const addRoots = [...(as === undefined ? ['item'] : []), ...(indexAs === undefined ? ['index'] : [])];
        const change: Change = { addRoots };
        // item stands for this element only when as does not name it; index is always a position.
        if (as === undefined) change.element = { kind: 'each', pointer: `${p}/each` };
        this.steps(step['do'], `${p}/do`, this.push(ctx, bind, change), depth + 1);
        this.pop(bind.length);
        return undefined;
      }
      case 'return':
        this.emit('dynamic', step['return'], `${p}/return`, ctx);
        return undefined;
      case 'fail':
        this.emit('dynamic', step['message'], `${p}/message`, ctx);
        return undefined;
      case 'navigate':
        this.emit('dynamic', step['with'], `${p}/with`, ctx);
        return undefined;
      default:
        return undefined;
    }
  }

  node(node: unknown, p: string, ctx: SiteContext, depth: number): void {
    if (!isObject(node) || depth > MAX_DEPTH) return;
    const here = ctxWith(ctx, { node: p });
    if (!Object.hasOwn(node, 'control')) {
      this.v.node?.(node, p, here);
      this.emit('expression', node['when'], `${p}/when`, here);
      return;
    }
    const each = node['each'];
    let inner = here;
    let bound = 0;
    if (isObject(each)) {
      this.emit('expression', each['in'], `${p}/each/in`, here);
      const as = asString(each['as']);
      const indexAs = asString(each['indexAs']);
      const bind: LocalBinding[] = [];
      if (as !== undefined) bind.push(this.bindLocal({ name: as, kind: 'nodeEach', pointer: `${p}/each/as`, owner: p, source: `${p}/each/in` }));
      if (indexAs !== undefined) bind.push(this.bindLocal({ name: indexAs, kind: 'nodeEachIndex', pointer: `${p}/each/indexAs`, owner: p, source: `${p}/each/in` }));
      const addRoots = [...(as === undefined ? ['item'] : []), ...(indexAs === undefined ? ['index'] : [])];
      const change: Change = { addRoots };
      if (as === undefined) change.element = { kind: 'nodeEach', pointer: `${p}/each/in` };
      inner = this.push(here, bind, change);
      bound = bind.length;
      this.emit('expression', each['key'], `${p}/each/key`, inner);
    }
    this.v.node?.(node, p, inner);
    this.emit('expression', node['when'], `${p}/when`, inner);
    for (const [prop, value] of entriesOf(node['props'])) this.emit('dynamic', value, joinPointer(`${p}/props`, prop), inner);
    for (const [prop, path] of entriesOf(node['bind'])) this.emit('path', path, joinPointer(`${p}/bind`, prop), inner, 'bind');
    const control = asString(node['control']) ?? '';
    for (const [event, handler] of entriesOf(node['on'])) {
      const hp = joinPointer(`${p}/on`, event);
      const handlerCtx = ctxWith(inner, { position: 'step', addRoots: ['event'], effects: true, handler: true, handlerEvent: { node: p, control, event } });
      if (Array.isArray(handler)) this.steps(handler, hp, handlerCtx, depth + 1);
      else this.step(handler, hp, handlerCtx, depth + 1);
    }
    asArray(node['children']).forEach((child, i) => this.node(child, `${p}/children/${i}`, inner, depth + 1));
    const match = controlContract(this.linked, control);
    for (const [slot, template] of entriesOf(node['slots'])) {
      const sp = joinPointer(`${p}/slots`, slot);
      const declared = own(own(match?.contract.interface, 'slots'), slot);
      const vars = entriesOf(own(declared, 'scope')).map(([name, type]): LocalBinding => ({ name, kind: 'slot', pointer: sp, owner: p, slot: { control, slot, type } }));
      const slotCtx = this.push(inner, vars, { open: inner.open || !isObject(declared) });
      this.node(template, sp, slotCtx, depth + 1);
      this.pop(vars.length);
    }
    this.node(node['fallback'], `${p}/fallback`, inner, depth + 1);
    this.pop(bound);
  }
}

/** Walks a linked definition, calling the visitor for every site, step and node. */
export function walkDefinition(linked: Linked, visitor: SiteVisitor): void {
  new Walker(linked, visitor).run();
}

/**
 * Every expression, dynamic value and path in a linked definition, with the
 * root names and local names legal there, where each local name was bound,
 * and which functions limited by position may be called. Never throws.
 */
export function expressionSites(linked: Linked): ExpressionSite[] {
  const out: ExpressionSite[] = [];
  try {
    walkDefinition(linked, { site: (s) => out.push(s) });
  } catch {
    // The walk only reads; a failure means a malformed input, and what was found so far is returned.
  }
  return out;
}
