/**
 * Where a person can press an element of a document, found as a person finds
 * it. A person sees the window of the document and nothing outside it, and
 * sees an element only where every box around it that clips lets it through.
 * A person can scroll a box that scrolls (a wheel over it) and the document
 * itself, and nothing else: a box whose overflow is hidden or clipped is cut
 * where it is cut. So the element is brought into view only by scrolling the
 * boxes around it that a person can scroll and that are themselves in view;
 * then the whole of its box must be inside the window and inside every box
 * that clips it, and its center must be what is drawn at that point.
 *
 * `PERSON_VIEW` is the source of a function of one element, to be called in
 * the page: it gives the center of the element in the coordinates of the
 * page's window, or `{ hidden: words }` that say why a person cannot press it
 * there.
 */
/** What both functions below share: the boxes that clip an element, and the part of it a person sees. Expects `el`. */
const SIGHT_PARTS = `
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  const up = (n) => n.parentElement || (n.parentNode && n.parentNode.host) || null;
  const css = (n) => win.getComputedStyle(n);
  const name = (n) => { const cls = typeof n.className === 'string' && n.className.trim() !== '' ? '.' + n.className.trim().split(/\\s+/)[0] : ''; return n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + cls; };
  const label = (n) => name(n) + ' ' + JSON.stringify((n.innerText || n.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 40));
  const inert = (n) => { for (let a = n; a; a = up(a)) if (a.hasAttribute && a.hasAttribute('inert')) return true; return false; };
  const top = (n) => { try { return n.matches(':modal') || n.matches(':popover-open'); } catch { return false; } };
  /** The boxes that clip n, innermost first: an absolutely or fixed placed box is clipped only by the boxes from its containing block outwards. */
  const clipsOf = (n) => {
    const out = [];
    if (top(n)) return out;
    let mode = css(n).position;
    for (let a = up(n); a !== null && a !== doc.documentElement && a !== doc.body; a = up(a)) {
      const s = css(a);
      const holdsFixed = s.transform !== 'none' || s.filter !== 'none' || s.perspective !== 'none' || /paint|layout|strict|content/.test(s.contain);
      const holdsAbsolute = s.position !== 'static' || holdsFixed;
      const skipped = (mode === 'fixed' && !holdsFixed) || (mode === 'absolute' && !holdsAbsolute);
      if (!skipped) {
        const paint = /paint|strict|content/.test(s.contain);
        const x = s.overflowX !== 'visible' || paint;
        const y = s.overflowY !== 'visible' || paint;
        if (x || y) out.push({ a, x, y, scrollX: s.overflowX === 'auto' || s.overflowX === 'scroll', scrollY: s.overflowY === 'auto' || s.overflowY === 'scroll' });
        mode = s.position === 'absolute' || s.position === 'fixed' ? s.position : 'static';
      }
      if (top(a)) break;
    }
    return out;
  };
  const boxOf = (a) => { const r = a.getBoundingClientRect(); const l = r.left + a.clientLeft; const t = r.top + a.clientTop; return { l, t, r: l + a.clientWidth, b: t + a.clientHeight }; };
  const windowBox = () => ({ l: 0, t: 0, r: win.innerWidth, b: win.innerHeight });
  /** The part of n's box a person sees, and the first thing that cuts it: a box that clips it, or the window. */
  const seen = (n) => {
    const r = n.getBoundingClientRect();
    let v = { l: r.left, t: r.top, r: r.right, b: r.bottom };
    let cut = null;
    const meet = (box, x, y, what) => {
      const w = { l: x ? Math.max(v.l, box.l) : v.l, t: y ? Math.max(v.t, box.t) : v.t, r: x ? Math.min(v.r, box.r) : v.r, b: y ? Math.min(v.b, box.b) : v.b };
      if (cut === null && (w.l > v.l + 1 || w.t > v.t + 1 || w.r < v.r - 1 || w.b < v.b - 1)) cut = what;
      v = w;
    };
    for (const c of clipsOf(n)) meet(boxOf(c.a), c.x, c.y, c);
    meet(windowBox(), true, true, 'window');
    return { whole: r, v, cut, area: Math.max(0, v.r - v.l) * Math.max(0, v.b - v.t) };
  };
`;

export const PERSON_VIEW = `((el) => {
${SIGHT_PARTS}
  /** Scrolls a box a person can scroll by as little as brings n's box inside it, as a wheel over it would. */
  const nudge = (scroller, n, box) => {
    const r = n.getBoundingClientRect();
    if (r.top < box.t) scroller.scrollTop -= box.t - r.top;
    else if (r.bottom > box.b) scroller.scrollTop += Math.min(r.bottom - box.b, r.top - box.t);
    if (r.left < box.l) scroller.scrollLeft -= box.l - r.left;
    else if (r.right > box.r) scroller.scrollLeft += Math.min(r.right - box.r, r.left - box.l);
  };
  for (const c of clipsOf(el)) {
    const a = c.a;
    const can = (c.scrollY && a.scrollHeight > a.clientHeight + 1) || (c.scrollX && a.scrollWidth > a.clientWidth + 1);
    if (!can || inert(a) || seen(a).area < 1) continue;
    nudge(a, el, boxOf(a));
  }
  const page = doc.scrollingElement || doc.documentElement;
  if (page.scrollHeight > win.innerHeight + 1 || page.scrollWidth > win.innerWidth + 1) {
    const r = el.getBoundingClientRect();
    let dy = 0;
    if (r.top < 0) dy = r.top;
    else if (r.bottom > win.innerHeight) dy = Math.min(r.bottom - win.innerHeight, r.top);
    if (dy !== 0) win.scrollBy(0, dy);
  }
  const s = seen(el);
  const size = Math.round(s.whole.width) + 'x' + Math.round(s.whole.height) + ' at ' + JSON.stringify({ x: Math.round(s.whole.left), y: Math.round(s.whole.top) });
  if (s.cut === 'window') return { hidden: label(el) + ' (' + size + ') is not inside the window of ' + win.innerWidth + 'x' + win.innerHeight + ', and nothing a person can scroll brings it in' };
  if (s.cut !== null) {
    const o = css(s.cut.a);
    return { hidden: label(el) + ' (' + size + ') is cut off by ' + name(s.cut.a) + ' (overflow ' + o.overflowX + ' ' + o.overflowY + (o.contain !== 'none' ? ', contain ' + o.contain : '') + '), which a person cannot scroll to show it' + (inert(s.cut.a) ? ' (it is inert)' : '') };
  }
  const x = (s.v.l + s.v.r) / 2;
  const y = (s.v.t + s.v.b) / 2;
  let hit = doc.elementFromPoint(x, y);
  while (hit && hit.shadowRoot) { const inner = hit.shadowRoot.elementFromPoint(x, y); if (!inner || inner === hit) break; hit = inner; }
  let on = false;
  for (let h = hit; h; h = up(h)) if (h === el) { on = true; break; }
  // A control drawn by the parts of its label (a switch's track over its input): a press there is a press of the control.
  if (!on) for (let h = hit; h; h = up(h)) if (h.tagName === 'LABEL' && h.control === el) { on = true; break; }
  if (!on) return { hidden: label(el) + ' (' + size + ') is under ' + (hit === null ? 'nothing of the page' : label(hit)) + ' at its center' };
  return { x, y };
})`;

/**
 * The source of a function of one element, to be called in the page: null
 * when a person sees the whole of it as the page is now, without scrolling
 * anything, and nothing is drawn over its center; else words that say what
 * cuts it or covers it.
 */
export const PERSON_SEES = `((el) => {
${SIGHT_PARTS}
  const s = seen(el);
  if (s.cut === null) {
    const x = (s.v.l + s.v.r) / 2;
    const y = (s.v.t + s.v.b) / 2;
    let hit = doc.elementFromPoint(x, y);
    while (hit && hit.shadowRoot) { const inner = hit.shadowRoot.elementFromPoint(x, y); if (!inner || inner === hit) break; hit = inner; }
    for (let h = hit; h; h = up(h)) if (h === el) return null;
    return label(el) + ' is under ' + (hit === null ? 'nothing of the page' : label(hit)) + ' at its center';
  }
  const what = label(el) + ' (' + Math.round(s.whole.height) + ' high at ' + Math.round(s.whole.top) + ', ' + Math.round(s.v.b - s.v.t) + ' of it seen)';
  return s.cut === 'window' ? what + ' runs past the window of ' + win.innerWidth + 'x' + win.innerHeight : what + ' is cut off by ' + name(s.cut.a);
})`;

/** Whether what an aim found is a point to press, rather than words that say why a person cannot. */
export function isPoint(v: unknown): v is { x: number; y: number } {
  return typeof v === 'object' && v !== null && typeof (v as { x?: unknown }).x === 'number' && typeof (v as { y?: unknown }).y === 'number';
}

/** The words of an aim that found the element where a person cannot press it, else undefined. */
export function hiddenWhy(v: unknown): string | undefined {
  return typeof v === 'object' && v !== null && typeof (v as { hidden?: unknown }).hidden === 'string' ? (v as { hidden: string }).hidden : undefined;
}

/** The source of an expression that finds the enabled, drawn button (or role button) with exactly this text, shadow roots included, and aims at it as a person does: a point, `{ hidden }`, or null when there is none. */
export function personButton(label: string): string {
  return `(() => { const all = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { all.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(document); const want = ${JSON.stringify(label)}; const t = (b) => (b.innerText || b.textContent || '').replace(/\\s+/g, ' ').trim(); const b = all.find((b) => b.matches('button, [role=button]') && !b.disabled && t(b) === want && b.getClientRects().length > 0); if (!b) return null; return ${PERSON_VIEW}(b); })()`;
}
