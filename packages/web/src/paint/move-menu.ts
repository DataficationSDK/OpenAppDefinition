/**
 * The Move control of a movable item and the menu it opens: a single press,
 * without dragging, does what a drag does (WCAG 2.2, success criterion
 * 2.5.7).
 *
 * - One small button at the trailing end of the item's first line (its
 *   middle on that line's middle, measured after each draw), with a grip mark. It is the grip to drag by (by mouse, pen and touch), and a
 *   press and release on it without moving opens the menu. Where the pointer
 *   can hover it shows while the item is hovered or holds the focus;
 *   elsewhere it always shows; assistive technology always finds it. Its
 *   name says which item it moves.
 * - The menu names every other place the item may go to ("Move to Done"),
 *   in the order of the page. In a place that takes an item at a position
 *   (`reorder`) it starts with "Move up", "Move down", "Move to top" and
 *   "Move to bottom", each where it would move the item and the last two
 *   only where they do more than the first two; an item sent to
 *   another such place takes the first position there. With the focus on
 *   the control, Alt with the up or the down arrow moves the item one place
 *   without opening the menu, as the rearrangeable list of the ARIA
 *   Authoring Practices does. After a move the focus is on the item's
 *   control where it went, so the same key goes on.
 * - The menu follows the menu button pattern: it opens
 *   by click, tap, Enter, Space or the down arrow (the up arrow opens it at
 *   its last entry); the arrow keys, Home and End move among its entries;
 *   Escape closes it and gives the focus back to the control; Tab closes it
 *   and moves on from the control; a press outside closes it. One menu is
 *   open at a time.
 * - It is never cut off: it is a fixed box, which the boxes inside the
 *   app's region that clip or scroll do not cut, and it opens below the
 *   control at its trailing edge, above it when there is no room below, and
 *   where neither fits it takes the larger room and scrolls inside. The room
 *   is what the window shows of the app's region: like everything the app
 *   draws, the menu stays inside that region. Right to left it is mirrored.
 */
import { elements, setAttr, uniqueId } from '../dom.ts';
import { directionOf, hostWords, ordered } from '../text-order.ts';
import { iconElement } from '../controls/icons.ts';
import { framed } from './drag.ts';
import type { Board, ItemEntry, PlaceEntry } from './move.ts';
import { MOVE_WORDS } from './move.ts';

export interface Menus {
  /** Gives an item its Move control, or brings it up to date. */
  attach(item: ItemEntry): void;
  /** Takes the control off an element. A menu open there is settled after the draw (`redrawn`). */
  detach(el: HTMLElement): void;
  /** Brings the control up to date with the item's moves. */
  state(item: ItemEntry): void;
  /** The Move control of an item's element. */
  controlOf(el: HTMLElement): HTMLButtonElement | null;
  /** Moves the focus to an item's Move control. */
  focusControl(item: ItemEntry): void;
  /** Closes the open menu; with `focusBack`, the focus goes to its control. */
  close(focusBack: boolean): void;
  /** Called after every draw. */
  redrawn(): void;
  /** Asks for the controls of a place to be set by the first line of their items, at the next `align`. */
  toAlign(place: PlaceEntry): void;
  /** Sets each control asked for by the middle of its item's first line: every rectangle is read first, then every control is set. */
  align(): void;
  dispose(): void;
}

/** Space kept between the menu and its control, and between the menu and the window's edges, in CSS pixels. */
const GAP = 4;
const MARGIN = 8;

interface Open {
  readonly key: string;
  readonly place: PlaceEntry;
  element: HTMLElement;
  control: HTMLButtonElement;
  readonly menu: HTMLElement;
  /** What the entries say, to tell whether they must be made again. */
  sig: string;
  frame: number | null;
  /** The entry that last held the focus, to give it back when a redraw took the focus away with the item's old element. */
  focused: number;
}

export function moveMenus(board: Board): Menus {
  const { doc, win, root } = board;
  const e = elements(doc);
  const controls = new WeakMap<HTMLElement, HTMLButtonElement>();
  const aligning = new Set<PlaceEntry>();
  let open: Open | null = null;

  /**
   * Where the control stands on its item, from the top of the item's padding
   * box: its middle on the middle of the item's first line of text, whatever
   * that line is (a heading, a short line in a tall item). Null when the item
   * shows no text, and the style's own place is kept.
   */
  const controlTop = (item: HTMLElement, control: HTMLButtonElement): number | null => {
    const walker = doc.createTreeWalker(item, 4 /* NodeFilter.SHOW_TEXT */);
    const range = doc.createRange();
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      if ((n.nodeValue ?? '').trim() === '') continue;
      const parent = n.parentElement;
      if (parent === null || control.contains(parent) || parent.closest('.oad-move-menu') !== null) continue;
      range.selectNodeContents(n);
      const first = Array.from(range.getClientRects()).find((r) => r.height > 0);
      if (first === undefined) continue;
      const box = item.getBoundingClientRect();
      const size = control.offsetHeight || 28;
      return Math.max(2, Math.round(first.top + first.height / 2 - box.top - item.clientTop - size / 2));
    }
    return null;
  };

  const nameOf = (item: ItemEntry): string => item.name || MOVE_WORDS.unnamed(item.position);

  /** The entries that put an item elsewhere in its own place, where they would move it: the words and the position, among the place's items without it. */
  const orderOf = (item: ItemEntry): { word: string; kind: string; index: number }[] => {
    const at = board.standing(item);
    if (at === null) return [];
    const last = at.of - 1;
    const out: { word: string; kind: string; index: number }[] = [];
    if (at.index > 0) out.push({ word: MOVE_WORDS.up, kind: 'up', index: at.index - 1 });
    if (at.index < last) out.push({ word: MOVE_WORDS.down, kind: 'down', index: at.index + 1 });
    // "Move to top" and "Move to bottom" only where they do more than the entry beside them: for the second item the top is one place up, and for the one before the last the bottom is one place down.
    if (at.index > 1) out.push({ word: MOVE_WORDS.top, kind: 'top', index: 0 });
    if (at.index < last - 1) out.push({ word: MOVE_WORDS.bottom, kind: 'bottom', index: last });
    return out;
  };

  const makeControl = (): HTMLButtonElement => {
    const c = e.h('button', { class: 'oad-move-control', attrs: { type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'data-action': 'move' } });
    const icon = iconElement(e, 'grip', undefined, true);
    if (icon !== null) c.append(icon);
    c.addEventListener('click', () => {
      const item = board.itemOf(c);
      if (item === undefined) return;
      if (open !== null && open.control === c) {
        close(true);
        return;
      }
      show(item, 'first');
    });
    c.addEventListener('keydown', (ev) => {
      if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
      const item = board.itemOf(c);
      if (item === undefined) return;
      const at = ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey ? board.standing(item) : null;
      ev.preventDefault();
      ev.stopPropagation();
      if (at === null) {
        show(item, ev.key === 'ArrowDown' ? 'first' : 'last');
        return;
      }
      // Alt and an arrow: one place up or down in its own place, without the menu. At either end, and while on its way, nothing moves.
      const index = ev.key === 'ArrowDown' ? at.index + 1 : at.index - 1;
      if (index < 0 || index >= at.of || board.busy(item) || board.drag.active !== null) return;
      close(false);
      board.send(item, item.place, 'menu', { index });
    });
    return c;
  };

  const entriesOf = (menu: HTMLElement): HTMLButtonElement[] => Array.from(menu.querySelectorAll<HTMLButtonElement>(':scope > .oad-move-entry'));

  const fill = (o: Open, item: ItemEntry): void => {
    const order = orderOf(item);
    const targets = board.targets(item);
    const sig = JSON.stringify([order.map((x) => [x.kind, x.index]), targets.map((t) => [t.place.key, t.label])]);
    if (sig === o.sig) return;
    const was = entriesOf(o.menu).indexOf(board.active() as HTMLButtonElement);
    o.sig = sig;
    o.menu.replaceChildren(
      ...order.map((x) => {
        const b = e.h('button', { class: 'oad-move-entry', attrs: { type: 'button', role: 'menuitem', tabindex: -1, 'data-order': x.kind } }, hostWords(e, x.word));
        b.addEventListener('click', () => choose(o, o.place, x.index));
        return b;
      }),
      // A thin rule between the entries that order the place and those that name other places.
      ...(order.length > 0 && targets.length > 0 ? [e.h('div', { class: 'oad-move-rule', attrs: { role: 'separator' } })] : []),
      ...targets.map((t) => {
        const b = e.h('button', { class: 'oad-move-entry', attrs: { type: 'button', role: 'menuitem', tabindex: -1, 'data-place': t.place.key } }, hostWords(e, 'Move to ', ordered(e, t.label)));
        b.addEventListener('click', () => choose(o, t.place));
        return b;
      }),
    );
    if (was >= 0) entriesOf(o.menu)[Math.min(was, order.length + targets.length - 1)]?.focus();
  };

  const show = (item: ItemEntry, at: 'first' | 'last'): void => {
    if (board.busy(item) || board.drag.active !== null) return;
    const control = controls.get(item.element);
    if (control === undefined || (board.targets(item).length === 0 && board.standing(item) === null)) return;
    close(false);
    const menu = e.h('div', { class: 'oad-move-menu', attrs: { id: uniqueId('oad-move-menu'), role: 'menu', 'aria-label': MOVE_WORDS.control(nameOf(item)), hidden: true } });
    menu.addEventListener('keydown', onMenuKey);
    menu.addEventListener('focusout', onFocusOut);
    const o: Open = { key: item.key, place: item.place, element: item.element, control, menu, sig: '', frame: null, focused: -1 };
    menu.addEventListener('focusin', (ev) => {
      o.focused = entriesOf(menu).indexOf(ev.target as HTMLButtonElement);
    });
    open = o;
    fill(o, item);
    item.element.append(menu);
    raise(o);
    setAttr(control, 'aria-expanded', 'true');
    setAttr(control, 'aria-controls', menu.id);
    root.addEventListener('pointerdown', onOutside, true);
    win?.addEventListener('blur', onBlur);
    win?.addEventListener('resize', onLayout);
    doc.addEventListener('scroll', onLayout, { capture: true, passive: true });
    const list = entriesOf(menu);
    (at === 'first' ? list[0] : list[list.length - 1])?.focus();
  };

  /** Shows the menu and places it by its control. */
  const raise = (o: Open): void => {
    o.menu.hidden = false;
    placeMenu(o);
  };

  /** What the window shows of the region that contains the menu's paint: the room it may take. */
  const room = (o: Open): { left: number; top: number; right: number; bottom: number } => {
    const r = { left: 0, top: 0, right: doc.documentElement.clientWidth || (win?.innerWidth ?? 0), bottom: win?.innerHeight ?? doc.documentElement.clientHeight };
    for (let a: Element | null = o.menu.parentElement; a !== null; a = a.parentElement ?? ((a.getRootNode() as ShadowRoot).host as Element | undefined) ?? null) {
      const contain = win?.getComputedStyle(a).contain ?? '';
      if (!/paint|strict|content/.test(contain)) continue;
      const b = a.getBoundingClientRect();
      r.left = Math.max(r.left, b.left);
      r.top = Math.max(r.top, b.top);
      r.right = Math.min(r.right, b.right);
      r.bottom = Math.min(r.bottom, b.bottom);
    }
    return r;
  };

  /**
   * Below the control at its trailing edge; above it when there is no room
   * below; where neither fits, on the side with more room, as high as that
   * room, scrolling inside.
   */
  const placeMenu = (o: Open): void => {
    const menu = o.menu;
    if (!menu.isConnected || !o.control.isConnected) return;
    menu.style.maxHeight = '';
    menu.style.width = '';
    menu.style.left = '0px';
    menu.style.top = '0px';
    // Measured at the origin: a fixed box inside an element that contains its layout is placed against that element.
    const origin = menu.getBoundingClientRect();
    const r = o.control.getBoundingClientRect();
    const area = room(o);
    const w = Math.min(origin.width, Math.max(0, area.right - area.left - 2 * MARGIN));
    const h = origin.height;
    const below = area.bottom - r.bottom - GAP - MARGIN;
    const above = r.top - GAP - MARGIN - area.top;
    let top: number;
    let max: number | null = null;
    if (h <= below) top = r.bottom + GAP;
    else if (h <= above) top = r.top - GAP - h;
    else if (below >= above) {
      max = Math.max(below, 0);
      top = r.bottom + GAP;
    } else {
      max = Math.max(above, 0);
      top = r.top - GAP - max;
    }
    // A control scrolled out of sight keeps the menu inside the room.
    const height = Math.min(max ?? h, Math.max(0, area.bottom - area.top - 2 * MARGIN));
    if (height < h) max = height;
    top = Math.max(area.top + MARGIN, Math.min(top, area.bottom - MARGIN - height));
    const rtl = directionOf(o.control) === 'rtl';
    let left = rtl ? r.left : r.right - w;
    left = Math.max(area.left + MARGIN, Math.min(left, area.right - MARGIN - w));
    if (w < origin.width) menu.style.width = `${Math.floor(w)}px`;
    if (max !== null) menu.style.maxHeight = `${Math.floor(max)}px`;
    menu.style.left = `${Math.round(left - origin.left)}px`;
    menu.style.top = `${Math.round(top - origin.top)}px`;
  };

  const onLayout = (): void => {
    const o = open;
    if (o === null || o.frame !== null || win === null) return;
    o.frame = win.requestAnimationFrame(() => {
      o.frame = null;
      if (open === o) placeMenu(o);
    });
  };

  const onMenuKey = (ev: KeyboardEvent): void => {
    const o = open;
    if (o === null) return;
    const list = entriesOf(o.menu);
    const at = list.indexOf(ev.target as HTMLButtonElement);
    let to: number | undefined;
    switch (ev.key) {
      case 'ArrowDown':
        to = at < 0 ? 0 : (at + 1) % list.length;
        break;
      case 'ArrowUp':
        to = at < 0 ? list.length - 1 : (at - 1 + list.length) % list.length;
        break;
      case 'Home':
        to = 0;
        break;
      case 'End':
        to = list.length - 1;
        break;
      case 'Escape':
        ev.preventDefault();
        ev.stopPropagation();
        close(true);
        return;
      case 'Tab':
        // The focus moves on from the control, as it would without the menu.
        o.control.focus();
        close(false);
        return;
      default:
        return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    list[to]?.focus();
  };

  const onFocusOut = (ev: FocusEvent): void => {
    const o = open;
    const next = ev.relatedTarget as Node | null;
    if (o === null || next === null) return;
    if (!o.menu.contains(next) && !o.control.contains(next)) close(false);
  };

  const onOutside = (ev: Event): void => {
    const o = open;
    if (o === null) return;
    const path = ev.composedPath();
    if (path.includes(o.menu) || path.includes(o.control)) return;
    close(false);
  };

  // A frame loses the focus whenever the page around it takes it: there the menu closes by a press outside it or its focus leaving it.
  const onBlur = (): void => {
    if (!framed(win)) close(false);
  };

  const choose = (o: Open, to: PlaceEntry, index?: number): void => {
    const item = board.item(o.place, o.key);
    close(true);
    if (item !== undefined) board.send(item, to, 'menu', index === undefined ? undefined : { index });
  };

  const close = (focusBack: boolean): void => {
    const o = open;
    if (o === null) return;
    open = null;
    if (o.frame !== null) win?.cancelAnimationFrame(o.frame);
    root.removeEventListener('pointerdown', onOutside, true);
    win?.removeEventListener('blur', onBlur);
    win?.removeEventListener('resize', onLayout);
    doc.removeEventListener('scroll', onLayout, { capture: true });
    const hadFocus = o.menu.contains(board.active());
    setAttr(o.control, 'aria-expanded', 'false');
    setAttr(o.control, 'aria-controls', null);
    if (focusBack || hadFocus) {
      if (o.control.isConnected) o.control.focus();
    }
    o.menu.remove();
  };

  return {
    attach(item) {
      const el = item.element;
      let c = controls.get(el);
      if (c === undefined) {
        c = makeControl();
        controls.set(el, c);
      }
      if (c.parentElement !== el) el.insertBefore(c, open !== null && open.element === el && open.menu.parentElement === el ? open.menu : null);
      setAttr(c, 'aria-label', MOVE_WORDS.control(nameOf(item)));
    },
    detach(el) {
      const c = controls.get(el);
      // An open menu stays until the draw is over: it follows its item to a new element, or closes when the item is gone.
      if (c !== undefined) {
        c.remove();
        controls.delete(el);
      }
    },
    state(item) {
      const c = controls.get(item.element);
      if (c === undefined) return;
      const busy = board.busy(item);
      setAttr(c, 'aria-disabled', busy ? 'true' : null);
      // Whether the item can go anywhere is the item's own word, or its place's when it may be put elsewhere there; places that are not in the page yet (a list is drawn before it is put there) are judged when the menu opens.
      const orders = item.place.reorder && item.place.take !== null && board.drawn(item.place).length > 1;
      setAttr(c, 'hidden', item.to.length === 0 && !orders);
    },
    controlOf: (el) => controls.get(el) ?? null,
    focusControl(item) {
      const c = controls.get(item.element);
      if (c !== undefined && c.isConnected) c.focus();
    },
    close,
    redrawn() {
      const o = open;
      if (o === null) return;
      const item = o.place.disposed ? undefined : board.item(o.place, o.key);
      // The item is gone: so is its menu.
      if (item === undefined || board.busy(item)) {
        close(false);
        return;
      }
      if (item.element !== o.element || !o.control.isConnected) {
        // The item is drawn by a new element: the menu goes with it, and keeps its focus.
        const c = controls.get(item.element);
        if (c === undefined || c === o.control) {
          close(false);
          return;
        }
        const a = board.active();
        const had = a === null || a === doc.body || !a.isConnected || o.menu.contains(a) ? o.focused : -1;
        setAttr(o.control, 'aria-expanded', 'false');
        setAttr(o.control, 'aria-controls', null);
        o.element = item.element;
        o.control = c;
        item.element.append(o.menu);
        setAttr(c, 'aria-expanded', 'true');
        setAttr(c, 'aria-controls', o.menu.id);
        raise(o);
        if (had >= 0) entriesOf(o.menu)[had]?.focus();
      }
      setAttr(o.menu, 'aria-label', MOVE_WORDS.control(nameOf(item)));
      fill(o, item);
      if (entriesOf(o.menu).length === 0) {
        close(true);
        return;
      }
      placeMenu(o);
    },
    toAlign(place) {
      aligning.add(place);
    },
    align() {
      const work: { c: HTMLButtonElement; top: number }[] = [];
      for (const p of aligning) {
        if (p.disposed) continue;
        for (const it of p.items.values()) {
          const c = controls.get(it.element);
          if (c === undefined || c.parentElement !== it.element || c.hidden) continue;
          let top: number | null = null;
          try {
            top = controlTop(it.element, c);
          } catch {
            // A document that cannot measure text keeps the style's own place.
          }
          if (top !== null) work.push({ c, top });
        }
      }
      aligning.clear();
      for (const { c, top } of work) {
        const v = `${top}px`;
        if (c.style.top !== v) c.style.top = v;
      }
    },
    dispose() {
      close(false);
      aligning.clear();
    },
  };
}
