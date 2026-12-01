/**
 * Dragging an item from one place to another, on pointer events with
 * pointer capture (the browser's own drag and drop differs too much between
 * touch screens, sandboxed frames and embedded web views).
 *
 * - A mouse or a pen starts a drag by pressing anywhere on the item and
 *   moving more than `DRAG_THRESHOLD` pixels; less is a click and reaches the
 *   item as before. A press on a button, a link, an input or another
 *   interactive part inside the item never starts one. Touch starts a drag
 *   only at the item's Move control, the one part that does not scroll the
 *   page; a swipe anywhere else on the item scrolls as before.
 * - While dragging, a raised copy of the item follows the pointer, the item
 *   stays dimmed where it was so nothing moves, and the place under the
 *   pointer is marked when the item may go there. Over a place that takes
 *   an item at a position (`reorder`), a line in the accent color shows the
 *   gap nearest the pointer, where the item will stand; nothing else moves.
 *   The line lies under the raised copy; a faint trace of it, in the same
 *   place, lies over the copy, so that where the copy covers the line the
 *   person still sees where the item will stand. Where the raised copy is
 *   shown in the browser's top layer (see `lift.ts`), the trace is shown
 *   there too, after the copy, so that it lies over it, and is cut to what
 *   its place's region shows as the copy is.
 *   The item's own place is such a place too when it has `reorder`: there
 *   only the line shows, and the gaps right before and after the item show
 *   none, since letting go there leaves it where it stands. Near the edge of
 *   a scrolling ancestor or of the page, that ancestor scrolls, and the line
 *   follows.
 * - Letting go on a place the item may go to sends the move once. Escape, a
 *   canceled pointer, the window losing the focus (outside a frame: a frame
 *   loses it to the page around it without the person doing anything), or
 *   letting go anywhere else puts the item back, gliding unless the person
 *   asks for less motion.
 *   The click that follows a drag is swallowed, and no text is selected.
 * - When the item, or anything it is drawn in, becomes inert (the host or
 *   the app asks the person something first), the drag ends at once,
 *   without waiting for the pointer: nothing is sent, the item shows again
 *   where it stands, and the raised copy, the line and its trace go without
 *   gliding. The attribute is watched for the length of the drag only, and
 *   looked at again when the pointer is let go. A press on an item that is
 *   inert starts no drag.
 *
 * A pointer move costs one stored point and at most one animation frame;
 * each frame reads cached rectangles and writes one transform. Rectangles
 * are read again only after a scroll, a resize or a redraw.
 */
import { fromInteractive } from '../controls/common.ts';
import { elements, setAttr } from '../dom.ts';
import type { Board, PlaceEntry, Where } from './move.ts';
import { cutTo, glide, keepGliding, keepLifted, keepRaised, lift, liftedCopy, putAt, raise, raised, readAgain } from './lift.ts';

/** How far, in CSS pixels, a press moves before it is a drag rather than a click. */
export const DRAG_THRESHOLD = 5;
/** How close, in CSS pixels, to the edge of a scrolling box the pointer makes it scroll. */
const EDGE = 48;
/** The most a box scrolls in one frame, in CSS pixels, with the pointer at or past its edge. */
const MAX_STEP = 18;
/** The least room, in CSS pixels, between the raised copy and the window's sides. */
const EDGE_GAP = 4;
/** The least room kept around the content of the raised copy, in CSS pixels, so its text never touches its edge. */
const COPY_ROOM = 12;
/** How thick the line that shows where an item will stand is, in CSS pixels. */
const LINE = 2;

/** Whether the page is drawn in a frame of another page. */
export function framed(win: Window | null): boolean {
  try {
    return win !== null && win.parent !== win;
  } catch {
    return true;
  }
}

export interface Drag {
  /** The drag under way: the item's key and the place it came from. */
  readonly active: { readonly key: string; readonly from: PlaceEntry } | null;
  /** Called after every draw. */
  redrawn(): void;
  /** Puts the item back, as Escape does. */
  cancel(): void;
  dispose(): void;
}

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Scroller {
  readonly el: Element;
  readonly page: boolean;
  readonly x: boolean;
  readonly y: boolean;
  /** Whether its horizontal scroll position runs right to left. */
  readonly rtl: boolean;
  /** Its rectangle in the window, read with the places' rectangles. */
  rect: Rect;
}

interface Track {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly key: string;
  readonly from: PlaceEntry;
  readonly element: HTMLElement;
  readonly type: string;
}

interface Session {
  readonly id: number;
  readonly key: string;
  readonly from: PlaceEntry;
  readonly type: string;
  readonly copy: HTMLElement;
  readonly dx: number;
  readonly dy: number;
  /** The raised copy's width. */
  readonly width: number;
  x: number;
  y: number;
  target: PlaceEntry | null;
  marked: HTMLElement | null;
  /** The rectangle each place shows of itself, with the place, or null over the item's own place when the item cannot be put elsewhere there; null when to be read again. */
  rects: { place: PlaceEntry | null; rect: Rect }[] | null;
  /** The rectangles of the items drawn in each place that takes a position, and of the box they are drawn in, read with the places' rectangles. */
  slots: Map<PlaceEntry, { items: { index: number; top: number; bottom: number }[]; box: Rect | null }>;
  /** The line that shows where the item will stand, once shown, and the point of the window its box is placed against (null when to be read again). */
  line: HTMLElement | null;
  /** The line's faint trace over the raised copy: always where the line is, shown and hidden with it. */
  trace: HTMLElement | null;
  origin: { x: number; y: number } | null;
  /** The point of the window the trace's box is placed against (null when to be read again): the line's, or the window's corner where the trace is in the top layer. */
  traceOrigin: { x: number; y: number } | null;
  /** The ancestors that clip each region, and the boxes that scroll; null when to be found again. */
  chains: Map<Element, Element[]> | null;
  scrollers: Scroller[] | null;
  frame: number | null;
  /** Watches the `inert` attribute in the trees the item is drawn in, while the drag lasts. */
  watch: MutationObserver | null;
}

export function dragging(board: Board): Drag {
  const { doc, win, root } = board;
  let track: Track | null = null;
  let session: Session | null = null;
  let disposed = false;

  const view = (): Rect => ({ left: 0, top: 0, right: win?.innerWidth ?? doc.documentElement.clientWidth, bottom: win?.innerHeight ?? doc.documentElement.clientHeight });
  const style = (el: Element): CSSStyleDeclaration | null => {
    try {
      return win?.getComputedStyle(el) ?? null;
    } catch {
      return null;
    }
  };
  const parentOf = (el: Element): Element | null => el.parentElement ?? ((el.getRootNode() as ShadowRoot).host as Element | undefined) ?? null;

  /** The ancestors of `el` that clip what overflows them, nearest first. */
  const clipping = (el: Element): Element[] => {
    const out: Element[] = [];
    for (let a = parentOf(el); a !== null && a !== doc.documentElement && a !== doc.body; a = parentOf(a)) {
      const s = style(a);
      if (s !== null && (s.overflowX !== 'visible' || s.overflowY !== 'visible')) out.push(a);
    }
    return out;
  };

  const regionOf = (p: PlaceEntry): HTMLElement | null => p.region ?? p.element;

  /** Whether an element, or anything it is drawn in, is inert. */
  const inertAt = (el: Element): boolean => {
    for (let a: Element | null = el; a !== null; a = parentOf(a)) if (a.hasAttribute('inert')) return true;
    return false;
  };
  /** Whether the dragged item is drawn in something inert now. The raised copy is inert by its own attribute and is not looked at. */
  const inertNow = (s: Session): boolean => {
    const el = board.item(s.from, s.key)?.element;
    return el !== undefined && inertAt(el);
  };

  const measure = (s: Session): void => {
    const item = board.item(s.from, s.key);
    // The item's own place first: over it, nothing else is under the pointer.
    const places: { place: PlaceEntry; target: boolean }[] = [{ place: s.from, target: item !== undefined && board.standing(item) !== null }];
    if (item !== undefined) for (const t of board.targets(item)) places.push({ place: t.place, target: true });
    const chains = s.chains ?? new Map<Element, Element[]>();
    s.chains = chains;
    s.slots.clear();
    s.origin = null;
    s.traceOrigin = null;
    readAgain(s.copy);
    if (s.trace !== null) readAgain(s.trace);
    const rects: { place: PlaceEntry | null; rect: Rect }[] = [];
    const vp = view();
    // Boxes that may scroll: the places' own boxes and every ancestor that clips them.
    const boxes = new Set<Element>();
    for (const { place: p, target } of places) {
      const region = regionOf(p);
      if (region === null || !region.isConnected) continue;
      let chain = chains.get(region);
      if (chain === undefined) {
        chain = clipping(region);
        chains.set(region, chain);
      }
      for (const el of [p.container, p.element, region, ...chain]) if (el !== null && el.isConnected) boxes.add(el);
      const r = region.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      const rect: Rect = { left: Math.max(r.left, vp.left), top: Math.max(r.top, vp.top), right: Math.min(r.right, vp.right), bottom: Math.min(r.bottom, vp.bottom) };
      for (const c of chain) {
        const b = c.getBoundingClientRect();
        rect.left = Math.max(rect.left, b.left);
        rect.top = Math.max(rect.top, b.top);
        rect.right = Math.min(rect.right, b.right);
        rect.bottom = Math.min(rect.bottom, b.bottom);
      }
      if (rect.right > rect.left && rect.bottom > rect.top) rects.push({ place: target ? p : null, rect });
    }
    s.rects = rects;
    if (s.scrollers === null) {
      const found: { s: Scroller; depth: number }[] = [];
      const can = (v: string): boolean => v === 'auto' || v === 'scroll' || v === 'overlay';
      for (const el of boxes) {
        if (el === doc.scrollingElement) continue;
        const cs = style(el);
        if (cs === null) continue;
        const x = can(cs.overflowX) && el.scrollWidth > el.clientWidth + 1;
        const y = can(cs.overflowY) && el.scrollHeight > el.clientHeight + 1;
        if (!x && !y) continue;
        let depth = 0;
        for (let a = parentOf(el); a !== null; a = parentOf(a)) depth++;
        found.push({ s: { el, page: false, x, y, rtl: cs.direction === 'rtl', rect: vp }, depth });
      }
      found.sort((a, b) => b.depth - a.depth);
      const list = found.map((f) => f.s);
      const page = doc.scrollingElement;
      if (page !== null) list.push({ el: page, page: true, x: true, y: true, rtl: style(page)?.direction === 'rtl', rect: vp });
      s.scrollers = list;
    }
    for (const sc of s.scrollers) {
      if (sc.page) sc.rect = vp;
      else {
        const b = sc.el.getBoundingClientRect();
        sc.rect = { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
      }
    }
  };

  /** The place under the point, when the item may go there; null over its own place or anywhere else. */
  const hit = (s: Session, x: number, y: number): PlaceEntry | null => {
    if (s.rects === null) measure(s);
    for (const { place, rect } of s.rects ?? []) {
      if (x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom) return place;
    }
    return null;
  };

  /** Scrolls the nearest box the pointer is at the edge of, on each axis; true when something scrolled. */
  const edgeScroll = (s: Session): boolean => {
    const vp = view();
    const outside = s.x < vp.left || s.x >= vp.right || s.y < vp.top || s.y >= vp.bottom;
    let moved = false;
    for (const axis of ['y', 'x'] as const) {
      for (const sc of s.scrollers ?? []) {
        if (!sc[axis]) continue;
        const r: Rect = sc.page ? vp : sc.rect;
        const inside = s.x >= r.left && s.x < r.right && s.y >= r.top && s.y < r.bottom;
        // A box counts when the pointer is over it, or when the pointer has left the window past an edge the box reaches.
        const reaches = outside && (axis === 'y' ? (s.y < vp.top && r.top <= vp.top + 2) || (s.y >= vp.bottom && r.bottom >= vp.bottom - 2) : (s.x < vp.left && r.left <= vp.left + 2) || (s.x >= vp.right && r.right >= vp.right - 2));
        if (!sc.page && !inside && !reaches) continue;
        const pos = axis === 'y' ? s.y : s.x;
        const start = axis === 'y' ? r.top : r.left;
        const end = axis === 'y' ? r.bottom : r.right;
        const edge = Math.max(8, Math.min(EDGE, (end - start) / 4));
        let step = 0;
        if (pos < start + edge) step = -Math.ceil(MAX_STEP * Math.min(1, (start + edge - pos) / edge));
        else if (pos > end - edge) step = Math.ceil(MAX_STEP * Math.min(1, (pos - (end - edge)) / edge));
        // Away from every edge nothing is read from the page.
        if (step === 0) continue;
        const el = sc.page ? (doc.scrollingElement as Element) : sc.el;
        const at = axis === 'y' ? el.scrollTop : el.scrollLeft;
        const most = axis === 'y' ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth;
        // Right to left, a box's horizontal scroll position runs from 0 down to minus its extent.
        const rtl = axis === 'x' && sc.rtl;
        const lo = rtl ? -most : 0;
        const hi = rtl ? 0 : most;
        if ((step < 0 && at <= lo + 0.5) || (step > 0 && at >= hi - 0.5)) continue;
        if (axis === 'y') el.scrollTop = at + step;
        else el.scrollLeft = at + step;
        const now = axis === 'y' ? el.scrollTop : el.scrollLeft;
        if (now !== at) {
          moved = true;
          break;
        }
      }
    }
    return moved;
  };

  /**
   * The gap nearest the point among the items a place that takes a position
   * draws: its position among the place's items without the moved item, and
   * where its line is drawn. The position is null in the item's own place
   * right before and right after the item, where letting go moves nothing.
   */
  const gapAt = (s: Session, p: PlaceEntry, y: number): { index: number | null; y: number; left: number; right: number } => {
    if (s.rects === null) measure(s);
    const all = board.drawn(p);
    let read = s.slots.get(p);
    if (read === undefined) {
      const items: { index: number; top: number; bottom: number }[] = [];
      all.forEach((el, index) => {
        if (!el.isConnected || el.hasAttribute('data-oad-away')) return;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) items.push({ index, top: r.top, bottom: r.bottom });
      });
      // The line spans the box the items are drawn in, or the place's box when that is not drawn (an empty list).
      const el = p.container !== null && p.container.isConnected && p.container.getClientRects().length > 0 ? p.container : p.element;
      const b = el?.getBoundingClientRect();
      read = { items, box: b === undefined ? null : { left: b.left, top: b.top, right: b.right, bottom: b.bottom } };
      s.slots.set(p, read);
    }
    const slots = read.items;
    const b = read.box;
    // The gap before the first item whose middle is below the point, or after the last.
    let gap = all.length;
    let at: number | null = null;
    for (let i = 0; i < slots.length; i++) {
      const sl = slots[i] as { index: number; top: number; bottom: number };
      if (y < (sl.top + sl.bottom) / 2) {
        gap = sl.index;
        const prev = slots[i - 1];
        at = prev === undefined ? sl.top : (prev.bottom + sl.top) / 2;
        break;
      }
    }
    if (at === null) at = slots.length > 0 ? (slots[slots.length - 1] as { bottom: number }).bottom : (b?.top ?? y);
    let left = b?.left ?? 0;
    let right = b?.right ?? 0;
    // Only what the place shows of itself: the line stays inside the boxes that clip it.
    const shown = (s.rects ?? []).find((r) => r.place === p)?.rect;
    if (shown !== undefined) {
      left = Math.max(left, shown.left);
      right = Math.min(right, shown.right);
      at = Math.max(shown.top + LINE / 2, Math.min(at, shown.bottom - LINE / 2));
    }
    const own = p === s.from ? all.indexOf(board.item(s.from, s.key)?.element as HTMLElement) : -1;
    let index: number | null = own >= 0 && gap > own ? gap - 1 : gap;
    if (own >= 0 && index === own) index = null;
    return { index, y: at, left, right };
  };

  /** Shows the line in the gap under the pointer of a place that takes a position, or hides it. */
  const showGap = (s: Session): void => {
    const p = s.target;
    const gap = p !== null && p.reorder ? gapAt(s, p, s.y) : null;
    if (gap === null || gap.index === null || p === null || p.element === null || gap.right <= gap.left) {
      if (s.line !== null) s.line.hidden = true;
      if (s.trace !== null) s.trace.hidden = true;
      return;
    }
    let line = s.line;
    if (line === null) {
      line = elements(doc).h('div', { class: 'oad-move-line', attrs: { 'aria-hidden': 'true' } });
      s.line = line;
    }
    let trace = s.trace;
    if (trace === null) {
      trace = elements(doc).h('div', { class: 'oad-move-trace', attrs: { 'aria-hidden': 'true' } });
      s.trace = trace;
    }
    line.hidden = false;
    trace.hidden = false;
    if (line.parentElement !== p.element || trace.parentElement !== p.element) {
      p.element.append(line, trace);
      s.origin = null;
      s.traceOrigin = null;
      // Taken out of the document, the trace left the top layer: it is shown there again, after the copy, so that it lies over it.
      if (raised(s.copy)) raise(trace);
    }
    if (s.origin === null) {
      // A fixed box inside an element that contains its layout is placed against that element: the offset is taken back.
      line.style.transform = 'none';
      const o = line.getBoundingClientRect();
      s.origin = { x: o.left, y: o.top };
    }
    if (s.traceOrigin === null) {
      // In the top layer the trace is placed against the window; otherwise it shares the line's parent and is placed as the line is.
      trace.style.transform = 'none';
      const o = trace.getBoundingClientRect();
      s.traceOrigin = { x: o.left, y: o.top };
    }
    const width = Math.round(gap.right - gap.left);
    const dx = Math.round(gap.left - s.origin.x);
    const dy = Math.round(gap.y - LINE / 2 - s.origin.y);
    line.style.width = `${width}px`;
    line.style.transform = `translate(${dx}px, ${dy}px)`;
    // The trace takes the line's box, whatever point its own box is placed against.
    trace.style.width = `${width}px`;
    trace.style.transform = `translate(${s.origin.x - s.traceOrigin.x + dx}px, ${s.origin.y - s.traceOrigin.y + dy}px)`;
    cutTo(trace, s.origin.x + dx, s.origin.y + dy, width, LINE);
  };

  const setTarget = (s: Session, p: PlaceEntry | null): void => {
    // The item's own place is not marked: there the line alone shows where it will stand.
    const region = p === null || p === s.from ? null : regionOf(p);
    if (s.marked !== region) {
      if (s.marked !== null) setAttr(s.marked, 'data-oad-target', false);
      if (region !== null) setAttr(region, 'data-oad-target', true);
      s.marked = region;
    }
    s.target = p;
  };

  const frame = (): void => {
    const s = session;
    if (s === null) return;
    s.frame = null;
    if (s.rects === null) measure(s);
    const scrolled = edgeScroll(s);
    if (scrolled) s.rects = null;
    setTarget(s, hit(s, s.x, s.y));
    showGap(s);
    // A copy that fits the window's width stays inside it, so a card held by its grip on a phone is never pushed off the screen.
    let x = s.x - s.dx;
    const vw = view().right;
    if (s.width <= vw - 2 * EDGE_GAP) x = Math.min(Math.max(x, EDGE_GAP), vw - EDGE_GAP - s.width);
    putAt(s.copy, x, s.y - s.dy);
    // While the pointer is held at an edge the box keeps scrolling, frame after frame.
    if (scrolled) soon(s);
  };

  const soon = (s: Session): void => {
    if (s.frame !== null || win === null) return;
    s.frame = win.requestAnimationFrame(frame);
  };

  const preventNative = (e: Event): void => e.preventDefault();

  const onDown = (e: Event): void => {
    const pe = e as PointerEvent;
    if (disposed || track !== null || session !== null) return;
    if (pe.button !== 0 || pe.isPrimary === false || pe.ctrlKey || pe.metaKey || pe.altKey) return;
    const t = pe.target as Element | null;
    if (t === null || typeof t.closest !== 'function') return;
    const item = board.itemOf(t);
    if (item === undefined || board.busy(item) || (board.targets(item).length === 0 && board.standing(item) === null) || inertAt(item.element)) return;
    const control = board.menus.controlOf(item.element);
    const onControl = control !== null && control.contains(t);
    if (!onControl) {
      if (pe.pointerType === 'touch') return;
      if (t.closest('.oad-move-menu') !== null || fromInteractive(e, item.element)) return;
    }
    track = { id: pe.pointerId, x: pe.clientX, y: pe.clientY, key: item.key, from: item.place, element: item.element, type: pe.pointerType };
    item.element.addEventListener('dragstart', preventNative);
    win?.addEventListener('pointermove', onMove, true);
    win?.addEventListener('pointerup', onUp, true);
    win?.addEventListener('pointercancel', onCancel, true);
  };

  const stopTracking = (): void => {
    if (track === null) return;
    track.element.removeEventListener('dragstart', preventNative);
    track = null;
    if (session === null) {
      win?.removeEventListener('pointermove', onMove, true);
      win?.removeEventListener('pointerup', onUp, true);
      win?.removeEventListener('pointercancel', onCancel, true);
    }
  };

  const onMove = (e: PointerEvent): void => {
    if (session !== null) {
      if (e.pointerId !== session.id) return;
      // A mouse whose button is up was let go where the page did not hear it: the item goes back.
      if (e.pointerType === 'mouse' && e.buttons === 0) {
        end('back');
        return;
      }
      session.x = e.clientX;
      session.y = e.clientY;
      soon(session);
      return;
    }
    if (track === null || e.pointerId !== track.id) return;
    if (Math.hypot(e.clientX - track.x, e.clientY - track.y) <= DRAG_THRESHOLD) return;
    begin(e);
  };

  const begin = (e: PointerEvent): void => {
    const t = track as Track;
    const item = board.item(t.from, t.key);
    if (item === undefined || board.busy(item) || inertAt(item.element)) {
      stopTracking();
      return;
    }
    board.menus.close(false);
    const el = item.element;
    const r = el.getBoundingClientRect();
    const cs = style(el);
    const pl = cs === null ? 0 : parseFloat(cs.paddingLeft) || 0;
    const pr = cs === null ? 0 : parseFloat(cs.paddingRight) || 0;
    const pt = cs === null ? 0 : parseFloat(cs.paddingTop) || 0;
    const pb = cs === null ? 0 : parseFloat(cs.paddingBottom) || 0;
    const xl = Math.max(0, COPY_ROOM - pl);
    const xr = Math.max(0, COPY_ROOM - pr);
    const yt = Math.max(0, COPY_ROOM / 2 - pt);
    const yb = Math.max(0, COPY_ROOM / 2 - pb);
    const copy = liftedCopy(el);
    copy.classList.add('oad-move-lift');
    // The content stays where it was; the copy's own box grows around it where the item has little room.
    copy.style.paddingLeft = `${pl + xl}px`;
    copy.style.paddingRight = `${pr + xr}px`;
    copy.style.paddingTop = `${pt + yt}px`;
    copy.style.paddingBottom = `${pb + yb}px`;
    const at = { left: r.left - xl, top: r.top - yt, width: r.width + xl + xr, height: r.height + yt + yb };
    if (!lift(copy, el, at)) {
      stopTracking();
      return;
    }
    t.element.removeEventListener('dragstart', preventNative);
    const s: Session = { id: t.id, key: t.key, from: t.from, type: t.type, copy, dx: t.x - at.left, dy: t.y - at.top, width: at.width, x: e.clientX, y: e.clientY, target: null, marked: null, rects: null, slots: new Map(), line: null, trace: null, origin: null, traceOrigin: null, chains: null, scrollers: null, frame: null, watch: null };
    session = s;
    track = null;
    try {
      board.rootElement.setPointerCapture(t.id);
    } catch {
      // Without capture the window still hears the pointer while it is over the page.
    }
    setAttr(board.rootElement, 'data-oad-dragging', true);
    try {
      doc.getSelection()?.removeAllRanges();
    } catch {
      // Nothing was selected.
    }
    board.mark(s.from, s.key);
    board.rootElement.addEventListener('lostpointercapture', onLost);
    win?.addEventListener('keydown', onKey, true);
    win?.addEventListener('blur', onBlur);
    win?.addEventListener('resize', onLayout);
    doc.addEventListener('scroll', onLayout, { capture: true, passive: true });
    doc.addEventListener('visibilitychange', onVisibility);
    s.watch = watchInert(s, el);
    soon(s);
  };

  /** Watches, in every tree the item is drawn in, for an element made inert; the drag ends at once when the item is in one. */
  const watchInert = (s: Session, el: Element): MutationObserver | null => {
    const Observer = (win as (Window & { MutationObserver?: typeof MutationObserver }) | null)?.MutationObserver;
    if (typeof Observer !== 'function') return null;
    const o = new Observer(() => {
      if (session === s && inertNow(s)) abandon();
    });
    for (let n: Node | undefined = el.getRootNode(); n !== undefined; n = (n as ShadowRoot).host?.getRootNode()) {
      o.observe(n, { subtree: true, attributes: true, attributeFilter: ['inert'] });
    }
    return o;
  };

  /** Ends the drag at once, sending nothing and gliding nothing; the click that follows the release still reaches nothing. */
  const abandon = (): void => {
    const s = session;
    if (s === null) return;
    end('quiet');
    afterRelease(s.id);
  };

  let released: (() => void) | null = null;
  /** Swallows the click that follows the release of the pointer `id`, whenever it is let go. */
  const afterRelease = (id: number): void => {
    if (win === null) return;
    const w = win;
    released?.();
    const up = (e: PointerEvent): void => {
      if (e.pointerId !== id) return;
      stop();
      swallowClick();
    };
    const cancel = (e: PointerEvent): void => {
      if (e.pointerId === id) stop();
    };
    const stop = (): void => {
      w.removeEventListener('pointerup', up, true);
      w.removeEventListener('pointercancel', cancel, true);
      released = null;
    };
    w.addEventListener('pointerup', up, true);
    w.addEventListener('pointercancel', cancel, true);
    released = stop;
  };

  const onUp = (e: PointerEvent): void => {
    if (session === null) {
      if (track !== null && e.pointerId === track.id) stopTracking();
      return;
    }
    if (e.pointerId !== session.id) return;
    const s = session;
    // Made inert since the last look: nothing is sent.
    if (inertNow(s)) {
      end('quiet');
      swallowClick();
      return;
    }
    s.x = e.clientX;
    s.y = e.clientY;
    s.rects = null;
    const target = hit(s, s.x, s.y);
    const item = board.item(s.from, s.key);
    // By touch the browser may still take the press for a tap: a click on the item that follows reaches nothing either, so that no menu opens.
    swallowClick(s.type === 'touch' ? (item?.element ?? null) : undefined);
    if (target !== null && item !== undefined) {
      let where: Where = { x: s.x, y: s.y };
      if (target.reorder) {
        const gap = gapAt(s, target, s.y);
        // Right before or right after where it stands in its own place: it goes back, and nothing is sent.
        if (gap.index === null) {
          end('back');
          return;
        }
        where = { index: gap.index };
      }
      // The drag's marks go first, so that the item is marked as on its way, not as lifted.
      const copy = s.copy;
      end('sent');
      const onWay = board.send(item, target, 'drag', where);
      if (onWay !== null) {
        landOn(copy, onWay);
        return;
      }
      backTo(copy, s);
      return;
    }
    end('back');
  };

  const onCancel = (e: PointerEvent): void => {
    if (session !== null && e.pointerId === session.id) end('back');
    else if (track !== null && e.pointerId === track.id) stopTracking();
  };
  const onLost = (e: Event): void => {
    // Only the capture the drag took counts: a touch's own capture of the element it pressed is given up when the drag takes it.
    if (session !== null && e.target === board.rootElement) end('back');
  };
  const onKey = (e: KeyboardEvent): void => {
    if (session === null || e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    end('back');
  };
  const onBlur = (): void => {
    // A frame loses the focus whenever the page around it takes it, without the person doing anything: there the pointer alone ends a drag.
    if (session !== null && !framed(win)) end('back');
  };
  const onVisibility = (): void => {
    if (session !== null && doc.visibilityState === 'hidden') end('back');
  };
  const onLayout = (): void => {
    if (session === null) return;
    session.rects = null;
    soon(session);
  };

  /** The click a browser sends after the pointer that dragged is let go reaches nothing; with `only`, a click inside that element alone (null: none). */
  const swallowClick = (only?: Element | null): void => {
    if (win === null || only === null) return;
    const w = win;
    const swallow = (e: Event): void => {
      if (only !== undefined && !e.composedPath().includes(only)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      stop();
    };
    const stop = (): void => {
      w.removeEventListener('click', swallow, true);
      clearTimeout(timer);
    };
    w.addEventListener('click', swallow, true);
    const timer = setTimeout(stop, 400);
  };

  /** Ends the drag. `back` returns the item; `sent` leaves the copy to whoever lands it; `quiet` just stops. */
  const end = (how: 'back' | 'sent' | 'quiet'): void => {
    const s = session;
    if (s === null) return;
    session = null;
    s.watch?.disconnect();
    s.watch = null;
    if (s.frame !== null) win?.cancelAnimationFrame(s.frame);
    board.rootElement.removeEventListener('lostpointercapture', onLost);
    try {
      if (board.rootElement.hasPointerCapture(s.id)) board.rootElement.releasePointerCapture(s.id);
    } catch {
      // Released already.
    }
    win?.removeEventListener('pointermove', onMove, true);
    win?.removeEventListener('pointerup', onUp, true);
    win?.removeEventListener('pointercancel', onCancel, true);
    win?.removeEventListener('keydown', onKey, true);
    win?.removeEventListener('blur', onBlur);
    win?.removeEventListener('resize', onLayout);
    doc.removeEventListener('scroll', onLayout, { capture: true });
    doc.removeEventListener('visibilitychange', onVisibility);
    setAttr(board.rootElement, 'data-oad-dragging', false);
    setTarget(s, null);
    s.line?.remove();
    s.line = null;
    s.trace?.remove();
    s.trace = null;
    board.mark(s.from, s.key);
    if (how === 'back') backTo(s.copy, s);
    else if (how === 'quiet') s.copy.remove();
  };

  /** The raised copy glides back onto the item where it was, which shows again once it is there. */
  const backTo = (copy: HTMLElement, s: Session): void => {
    const item = board.item(s.from, s.key);
    if (item === undefined || board.reduced() || !item.element.isConnected) {
      copy.remove();
      return;
    }
    const el = item.element;
    setAttr(el, 'data-oad-gliding', true);
    glide(copy, copy.getBoundingClientRect(), el.getBoundingClientRect(), () => {
      copy.remove();
      setAttr(el, 'data-oad-gliding', false);
    });
  };

  /** The raised copy glides onto the copy that shows the item on its way, which shows once it is there. */
  const landOn = (copy: HTMLElement, onWay: HTMLElement): void => {
    if (board.reduced() || !onWay.isConnected) {
      copy.remove();
      return;
    }
    setAttr(onWay, 'data-oad-gliding', true);
    board.landing(onWay, copy);
    glide(copy, copy.getBoundingClientRect(), onWay.getBoundingClientRect(), () => {
      copy.remove();
      setAttr(onWay, 'data-oad-gliding', false);
      board.landed(onWay);
    });
  };

  root.addEventListener('pointerdown', onDown);

  return {
    get active() {
      return session === null ? null : { key: session.key, from: session.from };
    },
    redrawn() {
      // A copy on its way into place that the draw took out of the document and put back is shown in the top layer again.
      keepGliding();
      if (track !== null && (track.from.disposed || board.item(track.from, track.key) === undefined)) stopTracking();
      const s = session;
      if (s === null) return;
      // The item gone from where it came from ends the drag without a word.
      if (s.from.disposed || board.item(s.from, s.key) === undefined) {
        end('quiet');
        return;
      }
      s.rects = null;
      s.chains = null;
      s.scrollers = null;
      // A draw that took the copy or the trace out of the document and put it back took it out of the top layer: it is shown there again, the trace after the copy.
      const copyAgain = keepLifted(s.copy);
      if (s.trace !== null && s.trace.isConnected && raised(s.trace)) {
        if (copyAgain) raise(s.trace, true);
        else keepRaised(s.trace);
        s.traceOrigin = null;
      }
      if (s.target !== null) {
        const item = board.item(s.from, s.key);
        if (item === undefined || !(board.targets(item).some((t) => t.place === s.target) || (s.target === s.from && board.standing(item) !== null))) setTarget(s, null);
      }
      soon(s);
    },
    cancel() {
      if (session !== null) end('back');
      else stopTracking();
    },
    dispose() {
      disposed = true;
      if (session !== null) end('quiet');
      released?.();
      stopTracking();
      root.removeEventListener('pointerdown', onDown);
    },
  };
}
