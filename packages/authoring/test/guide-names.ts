/**
 * The names the guide may use in inline code, and the check that every
 * inline code span of a topic is something the implementation knows: a
 * diagnostic or error code, a name from the core catalog, the definition
 * schema or one of the guide's own examples, a type reference, an
 * expression or path over names that exist, a JSON literal, a duration, a
 * file name, or an `oad` command.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DIAGNOSTIC_CODES } from '@openappdefinition/core';
import { CORE_CATALOG_DIRECTORY } from '@openappdefinition/core/node';
import { EVAL_SUBCODES, FUNCTION_NAMES, GLOBAL_MACRO_NAMES, LIST_MACRO_NAMES, RESERVED_ROOTS, freeIdentifiers, parse, parsePath, references } from '@openappdefinition/expr';
import { PERSON_SAMPLES, SAMPLE_AS_OF, SAMPLE_PEOPLE, SAMPLE_RECORDS } from '@openappdefinition/providers';
import { ERROR_CODES } from '@openappdefinition/runtime';
import { schemas } from '@openappdefinition/schema';
import { guideExamples, guideTopics, iconNames } from '../src/guide.ts';

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

const REPO = join(CORE_CATALOG_DIRECTORY, '..', '..');

export const CODES: ReadonlySet<string> = new Set([...Object.keys(DIAGNOSTIC_CODES), ...ERROR_CODES]);

const PRIMITIVES = ['string', 'number', 'integer', 'boolean', 'date', 'datetime', 'duration', 'any'];
const ENV_FIELDS = ['now', 'today', 'timezone', 'locale', 'language', 'direction', 'currency', 'online', 'surface', 'invocation', 'host'];
const USER_FIELDS = ['id', 'kind', 'name', 'roles', 'onBehalfOf', 'person'];
/** Operators and punctuation the guide names in prose. */
const AUTHORING_COMMANDS: Record<string, string[]> = { guide: ['--example'], look: [] };
const OPERATORS = new Set(['=', '==', '!=', '<', '<=', '>', '>=', '&&', '||', '!', '?', ':', '? :', '+', '-', '*', '/', '%', '.', '[]', '?.', '${}', '${...}', 'in', '#', 'core:', '\\|\\|']);

interface Vocabulary {
  words: Set<string>;
  catalogContracts: Set<string>;
  catalogTypes: Set<string>;
  scopes: Set<string>;
  operations: Set<string>;
  exampleTypes: Set<string>;
  stateNames: Set<string>;
  viewNames: Set<string>;
  grantNames: Set<string>;
  sourcedNames: Set<string>;
  capabilityAliases: Set<string>;
  actionNames: Set<string>;
  flowNames: Set<string>;
  localNames: Set<string>;
  commands: Set<string>;
  options: Set<string>;
  ids: Set<string>;
}

function walk(value: unknown, visit: (key: string | null, v: unknown, parent: Obj | unknown[] | null) => void, parent: Obj | unknown[] | null = null, key: string | null = null): void {
  visit(key, value, parent);
  if (Array.isArray(value)) value.forEach((v) => walk(v, visit, value, null));
  else if (isObj(value)) for (const [k, v] of Object.entries(value)) walk(v, visit, value, k);
}

let cached: Vocabulary | undefined;

export function vocabulary(): Vocabulary {
  if (cached !== undefined) return cached;
  const words = new Set<string>([...PRIMITIVES, ...ENV_FIELDS, ...USER_FIELDS, ...RESERVED_ROOTS, ...FUNCTION_NAMES, ...LIST_MACRO_NAMES, ...GLOBAL_MACRO_NAMES, 'can', 'canSend', ...EVAL_SUBCODES, PERSON_SAMPLES, SAMPLE_RECORDS, SAMPLE_PEOPLE, SAMPLE_AS_OF]);
  for (const t of guideTopics()) words.add(t.id);

  // The definition schema: every property name, and every enum and const string.
  for (const schema of [schemas.definition, schemas.common]) {
    walk(schema, (key, v, parent) => {
      if (key === 'properties' && isObj(v)) for (const k of Object.keys(v)) words.add(k);
      if (key === 'enum' && Array.isArray(v)) for (const e of v) if (typeof e === 'string') words.add(e);
      if (key === 'const' && typeof v === 'string' && parent !== null) words.add(v);
    });
  }

  // The core catalog.
  const catalog = JSON.parse(readFileSync(join(CORE_CATALOG_DIRECTORY, 'core.oadcatalog.json'), 'utf8')) as { types: Obj; contracts: Record<string, { kind: string; interface: Obj }> };
  const catalogContracts = new Set(Object.keys(catalog.contracts));
  const catalogTypes = new Set(Object.keys(catalog.types));
  const scopes = new Set<string>();
  const operations = new Set<string>();
  for (const [name, c] of Object.entries(catalog.contracts)) {
    words.add(name);
    const i = c.interface;
    for (const group of ['props', 'events', 'outputs', 'slots', 'config', 'operations', 'scopes']) {
      const g = i[group];
      if (isObj(g)) for (const k of Object.keys(g)) words.add(k);
    }
    if (isObj(i['scopes'])) for (const s of Object.keys(i['scopes'])) scopes.add(s);
    for (const group of ['operations', 'events']) {
      const g = i[group];
      if (isObj(g)) for (const k of Object.keys(g)) operations.add(k);
    }
    if (Array.isArray(i['traits'])) for (const t of i['traits']) words.add(String(t));
  }
  walk(catalog, (key, v) => {
    if ((key === 'properties' || key === 'input' || key === 'payload' || key === 'scope') && isObj(v)) for (const k of Object.keys(v)) words.add(k);
    if (key === 'enum' && Array.isArray(v)) for (const e of v) if (typeof e === 'string') words.add(e);
    if (key === 'const' && typeof v === 'string') words.add(v);
  });
  for (const t of catalogTypes) words.add(t);
  for (const icon of iconNames()) words.add(icon);

  // The guide's examples: every key and every name-shaped string they hold.
  const exampleTypes = new Set<string>();
  const stateNames = new Set<string>();
  const viewNames = new Set<string>();
  const grantNames = new Set<string>();
  const sourcedNames = new Set<string>();
  const capabilityAliases = new Set<string>();
  const actionNames = new Set<string>();
  const flowNames = new Set<string>();
  const localNames = new Set<string>();
  const ids = new Set<string>(['org.openappdefinition.core']);
  for (const ex of guideExamples()) {
    // An example is read by its name, so the guide may name it.
    words.add(ex.name);
    const docs: unknown[] = [JSON.parse(ex.definition)];
    if (ex.sample !== undefined) docs.push(JSON.parse(ex.sample));
    for (const doc of docs) {
      walk(doc, (key, v) => {
        if (key !== null) words.add(key);
        if (typeof v === 'string' && /^[a-z][A-Za-z0-9]*$/.test(v)) words.add(v);
      });
    }
    const d = docs[0] as Obj;
    ids.add(String(d['id']));
    const keys = (x: unknown): string[] => (isObj(x) ? Object.keys(x) : []);
    for (const t of keys(d['types'])) exampleTypes.add(t);
    for (const [n, e] of Object.entries((d['state'] as Obj | undefined) ?? {})) {
      stateNames.add(n);
      if (isObj(e) && e['source'] !== undefined) sourcedNames.add(n);
    }
    for (const g of keys(d['grants'])) grantNames.add(g);
    for (const c of keys(d['capabilities'])) capabilityAliases.add(c);
    for (const a of keys(d['actions'])) actionNames.add(a);
    for (const f of keys(d['flows'])) flowNames.add(f);
    const views = ((d['surfaces'] as Obj | undefined)?.['visual'] as Obj | undefined)?.['views'];
    for (const [, view] of Object.entries((views as Obj | undefined) ?? {})) {
      for (const n of [...keys((view as Obj)['state']), ...keys((view as Obj)['input'])]) viewNames.add(n);
    }
    walk(d, (key, v, parent) => {
      if ((key === 'as' || key === 'indexAs' || key === 'let') && typeof v === 'string' && isObj(parent)) localNames.add(v);
    });
  }

  // Values the runtime gives in its scope, such as a source's status: the string unions of its state module.
  const runtimeState = readFileSync(join(REPO, 'packages', 'runtime', 'src', 'state.ts'), 'utf8');
  for (const union of runtimeState.matchAll(/'[a-zA-Z]+'(?:\s*\|\s*'[a-zA-Z]+')+/g)) for (const m of union[0].matchAll(/'([a-zA-Z]+)'/g)) words.add(m[1]!);

  // The option names, parts, units and styles the functions take, and the members of the roots the checker types.
  for (const file of ['dates.ts', 'format.ts', 'functions.ts']) {
    for (const m of readFileSync(join(REPO, 'packages', 'expr', 'src', file), 'utf8').matchAll(/'([a-zA-Z]+)'/g)) words.add(m[1]!);
  }
  for (const m of readFileSync(join(REPO, 'packages', 'core', 'src', 'patch.ts'), 'utf8').matchAll(/op: '([a-z]+)'/g)) words.add(m[1]!);
  const common = /const COMMON_PROPS[^{]*\{([^}]*)\}/.exec(readFileSync(join(REPO, 'packages', 'core', 'src', 'check.ts'), 'utf8'));
  for (const m of (common?.[1] ?? '').matchAll(/([a-zA-Z]+):/g)) words.add(m[1]!);
  for (const m of readFileSync(join(REPO, 'packages', 'core', 'src', 'typing.ts'), 'utf8').matchAll(/\b([a-zA-Z]+): /g)) words.add(m[1]!);

  const readme = readFileSync(join(REPO, 'packages', 'cli', 'README.md'), 'utf8');
  const commands = new Set([...readme.matchAll(/^### `oad ([a-z-]+)/gm)].map((m) => m[1]!));
  const options = new Set([...readme.matchAll(/`(--[a-z-]+)/g)].map((m) => m[1]!));
  // The commands that print this package's guide and look at an app, with the options the guide names. They are
  // known here only while the command line's README does not document them; once it does, the README decides.
  for (const [command, given] of Object.entries(AUTHORING_COMMANDS)) {
    if (commands.has(command)) continue;
    commands.add(command);
    for (const o of given) options.add(o);
  }
  cached = { words, catalogContracts, catalogTypes, scopes, operations, exampleTypes, stateNames, viewNames, grantNames, sourcedNames, capabilityAliases, actionNames, flowNames, localNames, commands, options, ids };
  return cached;
}

const MEMBERS: Record<string, (v: Vocabulary, name: string) => boolean> = {
  state: (v, n) => v.stateNames.has(n),
  view: (v, n) => v.viewNames.has(n),
  grants: (v, n) => v.grantNames.has(n),
  sources: (v, n) => v.sourcedNames.has(n),
  capabilities: (v, n) => v.capabilityAliases.has(n),
  flows: (v, n) => v.flowNames.has(n),
  env: (_v, n) => ENV_FIELDS.includes(n),
  user: (_v, n) => USER_FIELDS.includes(n),
};

/** Why an expression's names are not known, or null when they are. */
function expressionProblem(source: string): string | null {
  let expr;
  try {
    expr = parse(source);
  } catch (e) {
    return `does not parse: ${(e as Error).message}`;
  }
  const v = vocabulary();
  for (const id of freeIdentifiers(expr)) {
    if (!RESERVED_ROOTS.includes(id) && !v.localNames.has(id)) return `names ${id}, which is neither a root nor a local name of an example`;
  }
  for (const ref of references(expr)) {
    const [root, member] = ref;
    if (root === undefined || member === undefined) continue;
    const test = MEMBERS[root];
    if (test !== undefined && !test(v, member)) return `reads ${root}.${member}, which no example declares`;
    if (test === undefined && RESERVED_ROOTS.includes(root) && !v.words.has(member)) return `reads ${root}.${member}, a member no example or catalog names`;
  }
  return null;
}

/** Why a path's names are not known, or null when they are. */
function pathProblem(source: string): string | null {
  try {
    parsePath(source, { selectors: true });
  } catch (e) {
    return `does not parse as a path: ${(e as Error).message}`;
  }
  const [root, member] = source.split(/[.[]/);
  const test = MEMBERS[root ?? ''];
  if (root === 'item' || root === 'view' || root === 'state') {
    if (test !== undefined && member !== undefined && !test(vocabulary(), member)) return `writes ${root}.${member}, which no example declares`;
    return null;
  }
  return 'is not a writable path';
}

function isTypeReference(s: string): boolean {
  const m = /^((?:core:)?[A-Za-z][A-Za-z0-9]*)(\[\])?(\?)?$/.exec(s);
  if (m === null || (m[2] === undefined && m[3] === undefined && !s.startsWith('core:'))) return false;
  const base = m[1]!;
  const v = vocabulary();
  if (base.startsWith('core:')) return v.catalogTypes.has(base.slice(5));
  return PRIMITIVES.includes(base) || v.exampleTypes.has(base);
}

function jsonProblem(value: unknown): string | null {
  let problem: string | null = null;
  walk(value, (key, v) => {
    if (problem !== null) return;
    if (key !== null && !vocabulary().words.has(key)) problem = `has the key ${key}, which nothing names`;
    if (typeof v === 'string' && v.startsWith('=') && !v.startsWith('==')) {
      const p = expressionProblem(v.slice(1));
      if (p !== null) problem = `holds an expression that ${p}`;
    }
  });
  return problem;
}

/** Why a command line is not an `oad` command with its options, or null when it is. */
export function commandProblem(line: string): string | null {
  const v = vocabulary();
  const words = line.trim().split(/\s+/);
  if (words[0] !== 'oad' || !v.commands.has(words[1] ?? '')) return `is not an oad command`;
  for (const w of words.slice(2)) if (w.startsWith('--') && !v.options.has(w)) return `uses ${w}, which is not an option of oad`;
  return null;
}

/** Why the inline code span is not something the guide may name, or null when it is. */
export function spanProblem(raw: string): string | null {
  const s = raw.trim();
  const v = vocabulary();
  if (CODES.has(s) || OPERATORS.has(s) || v.words.has(s)) return null;
  if (/^core:[A-Za-z]+$/.test(s)) return v.catalogContracts.has(s.slice(5)) || v.catalogTypes.has(s.slice(5)) ? null : 'is not a contract or type of the core catalog';
  if (isTypeReference(s)) return null;
  if (/^(action|flow):<name>$/.test(s) || /^[A-Z]{3}$/.test(s)) return null;
  const colon = /^(action|flow):([a-zA-Z0-9]+)$/.exec(s);
  if (colon !== null) return (colon[1] === 'action' ? v.actionNames : v.flowNames).has(colon[2]!) ? null : `names an ${colon[1]} no example declares`;
  if (v.scopes.has(s)) return null;
  const dotted = /^([a-z][A-Za-z0-9]*)\.([a-z][A-Za-z0-9]*)$/.exec(s);
  if (dotted !== null && v.capabilityAliases.has(dotted[1]!) && !RESERVED_ROOTS.includes(dotted[1]!)) {
    return v.operations.has(dotted[2]!) ? null : `names ${dotted[2]}, which is not an operation or event of a core capability`;
  }
  if (/^-?P(?=\d|T\d)(\d+Y)?(\d+M)?(\d+W)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+(\.\d+)?S)?)?$/.test(s)) return null;
  if (['YYYY-MM-DD', 'HH:MM', 'YYYY-MM-DDTHH:MM:SSZ'].includes(s)) return null;
  if (/^(\/[A-Za-z0-9-]+)+$/.test(s)) {
    const found = guideExamples().some((ex) => {
      let cur: unknown = JSON.parse(ex.definition);
      for (const k of s.split('/').slice(1)) cur = isObj(cur) ? cur[k] : Array.isArray(cur) ? cur[Number(k)] : undefined;
      return cur !== undefined;
    });
    return found ? null : 'is a JSON Pointer that no example has';
  }
  if (s.includes('<') && /^(<[a-z]+>|[a-z][A-Za-z]*)(\.(<[a-z]+>|[a-z][A-Za-z]*))+$/.test(s)) {
    const named = s.split('.').filter((x) => !x.startsWith('<'));
    return named.every((x) => v.words.has(x)) ? null : 'names something no example or catalog names';
  }
  if (v.ids.has(s) || /^\^?\d+\.\d+\.\d+$/.test(s)) return null;
  const keyPath = /^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)+$/.test(s) ? s.split('.') : null;
  if (keyPath !== null && !RESERVED_ROOTS.includes(keyPath[0]!) && !v.capabilityAliases.has(keyPath[0]!) && keyPath.every((k) => v.words.has(k))) return null;
  if (/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?Z?)?$/.test(s) || /^\d{2}:\d{2}$/.test(s)) return null;
  if (/^[*\w.-]+\.(oad\.json|sample\.json|json|md)$/.test(s)) return null;
  if (/^oad /.test(s)) return commandProblem(s);
  if (/^--[a-z-]+$/.test(s)) return v.options.has(s) ? null : 'is not an option of oad';
  if (/^https:\/\/[a-z0-9.-]+(\/[\w./-]*)?$/.test(s)) return s.includes('example.com') ? null : 'is a web address outside example.com';
  try {
    const value = JSON.parse(s) as unknown;
    if (typeof value === 'string') return value.startsWith('=') && !value.startsWith('==') ? expressionProblem(value.slice(1)) : null;
    return jsonProblem(value);
  } catch {
    // not JSON
  }
  // A shape with placeholders, such as { "set": "state.goal", "to": value }: the bare words stand for any value.
  if (/^\{ "/.test(s)) {
    try {
      return jsonProblem(JSON.parse(s.replace(/\[steps\]/g, 'null').replace(/(:\s*)(value|expression|path|name|duration|\.\.\.)(?=\s*[,}])/g, '$1null')) as unknown);
    } catch {
      return 'is not a JSON shape';
    }
  }
  if (/^"[A-Za-z$][A-Za-z0-9]*":/.test(s)) {
    try {
      return jsonProblem(JSON.parse(`{${s}}`) as unknown);
    } catch {
      return 'is not a JSON member';
    }
  }
  if (/\[[A-Za-z]+=/.test(s)) return pathProblem(s);
  return expressionProblem(s);
}
