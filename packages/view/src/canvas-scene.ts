/**
 * A canvas scene as every host reads it: its groups and its placed symbols
 * opened in drawing order, how deep they may nest, which placements close a
 * circle of symbols, what a scene draws counted as often as it is drawn, and
 * how a shape moves. The presenter's model of a canvas and the reference
 * painter both read a scene through these, so they agree on what is drawn.
 */
import { isObject } from './json.ts';
import type { Json } from './types.ts';

/**
 * What a canvas draws at most, in drawing order: shapes, and the points of
 * its paths in all. Every shape counts as often as it is drawn: a group and a
 * placement of a symbol count as one shape each, and the shapes they hold
 * count again for every placement. The rest is left out, counted and
 * reported as degraded. The whole scene is drawn again for each move of a
 * drag, and a scene within both is still drawn quickly enough to follow a pen.
 */
export const CANVAS_LIMITS = Object.freeze({ shapes: 5000, points: 50000 });

/**
 * How deep groups and placed symbols nest, together: the shapes of a scene
 * are at level 0, the shapes a group or a placement at level 0 holds at
 * level 1, and so on. A group or a placement is drawn only below this level,
 * so four of them can hold one another; one deeper is not drawn.
 */
export const CANVAS_DEPTH = 4;

/** The longest a shape takes to move, in milliseconds; a longer motion is drawn over this long. */
export const MOTION_LONGEST = 5000;

/** The color name a shape of a symbol gives as its fill or stroke to be drawn in the color of the placement. */
export const GIVEN_COLOR = 'given';

/** The kinds of shape that hold other shapes. */
export const isContainer = (s: Json): boolean => isObject(s) && (s['kind'] === 'group' || s['kind'] === 'use');

const list = (v: Json | undefined): readonly Json[] => (Array.isArray(v) ? v : []);

/** Whether a point of a path is drawn: an object with two finite numbers `x` and `y`. */
export function drawnPoint(p: Json): boolean {
  return isObject(p) && typeof p['x'] === 'number' && Number.isFinite(p['x']) && typeof p['y'] === 'number' && Number.isFinite(p['y']);
}

/** The points of a path that are drawn. */
function pathPoints(s: Json): number {
  if (!isObject(s) || s['kind'] !== 'path' || !Array.isArray(s['points'])) return 0;
  let n = 0;
  for (const p of s['points']) if (drawnPoint(p)) n++;
  return n;
}

/** The symbols of a canvas and the placements among them that close a circle. */
export interface SymbolTable {
  /** The shapes of each symbol whose value is a list, by name. */
  readonly shapes: ReadonlyMap<string, readonly Json[]>;
  /**
   * Whether a placement of `to` inside the symbol `from` closes a circle: `to`
   * is `from`, or places `from` again, directly or through other symbols.
   * Such a placement is not drawn.
   */
  closes(from: string, to: string): boolean;
}

/** The names of the symbols placed by a list of shapes, through its groups, as deep as anything is drawn. */
function placed(shapes: readonly Json[], level: number, out: Set<string>): void {
  for (const s of shapes) {
    if (!isObject(s)) continue;
    if (s['kind'] === 'use' && typeof s['symbol'] === 'string') out.add(s['symbol']);
    else if (s['kind'] === 'group' && level < CANVAS_DEPTH) placed(list(s['shapes']), level + 1, out);
  }
}

/** The symbols of a canvas, read from its `symbols` prop: a placement closes a circle when the two symbols are in one strongly connected part of what places what. */
export function symbolTable(symbols: Json | undefined): SymbolTable {
  const shapes = new Map<string, readonly Json[]>();
  if (isObject(symbols)) for (const [name, v] of Object.entries(symbols)) if (Array.isArray(v)) shapes.set(name, v);
  const edges = new Map<string, string[]>();
  for (const [name, s] of shapes) {
    const out = new Set<string>();
    placed(s, 1, out);
    edges.set(name, [...out].filter((n) => shapes.has(n)));
  }
  // Tarjan's strongly connected parts, walked without recursion.
  const part = new Map<string, number>();
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  let next = 0;
  let parts = 0;
  for (const root of shapes.keys()) {
    if (index.has(root)) continue;
    const work: { v: string; i: number }[] = [{ v: root, i: 0 }];
    index.set(root, next);
    low.set(root, next++);
    stack.push(root);
    onStack.add(root);
    while (work.length > 0) {
      const top = work[work.length - 1]!;
      const out = edges.get(top.v)!;
      if (top.i < out.length) {
        const w = out[top.i++]!;
        if (!index.has(w)) {
          index.set(w, next);
          low.set(w, next++);
          stack.push(w);
          onStack.add(w);
          work.push({ v: w, i: 0 });
        } else if (onStack.has(w)) low.set(top.v, Math.min(low.get(top.v)!, index.get(w)!));
        continue;
      }
      work.pop();
      if (work.length > 0) {
        const up = work[work.length - 1]!.v;
        low.set(up, Math.min(low.get(up)!, low.get(top.v)!));
      }
      if (low.get(top.v) === index.get(top.v)) {
        let w: string;
        do {
          w = stack.pop()!;
          onStack.delete(w);
          part.set(w, parts);
        } while (w !== top.v);
        parts++;
      }
    }
  }
  return {
    shapes,
    closes: (from, to) => from === to || (part.has(from) && part.get(from) === part.get(to)),
  };
}

/** Why a placement is not drawn, or undefined when it is: its name is not a symbol, or it closes a circle inside the symbol `within`. */
export function unplaced(table: SymbolTable, s: Record<string, Json>, within: string | undefined): 'unknown' | 'circle' | undefined {
  const name = s['symbol'];
  if (typeof name !== 'string' || !table.shapes.has(name)) return 'unknown';
  return within !== undefined && table.closes(within, name) ? 'circle' : undefined;
}

/** What a part of a scene draws, every shape and point counted as often as it is drawn, and what in it is not drawn. */
export interface SceneCount {
  shapes: number;
  points: number;
  /** Placements of a name that is not a symbol. */
  unknown: number;
  /** Placements that close a circle of symbols. */
  circles: number;
  /** Groups and placements nested deeper than `CANVAS_DEPTH`. */
  deep: number;
}

const ZERO: SceneCount = Object.freeze({ shapes: 0, points: 0, unknown: 0, circles: 0, deep: 0 });
/** Counts are kept from growing without bound: a scene can place symbols in symbols many times over. */
const MOST = 1e15;

function add(a: SceneCount, b: SceneCount, times = 1): SceneCount {
  const sum = (x: number, y: number): number => Math.min(MOST, x + y * times);
  return { shapes: sum(a.shapes, b.shapes), points: sum(a.points, b.points), unknown: sum(a.unknown, b.unknown), circles: sum(a.circles, b.circles), deep: sum(a.deep, b.deep) };
}

/**
 * Counts what parts of a scene draw. What a symbol draws is counted once for
 * each level it is placed at and kept, so a scene that places symbols in
 * symbols many times over is counted in time that follows its size.
 */
export class SceneCounter {
  private readonly bySymbol = new Map<string, SceneCount>();
  readonly table: SymbolTable;
  constructor(table: SymbolTable) {
    this.table = table;
  }

  /** What one shape at `level` draws, itself included, inside the symbol `within` when it is part of one. */
  shape(s: Json, level: number, within?: string): SceneCount {
    if (!isObject(s)) return { ...ZERO, shapes: 1 };
    if (s['kind'] === 'group' || s['kind'] === 'use') {
      if (level >= CANVAS_DEPTH) return { ...ZERO, shapes: 1, deep: 1 };
      if (s['kind'] === 'group') return add({ ...ZERO, shapes: 1 }, this.list(list(s['shapes']), level + 1, within));
      const why = unplaced(this.table, s, within);
      if (why !== undefined) return { ...ZERO, shapes: 1, unknown: why === 'unknown' ? 1 : 0, circles: why === 'circle' ? 1 : 0 };
      return add({ ...ZERO, shapes: 1 }, this.symbol(s['symbol'] as string, level + 1));
    }
    return { ...ZERO, shapes: 1, points: pathPoints(s) };
  }

  /** What a list of shapes at `level` draws. */
  list(shapes: readonly Json[], level: number, within?: string): SceneCount {
    let c = ZERO;
    for (const s of shapes) c = add(c, this.shape(s, level, within));
    return c;
  }

  /** What the shapes of a symbol draw at `level`. */
  symbol(name: string, level: number): SceneCount {
    const key = `${level} ${name}`;
    let c = this.bySymbol.get(key);
    if (c === undefined) {
      // Kept before it is counted: a placement that closes a circle is never followed, so this is never read unfinished.
      this.bySymbol.set(key, ZERO);
      c = this.list(this.table.shapes.get(name) ?? [], level, name);
      this.bySymbol.set(key, c);
    }
    return c;
  }
}

/** How a shape that stays in the scene gets from its old values to its new ones. */
export type CanvasMotion =
  | { readonly kind: 'none' }
  /** A motion token of the design system, eased so that it starts fast and settles. */
  | { readonly kind: 'token'; readonly name: string }
  | { readonly kind: 'over'; readonly ms: number; readonly ease: 'smooth' | 'linear'; readonly longer: boolean };

const NONE: CanvasMotion = Object.freeze({ kind: 'none' });
const TOKEN_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const TIME = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d{1,9})?)S)?$/;

/** The milliseconds of an ISO 8601 duration of hours, minutes and seconds, such as PT0.3S, or undefined when it is not one. */
export function motionMs(text: string): number | undefined {
  if (text.length > 64 || text === 'PT') return undefined;
  const m = TIME.exec(text);
  if (m === null || (m[1] === undefined && m[2] === undefined && m[3] === undefined)) return undefined;
  return (Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) * 1000;
}

/**
 * A motion as a scene writes it: `none`, a motion token's name, or
 * `{ over, ease }` with an ISO 8601 duration and `smooth` (the default) or
 * `linear`, at most `MOTION_LONGEST` long. Undefined when it is absent or
 * not one of these.
 */
export function motionOf(v: Json | undefined): CanvasMotion | undefined {
  if (v === 'none') return NONE;
  if (typeof v === 'string') return TOKEN_NAME.test(v) ? { kind: 'token', name: v } : undefined;
  if (!isObject(v) || typeof v['over'] !== 'string') return undefined;
  const ms = motionMs(v['over']);
  const ease = v['ease'] ?? 'smooth';
  if (ms === undefined || (ease !== 'smooth' && ease !== 'linear')) return undefined;
  return { kind: 'over', ms: Math.min(ms, MOTION_LONGEST), ease, longer: ms > MOTION_LONGEST };
}
