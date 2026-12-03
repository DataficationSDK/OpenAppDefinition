/**
 * `oad catalog <file> [contract]`: a readable summary of a catalog, or of
 * one of its contracts in full. The catalog is checked first; one that fails
 * its checks is still summarized as far as it can be.
 */
import { isRequiredField } from '@openappdefinition/core';
import { UsageError, parseArgs } from '../args.ts';
import type { OptionSpecs } from '../args.ts';
import { EXIT_OK, EXIT_PROBLEM, registries, shown } from '../context.ts';
import type { Context } from '../context.ts';
import { checkDocument, counts, formatDiagnostic, kindOf, plural, unsupportedVersion } from '../document.ts';
import { InputError, readJsonFile } from '../files.ts';
import { inline, json } from '../text.ts';

export const CATALOG_OPTIONS: OptionSpecs = { help: {}, json: {}, registry: { value: true, repeat: true } };

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (v: unknown, key: string): unknown => (isObj(v) && Object.hasOwn(v, key) ? v[key] : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const entries = (v: unknown): [string, unknown][] => (isObj(v) ? Object.entries(v) : []);
const sorted = <T>(list: [string, T][]): [string, T][] => [...list].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** The first sentence of a text, for one-line listings. */
function firstSentence(text: unknown): string {
  const s = str(text) ?? '';
  const m = /^(.*?[.!?])(\s|$)/s.exec(s);
  return (m === null ? s : m[1]!).trim();
}

/** Known values the words of a type name, at most, the longest of each, and the most characters they take together; the rest are counted. */
export const MAX_KNOWN_LISTED = 100;
const MAX_KNOWN_VALUE = 60;
const MAX_KNOWN_CHARS = 1500;

/** The values a text type says every host knows (its `known`), the texts only, as the checks read them. */
function knownOf(type: unknown): string[] {
  const known = own(type, 'known');
  return Array.isArray(known) ? known.filter((v): v is string => typeof v === 'string') : [];
}

/**
 * The known values of a type in words, or undefined when it has none: all
 * of them while they fit the bounds, else the first ones and how many more,
 * and that another value is accepted with a warning. A value that is not a
 * plain word is quoted as JSON, so a comma, a line end or an escape in it
 * shows as written; the whole is cleaned again for the terminal as it is
 * printed.
 */
export function knownWords(type: unknown): string | undefined {
  const known = knownOf(type);
  if (known.length === 0) return undefined;
  const shown: string[] = [];
  let used = 0;
  for (const v of known.slice(0, MAX_KNOWN_LISTED)) {
    const word = inline(/^[A-Za-z0-9_.:+-]+$/.test(v) ? v : JSON.stringify(v), MAX_KNOWN_VALUE);
    if (used + word.length + 2 > MAX_KNOWN_CHARS) break;
    shown.push(word);
    used += word.length + 2;
  }
  const more = known.length - shown.length;
  return `known values (${known.length}): ${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}; another value is accepted, and the checks warn with value.notKnown`;
}

/** A type as words: a named type as written, a schema described, with its known values. Bounded in depth. */
export function typeWords(type: unknown, depth = 0): string {
  const base = schemaWords(type, depth);
  const known = isObj(type) && depth <= 3 ? knownWords(type) : undefined;
  return known === undefined ? base : `${base}; ${known}`;
}

function schemaWords(type: unknown, depth: number): string {
  if (typeof type === 'string') return type;
  if (!isObj(type)) return 'any';
  if (depth > 3) return 'a nested type';
  if (typeof type['$ref'] === 'string') return type['$ref'];
  if (Array.isArray(type['enum'])) return `one of ${type['enum'].map((v) => JSON.stringify(v)).join(', ')}`;
  if (Object.hasOwn(type, 'const')) return `exactly ${JSON.stringify(type['const'])}`;
  if (Array.isArray(type['oneOf'])) return `one of: ${type['oneOf'].map((t) => typeWords(t, depth + 1)).join(' | ')}`;
  const t = str(type['type']);
  const range = (low: unknown, high: unknown, unit = ''): string =>
    typeof low === 'number' && typeof high === 'number' ? ` from ${low} to ${high}${unit}` : typeof low === 'number' ? ` of at least ${low}${unit}` : typeof high === 'number' ? ` of at most ${high}${unit}` : '';
  if (t === 'array') return `list of ${typeWords(type['items'], depth + 1)}${range(type['minItems'], type['maxItems'], ' items')}`;
  if (t === 'object') {
    const props = Object.keys(isObj(type['properties']) ? type['properties'] : {});
    return props.length > 0 ? `object with ${props.join(', ')}` : 'object';
  }
  if (t === 'integer' || t === 'number') return `${t}${range(type['minimum'], type['maximum'])}`;
  if (t === 'string') {
    const parts = ['string'];
    if (typeof type['format'] === 'string') parts.push(`(${type['format']})`);
    if (typeof type['pattern'] === 'string') parts.push(`matching ${type['pattern']}`);
    const length = range(type['minLength'], type['maxLength'], ' characters');
    return `${parts.join(' ')}${length}`;
  }
  return t ?? 'any';
}

interface FieldSummary {
  name: string;
  type: string;
  required: boolean;
  default?: unknown;
  description?: string;
  bindable?: boolean;
  remote?: boolean;
}

function fields(map: unknown): FieldSummary[] {
  return sorted(entries(map)).map(([name, f]) => {
    const out: FieldSummary = { name, type: typeWords(own(f, 'type')), required: isObj(f) ? isRequiredField(f as never) : true };
    if (isObj(f) && Object.hasOwn(f, 'default')) out.default = f['default'];
    const d = str(own(f, 'description'));
    if (d !== undefined) out.description = d;
    if (own(f, 'bindable') === true) out.bindable = true;
    if (own(f, 'remote') === true) out.remote = true;
    return out;
  });
}

interface Line1 {
  name: string;
  summary: string;
}

export interface CatalogSummary {
  id?: string;
  version?: string;
  name?: string;
  description?: string;
  uses: { alias: string; id?: string; version?: string }[];
  capabilities: Line1[];
  controls: Line1[];
  /** Each type, and the words of its known values when it has some. */
  types: (Line1 & { known?: string[] })[];
}

export function summarizeCatalog(doc: unknown): CatalogSummary {
  const contracts = sorted(entries(own(doc, 'contracts')));
  const one = (kind: string): Line1[] => contracts.filter(([, c]) => own(c, 'kind') === kind).map(([name, c]) => ({ name, summary: firstSentence(own(c, 'intent')) + (isObj(own(c, 'deprecated')) ? ' (deprecated)' : '') }));
  const out: CatalogSummary = {
    uses: sorted(entries(own(own(doc, 'uses'), 'catalogs'))).map(([alias, ref]) => {
      const u: CatalogSummary['uses'][number] = { alias };
      const id = str(own(ref, 'id'));
      const version = str(own(ref, 'version'));
      if (id !== undefined) u.id = id;
      if (version !== undefined) u.version = version;
      return u;
    }),
    capabilities: one('capability'),
    controls: one('control'),
    types: sorted(entries(own(doc, 'types'))).map(([name, t]) => {
      const known = knownOf(t);
      return { name, summary: firstSentence(own(t, 'description')) || schemaWords(t, 0), ...(known.length > 0 ? { known } : {}) };
    }),
  };
  for (const key of ['id', 'version'] as const) {
    const v = str(own(doc, key));
    if (v !== undefined) out[key] = v;
  }
  const name = str(own(own(doc, 'meta'), 'name'));
  const description = str(own(own(doc, 'meta'), 'description'));
  if (name !== undefined) out.name = name;
  if (description !== undefined) out.description = description;
  return out;
}

/** The id of the core catalog, whose mark of a scope as given by use every host honours. */
const CORE_CATALOG_ID = 'org.openappdefinition.core';

/** The reason a scope given by use is not asked, in the words the explanation of an app uses. */
const BY_USE_BECAUSE = 'because nothing happens under it unless the person does it themselves, each time, in the host’s own screens: they choose, capture, save or send it there, or have already handed the app what is acted on.';

/**
 * One contract in full, as data. A scope given by use carries `byUse`: the
 * catalog that makes the promise, and whether it is the core catalog, whose
 * mark every host honours; any other catalog's mark holds only on a host
 * that trusts that catalog.
 */
export function describeContract(name: string, contract: unknown, catalogId?: string): Obj {
  const i = own(contract, 'interface');
  const out: Obj = { name, kind: str(own(contract, 'kind')) ?? 'unknown', intent: str(own(contract, 'intent')) ?? '' };
  const deprecated = own(contract, 'deprecated');
  if (isObj(deprecated)) out['deprecated'] = deprecated;
  const pricing = own(own(contract, 'distribution'), 'pricing');
  if (isObj(pricing)) out['pricing'] = { model: str(pricing['model']), terms: str(pricing['terms']) };
  if (out['kind'] === 'capability') {
    out['traits'] = Array.isArray(own(i, 'traits')) ? (own(i, 'traits') as unknown[]).map(String) : [];
    out['config'] = fields(own(i, 'config'));
    out['scopes'] = sorted(entries(own(i, 'scopes'))).map(([s, d]) => ({ name: s, description: str(own(d, 'description')), sensitivity: str(own(d, 'sensitivity')) ?? 'not stated', consent: own(d, 'consent') === 'use' ? 'use' : 'asked', ...(own(d, 'consent') === 'use' ? { byUse: { core: catalogId === CORE_CATALOG_ID, catalog: catalogId ?? null } } : {}) }));
    out['operations'] = sorted(entries(own(i, 'operations'))).map(([op, o]) => {
      const d: Obj = { name: op, description: str(own(o, 'description')), effect: str(own(o, 'effect')) ?? 'not stated', scope: str(own(o, 'scope')), interactive: own(o, 'interactive') === true, input: fields(own(o, 'input')), output: own(o, 'output') === undefined ? undefined : typeWords(own(o, 'output')) };
      if (isObj(own(o, 'paging'))) d['paging'] = own(o, 'paging');
      return d;
    });
    out['events'] = sorted(entries(own(i, 'events'))).map(([ev, e]) => ({ name: ev, description: str(own(e, 'description')), scope: str(own(e, 'scope')), payload: fields(own(e, 'payload')) }));
  } else if (out['kind'] === 'control') {
    const a = own(contract, 'accessibility');
    out['props'] = fields(own(i, 'props'));
    out['events'] = sorted(entries(own(i, 'events'))).map(([ev, e]) => ({ name: ev, description: str(own(e, 'description')), payload: fields(own(e, 'payload')) }));
    out['slots'] = sorted(entries(own(i, 'slots'))).map(([s, d]) => ({ name: s, description: str(own(d, 'description')) }));
    out['children'] = str(own(i, 'children')) ?? 'not stated';
    out['role'] = str(own(a, 'role'));
    out['labelProp'] = str(own(a, 'labelProp'));
    out['keyboard'] = (Array.isArray(own(a, 'keyboard')) ? (own(a, 'keyboard') as unknown[]) : []).map((k) => ({ key: str(own(k, 'key')) ?? '', does: str(own(k, 'does')) ?? '' }));
  }
  return out;
}

const EFFECT: Readonly<Record<string, string>> = { read: 'only reads', write: 'changes data the service holds', external: 'acts outside the app' };

function fieldLine(f: FieldSummary, indent: string): string {
  // A type's known values take up to `MAX_KNOWN_CHARS` of its words.
  const facts = [inline(f.type, 300 + MAX_KNOWN_CHARS + 200), f.required ? 'required' : 'optional'];
  if (f.default !== undefined) facts.push(`default ${inline(JSON.stringify(f.default), 200)}`);
  if (f.bindable === true) facts.push('bindable');
  if (f.remote === true) facts.push('loads content from the web');
  return `${indent}${inline(f.name, 200)} (${facts.join(', ')})${f.description !== undefined ? `: ${inline(f.description, 2000)}` : ''}`;
}

function fieldBlock(title: string, list: FieldSummary[], indent: string): string[] {
  if (list.length === 0) return [`${indent}${title}: none`];
  return [`${indent}${title}:`, ...list.map((f) => fieldLine(f, `${indent}  `))];
}

function renderContract(c: Obj, catalog: CatalogSummary): string[] {
  const lines: string[] = [];
  const whose = catalog.id !== undefined ? ` of ${inline(catalog.id, 200)}${catalog.version !== undefined ? ` ${inline(catalog.version, 60)}` : ''}` : '';
  lines.push(`${inline(c['name'], 200)}: ${inline(c['kind'], 40)} contract${whose}`, inline(c['intent'], 4000));
  const deprecated = c['deprecated'];
  if (isObj(deprecated)) lines.push(`Deprecated${typeof deprecated['replacement'] === 'string' ? `: use ${inline(deprecated['replacement'], 200)} instead` : ''}.`);
  const pricing = c['pricing'] as { model?: string; terms?: string } | undefined;
  if (c['kind'] === 'capability') {
    const traits = c['traits'] as string[];
    lines.push(`Traits: ${traits.length === 0 ? 'none' : traits.map((t) => inline(t, 60)).join(', ')}`);
    lines.push(`Pricing: ${pricing === undefined ? 'not stated' : `${inline(pricing.model ?? 'not stated', 60)}${pricing.terms !== undefined ? `, terms at ${inline(pricing.terms, 500)}` : ''}`}`);
    lines.push(...fieldBlock('Settings', c['config'] as FieldSummary[], ''));
    const scopes = c['scopes'] as { name: string; description?: string; sensitivity: string; consent: string; byUse?: { core: boolean; catalog: string | null } }[];
    lines.push(scopes.length === 0 ? 'Scopes: none' : 'Scopes:');
    for (const s of scopes) {
      const consent = s.byUse === undefined
        ? 'Asked of a person before it is used.'
        : s.byUse.core
          ? `Given by use: nobody is asked for it in advance, ${BY_USE_BECAUSE}`
          : `Marked given by use: a host that trusts the catalog ${s.byUse.catalog === null ? 'that holds it' : inline(JSON.stringify(s.byUse.catalog), 300)} to mark it as given by use does not ask for it in advance, ${BY_USE_BECAUSE} Any other host asks for it.`;
      lines.push(`  ${inline(s.name, 200)}: ${s.description !== undefined ? `${inline(s.description, 2000)} ` : ''}Sensitivity: ${inline(s.sensitivity, 40)}. ${consent}`);
    }
    const ops = c['operations'] as Obj[];
    lines.push(ops.length === 0 ? 'Operations: none' : 'Operations:');
    for (const o of ops) {
      const effect = String(o['effect']);
      lines.push(`  ${inline(o['name'], 200)}: ${inline(o['description'] ?? '', 2000)}`);
      lines.push(`    Effect: ${inline(effect, 40)}${EFFECT[effect] !== undefined ? ` (${EFFECT[effect]})` : ''}. Scope: ${inline(o['scope'] ?? 'not stated', 200)}.${o['interactive'] === true ? ' Interactive: carried out in the host’s own interface, never completed for the person.' : ''}`);
      lines.push(...fieldBlock('Input', o['input'] as FieldSummary[], '    '));
      lines.push(`    Output: ${o['output'] === undefined ? 'none' : inline(o['output'], 300)}`);
      const paging = o['paging'];
      if (isObj(paging)) lines.push(`    Paging: the input ${inline(paging['cursor'], 100)} continues from the output ${inline(paging['next'], 100)}; the items are in ${inline(paging['items'], 100)}`);
    }
    const events = c['events'] as Obj[];
    lines.push(events.length === 0 ? 'Events: none' : 'Events:');
    for (const e of events) {
      lines.push(`  ${inline(e['name'], 200)}: ${inline(e['description'] ?? '', 2000)} Scope: ${inline(e['scope'] ?? 'not stated', 200)}.`);
      lines.push(...fieldBlock('Payload', e['payload'] as FieldSummary[], '    '));
    }
  } else if (c['kind'] === 'control') {
    lines.push(...fieldBlock('Props', c['props'] as FieldSummary[], ''));
    const events = c['events'] as Obj[];
    lines.push(events.length === 0 ? 'Events: none' : 'Events:');
    for (const e of events) {
      lines.push(`  ${inline(e['name'], 200)}: ${inline(e['description'] ?? '', 2000)}`);
      const payload = e['payload'] as FieldSummary[];
      if (payload.length > 0) lines.push(...fieldBlock('Payload', payload, '    '));
    }
    const slots = c['slots'] as { name: string; description?: string }[];
    lines.push(slots.length === 0 ? 'Slots: none' : 'Slots:');
    for (const s of slots) lines.push(`  ${inline(s.name, 200)}${s.description !== undefined ? `: ${inline(s.description, 2000)}` : ''}`);
    lines.push(`Children: ${inline(c['children'], 40)}`);
    lines.push(`Role: ${c['role'] === undefined ? 'not stated' : inline(c['role'], 100)}${c['labelProp'] !== undefined ? `; its label comes from the ${inline(c['labelProp'], 100)} prop` : ''}`);
    if (pricing !== undefined) lines.push(`Pricing: ${inline(pricing.model ?? 'not stated', 60)}${pricing.terms !== undefined ? `, terms at ${inline(pricing.terms, 500)}` : ''}`);
    const keys = c['keyboard'] as { key: string; does: string }[];
    lines.push(keys.length === 0 ? 'Keyboard: none stated' : 'Keyboard:');
    for (const k of keys) lines.push(`  ${inline(k.key, 100)}: ${inline(k.does, 2000)}`);
  }
  return lines;
}

function renderCatalog(s: CatalogSummary): string[] {
  const lines = [`${inline(s.name ?? 'Catalog', 300)} (${inline(s.id ?? 'no id', 200)} ${inline(s.version ?? 'no version', 60)})`];
  if (s.description !== undefined) lines.push(inline(s.description, 4000));
  lines.push(s.uses.length === 0 ? 'Uses no other catalog.' : `Uses: ${s.uses.map((u) => `${inline(u.alias, 100)} = ${inline(u.id ?? '?', 200)} ${inline(u.version ?? '?', 60)}`).join('; ')}`);
  for (const [title, list] of [['Capability contracts', s.capabilities], ['Control contracts', s.controls], ['Types', s.types]] as const) {
    lines.push('', `${title} (${list.length}):`);
    for (const l of list) {
      lines.push(`  ${inline(l.name, 200)}: ${inline(l.summary, 500)}`);
      const known = 'known' in l ? knownWords(l) : undefined;
      if (known !== undefined) lines.push(`    ${inline(known, MAX_KNOWN_CHARS + 200)}`);
    }
  }
  return lines;
}

export async function catalogCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, CATALOG_OPTIONS);
  const [file, contractName, extra] = parsed.positionals;
  if (file === undefined) throw new UsageError('missing <file>');
  if (extra !== undefined) throw new UsageError(`unexpected argument ${JSON.stringify(extra)}`);
  if (file === '-') throw new UsageError('catalog reads a file, not standard input; give a file path');
  const path = ctx.path(file);
  let doc: unknown;
  try {
    doc = await readJsonFile(path, file);
  } catch (error) {
    if (error instanceof InputError) {
      ctx.err(`oad: ${inline(error.message)}\n`);
      return EXIT_PROBLEM;
    }
    throw error;
  }
  const version = unsupportedVersion(doc);
  if (version !== undefined) {
    ctx.err(`oad: ${shown(file)}: ${version}\n`);
    return EXIT_PROBLEM;
  }
  const kind = kindOf(doc, path);
  if (kind !== 'catalog') {
    ctx.err(`oad: ${shown(file)}: this is a ${kind}, not a catalog\n`);
    return EXIT_PROBLEM;
  }
  const checked = checkDocument(doc, path, (await registries(ctx, parsed).located(path, doc)).registry);
  const { errors, warnings } = counts(checked.diagnostics);
  const summary = summarizeCatalog(doc);
  const contracts = own(doc, 'contracts');
  let contract: Obj | undefined;
  if (contractName !== undefined) {
    if (!isObj(contracts) || !Object.hasOwn(contracts, contractName)) {
      const names = sorted(entries(contracts)).map(([n]) => n);
      ctx.err(`oad: ${shown(file)} has no contract ${inline(JSON.stringify(contractName), 200)}; its contracts are: ${names.length === 0 ? 'none' : names.map((n) => inline(n, 200)).join(', ')}\n`);
      return EXIT_PROBLEM;
    }
    contract = describeContract(contractName, contracts[contractName], typeof own(doc, 'id') === 'string' ? (own(doc, 'id') as string) : undefined);
  }
  if (parsed.flags.has('json')) {
    ctx.out(json({ file, ok: checked.ok, diagnostics: checked.diagnostics, ...(contract !== undefined ? { contract } : { catalog: summary }) }));
    return checked.ok ? EXIT_OK : EXIT_PROBLEM;
  }
  const lines: string[] = checked.diagnostics.map((d) => formatDiagnostic(d, ctx.paintOut));
  if (!checked.ok) lines.push(`${shown(file)}: the catalog fails its checks (${plural(errors, 'error')}, ${plural(warnings, 'warning')}); what follows is summarized as far as it can be`);
  if (lines.length > 0) lines.push('');
  lines.push(...(contract !== undefined ? renderContract(contract, summary) : renderCatalog(summary)));
  ctx.out(`${lines.join('\n')}\n`);
  return checked.ok ? EXIT_OK : EXIT_PROBLEM;
}
