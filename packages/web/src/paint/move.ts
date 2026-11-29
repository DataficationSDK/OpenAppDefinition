/**
 * Moving items between places, such as cards between the lists of a board.
 * The host carries out the whole gesture and calls back once at its end, on
 * the place that takes the item; the app answers whether the item moved.
 *
 * A control that takes part names its box as a place (`Moves.place`) and,
 * each time it draws, its items as movable: each with a key that names the
 * item wherever it is drawn (its element may be replaced, the key stays),
 * its own name for a screen reader, and the places it may go to with their
 * labels. An item is known by its place and its key together, so two places
 * may each hold an item of the same key and neither is taken for the other.
 * Two ways lead to the same call back:
 *
 * - dragging (`drag.ts`): with a mouse or a pen from anywhere on the item,
 *   by touch from its Move control;
 * - the Move control's menu (`move-menu.ts`), which names the other places
 *   ("Move to Done"), so that a single press does what a drag does.
 *
 * Until the app answers, the item is shown on its way in the place it was
 * sent to: a quiet copy stands there, and the item's own element is hidden
 * from sight where it was (it keeps the focus and stays what assistive
 * technology reads). When the painter draws the item in its new place the
 * copy gives way to it at once; when the app refuses, the item comes back.
 * Everything is held by key, never by element, so redrawing at any moment,
 * during a drag or while a menu is open, is safe.
 */
import { elements, setAttr } from '../dom.ts';
import { dragging } from './drag.ts';
import type { Drag } from './drag.ts';
import { moveMenus } from './move-menu.ts';
import type { Menus } from './move-menu.ts';
import { glide, lift, liftedCopy } from './lift.ts';

/** A place an item may go to, with the label the menu reads ("Move to" and the label). */
export interface MoveTarget {
  /** The place's key, as given to `Moves.place`. */
  readonly place: string;
  readonly label: string;
}

/** One item of a place that can be moved, as the place draws it now. */
export interface MovableItem {
  /** Names the item in every place it is drawn in. */
  readonly key: string;
  /** The item's element as drawn now. */
  readonly element: HTMLElement;
  /** The item's name for a screen reader, or the empty string when it has none (its position is read then). */
  readonly name: string;
  /** Its position in its place, counting from 1, as read when it has no name. Default: its place among the items given. */
  readonly position?: number;
  /** The places the item may go to. The place it is in and places that are not registered are left out. */
  readonly to: readonly MoveTarget[];
}

/** What a place is, as it draws now. Given again on every draw. */
export interface PlaceState {
  /** The place's box: an item let go on it is sent here, and it is marked while an item may be let go on it. */
  readonly element: HTMLElement;
  /** The items drawn in the place now, in their order. */
  readonly items: readonly MovableItem[];
  /**
   * The element the place's items are drawn in, where an item on its way is
   * shown. Default: the parent of the first item, or `element` when there is none.
   */
  readonly container?: HTMLElement | null;
  /** The area a pointer lets go in and the element marked, when larger than `element` (such as the card around a list). Default `element`. */
  readonly region?: HTMLElement | null;
  /**
   * Called once on the place an item is moved to, when the person moved the
   * item `item` (a key of the place `from`) here. Resolves true when the app
   * moved it, false (or rejects) when it refused; showing the reason is the
   * caller's. A place without it takes no items.
   */
  readonly take?: ((from: string, item: string) => Promise<boolean>) | null;
}

export interface Place {
  /** Tells what the place draws now. Call it at the end of every draw, after the items' elements are in place. */
  set(state: PlaceState): void;
  /** The place is no longer drawn: its items lose their Move controls and it stops being a target. */
  dispose(): void;
}

export interface Moves {
  /** The place with this key, made on first use. Keys name places among every place of these moves. */
  place(key: string): Place;
  /** Whether a drag is under way. */
  readonly dragging: boolean;
  dispose(): void;
}

export interface MovesOptions {
  /** Whether the person asks for less motion. Default: the `prefers-reduced-motion` media query. */
  reducedMotion?: () => boolean;
}

/** The words the host says about moving, in its own voice. */
export const MOVE_WORDS = Object.freeze({
  /** The Move control's name: "Move" and the item's name. */
  control: (name: string): string => `Move ${name}`,
  /** An item without a name of its own, by its position in its place, counting from 1. */
  unnamed: (position: number): string => `item ${position}`,
  /** One entry of the menu. */
  entry: (label: string): string => `Move to ${label}`,
  /** Said politely once a move made with the menu is done. A refusal is shown and said by the caller, as any refused act is. */
  moved: (label: string): string => `Moved to ${label}.`,
});

/** How long an answered move waits for the painter to draw the item in its new place before what is drawn is taken as it is. */
const ARRIVAL_WAIT_MS = 2000;

/** A place as the moves keep it. */
export interface PlaceEntry {
  readonly key: string;
  element: HTMLElement | null;
  region: HTMLElement | null;
  container: HTMLElement | null;
  items: Map<string, ItemEntry>;
  take: ((from: string, item: string) => Promise<boolean>) | null;
  disposed: boolean;
}

/** An item as the moves keep it: the latest of what its place said about it. */
export interface ItemEntry {
  readonly key: string;
  readonly place: PlaceEntry;
  readonly element: HTMLElement;
  readonly name: string;
  /** Its position in its place, counting from 1. */
  readonly position: number;
  readonly to: readonly MoveTarget[];
}

/** A move sent and not yet over. */
interface Pending {
  readonly key: string;
  readonly from: PlaceEntry;
  readonly to: PlaceEntry;
  readonly label: string;
  readonly name: string;
  readonly how: 'drag' | 'menu';
  /** Where the copy on its way stands among the items of `to`. */
  readonly index: number;
  /**
   * Whether `to` already held an item of the same key when the move was sent.
   * Its arrival is then known by its leaving `from`, since that key showing in
   * `to` says nothing.
   */
  readonly taken: boolean;
  copy: HTMLElement | null;
  /** The element the copy was made from, where the item is hidden from sight while it is on its way. */
  away: HTMLElement | null;
  answer: 'done' | 'refused' | null;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Whether the focus was moved to the item's control in its new place. */
  focused: boolean;
}

/** What the drag and the menu share. */
export interface Board {
  readonly doc: Document;
  readonly win: Window | null;
  /** The document or shadow root everything is drawn in. */
  readonly root: Document | ShadowRoot;
  /** The `.oad-root` element the moves live in (or the layer, outside a host root). */
  readonly rootElement: HTMLElement;
  reduced(): boolean;
  /** The item an element belongs to, when it is (inside) a movable item. */
  itemOf(el: Element | null): ItemEntry | undefined;
  /** The latest entry of an item in a place. */
  item(place: PlaceEntry, key: string): ItemEntry | undefined;
  /** The places an item may go to now, in the order of the page, with their labels. */
  targets(item: ItemEntry): { place: PlaceEntry; label: string }[];
  /** Whether a move of this item is on its way: from its place, or into it. */
  busy(item: ItemEntry): boolean;
  /** Sends a move; returns the copy shown on its way, or null when nothing was sent. */
  send(item: ItemEntry, to: PlaceEntry, how: 'drag' | 'menu', at?: { x: number; y: number }): HTMLElement | null;
  /** Brings the marks of the item with this key in this place up to date, and of the item a move of it is on its way to. */
  mark(place: PlaceEntry, key: string): void;
  /** The element focus is on, through shadow roots. */
  active(): Element | null;
  /** A raised copy starts to glide onto this copy of an item on its way. */
  landing(onWay: HTMLElement, raised: HTMLElement): void;
  /** A raised copy has landed on this copy of an item on its way: what stood in for it, once the item arrived, shows again. */
  landed(onWay: HTMLElement): void;
  /** The drag under way, if any. */
  readonly drag: Drag;
  readonly menus: Menus;
}

const shared = new WeakMap<HTMLElement, Moves>();

/** The moves of a layer, shared by every control drawn in it: one drag and one menu at a time. */
export function movesOf(layer: HTMLElement, options: MovesOptions = {}): Moves {
  let m = shared.get(layer);
  if (m === undefined) {
    m = createMoves(layer, options);
    shared.set(layer, m);
  }
  return m;
}

/**
 * Moves among the places drawn in `layer`'s host root. `layer` is where the
 * live region that says what was moved is kept (the painter's overlay layer
 * of the surface); it is added when the first place is set.
 */
export function createMoves(layer: HTMLElement, options: MovesOptions = {}): Moves {
  const doc = layer.ownerDocument;
  const win = doc.defaultView;
  const rootNode = layer.getRootNode();
  const root = (rootNode as ShadowRoot).host !== undefined ? (rootNode as ShadowRoot) : doc;
  const rootElement = (layer.closest('.oad-root') as HTMLElement | null) ?? layer;
  const places = new Map<string, PlaceEntry>();
  const owners = new WeakMap<HTMLElement, { place: PlaceEntry; key: string }>();
  /** The item drawn where it went while the raised copy still glides onto the copy that stood there: hidden until the glide is over. */
  const standIns = new WeakMap<HTMLElement, HTMLElement>();
  /** The raised copy gliding onto a copy on its way, while it glides. */
  const raisedOn = new WeakMap<HTMLElement, HTMLElement>();
  const pending = new Map<string, Pending>();
  const handles = new Map<string, Place>();
  let live: HTMLElement | null = null;
  let disposed = false;
  let checkQueued = false;

  const reduced =
    options.reducedMotion ??
    ((): boolean => {
      try {
        return win?.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
      } catch {
        return false;
      }
    });

  const say = (words: string): void => {
    if (live === null) return;
    const region = live;
    // Emptied first, so that the same words said twice are announced twice.
    region.textContent = '';
    setTimeout(() => {
      if (!disposed) region.textContent = words;
    }, 50);
  };

  const active = (): Element | null => {
    let a: Element | null = root.activeElement ?? doc.activeElement;
    while (a !== null && a.shadowRoot !== null && a.shadowRoot.activeElement !== null) a = a.shadowRoot.activeElement;
    return a;
  };

  const usable = (p: PlaceEntry): boolean => !p.disposed && p.element !== null && p.element.isConnected;
  /** Names an item by its place and its key together. */
  const held = (place: PlaceEntry, key: string): string => JSON.stringify([place.key, key]);
  /** The move of an item of this key on its way into this place, once that key may stand for it there. */
  const incoming = (place: PlaceEntry, key: string): Pending | undefined => {
    for (const m of pending.values()) if (m.to === place && m.key === key && !m.taken) return m;
    return undefined;
  };
  /** Whether the place a move went to draws the item now. */
  const landed = (m: Pending): boolean => !m.taken && m.to.items.has(m.key);
  const current = (m: Pending): boolean => pending.get(held(m.from, m.key)) === m;

  const board: Board = {
    doc,
    win,
    root,
    rootElement,
    reduced,
    itemOf(el) {
      const host = el?.closest('[data-oad-movable]') as HTMLElement | null | undefined;
      if (host === null || host === undefined) return undefined;
      const owner = owners.get(host);
      if (owner === undefined) return undefined;
      const entry = owner.place.items.get(owner.key);
      return entry !== undefined && entry.element === host ? entry : undefined;
    },
    item: (place, key) => place.items.get(key),
    targets(item) {
      const out: { place: PlaceEntry; label: string; el: HTMLElement }[] = [];
      for (const t of item.to) {
        const p = places.get(t.place);
        if (p === undefined || p === item.place || p.take === null || !usable(p) || out.some((o) => o.place === p)) continue;
        out.push({ place: p, label: t.label, el: p.element as HTMLElement });
      }
      // In the order of the page, whatever order the item names them in.
      out.sort((a, b) => (a.el === b.el ? 0 : a.el.compareDocumentPosition(b.el) & 4 ? -1 : 1));
      return out.map(({ place, label }) => ({ place, label }));
    },
    busy: (item) => pending.has(held(item.place, item.key)) || incoming(item.place, item.key) !== undefined,
    send,
    mark,
    active,
    landing(onWay, raised) {
      raisedOn.set(onWay, raised);
    },
    landed(onWay) {
      raisedOn.delete(onWay);
      const el = standIns.get(onWay);
      if (el === undefined) return;
      standIns.delete(onWay);
      setAttr(el, 'data-oad-gliding', false);
    },
    drag: undefined as unknown as Drag,
    menus: undefined as unknown as Menus,
  };
  const drag = dragging(board);
  const menus = moveMenus(board);
  (board as { drag: Drag }).drag = drag;
  (board as { menus: Menus }).menus = menus;

  function mark(place: PlaceEntry, key: string): void {
    markIn(place, key);
    const own = pending.get(held(place, key));
    if (own !== undefined) markIn(own.to, key);
  }

  /** Brings the marks of the item with this key in this place up to date, and of nothing else. */
  function markIn(place: PlaceEntry, key: string): void {
    const entry = place.items.get(key);
    if (entry === undefined) return;
    const el = entry.element;
    const a = drag.active;
    const away = pending.get(held(place, key));
    const into = incoming(place, key);
    setAttr(el, 'data-oad-lifted', a !== null && a.key === key && a.from === place);
    setAttr(el, 'data-oad-away', away !== undefined && away.answer !== 'refused' && away.away === el);
    setAttr(el, 'data-oad-moving', into !== undefined && into.answer === null);
    setAttr(el, 'aria-busy', away?.answer === null || into?.answer === null ? 'true' : null);
    menus.state(entry);
  }

  /** Where the items of a place are drawn. */
  function containerOf(p: PlaceEntry): HTMLElement | null {
    if (p.container !== null && p.container.isConnected) return p.container;
    const first = p.items.values().next().value as ItemEntry | undefined;
    return first?.element.parentElement ?? p.element;
  }

  /** Puts the copy of a move on its way among the items of its place, at its index. */
  function standCopy(m: Pending): void {
    const copy = m.copy;
    const box = containerOf(m.to);
    if (copy === null || box === null) return;
    const others = [...m.to.items.values()].map((e) => e.element).filter((el) => el.parentElement === box);
    const before = others[m.index] ?? null;
    if (copy.parentElement !== box || copy.nextElementSibling !== before) box.insertBefore(copy, before);
    setAttr(box, 'data-oad-landing', true);
  }

  function dropCopy(m: Pending): void {
    const copy = m.copy;
    m.copy = null;
    if (copy === null) return;
    const box = copy.parentElement;
    copy.remove();
    if (box !== null && box.querySelector(':scope > .oad-move-on-way') === null) setAttr(box, 'data-oad-landing', false);
  }

  function send(item: ItemEntry, to: PlaceEntry, how: 'drag' | 'menu', at?: { x: number; y: number }): HTMLElement | null {
    const take = to.take;
    if (disposed || board.busy(item) || take === null || !usable(to) || to === item.place) return null;
    const target = board.targets(item).find((t) => t.place === to);
    if (target === undefined) return null;
    // Where it stands on its way: under the pointer for a drag, first for the menu.
    let index = 0;
    if (at !== undefined) {
      const box = containerOf(to);
      const els = [...to.items.values()].map((e) => e.element).filter((el) => el.parentElement === box);
      index = els.length;
      for (let i = 0; i < els.length; i++) {
        const r = (els[i] as HTMLElement).getBoundingClientRect();
        if (at.y < r.top + r.height / 2) {
          index = i;
          break;
        }
      }
    }
    const copy = liftedCopy(item.element);
    copy.classList.add('oad-move-on-way');
    const m: Pending = { key: item.key, from: item.place, to, label: target.label, name: item.name === '' ? MOVE_WORDS.unnamed(item.position) : item.name, how, index, taken: to.items.has(item.key), copy, away: item.element, answer: null, timer: undefined, focused: false };
    pending.set(held(item.place, item.key), m);
    standCopy(m);
    mark(item.place, item.key);
    let answer: Promise<boolean>;
    try {
      answer = Promise.resolve(take(item.place.key, item.key));
    } catch {
      answer = Promise.resolve(false);
    }
    answer.then(
      (ok) => settle(m, ok === true ? 'done' : 'refused'),
      () => settle(m, 'refused'),
    );
    return copy;
  }

  function settle(m: Pending, answer: 'done' | 'refused'): void {
    if (!current(m)) return;
    m.answer = answer;
    if (answer === 'refused') {
      finish(m);
      return;
    }
    // Done: the copy stays until the painter draws the item where it went, so that it never jumps back first.
    if (landed(m) || !m.from.items.has(m.key) || m.copy === null) {
      finish(m);
      return;
    }
    // The app has answered: the copy stops looking on its way and stands as the item until the painter draws it there.
    setAttr(m.copy, 'data-oad-done', true);
    mark(m.from, m.key);
    m.timer = setTimeout(() => finish(m), ARRIVAL_WAIT_MS);
  }

  /** Whether the focus may be taken to the item in its new place: it is where the move left it, or nowhere. */
  function focusFree(m: Pending): boolean {
    const a = active();
    return a === null || a === doc.body || !a.isConnected || (m.away !== null && m.away.contains(a)) || (m.copy !== null && m.copy.contains(a));
  }

  function arrived(m: Pending): void {
    const there = landed(m) ? m.to.items.get(m.key) : undefined;
    if (there === undefined) return;
    const copy = m.copy;
    // The item arrived while the raised copy still glides onto its copy: the item waits unseen for the glide, so that it is never seen twice.
    if (copy !== null && copy.hasAttribute('data-oad-gliding')) {
      standIns.set(copy, there.element);
      setAttr(there.element, 'data-oad-gliding', true);
    }
    dropCopy(m);
    if (m.how === 'menu' && !m.focused && focusFree(m)) {
      m.focused = true;
      menus.focusControl(there);
    }
  }

  function finish(m: Pending): void {
    if (!current(m)) return;
    if (m.timer !== undefined) clearTimeout(m.timer);
    pending.delete(held(m.from, m.key));
    // A refusal while the raised copy still glides in: that copy is the one seen, and the item comes back from where it is.
    const raised = m.answer === 'refused' && m.copy !== null ? raisedOn.get(m.copy) : undefined;
    const from = (raised ?? m.copy)?.getBoundingClientRect() ?? null;
    raised?.remove();
    const back = m.from.items.get(m.key);
    if (m.answer === 'done') {
      arrived(m);
      dropCopy(m);
      markIn(m.from, m.key);
      markIn(m.to, m.key);
      if (m.how === 'menu') say(MOVE_WORDS.moved(m.label));
      return;
    }
    dropCopy(m);
    markIn(m.from, m.key);
    markIn(m.to, m.key);
    // Refused: the item comes back where it came from, gliding there from where it stood on its way.
    if (back !== undefined && from !== null && !reduced()) glideBack(back.element, from);
  }

  /** Shows the item coming back from `from` (a rectangle in the window) to where it is drawn. */
  function glideBack(el: HTMLElement, from: DOMRect): void {
    const copy = liftedCopy(el);
    copy.classList.add('oad-move-lift');
    const to = el.getBoundingClientRect();
    if (!lift(copy, el, from)) return;
    setAttr(el, 'data-oad-gliding', true);
    glide(copy, from, to, () => {
      copy.remove();
      setAttr(el, 'data-oad-gliding', false);
    });
  }

  /** After every draw: the drag, the menu and the moves on their way look at what is drawn now. */
  function check(): void {
    checkQueued = false;
    if (disposed) return;
    for (const m of [...pending.values()]) {
      if (m.from.disposed && m.to.disposed) {
        pending.delete(held(m.from, m.key));
        dropCopy(m);
        continue;
      }
      if (landed(m)) {
        arrived(m);
        if (m.answer === 'done') finish(m);
      } else if (!m.from.items.has(m.key)) {
        // Gone from where it was, and not drawn where it went (or not told apart there from an item of the same key): the copy goes, and what is drawn is the truth.
        dropCopy(m);
        if (m.answer !== null) finish(m);
      } else if (m.answer === 'done') {
        // Answered, and drawn again where it was: the app kept it there.
        finish(m);
      } else {
        // The item's element may have been replaced where it was.
        const now = m.from.items.get(m.key);
        if (now !== undefined) m.away = now.element;
        standCopy(m);
      }
      markIn(m.from, m.key);
      markIn(m.to, m.key);
    }
    drag.redrawn();
    menus.redrawn();
    menus.align();
  }

  function queueCheck(): void {
    if (checkQueued) return;
    checkQueued = true;
    queueMicrotask(check);
  }

  function makePlace(key: string): Place {
    const entry: PlaceEntry = { key, element: null, region: null, container: null, items: new Map(), take: null, disposed: false };
    places.set(key, entry);
    return {
      set(state) {
        if (disposed || entry.disposed) return;
        if (live === null) {
          live = elements(doc).h('div', { class: 'oad-visually-hidden oad-move-live', attrs: { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' } });
          layer.append(live);
        }
        const oldRegion = entry.region ?? entry.element;
        if (entry.element !== null && entry.element !== state.element) setAttr(entry.element, 'data-oad-place', false);
        entry.element = state.element;
        entry.region = state.region ?? null;
        entry.container = state.container ?? null;
        entry.take = typeof state.take === 'function' ? state.take : null;
        setAttr(state.element, 'data-oad-place', true);
        if (oldRegion !== null && oldRegion !== (entry.region ?? entry.element)) setAttr(oldRegion, 'data-oad-target', false);
        const before = entry.items;
        const next = new Map<string, ItemEntry>();
        const list = Array.isArray(state.items) ? state.items : [];
        for (const it of list) {
          if (it === null || typeof it !== 'object' || typeof it.key !== 'string' || it.element === null || typeof it.element !== 'object' || it.element.nodeType !== 1 || next.has(it.key)) continue;
          const to = Array.isArray(it.to) ? it.to.filter((t: MoveTarget) => t !== null && typeof t === 'object' && typeof t.place === 'string' && typeof t.label === 'string' && t.place !== key) : [];
          const position = typeof it.position === 'number' && Number.isInteger(it.position) && it.position >= 1 ? it.position : next.size + 1;
          const item: ItemEntry = { key: it.key, place: entry, element: it.element, name: typeof it.name === 'string' ? it.name.trim().slice(0, 200) : '', position, to };
          next.set(it.key, item);
          owners.set(it.element, { place: entry, key: it.key });
          setAttr(it.element, 'data-oad-movable', true);
          menus.attach(item);
        }
        entry.items = next;
        for (const [k, old] of before) {
          const now = next.get(k);
          if (now !== undefined && now.element === old.element) continue;
          // An element that no longer stands for this item here loses what the moves put on it.
          if ([...next.values()].some((e) => e.element === old.element)) continue;
          release(old.element);
        }
        for (const k of next.keys()) markIn(entry, k);
        menus.toAlign(entry);
        queueCheck();
      },
      dispose() {
        if (entry.disposed) return;
        entry.disposed = true;
        places.delete(key);
        handles.delete(key);
        for (const it of entry.items.values()) release(it.element);
        if (entry.element !== null) setAttr(entry.element, 'data-oad-place', false);
        const region = entry.region ?? entry.element;
        if (region !== null) setAttr(region, 'data-oad-target', false);
        entry.items = new Map();
        queueCheck();
        // The moves of a layer with no place left end with the draw, so that nothing of them outlives the surface.
        if (places.size === 0) queueMicrotask(() => {
          if (places.size === 0) moves.dispose();
        });
      },
    };
  }

  function release(el: HTMLElement): void {
    menus.detach(el);
    owners.delete(el);
    for (const a of ['data-oad-movable', 'data-oad-lifted', 'data-oad-away', 'data-oad-moving', 'aria-busy']) setAttr(el, a, false);
  }

  const moves: Moves = {
    place(key) {
      const k = String(key);
      let h = handles.get(k);
      if (h === undefined) {
        h = makePlace(k);
        handles.set(k, h);
      }
      return h;
    },
    get dragging() {
      return drag.active !== null;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      drag.dispose();
      menus.dispose();
      for (const m of pending.values()) {
        if (m.timer !== undefined) clearTimeout(m.timer);
        dropCopy(m);
      }
      pending.clear();
      for (const p of places.values()) for (const it of p.items.values()) release(it.element);
      places.clear();
      handles.clear();
      live?.remove();
      live = null;
      shared.delete(layer);
    },
  };
  return moves;
}
