/**
 * What the expressions of an app cost while a look ran it, for the author:
 * the runtime tells the look the cost of each evaluation (`HostConfig.costs`),
 * the look keeps the most each expression used, and an expression that used
 * more than `NEAR_SHARE` of its budget, or ran out of it, is named in a
 * warning the model reads, with where it is in the definition, what it cost
 * and what to do. An app that runs for a person never shows any of it.
 *
 * Also here: which rules of an app fire on a timer of under a second, the
 * animations a look runs a few frames of after its last screen.
 */
import { DEFAULT_BUDGET } from '@openappdefinition/expr';
import type { ExpressionCost } from '@openappdefinition/runtime';
import { clean } from './look-clean.ts';

/** The share of its budget past which an expression is named in a warning. */
export const NEAR_SHARE = 0.8;
/** Expressions a look keeps the costs of, at most; those after are not counted. */
export const MAX_COUNTED = 2000;
/** Warnings about costs a look gives, at most; the rest are counted. */
export const MAX_COST_WARNINGS = 10;
/** The most characters of an expression's source a tally keeps as its key: two expressions that agree that far are counted together. */
const MAX_KEY_SOURCE = 20_000;

/** What one expression cost over the evaluations a look made of it. */
export interface Tallied {
  source: string;
  dynamic: boolean;
  part: readonly string[];
  /** Evaluations counted. */
  evaluations: number;
  /** Evaluations that ran out of the budget. */
  over: number;
  /** The most an evaluation that gave a value used. */
  most: number;
}

/** The costs of every expression a look evaluated, each kept as the most it used. */
export class CostTally {
  private readonly byKey = new Map<string, Tallied>();
  /** Evaluations of expressions beyond `MAX_COUNTED`, not counted. */
  uncounted = 0;

  readonly add = (c: ExpressionCost): void => {
    if (typeof c.source !== 'string' || typeof c.cost !== 'number' || !Number.isFinite(c.cost)) return;
    const key = `${c.part.join('.')}\u0000${c.dynamic ? '=' : ''}${c.source.slice(0, MAX_KEY_SOURCE)}`;
    let t = this.byKey.get(key);
    if (t === undefined) {
      if (this.byKey.size >= MAX_COUNTED) {
        this.uncounted++;
        return;
      }
      t = { source: c.source, dynamic: c.dynamic, part: [...c.part], evaluations: 0, over: 0, most: 0 };
      this.byKey.set(key, t);
    }
    t.evaluations++;
    if (c.cost > DEFAULT_BUDGET) t.over++;
    else if (c.cost > t.most) t.most = c.cost;
  };

  /** The expressions that used more than `NEAR_SHARE` of the budget or ran out of it, the costliest first. */
  near(): Tallied[] {
    return [...this.byKey.values()].filter((t) => t.over > 0 || t.most > DEFAULT_BUDGET * NEAR_SHARE).sort((a, b) => b.over - a.over || b.most - a.most);
  }
}

/** The parts of a linked definition the look holds, as far as the warnings need them. */
export interface LinkedTree {
  definition: unknown;
  parts: Record<string, LinkedTree>;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function escapeSegment(key: string): string {
  return key.replace(/~/g, '~0').replace(/\//g, '~1');
}

/** The definition of the part at `path`, or undefined. */
function partDefinition(tree: LinkedTree, path: readonly string[]): unknown {
  let at: LinkedTree | undefined = tree;
  for (const name of path) at = isObject(at?.parts) && Object.hasOwn(at.parts, name) ? at.parts[name] : undefined;
  return at?.definition;
}

/** The JSON Pointers of the strings in `root` equal to `text`, in document order, the first `max` of them, and how many there are. */
function placesOf(root: unknown, text: string, max: number): { pointers: string[]; count: number } {
  const pointers: string[] = [];
  let count = 0;
  const walk = (v: unknown, at: string, depth: number): void => {
    if (depth > 64) return;
    if (typeof v === 'string') {
      if (v === text) {
        count++;
        if (pointers.length < max) pointers.push(at);
      }
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${at}/${i}`, depth + 1));
    else if (isObject(v)) for (const [k, x] of Object.entries(v)) walk(x, `${at}/${escapeSegment(k)}`, depth + 1);
  };
  walk(root, '', 0);
  return { pointers, count };
}

function valueAt(root: unknown, pointer: string): unknown {
  let at = root;
  if (pointer === '') return at;
  for (const raw of pointer.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(at)) at = at[Number(key)];
    else if (isObject(at) && Object.hasOwn(at, key)) at = at[key];
    else return undefined;
  }
  return at;
}

/** A number with a comma between each three digits, as people write costs. */
export function units(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

/** Where an expression is, in words, and what kind of place it is. */
interface Place {
  words: string;
  kind: 'scene' | 'prop' | 'derive' | 'other';
}

/** The place at `pointer` in a definition, in words: the prop of a node and its label, a derived entry, or the pointer alone. */
function placeWords(definition: unknown, pointer: string, part: readonly string[]): Place {
  const inPart = part.length > 0 ? ` of the part ${part.join('.')}` : '';
  const prop = /^(.*)\/props\/([^/]+)(\/.*)?$/.exec(pointer);
  if (prop !== null) {
    const node = valueAt(definition, prop[1]!);
    const name = clean(prop[2]!.replace(/~1/g, '/').replace(/~0/g, '~'), 64);
    const props = isObject(node) && isObject(node['props']) ? node['props'] : {};
    const label = typeof props['label'] === 'string' && !props['label'].startsWith('=') ? props['label'] : undefined;
    const control = isObject(node) && typeof node['control'] === 'string' ? clean(node['control'], 64) : 'node';
    const owner = label !== undefined ? JSON.stringify(clean(label, 80)) : `the ${control}`;
    const within = prop[3] === undefined ? '' : 'an expression in ';
    return { words: `${within}the ${name} of ${owner}${inPart} (${clean(pointer, 300)})`, kind: name === 'scene' ? 'scene' : 'prop' };
  }
  const derive = /^\/state\/([^/]+)\/derive$/.exec(pointer);
  if (derive !== null) return { words: `the derive of state.${clean(derive[1]!, 64)}${inPart} (${clean(pointer, 300)})`, kind: 'derive' };
  return { words: `the expression at ${clean(pointer, 300)}${inPart}`, kind: 'other' };
}

const BUDGET_WORDS = `the ${units(DEFAULT_BUDGET)} cost units one expression may use`;

/** What happens when the expression needs more, and what to do, for each kind of place. */
function advice(kind: Place['kind']): string {
  switch (kind) {
    case 'scene':
      return 'a frame that needs more is not drawn, so an animation stutters, and a canvas whose scene cannot be drawn at all shows a placeholder. Move what is the same on every frame into a derived state entry, which is evaluated only when what it reads changes and has a budget of its own, or split the scene into several expressions, such as the shapes of several groups, each with its own budget';
    case 'prop':
      return 'when it needs more, the prop is left out. Move what does not change each time into a derived state entry, which has a budget of its own, or split the value into several expressions, each with its own budget';
    case 'derive':
      return 'when it needs more, the entry is null. Split it into several derived entries, each with its own budget, or build a lookup once with indexBy in an entry of its own';
    default:
      return 'when it needs more, it fails. Split it into several expressions, each with its own budget, or move what does not change into a derived state entry';
  }
}

/** One warning for an expression that came near its budget or ran out of it, in words a model can act on in one step. */
function warning(t: Tallied, tree: LinkedTree): string {
  const definition = partDefinition(tree, t.part);
  const { pointers, count } = placesOf(definition, t.dynamic ? `=${t.source}` : t.source, 1);
  const place: Place = pointers.length > 0 ? placeWords(definition, pointers[0]!, t.part) : { words: `an expression of the app${t.part.length > 0 ? ` (part ${t.part.join('.')})` : ''} that starts ${JSON.stringify(clean(t.source, 60))}`, kind: 'other' };
  const others = count > 1 ? ` (the same expression is at ${count - 1} more ${count === 2 ? 'place' : 'places'})` : '';
  const used =
    t.over > 0
      ? `needed more than ${BUDGET_WORDS} in ${t.over} of the ${t.evaluations} evaluations the look made, which failed${t.most > 0 ? `, and used up to ${units(t.most)} in the others` : ''}`
      : `used ${units(t.most)} of ${BUDGET_WORDS} (${Math.floor((t.most / DEFAULT_BUDGET) * 100)} percent)`;
  return `${place.words}${others} ${used}; ${advice(place.kind)}.`;
}

/** The warnings of a look about costs, at most `MAX_COST_WARNINGS`, and a line that counts the rest. */
export function costWarnings(tally: CostTally, tree: LinkedTree): string[] {
  const near = tally.near();
  const out = near.slice(0, MAX_COST_WARNINGS).map((t) => warning(t, tree));
  if (near.length > MAX_COST_WARNINGS) out.push(`and ${near.length - MAX_COST_WARNINGS} more expressions above ${Math.round(NEAR_SHARE * 100)} percent of their budget`);
  return out;
}

/** The milliseconds of an `every` duration of at most a day of hours, minutes and seconds (`PT0.12S`, `PT1M`), or NaN. */
export function everyMs(every: unknown): number {
  if (typeof every !== 'string') return Number.NaN;
  const m = /^PT(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(every);
  if (m === null) return Number.NaN;
  return (Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) * 1000;
}

/** A rule that fires on a timer. */
export interface TimedRule {
  name: string;
  part: readonly string[];
  every: string;
  ms: number;
}

/** The rules of the app and its parts that fire on a timer of under a second, the fastest first. */
export function fastRules(tree: LinkedTree): TimedRule[] {
  const out: TimedRule[] = [];
  const visit = (t: LinkedTree, path: string[], depth: number): void => {
    if (depth > 8) return;
    const def = t.definition;
    const rules = isObject(def) && isObject(def['rules']) ? def['rules'] : {};
    for (const [name, rule] of Object.entries(rules)) {
      const when = isObject(rule) ? rule['when'] : undefined;
      const every = isObject(when) ? when['every'] : undefined;
      const ms = everyMs(every);
      if (ms > 0 && ms < 1000) out.push({ name, part: path, every: every as string, ms });
    }
    if (isObject(t.parts)) for (const [name, child] of Object.entries(t.parts)) visit(child, [...path, name], depth + 1);
  };
  visit(tree, [], 0);
  return out.sort((a, b) => a.ms - b.ms);
}
