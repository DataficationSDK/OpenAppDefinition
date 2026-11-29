/**
 * The diagram control: boxes and the connections between them, laid out by
 * the host (see diagram-layout.ts) for the width it is given and again when
 * that width changes. Boxes are buttons over a drawing of bands, lines and
 * line labels: pressing one selects it, pressing it again or pressing empty
 * space clears the selection, and the arrow keys move between boxes. The
 * selected box is ringed and what it connects to stays strong; with
 * `highlight`, what it names stays strong; the rest is dimmed.
 *
 * Every text is measured in the design's font and wrapped or cut by the
 * layout; the whole text is in each box's accessible name and in the list
 * offered under the drawing, which says the same in words.
 */
import { clean, setAttr, setStyle } from '../dom.ts';
import type { ViewNode } from '@openappdefinition/view';
import type { ControlRenderer } from '../paint/types.ts';
import { field, isPlain, list, records, str } from '../paint/tree.ts';
import { labelOf, setText } from './common.ts';
import { cardHeading, headerActions, ownName, place } from './header.ts';
import { DIAGRAM_SIZES, diagramParts, layoutDiagram } from './diagram-layout.ts';
import type { BoxKind, DiagramInput, DiagramLayout, DiagramParts, Font, LaidBox, Measure } from './diagram-layout.ts';

const KINDS: readonly BoxKind[] = ['box', 'person', 'store', 'outside'];
const S = DIAGRAM_SIZES;

function inputOf(node: ViewNode): DiagramInput {
  const text = (v: unknown, max: number): string | undefined => (typeof v === 'string' ? clean(v, max) : undefined);
  const boxes = records(list(node.props, 'boxes')).flatMap((b) => {
    const id = b['id'];
    const label = text(b['label'], 300);
    if (typeof id !== 'string' || label === undefined) return [];
    const kind = KINDS.includes(b['kind'] as BoxKind) ? (b['kind'] as BoxKind) : 'box';
    return [{ id, label, detail: text(b['detail'], 300), group: typeof b['group'] === 'string' ? b['group'] : undefined, kind }];
  });
  const connections = records(list(node.props, 'connections')).flatMap((c) => {
    if (typeof c['from'] !== 'string' || typeof c['to'] !== 'string') return [];
    return [{ from: c['from'], to: c['to'], label: text(c['label'], 200), id: typeof c['id'] === 'string' ? c['id'] : undefined, style: c['style'] === 'dashed' ? ('dashed' as const) : ('solid' as const), arrows: c['arrows'] === 'both' ? ('both' as const) : c['arrows'] === 'none' ? ('none' as const) : ('forward' as const) }];
  });
  const groups = records(list(node.props, 'groups')).flatMap((g) => (typeof g['id'] === 'string' && typeof g['label'] === 'string' ? [{ id: g['id'], label: clean(g['label'], 200) }] : []));
  return { boxes, connections, groups };
}

/** What the presenter left out, from its display; the painter's own count when the tree does not say. */
function leftOutOf(node: ViewNode, own: DiagramParts['leftOut']): DiagramParts['leftOut'] {
  const d = field(node.display, 'leftOut');
  const n = (k: string): number => {
    const v = field(d, k);
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0;
  };
  return isPlain(d) ? { boxes: n('boxes') + own.boxes, connections: n('connections') + own.connections, groups: n('groups') + own.groups } : own;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export const diagram: ControlRenderer = (ctx) => {
  const { h, s } = ctx.e;
  const titleId = ctx.id('diagram');
  const hintId = ctx.id('diagram-hint');
  const summaryId = ctx.id('diagram-summary');
  const title = h('figcaption', { class: 'oad-c-chart-title oad-c-diagram-title', attrs: { id: titleId, dir: 'auto' } });
  // As the app's card, the title's words are the page's heading, inside the caption.
  const heading = h('span', { attrs: { dir: 'auto' } });
  // The title's line: what a person can do with the diagram (its actions slot) is drawn at its trailing end.
  const head = h('div', { class: 'oad-c-diagram-top' }, title);
  const actions = headerActions(ctx, () => (title.hidden ? null : title));
  const stage = h('div', { class: 'oad-c-diagram-stage' });
  const plot = h('div', { class: 'oad-c-diagram-plot', attrs: { role: 'group', 'aria-roledescription': 'diagram', 'aria-labelledby': titleId } }, stage);
  const summary = h('p', { class: 'oad-visually-hidden', attrs: { id: summaryId } });
  const live = h('p', { class: 'oad-visually-hidden', attrs: { 'aria-live': 'polite' } });
  const hint = h('p', { class: 'oad-help oad-small oad-c-diagram-hint', attrs: { id: hintId } }, 'Use the arrow keys to move between boxes, Enter to select one and Escape to clear the selection.');
  const note = h('p', { class: 'oad-small oad-muted oad-c-diagram-note', attrs: { hidden: true } });
  const listBody = h('div', { class: 'oad-c-diagram-words' });
  const details = h('details', { class: 'oad-c-chart-data oad-c-diagram-list' }, h('summary', null, 'Show as list'), listBody);
  const empty = h('p', { class: 'oad-c-empty oad-muted', attrs: { hidden: true } }, 'There is nothing in this diagram yet.');
  const element = h('figure', { class: 'oad-c-chart oad-c-diagram' }, head, plot, empty, note, summary, live, hint, details);

  let node: ViewNode | undefined;
  let input: DiagramInput = { boxes: [], connections: [], groups: [] };
  let layout: DiagramLayout | undefined;
  let drawnKey = '';
  let width = 0;
  let selected: string | null = null;
  let active: string | null = null;
  const boxEls = new Map<string, HTMLButtonElement>();
  const linkEls: { el: SVGGElement; tag: HTMLElement | null; from: string; to: string; id: string | null }[] = [];
  const bandEls: HTMLElement[] = [];

  // Text is measured in the design's own font, in the sizes the stylesheet gives the diagram.
  const family = (): string => ctx.fontFamily('body');
  const FONTS: Record<Font, string> = { label: `600 ${S.labelSize}px`, detail: `400 ${S.detailSize}px`, tag: `500 ${S.tagSize}px`, band: `600 ${S.bandSize}px` };
  const SIZES: Record<Font, number> = { label: S.labelSize, detail: S.detailSize, tag: S.tagSize, band: S.bandSize };
  let pen: CanvasRenderingContext2D | null | undefined;
  const widths = new Map<string, number>();
  const measure: Measure = (text, font) => {
    const key = `${font}\u0000${text}`;
    const known = widths.get(key);
    if (known !== undefined) return known;
    if (pen === undefined) {
      try {
        pen = h('canvas', null).getContext('2d');
      } catch {
        pen = null;
      }
    }
    let w: number | undefined;
    if (pen !== null && pen !== undefined) {
      pen.font = `${FONTS[font]} ${family()}`;
      const m = pen.measureText(text).width;
      if (Number.isFinite(m) && (m > 0 || text === '')) w = m;
    }
    // Without a way to measure, an estimate a little wider than most fonts set the text.
    if (w === undefined) w = [...text].length * SIZES[font] * (font === 'label' || font === 'band' ? 0.6 : 0.56);
    if (widths.size > 4000) widths.clear();
    widths.set(key, w);
    return w;
  };

  const can = (): boolean => ctx.can('select');
  const choose = (id: string | null): void => {
    if (!can()) return;
    if (id === null && selected === null) return;
    void ctx.event('select', { id });
  };

  const nameOf = (b: LaidBox, l: DiagramLayout): string => {
    const label = (id: string): string => l.boxes.find((x) => x.id === id)?.label ?? id;
    const words: string[] = [];
    for (const c of l.connections) {
      const tail = c.label === '' ? '' : ` (${c.label})`;
      if (c.from === b.id && c.to === b.id) words.push(`to itself${tail}`);
      else if (c.from === b.id) words.push(`${c.arrows === 'both' ? 'with' : c.arrows === 'none' ? 'linked to' : 'to'} ${label(c.to)}${tail}`);
      else if (c.to === b.id) words.push(`${c.arrows === 'both' ? 'with' : c.arrows === 'none' ? 'linked to' : 'from'} ${label(c.from)}${tail}`);
    }
    const group = b.group === null ? undefined : input.groups?.find((g) => g.id === b.group)?.label;
    const kind = b.kind === 'person' ? ', a person' : b.kind === 'store' ? ', where data is kept' : b.kind === 'outside' ? ', outside the system' : '';
    const parts = [`${b.label}${b.detail === '' ? '' : `, ${b.detail}`}${kind}${group === undefined ? '' : `, in ${group}`}.`];
    if (words.length > 0) parts.push(`Connects ${words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`}.`);
    return parts.join(' ');
  };

  const colorOf = (c: number): string => (c >= 0 ? ctx.colorVar(`category${(c % 8) + 1}`, '--oad-ui-accent') : c === -1 ? 'var(--oad-ui-outline)' : ctx.colorVar('category1', '--oad-ui-accent'));

  const draw = (): void => {
    if (node === undefined) return;
    const w = Math.max(240, Math.round(width || 720));
    const key = `${w}\u0000${JSON.stringify(input)}`;
    if (key === drawnKey && layout !== undefined) return;
    const hadFocus = [...boxEls.entries()].find(([, el]) => el === ctx.document.activeElement || el.matches?.(':focus'))?.[0];
    drawnKey = key;
    layout = layoutDiagram(input, w, measure);
    const l = layout;
    stage.replaceChildren();
    boxEls.clear();
    linkEls.length = 0;
    bandEls.length = 0;
    setStyle(stage, 'height', `${l.height}px`);
    setAttr(plot, 'hidden', l.boxes.length === 0);
    setAttr(empty, 'hidden', l.boxes.length > 0);
    setAttr(plot, 'data-narrow', l.narrow);
    setAttr(plot, 'data-banded', l.bands.length > 0);
    const names: HTMLElement[] = [];
    for (const band of l.bands) {
      const el = h('div', { class: 'oad-c-diagram-band', attrs: { 'aria-hidden': 'true', 'data-unnamed': band.color < 0 }, styles: { width: `${band.w}px`, height: `${band.h}px`, transform: `translate(${band.x}px, ${band.y}px)`, '--oad-dg-color': colorOf(band.color) } });
      // The name is drawn over the lines, on its band's own tint, so a line that passes behind it never runs through its words.
      if (band.name !== null) names.push(h('span', { class: 'oad-c-diagram-band-name', attrs: { dir: 'auto', 'aria-hidden': 'true' }, styles: { width: `${Math.ceil(band.name.w) + 10}px`, transform: `translate(${band.name.x - 5}px, ${band.name.y}px)`, '--oad-dg-color': colorOf(band.color) } }, band.name.lines.map((t) => h('span', null, t))));
      bandEls.push(el);
      stage.append(el);
    }
    const svg = s('svg', { class: 'oad-c-diagram-lines', attrs: { width: l.width, height: l.height, viewBox: `0 0 ${l.width} ${l.height}`, focusable: 'false', 'aria-hidden': 'true' } });
    const tags: HTMLElement[] = [];
    for (const c of l.connections) {
      const g = s('g', { class: 'oad-c-diagram-link', attrs: { 'data-style': c.style } }, s('path', { class: 'oad-c-diagram-line', attrs: { d: c.path } }), c.heads === '' ? null : s('path', { class: 'oad-c-diagram-head', attrs: { d: c.heads } }));
      svg.append(g);
      let tag: HTMLElement | null = null;
      if (c.tag !== null) {
        tag = h('span', { class: 'oad-c-diagram-tag', attrs: { 'aria-hidden': 'true', dir: 'auto' }, styles: { width: `${c.tag.w}px`, height: `${c.tag.h}px`, transform: `translate(${c.tag.x}px, ${c.tag.y}px)` } }, c.tag.text);
        tags.push(tag);
      }
      linkEls.push({ el: g, tag, from: c.from, to: c.to, id: c.id });
    }
    stage.append(svg, ...names, ...tags);
    for (const b of l.boxes) {
      const shape =
        b.kind === 'store'
          ? s(
              'svg',
              { class: 'oad-c-diagram-shape', attrs: { width: b.w, height: b.h, viewBox: `0 0 ${b.w} ${b.h}`, focusable: 'false', 'aria-hidden': 'true' } },
              s('path', { class: 'oad-c-diagram-body', attrs: { d: cylinder(b.w, b.h) } }),
              s('ellipse', { class: 'oad-c-diagram-rim', attrs: { cx: b.w / 2, cy: S.storeRim / 2 + 1, rx: b.w / 2 - 1, ry: S.storeRim / 2 } }),
            )
          : null;
      const glyph = b.kind === 'person' ? ctx.icon('user') : null;
      if (glyph !== null) glyph.classList.add('oad-c-diagram-glyph');
      const el = h(
        'button',
        {
          class: 'oad-c-diagram-box',
          attrs: { type: 'button', 'data-kind': b.kind, 'data-id': b.id, 'data-unnamed': b.color === -1, 'aria-label': nameOf(b, l), tabindex: -1 },
          styles: { width: `${b.w}px`, height: `${b.h}px`, transform: `translate(${b.x}px, ${b.y}px)`, '--oad-dg-color': colorOf(b.color) },
        },
        shape,
        glyph,
        h('span', { class: 'oad-c-diagram-text', attrs: { 'aria-hidden': 'true' } }, b.lines.map((t) => h('span', { class: 'oad-c-diagram-label', attrs: { dir: 'auto' } }, t)), b.detailLines.map((t) => h('span', { class: 'oad-c-diagram-detail', attrs: { dir: 'auto' } }, t))),
      );
      boxEls.set(b.id, el);
      stage.append(el);
    }
    drawList(l);
    mark();
    if (hadFocus !== undefined) boxEls.get(hadFocus)?.focus({ preventScroll: true });
  };

  /** Who stays strong: what highlight names, and the selected box with what it connects to. */
  const mark = (): void => {
    const highlight = list(node?.props ?? {}, 'highlight').filter((x): x is string => typeof x === 'string');
    const named = new Set(highlight);
    const strongBoxes = new Set<string>();
    const strongLinks = new Set<number>();
    for (const id of highlight) if (boxEls.has(id)) strongBoxes.add(id);
    linkEls.forEach((link, i) => {
      if (link.id !== null ? named.has(link.id) : named.has(link.from) && named.has(link.to)) strongLinks.add(i);
    });
    const sel = selected !== null && boxEls.has(selected) ? selected : null;
    if (sel !== null) {
      strongBoxes.add(sel);
      linkEls.forEach((link, i) => {
        if (link.from === sel || link.to === sel) {
          strongLinks.add(i);
          strongBoxes.add(link.from);
          strongBoxes.add(link.to);
        }
      });
    }
    const focus = named.size > 0 || sel !== null;
    setAttr(plot, 'data-focus', focus);
    for (const [id, el] of boxEls) {
      setAttr(el, 'data-strong', focus && strongBoxes.has(id));
      setAttr(el, 'data-selected', id === sel);
      setAttr(el, 'aria-pressed', id === sel ? 'true' : 'false');
      setAttr(el, 'aria-disabled', can() ? null : 'true');
    }
    linkEls.forEach((link, i) => {
      setAttr(link.el, 'data-strong', focus && strongLinks.has(i));
      if (link.tag !== null) setAttr(link.tag, 'data-strong', focus && strongLinks.has(i));
    });
    // One tab stop: the selected box, else the box last moved to, else the first.
    const stop = sel ?? (active !== null && boxEls.has(active) ? active : layout?.boxes[0]?.id ?? null);
    for (const [id, el] of boxEls) setAttr(el, 'tabindex', id === stop ? 0 : -1);
  };

  const drawList = (l: DiagramLayout): void => {
    listBody.replaceChildren();
    const label = (id: string): string => l.boxes.find((x) => x.id === id)?.label ?? id;
    const item = (b: LaidBox): HTMLElement => {
      const words: string[] = [];
      for (const c of l.connections) {
        const tail = c.label === '' ? '' : `: ${c.label}`;
        if (c.from === b.id && c.to === b.id) words.push(`To itself${tail}`);
        else if (c.from === b.id) words.push(`${c.arrows === 'both' ? 'With' : c.arrows === 'none' ? 'Linked to' : 'To'} ${label(c.to)}${tail}`);
        else if (c.to === b.id) words.push(`${c.arrows === 'both' ? 'With' : c.arrows === 'none' ? 'Linked to' : 'From'} ${label(c.from)}${tail}`);
      }
      const kind = b.kind === 'person' ? 'A person' : b.kind === 'store' ? 'Keeps data' : b.kind === 'outside' ? 'Outside the system' : null;
      return h(
        'li',
        null,
        h('span', { class: 'oad-strong', attrs: { dir: 'auto' } }, b.label),
        b.detail === '' ? null : h('span', { class: 'oad-muted', attrs: { dir: 'auto' } }, ` ${b.detail}`),
        kind === null ? null : h('span', { class: 'oad-muted' }, ` (${kind})`),
        words.length === 0 ? null : h('ul', null, words.map((t) => h('li', { attrs: { dir: 'auto' } }, t))),
      );
    };
    if (l.bands.length > 0) {
      for (const band of l.bands) {
        const boxes = l.boxes.filter((b) => b.group === band.id);
        listBody.append(h('h4', { class: 'oad-c-diagram-words-head', attrs: { dir: 'auto' } }, band.id === null ? 'Not in a group' : band.label), h('ul', null, boxes.map(item)));
      }
    } else listBody.append(h('ul', null, l.boxes.map(item)));
  };

  // Moving with the keys: along a row, to the nearest box of the next row up or down, to the first and the last.
  const move = (from: string, key: string): string | undefined => {
    const l = layout;
    if (l === undefined) return undefined;
    const order = [...l.boxes].sort((a, b) => a.row - b.row || a.x - b.x);
    const at = order.findIndex((b) => b.id === from);
    const cur = order[at];
    if (cur === undefined) return order[0]?.id;
    switch (key) {
      case 'ArrowRight':
        return order[Math.min(order.length - 1, at + 1)]?.id;
      case 'ArrowLeft':
        return order[Math.max(0, at - 1)]?.id;
      case 'Home':
        return order[0]?.id;
      case 'End':
        return order[order.length - 1]?.id;
      case 'ArrowDown':
      case 'ArrowUp': {
        const step = key === 'ArrowDown' ? 1 : -1;
        const rows = [...new Set(order.map((b) => b.row))];
        const ri = rows.indexOf(cur.row) + step;
        const row = rows[ri];
        if (row === undefined) return cur.id;
        const mid = cur.x + cur.w / 2;
        return order.filter((b) => b.row === row).reduce((best, b) => (Math.abs(b.x + b.w / 2 - mid) < Math.abs(best.x + best.w / 2 - mid) ? b : best)).id;
      }
      default:
        return undefined;
    }
  };

  plot.addEventListener('keydown', (event) => {
    const target = (event.target as Element | null)?.closest?.('.oad-c-diagram-box');
    const id = target?.getAttribute('data-id') ?? null;
    if (event.key === 'Escape') {
      if (selected !== null) {
        event.preventDefault();
        choose(null);
      }
      return;
    }
    if (id === null) return;
    const next = move(id, event.key);
    if (next === undefined) return;
    event.preventDefault();
    active = next;
    mark();
    boxEls.get(next)?.focus();
  });
  stage.addEventListener('click', (event) => {
    const box = (event.target as Element | null)?.closest?.('.oad-c-diagram-box');
    const id = box?.getAttribute('data-id') ?? null;
    if (id !== null) active = id;
    choose(id);
  });
  plot.addEventListener('focusin', (event) => {
    const id = (event.target as Element | null)?.closest?.('.oad-c-diagram-box')?.getAttribute('data-id');
    if (typeof id === 'string') active = id;
  });

  const Observer = (ctx.document.defaultView as unknown as { ResizeObserver?: typeof ResizeObserver } | null)?.ResizeObserver;
  const observer =
    Observer === undefined
      ? undefined
      : new Observer(() => {
          const w = Math.round(plot.clientWidth);
          if (w > 0 && Math.abs(w - width) > 1) {
            width = w;
            draw();
          }
        });
  observer?.observe(plot);
  // Once the design's fonts have loaded, text is measured again in them.
  const fonts = (ctx.document as Document & { fonts?: FontFaceSet }).fonts;
  let disposed = false;
  const again = (): void => {
    if (disposed) return;
    widths.clear();
    drawnKey = '';
    draw();
  };
  try {
    if (fonts !== undefined) void Promise.all((Object.keys(FONTS) as Font[]).map((f) => fonts.load(`${FONTS[f]} ${family()}`))).then(again, again);
    fonts?.addEventListener?.('loadingdone', again);
  } catch {
    // Fonts that cannot be watched leave the first measures in place.
  }

  return {
    element,
    update(next) {
      node = next;
      input = inputOf(next);
      const name = labelOf(next);
      // As the app's card, the head shows the view's title as the page's heading, and the figure is only the card
      // around it: the label stays the accessible name of the plot.
      const cardTitle = ctx.card?.() ?? null;
      const card = cardTitle !== null;
      if (card) {
        setText(heading, cardTitle);
        if (heading.parentNode !== title) title.replaceChildren(heading);
      } else setText(title, name);
      cardHeading(heading, card);
      setAttr(title, 'hidden', (cardTitle ?? name) === '');
      setAttr(plot, 'aria-labelledby', card ? null : titleId);
      setAttr(plot, 'aria-label', card ? ownName(name, cardTitle) : null);
      setAttr(element, 'role', card ? 'none' : null);
      setAttr(element, 'data-app-card', card);
      const acts = actions.update(next, cardTitle ?? name);
      place(actions, head, title, acts);
      head.classList.toggle('oad-c-headline', acts);
      const before = selected;
      const sel = next.props['selected'];
      selected = typeof sel === 'string' ? sel : null;
      const sum = clean(str(next.props, 'summary') ?? '', 1000);
      setText(summary, sum);
      setAttr(plot, 'aria-describedby', [sum === '' ? null : summaryId, input.boxes.length > 0 ? hintId : null].filter((x) => x !== null).join(' ') || null);
      setAttr(hint, 'hidden', input.boxes.length === 0);
      setAttr(element, 'data-disabled', next.disabled);
      setAttr(plot, 'data-selectable', can());
      if (width === 0) width = Math.round(plot.clientWidth) || 720;
      draw();
      mark();
      const out = leftOutOf(next, diagramParts(input).leftOut);
      const words = [out.boxes > 0 ? plural(out.boxes, 'box', 'boxes') : '', out.connections > 0 ? plural(out.connections, 'connection', 'connections') : '', out.groups > 0 ? plural(out.groups, 'group', 'groups') : ''].filter((x) => x !== '');
      setText(note, words.length === 0 ? '' : `${words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`} are not shown. A diagram shows at most 60 boxes, 120 connections and 12 groups.`);
      setAttr(note, 'hidden', words.length === 0);
      setAttr(details, 'hidden', input.boxes.length === 0);
      if (before !== selected && layout !== undefined) {
        const b = layout.boxes.find((x) => x.id === selected);
        setText(live, b !== undefined ? `${b.label} selected.` : before !== null ? 'Selection cleared.' : '');
      }
    },
    dispose() {
      disposed = true;
      observer?.disconnect();
      actions.dispose();
      fonts?.removeEventListener?.('loadingdone', again);
    },
  };
};

/** The outline of a store: a cylinder, its top rim drawn apart. */
function cylinder(w: number, h: number): string {
  const ry = S.storeRim / 2;
  const top = ry + 1;
  const bottom = h - ry - 1;
  const r = (n: number): string => String(Math.round(n * 10) / 10);
  return `M0.5,${r(top)}A${r(w / 2 - 0.5)},${r(ry)} 0 0 1 ${r(w - 0.5)},${r(top)}L${r(w - 0.5)},${r(bottom)}A${r(w / 2 - 0.5)},${r(ry)} 0 0 1 0.5,${r(bottom)}Z`;
}
