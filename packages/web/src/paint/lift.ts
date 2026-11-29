/**
 * Copies of an item that stand for it while it moves: one raised above the
 * app's drawing that follows the pointer or glides into place, and one in
 * the flow of a place that shows the item on its way.
 *
 * A raised copy is a fixed box. The app's region contains its layout and its
 * paint, so the box is placed against the region and never paints outside
 * it, while the boxes inside the region that clip or scroll (a list's own
 * box, a scrolling list) do not cut it.
 */

/** How long a copy takes to glide into place, when motion is welcome. */
export const GLIDE_MS = 180;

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

/**
 * Raises a copy above the app's drawing at `at` (a rectangle in the window),
 * the size of `like`. The copy is put after `like` in its parent so the
 * page's rules draw it as they draw `like`. Returns false when it could not
 * be raised.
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
  // A fixed box inside an element that contains its layout is placed against that element: the offset is taken back.
  const o = copy.getBoundingClientRect();
  copy.dataset['oadOriginX'] = String(o.left);
  copy.dataset['oadOriginY'] = String(o.top);
  putAt(copy, at.left, at.top);
  return true;
}

/** Puts a raised copy's top left corner at a point of the window. */
export function putAt(copy: HTMLElement, x: number, y: number): void {
  const ox = Number(copy.dataset['oadOriginX'] ?? 0);
  const oy = Number(copy.dataset['oadOriginY'] ?? 0);
  // Whole pixels keep the copy's text as sharp as the page's.
  copy.style.transform = `translate(${Math.round(x - ox)}px, ${Math.round(y - oy)}px)`;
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
    done();
  };
  putAt(copy, to.left, to.top);
  copy.style.width = `${to.width}px`;
  copy.style.height = `${to.height}px`;
  if (typeof copy.animate !== 'function') {
    end();
    return;
  }
  try {
    const a = copy.animate([{ transform: t(from.left, from.top) }, { transform: t(to.left, to.top) }], { duration: GLIDE_MS, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)' });
    a.onfinish = end;
    a.oncancel = end;
  } catch {
    end();
    return;
  }
  // However the animation ends, the copy goes.
  setTimeout(end, GLIDE_MS + 120);
}
