/**
 * The semantic check of a definition: schema validation, linking, then every
 * rule in spec/0.1/validation.md. Collects all diagnostics and never throws.
 */
import {
  ExprSyntaxError,
  FUNCTION_NAMES,
  LIST_MACRO_NAMES,
  RESERVED_WORDS,
  freeIdentifiers,
  functionsUsed,
  parse,
  parsePath,
  references,
  valueExpressions,
} from '@openappdefinition/expr';
import type { Expr } from '@openappdefinition/expr';
import { validateDocument } from '@openappdefinition/schema';
import type { DocumentKind } from '@openappdefinition/schema';
import { Diagnostics, sortDiagnostics } from './diagnostics.ts';
import type { Diagnostic } from './diagnostics.ts';
import { approximateSeconds, originOf, parseDuration } from './formats.ts';
import { capabilityContract, capabilityEvent, contract, link, splitContractRef, splitMemberRef } from './link.ts';
import type { Linked } from './link.ts';
import type { Definition, TypeRef } from './model.ts';
import { stateKind } from './model.ts';
import { joinPointer, pointerWithin } from './pointer.ts';
import type { Registry } from './registry.ts';
import { ROOT_NAMES, walkDefinition } from './sites.ts';
import type { SiteContext } from './sites.ts';
import {
  catalogTypeContext,
  checkTypeRef,
  checkTypes,
  definitionTypeContext,
  isListType,
  isRequiredField,
  resolveTypeRef,
  typeAtPath,
  validateValueIn,
} from './types.ts';
import type { ResolvedType, TypeContext } from './types.ts';
import { asArray, asObject, asString, dict, entriesOf, isObject, jsonShapeProblem, keysOf, own, setOwn } from './util.ts';
import type { Obj } from './util.ts';

export interface CheckResult {
  ok: boolean;
  diagnostics: Diagnostic[];
}

/** Documents nested deeper than this are refused before any other check. */
export const MAX_DOCUMENT_DEPTH = 256;

const KNOWN_FUNCTIONS = new Set<string>([...FUNCTION_NAMES, ...LIST_MACRO_NAMES, 'has', 'default']);
const EFFECTFUL = new Set(['random', 'uuid']);
const COMMON_PROPS: Record<string, TypeRef> = { variant: 'string', hidden: 'boolean', disabled: 'boolean' };

// Shared helpers

/** Runs schema validation and the document shape guard. Returns false when the document cannot be examined further. */
export function preflight(kind: DocumentKind, doc: unknown, diags: Diagnostics): boolean {
  const problem = jsonShapeProblem(doc, MAX_DOCUMENT_DEPTH);
  if (problem !== undefined) {
    diags.add('document.invalid', '', `the document ${problem}`);
    return false;
  }
  try {
    const { issues } = validateDocument(kind, doc);
    for (const issue of issues) diags.add('schema.invalid', issue.pointer, issue.message);
  } catch (e) {
    diags.add('schema.invalid', '', `schema validation could not run: ${e instanceof Error ? e.message : String(e)}`);
  }
  return isObject(doc);
}

/** The literal value of a dynamic value with `==` escapes removed, or `undefined` when it contains an expression. */
export function staticValue(value: unknown, depth = 0): { value: unknown } | undefined {
  if (depth > MAX_DOCUMENT_DEPTH) return undefined;
  if (typeof value === 'string') {
    if (value.startsWith('==')) return { value: value.slice(1) };
    if (value.startsWith('=')) return undefined;
    return { value };
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const s = staticValue(item, depth + 1);
      if (s === undefined) return undefined;
      out.push(s.value);
    }
    return { value: out };
  }
  if (isObject(value)) {
    const out: Obj = {};
    for (const key of Object.keys(value)) {
      const s = staticValue(value[key], depth + 1);
      if (s === undefined) return undefined;
      Object.defineProperty(out, key, { value: s.value, enumerable: true, writable: true, configurable: true });
    }
    return { value: out };
  }
  return { value };
}

function isExpressionString(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith('=') && !value.startsWith('==');
}

export function checkReservedName(name: string, pointer: string, diags: Diagnostics, what = 'name'): void {
  if (RESERVED_WORDS.has(name)) diags.add('name.reserved', pointer, `${what} ${JSON.stringify(name)} is a reserved word`);
}

/** Checks literal values against a type and reports `value.typeMismatch` at the offending value. */
export function checkLiteral(ctx: TypeContext, type: unknown, value: unknown, pointer: string, diags: Diagnostics, what: string): void {
  if (type === undefined) return;
  const s = staticValue(value);
  if (s === undefined) return;
  const r = resolveTypeRef(ctx, type as TypeRef);
  if (r.type === undefined) return;
  for (const issue of validateValueIn(ctx, type as TypeRef, s.value)) {
    diags.add('value.typeMismatch', pointer + issue.pointer, `${what}: ${issue.message}`);
  }
}

/** Checks a field map's types and defaults. */
export function checkFieldMap(ctx: TypeContext, fields: unknown, pointer: string, diags: Diagnostics, reserved = true): void {
  for (const [name, field] of entriesOf(fields)) {
    const p = joinPointer(pointer, name);
    if (reserved) checkReservedName(name, p, diags, 'field name');
    const type = own(field, 'type');
    checkTypeRef(ctx, type, `${p}/type`, diags);
    if (isObject(field) && Object.hasOwn(field, 'default')) {
      const r = resolveTypeRef(ctx, type as TypeRef);
      if (r.type !== undefined) {
        for (const issue of validateValueIn(ctx, type as TypeRef, field['default'])) {
          diags.add('value.typeMismatch', `${p}/default${issue.pointer}`, `default of ${name}: ${issue.message}`);
        }
      }
    }
  }
}

interface Edge {
  to: string;
  pointer: string;
}

/** Strongly connected components with a cycle, each reported once at its first member's first edge into it. */
export function findCycles(order: readonly string[], edges: Map<string, Edge[]>): { members: string[]; pointer: string }[] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];
  let counter = 0;
  for (const start of order) {
    if (index.has(start)) continue;
    const work: { node: string; i: number }[] = [{ node: start, i: 0 }];
    index.set(start, counter);
    low.set(start, counter++);
    stack.push(start);
    onStack.add(start);
    while (work.length > 0) {
      const frame = work[work.length - 1]!;
      const out = edges.get(frame.node) ?? [];
      if (frame.i < out.length) {
        const next = out[frame.i++]!.to;
        if (!edges.has(next) && !order.includes(next)) continue;
        if (!index.has(next)) {
          index.set(next, counter);
          low.set(next, counter++);
          stack.push(next);
          onStack.add(next);
          work.push({ node: next, i: 0 });
        } else if (onStack.has(next)) {
          low.set(frame.node, Math.min(low.get(frame.node)!, index.get(next)!));
        }
        continue;
      }
      work.pop();
      if (work.length > 0) {
        const parent = work[work.length - 1]!.node;
        low.set(parent, Math.min(low.get(parent)!, low.get(frame.node)!));
      }
      if (low.get(frame.node) === index.get(frame.node)) {
        const component: string[] = [];
        let member: string;
        do {
          member = stack.pop()!;
          onStack.delete(member);
          component.push(member);
        } while (member !== frame.node);
        components.push(component);
      }
    }
  }
  const result: { members: string[]; pointer: string }[] = [];
  for (const component of components) {
    const set = new Set(component);
    const cyclic = component.length > 1 || (edges.get(component[0]!) ?? []).some((e) => e.to === component[0]);
    if (!cyclic) continue;
    const first = order.find((n) => set.has(n)) ?? component[0]!;
    const edge = (edges.get(first) ?? []).find((e) => set.has(e.to));
    const members = order.filter((n) => set.has(n));
    result.push({ members, pointer: edge?.pointer ?? '' });
  }
  return result;
}

function tryParsePath(path: unknown): string[] | undefined {
  if (typeof path !== 'string') return undefined;
  try {
    return parsePath(path);
  } catch {
    return undefined;
  }
}

function durationProblem(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const d = parseDuration(value);
  if (d === undefined) return `${JSON.stringify(value)} is not an ISO 8601 duration`;
  if (approximateSeconds(d) <= 0) return `${JSON.stringify(value)} is not longer than zero`;
  return undefined;
}

// Sessions let included definitions be checked once, and keep cycles from recursing.

class Session {
  readonly done = new Map<string, Diagnostic[] | null>();
}

/**
 * Checks a definition: schema validation, then linking against `registry`,
 * then every semantic rule. Never throws: every problem, including malformed
 * input, is reported as a diagnostic. `ok` is true when no diagnostic is an
 * error.
 */
export function check(doc: unknown, registry: Registry): CheckResult & { linked?: Linked } {
  return checkInSession(doc, registry, new Session());
}

function checkInSession(doc: unknown, registry: Registry, session: Session): CheckResult & { linked?: Linked } {
  const diags = new Diagnostics();
  let linked: Linked | undefined;
  try {
    if (preflight('definition', doc, diags)) {
      const result = link(doc as Definition, registry);
      diags.addAll(result.diagnostics);
      linked = result.linked;
      if (linked !== undefined) new DefinitionChecker(linked, registry, diags, session).run();
    }
  } catch (e) {
    diags.add('document.invalid', '', `the document could not be checked: ${e instanceof Error ? e.message : String(e)}`);
  }
  const out: CheckResult & { linked?: Linked } = { ok: !diags.hasErrors, diagnostics: sortDiagnostics(diags.list) };
  if (linked !== undefined) out.linked = linked;
  return out;
}

interface UsedScope {
  capability: string;
  scope: string;
  pointer: string;
  what: string;
  /** For an event, the names of its payload fields. Absent for an operation. */
  payload?: string[];
}

interface RemoteUse {
  pointer: string;
  value: unknown;
  prop: string;
}

class DefinitionChecker {
  private readonly linked: Linked;
  private readonly def: Obj;
  private readonly registry: Registry;
  private readonly diags: Diagnostics;
  private readonly session: Session;
  private readonly tctx: TypeContext;

  private readonly state: Obj;
  private readonly actions: Obj;
  private readonly flows: Obj;
  private readonly parts: Obj;
  private readonly caps: Obj;
  private readonly grants: Obj;
  private readonly code: Obj;
  private readonly views: Obj;

  private readonly emitted = new Set<string>();
  private readonly usedScopes: UsedScope[] = [];
  private readonly remoteUses: RemoteUse[] = [];
  private readonly usedContracts = new Map<string, { pointer: string; catalogId: string; contract: Obj }>();
  private readonly actionEdges = new Map<string, Edge[]>();
  private readonly nodeIds = new Map<string, Set<string>>();
  private readonly exprCache = new Map<string, Expr | ExprSyntaxError>();

  constructor(linked: Linked, registry: Registry, diags: Diagnostics, session: Session) {
    this.linked = linked;
    this.def = linked.definition as unknown as Obj;
    this.registry = registry;
    this.diags = diags;
    this.session = session;
    this.tctx = definitionTypeContext(linked);
    this.state = asObject(own(this.def, 'state'));
    this.actions = asObject(own(this.def, 'actions'));
    this.flows = asObject(own(this.def, 'flows'));
    this.parts = asObject(own(this.def, 'parts'));
    this.caps = asObject(own(this.def, 'capabilities'));
    this.grants = asObject(own(this.def, 'grants'));
    this.code = asObject(own(this.def, 'code'));
    this.views = asObject(own(own(own(this.def, 'surfaces'), 'visual'), 'views'));
  }

  private add(code: string, pointer: string, message: string): void {
    this.diags.add(code, pointer, message);
  }

  run(): void {
    walkDefinition(this.linked, {
      step: (step) => {
        const name = asString(step['emit']);
        if (name !== undefined) this.emitted.add(name);
      },
    });
    this.names();
    this.types();
    walkDefinition(this.linked, {
      site: (site, ctx) => this.site(site.kind, site.value, site.pointer, ctx),
      step: (step, pointer, ctx) => this.step(step, pointer, ctx),
      node: (node, pointer, ctx) => this.node(node, pointer, ctx),
      local: (name, pointer) => {
        checkReservedName(name, pointer, this.diags, 'local name');
        if (ROOT_NAMES.includes(name)) this.add('name.shadowsRoot', pointer, `local name ${name} is an expression root name`);
      },
    });
    this.stateEntries();
    this.actionChecks();
    this.capabilityChecks();
    this.grantChecks();
    this.rules();
    this.flowChecks();
    this.partChecks();
    this.exportChecks();
    this.surfaceChecks();
    this.coverage();
    this.requiresCoverage();
    this.egress();
    this.background();
    this.includedDefinitions();
  }

  // Names

  private names(): void {
    const keyed = ['state', 'actions', 'rules', 'flows', 'code', 'capabilities', 'grants', 'parts', 'roles'];
    for (const section of keyed) {
      for (const name of keysOf(own(this.def, section))) checkReservedName(name, joinPointer(`/${section}`, name), this.diags);
    }
    const uses = own(this.def, 'uses');
    for (const alias of keysOf(own(uses, 'catalogs'))) checkReservedName(alias, joinPointer('/uses/catalogs', alias), this.diags, 'alias');
    for (const alias of keysOf(own(uses, 'definitions'))) checkReservedName(alias, joinPointer('/uses/definitions', alias), this.diags, 'alias');
    for (const view of Object.keys(this.views)) {
      const p = joinPointer('/surfaces/visual/views', view);
      if (view === 'back') this.add('name.reserved', p, 'no view may be named back; it is reserved for navigation');
      else checkReservedName(view, p, this.diags, 'view name');
    }
    for (const intent of keysOf(own(own(own(this.def, 'surfaces'), 'voice'), 'intents'))) {
      checkReservedName(intent, joinPointer('/surfaces/voice/intents', intent), this.diags, 'intent name');
    }
    for (const key of keysOf(own(own(this.def, 'exports'), 'inputs'))) checkReservedName(key, joinPointer('/exports/inputs', key), this.diags, 'input name');
    for (const [flowName, flow] of entriesOf(this.flows)) {
      for (const [stateName, st] of entriesOf(own(flow, 'states'))) {
        const sp = joinPointer('/flows', flowName, 'states', stateName);
        checkReservedName(stateName, sp, this.diags, 'flow state');
        for (const event of keysOf(own(st, 'on'))) checkReservedName(event, joinPointer(`${sp}/on`, event), this.diags, 'event name');
      }
    }
    for (const name of Object.keys(this.parts)) {
      if (Object.hasOwn(this.caps, name)) this.add('name.collision', joinPointer('/parts', name), `part ${name} has the same name as a capability alias`);
    }
  }

  // Types

  private types(): void {
    checkTypes(this.tctx, own(this.def, 'types'), '/types', this.diags);
    for (const [name, entry] of entriesOf(this.state)) checkTypeRef(this.tctx, own(entry, 'type'), joinPointer('/state', name, 'type'), this.diags);
    for (const [name, action] of entriesOf(this.actions)) {
      const p = joinPointer('/actions', name);
      checkFieldMap(this.tctx, own(action, 'input'), `${p}/input`, this.diags);
      if (own(action, 'output') !== undefined) checkTypeRef(this.tctx, own(action, 'output'), `${p}/output`, this.diags);
    }
    for (const [name, mod] of entriesOf(this.code)) {
      const p = joinPointer('/code', name);
      checkFieldMap(this.tctx, own(mod, 'input'), `${p}/input`, this.diags);
      if (own(mod, 'output') !== undefined) checkTypeRef(this.tctx, own(mod, 'output'), `${p}/output`, this.diags);
    }
    for (const [name, view] of entriesOf(this.views)) checkFieldMap(this.tctx, own(view, 'input'), joinPointer('/surfaces/visual/views', name, 'input'), this.diags);
  }

  private stateType(name: string): ResolvedType | undefined {
    return resolveTypeRef(this.tctx, own(own(this.state, name), 'type') as TypeRef).type;
  }

  // Expressions

  private parsed(source: string): Expr | ExprSyntaxError {
    let result = this.exprCache.get(source);
    if (result === undefined) {
      try {
        result = parse(source);
      } catch (e) {
        result = e instanceof ExprSyntaxError ? e : new ExprSyntaxError(e instanceof Error ? e.message : String(e), 0);
      }
      this.exprCache.set(source, result);
    }
    return result;
  }

  private site(kind: 'expression' | 'dynamic' | 'path', value: unknown, pointer: string, ctx: SiteContext): void {
    if (kind === 'path') {
      if (typeof value !== 'string') return;
      try {
        parsePath(value);
      } catch (e) {
        this.add('expression.syntax', pointer, `malformed path: ${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }
    if (kind === 'expression') {
      if (typeof value === 'string') this.expression(value, pointer, ctx);
      return;
    }
    for (const { pointer: inner, source } of valueExpressions(value)) this.expression(source, pointer + inner, ctx);
  }

  private expression(source: string, pointer: string, ctx: SiteContext): void {
    const expr = this.parsed(source);
    if (expr instanceof ExprSyntaxError) {
      this.add('expression.syntax', pointer, expr.message);
      return;
    }
    for (const id of freeIdentifiers(expr)) {
      if (ctx.roots.has(id) || ctx.locals.includes(id) || ctx.open) continue;
      this.add('expression.unknownRoot', pointer, `${id} is not available here; available: ${[...ctx.roots, ...ctx.locals].join(', ')}`);
    }
    for (const fn of functionsUsed(expr)) {
      if (EFFECTFUL.has(fn) && !ctx.effects) this.add('expression.effectNotAllowed', pointer, `${fn}() may be called only in expressions inside steps`);
      else if (!KNOWN_FUNCTIONS.has(fn)) this.add('expression.unknownFunction', pointer, `${fn} is not a function`);
    }
    for (const path of references(expr)) {
      const root = path[0]!;
      if (ctx.locals.includes(root) || !ctx.roots.has(root)) continue;
      this.reference(path, pointer, ctx);
    }
  }

  private reference(path: string[], pointer: string, ctx: SiteContext): void {
    const [root, first] = path;
    if (first === undefined) return;
    switch (root) {
      case 'state':
        if (!Object.hasOwn(this.state, first)) this.add('reference.unknownState', pointer, `state.${first} is not a state entry`);
        return;
      case 'sources':
        if (stateKind(own(this.state, first)) !== 'sourced' || !Object.hasOwn(this.state, first)) this.add('reference.notSourced', pointer, `sources.${first} is not a sourced state entry`);
        return;
      case 'flows': {
        const flow = own(this.flows, first);
        if (!isObject(flow) || Object.hasOwn(flow, 'over')) this.add('reference.unknownFlow', pointer, `flows.${first} is not a singleton flow`);
        return;
      }
      case 'capabilities':
        if (!Object.hasOwn(this.caps, first)) this.add('reference.unknownCapability', pointer, `capabilities.${first} is not a declared capability`);
        return;
      case 'parts': {
        if (!Object.hasOwn(this.parts, first)) {
          this.add('part.unknown', pointer, `parts.${first} is not a declared part`);
          return;
        }
        const second = path[2];
        if (second === undefined) return;
        if (second !== 'state') {
          this.add('part.notExported', pointer, `parts.${first} offers only state; parts.${first}.${second} does not exist`);
          return;
        }
        const name = path[3];
        const part = own(this.linked.parts, first) as Linked | undefined;
        if (name !== undefined && part !== undefined && !asArray(own(own(part.definition, 'exports'), 'state')).includes(name)) {
          this.add('part.notExported', pointer, `part ${first} does not export state ${name}`);
        }
        return;
      }
      case 'view': {
        if (ctx.view === undefined) return;
        if (!Object.hasOwn(asObject(own(own(this.views, ctx.view), 'input')), first)) {
          this.add('reference.unknownViewInput', pointer, `view.${first} is not an input of view ${ctx.view}`);
        }
        return;
      }
      case 'input': {
        const fields = this.inputFields(ctx);
        if (fields !== undefined && !Object.hasOwn(fields, first)) this.add('reference.unknownInput', pointer, `input.${first} is not a declared input field`);
        return;
      }
      default:
        return;
    }
  }

  /** The input fields visible as `input` at a position, or undefined when they cannot be known. */
  private inputFields(ctx: SiteContext): Obj | undefined {
    if (ctx.action !== undefined) return asObject(own(own(this.actions, ctx.action), 'input'));
    if (ctx.grant !== undefined) {
      const grant = own(this.grants, ctx.grant);
      const capability = asString(own(grant, 'capability'));
      if (capability === undefined) return undefined;
      const match = capabilityContract(this.linked, capability);
      if (match === undefined) return undefined;
      const scopes = asArray(own(grant, 'scopes'));
      const fields = dict<unknown>();
      for (const [, op] of entriesOf(own(match.contract.interface, 'operations'))) {
        if (scopes.includes(own(op, 'scope'))) for (const key of keysOf(own(op, 'input'))) setOwn(fields, key, true);
      }
      return fields;
    }
    return undefined;
  }

  // Steps

  private step(step: Obj, pointer: string, ctx: SiteContext): void {
    if (Object.hasOwn(step, 'set')) this.write(step['set'], `${pointer}/set`, ctx, false);
    else if (Object.hasOwn(step, 'append')) this.write(step['append'], `${pointer}/append`, ctx, true);
    else if (Object.hasOwn(step, 'remove')) this.write(step['remove'], `${pointer}/remove`, ctx, true);
    else if (Object.hasOwn(step, 'patch')) this.write(step['patch'], `${pointer}/patch`, ctx, Object.hasOwn(step, 'where'));
    else if (Object.hasOwn(step, 'call')) this.call(step, pointer);
    else if (Object.hasOwn(step, 'run')) this.runStep(step, pointer, ctx);
    else if (Object.hasOwn(step, 'code')) this.codeStep(step, pointer);
    else if (Object.hasOwn(step, 'send')) this.send(step, pointer);
    else if (Object.hasOwn(step, 'navigate')) this.navigate(step, pointer);
    else if (Object.hasOwn(step, 'emit')) {
      const name = asString(step['emit']);
      if (name !== undefined) checkReservedName(name, `${pointer}/emit`, this.diags, 'event name');
    }
  }

  /** Checks a write target (a step path or a binding). */
  private write(path: unknown, pointer: string, ctx: SiteContext, needList: boolean): void {
    const segs = tryParsePath(path);
    if (segs === undefined) return;
    let type: ResolvedType | undefined;
    if (segs[0] === 'item' && ctx.collectionFlow === true && ctx.flow !== undefined) {
      type = this.collectionElementType(ctx.flow);
      type = typeAtPath(type, segs.slice(1));
    } else if (segs[0] === 'state' && segs.length >= 2) {
      const name = segs[1]!;
      if (!Object.hasOwn(this.state, name)) {
        this.add('write.invalidTarget', pointer, `state.${name} is not a state entry`);
        return;
      }
      const kind = stateKind(this.state[name]);
      if (kind !== 'stored') {
        this.add('state.readonly', pointer, `state.${name} is ${kind} and cannot be written`);
        return;
      }
      type = typeAtPath(this.stateType(name), segs.slice(2));
    } else {
      const allowed = ctx.collectionFlow === true ? 'state.<entry> or item' : 'state.<entry>';
      this.add('write.invalidTarget', pointer, `${String(path)} is not writable here; a write target is ${allowed}`);
      return;
    }
    if (needList && isListType(type) === false) this.add('write.notList', pointer, `${String(path)} is not a list`);
  }

  private collectionElementType(flowName: string): ResolvedType | undefined {
    const segs = tryParsePath(own(own(own(this.flows, flowName), 'over'), 'collection'));
    if (segs === undefined || segs[0] !== 'state' || segs.length < 2) return undefined;
    let t = typeAtPath(this.stateType(segs[1]!), segs.slice(2));
    if (t?.kind === 'nullable') t = t.inner;
    return t?.kind === 'list' ? t.items : undefined;
  }

  /** Checks a literal input object against a field map. */
  private fields(fields: unknown, value: unknown, stepPointer: string, key: string, ctx: TypeContext, target: string): void {
    if (isExpressionString(value)) return;
    if (value !== undefined && !isObject(value)) return;
    const supplied = isObject(value) ? value : {};
    const base = `${stepPointer}/${key}`;
    const declared = asObject(fields);
    for (const name of Object.keys(supplied)) {
      const field = own(declared, name);
      if (!isObject(field)) {
        this.add('field.unknown', joinPointer(base, name), `${target} has no input field ${name}`);
        continue;
      }
      checkLiteral(ctx, field['type'], supplied[name], joinPointer(base, name), this.diags, `input field ${name} of ${target}`);
    }
    const missing = Object.keys(declared).filter((name) => isRequiredField(declared[name]) && !Object.hasOwn(supplied, name));
    if (missing.length > 0) {
      this.add('field.missing', value === undefined ? stepPointer : base, `${target} requires ${missing.join(', ')}`);
    }
  }

  private call(step: Obj, pointer: string): void {
    const ref = asString(step['call']);
    if (ref === undefined) return;
    this.useOperation(ref, `${pointer}/call`, (op, catCtx) => this.fields(own(op, 'input'), step['with'], pointer, 'with', catCtx, `operation ${ref}`));
  }

  /** Resolves `alias.operation`, records its scope for grant coverage and returns the operation. */
  private useOperation(ref: string, pointer: string, then?: (op: Obj, catCtx: TypeContext) => void): Obj | undefined {
    const parts = splitMemberRef(ref);
    if (parts === undefined) return undefined;
    if (!Object.hasOwn(this.caps, parts.alias)) {
      this.add('operation.unknown', pointer, `${parts.alias} is not a declared capability`);
      return undefined;
    }
    const match = capabilityContract(this.linked, parts.alias);
    if (match === undefined) return undefined;
    const op = own(own(match.contract.interface, 'operations'), parts.member);
    if (!isObject(op)) {
      this.add('operation.unknown', pointer, `capability ${parts.alias} (${String(own(this.caps[parts.alias], 'contract'))}) has no operation ${parts.member}`);
      return undefined;
    }
    const scope = asString(op['scope']);
    if (scope !== undefined) this.usedScopes.push({ capability: parts.alias, scope, pointer, what: `operation ${ref}` });
    then?.(op, catalogTypeContext(match.catalog));
    return op;
  }

  private runStep(step: Obj, pointer: string, ctx: SiteContext): void {
    const ref = asString(step['run']);
    if (ref === undefined) return;
    const dot = ref.indexOf('.');
    if (dot < 0) {
      const action = own(this.actions, ref);
      if (!isObject(action)) {
        this.add('action.unknown', `${pointer}/run`, `${ref} is not an action`);
        return;
      }
      if (ctx.action !== undefined) {
        const list = this.actionEdges.get(ctx.action) ?? [];
        list.push({ to: ref, pointer: `${pointer}/run` });
        this.actionEdges.set(ctx.action, list);
      }
      this.fields(action['input'], step['with'], pointer, 'with', this.tctx, `action ${ref}`);
      return;
    }
    const partName = ref.slice(0, dot);
    const actionName = ref.slice(dot + 1);
    if (!Object.hasOwn(this.parts, partName)) {
      this.add('part.unknown', `${pointer}/run`, `${partName} is not a declared part`);
      return;
    }
    const part = own(this.linked.parts, partName) as Linked | undefined;
    if (part === undefined) return;
    if (!asArray(own(own(part.definition, 'exports'), 'actions')).includes(actionName)) {
      this.add('part.notExported', `${pointer}/run`, `part ${partName} does not export action ${actionName}`);
      return;
    }
    const action = own(own(part.definition, 'actions'), actionName);
    if (isObject(action)) this.fields(action['input'], step['with'], pointer, 'with', definitionTypeContext(part), `action ${ref}`);
  }

  private codeStep(step: Obj, pointer: string): void {
    const name = asString(step['code']);
    if (name === undefined) return;
    const mod = own(this.code, name);
    if (!isObject(mod)) {
      this.add('code.unknown', `${pointer}/code`, `${name} is not a code module`);
      return;
    }
    this.fields(mod['input'], step['with'], pointer, 'with', this.tctx, `code module ${name}`);
  }

  private send(step: Obj, pointer: string): void {
    const flowName = asString(step['to']);
    const event = asString(step['send']);
    if (flowName === undefined || event === undefined) return;
    checkReservedName(event, `${pointer}/send`, this.diags, 'event name');
    const flow = own(this.flows, flowName);
    if (!isObject(flow)) {
      this.add('flow.unknown', `${pointer}/to`, `${flowName} is not a flow`);
      return;
    }
    const handled = Object.values(asObject(flow['states'])).some((st) => Object.hasOwn(asObject(own(st, 'on')), event));
    if (!handled) this.add('flow.unknownEvent', `${pointer}/send`, `no state of flow ${flowName} handles ${event}`);
    const collection = isObject(flow['over']);
    const hasKey = Object.hasOwn(step, 'key');
    if (collection && !hasKey) this.add('flow.keyMismatch', pointer, `flow ${flowName} is a collection flow, so send needs a key`);
    if (!collection && hasKey) this.add('flow.keyMismatch', `${pointer}/key`, `flow ${flowName} is a singleton flow, so send takes no key`);
  }

  private navigate(step: Obj, pointer: string): void {
    const target = asString(step['navigate']);
    if (target === undefined || target === 'back') return;
    const view = own(this.views, target);
    if (!isObject(view)) {
      this.add('view.unknown', `${pointer}/navigate`, `${target} is not a view`);
      return;
    }
    this.fields(view['input'], step['with'], pointer, 'with', this.tctx, `view ${target}`);
  }

  // Nodes

  private node(node: Obj, pointer: string, ctx: SiteContext): void {
    const id = asString(node['id']);
    if (id !== undefined && ctx.view !== undefined) {
      const ids = this.nodeIds.get(ctx.view) ?? new Set<string>();
      if (ids.has(id)) this.add('view.duplicateNodeId', `${pointer}/id`, `node id ${id} is used more than once in view ${ctx.view}`);
      ids.add(id);
      this.nodeIds.set(ctx.view, ids);
    }
    if (!Object.hasOwn(node, 'control')) {
      this.partNode(node, pointer);
      return;
    }
    const ref = asString(node['control']);
    if (ref === undefined) return;
    const split = splitContractRef(ref);
    if (split === undefined) return;
    if (!Object.hasOwn(asObject(own(own(this.def, 'uses'), 'catalogs')), split.alias)) {
      this.add('contract.unknown', `${pointer}/control`, `${split.alias} is not a catalog alias in uses.catalogs`);
      return;
    }
    if (!Object.hasOwn(this.linked.catalogs, split.alias)) return;
    const match = contract(this.linked, ref);
    if (match === undefined) {
      this.add('contract.unknown', `${pointer}/control`, `catalog ${split.alias} has no contract ${split.name}`);
      return;
    }
    if (match.contract.kind !== 'control') {
      this.add('contract.wrongKind', `${pointer}/control`, `${ref} is a ${String(match.contract.kind)} contract, not a control`);
      return;
    }
    const iface = asObject(match.contract.interface);
    const catCtx = catalogTypeContext(match.catalog);
    const contractKey = `${match.catalog.id}:${split.name}`;
    if (!this.usedContracts.has(contractKey)) this.usedContracts.set(contractKey, { pointer: `${pointer}/control`, catalogId: match.catalog.id, contract: match.contract as unknown as Obj });

    const declaredProps = asObject(iface['props']);
    const props = asObject(node['props']);
    const bind = asObject(node['bind']);
    for (const [name, value] of Object.entries(props)) {
      const p = joinPointer(`${pointer}/props`, name);
      const decl = own(declaredProps, name);
      if (isObject(decl)) {
        checkLiteral(catCtx, decl['type'], value, p, this.diags, `prop ${name}`);
        if (decl['remote'] === true) this.remoteUses.push({ pointer: p, value, prop: name });
      } else if (Object.hasOwn(COMMON_PROPS, name)) {
        checkLiteral(catCtx, COMMON_PROPS[name], value, p, this.diags, `prop ${name}`);
      } else {
        this.add('prop.unknown', p, `${ref} has no prop ${name}`);
      }
    }
    const missing = Object.keys(declaredProps).filter((name) => isRequiredField(declaredProps[name]) && !Object.hasOwn(props, name) && !Object.hasOwn(bind, name));
    if (missing.length > 0) this.add('prop.missing', pointer, `${ref} requires ${missing.join(', ')}`);

    const outputs = asObject(iface['outputs']);
    for (const [name, path] of Object.entries(bind)) {
      const p = joinPointer(`${pointer}/bind`, name);
      const decl = own(declaredProps, name);
      if (!(isObject(decl) && decl['bindable'] === true) && !Object.hasOwn(outputs, name)) {
        this.add('bind.invalid', p, `${ref} has no bindable prop or output ${name}`);
        continue;
      }
      this.write(path, p, { ...ctx, collectionFlow: false }, false);
    }
    const events = asObject(iface['events']);
    for (const name of keysOf(node['on'])) {
      if (!Object.hasOwn(events, name)) this.add('event.unknown', joinPointer(`${pointer}/on`, name), `${ref} has no event ${name}`);
    }
    const slots = asObject(iface['slots']);
    const filled = asObject(node['slots']);
    for (const name of Object.keys(filled)) {
      if (!Object.hasOwn(slots, name)) this.add('slot.unknown', joinPointer(`${pointer}/slots`, name), `${ref} has no slot ${name}`);
    }
    const missingSlots = Object.keys(slots).filter((name) => own(slots[name], 'required') === true && !Object.hasOwn(filled, name));
    if (missingSlots.length > 0) this.add('slot.missing', pointer, `${ref} requires the slot ${missingSlots.join(', ')}`);
    const children = asArray(node['children']);
    const mode = asString(iface['children']) ?? 'none';
    if (mode === 'none' && children.length > 0) this.add('node.children', `${pointer}/children`, `${ref} takes no children`);
    if (mode === 'one' && children.length > 1) this.add('node.children', `${pointer}/children/1`, `${ref} takes at most one child`);
  }

  private partNode(node: Obj, pointer: string): void {
    const name = asString(node['part']);
    const view = asString(node['view']);
    if (name === undefined || view === undefined) return;
    if (!Object.hasOwn(this.parts, name)) {
      this.add('part.unknown', `${pointer}/part`, `${name} is not a declared part`);
      return;
    }
    const part = own(this.linked.parts, name) as Linked | undefined;
    if (part !== undefined && !asArray(own(own(part.definition, 'exports'), 'views')).includes(view)) {
      this.add('part.notExported', `${pointer}/view`, `part ${name} does not export view ${view}`);
    }
  }

  // State

  private stateEntries(): void {
    const derived = Object.keys(this.state).filter((n) => stateKind(this.state[n]) === 'derived');
    const edges = new Map<string, Edge[]>();
    for (const name of derived) {
      const source = asString(own(this.state[name], 'derive'));
      if (source === undefined) continue;
      const expr = this.parsed(source);
      if (expr instanceof ExprSyntaxError) continue;
      const out: Edge[] = [];
      for (const path of references(expr)) {
        if (path[0] === 'state' && path[1] !== undefined && derived.includes(path[1])) out.push({ to: path[1], pointer: joinPointer('/state', name, 'derive') });
      }
      edges.set(name, out);
    }
    for (const cycle of findCycles(derived, edges)) {
      this.add('state.cycle', cycle.pointer, `derived state reads itself in a cycle: ${[...cycle.members, cycle.members[0]].join(' -> ')}`);
    }

    for (const [name, entry] of entriesOf(this.state)) {
      const p = joinPointer('/state', name);
      if (isObject(entry) && Object.hasOwn(entry, 'initial')) checkLiteral(this.tctx, entry['type'], entry['initial'], `${p}/initial`, this.diags, `initial value of ${name}`);
      const source = own(entry, 'source');
      if (!isObject(source)) continue;
      const call = asString(source['call']);
      if (call !== undefined) {
        const op = this.useOperation(call, `${p}/source/call`, (o, catCtx) => this.fields(own(o, 'input'), source['with'], `${p}/source`, 'with', catCtx, `operation ${call}`));
        if (op !== undefined && (op['effect'] !== 'read' || op['interactive'] === true)) {
          const why = op['effect'] !== 'read' ? `its effect is ${String(op['effect'])}` : 'it is interactive';
          this.add('state.sourceNotRead', `${p}/source/call`, `${call} cannot be a state source because ${why}`);
        }
      }
      const refresh = own(source, 'refresh');
      const every = own(refresh, 'every');
      const problem = durationProblem(every);
      if (problem !== undefined) this.add('duration.invalid', `${p}/source/refresh/every`, problem);
      asArray(own(refresh, 'on')).forEach((occasion, i) => {
        if (typeof occasion !== 'string' || occasion === 'open' || occasion === 'change') return;
        this.useCapabilityEvent(occasion, `${p}/source/refresh/on/${i}`);
      });
    }
  }

  /** Resolves `alias.event` for a capability; reports `event.unknown` and records the scope. Returns false when not a capability event. */
  private useCapabilityEvent(ref: string, pointer: string): boolean {
    const parts = splitMemberRef(ref);
    if (parts === undefined) return false;
    if (!Object.hasOwn(this.caps, parts.alias)) {
      this.add('event.unknown', pointer, `${parts.alias} is not a declared capability`);
      return true;
    }
    const match = capabilityContract(this.linked, parts.alias);
    if (match === undefined) return true;
    const found = capabilityEvent(this.linked, ref);
    if (found === undefined) {
      this.add('event.unknown', pointer, `capability ${parts.alias} has no event ${parts.member}`);
      return true;
    }
    const scope = asString(own(found.event, 'scope'));
    if (scope !== undefined) this.usedScopes.push({ capability: parts.alias, scope, pointer, what: `event ${ref}`, payload: keysOf(own(found.event, 'payload')) });
    return true;
  }

  // Actions

  private actionChecks(): void {
    for (const cycle of findCycles(Object.keys(this.actions), this.actionEdges)) {
      this.add('action.cycle', cycle.pointer, `actions run each other in a cycle: ${[...cycle.members, cycle.members[0]].join(' -> ')}`);
    }
  }

  private isInternal(name: string): boolean {
    return own(own(this.actions, name), 'internal') === true;
  }

  // Capabilities and grants

  private capabilityChecks(): void {
    const catalogs = asObject(own(own(this.def, 'uses'), 'catalogs'));
    for (const [alias, cap] of entriesOf(this.caps)) {
      const p = joinPointer('/capabilities', alias);
      const ref = asString(own(cap, 'contract'));
      const split = ref === undefined ? undefined : splitContractRef(ref);
      if (split === undefined) continue;
      if (!Object.hasOwn(catalogs, split.alias)) {
        this.add('contract.unknown', `${p}/contract`, `${split.alias} is not a catalog alias in uses.catalogs`);
        continue;
      }
      if (!Object.hasOwn(this.linked.catalogs, split.alias)) continue;
      const match = contract(this.linked, ref!);
      if (match === undefined) {
        this.add('contract.unknown', `${p}/contract`, `catalog ${split.alias} has no contract ${split.name}`);
        continue;
      }
      if (match.contract.kind !== 'capability') {
        this.add('contract.wrongKind', `${p}/contract`, `${ref} is a ${String(match.contract.kind)} contract, not a capability`);
        continue;
      }
      const key = `${match.catalog.id}:${split.name}`;
      if (!this.usedContracts.has(key)) this.usedContracts.set(key, { pointer: `${p}/contract`, catalogId: match.catalog.id, contract: match.contract as unknown as Obj });
      const config = own(cap, 'config');
      const fields = own(match.contract.interface, 'config');
      if (config === undefined || isObject(config)) {
        this.fields(fields, config, p, 'config', catalogTypeContext(match.catalog), `capability ${alias}`);
      }
    }
  }

  private capabilityGrants(alias: string): Obj[] {
    return Object.values(this.grants).filter((g): g is Obj => isObject(g) && g['capability'] === alias);
  }

  private grantChecks(): void {
    for (const [name, grant] of entriesOf(this.grants)) {
      const p = joinPointer('/grants', name);
      if (!isObject(grant)) continue;
      for (const key of ['duration'] as const) {
        const problem = durationProblem(grant[key]);
        if (problem !== undefined) this.add('duration.invalid', `${p}/${key}`, problem);
      }
      const ratePer = durationProblem(own(grant['rate'], 'per'));
      if (ratePer !== undefined) this.add('duration.invalid', `${p}/rate/per`, ratePer);
      if (Object.hasOwn(grant, 'capability')) {
        const alias = asString(grant['capability']);
        if (alias === undefined) continue;
        if (!Object.hasOwn(this.caps, alias)) {
          this.add('grant.unknownTarget', `${p}/capability`, `${alias} is not a declared capability`);
          continue;
        }
        const match = capabilityContract(this.linked, alias);
        if (match === undefined) continue;
        const declared = asObject(own(match.contract.interface, 'scopes'));
        asArray(grant['scopes']).forEach((scope, i) => {
          if (typeof scope === 'string' && !Object.hasOwn(declared, scope)) {
            this.add('grant.unknownScope', `${p}/scopes/${i}`, `capability ${alias} declares no scope ${scope}`);
          }
        });
      } else if (Object.hasOwn(grant, 'code')) {
        const mod = asString(grant['code']);
        if (mod !== undefined && !Object.hasOwn(this.code, mod)) this.add('grant.unknownTarget', `${p}/code`, `${mod} is not a code module`);
      }
    }
    const granted = new Set(Object.values(this.grants).map((g) => asString(own(g, 'code'))).filter((x): x is string => x !== undefined));
    for (const name of Object.keys(this.code)) {
      if (!granted.has(name)) this.add('code.noGrant', joinPointer('/code', name), `code module ${name} has no grant request naming it`);
    }
  }

  private coverage(): void {
    for (const use of this.usedScopes) {
      const covering = this.capabilityGrants(use.capability).filter((g) => asArray(g['scopes']).includes(use.scope));
      if (covering.length === 0) {
        this.add('grant.uncovered', use.pointer, `${use.what} needs scope ${use.scope}, which no grant request on ${use.capability} covers`);
        continue;
      }
      if (use.payload === undefined) continue;
      // A condition narrows events through their payload. When every covering
      // request reads a field the payload does not have, no event gets through.
      const missing = covering.map((g) => this.fieldsMissingFrom(g['where'], use.payload!));
      if (missing.every((m) => m.length > 0)) {
        this.add('grant.eventWithheld', use.pointer, `${use.what} is never delivered: the where of every grant request covering ${use.scope} reads input.${missing[0]![0]}, which the event payload does not carry`);
      }
    }
  }

  /** The `input` fields a grant condition reads that are not among `fields`. Empty when it cannot be told. */
  private fieldsMissingFrom(where: unknown, fields: string[]): string[] {
    if (typeof where !== 'string') return [];
    let expr: Expr;
    try {
      expr = parse(where);
    } catch {
      return [];
    }
    // A condition that tests for presence may be written to hold without the field.
    if (functionsUsed(expr).some((fn) => fn === 'has' || fn === 'default')) return [];
    const out: string[] = [];
    for (const path of references(expr)) {
      if (path[0] === 'input' && path.length > 1 && !fields.includes(path[1]!) && !out.includes(path[1]!)) out.push(path[1]!);
    }
    return out;
  }

  private requiresCoverage(): void {
    const caps = Object.keys(this.caps).map((alias) => ({ alias, match: capabilityContract(this.linked, alias) }));
    for (const [, used] of this.usedContracts) {
      for (const req of asArray(own(used.contract, 'requires'))) {
        const ref = asString(own(req, 'contract'));
        if (ref === undefined) continue;
        const colon = ref.lastIndexOf(':');
        const catalogId = colon >= 0 ? ref.slice(0, colon) : used.catalogId;
        const name = colon >= 0 ? ref.slice(colon + 1) : ref;
        const holders = caps.filter((c) => c.match !== undefined && c.match.catalog.id === catalogId && c.match.name === name);
        const covered = new Set<unknown>();
        for (const holder of holders) for (const g of this.capabilityGrants(holder.alias)) for (const s of asArray(g['scopes'])) covered.add(s);
        const missing = asArray(own(req, 'scopes')).filter((s) => !covered.has(s));
        if (missing.length > 0) {
          this.add('grant.requiresUncovered', used.pointer, `this contract requires ${catalogId}:${name} with scopes ${missing.join(', ')}, which no grant request covers`);
        }
      }
    }
  }

  private capabilitiesWithTrait(trait: string): { alias: string; config: unknown }[] {
    const out: { alias: string; config: unknown }[] = [];
    for (const alias of Object.keys(this.caps)) {
      const match = capabilityContract(this.linked, alias);
      if (match === undefined || !asArray(own(match.contract.interface, 'traits')).includes(trait)) continue;
      if (this.capabilityGrants(alias).length === 0) continue;
      out.push({ alias, config: own(this.caps[alias], 'config') });
    }
    return out;
  }

  private egress(): void {
    if (this.remoteUses.length === 0) return;
    const egress = this.capabilitiesWithTrait('egress');
    for (const use of this.remoteUses) {
      // Only a literal web address can be judged here. A computed value, or a
      // reference to content the host already holds, is settled when the host
      // loads it: without a matching grant the host refuses the request.
      const s = staticValue(use.value);
      if (s === undefined || typeof s.value !== 'string') continue;
      const origin = originOf(s.value);
      if (origin === undefined) continue;
      if (egress.length === 0) {
        this.add('egress.ungranted', use.pointer, `prop ${use.prop} names ${origin}, but no capability with the egress trait has a grant request`);
        continue;
      }
      const configured = egress.map((c) => {
        const o = own(c.config, 'origin');
        return typeof o === 'string' && !isExpressionString(o) ? originOf(o.startsWith('==') ? o.slice(1) : o) ?? null : undefined;
      });
      if (configured.some((o) => o === undefined)) continue;
      if (!configured.includes(origin)) {
        this.add('egress.originMismatch', use.pointer, `${origin} is not the origin of a granted egress capability (${configured.filter((o) => o !== null).join(', ') || 'none configured'})`);
      }
    }
  }

  private background(): void {
    if (this.capabilitiesWithTrait('background').length > 0) return;
    for (const [name, rule] of entriesOf(own(this.def, 'rules'))) {
      if (Object.hasOwn(asObject(own(rule, 'when')), 'every')) {
        this.add('trigger.noBackground', joinPointer('/rules', name, 'when', 'every'), 'without a grant on a background capability this rule runs only while a surface is active');
      }
    }
    for (const [flowName, flow] of entriesOf(this.flows)) {
      for (const [stateName, st] of entriesOf(own(flow, 'states'))) {
        for (const duration of keysOf(own(st, 'after'))) {
          this.add('trigger.noBackground', joinPointer('/flows', flowName, 'states', stateName, 'after', duration), 'without a grant on a background capability this timer fires only while a surface is active');
        }
      }
    }
  }

  // Rules

  private rules(): void {
    for (const [name, rule] of entriesOf(own(this.def, 'rules'))) {
      const when = asObject(own(rule, 'when'));
      const p = joinPointer('/rules', name, 'when');
      const event = asString(when['event']);
      if (event !== undefined) this.triggerEvent(event, `${p}/event`);
      const changes = asString(when['changes']);
      if (changes !== undefined) {
        const segs = tryParsePath(changes);
        if (segs !== undefined && (segs[0] !== 'state' || segs.length < 2 || !Object.hasOwn(this.state, segs[1]!))) {
          this.add('reference.unknownState', `${p}/changes`, `${changes} is not a path into a state entry`);
        }
      }
      const problem = durationProblem(when['every']);
      if (problem !== undefined) this.add('duration.invalid', `${p}/every`, problem);
    }
  }

  private triggerEvent(event: string, pointer: string): void {
    if (event.startsWith('action:')) {
      const name = event.slice(7);
      if (!Object.hasOwn(this.actions, name)) this.add('event.unknown', pointer, `${name} is not an action`);
      return;
    }
    if (event.startsWith('flow:')) {
      const name = event.slice(5);
      if (!Object.hasOwn(this.flows, name)) this.add('event.unknown', pointer, `${name} is not a flow`);
      return;
    }
    const member = splitMemberRef(event);
    if (member !== undefined) {
      if (Object.hasOwn(this.parts, member.alias) && !Object.hasOwn(this.caps, member.alias)) {
        const part = own(this.linked.parts, member.alias) as Linked | undefined;
        if (part !== undefined && !asArray(own(own(part.definition, 'exports'), 'events')).includes(member.member)) {
          this.add('part.notExported', pointer, `part ${member.alias} does not export event ${member.member}`);
        }
        return;
      }
      this.useCapabilityEvent(event, pointer);
      return;
    }
    if (!this.emitted.has(event)) this.add('event.unknown', pointer, `no step emits the app event ${event}`);
  }

  // Flows

  private flowChecks(): void {
    for (const [name, flow] of entriesOf(this.flows)) {
      const p = joinPointer('/flows', name);
      const states = asObject(own(flow, 'states'));
      const initial = asString(own(flow, 'initial'));
      if (initial !== undefined && !Object.hasOwn(states, initial)) this.add('flow.unknownState', `${p}/initial`, `${initial} is not a state of flow ${name}`);
      const next = new Map<string, string[]>();
      for (const [stateName, st] of Object.entries(states)) {
        const sp = joinPointer(`${p}/states`, stateName);
        const targets: string[] = [];
        const visit = (t: unknown, tp: string): void => {
          const to = asString(own(t, 'to'));
          if (to === undefined) return;
          targets.push(to);
          if (!Object.hasOwn(states, to)) this.add('flow.unknownState', `${tp}/to`, `${to} is not a state of flow ${name}`);
        };
        for (const [event, transitions] of entriesOf(own(st, 'on'))) {
          const tp = joinPointer(`${sp}/on`, event);
          if (Array.isArray(transitions)) transitions.forEach((t, i) => visit(t, `${tp}/${i}`));
          else visit(transitions, tp);
        }
        for (const [duration, t] of entriesOf(own(st, 'after'))) {
          const tp = joinPointer(`${sp}/after`, duration);
          const problem = durationProblem(duration);
          if (problem !== undefined) this.add('duration.invalid', tp, problem);
          visit(t, tp);
        }
        next.set(stateName, targets);
      }
      if (initial !== undefined && Object.hasOwn(states, initial)) {
        const reached = new Set<string>([initial]);
        const queue = [initial];
        while (queue.length > 0) {
          for (const to of next.get(queue.shift()!) ?? []) {
            if (!reached.has(to) && Object.hasOwn(states, to)) {
              reached.add(to);
              queue.push(to);
            }
          }
        }
        for (const stateName of Object.keys(states)) {
          if (!reached.has(stateName)) this.add('flow.unreachable', joinPointer(`${p}/states`, stateName), `state ${stateName} cannot be reached from ${initial}`);
        }
      }
      const over = own(flow, 'over');
      if (isObject(over)) {
        const collection = over['collection'];
        const segs = tryParsePath(collection);
        if (segs === undefined) continue;
        const cp = `${p}/over/collection`;
        if (segs[0] !== 'state' || segs.length < 2 || !Object.hasOwn(this.state, segs[1]!)) {
          this.add('flow.invalidCollection', cp, `${String(collection)} is not a path to a state entry`);
        } else if (stateKind(this.state[segs[1]!]) !== 'stored') {
          this.add('flow.invalidCollection', cp, `${String(collection)} is not stored state`);
        } else if (isListType(typeAtPath(this.stateType(segs[1]!), segs.slice(2))) === false) {
          this.add('flow.invalidCollection', cp, `${String(collection)} is not a list`);
        }
      }
    }
  }

  // Parts

  private partChecks(): void {
    const aliases = asObject(own(own(this.def, 'uses'), 'definitions'));
    for (const [name, part] of entriesOf(this.parts)) {
      const p = joinPointer('/parts', name);
      const alias = asString(own(part, 'definition'));
      if (alias !== undefined && !Object.hasOwn(aliases, alias)) {
        this.add('part.unknownDefinition', `${p}/definition`, `${alias} is not an alias in uses.definitions`);
        continue;
      }
      const linkedPart = own(this.linked.parts, name) as Linked | undefined;
      if (linkedPart === undefined) continue;
      const pdef = linkedPart.definition as unknown as Obj;
      const inputs = asObject(own(own(pdef, 'exports'), 'inputs'));
      for (const key of keysOf(own(part, 'with'))) {
        if (!Object.hasOwn(inputs, key)) this.add('part.notExported', joinPointer(`${p}/with`, key), `part ${name} does not export input ${key}`);
      }
      const partCaps = asObject(own(pdef, 'capabilities'));
      for (const [childAlias, parentAlias] of entriesOf(own(part, 'capabilities'))) {
        const cp = joinPointer(`${p}/capabilities`, childAlias);
        if (!Object.hasOwn(partCaps, childAlias)) {
          this.add('part.capabilityUnknown', cp, `part ${name} has no capability ${childAlias}`);
          continue;
        }
        if (typeof parentAlias !== 'string' || !Object.hasOwn(this.caps, parentAlias)) {
          this.add('part.capabilityUnknown', cp, `${String(parentAlias)} is not a capability of this definition`);
          continue;
        }
        const child = capabilityContract(linkedPart, childAlias);
        const parent = capabilityContract(this.linked, parentAlias);
        if (child === undefined || parent === undefined) continue;
        const major = (v: unknown): string => String(v).split('.')[0] ?? '';
        if (child.catalog.id !== parent.catalog.id || child.name !== parent.name || major(child.catalog.version) !== major(parent.catalog.version)) {
          this.add('part.capabilityMismatch', cp, `part capability ${childAlias} uses ${child.catalog.id}:${child.name} ${child.catalog.version}, but ${parentAlias} uses ${parent.catalog.id}:${parent.name} ${parent.catalog.version}`);
        }
      }
      const partGrants = asObject(own(pdef, 'grants'));
      for (const [grantName, adjustment] of entriesOf(own(part, 'grants'))) {
        const gp = joinPointer(`${p}/grants`, grantName);
        const original = own(partGrants, grantName);
        if (!isObject(original)) {
          this.add('part.grantUnknown', gp, `part ${name} has no grant request ${grantName}`);
          continue;
        }
        if (!isObject(adjustment)) continue;
        this.attenuation(original, adjustment, gp);
      }
    }
  }

  private attenuation(original: Obj, adjustment: Obj, pointer: string): void {
    const isCode = !Object.hasOwn(original, 'capability');
    if (isCode && Object.hasOwn(adjustment, 'scopes')) this.add('part.grantWidens', `${pointer}/scopes`, 'a code grant request has no scopes to narrow');
    if (isCode && Object.hasOwn(adjustment, 'where')) this.add('part.grantWidens', `${pointer}/where`, 'a code grant request takes no where');
    if (!isCode) {
      const allowed = asArray(original['scopes']);
      asArray(adjustment['scopes']).forEach((scope, i) => {
        if (!allowed.includes(scope)) this.add('part.grantWidens', `${pointer}/scopes/${i}`, `scope ${String(scope)} was not requested by the part`);
      });
    }
    const rate = asObject(adjustment['rate']);
    const ratePer = durationProblem(rate['per']);
    if (ratePer !== undefined) this.add('duration.invalid', `${pointer}/rate/per`, ratePer);
    const per = (r: unknown): number | undefined => {
      const d = parseDuration(String(own(r, 'per')));
      const count = own(r, 'count');
      if (d === undefined || typeof count !== 'number') return undefined;
      const seconds = approximateSeconds(d);
      return seconds > 0 ? count / seconds : undefined;
    };
    if (isObject(original['rate']) && isObject(adjustment['rate'])) {
      const a = per(adjustment['rate']);
      const o = per(original['rate']);
      if (a !== undefined && o !== undefined && a > o) this.add('part.grantWidens', `${pointer}/rate`, 'the rate is higher than the part requested');
    }
    const durationProblemText = durationProblem(adjustment['duration']);
    if (durationProblemText !== undefined) this.add('duration.invalid', `${pointer}/duration`, durationProblemText);
    if (typeof original['duration'] === 'string' && typeof adjustment['duration'] === 'string') {
      const a = parseDuration(adjustment['duration']);
      const o = parseDuration(original['duration']);
      if (a !== undefined && o !== undefined && approximateSeconds(a) > approximateSeconds(o)) {
        this.add('part.grantWidens', `${pointer}/duration`, 'the duration is longer than the part requested');
      }
    }
  }

  private includedDefinitions(): void {
    const root = this.diags.list;
    for (const [name, part] of entriesOf(this.parts)) {
      const alias = asString(own(part, 'definition'));
      const linkedPart = own(this.linked.parts, name) as Linked | undefined;
      if (alias === undefined || linkedPart === undefined) continue;
      const pointer = joinPointer('/uses/definitions', alias);
      if (root.some((d) => d.severity === 'error' && pointerWithin(d.pointer, pointer))) continue;
      const key = `${String(own(linkedPart.definition, 'id'))}@${String(own(linkedPart.definition, 'version'))}`;
      let result = this.session.done.get(key);
      if (result === null) continue;
      if (result === undefined) {
        this.session.done.set(key, null);
        result = checkInSession(linkedPart.definition, this.registry, this.session).diagnostics;
        this.session.done.set(key, result);
      }
      const errors = result.filter((d) => d.severity === 'error');
      if (errors.length > 0) {
        const sample = errors.slice(0, 3).map((d) => `${d.code} at ${d.pointer || '/'}`).join('; ');
        this.add('part.invalid', pointer, `included definition ${key} has ${errors.length} error(s): ${sample}`);
      }
    }
  }

  // Exports

  private exportChecks(): void {
    const exports = own(this.def, 'exports');
    for (const [key, path] of entriesOf(own(exports, 'inputs'))) {
      const p = joinPointer('/exports/inputs', key);
      const segs = tryParsePath(path);
      if (segs === undefined) continue;
      if (segs[0] === 'state' && segs.length >= 2 && !Object.hasOwn(this.state, segs[1]!)) {
        this.add('export.unknown', p, `state.${segs[1]} is not a state entry`);
      } else if (segs[0] !== 'state' || segs.length < 2 || stateKind(this.state[segs[1]!]) !== 'stored') {
        this.add('export.notStored', p, `${String(path)} is not a path to stored state`);
      }
    }
    asArray(own(exports, 'state')).forEach((name, i) => {
      if (typeof name === 'string' && !Object.hasOwn(this.state, name)) this.add('export.unknown', `/exports/state/${i}`, `${name} is not a state entry`);
    });
    asArray(own(exports, 'actions')).forEach((name, i) => {
      if (typeof name !== 'string') return;
      if (!Object.hasOwn(this.actions, name)) this.add('export.unknown', `/exports/actions/${i}`, `${name} is not an action`);
      else if (this.isInternal(name)) this.add('action.internal', `/exports/actions/${i}`, `${name} is internal and cannot be exported`);
    });
    asArray(own(exports, 'events')).forEach((name, i) => {
      if (typeof name === 'string' && !this.emitted.has(name)) this.add('export.unknown', `/exports/events/${i}`, `no step emits the app event ${name}`);
    });
    asArray(own(exports, 'views')).forEach((name, i) => {
      if (typeof name === 'string' && !Object.hasOwn(this.views, name)) this.add('export.unknown', `/exports/views/${i}`, `${name} is not a view`);
    });
  }

  // Surfaces

  private surfaceChecks(): void {
    const surfaces = own(this.def, 'surfaces');
    const visual = own(surfaces, 'visual');
    const start = asString(own(visual, 'start'));
    if (start !== undefined && !Object.hasOwn(this.views, start)) this.add('view.unknown', '/surfaces/visual/start', `${start} is not a view`);

    const agent = own(surfaces, 'agent');
    const tools = own(agent, 'tools');
    // Excluding an internal action is harmless, so only include and describe must name public actions.
    const actionName = (name: unknown, pointer: string, exposes: boolean): void => {
      if (typeof name !== 'string') return;
      if (!Object.hasOwn(this.actions, name)) this.add('surface.unknownName', pointer, `${name} is not an action`);
      else if (exposes && this.isInternal(name)) this.add('action.internal', pointer, `${name} is internal and is never a tool`);
    };
    for (const list of ['include', 'exclude']) asArray(own(tools, list)).forEach((name, i) => actionName(name, `/surfaces/agent/tools/${list}/${i}`, list === 'include'));
    for (const name of keysOf(own(tools, 'describe'))) actionName(name, joinPointer('/surfaces/agent/tools/describe', name), true);
    const resources = own(agent, 'resources');
    for (const list of ['include', 'exclude']) {
      asArray(own(resources, list)).forEach((name, i) => {
        if (typeof name === 'string' && !Object.hasOwn(this.state, name)) this.add('surface.unknownName', `/surfaces/agent/resources/${list}/${i}`, `${name} is not a state entry`);
      });
    }
    asArray(own(own(agent, 'events'), 'include')).forEach((name, i) => {
      if (typeof name !== 'string') return;
      const p = `/surfaces/agent/events/include/${i}`;
      if (name.startsWith('flow:')) {
        if (!Object.hasOwn(this.flows, name.slice(5))) this.add('surface.unknownName', p, `${name.slice(5)} is not a flow`);
      } else if (!this.emitted.has(name)) {
        this.add('surface.unknownName', p, `no step emits the app event ${name}`);
      }
    });

    for (const [intentName, intent] of entriesOf(own(own(surfaces, 'voice'), 'intents'))) {
      const p = joinPointer('/surfaces/voice/intents', intentName);
      const action = asString(own(intent, 'action'));
      if (action === undefined) continue;
      if (!Object.hasOwn(this.actions, action)) {
        this.add('action.unknown', `${p}/action`, `${action} is not an action`);
        continue;
      }
      if (this.isInternal(action)) this.add('action.internal', `${p}/action`, `${action} is internal and cannot be a voice intent`);
      const inputs = asObject(own(this.actions[action], 'input'));
      asArray(own(intent, 'examples')).forEach((example, i) => {
        if (typeof example !== 'string') return;
        for (const m of example.matchAll(/\{([^{}]*)\}/g)) {
          if (!Object.hasOwn(inputs, m[1]!)) this.add('voice.unknownSlot', `${p}/examples/${i}`, `{${m[1]}} is not an input field of ${action}`);
        }
      });
    }
  }
}

