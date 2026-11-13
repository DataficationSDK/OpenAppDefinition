/**
 * A walk over every expression, dynamic value and path in a definition, with
 * the scope that applies at each position (core section 3.4): which root
 * names are present, which local names are bound, and whether effectful
 * functions may be called. The checker and hosts share it.
 */
import { controlContract } from './link.ts';
import type { Linked } from './link.ts';
import { stepKind } from './model.ts';
import { joinPointer } from './pointer.ts';
import { asArray, asString, entriesOf, isObject, own } from './util.ts';
import type { Obj } from './util.ts';

export interface ExpressionSite {
  /** JSON Pointer of the value in the definition. */
  pointer: string;
  /** `expression`: written without `=`; `dynamic`: a dynamic value; `path`: a writable location. */
  kind: 'expression' | 'dynamic' | 'path';
  value: unknown;
  /**
   * Root names present at this position. For a path, the names its first
   * segment may take.
   */
  roots: string[];
  /** Local names in scope: names bound by `as`, and slot scope variables. */
  locals: string[];
  /** Whether `random()` and `uuid()` may be called here. */
  effects: boolean;
}

/** Every root name an expression can read (core section 3.4). */
export const ROOT_NAMES: readonly string[] = ['env', 'state', 'sources', 'capabilities', 'flows', 'parts', 'user', 'input', 'event', 'view', 'item', 'index', 'error'];

/** Roots present wherever `state` is. */
export const BASE_ROOTS: readonly string[] = ['env', 'state', 'sources', 'capabilities', 'flows', 'parts', 'user'];

/** What a position knows beyond its roots, for the checks that use it. */
export interface SiteContext {
  roots: ReadonlySet<string>;
  locals: readonly string[];
  effects: boolean;
  /** The action whose body or guard this is. */
  action?: string;
  /** The rule whose trigger, guard or body this is. */
  rule?: string;
  /** The flow, and whether it is a collection flow, for transitions and state steps. */
  flow?: string;
  collectionFlow?: boolean;
  /** The view this node or handler belongs to. */
  view?: string;
  /** The grant request whose `where` this is (in this definition). */
  grant?: string;
  /** True inside a visual event handler. */
  handler: boolean;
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
  /** A local name bound by `as` (on a step or a node's `each`). */
  local?(name: string, pointer: string): void;
}

function ctxWith(base: SiteContext, change: Partial<SiteContext> & { addRoots?: string[]; addLocals?: string[] }): SiteContext {
  const { addRoots, addLocals, ...rest } = change;
  const next: SiteContext = { ...base, ...rest };
  if (addRoots !== undefined) next.roots = new Set([...base.roots, ...addRoots]);
  if (addLocals !== undefined) next.locals = [...next.locals, ...addLocals.filter((l) => !next.locals.includes(l))];
  return next;
}

const MAX_DEPTH = 200;

class Walker {
  private readonly linked: Linked;
  private readonly v: SiteVisitor;

  constructor(linked: Linked, visitor: SiteVisitor) {
    this.linked = linked;
    this.v = visitor;
  }

  private emit(kind: ExpressionSite['kind'], value: unknown, pointer: string, ctx: SiteContext): void {
    if (value === undefined) return;
    if (kind !== 'dynamic' && typeof value !== 'string') return;
    let roots = [...ctx.roots];
    if (kind === 'path') roots = ctx.collectionFlow === true ? ['state', 'item'] : ['state'];
    this.v.site?.({ pointer, kind, value, roots, locals: [...ctx.locals], effects: kind === 'path' ? false : ctx.effects }, ctx);
  }

  run(): void {
    const def = this.linked.definition;
    const top = (roots: readonly string[], extra: Partial<SiteContext> = {}): SiteContext => ({
      roots: new Set(roots),
      locals: [],
      effects: false,
      handler: false,
      open: false,
      ...extra,
    });

    for (const [alias, cap] of entriesOf(own(def, 'capabilities'))) {
      this.emit('dynamic', own(cap, 'config'), joinPointer('/capabilities', alias, 'config'), top(['env']));
    }
    for (const [name, grant] of entriesOf(own(def, 'grants'))) {
      this.emit('expression', own(grant, 'where'), joinPointer('/grants', name, 'where'), top(['input', 'env'], { grant: name }));
    }
    for (const [name, entry] of entriesOf(own(def, 'state'))) {
      const p = joinPointer('/state', name);
      this.emit('dynamic', own(entry, 'initial'), `${p}/initial`, top(['env']));
      this.emit('expression', own(entry, 'derive'), `${p}/derive`, top(BASE_ROOTS));
      this.emit('dynamic', own(own(entry, 'source'), 'with'), `${p}/source/with`, top(BASE_ROOTS));
    }
    for (const [name, action] of entriesOf(own(def, 'actions'))) {
      const p = joinPointer('/actions', name);
      const ctx = top([...BASE_ROOTS, 'input'], { action: name });
      this.emit('expression', own(action, 'allow'), `${p}/allow`, ctx);
      this.steps(own(action, 'steps'), `${p}/steps`, ctxWith(ctx, { effects: true }), 0);
    }
    for (const [name, rule] of entriesOf(own(def, 'rules'))) {
      const p = joinPointer('/rules', name);
      const ctx = top(BASE_ROOTS, { rule: name });
      const when = own(rule, 'when');
      this.emit('expression', own(when, 'becomes'), `${p}/when/becomes`, ctx);
      this.emit('path', own(when, 'changes'), `${p}/when/changes`, ctx);
      const withEvent = ctxWith(ctx, { addRoots: ['event'] });
      this.emit('expression', own(rule, 'if'), `${p}/if`, withEvent);
      this.steps(own(rule, 'do'), `${p}/do`, ctxWith(withEvent, { effects: true }), 0);
    }
    for (const [name, flow] of entriesOf(own(def, 'flows'))) {
      const p = joinPointer('/flows', name);
      const over = own(flow, 'over');
      const collection = isObject(over);
      this.emit('path', own(over, 'collection'), `${p}/over/collection`, top(BASE_ROOTS));
      const ctx = top([...BASE_ROOTS, 'event', ...(collection ? ['item', 'index'] : [])], { flow: name, collectionFlow: collection });
      for (const [stateName, st] of entriesOf(own(flow, 'states'))) {
        const sp = joinPointer(`${p}/states`, stateName);
        const stepCtx = ctxWith(ctx, { effects: true });
        this.steps(own(st, 'enter'), `${sp}/enter`, stepCtx, 0);
        this.steps(own(st, 'exit'), `${sp}/exit`, stepCtx, 0);
        for (const [event, transitions] of entriesOf(own(st, 'on'))) {
          const tp = joinPointer(`${sp}/on`, event);
          if (Array.isArray(transitions)) transitions.forEach((t, i) => this.transition(t, `${tp}/${i}`, ctx));
          else this.transition(transitions, tp, ctx);
        }
        for (const [duration, t] of entriesOf(own(st, 'after'))) this.transition(t, joinPointer(`${sp}/after`, duration), ctx);
      }
    }
    for (const [name, part] of entriesOf(own(def, 'parts'))) {
      const p = joinPointer('/parts', name);
      for (const [key, value] of entriesOf(own(part, 'with'))) this.emit('dynamic', value, joinPointer(`${p}/with`, key), top(BASE_ROOTS));
      for (const [g, att] of entriesOf(own(part, 'grants'))) {
        this.emit('expression', own(att, 'where'), joinPointer(`${p}/grants`, g, 'where'), top(['input', 'env'], { open: true }));
      }
    }
    for (const [key, path] of entriesOf(own(own(def, 'exports'), 'inputs'))) {
      this.emit('path', path, joinPointer('/exports/inputs', key), top(['state']));
    }
    const surfaces = own(def, 'surfaces');
    const visual = own(surfaces, 'visual');
    for (const [viewName, view] of entriesOf(own(visual, 'views'))) {
      const p = joinPointer('/surfaces/visual/views', viewName);
      const ctx = top([...BASE_ROOTS, 'view'], { view: viewName });
      this.emit('dynamic', own(view, 'title'), `${p}/title`, ctx);
      this.node(own(view, 'body'), `${p}/body`, ctx, 0);
    }
    const voice = own(surfaces, 'voice');
    this.emit('dynamic', own(voice, 'greeting'), '/surfaces/voice/greeting', top(BASE_ROOTS));
    for (const [name, intent] of entriesOf(own(voice, 'intents'))) {
      this.emit('dynamic', own(intent, 'reply'), joinPointer('/surfaces/voice/intents', name, 'reply'), top(BASE_ROOTS));
    }
  }

  private transition(t: unknown, pointer: string, ctx: SiteContext): void {
    if (!isObject(t)) return;
    this.emit('expression', t['if'], `${pointer}/if`, ctx);
    this.emit('expression', t['allow'], `${pointer}/allow`, ctx);
    this.steps(t['do'], `${pointer}/do`, ctxWith(ctx, { effects: true }), 0);
  }

  steps(steps: unknown, pointer: string, ctx: SiteContext, depth: number): void {
    if (!Array.isArray(steps) || depth > MAX_DEPTH) return;
    let locals = [...ctx.locals];
    steps.forEach((step, i) => {
      const p = `${pointer}/${i}`;
      const c = ctxWith(ctx, { locals });
      const bound = this.step(step, p, c, depth);
      if (bound !== undefined && !locals.includes(bound)) locals = [...locals, bound];
    });
  }

  /** Walks one step; returns the local name it binds for later steps. */
  private step(step: unknown, p: string, ctx: SiteContext, depth: number): string | undefined {
    if (!isObject(step)) return undefined;
    this.v.step?.(step, p, ctx);
    const kind = stepKind(step);
    switch (kind) {
      case 'set':
        this.emit('path', step['set'], `${p}/set`, ctx);
        this.emit('dynamic', step['to'], `${p}/to`, ctx);
        return undefined;
      case 'append':
        this.emit('path', step['append'], `${p}/append`, ctx);
        this.emit('dynamic', step['value'], `${p}/value`, ctx);
        return undefined;
      case 'remove':
        this.emit('path', step['remove'], `${p}/remove`, ctx);
        this.emit('expression', step['where'], `${p}/where`, ctxWith(ctx, { addRoots: ['item', 'index'] }));
        return undefined;
      case 'patch':
        this.emit('path', step['patch'], `${p}/patch`, ctx);
        this.emit('expression', step['where'], `${p}/where`, ctxWith(ctx, { addRoots: ['item', 'index'] }));
        this.emit('dynamic', step['with'], `${p}/with`, ctx);
        return undefined;
      case 'call':
      case 'run':
      case 'code': {
        this.emit('dynamic', step['with'], `${p}/with`, ctx);
        this.steps(step['onError'], `${p}/onError`, ctxWith(ctx, { addRoots: ['error'] }), depth + 1);
        const as = asString(step['as']);
        if (as !== undefined) this.v.local?.(as, `${p}/as`);
        return as;
      }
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
        if (as !== undefined) this.v.local?.(as, `${p}/as`);
        const inner = as === undefined ? ctxWith(ctx, { addRoots: ['item', 'index'] }) : ctxWith(ctx, { addRoots: ['index'], addLocals: [as] });
        this.steps(step['do'], `${p}/do`, inner, depth + 1);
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
    if (!Object.hasOwn(node, 'control')) {
      this.v.node?.(node, p, ctx);
      this.emit('expression', node['when'], `${p}/when`, ctx);
      return;
    }
    const each = node['each'];
    let inner = ctx;
    if (isObject(each)) {
      this.emit('expression', each['in'], `${p}/each/in`, ctx);
      const as = asString(each['as']);
      if (as !== undefined) this.v.local?.(as, `${p}/each/as`);
      inner = as === undefined ? ctxWith(ctx, { addRoots: ['item', 'index'] }) : ctxWith(ctx, { addRoots: ['index'], addLocals: [as] });
      this.emit('expression', each['key'], `${p}/each/key`, inner);
    }
    this.v.node?.(node, p, inner);
    this.emit('expression', node['when'], `${p}/when`, inner);
    for (const [prop, value] of entriesOf(node['props'])) this.emit('dynamic', value, joinPointer(`${p}/props`, prop), inner);
    for (const [prop, path] of entriesOf(node['bind'])) this.emit('path', path, joinPointer(`${p}/bind`, prop), inner);
    const handlerCtx = ctxWith(inner, { addRoots: ['event'], effects: true, handler: true });
    for (const [event, handler] of entriesOf(node['on'])) {
      const hp = joinPointer(`${p}/on`, event);
      if (Array.isArray(handler)) this.steps(handler, hp, handlerCtx, depth + 1);
      else this.step(handler, hp, handlerCtx, depth + 1);
    }
    asArray(node['children']).forEach((child, i) => this.node(child, `${p}/children/${i}`, inner, depth + 1));
    const match = controlContract(this.linked, asString(node['control']) ?? '');
    for (const [slot, template] of entriesOf(node['slots'])) {
      const declared = own(own(match?.contract.interface, 'slots'), slot);
      const vars = isObject(declared) ? Object.keys(asObject(declared['scope'])) : [];
      const slotCtx = ctxWith(inner, { addLocals: vars, open: inner.open || !isObject(declared) });
      this.node(template, joinPointer(`${p}/slots`, slot), slotCtx, depth + 1);
    }
    this.node(node['fallback'], `${p}/fallback`, inner, depth + 1);
  }
}

function asObject(value: unknown): Obj {
  return isObject(value) ? value : {};
}

/** Walks a linked definition, calling the visitor for every site, step and node. */
export function walkDefinition(linked: Linked, visitor: SiteVisitor): void {
  new Walker(linked, visitor).run();
}

/**
 * Every expression, dynamic value and path in a linked definition, with the
 * root names and locals legal there and whether effectful functions are
 * allowed. Never throws.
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
