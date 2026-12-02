/**
 * Expressions in words. A phrase is built from the syntax tree; anything
 * that has no faithful phrase is shown as the formula itself, introduced by
 * the words "the formula", because a wrong paraphrase is worse than none.
 */
import { isObject, own } from './util.ts';
import { freeIdentifiers, parse } from '@openappdefinition/expr';
import type { Expr, LetExpr, MacroExpr } from '@openappdefinition/expr';
import type { FieldMap, Linked } from '@openappdefinition/core';
import type { Text } from './model.ts';
import { cat, formula, isNameShaped, joinList, lit, nm, num, ordinal, plain, singular, t, words, durationWords } from './text.ts';
import { kindOfType } from './typewords.ts';
import type { Kind } from './typewords.ts';
import { unparse } from './unparse.ts';

/** Where an expression sits, so the words for `input`, `event` and `item` fit. All fields are optional. */
export interface ExpressionContext {
  /** The linked definition, used for the types of state entries and the names of parts. */
  linked?: Linked;
  /**
   * How `input` reads: `action` ("the amount given"), `grant` ("the amount
   * in the request", for a grant's `where`), or `generic` ("the input's amount").
   */
  input?: 'action' | 'grant' | 'generic';
  /** The action's input fields, for the kinds of values they hold. */
  inputFields?: FieldMap | undefined;
  /**
   * How `item` reads. `noun` names one element ("request" gives "the
   * request's amount"); `its` reads "its amount", as in the `where` of a
   * `remove` step.
   */
  item?: { noun?: string; its?: boolean };
  /** What `event` holds: a state change, a flow transition, a control event, or a payload. */
  event?: 'changes' | 'flow' | 'control' | 'payload';
  /** Local names bound by `as`, `let` or `indexAs` that are in scope. */
  locals?: readonly string[];
  /**
   * In a view: the names of its view state entries, so `view.<name>` reads
   * as the screen's own value rather than as a value it was opened with.
   */
  viewState?: readonly string[];
  /**
   * Show the values written in the expression that could be the value it
   * produces as "a value written in the definition", for the formula of a
   * sensitive entry, which could otherwise spell out the value it holds. A
   * value it is only compared with decides a condition and is kept.
   */
  withholdLiterals?: boolean;
  /**
   * `true`: read the expression as a condition, so a bare value `x` reads
   * "x is true". `false`: read it as a value, so a condition reads "whether
   * ...". Absent: neither adjustment.
   */
  condition?: boolean;
}

// Precedence of phrases, lowest binding first in the sense that a phrase
// with a higher number needs parentheses inside one with a lower number.
const ATOM = 0;
const COMPOUND = 1;
const MUL = 2;
const ADD = 3;
const CMP = 4;
const AND = 5;
const OR = 6;
const COND = 7;

interface Phrase {
  text: Text;
  prec: number;
}

class Unphraseable extends Error {
  readonly variable: string | undefined;
  constructor(variable?: string) {
    super('no faithful phrase');
    this.variable = variable;
  }
}

interface MacroBinding {
  name: string;
  /**
   * `value`: members read as bare names ("amount"); `predicate`: members
   * read "its amount"; `noun`: the element is named by a noun from its list
   * ("the receipt's reference"), used when another list operation is nested
   * inside, so "its" can only mean the inner element. `local`: a name bound
   * by `let`, read as the name itself.
   */
  style: 'value' | 'predicate' | 'noun' | 'local';
  noun?: string;
  /** For a `let` name, the kind of value it holds. */
  kind?: Kind;
}

const macroMemo = new WeakMap<Expr, boolean>();

/** Whether a tree holds a list macro, worked out once per node. */
function containsMacro(e: Expr): boolean {
  const known = macroMemo.get(e);
  if (known !== undefined) return known;
  const result = e.kind === 'macro' || children(e).some((c) => containsMacro(c));
  macroMemo.set(e, result);
  return result;
}

/** A noun for one element of a list: `state.receipts` gives "receipt". */
function elementNoun(e: Expr): string | undefined {
  if (e.kind === 'default') return elementNoun(e.value);
  if (e.kind === 'macro' && ['filter', 'sortBy', 'distinctBy'].includes(e.name)) return elementNoun(e.target);
  const path = staticPath(e);
  const last = path?.[path.length - 1];
  if (path === undefined || path.length < 2 || last === undefined || !isNameShaped(last)) return undefined;
  const w = words(last);
  return singular(w) ?? `${w} entry`;
}

const ph = (text: Text, prec: number): Phrase => ({ text, prec });
const paren = (p: Phrase): Text => cat('(', p.text, ')');

/** Wraps a phrase in parentheses when its precedence exceeds `max`, or equals COMPOUND and `openOk` is false. */
function fit(p: Phrase, max: number, openOk = false): Text {
  if (p.prec > max || (p.prec === COMPOUND && !openOk && max >= COMPOUND)) return paren(p);
  return p.text;
}

const DATE_LIKE = /^\d{4}-\d{2}-\d{2}($|T)/;

const COMPARE_WORDS: Record<string, [string, string]> = {
  '<': ['is less than', 'is before'],
  '<=': ['is at most', 'is on or before'],
  '>': ['is more than', 'is after'],
  '>=': ['is at least', 'is on or after'],
};

const NEGATED_COMPARE: Record<string, string> = { '<': '>=', '<=': '>', '>': '<=', '>=': '<' };

const SOURCE_STATUS: Record<string, [string, string]> = {
  idle: ['has not been loaded yet', 'has been asked for'],
  loading: ['is loading', 'is not loading'],
  ready: ['has loaded', 'has not loaded'],
  error: ['failed to load', 'did not fail to load'],
};

const SURFACE_WORDS: Record<string, string> = {
  visual: 'the request came from a screen',
  voice: 'the request came by voice',
  agent: 'the request came from an agent',
};

const USER_KIND: Record<string, string> = { person: 'a person', agent: 'an agent', app: 'the app itself' };

function isLit(e: Expr, value?: unknown): boolean {
  return e.kind === 'literal' && (value === undefined || e.value === value);
}

/** The value of a number literal, or undefined. */
function numLit(e: Expr | undefined): number | undefined {
  if (e !== undefined && e.kind === 'unary' && e.op === '-' && e.operand.kind === 'literal' && typeof e.operand.value === 'number') return e.operand.value === 0 ? 0 : -e.operand.value;
  return e !== undefined && e.kind === 'literal' && typeof e.value === 'number' ? e.value : undefined;
}

function isStringLit(e: Expr): e is Extract<Expr, { kind: 'literal' }> & { value: string } {
  return e.kind === 'literal' && typeof e.value === 'string';
}

/** `root.a.b` as names, or undefined when the chain has any computed step. */
function staticPath(e: Expr): string[] | undefined {
  const out: string[] = [];
  let cur: Expr = e;
  for (;;) {
    if (cur.kind === 'member') {
      out.unshift(cur.name);
      cur = cur.target;
    } else if (cur.kind === 'index' && isStringLit(cur.index)) {
      out.unshift(cur.index.value);
      cur = cur.target;
    } else if (cur.kind === 'ident') {
      out.unshift(cur.name);
      return out;
    } else return undefined;
  }
}

interface ChainStep {
  name?: string;
  index?: Expr;
  target: Expr;
}

function decompose(e: Expr): { root: Expr; steps: ChainStep[] } {
  const steps: ChainStep[] = [];
  let cur: Expr = e;
  while (cur.kind === 'member' || cur.kind === 'index') {
    if (cur.kind === 'member') steps.unshift({ name: cur.name, target: cur.target });
    else if (isStringLit(cur.index)) steps.unshift({ name: cur.index.value, target: cur.target });
    else steps.unshift({ index: cur.index, target: cur.target });
    cur = cur.target;
  }
  return { root: cur, steps };
}

const FUNCTION_KINDS: Record<string, Kind> = {
  size: 'number', sum: 'number', avg: 'number', abs: 'number', floor: 'number', ceil: 'number', round: 'number', int: 'number', number: 'number',
  string: 'string', bool: 'boolean', type: 'string', keys: 'list', values: 'list', entries: 'list', flatten: 'list', distinct: 'list', range: 'list',
  contains: 'boolean', startsWith: 'boolean', endsWith: 'boolean', lower: 'string', upper: 'string', trim: 'string', split: 'list', join: 'string',
  replace: 'string', substring: 'string', indexOf: 'number', padStart: 'string', padEnd: 'string', addDays: 'date', addMonths: 'date',
  addDuration: 'date', daysBetween: 'number', durationBetween: 'number', datePart: 'number', startOf: 'date', toDate: 'date', seconds: 'number',
  random: 'number', uuid: 'string', merge: 'map', compact: 'map', enumerate: 'list', matches: 'boolean', atTime: 'date', dateIn: 'date',
  formatNumber: 'string', formatDate: 'string', relativeTime: 'string', plural: 'string', can: 'boolean', canSend: 'boolean', t: 'string',
};

const MACRO_KINDS: Record<string, Kind> = {
  map: 'list', filter: 'list', all: 'boolean', exists: 'boolean', count: 'number', sortBy: 'list', groupBy: 'map', indexBy: 'map', sumBy: 'number', distinctBy: 'list',
};

/** The work budget ran out: the expression is shown as written instead. */
class OutOfBudget extends Error {
  constructor() {
    super('phrasing budget exhausted');
  }
}

/** Work allowed per syntax node, and a floor for small expressions. */
const WORK_PER_NODE = 48;
const WORK_FLOOR = 512;

/** The number of syntax nodes in a tree. */
export function nodeCount(e: Expr): number {
  let n = 0;
  const stack: Expr[] = [e];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    n++;
    stack.push(...children(cur));
  }
  return n;
}

function children(e: Expr): Expr[] {
  switch (e.kind) {
    case 'literal':
    case 'ident': return [];
    case 'member': return [e.target];
    case 'index': return [e.target, e.index];
    case 'call': return e.args;
    case 'method': return [e.target, ...e.args];
    case 'macro': return [e.target, e.body];
    case 'has': return [e.path];
    case 'default': return [e.value, e.fallback];
    case 'let': return [e.value, e.body];
    case 'unary': return [e.operand];
    case 'binary': return [e.left, e.right];
    case 'conditional': return [e.test, e.consequent, e.alternate];
    case 'list': return e.items;
    case 'map': return e.entries.map((en) => en.value);
    case 'template': return e.values;
  }
}

type Memo = { ok: Phrase | Kind } | { err: unknown };

/**
 * Turns one syntax tree into words. Every node is phrased, and its kind
 * worked out, at most once for each set of names in scope (results are kept
 * per node), and the total work is bounded in proportion to the size of the
 * tree: when it runs out the whole expression is shown as its formula.
 */
class Phraser {
  private readonly ctx: ExpressionContext;
  private readonly macros: MacroBinding[] = [];
  /** An id for each distinct stack of bound names, so results can be kept per node and scope. */
  private readonly scopeIds: number[] = [];
  private readonly scopeIntern = new Map<string, number>();
  private readonly memo = new WeakMap<Expr, Map<string, Memo>>();
  private readonly freeMemo = new WeakMap<Expr, string[]>();
  /** Units of work done so far, one per node phrased or kind worked out, and the limit. */
  visits = 0;
  private readonly limit: number;

  constructor(ctx: ExpressionContext, size = 0) {
    this.ctx = ctx;
    this.limit = size > 0 ? WORK_FLOOR + WORK_PER_NODE * size : Number.POSITIVE_INFINITY;
  }

  private scopeId(): number {
    return this.scopeIds.length === 0 ? 0 : this.scopeIds[this.scopeIds.length - 1]!;
  }

  /** Runs `fn` with a name bound by a list macro or `let`. */
  private bound<T>(binding: MacroBinding, fn: () => T): T {
    const key = `${this.scopeId()}|${binding.name}|${binding.style}|${binding.noun ?? ''}|${binding.kind ?? ''}`;
    let id = this.scopeIntern.get(key);
    if (id === undefined) {
      id = this.scopeIntern.size + 1;
      this.scopeIntern.set(key, id);
    }
    this.macros.push(binding);
    this.scopeIds.push(id);
    try {
      return fn();
    } finally {
      this.macros.pop();
      this.scopeIds.pop();
    }
  }

  /** A result kept per node, method and scope; the work is counted when it is first computed. */
  private once<T extends Phrase | Kind>(e: Expr, method: string, fn: () => T): T {
    let byNode = this.memo.get(e);
    if (byNode === undefined) {
      byNode = new Map();
      this.memo.set(e, byNode);
    }
    const key = `${method}:${this.scopeId()}`;
    const found = byNode.get(key);
    if (found !== undefined) {
      if ('err' in found) throw found.err;
      return found.ok as T;
    }
    if (++this.visits > this.limit) throw new OutOfBudget();
    try {
      const ok = fn();
      byNode.set(key, { ok });
      return ok;
    } catch (err) {
      if (err instanceof OutOfBudget) throw err;
      byNode.set(key, { err });
      throw err;
    }
  }

  private free(e: Expr): string[] {
    let found = this.freeMemo.get(e);
    if (found === undefined) {
      found = freeIdentifiers(e);
      this.freeMemo.set(e, found);
    }
    return found;
  }

  // Kinds

  kind(e: Expr): Kind {
    return this.once(e, 'kind', () => this.kindRaw(e));
  }

  private kindRaw(e: Expr): Kind {
    switch (e.kind) {
      case 'literal':
        if (e.value === null) return 'null';
        if (typeof e.value === 'number') return 'number';
        if (typeof e.value === 'boolean') return 'boolean';
        return DATE_LIKE.test(e.value) ? 'date' : 'string';
      case 'template': return 'string';
      case 'list': return 'list';
      case 'map': return 'map';
      case 'has': return 'boolean';
      case 'unary': return e.op === '!' ? 'boolean' : 'number';
      case 'default': {
        const k = this.kind(e.value);
        return k !== 'unknown' && k !== 'null' ? k : this.kind(e.fallback);
      }
      case 'conditional': {
        const a = this.kind(e.consequent);
        const b = this.kind(e.alternate);
        if (a === b) return a;
        if (a === 'null') return b;
        if (b === 'null') return a;
        return 'unknown';
      }
      case 'binary':
        switch (e.op) {
          case '+': {
            const a = this.kind(e.left);
            const b = this.kind(e.right);
            if (a === 'string' || b === 'string') return 'string';
            if (a === 'list' || b === 'list') return 'list';
            if (a === 'number' || b === 'number') return 'number';
            return 'unknown';
          }
          case '-':
          case '*':
          case '/':
          case '%':
            return 'number';
          default:
            return 'boolean';
        }
      case 'call':
      case 'method': {
        if (e.name === 'min' || e.name === 'max' || e.name === 'first' || e.name === 'last') {
          const args = e.kind === 'method' ? [e.target, ...e.args] : e.args;
          if (args.length > 1) return this.kind(args[0]!);
          return 'unknown';
        }
        if (e.name === 'reverse' || e.name === 'slice') {
          const args = e.kind === 'method' ? [e.target, ...e.args] : e.args;
          return args[0] !== undefined ? this.kind(args[0]) : 'unknown';
        }
        return FUNCTION_KINDS[e.name] ?? 'unknown';
      }
      case 'macro':
        return MACRO_KINDS[e.name] ?? 'unknown';
      case 'let': {
        const k = this.kind(e.value);
        return this.bound({ name: e.name, style: 'local', kind: k }, () => this.kind(e.body));
      }
      case 'ident':
      case 'member':
      case 'index':
        return this.refKind(e);
    }
  }

  private refKind(e: Expr): Kind {
    const path = staticPath(e);
    if (path === undefined) return 'unknown';
    const [root, ...rest] = path;
    const bound = this.binder(root!);
    if (bound !== undefined) return bound.style === 'local' && rest.length === 0 ? bound.kind ?? 'unknown' : 'unknown';
    if (this.ctx.locals?.includes(root!) === true) return 'unknown';
    switch (root) {
      case 'state': {
        if (rest.length === 0) return 'map';
        const entry = own(own(this.ctx.linked?.definition, 'state'), rest[0]!);
        return kindOfType(this.ctx.linked, own(entry, 'type'), rest.slice(1));
      }
      case 'input': {
        if (rest.length === 0) return 'map';
        const field = own(this.ctx.inputFields, rest[0]!);
        return kindOfType(this.ctx.linked, own(field, 'type'), rest.slice(1));
      }
      case 'env':
        if (rest[0] === 'now' || rest[0] === 'today') return rest.length === 1 ? 'date' : 'unknown';
        if (rest[0] === 'online') return 'boolean';
        return rest.length === 1 ? 'string' : 'unknown';
      case 'sources':
        if (rest[1] === 'updatedAt') return 'date';
        if (rest[1] === 'status') return 'string';
        if (rest[1] === 'partial') return 'boolean';
        return 'unknown';
      case 'grants':
        return rest.length === 2 && (rest[1] === 'held' || rest[1] === 'declined') ? 'boolean' : 'unknown';
      case 'capabilities':
        return rest[1] === 'available' ? 'boolean' : 'unknown';
      case 'user':
        if (rest[0] === 'roles') return rest.length === 1 ? 'list' : 'unknown';
        if (rest[0] === 'id' || rest[0] === 'name' || rest[0] === 'kind') return 'string';
        if (rest[0] === 'person' && (rest[1] === 'id' || rest[1] === 'name') && rest.length === 2) return 'string';
        return 'unknown';
      case 'index':
        return 'number';
      case 'flows':
        return rest[1] === 'state' ? 'string' : 'unknown';
      default:
        return 'unknown';
    }
  }

  /** The innermost macro variable or `let` name called `name`, if any. */
  private binder(name: string): MacroBinding | undefined {
    for (let i = this.macros.length - 1; i >= 0; i--) if (this.macros[i]!.name === name) return this.macros[i];
    return undefined;
  }

  // Entry points

  top(e: Expr, condition: boolean | undefined): Text {
    const p = this.guard(e, () => (condition === true ? this.cond(e) : this.value(e)));
    // A condition used as a value reads "whether ...".
    if (condition === false && p.prec >= CMP && p.prec <= OR && this.kind(e) === 'boolean' && !(p.text[0]?.type === 'text' && p.text[0].text.startsWith('whether '))) {
      return cat('whether ', p.text);
    }
    return p.text;
  }

  /**
   * Runs a phrase builder; on failure, shows the formula. A failure about an
   * enclosing macro's variable keeps propagating, and so does any formula
   * that would mention such a variable, since a reader could not tell what
   * it stands for: the enclosing macro is shown as a formula instead.
   */
  private guard(e: Expr, fn: () => Phrase): Phrase {
    try {
      return fn();
    } catch (err) {
      if (!(err instanceof Unphraseable)) throw err;
      if (err.variable !== undefined && !this.ownsVariable(e, err.variable)) throw err;
      const bound = this.free(e).find((name) => this.macros.some((m) => m.name === name));
      if (bound !== undefined) throw new Unphraseable(bound);
      return this.formulaPhrase(e);
    }
  }

  private ownsVariable(e: Expr, variable: string): boolean {
    return (e.kind === 'macro' && e.variable === variable) || (e.kind === 'let' && e.name === variable);
  }

  formulaPhrase(e: Expr): Phrase {
    return ph(cat('the formula ', formula(unparse(e))), ATOM);
  }

  // Values

  value(e: Expr): Phrase {
    return this.once(e, 'value', () => this.valueRaw(e));
  }

  private valueRaw(e: Expr): Phrase {
    switch (e.kind) {
      case 'literal': return this.literal(e.value);
      case 'ident':
      case 'member':
      case 'index': return this.refSafe(e);
      case 'call': return this.fn(e.name, e.args, e);
      case 'method': return this.fn(e.name, [e.target, ...e.args], e);
      case 'macro': return this.guard(e, () => this.pipeline(e) ?? this.macro(e));
      case 'has': return this.has(e.path, false);
      case 'default': return this.dflt(e.value, e.fallback);
      case 'let': return this.guard(e, () => this.letPhrase(e, 'value'));
      case 'unary':
        if (e.op === '!') return this.neg(e.operand);
        if (numLit(e.operand) !== undefined) return ph([t(num(-numLit(e.operand)!))], ATOM);
        return ph(cat('the negative of ', fit(this.value(e.operand), ATOM)), ATOM);
      case 'binary': return this.binary(e.op, e.left, e.right);
      case 'conditional': return this.conditional(e);
      case 'list': return this.list(e.items);
      case 'map': return this.map(e.entries);
      case 'template': return this.template(e.strings, e.values);
    }
  }

  literal(value: null | boolean | number | string): Phrase {
    if (value === null) return ph([t('nothing')], ATOM);
    if (typeof value === 'boolean') return ph([t(String(value))], ATOM);
    if (typeof value === 'number') return ph([t(num(value))], ATOM);
    if (value === '') return ph([t('empty text')], ATOM);
    return ph([lit(value)], ATOM);
  }

  private list(items: Expr[]): Phrase {
    if (items.length === 0) return ph([t('an empty list')], ATOM);
    const shown = items.slice(0, 8).map((i) => fit(this.value(i), ATOM));
    if (items.length > 8) shown.push([t(`${items.length - 8} more`)]);
    return ph(cat('a list of ', joinList(shown)), COMPOUND);
  }

  private map(entries: { key: string; value: Expr }[]): Phrase {
    if (entries.length === 0) return ph([t('an empty record')], ATOM);
    if (entries.length > 12) return ph(cat('a record with the fields ', joinList(entries.map((en) => [nm(en.key)])), ' (their values are not shown here)'), COMPOUND);
    const parts = entries.map((en) => cat(nm(en.key), ' set to ', fit(this.value(en.value), ATOM)));
    return ph(cat('a record with ', joinList(parts)), COMPOUND);
  }

  private template(strings: string[], values: Expr[]): Phrase {
    if (values.length === 0) return this.literal(strings[0] ?? '');
    const out: Text = [t('the text “')];
    strings.forEach((s, i) => {
      if (s !== '') out.push(lit(s, false));
      const v = values[i];
      if (v !== undefined) out.push(t('['), ...this.value(v).text, t(']'));
    });
    out.push(t('”'));
    return ph(cat(out), ATOM);
  }

  /** `c ? a : b` reads "a if c; otherwise b", and chains read "a if c1; b if c2; otherwise d". */
  private conditional(e: Extract<Expr, { kind: 'conditional' }>): Phrase {
    const parts: Text = cat(fit(this.value(e.consequent), CMP), ' if ', fit(this.cond(e.test), OR));
    let alt: Expr = e.alternate;
    while (alt.kind === 'conditional') {
      parts.push(...cat('; ', fit(this.value(alt.consequent), CMP), ' if ', fit(this.cond(alt.test), OR)));
      alt = alt.alternate;
    }
    parts.push(...cat('; otherwise ', fit(this.value(alt), CMP, true)));
    return ph(cat(parts), COND);
  }

  // References

  private refSafe(e: Expr): Phrase {
    return this.guard(e, () => this.ref(e));
  }

  private ref(e: Expr): Phrase {
    const { root, steps } = decompose(e);
    let base: Text;
    let rest = steps;
    if (root.kind === 'ident') {
      const r = this.root(root.name, steps);
      base = r.text;
      rest = steps.slice(r.used);
    } else {
      base = fit(this.value(root), ATOM);
    }
    for (let i = 0; i < rest.length; i++) {
      const step = rest[i]!;
      if (step.name !== undefined) {
        base = cat(nm(step.name), ' of ', base);
        continue;
      }
      const index = step.index!;
      const n = numLit(index);
      if (n !== undefined) {
        const o = ordinal(n);
        base = o !== undefined ? cat(`the ${o} entry of `, base) : cat('the entry at position ', num(n), ' (counting from 0) of ', base);
        continue;
      }
      if (this.isLastIndex(index, step.target)) {
        base = cat('the last entry of ', base);
        continue;
      }
      if (this.isRandomIndex(index, step.target)) {
        base = cat('a randomly chosen entry of ', base);
        continue;
      }
      const ik = this.kind(index);
      if (ik === 'number' || step.target.kind === 'list') base = cat('the entry at position ', fit(this.value(index), ATOM), ' (counting from 0) of ', base);
      else base = cat('the entry of ', base, ' for ', fit(this.value(index), ATOM));
    }
    return ph(base, ATOM);
  }

  /** `int(random() * size(x))` (or with `floor`) where `x` is the indexed list. */
  private isRandomIndex(index: Expr, target: Expr): boolean {
    const inner = (index.kind === 'call' && (index.name === 'int' || index.name === 'floor') && index.args.length === 1) ? index.args[0]
      : (index.kind === 'method' && (index.name === 'int' || index.name === 'floor') && index.args.length === 0) ? index.target : undefined;
    if (inner === undefined || inner.kind !== 'binary' || inner.op !== '*') return false;
    const isRandom = (e: Expr): boolean => e.kind === 'call' && e.name === 'random' && e.args.length === 0;
    const sizeOf = (e: Expr): Expr | undefined => (e.kind === 'call' && e.name === 'size' && e.args.length === 1 ? e.args[0] : e.kind === 'method' && e.name === 'size' && e.args.length === 0 ? e.target : undefined);
    const other = isRandom(inner.left) ? inner.right : isRandom(inner.right) ? inner.left : undefined;
    const list = other === undefined ? undefined : sizeOf(other);
    return list !== undefined && unparse(list) === unparse(target);
  }

  /** `size(x) - 1` or `x.size() - 1` where `x` is the indexed list. */
  private isLastIndex(index: Expr, target: Expr): boolean {
    if (index.kind !== 'binary' || index.op !== '-' || !isLit(index.right, 1)) return false;
    const l = index.left;
    const arg = l.kind === 'call' && l.name === 'size' && l.args.length === 1 ? l.args[0] : l.kind === 'method' && l.name === 'size' && l.args.length === 0 ? l.target : undefined;
    return arg !== undefined && unparse(arg) === unparse(target);
  }

  /** Words for a root identifier and the steps it consumes. */
  private root(name: string, steps: ChainStep[]): { text: Text; used: number } {
    const first = steps[0]?.name;
    const second = steps[1]?.name;
    const third = steps[2]?.name;
    for (let i = this.macros.length - 1; i >= 0; i--) {
      const m = this.macros[i]!;
      if (m.name !== name) continue;
      if (m.style === 'local') return { text: [nm(name)], used: 0 };
      if (m.style === 'noun') {
        if (first === undefined) return { text: [t(`the ${m.noun!}`)], used: 0 };
        return { text: cat(`the ${m.noun!}'s `, nm(first)), used: 1 };
      }
      if (this.macros.slice(i + 1).some((x) => x.style !== 'local')) throw new Unphraseable(name);
      if (first === undefined) {
        // A bare "it" is clear only when nothing else in scope reads as "it".
        if (this.macros.some((x, j) => j !== i && x.style !== 'noun' && x.style !== 'local') || this.ctx.item?.its === true) throw new Unphraseable(name);
        return { text: [t('it')], used: 0 };
      }
      return m.style === 'value' ? { text: [nm(first)], used: 1 } : { text: cat('its ', nm(first)), used: 1 };
    }
    if (this.ctx.locals?.includes(name) === true) return { text: [nm(name)], used: 0 };
    switch (name) {
      case WRITTEN:
        return { text: [t('a value written in the definition')], used: 0 };
      case 'state':
        if (first === undefined) return { text: [t("the app's state")], used: 0 };
        return { text: [nm(first)], used: 1 };
      case 'input': {
        const mode = this.ctx.input ?? 'generic';
        if (first === undefined) return { text: [t(mode === 'grant' ? 'the request' : 'the input')], used: 0 };
        if (mode === 'action') return { text: cat('the ', nm(first), ' given'), used: 1 };
        if (mode === 'grant') return { text: cat('the ', nm(first), ' in the request'), used: 1 };
        return { text: cat("the input's ", nm(first)), used: 1 };
      }
      case 'event': {
        const kind = this.ctx.event;
        if (kind === 'changes' && first === 'previous') return { text: [t('the previous value')], used: 1 };
        if (kind === 'changes' && first === 'current') return { text: [t('the new value')], used: 1 };
        if (kind === 'flow' && first === 'from') return { text: [t('the stage it moved from')], used: 1 };
        if (kind === 'flow' && first === 'to') return { text: [t('the stage it moved to')], used: 1 };
        if (kind === 'flow' && first === 'event') return { text: [t('the event that moved it')], used: 1 };
        if (kind === 'flow' && first === 'key') return { text: [t('the key of the entry that moved')], used: 1 };
        if (first === undefined) return { text: [t('the event')], used: 0 };
        if (kind === 'control') return { text: cat('the ', nm(first), ' from the control'), used: 1 };
        return { text: cat("the event's ", nm(first)), used: 1 };
      }
      case 'user':
        if (first === undefined) return { text: [t('the user')], used: 0 };
        if (first === 'kind') return { text: [t('the kind of user')], used: 1 };
        if (first === 'person') {
          if (second === 'id') return { text: [t('the id of the person the user is or acts for')], used: 2 };
          if (second === 'name') return { text: [t('the name of the person the user is or acts for')], used: 2 };
          return { text: [t('the person the user is or acts for')], used: 1 };
        }
        if (first === 'onBehalfOf') return { text: [t('the one the user acts for')], used: 1 };
        return { text: cat("the user's ", nm(first)), used: 1 };
      case 'env':
        switch (first) {
          case 'now': return { text: [t('the current time')], used: 1 };
          case 'today': return { text: [t("today's date")], used: 1 };
          case 'timezone': return { text: [t("the user's time zone")], used: 1 };
          case 'locale': return { text: [t("the user's language setting")], used: 1 };
          case 'currency': return { text: [t("the user's currency")], used: 1 };
          case 'online': return { text: [t('whether the device is online')], used: 1 };
          case 'surface': return { text: [t('where the request came from')], used: 1 };
          case 'host': return { text: [t('the host app')], used: 1 };
          case 'invocation': return { text: [t('the audit record of the work being done')], used: 1 };
          case undefined: return { text: [t('the environment')], used: 0 };
          default: return { text: cat('the environment setting ', nm(first)), used: 1 };
        }
      case 'sources':
        if (first === undefined) return { text: [t('the loading status of fetched values')], used: 0 };
        if (second === 'status') return { text: cat('the loading status of ', nm(first)), used: 2 };
        if (second === 'error') return { text: cat('the error from loading ', nm(first)), used: 2 };
        if (second === 'updatedAt') return { text: cat('when ', nm(first), ' was last loaded'), used: 2 };
        if (second === 'partial') return { text: cat('whether ', nm(first), ' stopped with pages left to read'), used: 2 };
        return { text: cat('the loading details of ', nm(first)), used: 1 };
      case 'capabilities':
        if (first !== undefined && second === 'available') return { text: cat('whether ', nm(first), ' is available'), used: 2 };
        throw new Unphraseable();
      case 'flows':
        if (first !== undefined && second === 'state') return { text: cat('the current stage of the ', nm(first), ' process'), used: 2 };
        throw new Unphraseable();
      case 'grants':
        if (first !== undefined && second === 'held') return { text: cat('whether the permission ', nm(first), ' has been given'), used: 2 };
        if (first !== undefined && second === 'declined') return { text: cat('whether the permission ', nm(first), ' was refused'), used: 2 };
        throw new Unphraseable();
      case 'output':
        if (first === undefined) return { text: [t('what the action gave back')], used: 0 };
        return { text: cat('the ', nm(first), ' the action gave back'), used: 1 };
      case 'parts':
        if (first !== undefined && second === 'state' && third !== undefined) return { text: cat(nm(third), ' of the ', nm(first), ' part'), used: 3 };
        throw new Unphraseable();
      case 'item': {
        const item = this.ctx.item;
        if (item?.its === true) return first === undefined ? { text: [t('it')], used: 0 } : { text: cat('its ', nm(first)), used: 1 };
        const noun = item?.noun ?? 'item';
        if (first === undefined) return { text: [t(`the ${noun}`)], used: 0 };
        return { text: cat(`the ${noun}'s `, nm(first)), used: 1 };
      }
      case 'index':
        return { text: [t(this.ctx.item?.its === true ? 'its position (counting from 0)' : 'the position (counting from 0)')], used: 0 };
      case 'error':
        if (first === 'message') return { text: [t('the error message')], used: 1 };
        if (first === 'code') return { text: [t('the error code')], used: 1 };
        if (first === undefined) return { text: [t('the error')], used: 0 };
        return { text: cat("the error's ", nm(first)), used: 1 };
      case 'view':
        if (first === undefined) return { text: [t(this.ctx.viewState !== undefined && this.ctx.viewState.length > 0 ? 'the values of this screen' : 'the values this screen was opened with')], used: 0 };
        if (this.ctx.viewState?.includes(first) === true) return { text: cat("this screen's ", nm(first)), used: 1 };
        return { text: cat('the ', nm(first), ' this screen was opened with'), used: 1 };
      default:
        return { text: [nm(name)], used: 0 };
    }
  }

  // Conditions

  cond(e: Expr): Phrase {
    return this.once(e, 'cond', () => this.condRaw(e));
  }

  private condRaw(e: Expr): Phrase {
    switch (e.kind) {
      case 'literal':
        if (e.value === true) return ph([t('always')], ATOM);
        if (e.value === false) return ph([t('never')], ATOM);
        return this.value(e);
      case 'ident':
      case 'member':
      case 'index': {
        const path = staticPath(e);
        if (path !== undefined && path.length === 3 && path[0] === 'capabilities' && path[2] === 'available' && !this.shadowed('capabilities')) {
          return ph(cat(nm(path[1]!), ' is available'), CMP);
        }
        if (path !== undefined && path.length === 2 && path[0] === 'env' && path[1] === 'online' && !this.shadowed('env')) {
          return ph([t('the device is online')], CMP);
        }
        const special = this.flag(path, false);
        if (special !== undefined) return special;
        return ph(cat(fit(this.refSafe(e), ATOM), ' is true'), CMP);
      }
      case 'unary':
        if (e.op === '!') return this.neg(e.operand);
        return this.value(e);
      case 'let':
        return this.guard(e, () => this.letPhrase(e, 'cond'));
      default:
        return this.value(e);
    }
  }

  /** Yes-or-no values with their own words: `grants.x.held`, `grants.x.declined`, `sources.x.partial`. */
  private flag(path: string[] | undefined, negated: boolean): Phrase | undefined {
    if (path === undefined || path.length !== 3) return undefined;
    const [root, name, field] = path as [string, string, string];
    if (this.shadowed(root)) return undefined;
    if (root === 'grants' && field === 'held') return ph(cat('the permission ', nm(name), negated ? ' has not been given' : ' has been given'), CMP);
    if (root === 'grants' && field === 'declined') return ph(cat('the permission ', nm(name), negated ? ' has not been refused' : ' was refused'), CMP);
    if (root === 'sources' && field === 'partial') return ph(cat(nm(name), negated ? ' was read in full' : ' stopped with pages left to read'), CMP);
    return undefined;
  }

  private shadowed(name: string): boolean {
    return this.macros.some((m) => m.name === name) || this.ctx.locals?.includes(name) === true;
  }

  neg(e: Expr): Phrase {
    return this.once(e, 'neg', () => this.negRaw(e));
  }

  private negRaw(e: Expr): Phrase {
    switch (e.kind) {
      case 'literal':
        if (e.value === true) return ph([t('never')], ATOM);
        if (e.value === false) return ph([t('always')], ATOM);
        break;
      case 'unary':
        if (e.op === '!') return this.cond(e.operand);
        break;
      case 'has':
        return this.has(e.path, true);
      case 'let':
        return this.guard(e, () => this.letPhrase(e, 'neg'));
      case 'macro':
        if (e.name === 'exists') return this.guard(e, () => this.macro(e, true));
        break;
      case 'binary':
        switch (e.op) {
          case '==': return this.binary('!=', e.left, e.right);
          case '!=': return this.binary('==', e.left, e.right);
          case '<':
          case '<=':
          case '>':
          case '>=':
            return this.binary(NEGATED_COMPARE[e.op] as '<', e.left, e.right);
          case 'in': return this.membership(e.left, e.right, true);
          case '&&': return this.logic('||', this.flatten('&&', e).map((x) => this.neg(x)));
          case '||': return this.logic('&&', this.flatten('||', e).map((x) => this.neg(x)));
          default: break;
        }
        break;
      case 'ident':
      case 'member':
      case 'index': {
        const path = staticPath(e);
        if (path !== undefined && path.length === 3 && path[0] === 'capabilities' && path[2] === 'available' && !this.shadowed('capabilities')) {
          return ph(cat(nm(path[1]!), ' is not available'), CMP);
        }
        if (path !== undefined && path.length === 2 && path[0] === 'env' && path[1] === 'online' && !this.shadowed('env')) {
          return ph([t('the device is offline')], CMP);
        }
        const special = this.flag(path, true);
        if (special !== undefined) return special;
        return ph(cat(fit(this.refSafe(e), ATOM), ' is false'), CMP);
      }
      case 'call':
      case 'method': {
        const args = e.kind === 'method' ? [e.target, ...e.args] : e.args;
        if ((e.name === 'startsWith' || e.name === 'endsWith' || e.name === 'contains') && args.length === 2) {
          const verb = e.name === 'startsWith' ? 'does not start with' : e.name === 'endsWith' ? 'does not end with' : 'does not contain';
          return ph(cat(fit(this.value(args[0]!), ATOM), ` ${verb} `, fit(this.value(args[1]!), ATOM)), CMP);
        }
        if (e.name === 'matches' && args.length === 2) return this.guard(e, () => this.matchesPhrase(args[0]!, args[1]!, true));
        if (e.kind === 'call' && (e.name === 'can' || e.name === 'canSend')) return this.guard(e, () => this.question(e.name, e.args, true));
        break;
      }
      default:
        break;
    }
    return ph(cat('it is not true that ', fit(this.cond(e), OR, true)), COMPOUND);
  }

  private flatten(op: '&&' | '||', e: Expr): Expr[] {
    if (e.kind === 'binary' && e.op === op) return [...this.flatten(op, e.left), ...this.flatten(op, e.right)];
    return [e];
  }

  private logic(op: '&&' | '||', parts: Phrase[]): Phrase {
    const prec = op === '&&' ? AND : OR;
    const texts = parts.map((p) => (p.prec >= AND || p.prec === COMPOUND ? paren(p) : p.text));
    if (texts.length === 2) return ph(cat(texts[0]!, op === '&&' ? ' and ' : ' or ', texts[1]!), prec);
    return ph(joinList(texts, op === '&&' ? 'and' : 'or'), prec);
  }

  // Operators

  binary(op: string, left: Expr, right: Expr): Phrase {
    switch (op) {
      case '&&':
      case '||': {
        const e: Expr = { kind: 'binary', pos: 0, op, left, right };
        return this.logic(op, this.flatten(op, e).map((x) => this.cond(x)));
      }
      case '==':
      case '!=':
        return this.equality(op === '!=', left, right);
      case '<':
      case '<=':
      case '>':
      case '>=': {
        const dates = this.kind(left) === 'date' || this.kind(right) === 'date';
        const words = COMPARE_WORDS[op]![dates ? 1 : 0];
        return ph(cat(this.operand(left), ` ${words} `, this.operand(right)), CMP);
      }
      case 'in':
        return this.membership(left, right, false);
      case '+': {
        const kl = this.kind(left);
        const kr = this.kind(right);
        if (kl === 'string' || kr === 'string' || kl === 'list' || kr === 'list') {
          return ph(cat(this.arith(left, ADD, false), ' followed by ', this.arith(right, ADD, false)), ADD);
        }
        return ph(cat(this.arith(left, ADD, false), ' plus ', this.arith(right, ADD, false)), ADD);
      }
      case '-':
        return ph(cat(this.arith(left, ADD, false), ' minus ', this.arith(right, ADD, true)), ADD);
      case '*':
        return ph(cat(this.arith(left, MUL, false), ' times ', this.arith(right, MUL, false)), MUL);
      case '/':
        return ph(cat(this.arith(left, MUL, false), ' divided by ', this.arith(right, MUL, true)), MUL);
      case '%':
        return ph(cat('the remainder of ', this.arith(left, MUL, false), ' divided by ', this.arith(right, MUL, true)), COMPOUND);
      default:
        throw new Unphraseable();
    }
  }

  private operand(e: Expr): Text {
    const p = this.value(e);
    return p.prec >= CMP || p.prec === COMPOUND ? paren(p) : p.text;
  }

  private arith(e: Expr, level: number, right: boolean): Text {
    const p = this.value(e);
    if (p.prec === COMPOUND || p.prec > level || (right && p.prec === level)) return paren(p);
    return p.text;
  }

  private equality(negated: boolean, left: Expr, right: Expr): Phrase {
    // Put a literal on the right.
    if (left.kind === 'literal' && right.kind !== 'literal') {
      const swap = left;
      left = right;
      right = swap;
    }
    if (isLit(right, null)) {
      return ph(cat(this.operand(this.unwrapDefaultNull(left)), negated ? ' is set' : ' is not set'), CMP);
    }
    if (isLit(right, true) || isLit(right, false)) {
      const positive = isLit(right, true) !== negated;
      return positive ? this.cond(left) : this.neg(left);
    }
    const path = staticPath(left);
    if (path !== undefined && isStringLit(right)) {
      const v = right.value;
      if (path.length === 3 && path[0] === 'flows' && path[2] === 'state' && !this.shadowed('flows')) {
        const stage = isNameShaped(v) ? [nm(v)] : [lit(v)];
        return ph(cat('the ', nm(path[1]!), negated ? ' process is not at the ' : ' process is at the ', stage, ' stage'), CMP);
      }
      if (path.length === 3 && path[0] === 'sources' && path[2] === 'status' && !this.shadowed('sources')) {
        const w = Object.hasOwn(SOURCE_STATUS, v) ? SOURCE_STATUS[v] : undefined;
        if (w !== undefined) return ph(cat(nm(path[1]!), ' ', negated ? w[1] : w[0]), CMP);
      }
      if (path.length === 2 && path[0] === 'user' && path[1] === 'kind' && !this.shadowed('user') && Object.hasOwn(USER_KIND, v)) {
        return ph(cat(negated ? 'the user is not ' : 'the user is ', USER_KIND[v]!), CMP);
      }
      if (path.length === 2 && path[0] === 'env' && path[1] === 'surface' && !this.shadowed('env') && Object.hasOwn(SURFACE_WORDS, v)) {
        return negated ? ph(cat('it is not true that ', SURFACE_WORDS[v]!), COMPOUND) : ph([t(SURFACE_WORDS[v]!)], CMP);
      }
    }
    return ph(cat(this.operand(left), negated ? ' is not ' : ' is ', this.operand(right)), CMP);
  }

  /** `default(x, null)` reads as `x` when compared with null: missing and null both read "not set". */
  private unwrapDefaultNull(e: Expr): Expr {
    return e.kind === 'default' && isLit(e.fallback, null) ? e.value : e;
  }

  private membership(left: Expr, right: Expr, negated: boolean): Phrase {
    const path = staticPath(right);
    if (path !== undefined && path.length === 2 && path[0] === 'user' && path[1] === 'roles' && !this.shadowed('user')) {
      const verb = negated ? 'the user does not have the ' : 'the user has the ';
      if (isStringLit(left) && isNameShaped(left.value)) return ph(cat(verb, nm(left.value), ' role'), CMP);
      return ph(cat(verb, 'role ', this.operand(left)), CMP);
    }
    if (right.kind === 'list' && right.items.length > 0 && right.items.length <= 8) {
      return ph(cat(this.operand(left), negated ? ' is not one of ' : ' is one of ', joinList(right.items.map((i) => this.closed(i)), 'or')), CMP);
    }
    return ph(cat(this.operand(right), negated ? ' does not include ' : ' includes ', this.operand(left)), CMP);
  }

  private has(path: Expr, negated: boolean): Phrase {
    const p = staticPath(path);
    if (p !== undefined && p.length === 2 && (p[0] === 'input' || p[0] === 'event') && !this.shadowed(p[0])) {
      const container = p[0] === 'event' ? 'the event' : this.ctx.input === 'grant' ? 'the request' : 'the input';
      return ph(cat(container, negated ? ' includes no value for ' : ' includes a value for ', nm(p[1]!)), CMP);
    }
    return ph(cat(fit(this.refSafe(path), ATOM), negated ? ' is not present' : ' is present'), CMP);
  }

  private dflt(value: Expr, fallback: Expr): Phrase {
    if (isLit(fallback, null)) return this.value(value);
    const fb = isLit(fallback, '') ? [t('empty text')] : fit(this.value(fallback), ATOM);
    return ph(cat(fit(this.value(value), ATOM), ', or ', fb, ' if there is none'), COMPOUND);
  }

  // Functions

  private fn(name: string, args: Expr[], whole: Expr): Phrase {
    return this.guard(whole, () => this.pipeline(whole) ?? this.fnInner(name, args));
  }

  // List pipelines: three or more list operations in a row read as steps.

  private pipeline(e: Expr): Phrase | undefined {
    const steps: Text[] = [];
    let cur: Expr = e;
    try {
      const terminal = this.listOp(cur, true);
      if (terminal !== undefined && terminal.terminal) {
        steps.unshift(terminal.text);
        cur = terminal.target;
      }
      for (let op = this.listOp(cur, false); op !== undefined; op = this.listOp(cur, false)) {
        steps.unshift(op.text);
        cur = op.target;
      }
      if (steps.length < 3) return undefined;
      const base = this.listArg(cur);
      const out: Text = cat('the result of taking ', fit(base, ATOM));
      for (const step of steps) out.push(...cat(', then ', step));
      return ph(cat(out), COMPOUND);
    } catch (err) {
      if (err instanceof Unphraseable) return undefined;
      throw err;
    }
  }

  /** Phrases a macro body with its variable bound. */
  private binding(e: MacroExpr, predicate: boolean): MacroBinding {
    const noun = containsMacro(e.body) ? elementNoun(e.target) : undefined;
    if (noun !== undefined) return { name: e.variable, style: 'noun', noun };
    if (predicate && (this.ctx.item?.its === true || this.macros.some((m) => m.style === 'predicate'))) throw new Unphraseable(e.variable);
    return { name: e.variable, style: predicate ? 'predicate' : 'value' };
  }

  private body(e: MacroExpr, predicate: boolean): Phrase {
    return this.bound(this.binding(e, predicate), () => (predicate ? this.cond(e.body) : this.value(e.body)));
  }

  /** One list operation of a pipeline, with the list it applies to. */
  private listOp(e: Expr, terminalAllowed: boolean): { text: Text; target: Expr; terminal?: boolean } | undefined {
    if (e.kind === 'default' && e.fallback.kind === 'list' && e.fallback.items.length === 0) return undefined;
    if (e.kind === 'macro') {
      const target = e.target;
      const closed = (p: Phrase): Text => (p.prec >= COMPOUND ? paren(p) : p.text);
      switch (e.name) {
        case 'filter':
          return { text: cat('keeping only the entries where ', fit(this.body(e, true), OR, true)), target };
        case 'map': {
          if (e.body.kind === 'ident' && e.body.name === e.variable) return undefined;
          const b = this.body(e, false);
          if (e.body.kind === 'map') return { text: cat('turning each entry into ', b.text), target };
          return { text: cat('taking ', closed(b), ' from each entry'), target };
        }
        case 'sortBy': {
          const kk = this.kindInMacro(e);
          const order = kk === 'date' ? 'earliest first' : kk === 'number' ? 'smallest first' : 'in ascending order';
          return { text: cat('sorting by ', closed(this.body(e, false)), `, ${order}`), target };
        }
        case 'distinctBy':
          return { text: cat('keeping the first entry for each different ', closed(this.body(e, false))), target };
        case 'sumBy':
          return terminalAllowed ? { text: cat('adding up ', closed(this.body(e, false))), target, terminal: true } : undefined;
        case 'count':
          return terminalAllowed ? { text: cat('counting the entries where ', fit(this.body(e, true), OR, true)), target, terminal: true } : undefined;
        default:
          return undefined;
      }
    }
    if (e.kind !== 'call' && e.kind !== 'method') return undefined;
    const args = e.kind === 'method' ? [e.target, ...e.args] : e.args;
    const target = args[0];
    if (target === undefined) return undefined;
    const n = args.length;
    switch (e.name) {
      case 'reverse':
        return n === 1 && this.kind(target) !== 'string' ? { text: [t('reversing the order')], target } : undefined;
      case 'distinct':
        return n === 1 ? { text: [t('removing repeated entries')], target } : undefined;
      case 'flatten':
        return n === 1 ? { text: [t('joining the inner lists into one')], target } : undefined;
      case 'slice': {
        if (this.kind(target) === 'string') return undefined;
        const s = numLit(args[1]);
        const en = numLit(args[2]);
        if (n === 3 && s === 0 && en !== undefined && Number.isInteger(en) && en > 0) return { text: [t(`keeping the first ${num(en)}`)], target };
        if (n === 2 && s !== undefined && Number.isInteger(s) && s < 0) return { text: [t(`keeping the last ${num(-s)}`)], target };
        if (n === 2 && s !== undefined && Number.isInteger(s) && s > 0) return { text: [t(`dropping the first ${num(s)}`)], target };
        return undefined;
      }
      default:
        break;
    }
    if (!terminalAllowed || n !== 1) return undefined;
    const terminals: Record<string, string> = { sum: 'adding them up', size: 'counting them', first: 'taking the first one', last: 'taking the last one', min: 'taking the smallest', max: 'taking the largest', avg: 'taking their average' };
    if (Object.hasOwn(terminals, e.name)) {
      if (e.name === 'size' && this.kind(target) === 'string') return undefined;
      return { text: [t(terminals[e.name]!)], target, terminal: true };
    }
    return undefined;
  }

  /** An argument in a phrase with one argument: compound phrases may stay open at the end. */
  private one(e: Expr): Phrase {
    const p = this.value(e);
    if (p.prec > COMPOUND) return ph(paren(p), ATOM);
    return p;
  }

  /** An argument in a phrase with several: always closed. */
  private closed(e: Expr): Text {
    return fit(this.value(e), ATOM);
  }

  /** A receiver of a list macro or aggregate; `default(x, [])` reads as `x`. */
  private listArg(e: Expr): Phrase {
    if (e.kind === 'default' && e.fallback.kind === 'list' && e.fallback.items.length === 0) return this.one(e.value);
    return this.one(e);
  }

  private fnInner(name: string, args: Expr[]): Phrase {
    const n = args.length;
    const a0 = args[0];
    const a1 = args[1];
    const a2 = args[2];
    const lead = (prefix: string, p: Phrase, suffix = ''): Phrase => ph(cat(prefix, p.text, suffix), p.prec === COMPOUND && suffix === '' ? COMPOUND : ATOM);
    const kind0 = a0 !== undefined ? this.kind(a0) : 'unknown';
    const unit = kind0 === 'string' ? 'characters' : kind0 === 'list' ? 'entries' : undefined;
    switch (name) {
      case 'size':
        if (n !== 1) break;
        if (kind0 === 'string') return lead('the length of ', this.one(a0!));
        if (kind0 === 'list') return lead('the number of entries in ', this.listArg(a0!));
        if (kind0 === 'map') return lead('the number of keys in ', this.one(a0!));
        return lead('the size of ', this.one(a0!));
      case 'sum':
      case 'avg':
      case 'min':
      case 'max': {
        const label = { sum: ['the sum of ', 'the sum of '], avg: ['the average of ', 'the average of '], min: ['the smallest value in ', 'the smaller of '], max: ['the largest value in ', 'the larger of '] }[name]!;
        if (n === 1) return lead(label[0]!, this.listArg(a0!));
        if (n === 0) break;
        const many = n > 2 && (name === 'min' || name === 'max') ? (name === 'min' ? 'the smallest of ' : 'the largest of ') : label[1]!;
        return ph(cat(many, joinList(args.map((a) => this.closed(a)))), COMPOUND);
      }
      case 'abs':
        if (n === 1) return lead('the absolute value of ', this.one(a0!));
        break;
      case 'floor':
        if (n === 1) return ph(cat(this.closed(a0!), ' rounded down to a whole number'), COMPOUND);
        break;
      case 'ceil':
        if (n === 1) return ph(cat(this.closed(a0!), ' rounded up to a whole number'), COMPOUND);
        break;
      case 'round': {
        if (n === 1) return ph(cat(this.closed(a0!), ' rounded to a whole number'), COMPOUND);
        const digits = numLit(a1);
        if (n === 2 && digits !== undefined && Number.isInteger(digits)) {
          const d = digits;
          if (d === 0) return ph(cat(this.closed(a0!), ' rounded to a whole number'), COMPOUND);
          if (d > 0) return ph(cat(this.closed(a0!), ` rounded to ${num(d)} decimal ${d === 1 ? 'place' : 'places'}`), COMPOUND);
          if (d >= -15) return ph(cat(this.closed(a0!), ` rounded to the nearest ${num(10 ** -d)}`), COMPOUND);
        }
        if (n === 2) return ph(cat(this.closed(a0!), ' rounded to as many decimal places as ', this.closed(a1!)), COMPOUND);
        break;
      }
      case 'int':
        if (n === 1) return lead('the whole-number part of ', this.one(a0!));
        break;
      case 'number':
        if (n === 1) return ph(cat(this.closed(a0!), ' as a number'), COMPOUND);
        break;
      case 'string':
        if (n === 1) return ph(cat(this.closed(a0!), ' as text'), COMPOUND);
        break;
      case 'bool':
        if (n === 1) return ph(cat(this.closed(a0!), ' as true or false'), COMPOUND);
        break;
      case 'type':
        if (n === 1) return lead('the kind of value of ', this.one(a0!));
        break;
      case 'keys':
        if (n === 1) return lead('the keys of ', this.one(a0!));
        break;
      case 'values':
        if (n === 1) return lead('the values of ', this.one(a0!));
        break;
      case 'entries':
        if (n === 1) return lead('the key and value pairs of ', this.one(a0!));
        break;
      case 'reverse':
        if (n === 1) return ph(cat(this.closed(a0!), ' in reverse order'), COMPOUND);
        break;
      case 'slice':
      case 'substring': {
        const what = name === 'substring' ? 'characters' : unit;
        return this.slice(args, what);
      }
      case 'first':
        if (n === 1) return lead('the first entry of ', this.listArg(a0!));
        break;
      case 'last':
        if (n === 1) return lead('the last entry of ', this.listArg(a0!));
        break;
      case 'flatten':
        if (n === 1) return lead('the entries of the lists in ', this.one(a0!));
        break;
      case 'distinct':
        if (n === 1) return ph(cat(this.closed(a0!), ' without repeated entries'), COMPOUND);
        break;
      case 'range':
        if (n === 1) return ph(cat('the whole numbers from 0 up to but not including ', this.closed(a0!)), COMPOUND);
        break;
      case 'contains':
        if (n === 2) return ph(cat(this.closed(a0!), ' contains ', this.closed(a1!)), CMP);
        break;
      case 'indexOf':
        if (n === 2) return ph(cat('the position of ', this.closed(a1!), ' in ', this.closed(a0!), ' (counting from 0, or -1 if it is not there)'), COMPOUND);
        break;
      case 'startsWith':
        if (n === 2) return ph(cat(this.closed(a0!), ' starts with ', this.closed(a1!)), CMP);
        break;
      case 'endsWith':
        if (n === 2) return ph(cat(this.closed(a0!), ' ends with ', this.closed(a1!)), CMP);
        break;
      case 'lower':
        if (n === 1) return ph(cat(this.closed(a0!), ' in lower case'), COMPOUND);
        break;
      case 'upper':
        if (n === 1) return ph(cat(this.closed(a0!), ' in upper case'), COMPOUND);
        break;
      case 'trim':
        if (n === 1) return ph(cat(this.closed(a0!), ' without spaces at either end'), COMPOUND);
        break;
      case 'split':
        if (n === 2) return ph(cat(this.closed(a0!), ' split at each ', this.closed(a1!)), COMPOUND);
        break;
      case 'join':
        if (n === 1) return ph(cat('the text in ', this.closed(a0!), ' joined together'), COMPOUND);
        if (n === 2) return ph(cat('the text in ', this.closed(a0!), ' joined with ', this.closed(a1!), ' between each'), COMPOUND);
        break;
      case 'replace':
        if (n === 3) return ph(cat(this.closed(a0!), ' with every ', this.closed(a1!), ' replaced by ', this.closed(a2!)), COMPOUND);
        break;
      case 'padStart':
      case 'padEnd': {
        if (n < 2 || n > 3) break;
        const side = name === 'padStart' ? 'start' : 'end';
        const pad = n === 3 ? cat(' with ', this.closed(a2!)) : [t(' with spaces')];
        return ph(cat(this.closed(a0!), ` padded at the ${side} to `, this.closed(a1!), ' characters', pad), COMPOUND);
      }
      case 'addDays':
      case 'addMonths': {
        if (n !== 2) break;
        const unitWord = name === 'addDays' ? 'day' : 'month';
        const amountValue = numLit(a1);
        if (amountValue !== undefined) {
          const v = amountValue;
          const amount = `${num(Math.abs(v))} ${Math.abs(v) === 1 ? unitWord : `${unitWord}s`}`;
          if (v === 0) return this.one(a0!);
          return ph(cat(amount, v > 0 ? ' after ' : ' before ', this.closed(a0!)), COMPOUND);
        }
        return ph(cat(this.closed(a0!), ' plus ', this.closed(a1!), ` ${unitWord}s`), COMPOUND);
      }
      case 'addDuration': {
        if (n !== 2) break;
        if (isStringLit(a1!)) {
          const w = durationWords(a1.value.startsWith('-') ? a1.value.slice(1) : a1.value);
          if (w !== undefined) return ph(cat(w, a1.value.startsWith('-') ? ' before ' : ' after ', this.closed(a0!)), COMPOUND);
        }
        return ph(cat(this.closed(a0!), ' plus the length of time ', this.closed(a1!)), COMPOUND);
      }
      case 'daysBetween':
        if (n === 2) return ph(cat('the number of days from ', this.closed(a0!), ' to ', this.closed(a1!)), COMPOUND);
        break;
      case 'durationBetween':
        if (n === 2) return ph(cat('the number of seconds from ', this.closed(a0!), ' to ', this.closed(a1!)), COMPOUND);
        break;
      case 'datePart': {
        if (n !== 2 || !isStringLit(a1!)) break;
        const part = a1.value;
        const label: Record<string, string> = {
          year: 'the year of ',
          month: 'the month number (1 to 12) of ',
          day: 'the day of the month of ',
          weekday: 'the day of the week (1 for Monday to 7 for Sunday) of ',
          hour: 'the hour of ',
          minute: 'the minute of ',
          second: 'the second of ',
        };
        if (!Object.hasOwn(label, part)) break;
        return lead(label[part]!, this.one(a0!));
      }
      case 'startOf': {
        if (n !== 2 || !isStringLit(a1!)) break;
        const u = a1.value;
        if (u === 'day') return lead('the start of the day of ', this.one(a0!));
        if (u === 'week') return lead('the start of the week (from Monday) containing ', this.one(a0!));
        if (u === 'month' || u === 'year') return lead(`the start of the ${u} containing `, this.one(a0!));
        break;
      }
      case 'toDate':
        if (n === 1) return lead('the calendar date (in UTC) of ', this.one(a0!));
        break;
      case 'seconds':
        if (n === 1) return lead('the length in seconds of ', this.one(a0!));
        break;
      case 'random':
        if (n === 0) return ph([t('a random number from 0 up to but not including 1')], COMPOUND);
        break;
      case 'uuid':
        if (n === 0) return ph([t('a new unique id')], ATOM);
        break;
      case 'merge':
        if (n === 2) return ph(cat('the fields of ', this.closed(a0!), ' and of ', this.closed(a1!), ', the second taking precedence where both have a field of the same name'), COMPOUND);
        break;
      case 'compact':
        if (n === 1) return ph(cat(this.closed(a0!), ' without the fields that are set to nothing'), COMPOUND);
        break;
      case 'enumerate':
        if (n === 1) return ph(cat('each entry of ', this.closed(a0!), ' together with its position (counting from 0)'), COMPOUND);
        break;
      case 'matches':
        if (n === 2) return this.matchesPhrase(a0!, a1!, false);
        break;
      case 'atTime':
        if (n === 2 || n === 3) return ph(cat('the moment it is ', this.closed(a1!), ' on ', this.closed(a0!), this.zoneWords(a2)), COMPOUND);
        break;
      case 'dateIn':
        if (n === 1 || n === 2) return ph(cat('the calendar date of ', this.closed(a0!), this.zoneWords(a1)), COMPOUND);
        break;
      case 'formatNumber':
        if (n === 1 || n === 2) return this.formatNumber(a0!, a1);
        break;
      case 'formatDate': {
        if (n !== 1 && n !== 2) break;
        const style = a1 !== undefined && isStringLit(a1) ? a1.value : undefined;
        if (a1 !== undefined && style === undefined) return ph(cat(this.closed(a0!), ' written out for display in the style ', this.closed(a1)), COMPOUND);
        if (style === 'time') return ph(cat('the time of day of ', this.closed(a0!), ', written out for display'), COMPOUND);
        if (style === 'short' || style === 'long') return ph(cat(this.closed(a0!), ` written out for display in ${style} form`), COMPOUND);
        if (style === undefined || style === 'medium') return ph(cat(this.closed(a0!), ' written out for display'), COMPOUND);
        return ph(cat(this.closed(a0!), ' written out for display in the style ', lit(style)), COMPOUND);
      }
      case 'relativeTime':
        if (n === 1) return ph(cat('how long ago or how far ahead ', this.closed(a0!), ' is, in words'), COMPOUND);
        break;
      case 'plural': {
        if (n !== 2) break;
        if (a1!.kind === 'map' && a1.entries.length > 0 && a1.entries.every((en) => isStringLit(en.value))) {
          const forms = a1.entries.map((en) => [lit((en.value as { value: string }).value)]);
          return ph(cat(joinList(forms, 'or'), ', whichever fits the number ', this.closed(a0!), " in the user's language"), COMPOUND);
        }
        return ph(cat('the word form from ', this.closed(a1!), ' that fits the number ', this.closed(a0!)), COMPOUND);
      }
      case 'can':
      case 'canSend':
        return this.question(name, args, false);
      case 't':
        return this.appText(args);
      default:
        break;
    }
    throw new Unphraseable();
  }

  /** ` in the time zone X`, or the user's time zone when no zone is given. */
  private zoneWords(zone: Expr | undefined): Text {
    return zone === undefined ? [t(" in the user's time zone")] : cat(' in the time zone ', this.closed(zone));
  }

  private matchesPhrase(subject: Expr, pattern: Expr, negated: boolean): Phrase {
    const p = isStringLit(pattern) ? [lit(pattern.value)] : this.closed(pattern);
    return ph(cat(this.closed(subject), negated ? ' does not match the pattern ' : ' matches the pattern ', p), CMP);
  }

  private formatNumber(n: Expr, options: Expr | undefined): Phrase {
    if (options === undefined) return ph(cat(this.closed(n), ' written out as a number for display'), COMPOUND);
    if (options.kind !== 'map') return ph(cat(this.closed(n), ' written out for display with the options ', this.closed(options)), COMPOUND);
    let style = 'decimal';
    let currency: Text | undefined;
    let digits: Text | undefined;
    for (const en of options.entries) {
      if (isLit(en.value, null)) continue;
      if (en.key === 'style' && isStringLit(en.value)) style = en.value.value;
      else if (en.key === 'currency') currency = isStringLit(en.value) ? [lit(en.value.value)] : this.closed(en.value);
      else if (en.key === 'digits') {
        const d = numLit(en.value);
        digits = d !== undefined ? [t(`${num(d)} ${d === 1 ? 'digit' : 'digits'} after the decimal point`)] : cat('as many digits after the decimal point as ', this.closed(en.value));
      } else return ph(cat(this.closed(n), ' written out for display with the options ', this.closed(options)), COMPOUND);
    }
    const styleWords: Record<string, string> = { decimal: ' written out as a number', percent: ' written out as a percentage', currency: ' written out as an amount of money', compact: ' written out in short form' };
    const base = Object.hasOwn(styleWords, style) ? styleWords[style]! : ' written out';
    const extra: Text[] = [];
    if (style === 'currency') extra.push(currency !== undefined ? cat('in the currency ', currency) : [t("in the user's currency")]);
    if (digits !== undefined) extra.push(cat('with ', digits));
    return ph(cat(this.closed(n), base, extra.length > 0 ? cat(' ', joinList(extra)) : [], ' for display'), COMPOUND);
  }

  /** `t(...)`: a text of the app's table in the language shown, with its blanks filled. */
  private appText(args: Expr[]): Phrase {
    const [a0, a1] = args;
    if (a0 === undefined || !isStringLit(a0) || args.length > 2) throw new Unphraseable();
    let values: Text = [];
    if (a1 !== undefined) {
      if (a1.kind === 'map' && a1.entries.length === 0) values = [];
      else if (a1.kind === 'map' && a1.entries.length <= 12) values = cat(', with ', joinList(a1.entries.map((en) => cat(nm(en.key), ' set to ', fit(this.value(en.value), ATOM)))));
      else values = cat(', with the values ', this.closed(a1));
    }
    return ph(cat("the app's text ", [lit(a0.value)], " in the user's language", values), COMPOUND);
  }

  /** `can(...)` and `canSend(...)`: whether an action could be run, or a flow event sent, now. */
  private question(name: string, args: Expr[], negated: boolean): Phrase {
    const [a0, a1, a2] = args;
    if (name === 'can') {
      if (a0 === undefined || !isStringLit(a0) || args.length > 2) throw new Unphraseable();
      const dot = a0.value.indexOf('.');
      const action = dot > 0 ? cat('the action ', nm(a0.value.slice(dot + 1)), ' of the included app ', nm(a0.value.slice(0, dot))) : cat('the action ', nm(a0.value));
      let input: Text = [];
      if (a1 !== undefined) {
        if (a1.kind === 'map' && a1.entries.length === 0) input = [t(' with no input')];
        else if (a1.kind === 'map' && a1.entries.length <= 12) input = cat(' with ', joinList(a1.entries.map((en) => cat(nm(en.key), ' set to ', fit(this.value(en.value), ATOM)))));
        else input = cat(' with the input ', this.closed(a1));
      }
      return ph(cat(action, negated ? ' could not be run now' : ' could be run now', input), CMP);
    }
    if (a0 === undefined || a1 === undefined || !isStringLit(a0) || !isStringLit(a1) || args.length > 3) throw new Unphraseable();
    let key: Text = [];
    if (a2 !== undefined) {
      const over = own(own(own(this.ctx.linked?.definition, 'flows'), a0.value), 'over');
      const collection = own(over, 'collection');
      const field = own(over, 'key');
      const last = typeof collection === 'string' ? collection.split('.').pop() ?? '' : '';
      const noun = isNameShaped(last) ? singular(words(last)) ?? 'entry' : 'entry';
      key = cat(` for the ${noun} whose `, isObject(over) && typeof field === 'string' ? [nm(field)] : [t('key')], ' is ', this.closed(a2));
    }
    return ph(cat('the event ', nm(a1.value), negated ? ' could not be sent to the ' : ' could be sent to the ', nm(a0.value), ' process now', key), CMP);
  }

  /** `let(name, value, body)`: the body, then what the name stands for. */
  private letPhrase(e: LetExpr, mode: 'value' | 'cond' | 'neg'): Phrase {
    const value = this.value(e.value);
    const body = this.bound({ name: e.name, style: 'local', kind: this.kind(e.value) }, () => (mode === 'cond' ? this.cond(e.body) : mode === 'neg' ? this.neg(e.body) : this.value(e.body)));
    return ph(cat(fit(body, OR, true), ', where ', nm(e.name), ' is ', fit(value, COND, true)), COMPOUND);
  }

  private slice(args: Expr[], unit: string | undefined): Phrase {
    const [x, start, end] = args;
    if (x === undefined || start === undefined || args.length > 3) throw new Unphraseable();
    const what = unit ?? 'entries';
    const int = (e: Expr | undefined): number | undefined => {
      const v = numLit(e);
      return v !== undefined && Number.isInteger(v) ? v : undefined;
    };
    const s = int(start);
    const en = int(end);
    const base = this.closed(x);
    const one = what === 'characters' ? 'character' : what === 'entries' ? 'entry' : what;
    const n = (k: number): string => (k === 1 ? one : `${num(k)} ${what}`);
    if (end === undefined && s !== undefined) {
      if (s === 0) return this.one(x);
      if (s > 0) return ph(cat(base, ` without its first ${n(s)}`), COMPOUND);
      return ph(cat(`the last ${n(-s)} of `, base), COMPOUND);
    }
    if (s === 0 && en !== undefined && en > 0) return ph(cat(`the first ${n(en)} of `, base), COMPOUND);
    if (s === 0 && en !== undefined && en < 0) return ph(cat(base, ` without its last ${n(-en)}`), COMPOUND);
    // Negative positions count from the end; only the forms above read clearly.
    if ((s !== undefined && s < 0) || (en !== undefined && en < 0) || s === undefined || (end !== undefined && en === undefined)) throw new Unphraseable();
    const endText = end === undefined ? [t('the end')] : this.closed(end);
    return ph(cat(`the ${what} of `, base, ' from position ', this.closed(start), ' up to but not including ', endText, ' (counting from 0)'), COMPOUND);
  }

  // Macros

  private macro(e: MacroExpr, negated = false): Phrase {
    const recv = this.listArg(e.target);
    // A receiver phrase with an open end is closed, so what follows it cannot attach inside it.
    const recvText = fit(recv, ATOM);
    const predicate = ['filter', 'all', 'exists', 'find', 'count'].includes(e.name);
    const body = this.body(e, predicate);
    if (negated && e.name === 'exists') return ph(cat(recvText, ' has no entry where ', fit(body, OR, true)), COMPOUND);
    const bodyClosed = body.prec >= COMPOUND ? paren(body) : body.text;
    const isVar = e.body.kind === 'ident' && e.body.name === e.variable;
    const keyKind = this.kindInMacro(e);
    switch (e.name) {
      case 'map':
        if (isVar) return recv;
        if (e.body.kind === 'map' && body.prec === COMPOUND) return ph(cat('for each of ', fit(recv, ATOM), ', ', body.text), COMPOUND);
        return ph(cat(bodyClosed, ' for each of ', recvText), COMPOUND);
      case 'filter':
        return ph(cat(recvText, ' where ', fit(body, OR, true)), COMPOUND);
      case 'all':
        return ph(cat('for every entry of ', recvText, ', ', fit(body, OR, true)), COMPOUND);
      case 'exists':
        return ph(cat(recvText, ' has an entry where ', fit(body, OR, true)), COMPOUND);
      case 'find':
        return ph(cat('the first entry of ', recvText, ' where ', fit(body, OR, true), ', or nothing if there is none'), COMPOUND);
      case 'count':
        return ph(cat('the number of entries of ', recvText, ' where ', fit(body, OR, true)), COMPOUND);
      case 'sortBy': {
        const order = keyKind === 'date' ? 'earliest first' : keyKind === 'number' ? 'smallest first' : 'in ascending order';
        if (isVar) return ph(cat(recvText, ` sorted ${order}`), COMPOUND);
        return ph(cat(recvText, ' sorted by ', bodyClosed, `, ${order}`), COMPOUND);
      }
      case 'groupBy':
        return ph(cat(recvText, ' grouped by ', bodyClosed), COMPOUND);
      case 'indexBy':
        return ph(cat(recvText, ' as a lookup by ', bodyClosed, ' (the last entry wins when several share one)'), COMPOUND);
      case 'sumBy':
        return ph(cat('the sum of ', bodyClosed, ' for each of ', recvText), COMPOUND);
      case 'minBy':
      case 'maxBy': {
        const small = e.name === 'minBy';
        const word = keyKind === 'date' ? (small ? 'earliest' : 'latest') : small ? 'smallest' : 'largest';
        if (isVar) return ph(cat(`the ${word} entry of `, recvText), COMPOUND);
        return ph(cat('the entry of ', recvText, ` with the ${word} `, bodyClosed, ', or nothing if it is empty'), COMPOUND);
      }
      case 'distinctBy':
        return ph(cat(recvText, ' keeping only the first entry for each different ', bodyClosed), COMPOUND);
      default:
        throw new Unphraseable(e.variable);
    }
  }

  private kindInMacro(e: MacroExpr): Kind {
    return this.bound({ name: e.variable, style: 'value' }, () => this.kind(e.body));
  }
}

/** A parsed expression in words, or the formula when the source does not parse. */
export function phraseExpression(source: string, context: ExpressionContext = {}): Text {
  if (typeof source !== 'string') return [t('a value that is not an expression')];
  let ast: Expr;
  try {
    ast = parse(source);
  } catch {
    return cat('an expression that cannot be read: ', formula(source));
  }
  return phraseAst(ast, context);
}

/** Stands in for a value written in an expression whose values are withheld; never a name an author can write. */
const WRITTEN = '…';

type LiteralMode = 'withhold' | 'keep';

const COMPARISONS = new Set(['==', '!=', '<', '<=', '>', '>=', 'in']);
/** Functions that yield a boolean, so their arguments only decide a condition. */
const PREDICATE_FUNCTIONS = new Set(['contains', 'startsWith', 'endsWith', 'matches', 'can', 'canSend']);
const PREDICATE_MACROS = new Set(['filter', 'all', 'exists', 'find', 'count']);

/**
 * A copy of a tree with the values written in it that could be the value it
 * produces replaced by a stand-in: a literal in a result position (a branch,
 * an operand of arithmetic, an argument of a function such as `min` or
 * `default`, a list or map member) is withheld; a literal that is only
 * compared with, or tested against, decides a condition and is kept. Where
 * the position is not one of these, the literal is withheld. `null` is
 * always kept.
 */
function withoutLiterals(e: Expr, mode: LiteralMode, depth = 0): Expr {
  const stand: Expr = { kind: 'ident', pos: e.pos, name: WRITTEN };
  if (depth > 200) return stand;
  const w = (x: Expr, m: LiteralMode = mode): Expr => withoutLiterals(x, m, depth + 1);
  /** The operands of a test only decide a condition, so a value written there can never be what the expression produces. */
  const tested = (operands: Expr[]): Expr[] => operands.map((x) => w(x, 'keep'));
  switch (e.kind) {
    case 'literal': return e.value === null || mode === 'keep' ? e : stand;
    case 'ident': return e;
    case 'member': return { ...e, target: w(e.target) };
    case 'index': return { ...e, target: w(e.target), index: w(e.index) };
    case 'call': return { ...e, args: PREDICATE_FUNCTIONS.has(e.name) ? tested(e.args) : e.args.map((a) => w(a)) };
    case 'method': {
      if (!PREDICATE_FUNCTIONS.has(e.name)) return { ...e, target: w(e.target), args: e.args.map((a) => w(a)) };
      const [target, ...args] = tested([e.target, ...e.args]);
      return { ...e, target: target!, args };
    }
    case 'macro': return { ...e, target: w(e.target), body: w(e.body, PREDICATE_MACROS.has(e.name) ? 'keep' : mode) };
    case 'has': return e;
    case 'default': return { ...e, value: w(e.value), fallback: w(e.fallback) };
    case 'let': return { ...e, value: w(e.value, 'withhold'), body: w(e.body) };
    case 'unary': return { ...e, operand: w(e.operand, e.op === '!' ? 'keep' : mode) };
    case 'binary': {
      if (COMPARISONS.has(e.op)) {
        const [left, right] = tested([e.left, e.right]);
        return { ...e, left: left!, right: right! };
      }
      if (e.op === '&&' || e.op === '||') return { ...e, left: w(e.left, 'keep'), right: w(e.right, 'keep') };
      return { ...e, left: w(e.left), right: w(e.right) };
    }
    case 'conditional': return { ...e, test: w(e.test, 'keep'), consequent: w(e.consequent), alternate: w(e.alternate) };
    case 'list': return { ...e, items: e.items.map((x) => w(x)) };
    case 'map': return { ...e, entries: e.entries.map((en) => ({ key: en.key, value: w(en.value) })) };
    case 'template': {
      const values = e.values.map((x) => w(x));
      if (mode === 'keep' || !e.strings.some((x) => x !== '')) return { ...e, values };
      return { ...e, strings: ['', ...values.map(() => '')], values: [stand, ...values] };
    }
  }
}


/** A syntax tree in words. */
export function phraseAst(ast: Expr, context: ExpressionContext = {}): Text {
  // In the formula of a sensitive entry, a value written there that the formula could produce is not shown.
  if (context.withholdLiterals === true) ast = withoutLiterals(ast, 'withhold');
  // "its" stands for `item` only where the expression reads it; otherwise a list macro may use the word.
  if (context.item?.its === true) {
    const free = freeIdentifiers(ast);
    if (!free.includes('item') && !free.includes('index')) context = { ...context, item: undefined };
  }
  return measurePhrase(ast, context).text;
}

/**
 * A syntax tree in words, with the units of work it took. The work is
 * bounded in proportion to the size of the tree; past the bound, or when no
 * faithful phrase exists, the formula is shown as written.
 */
export function measurePhrase(ast: Expr, context: ExpressionContext = {}): { text: Text; visits: number } {
  const phraser = new Phraser(context, nodeCount(ast));
  try {
    return { text: phraser.top(ast, context.condition), visits: phraser.visits };
  } catch {
    return { text: new Phraser(context).formulaPhrase(ast).text, visits: phraser.visits };
  }
}

/** The kind of value an expression produces, as far as can be told without running it. */
export function expressionKind(source: string, context: ExpressionContext = {}): Kind {
  try {
    const ast = parse(source);
    return new Phraser(context, nodeCount(ast)).kind(ast);
  } catch {
    return 'unknown';
  }
}

/**
 * An expression as a readable phrase: `state.saved >= state.goal` reads
 * "saved is at least goal". Where no faithful phrase exists, the formula is
 * shown as written, introduced by "the formula" and set in backticks.
 */
export function describeExpression(source: string, context: ExpressionContext = {}): string {
  return plain(phraseExpression(source, context));
}

