/**
 * The screen as an act of a look names it: the controls a person can press
 * or write to, in the order the screen's text prints them, and the places
 * they sit in that an act can name with `in`: an item of a list, a row of a
 * table, a group or a card. An item and a row are named by a text they show
 * (the whole of one of their texts, then without regard to case) or by the
 * key the screen prints for them; a group or a card by its own label.
 *
 * A text names the place that shows it itself first: an item or a row shows
 * itself what it shows outside any item or row nested in it (a group or a
 * card inside it does not take its texts away, but its label is the group's
 * own). Only when no place shows a text itself are the texts an item or a
 * row has from the items and rows nested in it looked at.
 *
 * Only when no text names a place in any of these ways is a place named by
 * a part of one of its own texts: a part of at least `MIN_PART` characters
 * that exactly one place shows itself, compared as a person reads it and
 * without regard to case. A place and one nested in it are two places.
 */
import type { ResolvedSurface, ViewNode } from '@openappdefinition/view';
import { clean } from './look-clean.ts';

/** Texts kept for one place, at most, and the longest kept. */
const MAX_PLACE_TEXTS = 64;
const MAX_TEXT = 400;
/** Places looked at for a text that names one alone, at most. */
export const MAX_NAMES_LOOKED = 200;
/** The longest text offered to name a place, and the longest key. */
export const MAX_OFFERED = 80;
const MAX_OFFERED_KEY = 200;
/** The shortest part of a text that names a place, in characters as a person reads it. */
export const MIN_PART = 3;

/** A part of the screen an act can name with `in`. */
export interface Place {
  kind: 'item' | 'row' | 'group';
  /** The key the screen prints for an item, the table's key of a row; none for a group. */
  key: string | null;
  /** What it shows itself, in the order the screen prints it: outside any item or row nested in it; for a group or a card its own label only. */
  own: string[];
  /** What it shows, those of the items and rows nested in it included: for a group or a card its own label only. */
  texts: string[];
  /** The place it sits in, innermost, or -1. */
  parent: number;
}

/** Something on the screen an act can reach by its name. */
export interface Target {
  name: string;
  node: ViewNode;
  event: string;
  payload: Record<string, unknown>;
  /** A row named by the text of one of its cells, which only counts when nothing else has the name. */
  first?: boolean;
  /** For a row, its cells' texts joined as the screen prints them; for an item of a list, the texts it shows itself, joined the same way. */
  row?: string;
  /** An item of a list that a person selects by pressing it, named as a row of a table is. */
  item?: boolean;
  /** The places it sits in, outermost first. */
  places: number[];
}

export interface ScreenMap {
  places: Place[];
  /** What can be pressed, in the order the screen prints it. */
  pressables: Target[];
  /** What can be written to, in the order the screen prints it. */
  writables: Target[];
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function shortControl(control: string | null): string {
  if (control === null) return 'placeholder';
  return control.startsWith('org.openappdefinition.core:') ? control.slice('org.openappdefinition.core:'.length) : control;
}

export function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return '';
    }
  }
  return String(value);
}

/** A name as a person reads it: cleaned for a terminal, with its spaces run together and trimmed. */
export function readable(name: string): string {
  return clean(name, MAX_TEXT).replace(/\s+/g, ' ').trim();
}

/** The texts a node shows: its label, and the value of a text, a heading or a figure. */
export function textsOf(n: ViewNode): string[] {
  const out: string[] = [];
  const label = n.accessibility.label;
  if (typeof label === 'string' && label !== '') out.push(label);
  const control = shortControl(n.control);
  const value = n.props['value'];
  if ((control === 'text' || control === 'heading' || control === 'stat') && (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)))) out.push(String(value));
  if (control === 'alert' && typeof n.props['message'] === 'string') out.push(n.props['message']);
  return out.filter((t) => t.trim() !== '');
}

/** The screen as acts name it. Hidden nodes and what is inside them are left out. */
export function mapScreen(surface: ResolvedSurface): ScreenMap {
  const places: Place[] = [];
  const pressables: Target[] = [];
  const writables: Target[] = [];
  const place = (kind: Place['kind'], key: string | null, texts: string[], chain: number[]): number => {
    const kept = texts.slice(0, MAX_PLACE_TEXTS).map((t) => t.slice(0, MAX_TEXT));
    places.push({ kind, key, own: [...kept], texts: kept, parent: chain.length === 0 ? -1 : chain[chain.length - 1]! });
    return places.length - 1;
  };
  /**
   * A text shown inside an item or a row is one of its texts; it is one it
   * shows itself when `itself` and no item or row nested in it holds it. A
   * group or a card is named by its own label only.
   */
  const shows = (chain: number[], texts: string[], itself: boolean): void => {
    let inner = -1;
    if (itself) for (let k = chain.length - 1; k >= 0 && inner < 0; k--) if (places[chain[k]!]!.kind !== 'group') inner = chain[k]!;
    for (const i of chain) {
      const p = places[i]!;
      if (p.kind === 'group') continue;
      for (const t of texts) {
        if (p.texts.length < MAX_PLACE_TEXTS) p.texts.push(t.slice(0, MAX_TEXT));
        if (i === inner && p.own.length < MAX_PLACE_TEXTS) p.own.push(t.slice(0, MAX_TEXT));
      }
    }
  };
  const visit = (n: ViewNode, chain: number[]): void => {
    if (n.hidden) return;
    const control = shortControl(n.control);
    const texts = textsOf(n);
    const grouping = control === 'group' || control === 'card';
    // A group's or a card's label is its own, and the item around it has it from a place nested in it.
    shows(chain, texts, !grouping);
    const own = grouping ? [...chain, place('group', null, texts, chain)] : chain;
    const offers = (e: string): boolean => n.events.includes(e);
    const label = n.accessibility.label;
    if (label !== null && label !== '') {
      if (offers('press')) pressables.push({ name: label, node: n, event: 'press', payload: {}, places: own });
      else if (offers('activate')) pressables.push({ name: label, node: n, event: 'activate', payload: {}, places: own });
      if (n.writable['value'] !== undefined) writables.push({ name: label, node: n, event: 'value', payload: {}, places: own });
    }
    const display = isObject(n.display) ? n.display : {};
    if (control === 'form') {
      if (typeof n.props['submitLabel'] === 'string' && offers('submit')) pressables.push({ name: n.props['submitLabel'], node: n, event: 'submit', payload: {}, places: own });
      if (typeof n.props['cancelLabel'] === 'string' && offers('cancel')) pressables.push({ name: n.props['cancelLabel'], node: n, event: 'cancel', payload: {}, places: own });
    }
    // A box of a diagram is pressed by its label, as the page lets a person press it; pressing the selected box again clears it.
    if (control === 'diagram' && Array.isArray(n.props['boxes']) && offers('select')) {
      for (const b of n.props['boxes']) if (isObject(b) && typeof b['label'] === 'string' && typeof b['id'] === 'string') pressables.push({ name: b['label'], node: n, event: 'select', payload: { id: b['id'] }, places: own });
    }
    if (control === 'tabs' && Array.isArray(display['tabs']) && offers('change')) {
      for (const t of display['tabs']) if (isObject(t) && typeof t['label'] === 'string' && typeof t['index'] === 'number') pressables.push({ name: t['label'], node: n, event: 'change', payload: { value: t['index'] }, places: own });
    }
    if (control === 'table') {
      const cellSlots = new Map((n.slots['cell'] ?? []).map((inst) => [inst.id, inst.nodes]));
      for (const r of Array.isArray(display['rows']) ? display['rows'] : []) {
        if (!isObject(r) || !Array.isArray(r['cells'])) continue;
        const values = r['cells'].map((c) => (isObject(c) && typeof c['slot'] !== 'string' ? cellText(c['value']) : ''));
        const shown = values.filter((v) => v !== '');
        shows(own, shown, false);
        const row = place('row', typeof r['id'] === 'string' ? clean(r['id'], MAX_TEXT) : null, shown, own);
        const at = [...own, row];
        if (typeof r['index'] === 'number' && offers('select')) {
          const cells = r['cells'].map((c) => cellText(isObject(c) ? c['value'] : undefined));
          const row = cells.join(' | ');
          pressables.push({ name: row, node: n, event: 'select', payload: { index: r['index'] }, places: at, row });
          // A row is also named by the text of one of its cells, as a person points at a row by its date, its name or what it is for.
          if (cells.length > 1) for (const c of new Set(cells)) if (c.trim() !== '') pressables.push({ name: c, node: n, event: 'select', payload: { index: r['index'] }, first: true, places: at, row });
        }
        for (const c of r['cells']) {
          if (!isObject(c) || typeof c['slot'] !== 'string') continue;
          for (const m of cellSlots.get(c['slot']) ?? []) visit(m, at);
        }
      }
    } else {
      // The items of a list that takes select are pressed as the page lets a person press one: anywhere but on a control inside it.
      const selects = control === 'list' && offers('select');
      for (const [slot, instances] of Object.entries(n.slots).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
        for (const [index, inst] of instances.entries()) {
          if (inst.nodes.length === 0) continue;
          const item = place('item', clean(inst.id, MAX_TEXT), [], own);
          const at = [...own, item];
          const first = pressables.length;
          for (const m of inst.nodes) visit(m, at);
          if (!selects || slot !== 'item') continue;
          // Named as a row is: by the texts it shows itself, joined, and by each of them; the page sends the item's position.
          // The label of a control inside it that is pressed is that control's: pressing it does not select the item.
          const theirs = new Set(pressables.slice(first).filter((t) => t.first !== true && t.node !== n).map((t) => t.name));
          const texts = places[item]!.own.filter((t) => t.trim() !== '' && !theirs.has(t));
          if (texts.length === 0) continue;
          const row = texts.join(' | ');
          const named: Target[] = [{ name: row, node: n, event: 'select', payload: { index }, places: at, row, item: true }];
          if (texts.length > 1) for (const t of new Set(texts)) named.push({ name: t, node: n, event: 'select', payload: { index }, first: true, places: at, row, item: true });
          pressables.splice(first, 0, ...named);
        }
      }
    }
    for (const c of n.children) visit(c, own);
  };
  for (const v of surface.views) if (v.root !== null) visit(v.root, []);
  return { places, pressables, writables };
}

/** Exact names first, then names as a person reads them, then without regard to case. */
export function byName<T extends { name: string }>(items: T[], name: string): T[] {
  const exact = items.filter((i) => i.name === name);
  if (exact.length > 0) return exact;
  const read = readable(name);
  const same = items.filter((i) => readable(i.name) === read);
  if (same.length > 0) return same;
  const lower = read.toLowerCase();
  return items.filter((i) => readable(i.name).toLowerCase() === lower);
}

/** Places by the texts that name them, in the three ways a text matches: whole, as a person reads it, without regard to case. */
class Lookup {
  readonly exact = new Map<string, Set<number>>();
  readonly read = new Map<string, Set<number>>();
  readonly lower = new Map<string, Set<number>>();

  add(text: string, i: number): void {
    const put = (m: Map<string, Set<number>>, k: string): void => {
      const s = m.get(k);
      if (s === undefined) m.set(k, new Set([i]));
      else s.add(i);
    };
    put(this.exact, text);
    const r = readable(text);
    put(this.read, r);
    put(this.lower, r.toLowerCase());
  }

  /** The places `text` names in the first way it names any. */
  find(text: string, r: string, l: string): Set<number> | undefined {
    return this.exact.get(text) ?? this.read.get(r) ?? this.lower.get(l);
  }
}

/** Finds the places a text names, as an act's `in` does. */
export class Places {
  readonly map: ScreenMap;
  private readonly own = new Lookup();
  private readonly keys = new Lookup();
  private readonly inherited = new Lookup();

  constructor(map: ScreenMap) {
    this.map = map;
    for (const [i, p] of map.places.entries()) {
      for (const t of p.own) this.own.add(t, i);
      for (const t of p.texts) this.inherited.add(t, i);
      if (p.key !== null) {
        // The screen prints a key of text in quotes: it names the place with them or without them.
        const bare = /^".*"$/s.test(p.key) ? p.key.slice(1, -1) : undefined;
        for (const k of bare === undefined ? [p.key] : [p.key, bare]) this.keys.add(k, i);
      }
    }
  }

  /**
   * The places a text names: those that show it themselves (whole, then as
   * a person reads it, then without regard to case), then those whose key it
   * is; only when none does, those that have it from a place nested in them.
   * In the order the screen prints them, outer before inner.
   */
  named(text: string): number[] {
    const r = readable(text);
    const l = r.toLowerCase();
    const found = this.own.find(text, r, l) ?? this.keys.find(text, r, l) ?? this.inherited.find(text, r, l);
    return found === undefined ? [] : [...found].sort((a, b) => a - b);
  }

  /**
   * The places that show `text` as a part of one of their own texts,
   * compared as a person reads them and without regard to case, each with
   * the first such text in the form a person reads it, in the order the
   * screen prints them; none when `text` is shorter than `MIN_PART`
   * characters as a person reads it. It is compared as plain text, so no
   * character of it means anything more.
   */
  partly(text: string): { place: number; text: string }[] {
    const part = readable(text).toLowerCase();
    if ([...part].length < MIN_PART) return [];
    const out: { place: number; text: string }[] = [];
    for (const [i, p] of this.map.places.entries()) {
      for (const t of p.own) {
        const r = readable(t);
        if (r.toLowerCase().includes(part)) {
          out.push({ place: i, text: r });
          break;
        }
      }
    }
    return out;
  }

  /** Whether one of these places sits inside another of them. */
  nested(list: number[]): boolean {
    const set = new Set(list);
    for (const i of list) for (let p = this.map.places[i]!.parent; p >= 0; p = this.map.places[p]!.parent) if (set.has(p)) return true;
    return false;
  }

  /**
   * The places a text names as an act's `in` takes it. When it names
   * several that do not sit one inside another and exactly one of them
   * `holds` what the act looks for, that one; when some sit inside others,
   * all of them, since the text does not say which is meant.
   */
  resolve(text: string, holds?: (place: number) => boolean): number[] {
    const found = this.named(text);
    if (found.length <= 1 || holds === undefined || this.nested(found)) return found;
    const holding = found.filter(holds);
    return holding.length === 1 ? holding : found;
  }

  /**
   * A text that names this place and no other as `resolve` takes it, in the
   * form a person reads it (a text at most `MAX_OFFERED` characters, a key
   * at most `MAX_OFFERED_KEY`): the first of its texts that does, or its
   * key; undefined when none does.
   */
  nameFor(i: number, holds?: (place: number) => boolean): string | undefined {
    const key = this.keyOf(i);
    for (const t of this.textsFor(i)) {
      // Given as a person reads it, and only when that form names this place alone too.
      const r = readable(t);
      if (r === '' || r.length > (t === key ? MAX_OFFERED_KEY : MAX_OFFERED)) continue;
      const n = this.resolve(r, holds);
      if (n.length === 1 && n[0] === i) return r;
    }
    return undefined;
  }

  /** The key of a place as it names it: without the quotes the screen prints a key of text in. */
  private keyOf(i: number): string | undefined {
    const k = this.map.places[i]!.key;
    return k === null ? undefined : /^".*"$/s.test(k) ? k.slice(1, -1) : k;
  }

  /** Whether one of these places (of the first `MAX_NAMES_LOOKED`) shows a text of its own too long to offer. */
  longTexts(list: number[]): boolean {
    return list.slice(0, MAX_NAMES_LOOKED).some((i) => this.map.places[i]!.own.some((t) => readable(t).length > MAX_OFFERED));
  }

  /** The texts that may name a place: those it shows itself, its key, then those it has from places nested in it. */
  textsFor(i: number): string[] {
    const p = this.map.places[i]!;
    // A key the screen prints in quotes is given without them.
    const key = this.keyOf(i);
    return [...new Set([...p.own, ...(key === undefined ? [] : [key]), ...p.texts])];
  }

  /** Up to `max` different texts, each naming one of these places alone, looking at the first `MAX_NAMES_LOOKED` of them. */
  namesFor(list: number[], max: number): string[] {
    const out: string[] = [];
    for (const i of list.slice(0, MAX_NAMES_LOOKED)) {
      const t = this.nameFor(i);
      if (t !== undefined && !out.includes(t)) out.push(t);
      if (out.length >= max) break;
    }
    return out;
  }

  /**
   * The order `nth` counts controls in inside place `p`: those at its own
   * level first (not inside an item or a row nested in it), then those
   * deeper, each in the order the screen prints them.
   */
  ordered(targets: Target[], p: number): Target[] {
    const own: Target[] = [];
    const deeper: Target[] = [];
    for (const t of targets) {
      const at = t.places.indexOf(p);
      const below = at >= 0 && t.places.slice(at + 1).some((q) => this.map.places[q]!.kind !== 'group');
      (below ? deeper : own).push(t);
    }
    return [...own, ...deeper];
  }
}
