/**
 * The semantic check of a definition: schema validation, linking, then every
 * rule in spec/0.2/validation.md. Collects all diagnostics and never throws.
 */
import {
  ExprSyntaxError,
  FUNCTION_NAMES,
  GLOBAL_MACRO_NAMES,
  LIST_MACRO_NAMES,
  RESERVED_WORDS,
  freeIdentifiers,
  functionsUsed,
  isKnown,
  parse,
  parsePath,
  references,
  ANY,
  BOOLEAN,
  STRING,
  checkExpression as typeExpression,
  checkPath as typePath,
  describeType,
  jsonType,
  listOf,
  mapOf,
} from '@openappdefinition/expr';
import type { CallExpr, Expr, MapType, PathSegment, StaticType, TypeProblem, TypedCall } from '@openappdefinition/expr';
import { specVersion, validateDocument, versionMarkers } from '@openappdefinition/schema';
import type { DocumentKind } from '@openappdefinition/schema';
import { beyondFloor, checkAssetData, looksLikeAssetRef, parseAssetRef } from './assets.ts';
import { LocalizationChecker } from './check-localization.ts';
import { Diagnostics, sortDiagnostics } from './diagnostics.ts';
import type { Diagnostic } from './diagnostics.ts';
import { DONE_MAX_CHARS, oneLineMessage } from './done.ts';
import { approximateSeconds, originOf, parseDuration } from './formats.ts';
import { capabilityContract, capabilityEvent, catalogContext, catalogContract, contract, linkWithin, splitContractRef, splitMemberRef } from './link.ts';
import { CarriedCopies, FORMAT_ID_PREFIX, copyKind, includedBeyondFloor, isFormatId } from './carried.ts';
import { parseVersion } from './semver.ts';
import type { Linked } from './link.ts';
import type { Catalog, Definition, TypeRef } from './model.ts';
import { declaredSections, isNavigationGroup, stateKind, stepKind } from './model.ts';
import { escapePointerToken, joinPointer } from './pointer.ts';
import type { Registry } from './registry.ts';
import { ROOT_NAMES, walkDefinition } from './sites.ts';
import type { LocalBinding, LocalScope, SiteContext } from './sites.ts';
import {
  PatternBudget,
  checkTypeRef,
  checkTypes,
  definitionTypeContext,
  elementTypeOf,
  isRequiredField,
  knownValues,
  resolveTypeRef,
  staticTypes,
  typeAtPath,
  checkPartial,
  checkValue,
} from './types.ts';
import type { ResolvedType, StaticTypes, TypeContext, ValueIssue } from './types.ts';
import { DefinitionTypes, elementOf, typeAtNames, unionMany } from './typing.ts';
import { checkPersonWaits } from './waits.ts';
import { asArray, asObject, asString, dict, entriesOf, isObject, jsonShapeProblem, keysOf, own, setOwn } from './util.ts';
import type { Obj } from './util.ts';

export interface CheckResult {
  ok: boolean;
  diagnostics: Diagnostic[];
}

/** Documents nested deeper than this are refused before any other check. */
export const MAX_DOCUMENT_DEPTH = 256;

const KNOWN_FUNCTIONS = new Set<string>([...FUNCTION_NAMES, ...LIST_MACRO_NAMES, ...GLOBAL_MACRO_NAMES]);
const EFFECTFUL = new Set(['random', 'uuid']);
const QUESTIONS = new Set(['can', 'canSend']);
const TEXTS: ReadonlySet<string> = new Set(['t']);
const COMMON_PROPS: Record<string, TypeRef> = { variant: 'string', hidden: 'boolean', disabled: 'boolean' };
/** The core catalog, whose heading and tabs the warnings about view titles and tab names concern. */
const CORE_CATALOG_ID = 'org.openappdefinition.core';
/** The only step kinds a visual event handler may hold, at any depth; outside effects, flow events and app events start in an action. */
const HANDLER_STEPS: ReadonlySet<string> = new Set(['set', 'append', 'remove', 'patch', 'let', 'if', 'each', 'navigate', 'refresh', 'run']);

// Shared helpers

/**
 * Runs the document shape guard, the version check and schema validation.
 * Returns false when the document cannot be examined further: it is not JSON
 * data, not an object, or of a version this implementation does not read.
 */
export function preflight(kind: DocumentKind, doc: unknown, diags: Diagnostics): boolean {
  const problem = jsonShapeProblem(doc, MAX_DOCUMENT_DEPTH);
  if (problem !== undefined) {
    diags.add('document.invalid', '', `the document ${problem}`);
    return false;
  }
  const marker = versionMarkers[kind];
  if (isObject(doc) && Object.hasOwn(doc, marker) && doc[marker] !== specVersion) {
    diags.add('document.version', `/${escapePointerToken(marker)}`, versionMessage(marker, doc[marker]));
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

function versionMessage(marker: string, value: unknown): string {
  const reads = `this validator reads OAD ${specVersion} only`;
  if (value === '0.1') return `the document is OAD 0.1 and ${reads}; run \`oad upgrade <file>\` to rewrite it as ${specVersion}`;
  if (typeof value === 'string') return `the document is OAD ${value.length > 40 ? `${value.slice(0, 40)}...` : value} and ${reads}`;
  return `${marker} must be the version string "${specVersion}"; ${reads}`;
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

function codePoints(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

export function checkReservedName(name: string, pointer: string, diags: Diagnostics, what = 'name'): void {
  if (RESERVED_WORDS.has(name)) diags.add('name.reserved', pointer, `${what} ${JSON.stringify(name)} is a reserved word`);
}

/** Checks a literal value against a type and reports `value.typeMismatch` at the offending value. */
export function checkLiteral(ctx: TypeContext, type: unknown, value: unknown, pointer: string, diags: Diagnostics, what: string, patterns: PatternBudget): void {
  if (type === undefined) return;
  const s = staticValue(value);
  if (s === undefined) return;
  const r = resolveTypeRef(ctx, type as TypeRef);
  if (r.type === undefined) return;
  reportValueIssues(checkValue(r.type, s.value, patterns), pointer, diags, what);
}

/** Checks a field map's types and defaults. */
/**
 * Reports value issues as `value.typeMismatch`. An issue that comes from a
 * type made only of references that lead back to themselves is left out:
 * the type itself is reported (`type.cycle`), and its literals would only
 * repeat it.
 */
function reportValueIssues(issues: readonly ValueIssue[], pointer: string, diags: Diagnostics, what: string): void {
  for (const issue of issues) if (issue.reason !== 'cycle') diags.add('value.typeMismatch', pointer + issue.pointer, `${what}: ${issue.message}`);
}

export function checkFieldMap(ctx: TypeContext, fields: unknown, pointer: string, diags: Diagnostics, reserved: boolean, patterns: PatternBudget): void {
  for (const [name, field] of entriesOf(fields)) {
    const p = joinPointer(pointer, name);
    if (reserved) checkReservedName(name, p, diags, 'field name');
    const type = own(field, 'type');
    checkTypeRef(ctx, type, `${p}/type`, diags);
    if (isObject(field) && Object.hasOwn(field, 'default')) {
      const r = resolveTypeRef(ctx, type as TypeRef);
      if (r.type !== undefined) reportValueIssues(checkValue(r.type, field['default'], patterns), `${p}/default`, diags, `default of ${name}`);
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
  const known = new Set(order);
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
        if (!edges.has(next) && !known.has(next)) continue;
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
  const position = new Map<string, number>();
  order.forEach((n, i) => position.set(n, i));
  const result: { members: string[]; pointer: string }[] = [];
  for (const component of components) {
    const set = new Set(component);
    const cyclic = component.length > 1 || (edges.get(component[0]!) ?? []).some((e) => e.to === component[0]);
    if (!cyclic) continue;
    const members = component.filter((n) => position.has(n)).sort((a, b) => position.get(a)! - position.get(b)!);
    const first = members[0] ?? component[0]!;
    const edge = (edges.get(first) ?? []).find((e) => set.has(e.to));
    result.push({ members, pointer: edge?.pointer ?? '' });
  }
  return result;
}

function durationProblem(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const d = parseDuration(value);
  if (d === undefined) return `${JSON.stringify(value)} is not an ISO 8601 duration`;
  if (approximateSeconds(d) <= 0) return `${JSON.stringify(value)} is not longer than zero`;
  return undefined;
}

/** Every call in an expression of a global function whose name is in `names`, such as `can` and `canSend`. */
function callsOf(expr: Expr, names: ReadonlySet<string>, out: CallExpr[] = [], depth = 0): CallExpr[] {
  if (depth > 256) return out;
  const next = (e: Expr): void => void callsOf(e, names, out, depth + 1);
  switch (expr.kind) {
    case 'call':
      if (names.has(expr.name)) out.push(expr);
      expr.args.forEach(next);
      break;
    case 'method':
      next(expr.target);
      expr.args.forEach(next);
      break;
    case 'member':
      next(expr.target);
      break;
    case 'index':
      next(expr.target);
      next(expr.index);
      break;
    case 'macro':
      next(expr.target);
      next(expr.body);
      break;
    case 'let':
      next(expr.value);
      next(expr.body);
      break;
    case 'has':
      next(expr.path);
      break;
    case 'default':
      next(expr.value);
      next(expr.fallback);
      break;
    case 'unary':
      next(expr.operand);
      break;
    case 'binary':
      next(expr.left);
      next(expr.right);
      break;
    case 'conditional':
      next(expr.test);
      next(expr.consequent);
      next(expr.alternate);
      break;
    case 'list':
      expr.items.forEach(next);
      break;
    case 'map':
      for (const e of expr.entries) next(e.value);
      break;
    case 'template':
      expr.values.forEach(next);
      break;
    default:
      break;
  }
  return out;
}

/** A copy of a context with some fields changed, keeping what it shares with the walk. */
function derived(ctx: SiteContext, change: Partial<SiteContext>): SiteContext {
  return Object.assign(Object.create(Object.getPrototypeOf(ctx) as object) as SiteContext, ctx, change);
}

/** Names for a message: at most ten, then how many more. */
export function listNames(names: readonly string[], max = 10): string {
  if (names.length <= max) return names.join(', ');
  return `${names.slice(0, max).join(', ')} and ${names.length - max} more`;
}

/** The number of single-character insertions, deletions and substitutions that turn one name into the other, ignoring case. */
function editDistance(a: string, b: string): number {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  let row = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const next = [i];
    for (let j = 1; j <= y.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[y.length]!;
}

/** How many props a `prop.unknown` message names in full; a control with more gets the nearest by spelling. */
const PROPS_NAMED_IN_FULL = 16;

/**
 * The end of a `prop.unknown` message, so that a guessed name is answered
 * with the right one in the same line: every prop the control declares when
 * there are at most sixteen, otherwise the three nearest to `name` by spelling.
 */
function propsOfControl(declared: readonly string[], name: string): string {
  if (declared.length === 0) return 'it has no props of its own';
  if (declared.length <= PROPS_NAMED_IN_FULL) return `its props are ${declared.join(', ')}`;
  return `the nearest by spelling of its ${declared.length} props are ${nearestBySpelling(declared, name).join(', ')}`;
}

/** The three names of a list nearest to `name` by spelling, in the list's order where they are as near. */
export function nearestBySpelling(names: readonly string[], name: string): string[] {
  return names
    .map((n, i) => ({ n, i, d: editDistance(name.slice(0, 200), n.slice(0, 200)) }))
    .sort((p, q) => p.d - q.d || p.i - q.i)
    .slice(0, 3)
    .map((p) => p.n);
}

/** Whether a prop's declared type is plain text a person reads: a string with no fixed values, pattern or format. */
function shownType(type: unknown): boolean {
  if (type === 'string' || type === 'string?') return true;
  if (!isObject(type) || type['type'] !== 'string') return false;
  return !Object.hasOwn(type, 'enum') && !Object.hasOwn(type, 'const') && !Object.hasOwn(type, 'pattern') && !Object.hasOwn(type, 'format') && !Object.hasOwn(type, 'known');
}

/** Whether a label names something: an expression, or a literal text that is not blank. */
function namesSomething(value: unknown): boolean {
  if (value === undefined) return false;
  const s = staticValue(value);
  return s === undefined || (typeof s.value === 'string' && s.value.trim() !== '');
}

/**
 * Whether two dynamic values say the same: two literal texts equal after
 * trimming and without regard to case, or the same expression.
 */
function saysTheSame(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const sa = staticValue(a);
  const sb = staticValue(b);
  if (sa === undefined || sb === undefined) return sa === undefined && sb === undefined && a.slice(1).trim() === b.slice(1).trim();
  return typeof sa.value === 'string' && typeof sb.value === 'string' && sa.value.trim().toLowerCase() === sb.value.trim().toLowerCase();
}

const MARKDOWN_STRONG = /(?<![A-Za-z0-9*\\])\*\*[^\s*][^*\n]{0,200}?(?<=[^\s*])\*\*(?![A-Za-z0-9*])|(?<![A-Za-z0-9*\\])\*\*[^\s*]\*\*(?![A-Za-z0-9*])/;
const MARKDOWN_LINK = /\[[^\]\n]{1,200}\]\((?:https?:\/\/|mailto:)[^\s()]{1,2048}\)/i;
const MARKDOWN_HEADING = /^#{1,3} \S/m;
const MARKDOWN_ITEM = /^- \S/gm;

/**
 * What in a text is plainly Markdown, in words, or `undefined`: a pair of
 * `**` around words, a link written `[words](address)`, a line that starts
 * with `#` to `###` and a space, or two lines or more that start with `- `.
 * A lone asterisk, a minus sign or brackets alone are none of these. The
 * patterns hold no nested repetition, and each repetition is bounded.
 */
export function markdownIn(text: string): string | undefined {
  const s = text.length > 20_000 ? text.slice(0, 20_000) : text;
  if (MARKDOWN_STRONG.test(s)) return 'words between **';
  if (MARKDOWN_LINK.test(s)) return 'a link written [words](address)';
  if (MARKDOWN_HEADING.test(s)) return 'a line that starts with #';
  let items = 0;
  MARKDOWN_ITEM.lastIndex = 0;
  while (MARKDOWN_ITEM.exec(s) !== null) if (++items >= 2) return 'lines that start with - ';
  return undefined;
}

/** The names of the innermost local names in scope, up to `max`, without walking the whole scope. */
function innermostNames(scope: LocalScope | null, max: number): string[] {
  const out: string[] = [];
  for (let s = scope; s !== null && out.length < max; s = s.parent) if (!out.includes(s.binding.name)) out.push(s.binding.name);
  return out;
}

function literalString(expr: Expr | undefined): string | undefined {
  return expr !== undefined && expr.kind === 'literal' && typeof expr.value === 'string' ? expr.value : undefined;
}

// Sessions let included definitions be checked once, and keep cycles from recursing.

class Session {
  readonly done = new Map<string, Diagnostic[] | null>();
  private readonly scopeIds = new Map<CarriedCopies, number>();

  /** A number for a set of carried copies, so that copies of one id and version carried by two files are checked apart. */
  scopeId(scope: CarriedCopies): number {
    let id = this.scopeIds.get(scope);
    if (id === undefined) {
      id = this.scopeIds.size;
      this.scopeIds.set(scope, id);
    }
    return id;
  }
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

/**
 * `scope` is given for a carried copy: the carried copies of the file that
 * carries it, among which its own references are looked up. Without it the
 * document is a file of its own, and its own `included` is checked too.
 */
function checkInSession(doc: unknown, registry: Registry, session: Session, scope?: CarriedCopies): CheckResult & { linked?: Linked } {
  const diags = new Diagnostics();
  let linked: Linked | undefined;
  try {
    if (preflight('definition', doc, diags)) {
      const result = linkWithin(doc as Definition, registry, scope);
      diags.addAll(result.diagnostics);
      linked = result.linked;
      if (linked !== undefined) {
        if (scope === undefined) checkIncluded(doc as Obj, result.used, diags);
        new DefinitionChecker(linked, registry, diags, session, result.scope).run();
      }
    }
  } catch (e) {
    diags.add('document.invalid', '', `the document could not be checked: ${e instanceof Error ? e.message : String(e)}`);
  }
  const out: CheckResult & { linked?: Linked } = { ok: !diags.hasErrors, diagnostics: sortDiagnostics(diags.list) };
  if (linked !== undefined) out.linked = linked;
  return out;
}

/**
 * The rules on a file's own carried copies (validation.md, section "Uses and
 * parts"): what each entry is, that no copy is a document of the format
 * itself, that no two are one document, that no copy carries copies of its
 * own, that a reference resolves to each, and the sizes every host accepts.
 * `used` holds the positions some reference resolved to.
 * Work and output stay linear in the length of `included`.
 */
function checkIncluded(doc: Obj, used: ReadonlySet<number>, diags: Diagnostics): void {
  if (!Object.hasOwn(doc, 'included')) return;
  const included = doc['included'];
  if (!Array.isArray(included)) {
    diags.add('included.kind', '/included', 'included must be a list of definitions and design systems');
    return;
  }
  const seen = new Map<string, number>();
  included.forEach((entry, i) => {
    const at = `/included/${i}`;
    const kind = copyKind(entry);
    const what = kind === 'design' ? 'design system' : 'definition';
    if (!isObject(entry) || kind === undefined) {
      const catalog = isObject(entry) && Object.hasOwn(entry, 'oadCatalog');
      diags.add('included.kind', at, catalog ? 'a catalog is never carried: it names what a host itself provides' : 'a carried copy must be a definition or a design system');
      return;
    }
    const marker = kind === 'definition' ? 'oad' : 'oadDesign';
    const id = entry['id'];
    const version = entry['version'];
    if (entry[marker] !== specVersion) {
      diags.add('included.kind', at, `the carried ${what} is not of OAD ${specVersion}, the only version this validator reads`);
      return;
    }
    if (typeof id !== 'string' || typeof version !== 'string' || parseVersion(version) === undefined) {
      diags.add('included.kind', at, `the carried ${what} must have a string id and a semantic version`);
      return;
    }
    if (isFormatId(id)) {
      // Never looked up, so neither a duplicate nor unused: the one error says why.
      diags.add('included.reserved', `${at}/id`, `the carried ${what} ${id} ${version} has an id that begins with ${FORMAT_ID_PREFIX}, which names a document of the format itself; every host provides those, and no file carries one`);
      return;
    }
    if (kind === 'definition' && Object.hasOwn(entry, 'included')) {
      diags.add('included.nested', `${at}/included`, `the carried definition ${id} ${version} carries copies of its own; a tool that writes the carried form lifts them to the one list`);
    }
    const key = `${kind}\u0000${id}\u0000${version}`;
    const first = seen.get(key);
    if (first !== undefined) {
      diags.add('included.duplicate', at, `the ${what} ${id} ${version} is carried twice, first at /included/${first}`);
      return;
    }
    seen.set(key, i);
    if (!used.has(i)) diags.add('included.unused', at, `no reference of the app or of a copy it uses resolves to the carried ${what} ${id} ${version}`);
  });
  for (const excess of includedBeyondFloor(doc)) diags.add(excess.code, excess.pointer, `${excess.message}; a host may refuse it`);
}

/** An operation or capability event that must be covered by a grant request. */
interface Use {
  capability: string;
  /** The operation or event name. */
  member: string;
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

interface UsedContract {
  pointer: string;
  catalog: Catalog;
  name: string;
  contract: Obj;
}

/**
 * The types of a write target, found by following its path through declared
 * types, without inferring any expression: a name follows a member, and a
 * selector the element type of the list before it.
 */
export interface TargetType {
  segments: PathSegment[];
  /** Where the names after the root start: 2 for `state.x` and `view.x`, 1 for `item`. */
  start: number;
  /** The declared type of the root (a state entry, a view state entry, or a collection flow's element), when it resolves. */
  root?: ResolvedType;
  /** The declared type at the whole path, when it can be followed. A literal written there is checked against it. */
  declared?: ResolvedType;
  /** The static type of the root. */
  rootStatic: StaticType;
  /** The static type at the whole path, `any` where it cannot be followed. A computed value written there is compared with it. */
  static: StaticType;
  /** The index in `segments` of the first selector that follows a value whose static type is known and is not a list. */
  notListAt?: number;
}

/** Where a write target is written: the view whose handler or binding holds it, and the flow whose steps hold it. */
export interface TargetPlace {
  view?: string;
  flow?: string;
}

/**
 * Where a value goes, with the type it must be compatible with (the table
 * "Where values go" in validation.md): `whole` compares the whole value;
 * `fields` compares each computed member of a `with` or `config` object with
 * the field of that name, and a computed `with` as a whole with the closed
 * field map; `partial` compares only the members a `patch` names.
 */
type Place =
  | { kind: 'whole'; type: () => StaticType; what: string }
  | { kind: 'fields'; fields: MapType; what: string; whole: boolean }
  | { kind: 'partial'; type: () => StaticType; what: string };

/** Expression sites (written without `=`) whose value must be a boolean, by position. */
/** How a diagnostic names a main section: by its place in the list, and in its group. */
function sectionName(pointer: string): string {
  const m = /^\/surfaces\/visual\/navigation\/(\d+)(?:\/sections\/(\d+))?$/.exec(pointer);
  if (m === null) return 'a main section';
  return m[2] === undefined ? `main section ${Number(m[1]) + 1}` : `section ${Number(m[2]) + 1} of navigation group ${Number(m[1]) + 1}`;
}

const CONDITION_POSITIONS: ReadonlySet<string> = new Set(['allow', 'requireThat', 'ruleIf', 'becomes', 'sourceWhen', 'transitionIf', 'transitionAllow', 'grantWhere', 'partGrantWhere', 'navigationWhen']);
const ANY_LIST = listOf(ANY);
/** A selector expression with no type of its own, for typing a path apart from its selectors. */
const NULL_TREE: Expr = { kind: 'literal', pos: 0, value: null };

/** "a number", "a list (list<string>)": a type for a message. */
function typeName(t: StaticType): string {
  switch (t.kind) {
    case 'list':
    case 'map':
      return `a ${t.kind} (${describeType(t, 1)})`;
    case 'any':
      return 'a value of any type';
    default:
      return `a ${t.kind}`;
  }
}

function targetTypeOf(def: unknown, segs: PathSegment[], place: TargetPlace, tctx: TypeContext, stypes: StaticTypes): TargetType | undefined {
  const root = segs[0];
  const name = segs[1];
  let typeRef: unknown;
  let start: number;
  let through: string[] = [];
  let element = false;
  if ((root === 'state' || root === 'view') && typeof name === 'string') {
    const entry = root === 'state' ? own(own(def, 'state'), name) : own(own(own(own(own(own(def, 'surfaces'), 'visual'), 'views'), place.view ?? ''), 'state'), name);
    if (!isObject(entry)) return undefined;
    typeRef = entry['type'];
    start = 2;
  } else if (root === 'item' && place.flow !== undefined) {
    const collection = own(own(own(own(def, 'flows'), place.flow), 'over'), 'collection');
    let names: string[];
    try {
      names = typeof collection === 'string' ? parsePath(collection) : [];
    } catch {
      names = [];
    }
    if (names[0] !== 'state' || names.length < 2) return undefined;
    typeRef = own(own(own(def, 'state'), names[1]!), 'type');
    through = names.slice(2);
    element = true;
    start = 1;
  } else {
    return undefined;
  }
  const resolved = typeRef === undefined ? undefined : resolveTypeRef(tctx, typeRef as TypeRef).type;
  let rootDeclared = resolved === undefined ? undefined : typeAtPath(resolved, through);
  let rootStatic = typeAtNames(stypes.fromRef(typeRef), through);
  if (element) {
    rootDeclared = elementTypeOf(rootDeclared);
    rootStatic = rootStatic.kind === 'list' ? rootStatic.element : ANY;
  }
  const out: TargetType = { segments: segs, start, rootStatic, static: ANY };
  if (rootDeclared !== undefined) {
    out.root = rootDeclared;
    const rest = segs.slice(start);
    const declared = rest.length === 0 ? rootDeclared : typeAtPath(rootDeclared, rest);
    if (declared !== undefined) out.declared = declared;
  }
  let t = rootStatic;
  for (let i = start; i < segs.length; i++) {
    const seg = segs[i]!;
    if (typeof seg === 'string') {
      t = t.kind === 'map' ? t.member(seg) ?? (t.closed ? ANY : t.rest) : ANY;
      continue;
    }
    if (out.notListAt === undefined && isKnown(t) && t.kind !== 'list') out.notListAt = i;
    t = t.kind === 'list' ? t.element : ANY;
  }
  out.static = out.notListAt === undefined ? t : ANY;
  return out;
}

/**
 * The types of a write target path in a linked definition: `state.<entry>`,
 * `view.<entry>` of the view in `place`, or `item` of the collection flow in
 * `place`, followed by names and selectors. Undefined when the path does not
 * parse or does not start at a declared entry. Never throws.
 */
export function writeTargetType(linked: Linked, path: string, place: TargetPlace = {}, types?: StaticTypes): TargetType | undefined {
  let segs: PathSegment[];
  try {
    segs = parsePath(path, { selectors: true });
  } catch {
    return undefined;
  }
  try {
    const tctx = definitionTypeContext(linked);
    return targetTypeOf(linked.definition, segs, place, tctx, types ?? staticTypes(tctx));
  } catch {
    return undefined;
  }
}

class DefinitionChecker {
  private readonly linked: Linked;
  private readonly def: Obj;
  private readonly registry: Registry;
  private readonly diags: Diagnostics;
  private readonly session: Session;
  private readonly tctx: TypeContext;
  private readonly stypes: StaticTypes;
  private readonly patterns = new PatternBudget();
  private readonly types: DefinitionTypes;
  /** The places values go, by the pointer of the value, registered before the walk reaches the value. */
  private readonly places = new Map<string, Place>();
  /** Write targets that name something writable, with their types, by the pointer of the path. */
  private readonly targets = new Map<string, TargetType>();

  private readonly state: Obj;
  private readonly actions: Obj;
  private readonly flows: Obj;
  private readonly parts: Obj;
  private readonly caps: Obj;
  private readonly grants: Obj;
  private readonly code: Obj;
  private readonly views: Obj;

  private readonly emitted = new Set<string>();
  private readonly uses: Use[] = [];
  private readonly remoteUses: RemoteUse[] = [];
  private readonly usedContracts = new Map<string, UsedContract>();
  private readonly actionEdges = new Map<string, Edge[]>();
  private readonly nodeIds = new Map<string, Set<string>>();
  private readonly exprCache = new Map<string, Expr | ExprSyntaxError>();
  private readonly pathCache = new Map<string, PathSegment[] | ExprSyntaxError>();
  /** Grant requests by the capability alias they name. */
  private readonly grantsByCapability = new Map<string, Obj[]>();
  /** Collection flows by the state entry their collection is in. */
  private readonly flowsByEntry = new Map<string, string[]>();
  private readonly handledEvents = new Map<string, Set<string>>();
  private readonly exportSets = new Map<Linked, Map<string, Set<unknown>>>();
  private readonly inputFieldCache = new Map<unknown, Obj | undefined>();
  private readonly memberScopes = new WeakMap<object, Map<string, unknown>>();
  /** The checks of the app's texts in several languages, fed the uses of keys as the walk finds them. */
  private readonly texts: LocalizationChecker;

  /** The carried copies the definition's references are looked up in. */
  private readonly scope: CarriedCopies;

  constructor(linked: Linked, registry: Registry, diags: Diagnostics, session: Session, scope: CarriedCopies) {
    this.linked = linked;
    this.scope = scope;
    this.def = linked.definition as unknown as Obj;
    this.registry = registry;
    this.diags = diags;
    this.session = session;
    this.tctx = definitionTypeContext(linked);
    this.stypes = staticTypes(this.tctx);
    this.types = new DefinitionTypes(linked, this.stypes, this.tctx);
    this.state = asObject(own(this.def, 'state'));
    this.actions = asObject(own(this.def, 'actions'));
    this.flows = asObject(own(this.def, 'flows'));
    this.parts = asObject(own(this.def, 'parts'));
    this.caps = asObject(own(this.def, 'capabilities'));
    this.grants = asObject(own(this.def, 'grants'));
    this.code = asObject(own(this.def, 'code'));
    this.views = asObject(own(own(own(this.def, 'surfaces'), 'visual'), 'views'));
    this.texts = new LocalizationChecker(this.def, (code, pointer, message) => this.add(code, pointer, message));
    for (const grant of Object.values(this.grants)) {
      const alias = asString(own(grant, 'capability'));
      if (alias === undefined || !isObject(grant)) continue;
      const list = this.grantsByCapability.get(alias) ?? [];
      list.push(grant);
      this.grantsByCapability.set(alias, list);
    }
    for (const flowName of Object.keys(this.flows)) {
      const entry = this.collectionPath(flowName)?.[1];
      if (entry === undefined) continue;
      const list = this.flowsByEntry.get(entry) ?? [];
      list.push(flowName);
      this.flowsByEntry.set(entry, list);
    }
  }

  private add(code: string, pointer: string, message: string): void {
    this.diags.add(code, pointer, message);
  }

  /**
   * Checks a literal value against its declared type, and also the value as
   * each language shows it where it holds references written exactly as the
   * expression `=t('key')` (`literalInEachLanguage`).
   */
  private literalValue(ctx: TypeContext, type: unknown, value: unknown, pointer: string, what: string): void {
    checkLiteral(ctx, type, value, pointer, this.diags, what, this.patterns);
    this.literalInEachLanguage(value, pointer, (shown, found) => checkLiteral(ctx, type, shown, pointer, found, what, this.patterns));
  }

  /**
   * Runs a check that reads literal texts on a value as each language shows
   * it: each reference `=t('key')` in it replaced by the text of that
   * language's table, read as shown. What the check finds within a reference
   * is reported with the language and the key; what it finds elsewhere in the
   * value is left out, since it does not depend on the language.
   */
  private literalInEachLanguage(value: unknown, pointer: string, run: (shown: unknown, found: Diagnostics) => void): void {
    for (const shown of this.texts.inEachLanguage(value)) {
      const found = new Diagnostics();
      run(shown.value, found);
      for (const d of found.list) {
        if (!d.pointer.startsWith(pointer)) continue;
        const within = d.pointer.slice(pointer.length);
        const text = shown.texts.find((r) => within === r.pointer || within.startsWith(`${r.pointer}/`));
        if (text !== undefined) this.diags.add(d.code, d.pointer, `${d.message} (in the ${shown.language} text of ${text.key})`, d.severity);
      }
    }
  }

  run(): void {
    walkDefinition(this.linked, {
      step: (step) => {
        const name = asString(step['emit']);
        if (name !== undefined) this.emitted.add(name);
      },
    });
    this.names();
    this.typeReferences();
    this.topPlaces();
    walkDefinition(this.linked, {
      site: (site, ctx) => this.site(site.kind, site.value, site.pointer, ctx, site.pathKind),
      step: (step, pointer, ctx) => this.step(step, pointer, ctx),
      node: (node, pointer, ctx) => this.node(node, pointer, ctx),
      local: (name, pointer, binding) => this.local(name, pointer, binding),
    });
    this.stateEntries();
    this.viewState();
    this.actionChecks();
    this.capabilityChecks();
    this.grantChecks();
    this.rules();
    this.flowChecks();
    this.partChecks();
    this.exportChecks();
    this.surfaceChecks();
    this.viewHeadings();
    this.moveGroups();
    this.coverage();
    this.requiresCoverage();
    this.egress();
    this.assets();
    this.texts.finish();
    this.background();
    checkPersonWaits(this.linked, (pointer, message) => this.add('action.waitsOnPerson', pointer, message));
    this.includedDefinitions();
  }

  // Names

  private names(): void {
    const keyed = ['state', 'actions', 'rules', 'flows', 'code', 'capabilities', 'grants', 'parts', 'roles', 'assets'];
    for (const section of keyed) {
      for (const name of keysOf(own(this.def, section))) checkReservedName(name, joinPointer(`/${section}`, name), this.diags);
    }
    const uses = own(this.def, 'uses');
    for (const alias of keysOf(own(uses, 'catalogs'))) checkReservedName(alias, joinPointer('/uses/catalogs', alias), this.diags, 'alias');
    for (const alias of keysOf(own(uses, 'definitions'))) checkReservedName(alias, joinPointer('/uses/definitions', alias), this.diags, 'alias');
    for (const [view, decl] of entriesOf(this.views)) {
      const p = joinPointer('/surfaces/visual/views', view);
      if (view === 'back') this.add('name.reserved', p, 'no view may be named back; it is reserved for navigation');
      else checkReservedName(view, p, this.diags, 'view name');
      const inputs = asObject(own(decl, 'input'));
      for (const entry of keysOf(own(decl, 'state'))) {
        const sp = joinPointer(`${p}/state`, entry);
        checkReservedName(entry, sp, this.diags, 'view state entry');
        if (Object.hasOwn(inputs, entry)) this.add('name.collision', sp, `view ${view} has an input field and a state entry both named ${entry}`);
      }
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

  private local(name: string, pointer: string, binding: LocalBinding): void {
    checkReservedName(name, pointer, this.diags, 'local name');
    if (ROOT_NAMES.includes(name)) this.add('name.shadowsRoot', pointer, `local name ${name} is an expression root name`);
    // The as and indexAs of one each name the element and its position, so they must differ.
    if (binding.kind === 'eachIndex' || binding.kind === 'nodeEachIndex' || binding.kind === 'sectionEachIndex') {
      const owner = this.at(binding.owner);
      const as = binding.kind === 'eachIndex' ? own(owner, 'as') : own(own(owner, 'each'), 'as');
      if (as === name) this.add('name.collision', pointer, `indexAs and as are both ${name}; the element and its position need different names`);
    }
  }

  /** The value at a JSON Pointer of the definition. */
  private at(pointer: string): unknown {
    let current: unknown = this.def;
    if (pointer === '') return current;
    for (const raw of pointer.slice(1).split('/')) {
      const token = raw.replace(/~1/g, '/').replace(/~0/g, '~');
      current = Array.isArray(current) ? current[Number(token)] : own(current, token);
      if (current === undefined) return undefined;
    }
    return current;
  }

  // Types

  private typeReferences(): void {
    checkTypes(this.tctx, own(this.def, 'types'), '/types', this.diags);
    for (const [name, entry] of entriesOf(this.state)) checkTypeRef(this.tctx, own(entry, 'type'), joinPointer('/state', name, 'type'), this.diags);
    for (const [name, action] of entriesOf(this.actions)) {
      const p = joinPointer('/actions', name);
      checkFieldMap(this.tctx, own(action, 'input'), `${p}/input`, this.diags, true, this.patterns);
      if (own(action, 'output') !== undefined) checkTypeRef(this.tctx, own(action, 'output'), `${p}/output`, this.diags);
    }
    for (const [name, mod] of entriesOf(this.code)) {
      const p = joinPointer('/code', name);
      checkFieldMap(this.tctx, own(mod, 'input'), `${p}/input`, this.diags, true, this.patterns);
      if (own(mod, 'output') !== undefined) checkTypeRef(this.tctx, own(mod, 'output'), `${p}/output`, this.diags);
    }
    for (const [name, view] of entriesOf(this.views)) {
      const p = joinPointer('/surfaces/visual/views', name);
      checkFieldMap(this.tctx, own(view, 'input'), `${p}/input`, this.diags, true, this.patterns);
      for (const [entry, decl] of entriesOf(own(view, 'state'))) checkTypeRef(this.tctx, own(decl, 'type'), joinPointer(`${p}/state`, entry, 'type'), this.diags);
    }
  }

  /**
   * Registers the places of values outside steps and nodes (derived and
   * initial values, source inputs, capability config, the inputs a part is
   * driven with), so that a computed value is compared when the walk reaches
   * it.
   */
  private topPlaces(): void {
    const t = this.types;
    for (const [name, entry] of entriesOf(this.state)) {
      const p = joinPointer('/state', name);
      const type = (): StaticType => t.fromRef(own(entry, 'type'));
      this.places.set(`${p}/derive`, { kind: 'whole', type, what: `the derived value of ${name}` });
      this.places.set(`${p}/initial`, { kind: 'whole', type, what: `the initial value of ${name}` });
      const call = asString(own(own(entry, 'source'), 'call'));
      const op = call === undefined ? undefined : t.operation(call);
      if (op !== undefined) this.places.set(`${p}/source/with`, { kind: 'fields', fields: op.input, what: `the with of operation ${call}`, whole: true });
    }
    for (const alias of Object.keys(this.caps)) {
      const match = capabilityContract(this.linked, alias);
      if (match === undefined) continue;
      const fields = t.fieldMap(own(match.contract.interface, 'config'), catalogContext(this.linked, match.catalog));
      this.places.set(joinPointer('/capabilities', alias, 'config'), { kind: 'fields', fields, what: `the config of capability ${alias}`, whole: false });
    }
    for (const [name, part] of entriesOf(this.parts)) {
      const linkedPart = own(this.linked.parts, name) as Linked | undefined;
      if (linkedPart === undefined) continue;
      const pdef = linkedPart.definition as unknown as Obj;
      const inputs = asObject(own(own(pdef, 'exports'), 'inputs'));
      for (const key of keysOf(own(part, 'with'))) {
        if (!Object.hasOwn(inputs, key)) continue;
        const segs = this.segments(inputs[key], false) as string[] | undefined;
        if (segs === undefined || segs[0] !== 'state' || segs.length < 2) continue;
        const entryType = own(own(own(pdef, 'state'), segs[1]!), 'type');
        const type = (): StaticType => typeAtNames(t.fromRef(entryType, t.partContext(linkedPart)), segs.slice(2));
        this.places.set(joinPointer('/parts', name, 'with', key), { kind: 'whole', type, what: `the value driven into input ${key} of part ${name}` });
      }
    }
    for (const [view, decl] of entriesOf(this.views)) {
      for (const [entry, st] of entriesOf(own(decl, 'state'))) {
        const type = (): StaticType => t.fromRef(own(st, 'type'));
        this.places.set(joinPointer('/surfaces/visual/views', view, 'state', entry, 'initial'), { kind: 'whole', type, what: `the initial value of view state ${entry}` });
      }
    }
    const navigation = own(own(own(this.def, 'surfaces'), 'visual'), 'navigation');
    asArray(navigation).forEach((entry, i) => {
      if (isNavigationGroup(entry)) this.places.set(`/surfaces/visual/navigation/${i}/group`, { kind: 'whole', type: () => STRING, what: `the heading of navigation group ${i + 1}` });
    });
    for (const { section, pointer } of declaredSections(navigation)) {
      const name = sectionName(pointer);
      this.places.set(`${pointer}/label`, { kind: 'whole', type: () => STRING, what: `the label of ${name}` });
      this.places.set(`${pointer}/count`, { kind: 'whole', type: () => t.fromRef('integer?'), what: `the count of ${name}` });
      const view = asString(own(section, 'view'));
      const decl = view === undefined ? undefined : own(this.views, view);
      if (isObject(decl)) this.places.set(`${pointer}/with`, { kind: 'fields', fields: t.fieldMap(decl['input'], this.tctx), what: `the with of view ${view}`, whole: true });
    }
  }

  private resolved(type: unknown, ctx: TypeContext = this.tctx): ResolvedType | undefined {
    if (type === undefined) return undefined;
    return resolveTypeRef(ctx, type as TypeRef).type;
  }

  /** Reports `value.typeMismatch` for a literal against a resolved type. */
  private literal(type: ResolvedType | undefined, value: unknown, pointer: string, what: string): void {
    if (type === undefined) return;
    this.literalInEachLanguage(value, pointer, (shown, found) => {
      const s = staticValue(shown);
      if (s !== undefined) reportValueIssues(checkValue(type, s.value, this.patterns), pointer, found, what);
    });
    const s = staticValue(value);
    if (s === undefined) return;
    reportValueIssues(checkValue(type, s.value, this.patterns), pointer, this.diags, what);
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

  /** A parsed path, or the syntax error. Selectors are allowed only where `selectors` is true. */
  private path(source: unknown, selectors: boolean): PathSegment[] | ExprSyntaxError | undefined {
    if (typeof source !== 'string') return undefined;
    const key = `${selectors ? 's' : 'n'}${source}`;
    let result = this.pathCache.get(key);
    if (result === undefined) {
      try {
        result = selectors ? parsePath(source, { selectors: true }) : parsePath(source);
      } catch (e) {
        result = e instanceof ExprSyntaxError ? e : new ExprSyntaxError(e instanceof Error ? e.message : String(e), 0);
      }
      this.pathCache.set(key, result);
    }
    return result;
  }

  /** A parsed path, or undefined when it does not parse (which the site reports). */
  private segments(source: unknown, selectors: boolean): PathSegment[] | undefined {
    const r = this.path(source, selectors);
    return r instanceof ExprSyntaxError ? undefined : r;
  }

  private site(kind: 'expression' | 'dynamic' | 'path', value: unknown, pointer: string, ctx: SiteContext, pathKind?: 'write' | 'bind' | 'state'): void {
    if (kind === 'path') {
      const r = this.path(value, pathKind === 'write' || pathKind === 'bind');
      if (r === undefined) return;
      if (r instanceof ExprSyntaxError) {
        this.add('expression.syntax', pointer, `malformed path: ${r.message}`);
        this.texts.unreadable();
        return;
      }
      // A selector's expression sees the scope of the step or node that holds the path.
      for (const seg of r) if (typeof seg !== 'string') this.typedExpression(seg.tree, pointer, derived(ctx, { effects: false }), true);
      this.pathTypes(r, pointer, ctx, pathKind);
      return;
    }
    if (kind === 'expression') {
      if (typeof value !== 'string') return;
      const t = this.expression(value, pointer, ctx);
      this.types.record(pointer, t);
      this.condition(t, pointer, ctx);
      const place = this.places.get(pointer);
      if (place !== undefined && place.kind === 'whole') this.compareAt(t, place.type(), pointer, place.what);
      return;
    }
    const t = this.dynamic(value, pointer, ctx, 0);
    this.types.record(pointer, t);
    const place = this.places.get(pointer);
    if (place !== undefined) this.placeCheck(place, value, t, pointer);
  }

  /**
   * The static type of a dynamic value: as a JSON value, except that each
   * expression in it has its inferred type. Checks every expression in it,
   * and records the types of the members of an object or the elements of an
   * array at its top, where the places of `with` and `config` members are.
   */
  private dynamic(value: unknown, pointer: string, ctx: SiteContext, depth: number): StaticType {
    if (typeof value === 'string') {
      if (value.startsWith('==') || !value.startsWith('=')) return STRING;
      return this.expression(value.slice(1), pointer, ctx);
    }
    // A checked document is at most 256 levels deep, so this is never reached for one.
    if (depth > MAX_DOCUMENT_DEPTH) return ANY;
    if (Array.isArray(value)) {
      if (value.length === 0) return ANY_LIST;
      const items: StaticType[] = [];
      value.forEach((v, i) => {
        const p = `${pointer}/${i}`;
        const t = this.dynamic(v, p, ctx, depth + 1);
        if (depth === 0) this.types.record(p, t);
        items.push(t);
      });
      return listOf(unionMany(items));
    }
    if (isObject(value)) {
      const members = new Map<string, StaticType>();
      for (const key of Object.keys(value)) {
        const p = `${pointer}/${escapePointerToken(key)}`;
        const t = this.dynamic(value[key], p, ctx, depth + 1);
        if (depth === 0) this.types.record(p, t);
        members.set(key, t);
      }
      return mapOf(members);
    }
    return jsonType(value);
  }

  /** Checks an expression and returns its static type; `any` when it does not parse. */
  private expression(source: string, pointer: string, ctx: SiteContext): StaticType {
    const expr = this.parsed(source);
    if (expr instanceof ExprSyntaxError) {
      this.add('expression.syntax', pointer, expr.message);
      this.texts.unreadable();
      return ANY;
    }
    return this.typedExpression(expr, pointer, ctx, false);
  }

  /** Checks a parsed expression, including its static types, and returns its static type. */
  private typedExpression(expr: Expr, pointer: string, ctx: SiteContext, inSelector: boolean): StaticType {
    const reported = this.checkExpression(expr, pointer, ctx, inSelector);
    const scope = this.types.scope(ctx);
    const calls: TypedCall[] = [];
    let result;
    try {
      result = typeExpression(expr, scope, { onCall: (call) => calls.push(call) });
    } catch (e) {
      // The engine is bounded by the expression limits; a failure here is reported rather than taken as a pass.
      this.add('expression.typeMismatch', pointer, `the types of this expression could not be checked: ${e instanceof Error ? e.message : String(e)}`);
      return ANY;
    }
    this.typeProblems(result.problems, pointer, reported);
    for (const call of calls) {
      if (call.name === 't') this.texts.typedTextCall(call, pointer);
      else this.canInput(call, pointer);
    }
    return result.type;
  }

  /**
   * Reports what static types find in an expression or a path. An unknown
   * member that a more specific rule already reported for the same name
   * (`reference.*`, `part.unknown`, `part.notExported`) is left out, so one
   * mistake gives one diagnostic.
   */
  private typeProblems(problems: readonly TypeProblem[], pointer: string, reported: ReadonlySet<string>): void {
    for (const p of problems) {
      if (p.code === 'expression.unknownMember' && p.path !== undefined && p.member !== undefined && reported.has([...p.path, p.member].join('\u0000'))) continue;
      this.add(p.code, pointer, p.message);
    }
  }

  /** A condition must be a boolean, and the list an `each` iterates a list. */
  private condition(t: StaticType, pointer: string, ctx: SiteContext): void {
    let want: StaticType | undefined;
    let what = '';
    if (CONDITION_POSITIONS.has(ctx.position)) want = BOOLEAN;
    else if (ctx.position === 'step' || ctx.position === 'node' || ctx.position === 'navigationEach') {
      if (pointer.endsWith('/if') || pointer.endsWith('/where') || pointer.endsWith('/when')) want = BOOLEAN;
      else if (pointer.endsWith('/each') || pointer.endsWith('/each/in')) {
        want = ANY_LIST;
        what = 'the list to iterate';
      }
    }
    if (want === undefined) return;
    this.compareAt(t, want, pointer, what || 'the condition', want === BOOLEAN ? 'a boolean' : 'a list');
  }

  /** Reports `expression.typeMismatch` at `pointer` when `value` is incompatible with `declared`. */
  private compareAt(value: StaticType, declared: StaticType, pointer: string, what: string, wanted?: string): void {
    // Only a comparison that finished and found a fault is certain; one that reached its limit reports nothing.
    if (this.types.comparer.compare(value, declared) !== 'incompatible') return;
    this.add('expression.typeMismatch', pointer, `${what} is ${typeName(value)}, but ${wanted ?? typeName(declared)} is expected here`);
  }

  /** Compares a computed value with the type of its place. Literal values are checked as values (`value.typeMismatch`) instead. */
  private placeCheck(place: Place, value: unknown, t: StaticType, pointer: string): void {
    if (staticValue(value) !== undefined) return;
    switch (place.kind) {
      case 'whole':
        this.compareAt(t, place.type(), pointer, place.what);
        return;
      case 'partial': {
        if (!isObject(value)) {
          this.compareAt(t, place.type(), pointer, place.what);
          return;
        }
        // Only the computed members are compared here; literal members are checked as values.
        const computed = new Map<string, StaticType>();
        for (const key of Object.keys(value)) {
          if (staticValue(value[key]) !== undefined) continue;
          computed.set(key, this.types.typeAt(`${pointer}/${escapePointerToken(key)}`) ?? ANY);
        }
        this.compareAt(mapOf(computed), place.type(), pointer, place.what);
        return;
      }
      case 'fields': {
        if (!isObject(value)) {
          if (place.whole) this.compareAt(t, place.fields, pointer, place.what);
          return;
        }
        for (const key of Object.keys(value)) {
          const field = place.fields.member(key);
          if (field === undefined || staticValue(value[key]) !== undefined) continue;
          const p = `${pointer}/${escapePointerToken(key)}`;
          this.compareAt(this.types.typeAt(p) ?? ANY, field, p, `${place.what}, field ${key},`);
        }
        return;
      }
    }
  }

  /**
   * The members of a `can` input map literal go to the fields of the
   * action's input. The engine gives the type of each member as it typed it
   * in place, with list-macro and `let` variables bound.
   */
  private canInput(call: TypedCall, pointer: string): void {
    if (call.name !== 'can') return;
    const ref = literalString(call.args[0]);
    const input = call.args[1];
    const given = call.types[1];
    if (ref === undefined || input === undefined || input.kind !== 'map' || given === undefined || given.kind !== 'map') return;
    const target = this.types.actionRef(ref);
    if (target === undefined) return;
    const seen = new Set<string>();
    for (const entry of input.entries) {
      if (seen.has(entry.key)) continue;
      seen.add(entry.key);
      const field = target.input.member(entry.key);
      if (field === undefined) continue;
      this.compareAt(given.member(entry.key) ?? ANY, field, pointer, `the input ${entry.key} given to can('${ref}')`);
    }
  }

  /**
   * Types a path from its root: a name is a member access and a selector
   * gives the element type of the list before it. A write target or binding
   * is typed when it names something writable; a `changes` trigger, a
   * collection and an exported input when they name a state entry they may
   * name. A `refresh` path names a whole entry and has nothing to type.
   * Unknown first names, and a selector after a value that is not a list,
   * are reported by the rules for those paths.
   */
  private pathTypes(segs: PathSegment[], pointer: string, ctx: SiteContext, pathKind?: 'write' | 'bind' | 'state'): void {
    let scope = this.types.scope(ctx);
    if (pathKind === 'write' || pathKind === 'bind') {
      const target = this.targets.get(pointer);
      if (target === undefined) return;
      // A written item is the element of the collection flow, as the target rules read it.
      if (segs[0] === 'item') {
        const outer = scope;
        scope = (n) => (n === 'item' ? target.rootStatic : outer(n));
      }
    } else {
      const name = segs[1];
      if (ctx.position === 'collection') this.types.record(pointer, this.types.statePath(segs.every((x) => typeof x === 'string') ? segs.join('.') : undefined));
      if (segs[0] !== 'state' || typeof name !== 'string' || !Object.hasOwn(this.state, name)) return;
      if (ctx.position === 'collection' || ctx.position === 'exportInput') {
        if (stateKind(this.state[name]) !== 'stored') return;
      } else if (ctx.position !== 'changes') return;
    }
    // Selector expressions are typed on their own (above); here only the path is.
    const plain = segs.map((seg) => (typeof seg === 'string' ? seg : { ...seg, tree: NULL_TREE }));
    let result;
    try {
      result = typePath(plain, scope);
    } catch (e) {
      this.add('expression.typeMismatch', pointer, `the types of this path could not be checked: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    for (const p of result.problems) {
      if (p.code === 'write.notList') continue;
      if (p.segment === 1 && (segs[0] === 'state' || segs[0] === 'view')) continue;
      this.add(p.code, pointer, p.message);
    }
  }

  private checkExpression(expr: Expr, pointer: string, ctx: SiteContext, inSelector = false): Set<string> {
    const reported = new Set<string>();
    for (const id of freeIdentifiers(expr)) {
      if (ctx.roots.has(id) || ctx.open || ctx.findLocal(id) !== undefined) continue;
      this.add('expression.unknownRoot', pointer, `${id} is not available here; available: ${listNames([...ctx.roots, ...innermostNames(ctx.scope, 20)])}`);
    }
    for (const fn of functionsUsed(expr)) {
      if (EFFECTFUL.has(fn)) {
        if (!ctx.effects) this.add('expression.effectNotAllowed', pointer, inSelector ? `${fn}() may not be called in a path selector` : `${fn}() may be called only in step expressions`);
      } else if (QUESTIONS.has(fn)) {
        if (!ctx.questions) this.add('expression.effectNotAllowed', pointer, `${fn}() may not be called here: not in derive, in guards it would evaluate, or where user is not in scope`);
      } else if (!KNOWN_FUNCTIONS.has(fn)) {
        this.add('expression.unknownFunction', pointer, `${fn} is not a function`);
      }
    }
    for (const path of references(expr)) {
      const root = path[0]!;
      if (!ctx.roots.has(root) || ctx.findLocal(root) !== undefined) continue;
      const key = this.reference(path, pointer, ctx);
      if (key !== undefined) reported.add(key);
    }
    for (const call of callsOf(expr, QUESTIONS)) {
      if (call.name === 'can') this.canCall(call, pointer);
      else this.canSendCall(call, pointer);
    }
    for (const call of callsOf(expr, TEXTS)) this.texts.textCall(call, pointer);
    return reported;
  }

  /**
   * Reports a reference that a `reference.*` or part rule covers. Returns the
   * name it reported (its path, joined by U+0000), so that static types do not
   * report the same name again as an unknown member.
   */
  private reference(path: string[], pointer: string, ctx: SiteContext): string | undefined {
    const [root, first] = path;
    if (root === undefined || first === undefined) return undefined;
    const key = `${root}\u0000${first}`;
    switch (root) {
      case 'state':
        if (Object.hasOwn(this.state, first)) return undefined;
        this.add('reference.unknownState', pointer, `state.${first} is not a state entry`);
        return key;
      case 'sources':
        if (Object.hasOwn(this.state, first) && stateKind(this.state[first]) === 'sourced') return undefined;
        this.add('reference.notSourced', pointer, `sources.${first} is not a sourced state entry`);
        return key;
      case 'flows': {
        const flow = own(this.flows, first);
        if (isObject(flow) && !Object.hasOwn(flow, 'over')) return undefined;
        this.add('reference.unknownFlow', pointer, `flows.${first} is not a singleton flow`);
        return key;
      }
      case 'capabilities':
        if (Object.hasOwn(this.caps, first)) return undefined;
        this.add('reference.unknownCapability', pointer, `capabilities.${first} is not a declared capability`);
        return key;
      case 'parts': {
        if (!Object.hasOwn(this.parts, first)) {
          this.add('part.unknown', pointer, `parts.${first} is not a declared part`);
          return key;
        }
        // A name other than state below a part is an unknown member, which static types report.
        const name = path[3];
        if (path[2] !== 'state' || name === undefined) return undefined;
        const part = own(this.linked.parts, first) as Linked | undefined;
        if (part === undefined || this.partExports(part, 'state').has(name)) return undefined;
        this.add('part.notExported', pointer, `part ${first} does not export state ${name}`);
        return `${key}\u0000state\u0000${name}`;
      }
      case 'view': {
        if (ctx.view === undefined) return undefined;
        const view = own(this.views, ctx.view);
        const isInput = Object.hasOwn(asObject(own(view, 'input')), first);
        if (ctx.position === 'viewStateInitial') {
          if (isInput) return undefined;
          this.add('reference.unknownViewInput', pointer, `view.${first} is not an input of view ${ctx.view}; a view state initial value sees only the view's inputs`);
          return key;
        }
        if (isInput || Object.hasOwn(asObject(own(view, 'state')), first)) return undefined;
        this.add('reference.unknownViewInput', pointer, `view.${first} is not an input field or a state entry of view ${ctx.view}`);
        return key;
      }
      case 'input': {
        const fields = this.inputFields(ctx);
        if (fields === undefined || Object.hasOwn(fields, first)) return undefined;
        this.add('reference.unknownInput', pointer, `input.${first} is not a field of the input here`);
        return key;
      }
      default:
        return undefined;
    }
  }

  /** The input fields visible as `input` at a position, or undefined when they cannot be known. */
  private inputFields(ctx: SiteContext): Obj | undefined {
    if (ctx.intent !== undefined) {
      const action = asString(own(own(own(own(own(this.def, 'surfaces'), 'voice'), 'intents'), ctx.intent), 'action'));
      if (action === undefined) return dict();
      const decl = own(this.actions, action);
      return isObject(decl) ? asObject(decl['input']) : undefined;
    }
    if (ctx.action !== undefined) return asObject(own(own(this.actions, ctx.action), 'input'));
    if (ctx.grant !== undefined) return this.grantInputFields(this.linked, own(this.grants, ctx.grant));
    if (ctx.part !== undefined && ctx.partGrant !== undefined) {
      const part = own(this.linked.parts, ctx.part) as Linked | undefined;
      if (part === undefined) return undefined;
      return this.grantInputFields(part, own(own(part.definition, 'grants'), ctx.partGrant));
    }
    return undefined;
  }

  /** The fields of every operation input and event payload a grant request covers, or undefined when they cannot be known. */
  private grantInputFields(linked: Linked, grant: unknown): Obj | undefined {
    if (this.inputFieldCache.has(grant)) return this.inputFieldCache.get(grant);
    const fields = this.grantInputFieldsUncached(linked, grant);
    this.inputFieldCache.set(grant, fields);
    return fields;
  }

  private grantInputFieldsUncached(linked: Linked, grant: unknown): Obj | undefined {
    const capability = asString(own(grant, 'capability'));
    if (capability === undefined) return undefined;
    const match = capabilityContract(linked, capability);
    if (match === undefined) return undefined;
    const scopes = asArray(own(grant, 'scopes'));
    const operations = own(grant, 'operations');
    const named = (name: string): boolean => !Array.isArray(operations) || operations.includes(name);
    const fields = dict<unknown>();
    for (const [name, op] of entriesOf(own(match.contract.interface, 'operations'))) {
      if (scopes.includes(own(op, 'scope')) && named(name)) for (const key of keysOf(own(op, 'input'))) setOwn(fields, key, true);
    }
    for (const [name, ev] of entriesOf(own(match.contract.interface, 'events'))) {
      if (scopes.includes(own(ev, 'scope')) && named(name)) for (const key of keysOf(own(ev, 'payload'))) setOwn(fields, key, true);
    }
    return fields;
  }

  /** Checks the names in a `can` call and its input when it is a map literal. */
  private canCall(call: CallExpr, pointer: string): void {
    const ref = literalString(call.args[0]);
    if (ref === undefined) return;
    const target = this.actionTarget(ref, pointer);
    if (target === undefined) return;
    const input = call.args[1];
    if (input !== undefined && input.kind !== 'map') return;
    const supplied = new Set(input === undefined ? [] : input.entries.map((e) => e.key));
    const declared = asObject(own(target.action, 'input'));
    for (const name of supplied) {
      if (!Object.hasOwn(declared, name)) this.add('field.unknown', pointer, `action ${ref} has no input field ${name}`);
    }
    const missing = Object.keys(declared).filter((name) => isRequiredField(declared[name]) && !supplied.has(name));
    if (missing.length > 0) this.add('field.missing', pointer, `can('${ref}') needs the input ${listNames(missing)} of action ${ref}`);
  }

  /** Checks the names in a `canSend` call. */
  private canSendCall(call: CallExpr, pointer: string): void {
    const flowName = literalString(call.args[0]);
    const event = literalString(call.args[1]);
    if (flowName === undefined || event === undefined) return;
    this.flowEvent(flowName, event, call.args.length > 2, pointer, pointer, pointer);
  }

  /**
   * Resolves an action named as a `run` step or `can` names it: `name`, or
   * `part.name` for an action a part exports. Reports what does not resolve
   * at `pointer`. Undefined when it does not resolve or cannot be checked.
   */
  private actionTarget(ref: string, pointer: string): { action: Obj; ctx: TypeContext; part?: string; name: string } | undefined {
    const dot = ref.indexOf('.');
    if (dot < 0) {
      const action = own(this.actions, ref);
      if (!isObject(action)) {
        this.add('action.unknown', pointer, `${ref} is not an action`);
        return undefined;
      }
      return { action, ctx: this.tctx, name: ref };
    }
    const partName = ref.slice(0, dot);
    const actionName = ref.slice(dot + 1);
    if (!Object.hasOwn(this.parts, partName)) {
      this.add('part.unknown', pointer, `${partName} is not a declared part`);
      return undefined;
    }
    const part = own(this.linked.parts, partName) as Linked | undefined;
    if (part === undefined) return undefined;
    if (!this.partExports(part, 'actions').has(actionName)) {
      this.add('part.notExported', pointer, `part ${partName} does not export action ${actionName}`);
      return undefined;
    }
    const action = own(own(part.definition, 'actions'), actionName);
    return isObject(action) ? { action, ctx: this.types.partContext(part), part: partName, name: actionName } : undefined;
  }

  /** What a part exports of one kind, as a set. */
  private partExports(part: Linked, kind: 'state' | 'actions' | 'events' | 'views'): Set<unknown> {
    let byKind = this.exportSets.get(part);
    if (byKind === undefined) {
      byKind = new Map();
      this.exportSets.set(part, byKind);
    }
    let set = byKind.get(kind);
    if (set === undefined) {
      set = new Set(asArray(own(own(part.definition, 'exports'), kind)));
      byKind.set(kind, set);
    }
    return set;
  }

  // Steps

  private step(step: Obj, pointer: string, ctx: SiteContext): void {
    const kind = stepKind(step);
    if (ctx.handler && kind !== undefined && !HANDLER_STEPS.has(kind)) {
      this.add('view.handlerStep', pointer, `a visual event handler may not hold a ${kind} step; move it into an action and run that action from the handler`);
    }
    switch (kind) {
      case 'set':
      case 'append':
      case 'remove':
      case 'patch':
        this.writeStep(kind, step, pointer, ctx);
        return;
      case 'call':
        this.call(step, pointer);
        return;
      case 'run':
        this.runStep(step, pointer, ctx);
        return;
      case 'code':
        this.codeStep(step, pointer);
        return;
      case 'refresh':
        this.refresh(step['refresh'], `${pointer}/refresh`);
        return;
      case 'send':
        this.send(step, pointer);
        return;
      case 'navigate':
        this.navigate(step, pointer);
        return;
      case 'return':
        this.returnStep(step, pointer, ctx);
        return;
      case 'emit': {
        const name = asString(step['emit']);
        if (name !== undefined) checkReservedName(name, `${pointer}/emit`, this.diags, 'event name');
        return;
      }
      default:
        return;
    }
  }

  private writeStep(kind: 'set' | 'append' | 'remove' | 'patch', step: Obj, pointer: string, ctx: SiteContext): void {
    const hasWhere = Object.hasOwn(step, 'where');
    const needList = kind === 'append' || kind === 'remove' || (kind === 'patch' && hasWhere);
    const target = this.write(step[kind], `${pointer}/${kind}`, ctx, kind, needList);
    if (target === undefined) return;
    const segs = target.segments;
    // Literal values are checked against the declared type at the target, and
    // where that type cannot be followed, against its static type. A computed
    // value is compared with the static type when the walk reaches it.
    const atTarget = target.declared;
    const path = String(step[kind]);
    switch (kind) {
      case 'set': {
        const what = `the value written to ${path}`;
        this.places.set(`${pointer}/to`, { kind: 'whole', type: () => target.static, what });
        this.writtenLiteral(atTarget, target.static, step['to'], `${pointer}/to`, what);
        break;
      }
      case 'append': {
        const what = `the value appended to ${path}`;
        const element = elementOf(target.static);
        this.places.set(`${pointer}/value`, { kind: 'whole', type: () => element, what });
        this.writtenLiteral(elementTypeOf(atTarget), element, step['value'], `${pointer}/value`, what);
        break;
      }
      case 'patch': {
        const what = `the value patched into ${path}`;
        const declared = hasWhere ? elementTypeOf(atTarget) : atTarget;
        const element = hasWhere ? elementOf(target.static) : target.static;
        this.places.set(`${pointer}/with`, { kind: 'partial', type: () => element, what });
        const w = step['with'];
        const s = staticValue(w);
        if (s !== undefined && !isObject(s.value)) {
          this.writtenLiteral(declared, element, w, `${pointer}/with`, what);
        } else if (isObject(w)) {
          // The literal members of a patch are checked member by member; its computed members are compared when the walk reaches them.
          const literal: Obj = {};
          for (const key of Object.keys(w)) {
            const m = staticValue(w[key]);
            if (m !== undefined) Object.defineProperty(literal, key, { value: m.value, enumerable: true, writable: true, configurable: true });
          }
          if (Object.keys(literal).length === 0) break;
          if (declared !== undefined) reportValueIssues(checkPartial(declared, literal, this.patterns), `${pointer}/with`, this.diags, what);
          else this.literalAgainstStatic(element, literal, `${pointer}/with`, what);
        }
        break;
      }
      default:
        break;
    }
    this.fieldWrite(kind, segs, step, pointer, ctx);
  }

  /**
   * Checks a literal written to a place: against the declared type at the
   * place when the path can be followed through the declared types, and
   * otherwise against the static type of the place, which catches a value of
   * the wrong kind.
   */
  private writtenLiteral(declared: ResolvedType | undefined, place: StaticType, value: unknown, pointer: string, what: string): void {
    if (declared !== undefined) {
      this.literal(declared, value, pointer, what);
      return;
    }
    const s = staticValue(value);
    if (s !== undefined) this.literalAgainstStatic(place, s.value, pointer, what);
  }

  /** Reports `value.typeMismatch` when a literal's static type is incompatible with the static type of its place. */
  private literalAgainstStatic(place: StaticType, value: unknown, pointer: string, what: string): void {
    const t = jsonType(value);
    if (this.types.comparer.compare(t, place) === 'incompatible') this.add('value.typeMismatch', pointer, `${what}: ${typeName(t)} does not conform to ${typeName(place)}`);
  }

  /**
   * Checks a write target (a step path or a binding): what it may name, that
   * selectors and list operations apply to lists where the type is known,
   * and that shared state is not written directly from a surface. Returns
   * the parsed target when it names something writable.
   */
  private write(path: unknown, pointer: string, ctx: SiteContext, kind: 'set' | 'append' | 'remove' | 'patch' | 'bind', needList: boolean): TargetType | undefined {
    const segs = this.segments(path, true);
    if (segs === undefined) return undefined;
    const root = segs[0];
    const name = segs[1];
    const fromSurface = kind === 'bind' || ctx.handler;
    const place: TargetPlace = {};
    if (root === 'state' && typeof name === 'string') {
      if (!Object.hasOwn(this.state, name)) {
        this.add('write.invalidTarget', pointer, `state.${name} is not a state entry`);
        return undefined;
      }
      const entry = this.state[name];
      const entryKind = stateKind(entry);
      if (entryKind !== 'stored') {
        this.add('state.readonly', pointer, `state.${name} is ${entryKind} and cannot be written`);
        return undefined;
      }
      if (fromSurface && own(entry, 'scope') === 'shared') {
        this.add('write.sharedDirect', pointer, `state.${name} is shared, so it is changed only by actions; run an action from the handler instead`);
        return undefined;
      }
    } else if (root === 'view' && typeof name === 'string' && fromSurface && ctx.view !== undefined && Object.hasOwn(asObject(own(own(this.views, ctx.view), 'state')), name)) {
      place.view = ctx.view;
    } else if (root === 'item' && ctx.collectionFlow === true && ctx.flow !== undefined && kind !== 'bind') {
      place.flow = ctx.flow;
    } else {
      this.add('write.invalidTarget', pointer, `${String(path)} is not writable here; ${this.allowedTargets(ctx, kind)}`);
      return undefined;
    }
    const target = targetTypeOf(this.def, segs, place, this.tctx, this.stypes) ?? { segments: segs, start: root === 'item' ? 1 : 2, rootStatic: ANY, static: ANY };
    this.targets.set(pointer, target);
    this.types.record(pointer, target.static);
    // The value before each selector, and the target of a list step, must be a list wherever the type is known.
    if (target.notListAt !== undefined) {
      const seg = segs[target.notListAt] as { field: string };
      this.add('write.notList', pointer, `the selector [${seg.field}=...] in ${String(path)} follows a value that is not a list`);
    } else if (needList && isKnown(target.static) && target.static.kind !== 'list') {
      this.add('write.notList', pointer, `${String(path)} is not a list`);
    }
    return target;
  }

  private allowedTargets(ctx: SiteContext, kind: string): string {
    const options = ['state.<stored entry>'];
    if ((kind === 'bind' || ctx.handler) && ctx.view !== undefined) options.push('view.<state entry of this view>');
    if (ctx.collectionFlow === true && kind !== 'bind') options.push('item');
    return `a ${kind === 'bind' ? 'binding' : 'write'} targets ${options.join(' or ')}`;
  }

  /** The names of a collection flow's `over.collection` path, or undefined when it is not a path to a state entry. */
  private collectionPath(flowName: string): string[] | undefined {
    const segs = this.segments(own(own(own(this.flows, flowName), 'over'), 'collection'), false) as string[] | undefined;
    if (segs === undefined || segs[0] !== 'state' || segs.length < 2) return undefined;
    return segs;
  }

  /** Reports writes of a collection flow's state field that can be seen from the definition. */
  private fieldWrite(kind: 'set' | 'append' | 'remove' | 'patch' | 'bind', segs: PathSegment[], step: Obj | undefined, pointer: string, ctx: SiteContext): void {
    const targetPointer = `${pointer}/${kind}`;
    // Only the flows over the entry the path starts in, and the flow whose own steps hold it, can be written.
    const candidates = new Set<string>();
    if (segs[0] === 'state' && typeof segs[1] === 'string') for (const f of this.flowsByEntry.get(segs[1]) ?? []) candidates.add(f);
    if (segs[0] === 'item' && ctx.collectionFlow === true && ctx.flow !== undefined) candidates.add(ctx.flow);
    for (const flowName of candidates) {
      const flow = this.flows[flowName];
      const over = own(flow, 'over');
      const field = asString(own(over, 'field'));
      const collection = this.collectionPath(flowName);
      if (field === undefined || collection === undefined) continue;
      const own_ = ctx.flow === flowName && ctx.collectionFlow === true;
      const startsWith = (prefix: readonly string[]): boolean => prefix.every((p, i) => segs[i] === p);
      const inCollection = segs.length > collection.length && startsWith(collection);
      const message = `${field} holds the state of flow ${flowName}, which only the flow writes`;
      // A selected element's field: collection[...].field, or item.field in the flow's own steps.
      if (inCollection && typeof segs[collection.length] !== 'string' && segs[collection.length + 1] === field) {
        this.add('flow.fieldWrite', kind === 'bind' ? pointer : targetPointer, message);
        return;
      }
      if (own_ && segs[0] === 'item' && segs[1] === field) {
        this.add('flow.fieldWrite', targetPointer, message);
        return;
      }
      if (step === undefined) continue;
      const wholeCollection = segs.length === collection.length && startsWith(collection);
      const oneElement = segs.length === collection.length + 1 && startsWith(collection) && typeof segs[collection.length] !== 'string';
      const theItem = own_ && segs.length === 1 && segs[0] === 'item';
      if (kind === 'patch' && (wholeCollection || oneElement || theItem)) {
        const w = step['with'];
        if (isObject(w) && Object.hasOwn(w, field)) {
          this.add('flow.fieldWrite', joinPointer(`${pointer}/with`, field), message);
          return;
        }
        if (isExpressionString(w)) {
          const expr = this.parsed((w as string).slice(1));
          if (!(expr instanceof ExprSyntaxError) && expr.kind === 'map' && expr.entries.some((e) => e.key === field)) {
            this.add('flow.fieldWrite', `${pointer}/with`, message);
            return;
          }
        }
      }
      if (kind === 'append' && wholeCollection) {
        const value = step['value'];
        if (isObject(value) && Object.hasOwn(value, field)) {
          const s = staticValue(value[field]);
          if (s !== undefined && s.value !== own(flow, 'initial')) {
            this.add('flow.fieldWrite', joinPointer(`${pointer}/value`, field), `${message}; an appended element may only omit it or give the initial state ${String(own(flow, 'initial'))}`);
            return;
          }
        }
      }
    }
  }

  private returnStep(step: Obj, pointer: string, ctx: SiteContext): void {
    if (ctx.action === undefined || ctx.handler) return;
    const output = own(own(this.actions, ctx.action), 'output');
    if (output === undefined) return;
    const action = ctx.action;
    this.places.set(`${pointer}/return`, { kind: 'whole', type: () => this.types.actionOutput(action), what: `the value returned by ${action}` });
    this.literal(this.resolved(output), step['return'], `${pointer}/return`, `the value returned by ${ctx.action}`);
  }

  /** Checks a literal input object against a field map. */
  private fields(fields: unknown, value: unknown, stepPointer: string, key: string, ctx: TypeContext, target: string, requireAll = true): void {
    // A computed member, or a computed `with` as a whole, is compared with the field map when the walk reaches it.
    this.places.set(`${stepPointer}/${key}`, { kind: 'fields', fields: this.types.fieldMap(fields, ctx), what: `the ${key} of ${target}`, whole: key === 'with' });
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
      this.literalValue(ctx, field['type'], supplied[name], joinPointer(base, name), `input field ${name} of ${target}`);
    }
    if (!requireAll) return;
    const missing = Object.keys(declared).filter((name) => isRequiredField(declared[name]) && !Object.hasOwn(supplied, name));
    if (missing.length > 0) {
      this.add('field.missing', value === undefined ? stepPointer : base, `${target} requires ${listNames(missing)}`);
    }
  }

  private call(step: Obj, pointer: string): void {
    const ref = asString(step['call']);
    if (ref === undefined) return;
    const op = this.useOperation(ref, `${pointer}/call`, (o, catCtx) => this.fields(own(o, 'input'), step['with'], pointer, 'with', catCtx, `operation ${ref}`));
    if (!Object.hasOwn(step, 'once')) return;
    this.places.set(`${pointer}/once`, { kind: 'whole', type: () => STRING, what: 'once' });
    const once = staticValue(step['once']);
    if (once !== undefined && !(typeof once.value === 'string' && codePoints(once.value) >= 1 && codePoints(once.value) <= 200)) {
      this.add('value.typeMismatch', `${pointer}/once`, 'once must be a string of 1 to 200 characters naming the effect');
    }
    if (op !== undefined && op['effect'] === 'read') {
      this.add('call.onceEffect', `${pointer}/once`, `${ref} only reads, so once has nothing to protect; once is for write and external operations`);
    }
  }

  /** Resolves `alias.operation`, records it for grant coverage and returns the operation. */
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
    if (scope !== undefined) this.uses.push({ capability: parts.alias, member: parts.member, scope, pointer, what: `operation ${ref}` });
    then?.(op, catalogContext(this.linked, match.catalog));
    return op;
  }

  private runStep(step: Obj, pointer: string, ctx: SiteContext): void {
    const ref = asString(step['run']);
    if (ref === undefined) return;
    const target = this.actionTarget(ref, `${pointer}/run`);
    if (target === undefined) return;
    if (target.part === undefined && ctx.action !== undefined) {
      const list = this.actionEdges.get(ctx.action) ?? [];
      list.push({ to: ref, pointer: `${pointer}/run` });
      this.actionEdges.set(ctx.action, list);
    }
    this.fields(target.action['input'], step['with'], pointer, 'with', target.ctx, `action ${ref}`);
    // Confirmation cannot be bypassed: only a person's own invocation, or an action that itself asks, may run a confirmed action.
    const confirm = target.action['confirm'];
    const confirmed = confirm === true || isObject(confirm);
    if (!confirmed || ctx.handler) return;
    let where: string | undefined;
    if (ctx.rule !== undefined) where = `rule ${ctx.rule}`;
    else if (ctx.flow !== undefined) where = `flow ${ctx.flow}`;
    else if (ctx.action !== undefined) {
      const callerConfirm = own(own(this.actions, ctx.action), 'confirm');
      if (!(callerConfirm === true || isObject(callerConfirm))) where = `action ${ctx.action}, which does not ask for confirmation`;
    }
    if (where !== undefined) {
      this.add('action.confirmBypassed', `${pointer}/run`, `${ref} asks for confirmation, so it may not be run from the ${where}; give the caller confirm, or run it from a surface`);
    }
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

  /** The path of a `refresh` step names a sourced entry and nothing more. */
  private refresh(path: unknown, pointer: string): void {
    const segs = this.segments(path, false);
    if (segs === undefined) return;
    const name = segs[1];
    if (segs[0] !== 'state' || typeof name !== 'string') {
      this.add('state.notSourced', pointer, `${String(path)} is not state.<name> of a sourced entry`);
      return;
    }
    if (!Object.hasOwn(this.state, name)) {
      this.add('reference.unknownState', pointer, `state.${name} is not a state entry`);
      return;
    }
    if (stateKind(this.state[name]) !== 'sourced') this.add('state.notSourced', pointer, `state.${name} is not a sourced entry, so there is nothing to read again`);
    else if (segs.length > 2) this.add('state.notSourced', pointer, `a refresh names a whole sourced entry, state.${name}, and nothing below it`);
  }

  private send(step: Obj, pointer: string): void {
    const flowName = asString(step['to']);
    const event = asString(step['send']);
    if (flowName === undefined || event === undefined) return;
    checkReservedName(event, `${pointer}/send`, this.diags, 'event name');
    this.flowEvent(flowName, event, Object.hasOwn(step, 'key'), `${pointer}/to`, `${pointer}/send`, pointer, `${pointer}/key`);
  }

  /** The shared rules of `send` and `canSend`: the flow exists, handles the event, and gets a key exactly when it is a collection flow. */
  private flowEvent(flowName: string, event: string, hasKey: boolean, flowPointer: string, eventPointer: string, missingKeyPointer: string, keyPointer = missingKeyPointer): void {
    const flow = own(this.flows, flowName);
    if (!isObject(flow)) {
      this.add('flow.unknown', flowPointer, `${flowName} is not a flow`);
      return;
    }
    let handled = this.handledEvents.get(flowName);
    if (handled === undefined) {
      handled = new Set();
      for (const st of Object.values(asObject(flow['states']))) for (const e of keysOf(own(st, 'on'))) handled.add(e);
      this.handledEvents.set(flowName, handled);
    }
    if (!handled.has(event)) this.add('flow.unknownEvent', eventPointer, `no state of flow ${flowName} handles ${event}`);
    const collection = isObject(flow['over']);
    if (collection && !hasKey) this.add('flow.keyMismatch', missingKeyPointer, `flow ${flowName} is a collection flow, so it needs a key`);
    if (!collection && hasKey) this.add('flow.keyMismatch', keyPointer, `flow ${flowName} is a singleton flow, so it takes no key`);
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
    const catCtx = catalogContext(this.linked, match.catalog);
    this.useContract(match.catalog, split.name, match.contract as unknown as Obj, `${pointer}/control`);

    const declaredProps = asObject(iface['props']);
    const props = asObject(node['props']);
    const bind = asObject(node['bind']);
    for (const [name, value] of Object.entries(props)) {
      const p = joinPointer(`${pointer}/props`, name);
      const decl = own(declaredProps, name);
      if (isObject(decl)) {
        this.places.set(p, { kind: 'whole', type: () => this.types.fromRef(decl['type'], catCtx), what: `the value of prop ${name}` });
        this.literalValue(catCtx, decl['type'], value, p, `prop ${name}`);
        if (shownType(decl['type'])) this.texts.shownLiteral(value);
        this.notKnownWithin(resolveTypeRef(catCtx, decl['type'] as TypeRef).type, value, p, `prop ${name}`, 0);
        if (decl['remote'] === true) this.remoteUses.push({ pointer: p, value, prop: name });
      } else if (Object.hasOwn(COMMON_PROPS, name)) {
        this.places.set(p, { kind: 'whole', type: () => this.types.fromRef(COMMON_PROPS[name]), what: `the value of prop ${name}` });
        this.literalValue(catCtx, COMMON_PROPS[name], value, p, `prop ${name}`);
      } else {
        this.add('prop.unknown', p, `${ref} has no prop ${name}; ${propsOfControl(Object.keys(declaredProps), name)}`);
      }
    }
    const missing = Object.keys(declaredProps).filter((name) => isRequiredField(declaredProps[name]) && !Object.hasOwn(props, name) && !Object.hasOwn(bind, name));
    if (missing.length > 0) this.add('prop.missing', pointer, `${ref} requires ${listNames(missing)}`);
    // A control that can show its icon alone (core:button) shows its label when it is given no icon to show.
    if (isObject(own(declaredProps, 'iconOnly')) && isObject(own(declaredProps, 'icon')) && props['iconOnly'] === true && !Object.hasOwn(props, 'icon') && !Object.hasOwn(bind, 'icon')) {
      this.add('prop.iconOnlyWithoutIcon', `${pointer}/props/iconOnly`, `${ref} is to show only its icon but has no icon; its label is shown instead`);
    }
    // A plain core:text shows Markdown with its markup; a literal value that is plainly written in it is told.
    if (own(match.catalog, 'id') === CORE_CATALOG_ID && split.name === 'text' && (!Object.hasOwn(props, 'format') || props['format'] === 'plain')) {
      const literal = staticValue(props['value']);
      const what = typeof literal?.value === 'string' ? markdownIn(literal.value) : undefined;
      const fix = 'set "format": "markdown", or write the words without the markup';
      if (what !== undefined) this.add('prop.markdownInPlainText', `${pointer}/props/value`, `${ref} is plain, but its value is written in Markdown (${what}) and would be shown with its markup; ${fix}`);
      for (const { language, key, text } of this.texts.ownTexts(props['value'])) {
        const found = markdownIn(text);
        if (found !== undefined) this.add('prop.markdownInPlainText', `${pointer}/props/value`, `${ref} is plain, but the ${language} text of ${key}, its value, is written in Markdown (${found}) and would be shown with its markup; ${fix}`);
      }
    }

    const outputs = asObject(iface['outputs']);
    for (const [name, path] of Object.entries(bind)) {
      const p = joinPointer(`${pointer}/bind`, name);
      const decl = own(declaredProps, name);
      if (!(isObject(decl) && decl['bindable'] === true) && !Object.hasOwn(outputs, name)) {
        this.add('bind.invalid', p, `${ref} has no bindable prop or output ${name}`);
        continue;
      }
      const target = this.write(path, p, derived(ctx, { collectionFlow: false, handler: false }), 'bind', false);
      if (target === undefined) continue;
      this.fieldWrite('bind', target.segments, undefined, p, ctx);
      // A bindable prop is read and written, so its type and the target's must each be compatible with the other; an output is only written, so only its type is compared with the target's.
      const prop = isObject(decl) && decl['bindable'] === true;
      const bound = this.types.fromRef(prop ? decl['type'] : own(own(outputs, name), 'type'), catCtx);
      const written = this.types.comparer.compare(bound, target.static) === 'incompatible';
      const read = prop && !written && this.types.comparer.compare(target.static, bound) === 'incompatible';
      if (written || read) {
        const how = prop ? 'a binding of a prop needs compatible types both ways' : 'the output is written to the target';
        this.add('expression.typeMismatch', p, `${name} of ${ref} is ${typeName(bound)}, but ${String(path)} is ${typeName(target.static)}; ${how}`);
      }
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
    if (missingSlots.length > 0) this.add('slot.missing', pointer, `${ref} requires the slot ${listNames(missingSlots)}`);
    const children = asArray(node['children']);
    const mode = asString(iface['children']) ?? 'none';
    if (mode === 'none' && children.length > 0) this.add('node.children', `${pointer}/children`, `${ref} takes no children`);
    if (mode === 'one' && children.length > 1) this.add('node.children', `${pointer}/children/1`, `${ref} takes at most one child`);
    if (own(match.catalog, 'id') === CORE_CATALOG_ID && split.name === 'tabs') {
      children.forEach((child, i) => {
        if (isObject(child) && !this.panelNamed(child)) {
          this.add('view.tabUnnamed', `${pointer}/children/${i}`, 'nothing names this tab, so its caption is only its position, such as "Tab 2"; wrap the panel in a core:group with a title, which names its tab');
        }
      });
    }
  }

  /**
   * Whether a panel of core:tabs names its tab, as hosts caption it: by the
   * prop its control names as its accessible label (a group's title, a
   * form's label), or by the title of an embedded part view. An expression
   * counts as a name; a control or part that does not resolve is reported
   * elsewhere and counts too.
   */
  private panelNamed(node: Obj): boolean {
    if (!Object.hasOwn(node, 'control')) {
      const part = own(this.linked.parts, asString(node['part']) ?? '') as Linked | undefined;
      if (part === undefined) return true;
      const view = own(own(own(own(part.definition, 'surfaces'), 'visual'), 'views'), asString(node['view']) ?? '');
      return isObject(view) && namesSomething(own(view, 'title'));
    }
    const match = contract(this.linked, asString(node['control']) ?? '');
    if (match === undefined || match.contract.kind !== 'control') return true;
    const labelProp = asString(own(own(match.contract, 'accessibility'), 'labelProp'));
    if (labelProp === undefined) return false;
    const props = asObject(node['props']);
    return namesSomething(Object.hasOwn(props, labelProp) ? props[labelProp] : own(own(own(match.contract.interface, 'props'), labelProp), 'default'));
  }

  /**
   * Records a contract as used, and the control contracts its `degradeTo`
   * names, transitively, so their `requires` must be covered too.
   */
  private useContract(catalog: Catalog, name: string, found: Obj, pointer: string): void {
    const queue: UsedContract[] = [{ pointer, catalog, name, contract: found }];
    for (let i = 0; i < queue.length; i++) {
      const used = queue[i]!;
      const key = `${String(own(used.catalog, 'id'))}@${String(own(used.catalog, 'version'))}:${used.name}`;
      if (this.usedContracts.has(key)) continue;
      this.usedContracts.set(key, used);
      if (used.contract['kind'] !== 'control') continue;
      for (const surface of ['visual', 'voice']) {
        const degradeTo = asString(own(own(used.contract['surfaces'], surface), 'degradeTo'));
        if (degradeTo === undefined) continue;
        const next = catalogContract(this.linked.catalogLinks, used.catalog, degradeTo);
        if (next === undefined || next === 'unresolved' || own(next.contract, 'kind') !== 'control') continue;
        queue.push({ pointer: used.pointer, catalog: next.catalog, name: next.name, contract: next.contract as unknown as Obj });
      }
    }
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
    if (part !== undefined && !this.partExports(part, 'views').has(view)) {
      this.add('part.notExported', `${pointer}/view`, `part ${name} does not export view ${view}`);
    }
  }

  // State

  private stateEntries(): void {
    const derived = Object.keys(this.state).filter((n) => stateKind(this.state[n]) === 'derived');
    const derivedSet = new Set(derived);
    const edges = new Map<string, Edge[]>();
    for (const name of derived) {
      const source = asString(own(this.state[name], 'derive'));
      if (source === undefined) continue;
      const expr = this.parsed(source);
      if (expr instanceof ExprSyntaxError) continue;
      const out: Edge[] = [];
      for (const path of references(expr)) {
        if (path[0] === 'state' && path[1] !== undefined && derivedSet.has(path[1])) out.push({ to: path[1], pointer: joinPointer('/state', name, 'derive') });
      }
      edges.set(name, out);
    }
    for (const cycle of findCycles(derived, edges)) {
      this.add('state.cycle', cycle.pointer, `derived state reads itself in a cycle: ${[...cycle.members, cycle.members[0]].join(' -> ')}`);
    }

    for (const [name, entry] of entriesOf(this.state)) {
      const p = joinPointer('/state', name);
      if (isObject(entry) && Object.hasOwn(entry, 'initial')) this.literalValue(this.tctx, entry['type'], entry['initial'], `${p}/initial`, `initial value of ${name}`);
      const source = own(entry, 'source');
      if (!isObject(source)) continue;
      const call = asString(source['call']);
      if (call !== undefined) {
        const op = this.useOperation(call, `${p}/source/call`, (o, catCtx) => this.fields(own(o, 'input'), source['with'], `${p}/source`, 'with', catCtx, `operation ${call}`));
        // What the operation returns is what the entry holds.
        const typed = op === undefined ? undefined : this.types.operation(call);
        if (typed !== undefined) this.compareAt(typed.output, this.types.fromRef(own(entry, 'type')), `${p}/source`, `the output of ${call}`);
        if (op !== undefined && (op['effect'] !== 'read' || op['interactive'] === true)) {
          const why = op['effect'] !== 'read' ? `its effect is ${String(op['effect'])}` : 'it is interactive';
          this.add('state.sourceNotRead', `${p}/source/call`, `${call} cannot be a state source because ${why}`);
        }
        const pages = source['pages'];
        if (op !== undefined && typeof pages === 'number' && pages > 1 && !isObject(op['paging'])) {
          this.add('state.sourceNotPaged', `${p}/source/pages`, `${call} does not declare paging, so it cannot be read ${pages} pages at a time`);
        }
        if (op !== undefined && isObject(entry) && !Object.hasOwn(entry, 'sensitive')) {
          const parts = splitMemberRef(call);
          const scope = asString(op['scope']);
          const match = parts === undefined ? undefined : capabilityContract(this.linked, parts.alias);
          if (scope !== undefined && own(own(own(match?.contract.interface, 'scopes'), scope), 'sensitivity') === 'high') {
            this.add('state.sensitivityUnstated', p, `${call} reads data under ${scope}, whose sensitivity is high; state sensitive: true, or false to say the value may be shown`);
          }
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

  private viewState(): void {
    for (const [view, decl] of entriesOf(this.views)) {
      for (const [entry, st] of entriesOf(own(decl, 'state'))) {
        if (!isObject(st) || !Object.hasOwn(st, 'initial')) continue;
        this.literalValue(this.tctx, st['type'], st['initial'], joinPointer('/surfaces/visual/views', view, 'state', entry, 'initial'), `initial value of view state ${entry}`);
      }
    }
  }

  /** Resolves `alias.event` for a capability; reports `event.unknown` and records the use. */
  private useCapabilityEvent(ref: string, pointer: string): void {
    const parts = splitMemberRef(ref);
    if (parts === undefined) return;
    if (!Object.hasOwn(this.caps, parts.alias)) {
      this.add('event.unknown', pointer, `${parts.alias} is not a declared capability`);
      return;
    }
    const match = capabilityContract(this.linked, parts.alias);
    if (match === undefined) return;
    const found = capabilityEvent(this.linked, ref);
    if (found === undefined) {
      this.add('event.unknown', pointer, `capability ${parts.alias} has no event ${parts.member}`);
      return;
    }
    const scope = asString(own(found.event, 'scope'));
    if (scope !== undefined) this.uses.push({ capability: parts.alias, member: parts.member, scope, pointer, what: `event ${ref}`, payload: keysOf(own(found.event, 'payload')) });
  }

  // Actions

  private actionChecks(): void {
    for (const cycle of findCycles(Object.keys(this.actions), this.actionEdges)) {
      this.add('action.cycle', cycle.pointer, `actions run each other in a cycle: ${[...cycle.members, cycle.members[0]].join(' -> ')}`);
    }
    this.doneMessages();
  }

  /** A literal done message longer than a host shows: it would be cut. */
  private doneMessages(): void {
    for (const [name, action] of entriesOf(this.actions)) {
      const message = own(own(action, 'done'), 'message');
      const pointer = joinPointer('/actions', name, 'done', 'message');
      for (const { language, key, text } of this.texts.ownTexts(message)) {
        const length = [...(oneLineMessage(text) ?? '')].length;
        if (length > DONE_MAX_CHARS) this.add('action.doneTooLong', pointer, `the done message of ${name}, the ${language} text of ${key}, is ${length} characters on one line; a host shows at most ${DONE_MAX_CHARS} and cuts the rest, so say it in fewer words`);
      }
      const literal = staticValue(message);
      const line = literal === undefined ? undefined : oneLineMessage(literal.value);
      if (line === undefined) continue;
      const length = [...line].length;
      if (length > DONE_MAX_CHARS) this.add('action.doneTooLong', pointer, `the done message of ${name} is ${length} characters on one line; a host shows at most ${DONE_MAX_CHARS} and cuts the rest, so say it in fewer words`);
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
      this.useContract(match.catalog, split.name, match.contract as unknown as Obj, `${p}/contract`);
      const config = own(cap, 'config');
      const fields = own(match.contract.interface, 'config');
      // A required config field may be left out: the host supplies it when it binds the capability.
      if (config === undefined || isObject(config)) this.fields(fields, config, p, 'config', catalogContext(this.linked, match.catalog), `capability ${alias}`, false);
    }
  }

  private capabilityGrants(alias: string): Obj[] {
    return this.grantsByCapability.get(alias) ?? [];
  }


  private grantChecks(): void {
    for (const [name, grant] of entriesOf(this.grants)) {
      const p = joinPointer('/grants', name);
      if (!isObject(grant)) continue;
      const problem = durationProblem(grant['duration']);
      if (problem !== undefined) this.add('duration.invalid', `${p}/duration`, problem);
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
        const scopes = asArray(grant['scopes']);
        scopes.forEach((scope, i) => {
          if (typeof scope === 'string' && !Object.hasOwn(declared, scope)) {
            this.add('grant.unknownScope', `${p}/scopes/${i}`, `capability ${alias} declares no scope ${scope}`);
          }
        });
        const listed = new Set(scopes);
        const memberScope = this.memberScopes_(match.contract.interface);
        asArray(grant['operations']).forEach((op, i) => {
          if (typeof op === 'string' && !(memberScope.has(op) && listed.has(memberScope.get(op)))) {
            this.add('grant.operationUnknown', `${p}/operations/${i}`, `capability ${alias} has no operation or event ${op} under the scopes this request lists`);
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

  /** The scope of each operation and event of a capability interface, by name. */
  private memberScopes_(iface: unknown): Map<string, unknown> {
    const key = isObject(iface) ? iface : {};
    let map = this.memberScopes.get(key);
    if (map === undefined) {
      map = new Map();
      for (const kind of ['operations', 'events']) for (const [name, decl] of entriesOf(own(iface, kind))) map.set(name, own(decl, 'scope'));
      this.memberScopes.set(key, map);
    }
    return map;
  }

  /** For each capability: the requests covering a scope whole, and those naming an operation or event under it. */
  private coverIndex(): Map<string, { whole: Map<unknown, Obj[]>; named: Map<string, Obj[]>; scopes: Set<unknown> }> {
    const out = new Map<string, { whole: Map<unknown, Obj[]>; named: Map<string, Obj[]>; scopes: Set<unknown> }>();
    for (const [alias, grants] of this.grantsByCapability) {
      const whole = new Map<unknown, Obj[]>();
      const named = new Map<string, Obj[]>();
      const scopes = new Set<unknown>();
      const push = <K>(m: Map<K, Obj[]>, k: K, g: Obj): void => {
        const list = m.get(k);
        if (list === undefined) m.set(k, [g]);
        else if (list[list.length - 1] !== g) list.push(g);
      };
      for (const g of grants) {
        const operations = g['operations'];
        for (const scope of asArray(g['scopes'])) {
          scopes.add(scope);
          if (!Array.isArray(operations)) push(whole, scope, g);
          else for (const op of operations) if (typeof op === 'string') push(named, `${String(scope)}\u0000${op}`, g);
        }
      }
      out.set(alias, { whole, named, scopes });
    }
    return out;
  }

  private coverage(): void {
    const index = this.coverIndex();
    const delivered = new Map<string, string | undefined>();
    for (const use of this.uses) {
      const cover = index.get(use.capability);
      const covering = [...(cover?.whole.get(use.scope) ?? []), ...(cover?.named.get(`${use.scope}\u0000${use.member}`) ?? [])];
      if (covering.length === 0) {
        const narrowed = cover?.scopes.has(use.scope) === true;
        this.add('grant.uncovered', use.pointer, `${use.what} needs a grant request on ${use.capability} with scope ${use.scope}${narrowed ? ` that names ${use.member} in its operations` : ''}`);
        continue;
      }
      if (use.payload === undefined) continue;
      // A condition narrows events through their payload. When every covering
      // request reads a field the payload does not have, no event gets through.
      const key = `${use.capability}.${use.member}`;
      if (!delivered.has(key)) {
        const payload = new Set(use.payload);
        let firstMissing: string | undefined;
        let passes = false;
        for (const g of covering) {
          const reads = this.conditionReads(g);
          const missing = reads === undefined ? undefined : reads.find((f) => !payload.has(f));
          if (missing === undefined) {
            passes = true;
            break;
          }
          firstMissing ??= missing;
        }
        delivered.set(key, passes ? undefined : firstMissing);
      }
      const missing = delivered.get(key);
      if (missing !== undefined) {
        this.add('grant.eventWithheld', use.pointer, `${use.what} is never delivered: the where of every grant request covering it reads input.${missing}, which the event payload does not carry`);
      }
    }
  }

  private readonly conditionCache = new Map<Obj, string[] | undefined>();

  /**
   * The `input` fields a grant condition reads, or undefined when it can hold
   * whatever the input carries: no condition, one that does not parse, or one
   * that tests for presence with `has` or `default`.
   */
  private conditionReads(grant: Obj): string[] | undefined {
    if (this.conditionCache.has(grant)) return this.conditionCache.get(grant);
    let out: string[] | undefined;
    const where = grant['where'];
    const expr = typeof where === 'string' ? this.parsed(where) : undefined;
    if (expr !== undefined && !(expr instanceof ExprSyntaxError) && !functionsUsed(expr).some((fn) => fn === 'has' || fn === 'default')) {
      const fields = new Set<string>();
      for (const path of references(expr)) if (path[0] === 'input' && path.length > 1) fields.add(path[1]!);
      out = [...fields];
      if (out.length === 0) out = undefined;
    }
    this.conditionCache.set(grant, out);
    return out;
  }

  private requiresCoverage(): void {
    // Capabilities by catalog id and contract name, each with the scopes its requests without an operations list cover.
    const holders = new Map<string, Set<unknown>[]>();
    for (const alias of Object.keys(this.caps)) {
      const match = capabilityContract(this.linked, alias);
      if (match === undefined) continue;
      const covered = new Set<unknown>();
      for (const g of this.capabilityGrants(alias)) if (!Array.isArray(g['operations'])) for (const sc of asArray(g['scopes'])) covered.add(sc);
      const key = `${match.catalog.id}\u0000${match.name}`;
      const list = holders.get(key) ?? [];
      list.push(covered);
      holders.set(key, list);
    }
    for (const [, used] of this.usedContracts) {
      for (const req of asArray(own(used.contract, 'requires'))) {
        const ref = asString(own(req, 'contract'));
        if (ref === undefined) continue;
        const target = catalogContract(this.linked.catalogLinks, used.catalog, ref);
        let catalogId: string;
        let name: string;
        if (target === 'unresolved') continue;
        if (target !== undefined) {
          catalogId = String(own(target.catalog, 'id'));
          name = target.name;
        } else {
          // A requirement on a contract that does not exist cannot be met by any capability.
          const colon = ref.indexOf(':');
          catalogId = colon < 0 ? String(own(used.catalog, 'id')) : ref.slice(0, colon);
          name = colon < 0 ? ref : ref.slice(colon + 1);
        }
        // Some one capability with that contract must have requests covering every required scope.
        const required = asArray(own(req, 'scopes'));
        let missing = required;
        for (const covered of holders.get(`${catalogId}\u0000${name}`) ?? []) {
          const left = required.filter((sc) => !covered.has(sc));
          if (left.length < missing.length) missing = left;
          if (missing.length === 0) break;
        }
        if (missing.length > 0) {
          this.add('grant.requiresUncovered', used.pointer, `${used.name} requires ${catalogId}:${name} with scopes ${listNames(missing.map(String))}, which no one capability with that contract covers with requests that have no operations list`);
        }
      }
    }
  }

  /** Capabilities whose contract has the trait and that have a grant request, with the requests that count. */
  private capabilitiesWithTrait(trait: string, counts: (grant: Obj, iface: unknown) => boolean = () => true): { alias: string; config: unknown }[] {
    const out: { alias: string; config: unknown }[] = [];
    for (const alias of Object.keys(this.caps)) {
      const match = capabilityContract(this.linked, alias);
      if (match === undefined || !asArray(own(match.contract.interface, 'traits')).includes(trait)) continue;
      if (!this.capabilityGrants(alias).some((g) => counts(g, match.contract.interface))) continue;
      out.push({ alias, config: own(this.caps[alias], 'config') });
    }
    return out;
  }

  private egress(): void {
    if (this.remoteUses.length === 0) return;
    // A request with an operations list permits egress only when it names an operation that reads.
    const egress = this.capabilitiesWithTrait('egress', (g, iface) => {
      const operations = g['operations'];
      if (!Array.isArray(operations)) return true;
      return operations.some((op) => typeof op === 'string' && own(own(own(iface, 'operations'), op), 'effect') === 'read');
    });
    // The origins of the granted egress capabilities, found once. A computed origin may be any.
    const configured = egress.map((c) => {
      const o = own(c.config, 'origin');
      return typeof o === 'string' && !isExpressionString(o) ? originOf(o.startsWith('==') ? o.slice(1) : o) ?? null : undefined;
    });
    const anyOrigin = configured.some((o) => o === undefined);
    const origins = new Set(configured.filter((o): o is string => typeof o === 'string'));
    for (const use of this.remoteUses) {
      // Only a literal web address can be judged here. A computed value, or a
      // reference to content the host already holds, is settled when the host
      // loads it: without a matching grant the host refuses the request.
      const s = staticValue(use.value);
      if (s === undefined || typeof s.value !== 'string') continue;
      // An asset the definition carries is loaded from the definition itself: no address, no egress.
      if (looksLikeAssetRef(s.value)) continue;
      const origin = originOf(s.value);
      if (origin === undefined) continue;
      if (egress.length === 0) {
        this.add('egress.ungranted', use.pointer, `prop ${use.prop} names ${origin}, but no capability with the egress trait has a grant request that permits a read`);
        continue;
      }
      if (anyOrigin) continue;
      if (!origins.has(origin)) {
        this.add('egress.originMismatch', use.pointer, `${origin} is not the origin of a granted egress capability (${listNames([...origins]) || 'none configured'})`);
      }
    }
  }

  /**
   * The assets: the bytes each entry carries, the asset references in remote
   * props, the assets no literal names, and the sizes every host accepts.
   */
  private assets(): void {
    const assets = own(this.def, 'assets');
    const entries = isObject(assets) ? assets : {};
    for (const [name, entry] of entriesOf(entries)) {
      const checked = checkAssetData(entry);
      if (checked !== undefined && !checked.ok) this.add(checked.problem.code, joinPointer('/assets', name, checked.problem.member), checked.problem.message);
    }
    // A literal `asset:` value anywhere in a remote prop names an asset; an expression there could name any.
    const named = new Set<string>();
    let computed = false;
    const visit = (value: unknown, pointer: string, depth: number): void => {
      if (depth > MAX_DOCUMENT_DEPTH) return;
      if (typeof value === 'string') {
        if (isExpressionString(value)) {
          computed = true;
          return;
        }
        if (!looksLikeAssetRef(value)) return;
        const name = parseAssetRef(value);
        if (name !== undefined && Object.hasOwn(entries, name)) {
          named.add(name);
          return;
        }
        // The message names no part of the value: only the definition's own asset names.
        const names = Object.keys(entries);
        const which = name === undefined ? 'what follows asset: here is not an asset name' : 'this asset: value names no entry of assets';
        this.add('asset.unknown', pointer, names.length === 0 ? `${which}, and the definition has no assets` : `${which}; the nearest asset names are ${listNames(nearestBySpelling(names, name ?? ''))}`);
        return;
      }
      if (Array.isArray(value)) value.forEach((item, i) => visit(item, joinPointer(pointer, i), depth + 1));
      else if (isObject(value)) for (const [key, item] of entriesOf(value)) visit(item, joinPointer(pointer, key), depth + 1);
    };
    for (const use of this.remoteUses) visit(use.value, use.pointer, 0);
    if (!computed) {
      for (const name of Object.keys(entries)) {
        if (!named.has(name)) this.add('asset.unused', joinPointer('/assets', name), `no remote prop names asset:${name}, so the app never shows it`);
      }
    }
    for (const excess of beyondFloor(this.def)) this.add(excess.code, excess.pointer, `${excess.message}; a host may refuse it`);
  }

  private background(): void {
    if (this.capabilitiesWithTrait('background').length > 0) return;
    for (const [name, rule] of entriesOf(own(this.def, 'rules'))) {
      const when = asObject(own(rule, 'when'));
      if (Object.hasOwn(when, 'every') && when['foreground'] !== true) {
        this.add('trigger.noBackground', joinPointer('/rules', name, 'when', 'every'), 'without a grant on a background capability this rule runs only while a person has a surface of the app open; set foreground: true if that is intended');
      }
    }
    for (const [flowName, flow] of entriesOf(this.flows)) {
      for (const [stateName, st] of entriesOf(own(flow, 'states'))) {
        for (const duration of keysOf(own(st, 'after'))) {
          this.add('trigger.noBackground', joinPointer('/flows', flowName, 'states', stateName, 'after', duration), 'without a grant on a background capability this timer fires only while a person has a surface of the app open');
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
      const changes = when['changes'];
      const segs = this.segments(changes, false);
      if (segs !== undefined && (segs[0] !== 'state' || typeof segs[1] !== 'string' || !Object.hasOwn(this.state, segs[1]))) {
        this.add('reference.unknownState', `${p}/changes`, `${String(changes)} is not a path into a state entry`);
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
        if (part !== undefined && !this.partExports(part, 'events').has(member.member)) {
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
        for (let qi = 0; qi < queue.length; qi++) {
          for (const to of next.get(queue[qi]!) ?? []) {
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
        const segs = this.segments(collection, false) as string[] | undefined;
        if (segs === undefined) continue;
        const cp = `${p}/over/collection`;
        if (segs[0] !== 'state' || segs.length < 2 || !Object.hasOwn(this.state, segs[1]!)) {
          this.add('flow.invalidCollection', cp, `${String(collection)} is not a path to a state entry`);
        } else if (stateKind(this.state[segs[1]!]) !== 'stored') {
          this.add('flow.invalidCollection', cp, `${String(collection)} is not stored state`);
        } else {
          const t = typeAtNames(this.stypes.fromRef(own(this.state[segs[1]!], 'type')), segs.slice(2));
          if (isKnown(t) && t.kind !== 'list') this.add('flow.invalidCollection', cp, `${String(collection)} is not a list`);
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
      const partCtx = this.types.partContext(linkedPart);
      for (const [key, value] of entriesOf(own(part, 'with'))) {
        const wp = joinPointer(`${p}/with`, key);
        if (!Object.hasOwn(inputs, key)) {
          this.add('part.notExported', wp, `part ${name} does not export input ${key}`);
          continue;
        }
        // A literal driven value must conform to the type at the path the part's input names.
        const segs = this.segments(inputs[key], false) as string[] | undefined;
        if (segs === undefined || segs[0] !== 'state' || segs.length < 2) continue;
        const entryType = own(own(own(pdef, 'state'), segs[1]!), 'type');
        const at = typeAtPath(this.resolved(entryType, partCtx), segs.slice(2));
        const what = `the value driven into input ${key} of part ${name}`;
        if (at !== undefined) this.literal(at, value, wp, what);
        else {
          // Where the declared types cannot be followed, a literal of the wrong kind is still certain to fail.
          const s = staticValue(value);
          if (s !== undefined) this.literalAgainstStatic(typeAtNames(this.types.fromRef(entryType, this.types.partContext(linkedPart)), segs.slice(2)), s.value, wp, what);
        }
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
        this.attenuation(linkedPart, original, adjustment, gp);
      }
    }
  }

  private attenuation(part: Linked, original: Obj, adjustment: Obj, pointer: string): void {
    const isCode = !Object.hasOwn(original, 'capability');
    if (isCode) {
      for (const key of ['scopes', 'operations', 'where']) {
        if (Object.hasOwn(adjustment, key)) this.add('part.grantWidens', `${pointer}/${key}`, `a code grant request has no ${key} to narrow`);
      }
    } else {
      const allowed = asArray(original['scopes']);
      asArray(adjustment['scopes']).forEach((scope, i) => {
        if (!allowed.includes(scope)) this.add('part.grantWidens', `${pointer}/scopes/${i}`, `scope ${String(scope)} was not requested by the part`);
      });
      // Operations narrow to a subset of those the request names, or, when it names none, of those under its scopes.
      let permitted: ((op: unknown) => boolean) | undefined;
      if (Array.isArray(original['operations'])) {
        const named = new Set(original['operations']);
        permitted = (op) => named.has(op);
      } else {
        const match = capabilityContract(part, asString(original['capability']) ?? '');
        if (match !== undefined) {
          const memberScope = this.memberScopes_(match.contract.interface);
          const scopes = new Set(allowed);
          permitted = (op) => typeof op === 'string' && memberScope.has(op) && scopes.has(memberScope.get(op));
        }
      }
      if (permitted !== undefined) {
        const ok = permitted;
        asArray(adjustment['operations']).forEach((op, i) => {
          if (!ok(op)) this.add('part.grantWidens', `${pointer}/operations/${i}`, `operation ${String(op)} is not among those the part's request covers`);
        });
      }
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
    // The aliases under which an error was already reported.
    const reported = new Set<string>();
    for (const d of this.diags.list) {
      const m = /^\/uses\/definitions\/[^/]*/.exec(d.pointer);
      if (d.severity === 'error' && m !== null) reported.add(m[0]);
    }
    for (const [partName, part] of entriesOf(this.parts)) {
      const alias = asString(own(part, 'definition'));
      const linkedPart = own(this.linked.parts, partName) as Linked | undefined;
      if (alias === undefined || linkedPart === undefined) continue;
      const pointer = joinPointer('/uses/definitions', alias);
      if (reported.has(pointer)) continue;
      const name = `${String(own(linkedPart.definition, 'id'))}@${String(own(linkedPart.definition, 'version'))}`;
      // A carried copy is checked with the copies of the file that carries it; any other definition as a file of its own.
      const carried = linkedPart.carried === true;
      const key = carried ? `carried:${this.session.scopeId(this.scope)}:${name}` : name;
      let result = this.session.done.get(key);
      if (result === null) continue;
      if (result === undefined) {
        this.session.done.set(key, null);
        result = checkInSession(linkedPart.definition, this.registry, this.session, carried ? this.scope : undefined).diagnostics;
        this.session.done.set(key, result);
      }
      const errors = result.filter((d) => d.severity === 'error');
      if (errors.length > 0) {
        const sample = errors.slice(0, 3).map((d) => `${d.code} at ${d.pointer || '/'}`).join('; ');
        this.add('part.invalid', pointer, `included ${carried ? 'carried copy of the definition' : 'definition'} ${name} has ${errors.length} error(s): ${sample}`);
      }
    }
  }

  // Exports

  private exportChecks(): void {
    const exports = own(this.def, 'exports');
    for (const [key, path] of entriesOf(own(exports, 'inputs'))) {
      const p = joinPointer('/exports/inputs', key);
      const segs = this.segments(path, false) as string[] | undefined;
      if (segs === undefined) continue;
      if (segs[0] === 'state' && segs.length >= 2 && !Object.hasOwn(this.state, segs[1]!)) {
        this.add('export.unknown', p, `state.${segs[1]} is not a state entry`);
      } else if (segs[0] !== 'state' || segs.length < 2 || stateKind(this.state[segs[1]!]) !== 'stored') {
        this.add('export.notStored', p, `${String(path)} is not a path to stored state`);
      }
    }
    asArray(own(exports, 'state')).forEach((name, i) => {
      if (typeof name !== 'string') return;
      if (!Object.hasOwn(this.state, name)) this.add('export.unknown', `/exports/state/${i}`, `${name} is not a state entry`);
      else if (own(this.state[name], 'internal') === true) this.add('state.internal', `/exports/state/${i}`, `${name} is internal and cannot be exported`);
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

  /**
   * Checks `part.name` in an agent surface include list. Returns true when
   * the name had a part prefix (and was therefore handled).
   */
  private partName(name: string, pointer: string, kind: 'actions' | 'state' | 'events', what: string): boolean {
    const member = splitMemberRef(name);
    if (member === undefined) return false;
    if (!Object.hasOwn(this.parts, member.alias)) {
      this.add('part.unknown', pointer, `${member.alias} is not a declared part`);
      return true;
    }
    const part = own(this.linked.parts, member.alias) as Linked | undefined;
    if (part !== undefined && !this.partExports(part, kind).has(member.member)) {
      this.add('part.notExported', pointer, `part ${member.alias} does not export ${what} ${member.member}`);
    }
    return true;
  }

  /**
   * Each main section names a declared view (`view.unknown`). A section
   * without `with` names a view that takes no required input, and two
   * sections that have neither `each` nor `with` name different views
   * (`view.invalidNavigation`, at each such section after the first). A
   * section's `with` is checked as a `navigate` step's is. A literal label or
   * group heading is a string, and a literal count a whole number not below
   * zero, or null.
   */
  private navigationChecks(navigation: unknown): void {
    asArray(navigation).forEach((entry, i) => {
      if (!isNavigationGroup(entry)) return;
      const heading = Object.hasOwn(entry, 'group') ? staticValue(entry['group']) : undefined;
      if (heading !== undefined && typeof heading.value !== 'string') this.add('value.typeMismatch', `/surfaces/visual/navigation/${i}/group`, 'the heading of a navigation group must be a string');
    });
    const listed = new Set<string>();
    for (const { section, pointer: p } of declaredSections(navigation)) {
      const label = staticValue(own(section, 'label'));
      if (label !== undefined && typeof label.value !== 'string') this.add('value.typeMismatch', `${p}/label`, 'the label of a main section must be a string');
      const count = Object.hasOwn(section, 'count') ? staticValue(section['count']) : undefined;
      if (count !== undefined && count.value !== null && !(typeof count.value === 'number' && Number.isSafeInteger(count.value) && count.value >= 0)) {
        this.add('value.typeMismatch', `${p}/count`, 'the count of a main section must be a whole number not below zero, or null');
      }
      const view = asString(own(section, 'view'));
      if (view === undefined) continue;
      if (!Object.hasOwn(this.views, view)) {
        this.add('view.unknown', `${p}/view`, `${view} is not a view`);
        continue;
      }
      const opened = Object.hasOwn(section, 'with');
      if (!opened && !Object.hasOwn(section, 'each')) {
        if (listed.has(view)) {
          this.add('view.invalidNavigation', `${p}/view`, `${view} is already named by a main section that has neither each nor with; such sections name different views`);
          continue;
        }
        listed.add(view);
      }
      const input = own(own(this.views, view), 'input');
      if (opened) {
        this.fields(input, section['with'], p, 'with', this.tctx, `view ${view}`);
        continue;
      }
      const fields = asObject(input);
      const required = Object.keys(fields).filter((name) => isRequiredField(fields[name]));
      if (required.length > 0) {
        this.add('view.invalidNavigation', `${p}/view`, `${view} needs the input ${required.join(', ')}, but this section gives no with to open it with`);
      }
    }
  }

  /**
   * The host draws a view's title as the page's heading, so a body that
   * begins with a core:heading saying the same shows the words twice. What a
   * body draws first is its root, or, through stacks at the root, their first
   * child.
   */
  private viewHeadings(): void {
    for (const [name, view] of entriesOf(this.views)) {
      if (!isObject(view) || !Object.hasOwn(view, 'title')) continue;
      let node = own(view, 'body');
      let pointer = joinPointer('/surfaces/visual/views', name, 'body');
      for (let depth = 0; depth < MAX_DOCUMENT_DEPTH && isObject(node); depth++) {
        const match = contract(this.linked, asString(node['control']) ?? '');
        if (match === undefined || own(match.catalog, 'id') !== CORE_CATALOG_ID) break;
        if (match.name === 'heading') {
          const heading = own(own(node, 'props'), 'value');
          if (saysTheSame(heading, view['title'])) {
            this.add('view.headingRepeatsTitle', pointer, `the view begins with a heading that says what its title says, and the host already draws the title as the page's heading; remove the heading`);
          } else {
            const languages = this.texts.sameWords(heading, view['title']);
            if (languages.length > 0) this.add('view.headingRepeatsTitle', pointer, `in ${listNames(languages, 5)}, the view begins with a heading that says what its title says, and the host already draws the title as the page's heading; remove the heading`);
          }
          break;
        }
        if (match.name !== 'stack') break;
        node = asArray(node['children'])[0];
        pointer = `${pointer}/children/0`;
      }
    }
  }

  /**
   * Lists whose items move between them. A `core:list` takes part when it
   * handles `move` and names a `moveGroup` or is `reorderable`. It takes
   * items from the other lists of its view that share the group, which
   * hosts name by their `label`; a reorderable list moves its items within
   * itself, so it needs no other list. A group written as an expression may
   * be any group, so it is shared with every list; a list that `each`
   * repeats, or that sits in a slot drawn once per item, shares its group
   * with its own repetitions. A `reorderable` written as an expression may
   * be true.
   */
  private moveGroups(): void {
    for (const [name, view] of entriesOf(this.views)) {
      const lists: { pointer: string; props: Obj; group: unknown; reorderable: boolean; handles: boolean; repeated: boolean }[] = [];
      const visit = (node: unknown, pointer: string, repeated: boolean, depth: number): void => {
        if (!isObject(node) || depth > MAX_DOCUMENT_DEPTH) return;
        const here = repeated || Object.hasOwn(node, 'each');
        const match = contract(this.linked, asString(node['control']) ?? '');
        const props = asObject(node['props']);
        if (match !== undefined && own(match.catalog, 'id') === CORE_CATALOG_ID && match.name === 'list') {
          // Absent is false; an expression may be true.
          const written = props['reorderable'] === undefined ? { value: false } : staticValue(props['reorderable']);
          const reorderable = written === undefined || written.value === true;
          lists.push({ pointer, props, group: props['moveGroup'], reorderable, handles: Object.hasOwn(asObject(node['on']), 'move'), repeated: here });
        }
        asArray(node['children']).forEach((child, i) => visit(child, `${pointer}/children/${i}`, here, depth + 1));
        for (const [slot, template] of entriesOf(asObject(node['slots']))) {
          const scope = own(own(own(match?.contract.interface, 'slots'), slot), 'scope');
          visit(template, joinPointer(`${pointer}/slots`, slot), here || (isObject(scope) && Object.keys(scope).length > 0), depth + 1);
        }
        visit(node['fallback'], `${pointer}/fallback`, here, depth + 1);
      };
      visit(own(view, 'body'), joinPointer('/surfaces/visual/views', name, 'body'), false, 0);
      const literal = (group: unknown): string | undefined => {
        const s = staticValue(group);
        return s === undefined ? undefined : typeof s.value === 'string' ? s.value : '';
      };
      for (const l of lists) {
        const named = l.group !== undefined;
        if (named && !l.handles) {
          this.add('prop.moveGroupUnhandled', `${l.pointer}/props/moveGroup`, 'the list names a moveGroup but does not handle move, so its items cannot be moved; handle move by changing the field the lists filter their items on, or remove moveGroup');
        }
        if (l.reorderable && !l.handles) {
          this.add('prop.reorderableUnhandled', `${l.pointer}/props/reorderable`, 'the list is reorderable but does not handle move, so a person cannot put its items in order; handle move by keeping the order the event gives, or remove reorderable');
        }
        if (!named && !l.reorderable && l.handles) {
          this.add('event.moveWithoutGroup', `${l.pointer}/on/move`, 'the list handles move but names no moveGroup and is not reorderable, so no item is ever moved onto it; give it the moveGroup of the lists it takes items from, or make it reorderable so a person can put its items in order');
        }
        if (!named || !l.handles) continue;
        const group = literal(l.group);
        const shared = l.reorderable || l.repeated || group === undefined || lists.some((o) => o !== l && o.group !== undefined && (literal(o.group) === undefined || literal(o.group) === group));
        if (!shared) {
          this.add('prop.moveGroupAlone', `${l.pointer}/props/moveGroup`, `no other list of view ${name} has the moveGroup ${JSON.stringify(group)}, so the items of this list have nowhere to go; give the lists that items move between the same moveGroup`);
        }
        if (!namesSomething(l.props['label'])) {
          this.add('prop.moveListUnnamed', l.pointer, 'the list takes items from the other lists of its moveGroup but has no label, and hosts name a list by its label where they offer to move an item to it; give it a label');
        }
      }
    }
  }

  /**
   * A literal value of a type that lists known values, and that is otherwise
   * a value of the type, is told when it is not among them (`value.notKnown`):
   * it is valid, but a host need not know it.
   */
  private notKnown(type: ResolvedType | undefined, value: unknown, pointer: string, what: string): void {
    const known = knownValues(type);
    if (known === undefined || typeof value !== 'string' || known.values.includes(value)) return;
    if (checkValue(known.type, value, this.patterns).length > 0) return;
    const nearest = nearestBySpelling(known.values, value).join(', ');
    const icon = known.type.name === 'IconName' && known.type.context.catalogId === CORE_CATALOG_ID;
    this.add('value.notKnown', pointer, icon
      ? `${what}: ${JSON.stringify(value)} is not an icon name every host knows, and a host that does not know it shows no symbol; the nearest known names by spelling are ${nearest}`
      : `${what}: ${JSON.stringify(value)} is not a value of ${known.type.name ?? 'its type'} that every host knows; the nearest known values by spelling are ${nearest}`);
  }

  /**
   * `notKnown` for a prop's literal value and for the literal values inside
   * it, through list elements and object members whose types the prop's type
   * names, such as the `icon` of each choice option.
   */
  private notKnownWithin(type: ResolvedType | undefined, value: unknown, pointer: string, what: string, depth: number): void {
    if (type === undefined || depth > MAX_DOCUMENT_DEPTH) return;
    if (Array.isArray(value)) {
      const element = elementTypeOf(type);
      if (element !== undefined) value.forEach((v, i) => this.notKnownWithin(element, v, `${pointer}/${i}`, what, depth + 1));
      return;
    }
    if (isObject(value)) {
      for (const [k, v] of Object.entries(value)) this.notKnownWithin(typeAtPath(type, [k]), v, joinPointer(pointer, k), what, depth + 1);
      return;
    }
    const literal = staticValue(value);
    if (literal !== undefined) this.notKnown(type, literal.value, pointer, what);
  }

  /** The core catalog's IconName, through the alias the definition uses the core catalog by; undefined when it uses none. */
  private iconName(): ResolvedType | undefined {
    for (const [alias, catalog] of Object.entries(this.linked.catalogs)) {
      if (own(catalog, 'id') === CORE_CATALOG_ID) return resolveTypeRef(this.tctx, `${alias}:IconName`).type;
    }
    return undefined;
  }

  /** meta.icon and the icon of each main section take a name of the core catalog's icon vocabulary. */
  private iconChecks(navigation: unknown): void {
    const type = this.iconName();
    if (type === undefined) return;
    this.notKnown(type, own(own(this.def, 'meta'), 'icon'), '/meta/icon', 'the icon of the app');
    for (const { section, pointer } of declaredSections(navigation)) {
      if (Object.hasOwn(section, 'icon')) this.notKnown(type, section['icon'], `${pointer}/icon`, 'the icon of a main section');
    }
  }

  private surfaceChecks(): void {
    const surfaces = own(this.def, 'surfaces');
    const visual = own(surfaces, 'visual');
    const start = asString(own(visual, 'start'));
    if (start !== undefined && !Object.hasOwn(this.views, start)) this.add('view.unknown', '/surfaces/visual/start', `${start} is not a view`);
    this.navigationChecks(own(visual, 'navigation'));
    this.iconChecks(own(visual, 'navigation'));

    const agent = own(surfaces, 'agent');
    const tools = own(agent, 'tools');
    // Excluding an internal action is harmless, so only include and describe must name public actions.
    const actionName = (name: unknown, pointer: string, list: 'include' | 'exclude' | 'describe'): void => {
      if (typeof name !== 'string') return;
      if (list === 'include' && this.partName(name, pointer, 'actions', 'action')) return;
      if (!Object.hasOwn(this.actions, name)) this.add('surface.unknownName', pointer, `${name} is not an action`);
      else if (list !== 'exclude' && this.isInternal(name)) this.add('action.internal', pointer, `${name} is internal and is never a tool`);
    };
    for (const list of ['include', 'exclude'] as const) asArray(own(tools, list)).forEach((name, i) => actionName(name, `/surfaces/agent/tools/${list}/${i}`, list));
    for (const name of keysOf(own(tools, 'describe'))) actionName(name, joinPointer('/surfaces/agent/tools/describe', name), 'describe');
    const resources = own(agent, 'resources');
    for (const list of ['include', 'exclude'] as const) {
      asArray(own(resources, list)).forEach((name, i) => {
        if (typeof name !== 'string') return;
        const p = `/surfaces/agent/resources/${list}/${i}`;
        if (list === 'include' && this.partName(name, p, 'state', 'state')) return;
        if (!Object.hasOwn(this.state, name)) this.add('surface.unknownName', p, `${name} is not a state entry`);
        else if (list === 'include' && own(this.state[name], 'internal') === true) this.add('state.internal', p, `${name} is internal and is never an agent resource`);
      });
    }
    asArray(own(own(agent, 'events'), 'include')).forEach((name, i) => {
      if (typeof name !== 'string') return;
      const p = `/surfaces/agent/events/include/${i}`;
      if (name.startsWith('flow:')) {
        if (!Object.hasOwn(this.flows, name.slice(5))) this.add('surface.unknownName', p, `${name.slice(5)} is not a flow`);
      } else if (this.partName(name, p, 'events', 'event')) {
        return;
      } else if (!this.emitted.has(name)) {
        this.add('surface.unknownName', p, `no step emits the app event ${name}`);
      }
    });

    const voice = own(surfaces, 'voice');
    for (const [intentName, intent] of entriesOf(own(voice, 'intents'))) {
      const p = joinPointer('/surfaces/voice/intents', intentName);
      const action = asString(own(intent, 'action'));
      let inputs: Obj = dict();
      if (action !== undefined) {
        if (!Object.hasOwn(this.actions, action)) {
          this.add('action.unknown', `${p}/action`, `${action} is not an action`);
          continue;
        }
        if (this.isInternal(action)) this.add('action.internal', `${p}/action`, `${action} is internal and cannot be a voice intent`);
        inputs = asObject(own(this.actions[action], 'input'));
      }
      asArray(own(intent, 'examples')).forEach((example, i) => {
        if (typeof example !== 'string') return;
        for (const m of example.matchAll(/\{([^{}]*)\}/g)) {
          if (!Object.hasOwn(inputs, m[1]!)) {
            const why = action === undefined ? 'this intent runs no action, so it has no slots' : `it is not an input field of ${action}`;
            this.add('voice.unknownSlot', `${p}/examples/${i}`, `{${m[1]}} names no slot: ${why}`);
          }
        }
      });
    }
    for (const key of keysOf(own(voice, 'announce'))) {
      const p = joinPointer('/surfaces/voice/announce', key);
      if (key.startsWith('flow:')) {
        if (!Object.hasOwn(this.flows, key.slice(5))) this.add('event.unknown', p, `${key.slice(5)} is not a flow`);
      } else if (!this.emitted.has(key)) {
        this.add('event.unknown', p, `no step emits the app event ${key}`);
      }
    }
  }
}
