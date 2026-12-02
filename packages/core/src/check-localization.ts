/**
 * The semantic checks of an app's own texts in several languages
 * (`localization`, core.md section 12.6): the language tags, the tables and
 * their entries, every use of a key by `t` in an expression or by a
 * fixed-text reference, and the advice on translations, direction and sizes.
 * The rules are in validation.md, section "Texts in several languages".
 *
 * `DefinitionChecker` (check.ts) feeds the uses it finds while it walks the
 * expressions of a definition, and asks for the text each language shows
 * where a check reads a literal text.
 */
import { entryBlanks, firstStrong, isTextProblem, parse, parseText } from '@openappdefinition/expr';
import type { CallExpr, Expr, TypedCall } from '@openappdefinition/expr';
import { listNames, nearestBySpelling } from './check.ts';
import {
  FIXED_TEXT_REFERENCE,
  FLOOR_LOCALIZATION_FORMS,
  FLOOR_LOCALIZATION_KEYS,
  FLOOR_LOCALIZATION_LANGUAGES,
  FLOOR_LOCALIZATION_TEXT_CHARS,
  LANGUAGE_TABLES,
  chooseLanguage,
  parseLanguageTag,
  suggestLanguageTag,
  textChain,
} from './localization.ts';
import type { Definition } from './model.ts';
import { joinPointer } from './pointer.ts';
import { asObject, entriesOf, isObject, keysOf, own } from './util.ts';
import type { Obj } from './util.ts';

/** How many keys a warning that counts keys names. */
const FIRST_KEYS = 5;
/** The most characters an asset's `credit` holds, and the one line it is. */
const CREDIT_MAX_CHARS = 300;
const LINE_BREAK = /[\n\r\u2028\u2029]/;
const LETTER = /\p{L}/u;
const DEPTH_LIMIT = 256;

/** A fixed-text place of a definition that holds a string, and that string. */
export interface FixedTextPlace {
  pointer: string;
  value: string;
}

/**
 * Every fixed-text place of a definition that holds a string (core.md
 * section 12.6): `meta.name` and `meta.description`; a grant request's
 * `reason`; the `description` of a capability, a role, a state entry (a
 * view's own too), an action, an input field (of an action, a view or a
 * code module), a type, a rule, a flow, a flow state and a code module; a
 * type's `title`; an asset's `credit`; the agent surface's `instructions`
 * and the descriptions of its tools. Each place is listed whatever it
 * holds, a reference `=t('key')` or a literal text.
 */
export function fixedTextPlaces(definition: Definition): FixedTextPlace[] {
  const d = definition as unknown as Obj;
  const out: FixedTextPlace[] = [];
  const at = (value: unknown, base: string, ...tokens: string[]): void => {
    if (typeof value === 'string') out.push({ pointer: joinPointer(base, ...tokens), value });
  };
  const described = (section: string): void => {
    for (const [name, item] of entriesOf(own(d, section))) at(own(item, 'description'), `/${section}`, name, 'description');
  };
  const fields = (map: unknown, base: string): void => {
    for (const [name, field] of entriesOf(map)) at(own(field, 'description'), base, name, 'description');
  };
  const meta = own(d, 'meta');
  at(own(meta, 'name'), '/meta/name');
  at(own(meta, 'description'), '/meta/description');
  for (const [name, type] of entriesOf(own(d, 'types'))) {
    at(own(type, 'title'), '/types', name, 'title');
    at(own(type, 'description'), '/types', name, 'description');
  }
  described('roles');
  described('capabilities');
  for (const [name, grant] of entriesOf(own(d, 'grants'))) at(own(grant, 'reason'), '/grants', name, 'reason');
  described('state');
  for (const [name, action] of entriesOf(own(d, 'actions'))) {
    at(own(action, 'description'), '/actions', name, 'description');
    fields(own(action, 'input'), joinPointer('/actions', name, 'input'));
  }
  described('rules');
  for (const [name, flow] of entriesOf(own(d, 'flows'))) {
    at(own(flow, 'description'), '/flows', name, 'description');
    for (const [state, decl] of entriesOf(own(flow, 'states'))) at(own(decl, 'description'), '/flows', name, 'states', state, 'description');
  }
  for (const [name, module] of entriesOf(own(d, 'code'))) {
    at(own(module, 'description'), '/code', name, 'description');
    fields(own(module, 'input'), joinPointer('/code', name, 'input'));
  }
  for (const [name, asset] of entriesOf(own(d, 'assets'))) at(own(asset, 'credit'), '/assets', name, 'credit');
  const surfaces = own(d, 'surfaces');
  const agent = own(surfaces, 'agent');
  at(own(agent, 'instructions'), '/surfaces/agent/instructions');
  for (const [name, text] of entriesOf(own(own(agent, 'tools'), 'describe'))) at(text, '/surfaces/agent/tools/describe', name);
  for (const [name, view] of entriesOf(own(own(surfaces, 'visual'), 'views'))) {
    fields(own(view, 'input'), joinPointer('/surfaces/visual/views', name, 'input'));
    for (const [entry, decl] of entriesOf(own(view, 'state'))) at(own(decl, 'description'), '/surfaces/visual/views', name, 'state', entry, 'description');
  }
  return out;
}

/** A value as one language shows it: the references `=t('key')` in it replaced by that language's texts. */
export interface ShownValue {
  /** The language tag. */
  language: string;
  /** The value with each reference replaced by its text, as the language shows it. */
  value: unknown;
  /** The references whose text this language's own table gives: where each is within the value, and its key. */
  texts: { pointer: string; key: string }[];
}

/** A text of a language's own table, without blanks, as it is shown. */
interface OwnText {
  language: string;
  key: string;
  text: string;
}

type Add = (code: string, pointer: string, message: string) => void;

/**
 * Whether a table of the same language and script as `tag` gives `key` along
 * the text chain of `tag`, so that a person shown `tag` reads that key in
 * their language. The rule of `localization.untranslated` and of
 * `languageCoverage`.
 */
function translatedFor(strings: Obj, tag: string, chain: readonly string[], key: string): boolean {
  for (const other of chain) {
    if (!Object.hasOwn(asObject(own(strings, other)), key)) continue;
    return other === tag || chooseLanguage([tag], [other], other).matched;
  }
  return false;
}

/** How much of the default language one language of an app gives in its own language. */
export interface LanguageCoverage {
  /** The language tag, as `localization.strings` writes it. */
  language: string;
  /** Whether it is the default language. */
  isDefault: boolean;
  /** How many keys of the default language a person shown this language reads in it. */
  texts: number;
  /** How many keys the default language has. */
  of: number;
  /** The keys of the default language a person shown this language reads in another language, in the default table's order. */
  missing: string[];
}

/**
 * For each language of `localization.strings`, in the order they are
 * written, how many keys of the default language it gives a text for in its
 * own language (directly, or through a table of the same language and
 * script along its text chain, as `es` does for `es-MX`), and the keys it
 * lacks. By the same rule as the warning `localization.untranslated`, so the
 * two never disagree. Empty for a definition without `localization`, without
 * `strings`, or whose `strings` has no table for its `default`.
 */
export function languageCoverage(definition: unknown): LanguageCoverage[] {
  const localization = own(definition, 'localization');
  const dflt = own(localization, 'default');
  const strings = own(localization, 'strings');
  if (typeof dflt !== 'string' || !isObject(strings)) return [];
  const defaultTable = own(strings, dflt);
  if (!isObject(defaultTable)) return [];
  const defaults = Object.keys(defaultTable);
  const tags = Object.keys(strings);
  return tags.map((tag) => {
    if (tag === dflt) return { language: tag, isDefault: true, texts: defaults.length, of: defaults.length, missing: [] };
    const chain = textChain(tag, tags, dflt);
    const missing = defaults.filter((k) => !translatedFor(strings, tag, chain, k));
    return { language: tag, isDefault: false, texts: defaults.length - missing.length, of: defaults.length, missing };
  });
}

function codePoints(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

function quote(s: string): string {
  return JSON.stringify(s);
}

/** The first keys of a list, and how many more there are. */
function firstKeys(keys: readonly string[]): string {
  const shown = keys.slice(0, FIRST_KEYS).join(', ');
  return keys.length > FIRST_KEYS ? `${shown} and ${keys.length - FIRST_KEYS} more` : shown;
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** A text without blanks as it is shown (`{{` read as `{`), or undefined for a malformed text or one with blanks. */
function plainText(entry: unknown): string | undefined {
  if (typeof entry !== 'string') return undefined;
  const parsed = parseText(entry);
  if (isTextProblem(parsed) || parsed.blanks.size > 0) return undefined;
  return parsed.pieces.join('');
}

/** For a valid entry: the blank names each form inserts, and the blank that chooses the form. */
interface EntryShape {
  blanks: string[];
  by: string | null;
  /** The blanks each form inserts, by form key; a plain text has the one form `other`. */
  forms: Map<string, ReadonlySet<string>>;
}

function shapeOf(entry: unknown): EntryShape | undefined {
  const blanks = entryBlanks(entry);
  if (isTextProblem(blanks)) return undefined;
  const forms = new Map<string, ReadonlySet<string>>();
  if (typeof entry === 'string') {
    const parsed = parseText(entry);
    if (!isTextProblem(parsed)) forms.set('other', parsed.blanks);
  } else {
    for (const [key, text] of entriesOf(own(entry, 'forms'))) {
      const parsed = typeof text === 'string' ? parseText(text) : undefined;
      if (parsed !== undefined && !isTextProblem(parsed)) forms.set(key, parsed.blanks);
    }
  }
  return { blanks: blanks.blanks, by: blanks.by, forms };
}

/** Whether a boolean value of `name` would be inserted into the text: a boolean chooses the form `true` or `false`, else `other`. */
function booleanInserted(shape: EntryShape, name: string): boolean {
  if (name !== shape.by) return shape.blanks.includes(name);
  const chosen = (key: string): ReadonlySet<string> | undefined => shape.forms.get(key) ?? shape.forms.get('other');
  return chosen('true')?.has(name) === true || chosen('false')?.has(name) === true;
}

/** The names an entry takes values for: its blanks and its `by`. */
function namesOf(shape: EntryShape): string[] {
  return shape.by !== null && !shape.blanks.includes(shape.by) ? [...shape.blanks, shape.by] : shape.blanks;
}

function blankList(names: readonly string[]): string {
  return names.map((n) => `{${n}}`).join(', ');
}

/**
 * Checks the `localization` of one definition and every use of its keys.
 * The uses come from the walk of `DefinitionChecker`; `finish` reports what
 * needs all of them.
 */
export class LocalizationChecker {
  private readonly def: Obj;
  private readonly add: Add;
  private readonly localization: Obj | undefined;
  private readonly dflt: string | undefined;
  private readonly strings: Obj | undefined;
  /** The default language's table; undefined without `strings`, or when it has no table for `default`. */
  private readonly defaultTable: Obj | undefined;
  /** The app's own tags, in the order they are written: the keys of `strings`, or the default alone. */
  private readonly tags: string[];
  private readonly used = new Set<string>();
  private readonly referenceCache = new Map<string, string | null>();
  private readonly shapeCache = new Map<string, EntryShape | undefined>();
  private readonly shownLiterals: string[] = [];
  /** Set when an expression of the definition could not be read, so its uses are not known. */
  private unread = false;

  constructor(definition: Obj, add: Add) {
    this.def = definition;
    this.add = add;
    const localization = own(definition, 'localization');
    this.localization = isObject(localization) ? localization : undefined;
    const dflt = own(this.localization, 'default');
    this.dflt = typeof dflt === 'string' ? dflt : undefined;
    const strings = own(this.localization, 'strings');
    this.strings = isObject(strings) ? strings : undefined;
    const table = this.dflt === undefined ? undefined : own(this.strings, this.dflt);
    this.defaultTable = isObject(table) ? table : undefined;
    this.tags = this.strings !== undefined ? Object.keys(this.strings) : this.dflt !== undefined ? [this.dflt] : [];
  }

  /** Notes that an expression did not parse, so `localization.keyUnused` cannot be told. */
  unreadable(): void {
    this.unread = true;
  }

  // Uses

  /**
   * Records a use of a key and reports one whose key the default language
   * lacks. Returns the default entry, or undefined when there is none to
   * check further.
   */
  private use(key: string, pointer: string, what: string): unknown {
    this.used.add(key);
    if (this.localization === undefined) {
      this.add('localization.keyUnknown', pointer, `${what} names the text ${key}, but the definition has no localization; add "localization": { "default": "en", "strings": { "en": { ${quote(key)}: "..." } } }, with the tag of the app's language and the text in it`);
      return undefined;
    }
    if (this.strings === undefined) {
      const tag = this.dflt ?? 'en';
      this.add('localization.keyUnknown', pointer, `${what} names the text ${key}, but localization has no strings; add "strings": { ${quote(tag)}: { ${quote(key)}: "..." } } with the text in ${tag}`);
      return undefined;
    }
    // A missing default table is reported once, as localization.defaultMissing.
    if (this.defaultTable === undefined) return undefined;
    if (Object.hasOwn(this.defaultTable, key)) return this.defaultTable[key];
    const keys = Object.keys(this.defaultTable);
    const elsewhere = this.tags.filter((tag) => tag !== this.dflt && Object.hasOwn(asObject(this.strings![tag]), key));
    const nearest = keys.length === 0 ? `the table of ${this.dflt} has no keys yet` : `the nearest keys are ${nearestBySpelling(keys, key).join(', ')}`;
    const also = elsewhere.length > 0 ? `; ${listNames(elsewhere, 3)} ${elsewhere.length === 1 ? 'has' : 'have'} it, but every key the app names must be in the default language` : '';
    this.add('localization.keyUnknown', pointer, `${what} names the key ${key}, which the default language ${this.dflt} does not have; ${nearest}${also}`);
    return undefined;
  }

  private shape(key: string, entry: unknown): EntryShape | undefined {
    if (!this.shapeCache.has(key)) this.shapeCache.set(key, shapeOf(entry));
    return this.shapeCache.get(key);
  }

  /** A call of `t` found in an expression at `pointer`: its key, and the names of the values it passes. */
  textCall(call: CallExpr, pointer: string): void {
    const first = call.args[0];
    if (first === undefined || first.kind !== 'literal' || typeof first.value !== 'string') return;
    const key = first.value;
    const entry = this.use(key, pointer, `t('${key}')`);
    if (entry === undefined) return;
    const shape = this.shape(key, entry);
    if (shape === undefined) return;
    const values = call.args[1];
    const given = new Set(values !== undefined && values.kind === 'map' ? values.entries.map((e) => e.key) : []);
    const wanted = namesOf(shape);
    const missing = wanted.filter((n) => !given.has(n));
    const extra = [...given].filter((n) => !wanted.includes(n));
    if (missing.length === 0 && extra.length === 0) return;
    const said: string[] = [];
    if (missing.length > 0) said.push(`gives no value for ${missing.length === 1 ? 'the blank' : 'the blanks'} ${missing.join(', ')}`);
    if (extra.length > 0) said.push(`gives ${extra.join(', ')}, which ${extra.length === 1 ? 'is not a blank' : 'are not blanks'} of the entry`);
    const has = wanted.length === 0 ? 'has no blanks' : `has ${blankList(wanted)}${shape.by !== null ? ` (${shape.by} chooses the form)` : ''}`;
    const write = wanted.length === 0 ? `t('${key}')` : `t('${key}', { ${wanted.map((n) => `${n}: ...`).join(', ')} })`;
    this.add('localization.valuesMismatch', pointer, `t('${key}') ${said.join(' and ')}; its entry in the default language ${this.dflt} ${has}, so write ${write}`);
  }

  /** A call of `t` as the static types saw it: a value certain to be a boolean for a blank the default entry inserts. */
  typedTextCall(call: TypedCall, pointer: string): void {
    const first = call.args[0];
    const values = call.args[1];
    const types = call.types[1];
    if (first === undefined || first.kind !== 'literal' || typeof first.value !== 'string') return;
    if (values === undefined || values.kind !== 'map' || types === undefined || types.kind !== 'map') return;
    const key = first.value;
    if (this.defaultTable === undefined || !Object.hasOwn(this.defaultTable, key)) return;
    const shape = this.shape(key, this.defaultTable[key]);
    if (shape === undefined) return;
    for (const name of new Set(values.entries.map((e) => e.key))) {
      if (types.member(name)?.kind !== 'boolean' || !booleanInserted(shape, name)) continue;
      const how = name === shape.by ? `, or give the entry forms true and false that do not show {${name}}` : '';
      this.add('localization.valuesMismatch', pointer, `t('${key}') gives a boolean for ${name}, which the entry in the default language ${this.dflt} shows in its text, and a blank shows only a string, a number or null; give a text${how}`);
    }
  }

  // The text each language shows

  /** The key of a value written exactly as the expression `t('key')`, with no values; null for any other value. */
  referenceKey(value: unknown): string | null {
    if (typeof value !== 'string' || !value.startsWith('=') || value.startsWith('==')) return null;
    let key = this.referenceCache.get(value);
    if (key === undefined) {
      key = null;
      if (/^=\s*t\s*\(/.test(value)) {
        try {
          const expr: Expr = parse(value.slice(1));
          const arg = expr.kind === 'call' && expr.name === 't' && expr.args.length === 1 ? expr.args[0] : undefined;
          if (arg !== undefined && arg.kind === 'literal' && typeof arg.value === 'string') key = arg.value;
        } catch {
          // A syntax error is reported where the expression is checked.
        }
      }
      this.referenceCache.set(value, key);
    }
    return key;
  }

  /** The table of a tag, when it is an object. */
  private table(tag: string): Obj | undefined {
    const table = own(this.strings, tag);
    return isObject(table) ? table : undefined;
  }

  /** The text a language's own table gives a key, without blanks; undefined when it has no such text. */
  private ownText(tag: string, key: string): string | undefined {
    const table = this.table(tag);
    return table !== undefined && Object.hasOwn(table, key) ? plainText(table[key]) : undefined;
  }

  /** The text a language shows for a key: its own, else the default's. */
  private shownText(tag: string, key: string): string | undefined {
    return this.ownText(tag, key) ?? (this.dflt === undefined ? undefined : this.ownText(this.dflt, key));
  }

  /** The languages in the order checks read them: the default first, then the others as written. */
  private languagesInOrder(): string[] {
    if (this.dflt === undefined) return [];
    return [this.dflt, ...this.tags.filter((t) => t !== this.dflt)];
  }

  /**
   * A value that holds references written exactly as the expression
   * `=t('key')`, as each language shows it: one value for each language
   * whose own table gives at least one of those texts. Empty for a value
   * with no reference, or where a text cannot be shown without values.
   */
  inEachLanguage(value: unknown): ShownValue[] {
    if (this.defaultTable === undefined) return [];
    const refs: { pointer: string; key: string }[] = [];
    const find = (v: unknown, pointer: string, depth: number): void => {
      if (depth > DEPTH_LIMIT) return;
      const key = this.referenceKey(v);
      if (key !== null) refs.push({ pointer, key });
      else if (Array.isArray(v)) v.forEach((x, i) => find(x, `${pointer}/${i}`, depth + 1));
      else if (isObject(v)) for (const k of Object.keys(v)) find(v[k], joinPointer(pointer, k), depth + 1);
    };
    find(value, '', 0);
    if (refs.length === 0) return [];
    const out: ShownValue[] = [];
    for (const language of this.languagesInOrder()) {
      const texts = refs.filter((r) => this.ownText(language, r.key) !== undefined);
      if (texts.length === 0) continue;
      const replace = (v: unknown, pointer: string, depth: number): unknown => {
        if (depth > DEPTH_LIMIT) return v;
        const key = this.referenceKey(v);
        if (key !== null) return this.shownText(language, key) ?? v;
        if (Array.isArray(v)) return v.map((x, i) => replace(x, `${pointer}/${i}`, depth + 1));
        if (isObject(v)) {
          const copy: Obj = {};
          for (const k of Object.keys(v)) Object.defineProperty(copy, k, { value: replace(v[k], joinPointer(pointer, k), depth + 1), enumerable: true, writable: true, configurable: true });
          return copy;
        }
        return v;
      };
      out.push({ language, value: replace(value, '', 0), texts });
    }
    return out;
  }

  /** For a value written exactly as `=t('key')`: the text of each language whose own table gives one. */
  ownTexts(value: unknown): OwnText[] {
    const key = this.referenceKey(value);
    if (key === null || this.defaultTable === undefined) return [];
    const out: OwnText[] = [];
    for (const language of this.languagesInOrder()) {
      const text = this.ownText(language, key);
      if (text !== undefined) out.push({ language, key, text });
    }
    return out;
  }

  /**
   * The languages in which two values show the same words (equal after
   * trimming and without regard to case), where at least one of them is a
   * reference. A literal text shows the same in every language.
   */
  sameWords(a: unknown, b: unknown): string[] {
    const ka = this.referenceKey(a);
    const kb = this.referenceKey(b);
    if (ka === null && kb === null) return [];
    const literal = (v: unknown): string | undefined => (typeof v === 'string' && !v.startsWith('=') ? v : typeof v === 'string' && v.startsWith('==') ? v.slice(1) : undefined);
    const out: string[] = [];
    for (const language of this.languagesInOrder()) {
      const ta = ka !== null ? this.shownText(language, ka) : literal(a);
      const tb = kb !== null ? this.shownText(language, kb) : literal(b);
      if (ta !== undefined && tb !== undefined && ta.trim().toLowerCase() === tb.trim().toLowerCase()) out.push(language);
    }
    return out;
  }

  /** A literal text a person sees, for `localization.directionUndeclared`. */
  shownLiteral(value: unknown): void {
    if (typeof value !== 'string' || (value.startsWith('=') && !value.startsWith('=='))) return;
    this.shownLiterals.push(value.startsWith('==') ? value.slice(1) : value);
  }

  // The whole definition

  /** Reports everything that needs the whole definition: the tables, the fixed places, the translations and the unused keys. */
  finish(): void {
    this.fixedPlaces();
    if (this.localization === undefined) {
      this.directionUndeclared();
      return;
    }
    this.tagChecks();
    this.entries();
    this.floors();
    if (this.defaultTable === undefined) return;
    this.translations();
    this.unused();
  }

  private fixedPlaces(): void {
    for (const { pointer, value } of fixedTextPlaces(this.def as unknown as Definition)) {
      const match = FIXED_TEXT_REFERENCE.exec(value);
      if (match === null) {
        if (value.startsWith('=t(')) this.fixedTextForm(pointer, value);
        else if (pointer === '/meta/name' || pointer === '/meta/description') this.shownLiteral(value);
        continue;
      }
      const key = match[1]!;
      if (this.use(key, pointer, `the reference ${value}`) === undefined) continue;
      this.fixedNeedsPlainText(pointer, value, key);
      if (/^\/assets\/[^/]+\/credit$/.test(pointer)) this.credit(pointer, value, key);
    }
  }

  private fixedTextForm(pointer: string, value: string): void {
    let how = 'a reference to a text is exactly =t(\'key\'), with single quotes, no spaces and no values';
    try {
      const expr = parse(value.slice(1));
      const arg = expr.kind === 'call' && expr.name === 't' ? expr.args[0] : undefined;
      if (arg !== undefined && arg.kind === 'literal' && typeof arg.value === 'string') {
        how = expr.kind === 'call' && expr.args.length > 1
          ? `a fixed text takes no values, so name a text without blanks and write =t('${arg.value}')`
          : `write =t('${arg.value}'), with single quotes and no spaces`;
      }
    } catch {
      // Not an expression at all: the general spelling is the advice.
    }
    this.add('localization.fixedTextForm', pointer, `this place holds fixed text, so ${quote(value)} is shown as these characters, not as a text of the app's table; ${how}`);
  }

  private fixedNeedsPlainText(pointer: string, value: string, key: string): void {
    const problems: string[] = [];
    for (const language of this.languagesInOrder()) {
      const table = this.table(language);
      if (table === undefined || !Object.hasOwn(table, key)) continue;
      const entry = table[key];
      if (typeof entry !== 'string') {
        if (!isTextProblem(entryBlanks(entry))) problems.push(`in ${language} it is forms`);
        continue;
      }
      const parsed = parseText(entry);
      // A malformed text is reported as localization.entryInvalid.
      if (isTextProblem(parsed)) continue;
      if (parsed.blanks.size > 0) problems.push(`in ${language} it holds ${blankList([...parsed.blanks])}`);
      else if (parsed.pieces.join('') === '') problems.push(`in ${language} it is empty`);
    }
    if (problems.length === 0) return;
    this.add('localization.fixedNeedsPlainText', pointer, `${value} is at a place of fixed text, which shows the text of ${key} as it is, with no values, so the entry must be a text without blanks that is not empty in every language; ${problems.join(', ')}`);
  }

  /** An asset's credit is one line of at most 300 characters, in every language. */
  private credit(pointer: string, value: string, key: string): void {
    for (const language of this.languagesInOrder()) {
      const text = this.ownText(language, key);
      if (text === undefined) continue;
      const length = codePoints(text);
      if (LINE_BREAK.test(text)) this.add('schema.invalid', pointer, `an asset's credit is one line, but the ${language} text of ${key}, which ${value} shows here, holds a line break`);
      else if (length > CREDIT_MAX_CHARS) this.add('schema.invalid', pointer, `an asset's credit is at most ${CREDIT_MAX_CHARS} characters, but the ${language} text of ${key}, which ${value} shows here, is ${length}`);
    }
  }

  private tagChecks(): void {
    const loc = this.localization!;
    const invalid = (tag: string, where: string, pointer: string): string | null => {
      if (parseLanguageTag(tag) !== null) return null;
      const suggestion = suggestLanguageTag(tag);
      const first = tag.split(/[-_]/)[0]!.toLowerCase();
      let why = '';
      if (first === 'und') why = '; und names no language';
      else if (Object.hasOwn(LANGUAGE_TABLES.aliases, first)) why = `; ${first} is an old code`;
      const fix = suggestion !== null ? `; write ${quote(suggestion)}` : '; a tag is written language[-Script][-REGION] in exactly this case, such as "en", "pt-BR", "zh-Hant" or "es-419"';
      this.add('localization.tagInvalid', pointer, `${where} ${quote(tag)} is not a language tag${why}${fix}`);
      return suggestion;
    };
    if (this.dflt !== undefined) invalid(this.dflt, 'the default language', '/localization/default');
    const suggestions: (string | null)[] = [];
    for (const tag of keysOf(this.strings)) suggestions.push(invalid(tag, 'the language', joinPointer('/localization/strings', tag)));
    if (this.strings !== undefined && this.dflt !== undefined && this.defaultTable === undefined && !suggestions.includes(this.dflt)) {
      const others = Object.keys(this.strings);
      const choose = others.length > 0 ? ` or make default one of ${listNames(others, 5)}` : '';
      this.add('localization.defaultMissing', '/localization/strings', `strings has no table for the default language ${this.dflt}, which must hold every key the app names; add ${quote(this.dflt)}: { ... }${choose}`);
    }
    // A bare zh or sr: one warning for each tag, at its table when it has one.
    const seen = new Set<string>();
    const unclear = (tag: string, pointer: string): void => {
      const parsed = parseLanguageTag(tag);
      if (parsed === null || parsed.script !== null || (parsed.language !== 'zh' && parsed.language !== 'sr') || seen.has(tag)) return;
      seen.add(tag);
      const [a, b] = parsed.language === 'zh' ? ['Hans', 'Hant'] : ['Cyrl', 'Latn'];
      const spell = (script: string): string => quote([parsed.language, script, parsed.region].filter((x) => x !== null).join('-'));
      this.add('localization.scriptUnclear', pointer, `${quote(tag)} does not name its script, so which script a host takes depends on the region; write ${spell(a!)} or ${spell(b!)}`);
    };
    for (const tag of keysOf(this.strings)) unclear(tag, joinPointer('/localization/strings', tag));
    if (this.dflt !== undefined && typeof own(loc, 'default') === 'string') unclear(this.dflt, '/localization/default');
  }

  private entries(): void {
    for (const [tag, table] of entriesOf(this.strings)) {
      for (const [key, entry] of entriesOf(table)) {
        const problem = entryBlanks(entry);
        if (!isTextProblem(problem)) continue;
        const pointer = joinPointer('/localization/strings', tag, key);
        const at = problem.form !== undefined && Object.hasOwn(asObject(own(entry, 'forms')), problem.form) ? joinPointer(pointer, 'forms', problem.form) : pointer;
        const where = problem.at !== undefined ? ` (at character ${problem.at + 1}${problem.form !== undefined ? ` of the form ${quote(problem.form)}` : ''})` : problem.form !== undefined ? ` (the form ${quote(problem.form)})` : '';
        this.add('localization.entryInvalid', at, `the ${tag} entry of ${key} is malformed${where}: ${problem.problem}`);
      }
    }
  }

  private floors(): void {
    const tags = keysOf(this.strings);
    if (tags.length > FLOOR_LOCALIZATION_LANGUAGES) {
      this.add('localization.languagesBeyondFloor', '/localization/strings', `strings has ${tags.length} languages; every host accepts ${FLOOR_LOCALIZATION_LANGUAGES}, and a host may refuse an app with more`);
    }
    const large = tags.filter((tag) => keysOf(this.strings![tag]).length > FLOOR_LOCALIZATION_KEYS);
    if (large.length > 0) {
      const first = large[0]!;
      const more = large.length > 1 ? `, and so ${large.length === 2 ? 'has' : 'have'} ${listNames(large.slice(1), 5)}` : '';
      this.add('localization.keysBeyondFloor', joinPointer('/localization/strings', first), `${first} has ${keysOf(this.strings![first]).length} keys, more than the ${FLOOR_LOCALIZATION_KEYS} in one language every host accepts${more}`);
    }
    const beyond: { pointer: string; what: string }[] = [];
    for (const tag of tags) {
      for (const [key, entry] of entriesOf(this.strings![tag])) {
        const pointer = joinPointer('/localization/strings', tag, key);
        if (typeof entry === 'string') {
          if (codePoints(entry) > FLOOR_LOCALIZATION_TEXT_CHARS) beyond.push({ pointer, what: `the ${tag} text of ${key} is ${codePoints(entry)} characters, more than the ${FLOOR_LOCALIZATION_TEXT_CHARS} in one text every host accepts` });
          continue;
        }
        const forms = asObject(own(entry, 'forms'));
        const keys = Object.keys(forms);
        if (keys.length > FLOOR_LOCALIZATION_FORMS) {
          beyond.push({ pointer, what: `the ${tag} entry of ${key} has ${keys.length} forms, more than the ${FLOOR_LOCALIZATION_FORMS} in one entry every host accepts` });
          continue;
        }
        const long = keys.find((k) => typeof forms[k] === 'string' && codePoints(forms[k] as string) > FLOOR_LOCALIZATION_TEXT_CHARS);
        if (long !== undefined) beyond.push({ pointer, what: `the form ${quote(long)} of the ${tag} entry of ${key} is ${codePoints(forms[long] as string)} characters, more than the ${FLOOR_LOCALIZATION_TEXT_CHARS} in one text every host accepts (each form counts alone)` });
      }
    }
    if (beyond.length > 0) {
      const more = beyond.length > 1 ? `; ${count(beyond.length - 1, 'more entry is', 'more entries are')} beyond these sizes` : '';
      this.add('localization.textBeyondFloor', beyond[0]!.pointer, `${beyond[0]!.what}${more}`);
    }
  }

  private translations(): void {
    const dflt = this.dflt!;
    const defaults = Object.keys(this.defaultTable!);
    const defaultSet = new Set(defaults);
    for (const tag of this.tags) {
      if (tag === dflt) continue;
      const table = this.table(tag);
      if (table === undefined) continue;
      const pointer = joinPointer('/localization/strings', tag);
      const keys = Object.keys(table);
      const chain = textChain(tag, this.tags, dflt);
      const missing = defaults.filter((k) => !translatedFor(this.strings!, tag, chain, k));
      if (missing.length > 0) {
        this.add('localization.untranslated', pointer, `${tag} has no text for ${missing.length} of the ${defaults.length} keys of the default language ${dflt}, so a person shown ${tag} reads them in another language: ${firstKeys(missing)}`);
      }
      const stray = keys.filter((k) => !defaultSet.has(k));
      if (stray.length > 0) {
        this.add('localization.keyNotInDefault', pointer, `${count(stray.length, 'key', 'keys')} of ${tag} ${stray.length === 1 ? 'is' : 'are'} not in the default language ${dflt}, and every key the app names must be there, so ${stray.length === 1 ? 'it is' : 'they are'} never shown: ${firstKeys(stray)}; add ${stray.length === 1 ? 'it' : 'them'} to ${dflt}, or remove ${stray.length === 1 ? 'it' : 'them'}`);
      }
      const same = keys.filter((k) => {
        const d = this.defaultTable![k];
        return defaultSet.has(k) && typeof d === 'string' && table[k] === d && codePoints(d) > 3 && LETTER.test(d);
      });
      if (same.length > 0) {
        this.add('localization.sameAsDefault', pointer, `${count(same.length, 'text', 'texts')} of ${tag} ${same.length === 1 ? 'is' : 'are'} the same as in the default language ${dflt}, so ${same.length === 1 ? 'it reads' : 'they read'} as untranslated: ${firstKeys(same)}; translate ${same.length === 1 ? 'it' : 'them'}, or remove ${same.length === 1 ? 'it' : 'them'} to show the ${dflt} text`);
      }
      for (const key of keys) this.blankUnknown(tag, key, table[key]);
    }
    const notes = own(this.localization, 'notes');
    const strayNotes = keysOf(notes).filter((k) => !defaultSet.has(k));
    if (strayNotes.length > 0) {
      this.add('localization.keyNotInDefault', '/localization/notes', `${count(strayNotes.length, 'note is', 'notes are')} for ${strayNotes.length === 1 ? 'a key' : 'keys'} the default language ${dflt} does not have: ${firstKeys(strayNotes)}; a note belongs to a key of the default language`);
    }
  }

  private blankUnknown(tag: string, key: string, entry: unknown): void {
    if (!Object.hasOwn(this.defaultTable!, key)) return;
    const mine = shapeOf(entry);
    const theirs = this.shape(key, this.defaultTable![key]);
    if (mine === undefined || theirs === undefined) return;
    const allowed = new Set(namesOf(theirs));
    const unknown = mine.blanks.filter((n) => !allowed.has(n));
    const by = mine.by !== null && !allowed.has(mine.by) ? mine.by : null;
    if (unknown.length === 0 && by === null) return;
    const said: string[] = [];
    if (unknown.length > 0) said.push(`shows ${blankList(unknown)}`);
    if (by !== null) said.push(`chooses its form by ${by}`);
    const has = allowed.size === 0 ? 'has no blanks' : `has ${blankList([...allowed])}`;
    this.add('localization.blankUnknown', joinPointer('/localization/strings', tag, key), `the ${tag} entry of ${key} ${said.join(' and ')}, which the entry in the default language ${this.dflt} does not have, so t() never gives ${unknown.length + (by !== null ? 1 : 0) === 1 ? 'it a value' : 'them values'}; the default entry ${has}`);
  }

  private unused(): void {
    if (this.unread) return;
    const unused = Object.keys(this.defaultTable!).filter((k) => !this.used.has(k));
    if (unused.length === 0) return;
    this.add('localization.keyUnused', joinPointer('/localization/strings', this.dflt!), `${count(unused.length, 'key', 'keys')} of the default language ${this.dflt} ${unused.length === 1 ? 'is' : 'are'} named by no t() call and no fixed-text reference: ${firstKeys(unused)}; use ${unused.length === 1 ? 'it' : 'them'}, or remove ${unused.length === 1 ? 'it' : 'them'}`);
  }

  private directionUndeclared(): void {
    const visual = own(own(this.def, 'surfaces'), 'visual');
    for (const view of Object.values(asObject(own(visual, 'views')))) this.shownLiteral(own(view, 'title'));
    for (const section of navigationSections(own(visual, 'navigation'))) this.shownLiteral(own(section, 'label'));
    for (const action of Object.values(asObject(own(this.def, 'actions')))) {
      this.shownLiteral(own(own(action, 'confirm'), 'message'));
      this.shownLiteral(own(own(action, 'done'), 'message'));
    }
    const texts = this.shownLiterals.filter((t) => firstStrong(t) !== null);
    if (texts.length < 5) return;
    const rtl = texts.filter((t) => firstStrong(t) === 'rtl');
    if (rtl.length * 2 <= texts.length) return;
    const hebrew = rtl.some((t) => /[\u0590-\u05ff]/.test(t));
    const tag = hebrew ? 'he' : 'ar';
    this.add('localization.directionUndeclared', '', `${rtl.length} of the ${texts.length} texts people see begin in a right-to-left script, but the definition does not say its language, so a host lays the app out left to right; add "localization": { "default": ${quote(tag)} }, with the tag of the app's language (such as ar, fa, ur or he)`);
  }
}

/** The sections of the main navigation, those inside groups too. */
function navigationSections(navigation: unknown): unknown[] {
  const out: unknown[] = [];
  for (const entry of Array.isArray(navigation) ? navigation : []) {
    if (isObject(entry) && Array.isArray(entry['sections'])) out.push(...entry['sections']);
    else out.push(entry);
  }
  return out;
}
