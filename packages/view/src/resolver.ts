/**
 * Resolution: turns one visit of a view of a running app into a tree of
 * plain JSON nodes. Conditions, repetition, slot templates, bindings,
 * variants, fallbacks, remote addresses and outputs are all decided here; a
 * painter only draws the result.
 *
 * Alongside the tree the resolver keeps a record per node, which never
 * leaves the host: the app the node belongs to, the definition pointers of
 * its handlers and bindings, the locals of its instance and the view state
 * it reads. Requests from a painter are checked against these records, so a
 * painter names a node by key and never supplies a pointer, a path or a
 * local.
 */
import { ValidationMemo, catalogTypeContext, controlContract, isRequiredField, joinPointer, parsePointer } from '@openappdefinition/core';
import type { Catalog, ContractMatch, ControlContract, FieldMap, PropField, TypeContext, TypeRef } from '@openappdefinition/core';
import type { App, EvalResult, EvalScope, ShownLanguage, WriteContext } from '@openappdefinition/runtime';
import { CORE_CATALOG_ID, joinMoveGroups } from './core-models.ts';
import type { MoveCandidate } from './core-models.ts';
import type { DesignContext } from './design.ts';
import { typeProblem } from './fields.ts';
import { define, entries, isKept, isObject, jsonEqual, own, stableText, toJson, toJsonShared } from './json.ts';
import type { ControlModel, FormInput, ModelNode, PanelInfo, Prepared, TokenRef } from './model.ts';
import { SLOT_ONCE, filledOnce } from './slots.ts';
import { ViewStateHolder } from './stack.ts';
import { knownTexts } from './texts.ts';
import type { StackEntry } from './stack.ts';
import type { SupportDecider } from './support.ts';
import type { BlockedAddress, HostDiagnostic, Json, NodeError, Replacement, SessionLimits, ShownView, ViewNode, ViewProblem } from './types.ts';

/** What the presenter keeps about one node of the current surface. Never sent to a painter. */
export interface NodeRecord {
  key: string;
  app: App;
  part: string[];
  /** The visit the node belongs to. */
  entry: StackEntry;
  /** The view state the node reads and its handlers and bindings write. */
  holder: ViewStateHolder;
  /** Pointer of the definition node drawn; the base of its `on` and `bind` pointers. */
  pointer: string;
  control: string | null;
  match?: ContractMatch<ControlContract>;
  model?: ControlModel;
  typeCtx?: TypeContext;
  locals: Record<string, Json>;
  props: Record<string, Json>;
  writable: Record<string, 'bound' | 'local'>;
  /** Props the definition gives the node, as a value, an expression or a binding. */
  given: string[];
  /** Pointer of each `bind` entry, by prop or output name. */
  binds: Record<string, string>;
  /** The value each local prop was seeded from, as stable text. */
  seeds: Record<string, string>;
  events: Set<string>;
  /** Pointer of the handler of each event that has one. */
  handlers: Map<string, string>;
  hidden: boolean;
  disabled: boolean;
  /** Keys of the open dialogs the node is inside. */
  within: string[];
  /** True while an open dialog elsewhere in the view makes the node unavailable. */
  inert: boolean;
  memory: Record<string, Json>;
  data: unknown;
  display: Json;
  /** Views of the root app a link in this node may open; empty inside part views. */
  views: string[];
}

export interface OutputWrite {
  app: App;
  key: string;
  pointer: string;
  value: Json;
  locals: Record<string, Json>;
  holder: ViewStateHolder;
}

export interface ResolveInput {
  app: App;
  entry: StackEntry;
  /** The visit's place on the stack, `0` at the bottom. */
  position: number;
  design: DesignContext;
  models: ReadonlyMap<string, ControlModel>;
  support: SupportDecider;
  limits: Required<SessionLimits>;
  evaluator: Evaluator;
  /**
   * Nodes resolved and units of work spent so far across every shown view; shared so that `maxNodes`
   * and `maxWork` bound them together. The evaluator charges each evaluation to `work` itself.
   */
  budget: { nodes: number; work: number };
  /** `env.currency` of the session. */
  currency: string | null;
  /** Handler failures to show, by node key. */
  errors: ReadonlyMap<string, NodeError>;
}

export interface ResolveOutput {
  view: ShownView;
  diagnostics: HostDiagnostic[];
  records: Map<string, NodeRecord>;
  writes: OutputWrite[];
  /** Remote addresses each node used in this resolve, for pruning egress decisions. */
  used: Map<string, Set<string>>;
  /** Keys of the part nodes resolved, for pruning their view state. */
  partKeys: Set<string>;
}

const COMMON_PROPS = new Set(['variant', 'hidden', 'disabled']);
const MAX_DIAGNOSTICS = 200;
const MAX_EGRESS_PER_RESOLVE = 256;
const MAX_KEY_TEXT = 200;
const CORE_DIALOG = `${CORE_CATALOG_ID}:dialog`;
const CORE_LIST = `${CORE_CATALOG_ID}:list`;

/**
 * A text from the definition or from state inside a diagnostic or a note of
 * the presenter's own: cut to `max` characters, then written as a JSON
 * string, so that nothing in it reads as the presenter's words.
 */
function quoted(v: unknown, max = 64): string {
  const t = typeof v === 'string' ? v : String(v);
  return JSON.stringify(t.length > max ? `${t.slice(0, max)}...` : t);
}
const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export type Evaluated = { ok: true; value: Json } | { ok: false; error: { code: string; message: string } };

const MAX_ERROR_TEXT = 300;

/** The kinds of failure of an evaluation (`EVAL_SUBCODES` of the expression language): words that name no value. */
const EVAL_FAILURES = new Set(['missing', 'type', 'divideByZero', 'budget', 'unknownFunction', 'unknownIdentifier', 'arity', 'effect', 'range']);

/**
 * Why an expression could not be evaluated, in the presenter's own words for
 * a diagnostic a painter is shown: the kind of the failure and nothing of
 * the runtime's message, which may name a value. Empty when the kind is not
 * known.
 */
function failedWhy(r: { ok: boolean; error?: { code: string; message: string } }): string {
  if (r.ok || r.error === undefined) return '';
  if (r.error.code === 'expression.syntax') return ' (a syntax error)';
  if (r.error.code !== 'expression.error') return '';
  if (r.error.message.startsWith('budget: evaluation exceeded its cost budget')) return ', as it needed more than the budget of cost units one expression may use';
  const kind = /^([A-Za-z]+): /.exec(r.error.message)?.[1];
  return kind !== undefined && EVAL_FAILURES.has(kind) ? ` (${kind})` : '';
}

/** The runtime's error for a failed expression, bounded in length for a diagnostic. */
export function errorText(r: { ok: boolean; error?: { code: string; message: string } }): string {
  if (r.ok || r.error === undefined) return '';
  const text = `${r.error.code}: ${r.error.message}`;
  return text.length > MAX_ERROR_TEXT ? `${text.slice(0, MAX_ERROR_TEXT)}...` : text;
}

/**
 * Evaluates definition values through the app's own evaluator, telling a
 * failure apart from a value that is `null`. Only definition content is
 * ever evaluated, never anything a painter sent.
 */
export class Evaluator {
  /** Where each evaluation is charged while a resolve runs. */
  meter: { work: number } | null = null;

  private run(app: App, value: unknown, scope: EvalScope, previous?: Json): Evaluated {
    if (this.meter !== null) this.meter.work++;
    let r: EvalResult;
    try {
      r = app.tryEvaluate(value, scope);
    } catch (e) {
      return { ok: false, error: { code: 'expression.error', message: e instanceof Error ? e.message : String(e) } };
    }
    if (!isObject(r) || r.ok !== true) {
      const error = isObject(r) && isObject(r.error) ? r.error : undefined;
      return { ok: false, error: { code: String(error?.code ?? 'expression.error'), message: String(error?.message ?? 'the value could not be evaluated') } };
    }
    return { ok: true, value: toJsonShared(r.value, previous) };
  }

  /** A dynamic value found at `owner[name]`. */
  value(app: App, owner: object, name: string, scope: EvalScope): Evaluated {
    return this.run(app, (owner as Record<string, unknown>)[name], scope);
  }

  /** An always-expression found at `owner[name]`. */
  expression(app: App, owner: object, name: string, scope: EvalScope): Evaluated {
    const source = (owner as Record<string, unknown>)[name];
    if (typeof source !== 'string') return { ok: false, error: { code: 'expression.syntax', message: 'the expression is not text' } };
    return this.run(app, `=${source}`, scope);
  }

  /** The whole props object of a node at once; fails when any prop fails. Parts the same as in `previous`, the props it gave before, are given again. */
  props(app: App, node: object, scope: EvalScope, previous?: Json): Record<string, Json> | undefined {
    const props = own(node, 'props');
    if (!isObject(props)) return {};
    const r = this.run(app, props, scope, previous);
    return r.ok && isObject(r.value) ? (r.value as Record<string, Json>) : undefined;
  }

  /** The value a binding shows, through its path's selectors. */
  binding(app: App, pointer: string, ctx: WriteContext): Evaluated {
    if (this.meter !== null) this.meter.work++;
    let r: EvalResult;
    try {
      r = app.readBinding(pointer, ctx);
    } catch (e) {
      return { ok: false, error: { code: 'expression.error', message: e instanceof Error ? e.message : String(e) } };
    }
    if (!isObject(r) || r.ok !== true) {
      const error = isObject(r) && isObject(r.error) ? r.error : undefined;
      return { ok: false, error: { code: String(error?.code ?? 'expression.error'), message: String(error?.message ?? 'the binding could not be read') } };
    }
    return { ok: true, value: toJsonShared(r.value) };
  }
}

/** The context a binding of a node is read and written in: never a path, only data for its selectors. */
export function bindingContext(holder: ViewStateHolder, locals: Record<string, Json>): WriteContext {
  return { surface: 'visual', locals, view: holder.inputs, viewState: holder.state };
}

/**
 * Whether a binding path names a place a binding may write: a view state
 * entry, or a stored entry that is neither `shared`, derived nor sourced. A
 * binding never writes `shared` state; the runtime refuses it too.
 */
export function writableTarget(app: App, holder: ViewStateHolder, path: string): boolean {
  const [root, name] = path.split(/[.[]/, 2);
  if (name === undefined || !IDENT.test(name)) return false;
  if (root === 'view') return holder.names.has(name);
  if (root !== 'state') return false;
  const entry = own(own(app.definition, 'state'), name);
  if (!isObject(entry)) return false;
  return entry['scope'] !== 'shared' && !Object.hasOwn(entry, 'derive') && !Object.hasOwn(entry, 'source');
}

/**
 * The type checks props that cannot change have passed (parts of the app's
 * state the same at every resolve, kept by `toJsonShared`), so that each is
 * made once.
 */
const checked = new ValidationMemo(isKept);

/** Each catalog's type context, made once while the catalog's types are the same object, so a check a part passed in it is known again at the next resolve. */
const catalogContexts = new WeakMap<Catalog, { types: unknown; context: TypeContext }>();

function catalogContext(catalog: Catalog): TypeContext {
  const types = own(catalog, 'types');
  const found = catalogContexts.get(catalog);
  if (found !== undefined && found.types === types) return found.context;
  const context = catalogTypeContext(catalog);
  catalogContexts.set(catalog, { types, context });
  return context;
}

interface Instance {
  def: Record<string, unknown>;
  pointer: string;
  key: string;
  locals: Record<string, Json>;
  replaced?: Replacement;
}

interface Ctx {
  app: App;
  part: string[];
  holder: ViewStateHolder;
  /** `view` as expressions read it: inputs and view state. */
  view: Record<string, Json>;
  disabled: boolean;
  /** Inside a node whose `hidden` is true: not drawn, no events, loads nothing, counts toward no form. */
  hidden: boolean;
  /**
   * Inside a tab panel that is not selected or a dialog that is not open: present, so what is held for it
   * is kept and its inputs count toward the enclosing form, but not drawn, taking no events and loading nothing.
   */
  concealed: boolean;
  form: FormInput[] | null;
  views: string[];
  depth: number;
  /** What the ids of nodes in this context start with: empty in the app's own views, the part path and a dot inside an embedded part view. */
  idPrefix: string;
  /** Keys of the open dialogs enclosing this context. */
  dialogs: string[];
}

/** The props a painter may write: every writable prop but those only the control's own events change. */
function painterWritable(writable: Record<string, 'bound' | 'local'>, model: ControlModel | undefined): Record<string, 'bound' | 'local'> {
  const only = Array.isArray(model?.eventOnly) ? model.eventOnly : [];
  if (only.length === 0) return writable;
  const out: Record<string, 'bound' | 'local'> = {};
  for (const [k, v] of Object.entries(writable)) if (!only.includes(k)) out[k] = v;
  return out;
}

/** Defaults of a view's input field map. */
export function inputDefaults(fields: unknown): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const [name, f] of entries(fields)) if (isObject(f) && Object.hasOwn(f, 'default')) define(out, name, toJson(f['default']));
  return out;
}

function getAt(value: Json, path: string): Json | undefined {
  const tokens = parsePointer(path);
  if (tokens === undefined) return undefined;
  let cur: Json | undefined = value;
  for (const t of tokens) {
    if (Array.isArray(cur)) cur = /^\d+$/.test(t) ? cur[Number(t)] : undefined;
    else if (isObject(cur)) cur = Object.hasOwn(cur, t) ? (cur as Record<string, Json>)[t] : undefined;
    else return undefined;
  }
  return cur;
}

/**
 * Sets the value at `path` inside `props[prop]`, when that place is there.
 * An array or object on the way that is frozen (a part shared with earlier
 * trees) is replaced by a copy of its own first, so only this tree changes.
 */
function setAt(props: Record<string, Json>, prop: string, path: string, next: Json): void {
  const tokens = parsePointer(path);
  if (tokens === undefined || tokens.length === 0) return;
  const chain: (Json | undefined)[] = [props[prop]];
  for (let i = 0; i < tokens.length - 1; i++) chain.push(getAt(chain[i] ?? null, `/${tokens[i]!.replace(/~/g, '~0').replace(/\//g, '~1')}`));
  const last = tokens[tokens.length - 1]!;
  const cur = chain[chain.length - 1];
  if (!(Array.isArray(cur) && /^\d+$/.test(last) && Number(last) < cur.length) && !(isObject(cur) && Object.hasOwn(cur, last))) return;
  let parent: Json[] | Record<string, Json> = props;
  let key = prop;
  for (let i = 0; i < chain.length; i++) {
    let c = chain[i] as Json[] | Record<string, Json>;
    if (Object.isFrozen(c)) {
      c = Array.isArray(c) ? [...c] : copyMembers(c);
      if (Array.isArray(parent)) parent[Number(key)] = c;
      else define(parent, key, c);
    }
    parent = c;
    key = i < tokens.length ? tokens[i]! : last;
  }
  if (Array.isArray(parent)) parent[Number(last)] = next;
  else define(parent, last, next);
}

/** A copy of an object's own members, one level deep. */
function copyMembers(value: Record<string, Json>): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const k of Object.keys(value)) define(out, k, value[k]!);
  return out;
}

/** The role to present: the contract's, or an alternate one the props make correct. */
function presentedRole(control: string, contract: ControlContract, props: Record<string, Json>, prepared: string | undefined): string {
  const role = String(contract.accessibility?.role ?? 'generic');
  const alternates = Array.isArray(contract.accessibility?.alternateRoles) ? contract.accessibility.alternateRoles : [];
  const pick = (r: string): string => (alternates.includes(r) ? r : role);
  if (prepared !== undefined) return pick(prepared);
  if (control === `${CORE_CATALOG_ID}:image` && props['alt'] === '') return pick('none');
  if (control === `${CORE_CATALOG_ID}:icon` && (typeof props['label'] !== 'string' || props['label'] === '')) return pick('none');
  if (control === `${CORE_CATALOG_ID}:alert` && (props['tone'] === 'warning' || props['tone'] === 'danger')) return pick('alert');
  return role;
}

class Run {
  private readonly in: ResolveInput;
  private readonly diags: HostDiagnostic[] = [];
  private readonly seen = new Set<string>();
  readonly records = new Map<string, NodeRecord>();
  readonly writes: OutputWrite[] = [];
  readonly used = new Map<string, Set<string>>();
  readonly partKeys = new Set<string>();
  /** Open dialogs in document order: the last one is the one the person deals with. */
  private readonly openDialogs: string[] = [];
  private egressCalls = 0;
  private readonly typeContexts = new Map<Catalog, TypeContext>();
  /** Lists that handle move and name a move group or are reorderable, in the order of the view. */
  private readonly movers: MoveCandidate[] = [];
  /** The language each app of the resolve is shown in. */
  private readonly languages = new Map<App, ShownLanguage>();

  constructor(input: ResolveInput) {
    this.in = input;
  }

  /** The language an app (the root or a part) is shown in; none for an app that cannot say. */
  private language(app: App): ShownLanguage {
    let l = this.languages.get(app);
    if (l === undefined) {
      l = shownLanguage(app);
      this.languages.set(app, l);
    }
    return l;
  }

  diag(d: HostDiagnostic): void {
    if (this.diags.length >= MAX_DIAGNOSTICS) return;
    const id = `${d.code}|${d.key ?? ''}|${d.pointer ?? ''}|${d.message}`;
    if (this.seen.has(id)) return;
    this.seen.add(id);
    this.diags.push(d);
  }

  private at(inst: { key: string; pointer: string }, ctx: Ctx, code: string, message: string, detail?: string): void {
    this.diag({ code, message, key: inst.key, pointer: inst.pointer, ...(ctx.part.length > 0 ? { part: [...ctx.part] } : {}), ...(detail === undefined ? {} : { detail }) });
  }

  /**
   * Whether the resolve has spent its work budget. Once it has, nothing more is expanded or resolved,
   * and the surface says so once.
   */
  private exhausted(): boolean {
    if (this.in.budget.work < this.in.limits.maxWork) return false;
    this.diag({ code: 'view.limit', message: 'the views shown need more work than one update may do; the rest is left out' });
    return true;
  }

  private scope(ctx: Ctx, locals: Record<string, Json>): EvalScope {
    return { locals, view: ctx.view, surface: 'visual' };
  }

  run(): ResolveOutput {
    const app = this.in.app;
    const entry = this.in.entry;
    const visual = own(own(app.definition, 'surfaces'), 'visual');
    const views = own(visual, 'views');
    const viewDef = own(views, entry.view);
    const shown: ShownView = { visit: entry.visit, position: this.in.position, view: entry.view, title: null, root: null, modal: null };
    if (!isObject(viewDef)) {
      this.diag({ code: 'view.missing', message: `the app has no view ${quoted(entry.view)}` });
      return this.output(shown);
    }
    const ctx: Ctx = {
      app,
      part: [],
      holder: entry.holder,
      view: entry.holder.merged(),
      disabled: false,
      hidden: false,
      concealed: false,
      form: null,
      views: Object.keys(isObject(views) ? views : {}),
      depth: 0,
      idPrefix: '',
      dialogs: [],
    };
    if (Object.hasOwn(viewDef, 'title')) {
      const t = this.in.evaluator.value(app, viewDef, 'title', this.scope(ctx, {}));
      if (!t.ok) this.diag({ code: 'view.expression', message: `the view title could not be evaluated${failedWhy(t)}`, pointer: joinPointer('/surfaces/visual/views', entry.view, 'title'), detail: errorText(t) });
      else if (typeof t.value === 'string') shown.title = t.value;
      else if (typeof t.value === 'number' || typeof t.value === 'boolean') shown.title = String(t.value);
      // The direction of the title's language, when the definition writes it so that its language is known.
      if (shown.title !== null && this.language(app).language !== null) {
        const d = app.textDirection(viewDef['title']);
        if (d !== null) shown.titleDirection = d;
      }
    }
    const body = joinPointer('/surfaces/visual/views', entry.view, 'body');
    const nodes = this.resolveAll(own(viewDef, 'body'), body, `${entry.visit}:${body}`, {}, ctx);
    if (nodes.length > 1) this.diag({ code: 'view.each', message: 'the view body repeats; only its first instance is shown', pointer: body });
    shown.root = nodes[0] ?? null;
    // While a dialog is open the rest of its view is unavailable: only the dialog and what is inside it take requests.
    const modal = this.openDialogs[this.openDialogs.length - 1];
    if (modal !== undefined) {
      shown.modal = modal;
      for (const rec of this.records.values()) rec.inert = rec.key !== modal && !rec.within.includes(modal);
    }
    // Lists that share a move group take items from each other within one visit of the view, or one embedded part view.
    const scopes = new Map<object, string>();
    joinMoveGroups(this.movers, (scope) => {
      if (!scopes.has(scope)) scopes.set(scope, `${entry.visit}/${scopes.size}`);
      return scopes.get(scope)!;
    });
    return this.output(shown);
  }

  private output(view: ShownView): ResolveOutput {
    return { view, diagnostics: this.diags, records: this.records, writes: this.writes, used: this.used, partKeys: this.partKeys };
  }

  // Instances

  private test(ctx: Ctx, inst: { key: string; pointer: string; def: Record<string, unknown>; locals: Record<string, Json> }): boolean {
    if (!Object.hasOwn(inst.def, 'when')) return true;
    const r = this.in.evaluator.expression(ctx.app, inst.def, 'when', this.scope(ctx, inst.locals));
    if (!r.ok) {
      this.at(inst, ctx, 'view.expression', `the node's when could not be evaluated${failedWhy(r)}; the node is left out`, errorText(r));
      return false;
    }
    if (typeof r.value !== 'boolean') this.at(inst, ctx, 'view.expression', 'the node\'s when is not a boolean; the node is left out');
    return r.value === true;
  }

  private expand(def: unknown, pointer: string, keyBase: string, locals: Record<string, Json>, ctx: Ctx): Instance[] {
    if (!isObject(def) || this.exhausted()) return [];
    const each = own(def, 'each');
    if (!isObject(each) || Object.hasOwn(def, 'part')) {
      const inst = { def, pointer, key: keyBase, locals };
      return this.test(ctx, inst) ? [inst] : [];
    }
    const where = { key: keyBase, pointer };
    const listed = this.in.evaluator.expression(ctx.app, each, 'in', this.scope(ctx, locals));
    if (!listed.ok || !Array.isArray(listed.value)) {
      this.at(where, ctx, 'view.each', listed.ok ? 'each.in is not a list; nothing is repeated' : 'each.in could not be evaluated; nothing is repeated', listed.ok ? undefined : errorText(listed));
      return [];
    }
    const as = typeof each['as'] === 'string' ? each['as'] : 'item';
    const indexAs = typeof each['indexAs'] === 'string' ? each['indexAs'] : 'index';
    const hasKey = typeof each['key'] === 'string';
    const max = this.in.limits.maxInstances;
    if (listed.value.length > max) this.at(where, ctx, 'view.limit', `each produced ${listed.value.length} elements; only the first ${max} are shown`);
    const seen = new Set<string>();
    let missing = 0;
    let repeated = 0;
    const out: Instance[] = [];
    const elements = listed.value.slice(0, max);
    for (let index = 0; index < elements.length; index++) {
      // Every element looked at costs work, also one its when then leaves out.
      if (this.exhausted()) break;
      this.in.budget.work++;
      const element = elements[index] as Json;
      const l: Record<string, Json> = { ...locals };
      define(l, as, element);
      define(l, indexAs, index);
      let id = `#${index}`;
      if (hasKey) {
        const k = this.in.evaluator.expression(ctx.app, each, 'key', this.scope(ctx, l));
        const text = k.ok && k.value !== null ? stableText(k.value) : undefined;
        if (text === undefined || text.length > MAX_KEY_TEXT) missing++;
        else if (seen.has(text)) repeated++;
        else {
          seen.add(text);
          id = text;
        }
      }
      const inst = { def, pointer, key: `${keyBase}[${id}]`, locals: l };
      if (this.test(ctx, inst)) out.push(inst);
    }
    if (missing > 0) this.at(where, ctx, 'view.key', `${missing} element(s) have no usable key; they are identified by position`);
    if (repeated > 0) this.at(where, ctx, 'view.key', `${repeated} element(s) repeat the key of an earlier element; they are identified by position`);
    return out;
  }

  private resolveAll(def: unknown, pointer: string, keyBase: string, locals: Record<string, Json>, ctx: Ctx): ViewNode[] {
    const out: ViewNode[] = [];
    for (const inst of this.expand(def, pointer, keyBase, locals, ctx)) out.push(...this.resolveInstance(inst, ctx));
    return out;
  }

  private resolveInstance(inst: Instance, ctx: Ctx): ViewNode[] {
    if (this.exhausted()) return [];
    if (this.in.budget.nodes >= this.in.limits.maxNodes) {
      this.diag({ code: 'view.limit', message: `more than ${this.in.limits.maxNodes} nodes are shown; the rest are left out` });
      return [];
    }
    if (ctx.depth > this.in.limits.maxDepth) {
      this.at(inst, ctx, 'view.limit', `nodes nest more than ${this.in.limits.maxDepth} levels deep; deeper ones are left out`);
      return [];
    }
    if (this.records.has(inst.key)) {
      this.at(inst, ctx, 'view.key', 'two nodes have the same key; the second is left out');
      return [];
    }
    const def = inst.def;
    if (typeof def['part'] === 'string' && !Object.hasOwn(def, 'control')) return this.resolvePart(inst, ctx);
    if (typeof def['control'] !== 'string') {
      this.at(inst, ctx, 'view.control', 'the node names no control');
      return [];
    }
    const match = controlContract(ctx.app.linked, def['control']);
    if (match === undefined) {
      // A control of a catalog the host cannot find: the node's fallback when it has one, otherwise a placeholder.
      const missing = def['control'].slice(0, 128);
      const note = 'the control is not in any catalog the app uses';
      return isObject(own(def, 'fallback')) ? this.fallback(inst, ctx, missing, note) : [this.placeholder(inst, ctx, missing, undefined, note)];
    }
    const requested = `${match.catalog.id}:${match.name}`;
    const decision = this.in.support.decide(ctx.app, inst.pointer, match, def);
    switch (decision.use) {
      case 'control':
        return [this.resolveControl(inst, ctx, match, inst.replaced ?? null, decision.note)];
      case 'degrade': {
        // The replacement may be a control of another catalog, one the control's catalog uses; it is built from that catalog.
        const rmatch = decision.to;
        return [this.resolveControl(inst, ctx, rmatch, inst.replaced ?? { requested, by: 'degradeTo', note: decision.note }, undefined)];
      }
      case 'fallback':
        if (!isObject(own(def, 'fallback'))) return [this.placeholder(inst, ctx, requested, match, decision.note)];
        return this.fallback(inst, ctx, requested, decision.note);
      case 'placeholder':
        return [this.placeholder(inst, ctx, requested, match, decision.note)];
    }
  }

  /** The node's fallback drawn in its place: a complete node of its own; only the outer node's when and each apply to it as well. */
  private fallback(inst: Instance, ctx: Ctx, requested: string, note: string): ViewNode[] {
    const fb = own(inst.def, 'fallback') as Record<string, unknown>;
    const next: Instance = { def: fb, pointer: `${inst.pointer}/fallback`, key: `${inst.key}/fallback`, locals: inst.locals, replaced: inst.replaced ?? { requested, by: 'fallback', note } };
    if (Object.hasOwn(fb, 'each')) this.at(next, ctx, 'view.each', 'a fallback node does not repeat; its each is ignored');
    if (!this.test(ctx, next)) return [];
    return this.resolveInstance(next, ctx);
  }

  /** The view state of the part view a part node embeds, kept with the visit for as long as the node is there. */
  private partHolder(key: string, partApp: App, viewName: string, v: Record<string, unknown>): ViewStateHolder {
    this.partKeys.add(key);
    const kept = this.in.entry.parts.get(key);
    if (kept !== undefined && kept.app === partApp && kept.view === viewName) return kept;
    const holder = ViewStateHolder.open(partApp, viewName, inputDefaults(own(v, 'input')));
    this.in.entry.parts.set(key, holder);
    return holder;
  }

  private partView(name: string, viewName: unknown, ctx: Ctx): { app: App; view: string; def: Record<string, unknown> } | string {
    const partApp = own(ctx.app.parts, name) as App | undefined;
    if (partApp === undefined) return `the part ${quoted(name)} is not available`;
    const exported = own(own(partApp.definition, 'exports'), 'views');
    if (typeof viewName !== 'string' || !Array.isArray(exported) || !exported.includes(viewName)) return `the part ${quoted(name)} does not export a view ${quoted(viewName)}`;
    const v = own(own(own(own(partApp.definition, 'surfaces'), 'visual'), 'views'), viewName);
    if (!isObject(v)) return `the part ${quoted(name)} has no view ${quoted(viewName)}`;
    return { app: partApp, view: viewName, def: v };
  }

  private resolvePart(inst: Instance, ctx: Ctx): ViewNode[] {
    const name = inst.def['part'] as string;
    const found = this.partView(name, inst.def['view'], ctx);
    if (typeof found === 'string') {
      this.at(inst, ctx, 'view.part', found);
      return [];
    }
    const body = joinPointer('/surfaces/visual/views', found.view, 'body');
    const holder = this.partHolder(inst.key, found.app, found.view, found.def);
    // Ids are unique only within one view, so ids inside the part's view are qualified by the part path, which no author id can contain.
    // Inputs inside an embedded part view do not count toward the parent's forms.
    const partCtx: Ctx = {
      app: found.app,
      part: [...ctx.part, name],
      holder,
      view: holder.merged(),
      disabled: ctx.disabled,
      hidden: ctx.hidden,
      concealed: ctx.concealed,
      form: null,
      views: [],
      depth: ctx.depth + 1,
      idPrefix: `${ctx.idPrefix}${name}.`,
      dialogs: ctx.dialogs,
    };
    const nodes = this.resolveAll(own(found.def, 'body'), body, `${inst.key}|${name}${body}`, {}, partCtx);
    // The root of the embedded view stands for the part node, so it answers to the part node's id.
    const id = this.nodeId(inst.def, ctx);
    if (id !== null && nodes[0] !== undefined) nodes[0].id = id;
    // A part shown in another language or direction than the app around it says so at the root of its region.
    const mine = this.language(found.app);
    const around = this.language(ctx.app);
    if (nodes[0] !== undefined && (mine.language !== around.language || mine.direction !== around.direction)) nodes[0].region = { language: mine.language, direction: mine.direction };
    return nodes;
  }

  private nodeId(def: Record<string, unknown>, ctx: Ctx): string | null {
    return typeof def['id'] === 'string' ? `${ctx.idPrefix}${def['id']}` : null;
  }

  // Props

  private typeContext(catalog: Catalog): TypeContext {
    let t = this.typeContexts.get(catalog);
    if (t === undefined) {
      t = catalogContext(catalog);
      this.typeContexts.set(catalog, t);
    }
    return t;
  }

  private authored(inst: Instance, ctx: Ctx): Record<string, Json> {
    const ev = this.in.evaluator;
    const scope = this.scope(ctx, inst.locals);
    const before = this.in.entry.stores.props;
    const whole = ev.props(ctx.app, inst.def, scope, before.get(inst.key));
    if (whole !== undefined) {
      before.set(inst.key, whole);
      return whole;
    }
    before.delete(inst.key);
    const props = own(inst.def, 'props') as Record<string, unknown>;
    const out: Record<string, Json> = {};
    for (const name of Object.keys(props)) {
      const r = ev.value(ctx.app, props, name, scope);
      if (r.ok) define(out, name, r.value);
      else this.at(inst, ctx, 'view.expression', `the prop ${quoted(name)} could not be evaluated${failedWhy(r)}; it is left out`, errorText(r));
    }
    return out;
  }

  private placeholder(inst: Instance, ctx: Ctx, requested: string, match: ContractMatch<ControlContract> | undefined, note: string, given?: Record<string, Json>): ViewNode {
    this.in.budget.nodes++;
    const authored = given ?? (match === undefined ? {} : this.authored(inst, ctx));
    const labelProp = match?.contract.accessibility?.labelProp;
    const label = labelProp !== undefined && typeof authored[labelProp] === 'string' ? (authored[labelProp] as string) : null;
    const hidden = ctx.hidden || authored['hidden'] === true;
    const disabled = ctx.disabled || authored['disabled'] === true;
    const replaced: Replacement = { requested: inst.replaced?.requested ?? requested, by: 'placeholder', note };
    this.records.set(inst.key, {
      key: inst.key, app: ctx.app, part: ctx.part, entry: this.in.entry, holder: ctx.holder, pointer: inst.pointer, control: null, locals: inst.locals,
      props: {}, writable: {}, given: [], binds: {}, seeds: {}, events: new Set(), handlers: new Map(), hidden: hidden || ctx.concealed, disabled, within: ctx.dialogs, inert: false, memory: {}, data: undefined, display: null, views: ctx.views,
    });
    return {
      key: inst.key, pointer: inst.pointer, part: [...ctx.part], id: this.nodeId(inst.def, ctx), control: null, replaced, degraded: [],
      accessibility: { role: 'note', alternateRoles: [], label, keyboard: [] }, variant: null, props: {}, hidden, disabled, events: [], handled: [], writable: {}, problems: [], blocked: [], error: null, display: null, children: [], slots: {},
    };
  }

  /**
   * A panel's caption as a tab: its accessible label (the value of its control's label prop), otherwise an
   * embedded part view's title, otherwise Tab and its position counted from 1.
   */
  private panelLabel(inst: Instance, ctx: Ctx, position: number): string {
    const def = inst.def;
    const fallback = `Tab ${position + 1}`;
    if (typeof def['part'] === 'string' && !Object.hasOwn(def, 'control')) {
      const found = this.partView(def['part'], def['view'], ctx);
      if (typeof found === 'string' || !Object.hasOwn(found.def, 'title')) return fallback;
      const holder = this.partHolder(inst.key, found.app, found.view, found.def);
      const r = this.in.evaluator.value(found.app, found.def, 'title', { locals: {}, view: holder.merged(), surface: 'visual' });
      return r.ok && typeof r.value === 'string' ? r.value : fallback;
    }
    if (typeof def['control'] !== 'string') return fallback;
    const m = controlContract(ctx.app.linked, def['control']);
    const labelProp = m?.contract.accessibility?.labelProp;
    if (m === undefined || typeof labelProp !== 'string') return fallback;
    const props = own(def, 'props');
    let value: unknown;
    if (isObject(props) && Object.hasOwn(props, labelProp)) {
      const r = this.in.evaluator.value(ctx.app, props, labelProp, this.scope(ctx, inst.locals));
      value = r.ok ? r.value : undefined;
    } else {
      value = own(own(own(m.contract.interface, 'props'), labelProp), 'default');
    }
    return typeof value === 'string' && value !== '' ? value : fallback;
  }

  private resolveControl(inst: Instance, ctx: Ctx, match: ContractMatch<ControlContract>, replaced: Replacement | null, note: string | undefined): ViewNode {
    const { def, key, pointer } = inst;
    const contract = match.contract;
    const control = `${match.catalog.id}:${match.name}`;
    const iface = isObject(contract.interface) ? contract.interface : {};
    const declared = (isObject(iface.props) ? iface.props : {}) as Record<string, PropField>;
    const outputs = (isObject(iface.outputs) ? iface.outputs : {}) as FieldMap;
    const typeCtx = this.typeContext(match.catalog);
    const model = this.in.models.get(control);
    const degraded: string[] = note === undefined ? [] : [note];
    const diagnose = (code: string, message: string, detail?: string): void => this.at(inst, ctx, code, message, typeof detail === 'string' ? detail.slice(0, 2048) : undefined);
    const stores = this.in.entry.stores;

    const authored = this.authored(inst, ctx);
    const hidden = ctx.hidden || authored['hidden'] === true;
    // Not shown, whether hidden or concealed: no events and nothing loaded.
    const unseen = hidden || ctx.concealed;
    const props: Record<string, Json> = {};
    for (const [name, f] of Object.entries(declared)) if (isObject(f) && Object.hasOwn(f, 'default')) define(props, name, toJson(f.default));

    let variant: string | null = null;
    const variantName = authored['variant'];
    if (typeof variantName === 'string') {
      const v = this.in.design.variant(control, variantName);
      if (v === undefined) diagnose('view.variant', `the design system has no variant ${quoted(variantName)} for ${control}`);
      else {
        if (v.from === 'default') diagnose('view.variant', `the design system has no variant ${quoted(variantName)} for ${control}; the default design system's is used`);
        variant = variantName;
        for (const [k, val] of Object.entries(v.preset)) {
          const f = own(declared, k) as PropField | undefined;
          if (!isObject(f)) diagnose('view.variant', `the variant ${quoted(variantName)} sets ${quoted(k)}, which ${control} does not declare`);
          else if (typeProblem(typeCtx, f.type, val, checked) !== undefined) diagnose('view.variant', `the variant ${quoted(variantName)} sets ${quoted(k)} to a value of the wrong type`);
          else define(props, k, toJson(val));
        }
      }
    } else if (variantName !== undefined && variantName !== null) {
      diagnose('view.prop', 'variant must be a string');
    }

    for (const [k, val] of Object.entries(authored)) {
      if (COMMON_PROPS.has(k)) continue;
      const f = own(declared, k) as PropField | undefined;
      if (!isObject(f)) continue;
      if (typeProblem(typeCtx, f.type, val, checked) === undefined) define(props, k, val);
      else if (val !== null || isRequiredField(f)) diagnose('view.prop', `the prop ${quoted(k)} has a value of the wrong type; it is left out`);
    }

    // Bindings: a bound prop shows what the binding reads through its selectors. One that cannot be read shows an
    // empty, disabled control and writes nothing; one whose target a binding may not write is shown read-only.
    const binds: Record<string, string> = {};
    const bindPaths: Record<string, string> = {};
    const writable: Record<string, 'bound' | 'local'> = {};
    const seeds: Record<string, string> = {};
    const bctx = bindingContext(ctx.holder, inst.locals);
    let bindingFailed = false;
    for (const [k, path] of entries(own(def, 'bind'))) {
      if (typeof path !== 'string') continue;
      const f = own(declared, k) as PropField | undefined;
      const bp = joinPointer(pointer, 'bind', k);
      if (isObject(f) && f.bindable === true) {
        binds[k] = bp;
        bindPaths[k] = path;
        const r = this.in.evaluator.binding(ctx.app, bp, bctx);
        if (!r.ok) {
          bindingFailed = true;
          delete props[k];
          if (r.error.code !== 'state.noElement') diagnose('view.bind', `the binding of ${quoted(k)} could not be read; the control is shown empty and disabled`, errorText(r));
          continue;
        }
        if (typeProblem(typeCtx, f.type, r.value, checked) === undefined) define(props, k, r.value);
        else if (r.value !== null) diagnose('view.prop', `the state bound to ${quoted(k)} has a value of the wrong type; it is not shown`);
        if (writableTarget(ctx.app, ctx.holder, path)) writable[k] = 'bound';
        else {
          bindingFailed = true;
          diagnose('view.bind', `${quoted(k)} is bound to ${quoted(path, 128)}, which a binding cannot write; the control is shown read-only`);
        }
      } else if (Object.hasOwn(outputs, k)) {
        binds[k] = bp;
        bindPaths[k] = path;
      }
    }
    const disabled = ctx.disabled || authored['disabled'] === true || bindingFailed;
    const localStore = stores.local.get(key);
    for (const [k, f] of Object.entries(declared)) {
      if (!isObject(f) || f.bindable !== true || binds[k] !== undefined) continue;
      writable[k] = 'local';
      const seed = stableText(own(props, k) ?? null);
      seeds[k] = seed;
      const entry = localStore?.get(k);
      if (entry === undefined) continue;
      if (entry.seed === seed) define(props, k, entry.value);
      else localStore!.delete(k);
    }

    // A required prop with no value (its expression failed, or its value does not fit) gives the node's placeholder.
    for (const [k, f] of Object.entries(declared)) {
      if (!isObject(f) || Object.hasOwn(f, 'default') || !isRequiredField(f) || Object.hasOwn(props, k) || binds[k] !== undefined) continue;
      diagnose('view.prop', `the required prop ${quoted(k)} has no value; a placeholder is shown`);
      return this.placeholder(inst, ctx, replaced?.requested ?? control, match, `the required prop ${quoted(k)} has no value`, authored);
    }
    this.in.budget.nodes++;

    // A currency format with no currency takes env.currency; with neither, the number is shown plainly.
    if (match.catalog.id === CORE_CATALOG_ID && isObject(declared['format']) && isObject(declared['currency']) && props['format'] === 'currency' && typeof props['currency'] !== 'string') {
      if (this.in.currency !== null) define(props, 'currency', this.in.currency);
      else define(props, 'format', 'plain');
    }

    const childMode = iface.children ?? 'none';
    const childDefs = Array.isArray(def['children']) ? def['children'] : [];
    const childInsts: Instance[] = [];
    if (childMode !== 'none') {
      if (childMode === 'one' && childDefs.length > 1) diagnose('view.children', `${control} takes one child; the others are left out`);
      const usable = childMode === 'one' ? childDefs.slice(0, 1) : childDefs;
      usable.forEach((c, i) => childInsts.push(...this.expand(c, `${pointer}/children/${i}`, `${key}/children/${i}`, inst.locals, ctx)));
    }

    let memory = stores.memory.get(key);
    if (memory === undefined) {
      memory = {};
      if (model !== undefined) stores.memory.set(key, memory);
    }
    const events = Object.keys(isObject(iface.events) ? iface.events : {});
    for (const [name, spec] of Object.entries(model?.events ?? {})) if (!events.includes(name) && isObject(spec) && isObject(spec.request)) events.push(name);
    const handlers = new Map<string, string>();
    for (const [name] of entries(own(def, 'on'))) {
      if (events.includes(name)) handlers.set(name, joinPointer(pointer, 'on', name));
      else if (replaced?.by === 'degradeTo') diagnose('view.control', `${control} has no ${quoted(name)} event; its handler is not reachable while the control is replaced`);
    }

    const given = [...new Set([...Object.keys(authored), ...Object.keys(binds)])];
    const modelNode: ModelNode = { key, control, contract, props, writable, given, memory };
    const slotNames = Object.keys(isObject(def['slots']) ? def['slots'] : {});
    let prepared: Prepared = {};
    if (model?.prepare !== undefined) {
      const panels: PanelInfo[] = childInsts.map((c, i) => {
        let cached: string | undefined;
        const labelOf = (): string => this.panelLabel(c, ctx, i);
        return {
          get label(): string {
            if (cached === undefined) cached = labelOf();
            return cached;
          },
        };
      });
      try {
        prepared = model.prepare({ node: modelNode, panels, views: ctx.views, slots: slotNames, handled: [...handlers.keys()], currency: this.in.currency, diagnose }) ?? {};
      } catch (e) {
        diagnose('view.model', `the model of ${control} failed`, e instanceof Error ? e.message : String(e));
        prepared = {};
      }
    }
    for (const [k, v] of Object.entries(prepared.props ?? {})) {
      if (v === undefined) delete props[k];
      else define(props, k, toJsonShared(v));
    }
    if (Array.isArray(prepared.degraded)) degraded.push(...prepared.degraded.filter((d) => typeof d === 'string'));
    if (Array.isArray(prepared.unavailable)) {
      for (const name of prepared.unavailable) {
        const at = events.indexOf(name);
        if (at >= 0) events.splice(at, 1);
        handlers.delete(name);
      }
    }

    this.tokens(model, modelNode, declared, match, props, degraded, diagnose);
    const blocked = this.remote(model, declared, props, unseen, inst, ctx);

    const labelProp = contract.accessibility?.labelProp;
    const label = labelProp !== undefined && typeof props[labelProp] === 'string' ? (props[labelProp] as string) : null;

    let problems: ViewProblem[] = [];
    if (model?.problems !== undefined) {
      try {
        problems = model.problems(modelNode).map((p) => ({ code: String(p.code), message: String(p.message) }));
      } catch (e) {
        diagnose('view.model', `the model of ${control} failed`, e instanceof Error ? e.message : String(e));
      }
      if (ctx.form !== null && !hidden && !disabled) ctx.form.push({ key, label, problems });
    }

    const open = control === CORE_DIALOG && props['open'] === true && !unseen;
    if (open) this.openDialogs.push(key);
    const childCtx: Ctx = { ...ctx, disabled, hidden, depth: ctx.depth + 1, form: model?.collectsInputs === true ? [] : ctx.form, dialogs: open ? [...ctx.dialogs, key] : ctx.dialogs };
    // A hidden node keeps what the host holds for what is inside it: its children and slots are resolved, but not drawn.
    // Every child is resolved; one the model does not show (a tab panel not selected, the contents of a closed dialog)
    // is resolved concealed and left out of the tree, so it keeps what is held for it and its inputs still count toward the form.
    const children: ViewNode[] = [];
    const picks = new Set(Array.isArray(prepared.panels) ? prepared.panels : childInsts.map((_, i) => i));
    const concealedCtx: Ctx = { ...childCtx, concealed: true };
    childInsts.forEach((c, i) => {
      if (picks.has(i)) children.push(...this.resolveInstance(c, childCtx));
      else this.resolveInstance(c, concealedCtx);
    });
    const slots: Record<string, ViewNode['slots'][string]> = {};
    if (slotNames.length > 0) {
      // A slot whose contract declares no scope variables is filled once, here, for every control that declares one;
      // a model fills only the slots it repeats over, and what it asks of the others is not used.
      const once = slotNames.filter((name) => filledOnce(own(iface.slots, name)));
      const repeated = slotNames.filter((name) => !once.includes(name));
      if (repeated.length > 0 && model?.prepare === undefined) diagnose('view.slot', `no control model knows how to fill the slots of ${control}; they are left empty`);
      const requests = [...(Array.isArray(prepared.slots) ? prepared.slots.filter((r) => !(isObject(r) && once.includes(r.slot))) : []), ...once.map((slot) => ({ slot, id: SLOT_ONCE, locals: {} }))];
      const counts = new Map<string, number>();
      for (const req of requests) {
        if (!isObject(req) || typeof req.slot !== 'string' || typeof req.id !== 'string') continue;
        const template = own(own(def, 'slots'), req.slot);
        if (!isObject(template)) continue;
        const n = (counts.get(req.slot) ?? 0) + 1;
        counts.set(req.slot, n);
        if (n > this.in.limits.maxInstances) {
          if (n === this.in.limits.maxInstances + 1) diagnose('view.limit', `the ${quoted(req.slot)} slot has more than ${this.in.limits.maxInstances} instances; the rest are left out`);
          continue;
        }
        if (this.exhausted()) break;
        this.in.budget.work++;
        const locals: Record<string, Json> = { ...inst.locals };
        for (const [k, v] of Object.entries(isObject(req.locals) ? req.locals : {})) define(locals, k, toJson(v));
        const slotPointer = joinPointer(pointer, 'slots', req.slot);
        const slotKey = `${joinPointer(key, 'slots', req.slot)}[${req.id.length > MAX_KEY_TEXT * 2 ? req.id.slice(0, MAX_KEY_TEXT * 2) : req.id}]`;
        const list = slots[req.slot] ?? (slots[req.slot] = []);
        list.push({ id: req.id, nodes: this.resolveAll(template, slotPointer, slotKey, locals, childCtx) });
      }
    }

    let display: Json = prepared.display === undefined ? null : toJson(prepared.display);
    if (model?.finish !== undefined) {
      try {
        const f = model.finish({ node: modelNode, inputs: childCtx.form ?? [] });
        if (f?.display !== undefined) display = toJson(f.display);
        for (const [name, value] of Object.entries(f?.outputs ?? {})) {
          if (Object.hasOwn(binds, name) && Object.hasOwn(outputs, name)) this.writeOutput(ctx, inst, name, binds[name]!, toJson(value), outputs[name]!.type, typeCtx, diagnose);
        }
      } catch (e) {
        diagnose('view.model', `the model of ${control} failed`, e instanceof Error ? e.message : String(e));
      }
    }

    this.records.set(key, {
      key, app: ctx.app, part: ctx.part, entry: this.in.entry, holder: ctx.holder, pointer, control, match, ...(model === undefined ? {} : { model }), typeCtx, locals: inst.locals,
      props, writable, given, binds, seeds, events: new Set(events), handlers, hidden: unseen, disabled, within: ctx.dialogs, inert: false, memory, data: prepared.data, display, views: ctx.views,
    });
    const alternates = Array.isArray(contract.accessibility?.alternateRoles) ? contract.accessibility.alternateRoles.filter((r): r is string => typeof r === 'string') : [];
    // The texts whose language is known: only in an app that declares its language, and only as the definition writes them.
    const texts =
      this.language(ctx.app).language === null
        ? undefined
        : knownTexts(ctx.app, declared, own(match.catalog, 'types'), own(def, 'props'), props, new Set([...Object.keys(binds), ...Object.keys(writable), ...Object.keys(prepared.props ?? {})]));
    const drawn: ViewNode = {
      key,
      pointer,
      part: [...ctx.part],
      id: this.nodeId(def, ctx),
      control,
      replaced,
      degraded,
      accessibility: { role: presentedRole(control, contract, props, prepared.role), alternateRoles: alternates, label, keyboard: toJson(contract.accessibility?.keyboard ?? []) as NodeKeyboard },
      variant,
      props,
      hidden,
      disabled,
      events,
      handled: [...handlers.keys()],
      writable: painterWritable(writable, model),
      problems,
      blocked,
      error: this.in.errors.get(key) ?? null,
      display,
      children: hidden ? [] : children,
      slots: hidden ? {} : slots,
      ...(texts === undefined ? {} : { texts }),
    };
    // A list of a move group learns the other lists of its group once the whole view is resolved; a reorderable list takes part even alone.
    if (control === CORE_LIST && isObject(prepared.data) && (typeof prepared.data['group'] === 'string' || prepared.data['reorderable'] === true)) {
      const record = this.records.get(key)!;
      this.movers.push({
        key,
        group: typeof prepared.data['group'] === 'string' ? prepared.data['group'] : null,
        reorderable: prepared.data['reorderable'] === true,
        scope: ctx.holder,
        label,
        get usable() {
          return !record.hidden && !record.disabled && !record.inert;
        },
        data: prepared.data,
        display,
        setDisplay: (next) => {
          record.display = next;
          drawn.display = next;
        },
      });
    }
    return drawn;
  }

  private tokens(model: ControlModel | undefined, node: ModelNode, declared: Record<string, PropField>, match: ContractMatch<ControlContract>, props: Record<string, Json>, degraded: string[], diagnose: (c: string, m: string, d?: string) => void): void {
    const refs: TokenRef[] = [];
    if (match.catalog.id === CORE_CATALOG_ID) {
      for (const [k, f] of Object.entries(declared)) {
        const v = props[k];
        if (typeof v !== 'string' || !isObject(f)) continue;
        if (f.type === 'Spacing') refs.push({ group: 'space', name: v, prop: k, path: '', fallback: 'medium' });
        if (f.type === 'Tone') refs.push({ group: 'color', name: v, prop: k, path: '', fallback: 'neutral' });
      }
    }
    if (model?.tokens !== undefined) {
      try {
        refs.push(...model.tokens(node));
      } catch (e) {
        diagnose('view.model', 'the model failed to list its tokens', e instanceof Error ? e.message : String(e));
      }
    }
    for (const ref of refs) {
      const found = this.in.design.token(ref.group, ref.name);
      if (found === 'own') continue;
      if (found === 'default') {
        this.diag({ code: 'view.design', message: `the design system lacks a ${ref.group} token a prop names; the default design system's value is used`, detail: `token: ${ref.name.slice(0, 64)}` });
        continue;
      }
      const fallback = this.in.design.token(ref.group, ref.fallback) === 'none' ? null : ref.fallback;
      if (ref.path === '') define(props, ref.prop, fallback);
      else if (props[ref.prop] !== undefined) setAt(props, ref.prop, ref.path, fallback);
      // A token name a prop holds may come from the app's state, so the words a painter gets do not repeat it.
      const message = `a ${ref.group} token a prop names does not exist; ${fallback ?? 'nothing'} is used instead`;
      if (!degraded.includes(message)) degraded.push(message);
      diagnose('view.design', message, `token: ${ref.name.slice(0, 64)}`);
    }
  }

  private decideEgress(app: App, key: string, address: string): { allowed: boolean; code: string } {
    let used = this.used.get(key);
    if (used === undefined) {
      used = new Set();
      this.used.set(key, used);
    }
    const store = this.in.entry.stores.egress;
    let decisions = store.get(key);
    if (decisions === undefined) {
      decisions = new Map();
      store.set(key, decisions);
    }
    const hit = decisions.get(address);
    if (hit !== undefined) {
      used.add(address);
      return hit;
    }
    if (this.egressCalls >= MAX_EGRESS_PER_RESOLVE) {
      this.diag({ code: 'view.limit', message: `more than ${MAX_EGRESS_PER_RESOLVE} new remote addresses appeared at once; the rest are not loaded`, key });
      return { allowed: false, code: 'egress.denied' };
    }
    this.egressCalls++;
    let d: { allowed: boolean; code: string };
    try {
      const r = app.egress(address);
      d = { allowed: r.allowed === true, code: r.allowed === true ? 'ok' : (r.code ?? 'egress.denied') };
    } catch {
      d = { allowed: false, code: 'egress.denied' };
    }
    decisions.set(address, d);
    used.add(address);
    return d;
  }

  private remote(model: ControlModel | undefined, declared: Record<string, PropField>, props: Record<string, Json>, hidden: boolean, inst: Instance, ctx: Ctx): BlockedAddress[] {
    const blocked: BlockedAddress[] = [];
    for (const [k, f] of Object.entries(declared)) {
      if (!isObject(f) || f.remote !== true || !Object.hasOwn(props, k) || props[k] === null) continue;
      if (hidden) {
        define(props, k, null);
        continue;
      }
      const value = props[k]!;
      if (typeof value === 'string') {
        const d = this.decideEgress(ctx.app, inst.key, value);
        if (!d.allowed) {
          define(props, k, null);
          blocked.push({ prop: k, path: '', code: d.code });
          this.at(inst, ctx, 'view.egress', `the address in ${quoted(k)} was refused (${d.code}); it is not loaded`);
        }
        continue;
      }
      let paths: string[] | undefined;
      try {
        paths = model?.addresses?.(k, value);
      } catch {
        paths = undefined;
      }
      if (!Array.isArray(paths)) {
        define(props, k, null);
        blocked.push({ prop: k, path: '', code: 'egress.denied' });
        this.at(inst, ctx, 'view.egress', `no control model says where the addresses in ${quoted(k)} are; the value is left out`);
        continue;
      }
      for (const path of paths) {
        const a = getAt(props[k]!, path);
        if (a === undefined || a === null) continue;
        const d = typeof a === 'string' ? this.decideEgress(ctx.app, inst.key, a) : { allowed: false, code: 'egress.denied' };
        if (!d.allowed) {
          setAt(props, k, path, null);
          blocked.push({ prop: k, path, code: d.code });
          this.at(inst, ctx, 'view.egress', `an address in ${quoted(k)} was refused (${d.code}); it is not loaded`);
        }
      }
    }
    return blocked;
  }

  private writeOutput(ctx: Ctx, inst: Instance, name: string, pointer: string, value: Json, type: TypeRef, typeCtx: TypeContext, diagnose: (c: string, m: string, d?: string) => void): void {
    if (typeProblem(typeCtx, type, value, checked) !== undefined) {
      diagnose('view.output', `the output ${quoted(name)} computed a value of the wrong type; it is not written`);
      return;
    }
    const outputs = this.in.entry.stores.outputs;
    let last = outputs.get(inst.key);
    if (last === undefined) {
      last = new Map();
      outputs.set(inst.key, last);
    }
    const text = stableText(value);
    // Written only when the computed value changes, so a write that comes back as a state change cannot loop.
    if (last.get(name) === text) return;
    last.set(name, text);
    // A binding that cannot be read writes nothing.
    const now = this.in.evaluator.binding(ctx.app, pointer, bindingContext(ctx.holder, inst.locals));
    if (!now.ok || jsonEqual(now.value, value)) return;
    this.writes.push({ app: ctx.app, key: inst.key, pointer, value, locals: inst.locals, holder: ctx.holder });
  }
}

type NodeKeyboard = ViewNode['accessibility']['keyboard'];

/** The language an app is shown in, or none for an app handle that cannot say. */
export function shownLanguage(app: App): ShownLanguage {
  try {
    if (typeof app.language === 'function') {
      const l = app.language();
      if (isObject(l)) return { language: typeof l.language === 'string' ? l.language : null, direction: l.direction === 'rtl' ? 'rtl' : 'ltr', locale: String(l.locale) };
    }
  } catch {
    // An app that cannot say is shown as one that declares no language.
  }
  return { language: null, direction: 'ltr', locale: '' };
}

/** Resolves one visit of a view. */
export function resolveView(input: ResolveInput): ResolveOutput {
  return new Run(input).run();
}
