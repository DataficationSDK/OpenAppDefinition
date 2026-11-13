/**
 * Resolution: turns the current view of a running app into a tree of plain
 * JSON nodes. Conditions, repetition, slot templates, bindings, variants,
 * fallbacks, remote addresses and outputs are all decided here; a painter
 * only draws the result.
 *
 * Alongside the tree the resolver keeps a record per node, which never
 * leaves the host: the app the node belongs to, the definition pointers of
 * its handlers and bindings, and the locals of its instance. Requests from a
 * painter are checked against these records, so a painter names a node by
 * key and never supplies a pointer, a path or a local.
 */
import { catalogTypeContext, controlContract, isRequiredField, joinPointer, parsePointer } from '@openappdefinition/core';
import type { Catalog, ContractMatch, ControlContract, FieldMap, PropField, TypeContext, TypeRef } from '@openappdefinition/core';
import type { App, EvalResult, EvalScope, Principal } from '@openappdefinition/runtime';
import { CORE_CATALOG_ID } from './core-models.ts';
import type { DesignContext } from './design.ts';
import { typeProblem } from './fields.ts';
import { define, entries, isObject, jsonEqual, own, stableText, toJson } from './json.ts';
import type { ControlModel, FormInput, ModelNode, PanelInfo, Prepared, TokenRef } from './model.ts';
import type { SupportDecider } from './support.ts';
import type { BlockedAddress, Json, Replacement, SessionLimits, ViewDiagnostic, ViewNode, ViewProblem } from './types.ts';

/** What the presenter keeps about one node of the current tree. Never sent to a painter. */
export interface NodeRecord {
  key: string;
  app: App;
  part: string[];
  /** Pointer of the definition node drawn; the base of its `on` and `bind` pointers. */
  pointer: string;
  control: string | null;
  match?: ContractMatch<ControlContract>;
  model?: ControlModel;
  typeCtx?: TypeContext;
  locals: Record<string, Json>;
  view: Record<string, Json>;
  props: Record<string, Json>;
  writable: Record<string, 'bound' | 'local'>;
  /** Pointer of each `bind` entry, by prop or output name. */
  binds: Record<string, string>;
  /** The value each local prop was seeded from, as stable text. */
  seeds: Record<string, string>;
  events: Set<string>;
  /** Pointer of the handler of each event that has one. */
  handlers: Map<string, string>;
  hidden: boolean;
  disabled: boolean;
  memory: Record<string, Json>;
  data: unknown;
  display: Json;
  /** Views of the root app a link in this node may open; empty inside part views. */
  views: string[];
}

/** State the presenter keeps per node key across resolves, dropped when the node disappears. */
export class ViewStores {
  readonly local = new Map<string, Map<string, { seed: string; value: Json }>>();
  readonly memory = new Map<string, Record<string, Json>>();
  readonly egress = new Map<string, Map<string, { allowed: boolean; code: string }>>();
  readonly outputs = new Map<string, Map<string, string>>();

  prune(live: ReadonlySet<string>, usedAddresses: ReadonlyMap<string, ReadonlySet<string>>): void {
    for (const store of [this.local, this.memory, this.outputs] as Map<string, unknown>[]) {
      for (const key of [...store.keys()]) if (!live.has(key)) store.delete(key);
    }
    for (const [key, decisions] of [...this.egress]) {
      const used = usedAddresses.get(key);
      if (!live.has(key) || used === undefined) {
        this.egress.delete(key);
        continue;
      }
      for (const address of [...decisions.keys()]) if (!used.has(address)) decisions.delete(address);
    }
  }

  clear(): void {
    this.local.clear();
    this.memory.clear();
    this.egress.clear();
    this.outputs.clear();
  }
}

export interface OutputWrite {
  app: App;
  key: string;
  pointer: string;
  value: Json;
}

export interface ResolveInput {
  app: App;
  principal: Principal;
  view: string;
  input: Record<string, Json>;
  design: DesignContext;
  models: ReadonlyMap<string, ControlModel>;
  stores: ViewStores;
  support: SupportDecider;
  limits: Required<SessionLimits>;
  evaluator: Evaluator;
}

export interface ResolveOutput {
  title: string | null;
  root: ViewNode | null;
  diagnostics: ViewDiagnostic[];
  records: Map<string, NodeRecord>;
  writes: OutputWrite[];
}

const COMMON_PROPS = new Set(['variant', 'hidden', 'disabled']);
const MAX_DIAGNOSTICS = 200;
const MAX_EGRESS_PER_RESOLVE = 256;
const MAX_KEY_TEXT = 200;

export type Evaluated = { ok: true; value: Json } | { ok: false; error: { code: string; message: string } };

const MAX_ERROR_TEXT = 300;

/** The runtime's error for a failed expression, bounded in length for a diagnostic. */
export function errorText(r: Evaluated): string {
  if (r.ok) return '';
  const text = `${r.error.code}: ${r.error.message}`;
  return text.length > MAX_ERROR_TEXT ? `${text.slice(0, MAX_ERROR_TEXT)}...` : text;
}

/**
 * Evaluates definition values through the app's own evaluator, telling a
 * failure apart from a value that is `null`. Only definition content is
 * ever evaluated, never anything a painter sent.
 */
export class Evaluator {
  private run(app: App, value: unknown, scope: EvalScope): Evaluated {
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
    return { ok: true, value: toJson(r.value) };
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

  /** The whole props object of a node at once; fails when any prop fails. */
  props(app: App, node: object, scope: EvalScope): Record<string, Json> | undefined {
    const props = own(node, 'props');
    if (!isObject(props)) return {};
    const r = this.run(app, props, scope);
    return r.ok && isObject(r.value) ? (r.value as Record<string, Json>) : undefined;
  }

  /** The current value at a state path the definition names, or `null` when it cannot be read. */
  path(app: App, path: string): Json {
    const r = this.run(app, `=${path}`, { surface: 'visual' });
    return r.ok ? r.value : null;
  }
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
  view: Record<string, Json>;
  disabled: boolean;
  form: FormInput[] | null;
  views: string[];
  depth: number;
  /** What the ids of nodes in this context start with: empty in the app's own views, the part path and a dot inside an embedded part view. */
  idPrefix: string;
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

function setAt(value: Json, path: string, next: Json): void {
  const tokens = parsePointer(path);
  if (tokens === undefined || tokens.length === 0) return;
  let cur: Json | undefined = value;
  for (let i = 0; i < tokens.length - 1; i++) cur = getAt(cur ?? null, `/${tokens[i]!.replace(/~/g, '~0').replace(/\//g, '~1')}`);
  const last = tokens[tokens.length - 1]!;
  if (Array.isArray(cur) && /^\d+$/.test(last) && Number(last) < cur.length) cur[Number(last)] = next;
  else if (isObject(cur) && Object.hasOwn(cur, last)) define(cur as Record<string, unknown>, last, next);
}

class Run {
  private readonly in: ResolveInput;
  private readonly diags: ViewDiagnostic[] = [];
  private readonly seen = new Set<string>();
  readonly records = new Map<string, NodeRecord>();
  readonly writes: OutputWrite[] = [];
  readonly used = new Map<string, Set<string>>();
  private count = 0;
  private egressCalls = 0;
  private readonly typeContexts = new Map<Catalog, TypeContext>();

  constructor(input: ResolveInput) {
    this.in = input;
  }

  diag(d: ViewDiagnostic): void {
    if (this.diags.length >= MAX_DIAGNOSTICS) return;
    const id = `${d.code}|${d.key ?? ''}|${d.pointer ?? ''}|${d.message}`;
    if (this.seen.has(id)) return;
    this.seen.add(id);
    this.diags.push(d);
  }

  private at(inst: { key: string; pointer: string }, ctx: Ctx, code: string, message: string): void {
    this.diag({ code, message, key: inst.key, pointer: inst.pointer, ...(ctx.part.length > 0 ? { part: [...ctx.part] } : {}) });
  }

  private scope(ctx: Ctx, locals: Record<string, Json>): EvalScope {
    return { locals, view: ctx.view, principal: this.in.principal, surface: 'visual' };
  }

  run(): ResolveOutput {
    const app = this.in.app;
    const visual = own(own(app.definition, 'surfaces'), 'visual');
    const views = own(visual, 'views');
    const viewDef = own(views, this.in.view);
    if (!isObject(viewDef)) {
      this.diag({ code: 'view.missing', message: `the app has no view ${this.in.view.slice(0, 64)}` });
      return this.output(null, null);
    }
    const ctx: Ctx = { app, part: [], view: this.in.input, disabled: false, form: null, views: Object.keys(isObject(views) ? views : {}), depth: 0, idPrefix: '' };
    let title: string | null = null;
    if (Object.hasOwn(viewDef, 'title')) {
      const t = this.in.evaluator.value(app, viewDef, 'title', this.scope(ctx, {}));
      if (!t.ok) this.diag({ code: 'view.expression', message: `the view title could not be evaluated (${errorText(t)})`, pointer: joinPointer('/surfaces/visual/views', this.in.view, 'title') });
      else if (typeof t.value === 'string') title = t.value;
      else if (typeof t.value === 'number' || typeof t.value === 'boolean') title = String(t.value);
    }
    const body = joinPointer('/surfaces/visual/views', this.in.view, 'body');
    const nodes = this.resolveAll(own(viewDef, 'body'), body, body, {}, ctx);
    if (nodes.length > 1) this.diag({ code: 'view.each', message: 'the view body repeats; only its first instance is shown', pointer: body });
    return this.output(title, nodes[0] ?? null);
  }

  private output(title: string | null, root: ViewNode | null): ResolveOutput {
    return { title, root, diagnostics: this.diags, records: this.records, writes: this.writes };
  }

  // Instances

  private test(ctx: Ctx, inst: { key: string; pointer: string; def: Record<string, unknown>; locals: Record<string, Json> }): boolean {
    if (!Object.hasOwn(inst.def, 'when')) return true;
    const r = this.in.evaluator.expression(ctx.app, inst.def, 'when', this.scope(ctx, inst.locals));
    if (!r.ok) {
      this.at(inst, ctx, 'view.expression', `the node's when could not be evaluated (${errorText(r)}); the node is left out`);
      return false;
    }
    if (typeof r.value !== 'boolean') this.at(inst, ctx, 'view.expression', 'the node\'s when is not a boolean; the node is left out');
    return r.value === true;
  }

  private expand(def: unknown, pointer: string, keyBase: string, locals: Record<string, Json>, ctx: Ctx): Instance[] {
    if (!isObject(def)) return [];
    const each = own(def, 'each');
    if (!isObject(each) || Object.hasOwn(def, 'part')) {
      const inst = { def, pointer, key: keyBase, locals };
      return this.test(ctx, inst) ? [inst] : [];
    }
    const where = { key: keyBase, pointer };
    const listed = this.in.evaluator.expression(ctx.app, each, 'in', this.scope(ctx, locals));
    if (!listed.ok || !Array.isArray(listed.value)) {
      this.at(where, ctx, 'view.each', listed.ok ? 'each.in is not a list; nothing is repeated' : `each.in could not be evaluated (${errorText(listed)}); nothing is repeated`);
      return [];
    }
    const as = typeof each['as'] === 'string' ? each['as'] : 'item';
    const hasKey = typeof each['key'] === 'string';
    const max = this.in.limits.maxInstances;
    if (listed.value.length > max) this.at(where, ctx, 'view.limit', `each produced ${listed.value.length} elements; only the first ${max} are shown`);
    const seen = new Set<string>();
    let missing = 0;
    let repeated = 0;
    const out: Instance[] = [];
    listed.value.slice(0, max).forEach((element, index) => {
      const l: Record<string, Json> = { ...locals };
      define(l, as, element);
      define(l, 'index', index);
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
    });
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
    if (this.count >= this.in.limits.maxNodes) {
      this.diag({ code: 'view.limit', message: `the view has more than ${this.in.limits.maxNodes} nodes; the rest are left out` });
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
    if (match === undefined) return [this.placeholder(inst, ctx, def['control'].slice(0, 128), undefined, 'the control is not in any catalog the app uses')];
    const requested = `${match.catalog.id}:${match.name}`;
    const decision = this.in.support.decide(ctx.app, inst.pointer, match, def);
    switch (decision.use) {
      case 'control':
        return [this.resolveControl(inst, ctx, match, inst.replaced ?? null, decision.note)];
      case 'degrade': {
        const replacement = own(match.catalog.contracts, decision.to);
        if (!isObject(replacement) || replacement['kind'] !== 'control') return [this.placeholder(inst, ctx, requested, match, decision.note)];
        const rmatch = { ...match, contract: replacement as unknown as ControlContract, name: decision.to };
        return [this.resolveControl(inst, ctx, rmatch, inst.replaced ?? { requested, by: 'degradeTo', note: decision.note }, undefined)];
      }
      case 'fallback': {
        const fb = own(def, 'fallback');
        if (!isObject(fb)) return [this.placeholder(inst, ctx, requested, match, decision.note)];
        const next: Instance = { def: fb, pointer: `${inst.pointer}/fallback`, key: `${inst.key}/fallback`, locals: inst.locals, replaced: inst.replaced ?? { requested, by: 'fallback', note: decision.note } };
        if (Object.hasOwn(fb, 'each')) this.at(next, ctx, 'view.each', 'a fallback node does not repeat; its each is ignored');
        if (!this.test(ctx, next)) return [];
        return this.resolveInstance(next, ctx);
      }
      case 'placeholder':
        return [this.placeholder(inst, ctx, requested, match, decision.note)];
    }
  }

  private resolvePart(inst: Instance, ctx: Ctx): ViewNode[] {
    const name = inst.def['part'] as string;
    const viewName = inst.def['view'];
    const partApp = own(ctx.app.parts, name) as App | undefined;
    if (partApp === undefined) {
      this.at(inst, ctx, 'view.part', `the part ${name.slice(0, 64)} is not available`);
      return [];
    }
    const exported = own(own(partApp.definition, 'exports'), 'views');
    if (typeof viewName !== 'string' || !Array.isArray(exported) || !exported.includes(viewName)) {
      this.at(inst, ctx, 'view.part', `the part ${name} does not export a view ${String(viewName).slice(0, 64)}`);
      return [];
    }
    const v = own(own(own(own(partApp.definition, 'surfaces'), 'visual'), 'views'), viewName);
    if (!isObject(v)) {
      this.at(inst, ctx, 'view.part', `the part ${name} has no view ${viewName}`);
      return [];
    }
    const body = joinPointer('/surfaces/visual/views', viewName, 'body');
    // Ids are unique only within one view, so ids inside the part's view are qualified by the part path, which no author id can contain.
    const partCtx: Ctx = { app: partApp, part: [...ctx.part, name], view: inputDefaults(own(v, 'input')), disabled: ctx.disabled, form: ctx.form, views: [], depth: ctx.depth + 1, idPrefix: `${ctx.idPrefix}${name}.` };
    const nodes = this.resolveAll(own(v, 'body'), body, `${inst.key}|${name}${body}`, {}, partCtx);
    // The root of the embedded view stands for the part node, so it answers to the part node's id.
    const id = this.nodeId(inst.def, ctx);
    if (id !== null && nodes[0] !== undefined) nodes[0].id = id;
    return nodes;
  }

  private nodeId(def: Record<string, unknown>, ctx: Ctx): string | null {
    return typeof def['id'] === 'string' ? `${ctx.idPrefix}${def['id']}` : null;
  }

  // Props

  private typeContext(catalog: Catalog): TypeContext {
    let t = this.typeContexts.get(catalog);
    if (t === undefined) {
      t = catalogTypeContext(catalog);
      this.typeContexts.set(catalog, t);
    }
    return t;
  }

  private authored(inst: Instance, ctx: Ctx): Record<string, Json> {
    const ev = this.in.evaluator;
    const scope = this.scope(ctx, inst.locals);
    const whole = ev.props(ctx.app, inst.def, scope);
    if (whole !== undefined) return whole;
    const props = own(inst.def, 'props') as Record<string, unknown>;
    const out: Record<string, Json> = {};
    for (const name of Object.keys(props)) {
      const r = ev.value(ctx.app, props, name, scope);
      if (r.ok) define(out, name, r.value);
      else this.at(inst, ctx, 'view.expression', `the prop ${name} could not be evaluated (${errorText(r)}); it is left out`);
    }
    return out;
  }

  private placeholder(inst: Instance, ctx: Ctx, requested: string, match: ContractMatch<ControlContract> | undefined, note: string): ViewNode {
    this.count++;
    const authored = match === undefined ? {} : this.authored(inst, ctx);
    const labelProp = match?.contract.accessibility?.labelProp;
    const label = labelProp !== undefined && typeof authored[labelProp] === 'string' ? (authored[labelProp] as string) : null;
    const hidden = authored['hidden'] === true;
    const disabled = ctx.disabled || authored['disabled'] === true;
    const replaced: Replacement = { requested: inst.replaced?.requested ?? requested, by: 'placeholder', note };
    this.records.set(inst.key, {
      key: inst.key, app: ctx.app, part: ctx.part, pointer: inst.pointer, control: null, locals: inst.locals, view: ctx.view,
      props: {}, writable: {}, binds: {}, seeds: {}, events: new Set(), handlers: new Map(), hidden, disabled, memory: {}, data: undefined, display: null, views: ctx.views,
    });
    return {
      key: inst.key, pointer: inst.pointer, part: [...ctx.part], id: this.nodeId(inst.def, ctx), control: null, replaced, degraded: [],
      accessibility: { role: 'note', label, keyboard: [] }, variant: null, props: {}, hidden, disabled, events: [], handled: [], writable: {}, problems: [], blocked: [], display: null, children: [], slots: {},
    };
  }

  private panelLabel(inst: Instance, ctx: Ctx): string | null {
    const def = inst.def;
    if (typeof def['control'] !== 'string') return null;
    const m = controlContract(ctx.app.linked, def['control']);
    const lp = m?.contract.accessibility?.labelProp;
    const props = own(def, 'props');
    if (lp === undefined || !isObject(props) || !Object.hasOwn(props, lp)) return null;
    const r = this.in.evaluator.value(ctx.app, props, lp, this.scope(ctx, inst.locals));
    return r.ok && typeof r.value === 'string' ? r.value : null;
  }

  private resolveControl(inst: Instance, ctx: Ctx, match: ContractMatch<ControlContract>, replaced: Replacement | null, note: string | undefined): ViewNode {
    this.count++;
    const { def, key, pointer } = inst;
    const contract = match.contract;
    const control = `${match.catalog.id}:${match.name}`;
    const iface = isObject(contract.interface) ? contract.interface : {};
    const declared = (isObject(iface.props) ? iface.props : {}) as Record<string, PropField>;
    const outputs = (isObject(iface.outputs) ? iface.outputs : {}) as FieldMap;
    const typeCtx = this.typeContext(match.catalog);
    const model = this.in.models.get(control);
    const degraded: string[] = note === undefined ? [] : [note];
    const diagnose = (code: string, message: string): void => this.at(inst, ctx, code, message);

    const authored = this.authored(inst, ctx);
    const hidden = authored['hidden'] === true;
    const disabled = ctx.disabled || authored['disabled'] === true;
    const props: Record<string, Json> = {};
    for (const [name, f] of Object.entries(declared)) if (isObject(f) && Object.hasOwn(f, 'default')) define(props, name, toJson(f.default));

    let variant: string | null = null;
    const variantName = authored['variant'];
    if (typeof variantName === 'string') {
      const v = this.in.design.variant(control, variantName);
      if (v === undefined) diagnose('view.variant', `the design system has no variant ${variantName.slice(0, 64)} for ${control}`);
      else {
        if (v.from === 'default') diagnose('view.variant', `the design system has no variant ${variantName} for ${control}; the default design system's is used`);
        variant = variantName;
        for (const [k, val] of Object.entries(v.preset)) {
          const f = own(declared, k) as PropField | undefined;
          if (!isObject(f)) diagnose('view.variant', `the variant ${variantName} sets ${k.slice(0, 64)}, which ${control} does not declare`);
          else if (typeProblem(typeCtx, f.type, val) !== undefined) diagnose('view.variant', `the variant ${variantName} sets ${k} to a value of the wrong type`);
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
      if (typeProblem(typeCtx, f.type, val) === undefined) define(props, k, val);
      else if (val !== null || isRequiredField(f)) diagnose('view.prop', `the prop ${k} has a value of the wrong type; it is left out`);
    }

    const binds: Record<string, string> = {};
    const bindPaths: Record<string, string> = {};
    const writable: Record<string, 'bound' | 'local'> = {};
    const seeds: Record<string, string> = {};
    for (const [k, path] of entries(own(def, 'bind'))) {
      if (typeof path !== 'string') continue;
      const f = own(declared, k) as PropField | undefined;
      if (isObject(f) && f.bindable === true) {
        binds[k] = joinPointer(pointer, 'bind', k);
        bindPaths[k] = path;
        writable[k] = 'bound';
        const v = this.in.evaluator.path(ctx.app, path);
        if (typeProblem(typeCtx, f.type, v) === undefined) define(props, k, v);
        else if (v !== null) diagnose('view.prop', `the state bound to ${k} has a value of the wrong type; it is not shown`);
      } else if (Object.hasOwn(outputs, k)) {
        binds[k] = joinPointer(pointer, 'bind', k);
        bindPaths[k] = path;
      }
    }
    const localStore = this.in.stores.local.get(key);
    for (const [k, f] of Object.entries(declared)) {
      if (!isObject(f) || f.bindable !== true || writable[k] !== undefined) continue;
      writable[k] = 'local';
      const seed = stableText(own(props, k) ?? null);
      seeds[k] = seed;
      const entry = localStore?.get(k);
      if (entry === undefined) continue;
      if (entry.seed === seed) define(props, k, entry.value);
      else localStore!.delete(k);
    }

    const childMode = iface.children ?? 'none';
    const childDefs = Array.isArray(def['children']) ? def['children'] : [];
    const childInsts: Instance[] = [];
    if (childMode !== 'none' && !hidden) {
      if (childMode === 'one' && childDefs.length > 1) diagnose('view.children', `${control} takes one child; the others are left out`);
      const usable = childMode === 'one' ? childDefs.slice(0, 1) : childDefs;
      usable.forEach((c, i) => childInsts.push(...this.expand(c, `${pointer}/children/${i}`, `${key}/children/${i}`, inst.locals, ctx)));
    }

    let memory = this.in.stores.memory.get(key);
    if (memory === undefined) {
      memory = {};
      if (model !== undefined) this.in.stores.memory.set(key, memory);
    }
    const modelNode: ModelNode = { key, control, contract, props, writable, memory };
    const slotNames = Object.keys(isObject(def['slots']) ? def['slots'] : {});
    let prepared: Prepared = {};
    if (model?.prepare !== undefined) {
      const labelOf = (c: Instance): string | null => this.panelLabel(c, ctx);
      const panels: PanelInfo[] = childInsts.map((c) => {
        let cached: string | null | undefined;
        return {
          get label(): string | null {
            if (cached === undefined) cached = labelOf(c);
            return cached;
          },
        };
      });
      try {
        prepared = model.prepare({ node: modelNode, panels, views: ctx.views, slots: slotNames, diagnose }) ?? {};
      } catch (e) {
        diagnose('view.model', `the model of ${control} failed: ${e instanceof Error ? e.message : String(e)}`);
        prepared = {};
      }
    }
    for (const [k, v] of Object.entries(prepared.props ?? {})) {
      if (v === undefined) delete props[k];
      else define(props, k, toJson(v));
    }
    if (Array.isArray(prepared.degraded)) degraded.push(...prepared.degraded.filter((d) => typeof d === 'string'));

    this.tokens(model, modelNode, declared, match, props, degraded, diagnose);
    const blocked = this.remote(model, declared, props, hidden, inst, ctx);

    const labelProp = contract.accessibility?.labelProp;
    const label = labelProp !== undefined && typeof props[labelProp] === 'string' ? (props[labelProp] as string) : null;
    const events = Object.keys(isObject(iface.events) ? iface.events : {});
    for (const [name, spec] of Object.entries(model?.events ?? {})) if (!events.includes(name) && isObject(spec) && isObject(spec.request)) events.push(name);
    const handlers = new Map<string, string>();
    for (const [name] of entries(own(def, 'on'))) {
      if (events.includes(name)) handlers.set(name, joinPointer(pointer, 'on', name));
      else if (replaced?.by === 'degradeTo') diagnose('view.control', `${control} has no ${name.slice(0, 64)} event; its handler is not reachable while the control is replaced`);
    }

    let problems: ViewProblem[] = [];
    if (model?.problems !== undefined) {
      try {
        problems = model.problems(modelNode).map((p) => ({ code: String(p.code), message: String(p.message) }));
      } catch (e) {
        diagnose('view.model', `the model of ${control} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (ctx.form !== null && !hidden && !disabled) ctx.form.push({ key, label, problems });
    }

    const childCtx: Ctx = { ...ctx, disabled, depth: ctx.depth + 1, form: model?.collectsInputs === true ? [] : ctx.form };
    const children: ViewNode[] = [];
    if (!hidden) {
      const picks = Array.isArray(prepared.panels) ? prepared.panels : childInsts.map((_, i) => i);
      for (const i of picks) {
        const c = childInsts[i];
        if (c !== undefined) children.push(...this.resolveInstance(c, childCtx));
      }
    }
    const slots: Record<string, ViewNode['slots'][string]> = {};
    if (!hidden && slotNames.length > 0) {
      if (model?.prepare === undefined) diagnose('view.slot', `no control model knows how to fill the slots of ${control}; they are left empty`);
      const counts = new Map<string, number>();
      for (const req of Array.isArray(prepared.slots) ? prepared.slots : []) {
        if (!isObject(req) || typeof req.slot !== 'string' || typeof req.id !== 'string') continue;
        const template = own(own(def, 'slots'), req.slot);
        if (!isObject(template)) continue;
        const n = (counts.get(req.slot) ?? 0) + 1;
        counts.set(req.slot, n);
        if (n > this.in.limits.maxInstances) {
          if (n === this.in.limits.maxInstances + 1) diagnose('view.limit', `the ${req.slot} slot has more than ${this.in.limits.maxInstances} instances; the rest are left out`);
          continue;
        }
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
          if (Object.hasOwn(binds, name) && Object.hasOwn(outputs, name)) this.writeOutput(ctx.app, key, name, binds[name]!, bindPaths[name]!, toJson(value), outputs[name]!.type, typeCtx, diagnose);
        }
      } catch (e) {
        diagnose('view.model', `the model of ${control} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    this.records.set(key, {
      key, app: ctx.app, part: ctx.part, pointer, control, match, ...(model === undefined ? {} : { model }), typeCtx, locals: inst.locals, view: ctx.view,
      props, writable, binds, seeds, events: new Set(events), handlers, hidden, disabled, memory, data: prepared.data, display, views: ctx.views,
    });
    return {
      key,
      pointer,
      part: [...ctx.part],
      id: this.nodeId(def, ctx),
      control,
      replaced,
      degraded,
      accessibility: { role: String(contract.accessibility?.role ?? 'generic'), label, keyboard: toJson(contract.accessibility?.keyboard ?? []) as NodeKeyboard },
      variant,
      props,
      hidden,
      disabled,
      events,
      handled: [...handlers.keys()],
      writable,
      problems,
      blocked,
      display,
      children,
      slots,
    };
  }

  private tokens(model: ControlModel | undefined, node: ModelNode, declared: Record<string, PropField>, match: ContractMatch<ControlContract>, props: Record<string, Json>, degraded: string[], diagnose: (c: string, m: string) => void): void {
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
        diagnose('view.model', `the model failed to list its tokens: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    for (const ref of refs) {
      const found = this.in.design.token(ref.group, ref.name);
      if (found === 'own') continue;
      if (found === 'default') {
        this.diag({ code: 'view.design', message: `the design system has no ${ref.group} token ${ref.name.slice(0, 64)}; the default design system's value is used` });
        continue;
      }
      const fallback = this.in.design.token(ref.group, ref.fallback) === 'none' ? null : ref.fallback;
      if (ref.path === '') define(props, ref.prop, fallback);
      else if (props[ref.prop] !== undefined) setAt(props[ref.prop]!, ref.path, fallback);
      const message = `there is no ${ref.group} token ${ref.name.slice(0, 64)}; ${fallback ?? 'nothing'} is used instead`;
      if (!degraded.includes(message)) degraded.push(message);
      diagnose('view.design', message);
    }
  }

  private decideEgress(app: App, key: string, address: string): { allowed: boolean; code: string } {
    let used = this.used.get(key);
    if (used === undefined) {
      used = new Set();
      this.used.set(key, used);
    }
    let decisions = this.in.stores.egress.get(key);
    if (decisions === undefined) {
      decisions = new Map();
      this.in.stores.egress.set(key, decisions);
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
          this.at(inst, ctx, 'view.egress', `the address in ${k} was refused (${d.code}); it is not loaded`);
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
        this.at(inst, ctx, 'view.egress', `no control model says where the addresses in ${k} are; the value is left out`);
        continue;
      }
      for (const path of paths) {
        const a = getAt(value, path);
        if (a === undefined || a === null) continue;
        const d = typeof a === 'string' ? this.decideEgress(ctx.app, inst.key, a) : { allowed: false, code: 'egress.denied' };
        if (!d.allowed) {
          setAt(value, path, null);
          blocked.push({ prop: k, path, code: d.code });
          this.at(inst, ctx, 'view.egress', `an address in ${k} was refused (${d.code}); it is not loaded`);
        }
      }
    }
    return blocked;
  }

  private writeOutput(app: App, key: string, name: string, pointer: string, path: string, value: Json, type: TypeRef, typeCtx: TypeContext, diagnose: (c: string, m: string) => void): void {
    if (typeProblem(typeCtx, type, value) !== undefined) {
      diagnose('view.output', `the output ${name} computed a value of the wrong type; it is not written`);
      return;
    }
    let last = this.in.stores.outputs.get(key);
    if (last === undefined) {
      last = new Map();
      this.in.stores.outputs.set(key, last);
    }
    const text = stableText(value);
    // Written only when the computed value changes, so a write that comes back as a state change cannot loop.
    if (last.get(name) === text) return;
    last.set(name, text);
    if (jsonEqual(this.in.evaluator.path(app, path), value)) return;
    this.writes.push({ app, key, pointer, value });
  }
}

type NodeKeyboard = ViewNode['accessibility']['keyboard'];

export function resolveView(input: ResolveInput): ResolveOutput & { used: Map<string, Set<string>> } {
  const run = new Run(input);
  const out = run.run();
  return { ...out, used: run.used };
}
