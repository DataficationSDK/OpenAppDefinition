/**
 * Copies of an item that stand for it while it moves: one raised above the
 * app's drawing that follows the pointer or glides into place, and one in
 * the flow of a place that shows the item on its way.
 *
 * A raised copy is a fixed box, put after the item in its parent so that the
 * page's rules draw it as they draw the item. Where the browser has a top
 * layer, the copy is shown there as a manual popover: it is then drawn above
 * everything the page draws and placed against the window. A fixed box
 * inside an element that contains its layout is placed against that element
 * and drawn as a part of it, and some browsers stop redrawing such a box as
 * its transform changes, so that it stands still or leaves old pictures of
 * itself behind while the pointer moves on; in the top layer it is drawn
 * again wherever it moves.
 *
 * The app never paints outside its region. The region contains what it
 * paints, which cuts a fixed box inside it at its edge; nothing cuts the top
 * layer, so an element shown there is cut by hand to what the region shows
 * of itself: the nearest ancestor that contains paint, cut further by every
 * ancestor that clips it and by the window. The cut is written only while a
 * part of the element, its shadow included, lies outside that rectangle. The
 * boxes inside the region that clip or scroll (a list's own box, a scrolling
 * list) cut a raised copy in neither case.
 *
 * Where the browser has no top layer, or showing the copy there fails, the
 * copy stays a fixed box placed against the region, which cuts it.
 */

/** How long a copy takes to glide into place, when motion is welcome. */
export const GLIDE_MS = 180;

interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** An element shown in the top layer, and what cuts it there. */
interface OnTop {
  /** The nearest ancestor that contains paint; null when nothing cuts the element. */
  readonly region: Element | null;
  /** The region's ancestors that clip or contain paint, nearest first. */
  readonly chain: readonly Element[];
  /** How far the element's shadow reaches past its box on each side. */
  readonly reach: Rect;
  /** What the region shows of itself, in the window; null when to be read again. */
  shown: Rect | null;
  /** The element's size, as last placed. */
  width: number;
  height: number;
  /** Whether a cut is written. */
  cut: boolean;
}

const onTop = new WeakMap<HTMLElement, OnTop>();
/** Copies of the top layer gliding into place. */
const gliding = new Set<HTMLElement>();

const parentOf = (el: Element): Element | null => el.parentElement ?? ((el.getRootNode() as ShadowRoot).host as Element | undefined) ?? null;

/** Whether an element is shown in the top layer now. */
function open(el: HTMLElement): boolean {
  try {
    return el.matches(':popover-open');
  } catch {
    return false;
  }
}

/** How far the shadows of a computed `box-shadow` reach past the box on each side. */
function reachOf(shadow: string): Rect {
  const reach: Rect = { left: 0, top: 0, right: 0, bottom: 0 };
  if (shadow === '' || shadow === 'none') return reach;
  // One shadow per comma outside parentheses; the colors' own commas stay inside theirs.
  let depth = 0;
  let start = 0;
  const parts: string[] = [];
  for (let i = 0; i < shadow.length; i++) {
    const c = shadow[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === ',' && depth === 0) {
      parts.push(shadow.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(shadow.slice(start));
  for (const part of parts) {
    if (/\binset\b/.test(part)) continue;
    const lengths = part.replace(/\([^)]*\)/g, '').match(/-?\d*\.?\d+(?:e-?\d+)?px/g)?.map((n) => parseFloat(n)) ?? [];
    const [x = 0, y = 0, blur = 0, spread = 0] = lengths;
    const out = Math.max(0, blur) + spread;
    reach.left = Math.max(reach.left, out - x);
    reach.right = Math.max(reach.right, out + x);
    reach.top = Math.max(reach.top, out - y);
    reach.bottom = Math.max(reach.bottom, out + y);
  }
  return reach;
}

/**
 * Shows an element in the top layer, above everything the page draws and
 * above what was shown there before it; with `again`, an element shown there
 * already is shown anew, so that it lies above what was shown since. The
 * element must be in the document; taken out of it, it is no longer shown
 * there. Returns false, and leaves the element as it was, where the browser
 * has no top layer or showing it fails.
 */
export function raise(el: HTMLElement, again = false): boolean {
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  if (win === null || !el.isConnected || typeof (el as { showPopover?: unknown }).showPopover !== 'function') return false;
  try {
    if (el.getAttribute('popover') !== 'manual') el.setAttribute('popover', 'manual');
    if (again && open(el)) el.hidePopover();
    if (!open(el)) el.showPopover();
  } catch {
    // Shown by nothing.
  }
  if (!open(el)) {
    // A popover that is not shown is not drawn at all: the element goes back to being an ordinary fixed box.
    el.removeAttribute('popover');
    el.style.removeProperty('clip-path');
    onTop.delete(el);
    return false;
  }
  const style = (e: Element): CSSStyleDeclaration | null => {
    try {
      return win.getComputedStyle(e);
    } catch {
      return null;
    }
  };
  let region: Element | null = null;
  const chain: Element[] = [];
  for (let a = parentOf(el); a !== null && a !== doc.documentElement && a !== doc.body; a = parentOf(a)) {
    const s = style(a);
    if (s === null) continue;
    const paints = /\b(paint|strict|content)\b/.test(s.contain) || (s.contentVisibility !== undefined && s.contentVisibility !== '' && s.contentVisibility !== 'visible');
    if (region === null) {
      if (paints) region = a;
    } else if (paints || s.overflowX !== 'visible' || s.overflowY !== 'visible') chain.push(a);
  }
  const before = onTop.get(el);
  onTop.set(el, { region, chain, reach: reachOf(style(el)?.boxShadow ?? ''), shown: null, width: before?.width ?? 0, height: before?.height ?? 0, cut: before?.cut ?? false });
  return true;
}

/** Whether an element was shown in the top layer by `raise` (and may have been taken out of it since). */
export function raised(el: HTMLElement): boolean {
  return onTop.has(el);
}

/**
 * Shows again an element that was shown in the top layer and has since been
 * taken out of the document and put back, which takes it out of the top
 * layer. Returns true when it was shown again.
 */
export function keepRaised(el: HTMLElement): boolean {
  if (!onTop.has(el) || !el.isConnected || open(el)) return false;
  return raise(el);
}

/** The rectangles an element is cut to are read again before it is next cut: after a scroll, a resize or a redraw. */
export function readAgain(el: HTMLElement): void {
  const t = onTop.get(el);
  if (t !== undefined) t.shown = null;
}

/** What the region of an element in the top layer shows of itself, in the window. */
function shownOf(el: HTMLElement, t: OnTop): Rect | null {
  if (t.region === null) return null;
  if (t.shown !== null) return t.shown;
  const win = el.ownerDocument.defaultView;
  const r = t.region.getBoundingClientRect();
  const shown: Rect = { left: Math.max(r.left, 0), top: Math.max(r.top, 0), right: Math.min(r.right, win?.innerWidth ?? r.right), bottom: Math.min(r.bottom, win?.innerHeight ?? r.bottom) };
  for (const c of t.chain) {
    const b = c.getBoundingClientRect();
    shown.left = Math.max(shown.left, b.left);
    shown.top = Math.max(shown.top, b.top);
    shown.right = Math.min(shown.right, b.right);
    shown.bottom = Math.min(shown.bottom, b.bottom);
  }
  t.shown = shown;
  return shown;
}

/** The cut that keeps an element of the top layer at `left`, `top` inside what its region shows, and whether any of it, its shadow included, lies outside. */
function cutAt(el: HTMLElement, t: OnTop, left: number, top: number): { text: string; needed: boolean } | null {
  const shown = shownOf(el, t);
  if (shown === null) return null;
  const right = left + t.width;
  const bottom = top + t.height;
  const needed = left - t.reach.left < shown.left || top - t.reach.top < shown.top || right + t.reach.right > shown.right || bottom + t.reach.bottom > shown.bottom;
  const px = (n: number): string => `${Math.round(n * 100) / 100}px`;
  // Insets from the element's own box: negative ones reach past it, so that the shadow inside the rectangle shows whole.
  return { text: `inset(${px(shown.top - top)} ${px(right - shown.right)} ${px(bottom - shown.bottom)} ${px(shown.left - left)})`, needed };
}

/**
 * Cuts an element of the top layer, its box at `left`, `top` of the window
 * and `width` by `height`, to what its region shows of itself, or takes the
 * cut away when all of it lies inside. Does nothing for an element that is
 * not in the top layer, whose region cuts it.
 */
export function cutTo(el: HTMLElement, left: number, top: number, width: number, height: number): void {
  const t = onTop.get(el);
  if (t === undefined) return;
  t.width = width;
  t.height = height;
  const c = cutAt(el, t, left, top);
  if (c !== null && c.needed) {
    el.style.clipPath = c.text;
    t.cut = true;
  } else if (t.cut) {
    el.style.removeProperty('clip-path');
    t.cut = false;
  }
}

/**
 * A copy of an item's element that looks like it: the same classes and
 * children, so the page's rules draw it alike where it stands, without ids,
 * keys or the item's menu, inert and hidden from assistive technology.
 */
export function liftedCopy(el: HTMLElement): HTMLElement {
  const copy = el.cloneNode(true) as HTMLElement;
  for (const menu of Array.from(copy.querySelectorAll('.oad-move-menu'))) menu.remove();
  for (const n of [copy, ...Array.from(copy.querySelectorAll('*'))]) {
    for (const a of ['id', 'data-oad-key', 'data-oad-lifted', 'data-oad-away', 'data-oad-moving', 'tabindex', 'aria-busy', 'aria-controls', 'aria-expanded']) n.removeAttribute(a);
  }
  // A canvas copies without its picture: it is drawn again from the original.
  const from = el.querySelectorAll('canvas');
  const to = copy.querySelectorAll('canvas');
  to.forEach((c, i) => {
    const src = from[i];
    try {
      if (src !== undefined && src.width > 0 && src.height > 0) c.getContext('2d')?.drawImage(src, 0, 0);
    } catch {
      // A canvas that cannot be read stays blank in the copy.
    }
  });
  copy.setAttribute('aria-hidden', 'true');
  copy.inert = true;
  return copy;
}

/** Measures the point of the window a raised copy's box is placed against, with no transform on it. */
function measureOrigin(copy: HTMLElement): void {
  const transform = copy.style.transform;
  copy.style.transform = 'none';
  const o = copy.getBoundingClientRect();
  copy.dataset['oadOriginX'] = String(o.left);
  copy.dataset['oadOriginY'] = String(o.top);
  copy.style.transform = transform;
}

/**
 * Raises a copy above the app's drawing at `at` (a rectangle in the window),
 * the size of `like`. The copy is put after `like` in its parent so the
 * page's rules draw it as they draw `like`, and shown in the top layer where
 * the browser has one. Returns false when it could not be raised.
 */
export function lift(copy: HTMLElement, like: HTMLElement, at: { left: number; top: number; width: number; height: number }): boolean {
  const parent = like.parentElement;
  if (parent === null) return false;
  copy.style.position = 'fixed';
  copy.style.left = '0px';
  copy.style.top = '0px';
  copy.style.width = `${at.width}px`;
  copy.style.height = `${at.height}px`;
  copy.style.margin = '0';
  copy.style.boxSizing = 'border-box';
  parent.append(copy);
  raise(copy);
  // In the top layer the box is placed against the window, and otherwise against the nearest ancestor that contains its layout: either way the offset is measured and taken back.
  measureOrigin(copy);
  const t = onTop.get(copy);
  if (t !== undefined) {
    t.width = at.width;
    t.height = at.height;
  }
  putAt(copy, at.left, at.top);
  return true;
}

/**
 * Shows a raised copy again in the top layer after it was taken out of the
 * document and put back, and measures again the point its box is placed
 * against. Returns true when it was shown again.
 */
export function keepLifted(copy: HTMLElement): boolean {
  if (!keepRaised(copy)) return false;
  measureOrigin(copy);
  return true;
}

/** Puts a raised copy's top left corner at a point of the window. */
export function putAt(copy: HTMLElement, x: number, y: number): void {
  const ox = Number(copy.dataset['oadOriginX'] ?? 0);
  const oy = Number(copy.dataset['oadOriginY'] ?? 0);
  // Whole pixels keep the copy's text as sharp as the page's.
  const dx = Math.round(x - ox);
  const dy = Math.round(y - oy);
  copy.style.transform = `translate(${dx}px, ${dy}px)`;
  const t = onTop.get(copy);
  if (t !== undefined) cutTo(copy, ox + dx, oy + dy, t.width, t.height);
}

/**
 * Shows again in the top layer every copy gliding into place that a draw
 * took out of the document and put back. Its origin is the window's either
 * way, so the glide goes on as it was.
 */
export function keepGliding(): void {
  for (const copy of gliding) if (copy.isConnected) keepRaised(copy);
}

/** Moves a raised copy from one rectangle to another, then calls `done`. */
export function glide(copy: HTMLElement, from: { left: number; top: number }, to: { left: number; top: number; width: number; height: number }, done: () => void): void {
  const ox = Number(copy.dataset['oadOriginX'] ?? 0);
  const oy = Number(copy.dataset['oadOriginY'] ?? 0);
  const t = (x: number, y: number): string => `translate(${x - ox}px, ${y - oy}px)`;
  let over = false;
  const end = (): void => {
    if (over) return;
    over = true;
    gliding.delete(copy);
    done();
  };
  const top = onTop.get(copy);
  if (top !== undefined) gliding.add(copy);
  if (top !== undefined) {
    top.width = to.width;
    top.height = to.height;
    // The region may have moved since the copy was last placed.
    top.shown = null;
  }
  putAt(copy, to.left, to.top);
  copy.style.width = `${to.width}px`;
  copy.style.height = `${to.height}px`;
  if (typeof copy.animate !== 'function') {
    end();
    return;
  }
  const frames: Keyframe[] = [{ transform: t(from.left, from.top) }, { transform: t(to.left, to.top) }];
  // In the top layer, a copy that lies partly outside its region at either end is cut on its way as it is cut at its ends.
  const first = top === undefined ? null : cutAt(copy, top, from.left, from.top);
  const last = top === undefined ? null : cutAt(copy, top, to.left, to.top);
  if (first !== null && last !== null && (first.needed || last.needed)) {
    (frames[0] as Keyframe)['clipPath'] = first.text;
    (frames[1] as Keyframe)['clipPath'] = last.text;
  }
  try {
    const a = copy.animate(frames, { duration: GLIDE_MS, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)' });
    a.onfinish = end;
    a.oncancel = end;
  } catch {
    end();
    return;
  }
  // However the animation ends, the copy goes.
  setTimeout(end, GLIDE_MS + 120);
}
