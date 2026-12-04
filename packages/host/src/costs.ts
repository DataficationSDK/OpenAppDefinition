/**
 * What the expressions of an app cost when its first screen is drawn once,
 * in memory, for a check that runs before the app does (`oad validate
 * --costs`): an expression that used more than `NEAR_SHARE` of the budget
 * of one expression, or ran out of it, is named in a warning that says
 * where it is, what it cost and what to do.
 *
 * Drawing the first screen reaches nothing outside this process and keeps
 * nothing. The definition given is the one already read and checked; no
 * other file is read. Every capability the app uses is a stand-in that
 * fails each call as an unreachable service would and delivers no event, so
 * nothing is requested of a network, a service or the device. Every
 * permission is given without asking anyone. A code module is refused when
 * it is called, and runs nothing. The app's rules run as the app opens, on
 * state held in memory, and the clock stands still at the moment the check
 * began, so no timer falls due: an `every` rule or an `after` timer never
 * fires, and an animation is drawn as its first frame alone.
 *
 * This module is the host's `costs` entry point: it loads the runtime and
 * the presenter but not the server, so a command that imports it stays
 * quick to start.
 */
import { DEFAULT_BUDGET } from '@openappdefinition/expr';
import type { Linked, Registry } from '@openappdefinition/core';
import { OFFLINE_MESSAGE, ProviderError, treeBindings } from '@openappdefinition/providers';
import { Host, MemoryStorage, SeededRandom } from '@openappdefinition/runtime';
import type { App, Approver, CapabilityProvider, Clock, CodeRunner, Decision, ExpressionCost, Principal, ProviderInstance } from '@openappdefinition/runtime';
import { createSession } from '@openappdefinition/view';
import type { LocalSession } from '@openappdefinition/view';
import { terminalText } from './text.ts';

/** The share of its budget past which an expression is named in a warning. */
export const NEAR_SHARE = 0.8;
/** Expressions whose costs are kept, at most; those after are not counted. */
export const MAX_COUNTED = 2000;
/** Warnings about costs given for one app, at most; one more counts the rest. */
export const MAX_COST_WARNINGS = 10;
/** How long drawing the first screen may take, in milliseconds, before the check gives up. */
export const DRAW_MS = 5000;
/** The most characters of an expression's source a tally keeps as its key: two expressions that agree that far are counted together. */
const MAX_KEY_SOURCE = 20_000;

/** One warning of the check: the expression's place in the definition and what it cost, in words. */
export interface CostWarning {
  /**
   * The JSON Pointer of the expression in the definition checked. For an
   * expression of an included part, the pointer of that part's entry under
   * `parts`, and the message says where in the part it is.
   */
  pointer: string;
  message: string;
}

/** What drawing the first screen found. */
export interface FirstScreenCosts {
  /** Whether the first screen was drawn. When it was not, `why` says why in a person's words, and there are no warnings. */
  drawn: boolean;
  why?: string;
  /** The expressions above `NEAR_SHARE` of their budget or over it, the costliest first, at most `MAX_COST_WARNINGS`, then one that counts the rest. */
  warnings: CostWarning[];
  /** How many evaluations were counted. */
  evaluations: number;
}

/** What one expression cost over the evaluations made of it. */
export interface Tallied {
  source: string;
  dynamic: boolean;
  part: readonly string[];
  evaluations: number;
  /** Evaluations that ran out of the budget. */
  over: number;
  /** The most an evaluation that gave a value used. */
  most: number;
}

/** The costs of every expression evaluated, each kept as the most it used. */
export class CostTally {
  private readonly byKey = new Map<string, Tallied>();
  evaluations = 0;

  readonly add = (c: ExpressionCost): void => {
    if (typeof c.source !== 'string' || typeof c.cost !== 'number' || !Number.isFinite(c.cost) || !Array.isArray(c.part)) return;
    this.evaluations++;
    const key = `${c.part.join('.')}\u0000${c.dynamic ? '=' : ''}${c.source.slice(0, MAX_KEY_SOURCE)}`;
    let t = this.byKey.get(key);
    if (t === undefined) {
      if (this.byKey.size >= MAX_COUNTED) return;
      t = { source: c.source, dynamic: c.dynamic === true, part: [...c.part], evaluations: 0, over: 0, most: 0 };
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

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function escapeSegment(key: string): string {
  return key.replace(/~/g, '~0').replace(/\//g, '~1');
}

/** Text fit for one line of a terminal, cut to `max` characters. */
function oneLine(text: string, max: number): string {
  return terminalText(text, max);
}

/** The definition of the part at `path`, or undefined. */
function partDefinition(linked: Linked, path: readonly string[]): unknown {
  let at: Linked | undefined = linked;
  for (const name of path) at = at !== undefined && isObject(at.parts) && Object.hasOwn(at.parts, name) ? at.parts[name] : undefined;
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

type PlaceKind = 'scene' | 'prop' | 'derive' | 'other';

/** The place at `pointer` in a definition, in words: the prop of a node and its label, a derived entry, or the expression. */
function placeWords(definition: unknown, pointer: string): { words: string; kind: PlaceKind } {
  const prop = /^(.*)\/props\/([^/]+)(\/.*)?$/.exec(pointer);
  if (prop !== null) {
    const node = valueAt(definition, prop[1]!);
    const name = oneLine(prop[2]!.replace(/~1/g, '/').replace(/~0/g, '~'), 64);
    const props = isObject(node) && isObject(node['props']) ? node['props'] : {};
    const label = typeof props['label'] === 'string' && !props['label'].startsWith('=') ? props['label'] : undefined;
    const control = isObject(node) && typeof node['control'] === 'string' ? oneLine(node['control'], 64) : 'node';
    const owner = label !== undefined ? JSON.stringify(oneLine(label, 80)) : `the ${control}`;
    const within = prop[3] === undefined ? '' : 'an expression in ';
    return { words: `${within}the ${name} of ${owner}`, kind: name === 'scene' ? 'scene' : 'prop' };
  }
  const derive = /^\/state\/([^/]+)\/derive$/.exec(pointer);
  if (derive !== null) return { words: `the derive of state.${oneLine(derive[1]!, 64)}`, kind: 'derive' };
  return { words: 'the expression', kind: 'other' };
}

const BUDGET_WORDS = `the ${units(DEFAULT_BUDGET)} cost units one expression may use`;

/** What happens when the expression needs more, and what to do, for each kind of place: the words the authoring tools use. */
function advice(kind: PlaceKind): string {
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

/** One warning for an expression that came near its budget or ran out of it. */
function warning(t: Tallied, linked: Linked): CostWarning {
  const definition = partDefinition(linked, t.part);
  const { pointers, count } = placesOf(definition, t.dynamic ? `=${t.source}` : t.source, 1);
  const found = pointers[0];
  const place = found !== undefined ? placeWords(definition, found) : { words: `an expression that starts ${JSON.stringify(oneLine(t.source, 60))}`, kind: 'other' as const };
  const inPart = t.part.length > 0 ? ` of the part ${oneLine(t.part.join('.'), 200)}${found === undefined ? '' : ` (at ${oneLine(found, 300)} in its definition)`}` : '';
  const others = count > 1 ? ` (the same expression is at ${count - 1} more ${count === 2 ? 'place' : 'places'})` : '';
  const when = 'when the first screen was drawn';
  const used =
    t.over > 0
      ? `needed more than ${BUDGET_WORDS} ${when}${t.over < t.evaluations ? `, in ${t.over} of its ${t.evaluations} evaluations` : ''}, so it failed${t.most > 0 ? `; it used up to ${units(t.most)} in the others` : ''}`
      : `used ${units(t.most)} of ${BUDGET_WORDS} (${Math.floor((t.most / DEFAULT_BUDGET) * 100)} percent) ${when}`;
  const root = linked.definition as unknown;
  const pointer = t.part.length > 0 ? (isObject(root) && isObject(root['parts']) && Object.hasOwn(root['parts'], t.part[0]!) ? `/parts/${escapeSegment(t.part[0]!)}` : '') : (found ?? '');
  return { pointer, message: `${place.words}${inPart}${others} ${used}; ${advice(place.kind)}` };
}

/** The warnings of a tally, at most `MAX_COST_WARNINGS`, and one that counts the rest. */
export function costWarnings(tally: CostTally, linked: Linked): CostWarning[] {
  const near = tally.near();
  const out = near.slice(0, MAX_COST_WARNINGS).map((t) => warning(t, linked));
  if (near.length > MAX_COST_WARNINGS) out.push({ pointer: '', message: `${near.length - MAX_COST_WARNINGS} more expressions used more than ${Math.round(NEAR_SHARE * 100)} percent of ${BUDGET_WORDS}, or ran out of it, when the first screen was drawn` });
  return out;
}

/** A clock that stands at one moment: no timer ever falls due. */
class StillClock implements Clock {
  private readonly at: string;
  constructor(at: string) {
    this.at = at;
  }
  now(): string {
    return this.at;
  }
  setTimer(): unknown {
    return undefined;
  }
  clearTimer(): void {}
}

/** A stand-in for a capability: every call fails as an unreachable service would, and no event comes. */
function unreachable(): ProviderInstance {
  return {
    call() {
      return Promise.reject(new ProviderError(OFFLINE_MESSAGE));
    },
    subscribe() {
      return () => {};
    },
    dispose() {},
  };
}

/** A stand-in for every contract the app and its parts bind, at the version of its catalog. */
function standIns(linked: Linked): CapabilityProvider[] {
  const out = new Map<string, CapabilityProvider>();
  for (const b of treeBindings(linked)) {
    const version = typeof b.catalog.version === 'string' ? b.catalog.version : '';
    const key = `${b.contractId}@${version}`;
    if (!out.has(key)) out.set(key, { id: `org.openappdefinition.check.${out.size + 1}`, contract: b.contractId, version, connect: () => Promise.resolve(unreachable()) });
  }
  return [...out.values()];
}

const ALLOW_ALL: Approver = {
  decide(requests) {
    const out: Record<string, Decision> = {};
    for (const r of Array.isArray(requests) ? requests : []) if (r !== null && typeof r === 'object' && typeof r.key === 'string') out[r.key] = {};
    return Promise.resolve(out);
  },
};

class CodeRefused extends Error {
  readonly code = 'code.unsupported';
}

const NO_CODE: CodeRunner = {
  run() {
    return Promise.reject(new CodeRefused('this check runs no code modules'));
  },
};

/** Resolves with the work's value, or with `undefined` once `ms` have passed. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Draws the first screen of a linked definition that passed its checks,
 * once, in memory, as the owner sees it, and returns the warnings about
 * the expressions that came near their budget or ran out of it. Never
 * throws: a screen that cannot be drawn says why in `why`.
 */
export async function firstScreenCosts(linked: Linked, registry: Registry, options: { now?: string; drawMs?: number } = {}): Promise<FirstScreenCosts> {
  const tally = new CostTally();
  const definition = linked.definition as unknown;
  const visual = isObject(definition) && isObject(definition['surfaces']) ? definition['surfaces']['visual'] : undefined;
  if (!isObject(visual)) return { drawn: false, why: 'the app has no visual surface', warnings: [], evaluations: 0 };
  const clock = new StillClock(options.now ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'));
  const drawMs = options.drawMs ?? DRAW_MS;
  let app: App | undefined;
  let presenter: LocalSession | undefined;
  const failed = (why: string): FirstScreenCosts => ({ drawn: false, why, warnings: [], evaluations: tally.evaluations });
  try {
    const host = new Host({
      registry,
      providers: standIns(linked),
      approver: ALLOW_ALL,
      storage: new MemoryStorage(),
      codeRunner: NO_CODE,
      clock,
      random: new SeededRandom(1),
      env: { timezone: 'UTC', locale: 'en-US', online: true, host: { name: 'oad-check', version: '0.2.0' } },
      surfaces: ['visual'],
      costs: tally.add,
    });
    const owner: Principal = { id: 'local-user', kind: 'person', roles: [], onBehalfOf: null, name: 'You' } as Principal;
    const started = Date.now();
    const left = (): number => Math.max(0, drawMs - (Date.now() - started));
    const loaded = await within(host.load(definition, { principal: owner, instance: 'check', device: 'browser' }), left());
    if (loaded === undefined) return failed(`it did not open within ${drawMs / 1000} seconds`);
    if (!loaded.ok) return failed(`it did not open: ${oneLine(loaded.error.message.split('\n')[0] ?? '', 300)}`);
    app = loaded.app;
    if ((await within(app.open('visual').then(() => true), left())) === undefined) return failed(`it did not open within ${drawMs / 1000} seconds`);
    presenter = createSession(app, { registry });
    if ((await within(presenter.settled().then(() => true), left())) === undefined) return failed(`its first screen was not drawn within ${drawMs / 1000} seconds`);
    return { drawn: true, warnings: costWarnings(tally, linked), evaluations: tally.evaluations };
  } catch (e) {
    return failed(`it could not be drawn: ${oneLine(messageOf(e).split('\n')[0] ?? '', 300)}`);
  } finally {
    await presenter?.dispose().catch(() => {});
    await app?.dispose().catch(() => {});
  }
}
