/**
 * The chart control, drawn as SVG with the element helper for every kind
 * the contract declares: bar, line, area, pie and scatter. Series colours
 * come from the design's category tokens (or the token a series names);
 * values and axis labels are formatted with `Intl`. Each series also has its
 * own marker shape, so series never differ by colour alone.
 *
 * The plot takes focus as one stop: the arrow keys move among the data
 * points, and Enter picks the focused one when the author handles `select`.
 * The same data is always available as a table below the chart.
 */
import { clean, setAttr } from '../dom.ts';
import type { ViewNode } from '@openappdefinition/view';
import type { ControlRenderer, RenderContext } from '../paint/types.ts';
import { bool, isPlain, list, oneOf, records, str } from '../paint/tree.ts';
import { isIsoDate, isIsoStamp } from '../paint/format.ts';
import { labelOf, setText } from './common.ts';
import { actionNodes, headerActions, place } from './header.ts';

type Kind = 'bar' | 'line' | 'area' | 'pie' | 'scatter';
const KINDS: readonly Kind[] = ['bar', 'line', 'area', 'pie', 'scatter'];

interface Series {
  field: string;
  label: string;
  token: string;
  format: string | undefined;
  currency: string | undefined;
}

interface Data {
  kind: Kind;
  categories: string[];
  xs: (number | undefined)[];
  series: Series[];
  values: (number | undefined)[][];
  stacked: boolean;
  format: unknown;
  currency: unknown;
}

const SHAPES = ['circle', 'square', 'triangle', 'diamond'] as const;
const MAX_POINTS = 2000;

function categoryText(ctx: RenderContext, v: unknown): string {
  if (typeof v === 'string') return isIsoDate(v) ? ctx.format.date(v, 'date') : isIsoStamp(v) ? ctx.format.date(v, 'datetime') : clean(v, 120);
  if (typeof v === 'number' && Number.isFinite(v)) return ctx.format.number(v, 'plain');
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  return '';
}

function dataOf(ctx: RenderContext, node: ViewNode): Data {
  const kind = oneOf(node.props['kind'], KINDS, 'bar');
  const items = list(node.props, 'items').slice(0, MAX_POINTS);
  const category = str(node.props, 'category');
  const series = records(list(node.props, 'series'))
    .filter((s) => typeof s['field'] === 'string')
    .slice(0, 24)
    .map((s, i) => ({ field: s['field'] as string, label: clean(typeof s['label'] === 'string' ? s['label'] : (s['field'] as string), 120), token: typeof s['color'] === 'string' ? s['color'] : `category${(i % 8) + 1}`, format: typeof s['format'] === 'string' ? s['format'] : undefined, currency: typeof s['currency'] === 'string' ? s['currency'] : undefined }));
  const used = kind === 'pie' ? series.slice(0, 1) : series;
  const categories = items.map((it, i) => (category !== undefined && isPlain(it) ? categoryText(ctx, it[category]) : '') || `Item ${i + 1}`);
  const xs = items.map((it) => {
    const v = category !== undefined && isPlain(it) ? it[category] : undefined;
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  });
  const values = items.map((it) => used.map((s) => {
    const v = isPlain(it) ? it[s.field] : undefined;
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  }));
  return { kind, categories, xs, series: used, values, stacked: bool(node.props, 'stacked') && (kind === 'bar' || kind === 'area'), format: node.props['format'], currency: node.props['currency'] };
}

/** A round step for about `count` ticks across a range. */
function niceStep(range: number, count: number): number {
  if (!(range > 0)) return 1;
  const raw = range / count;
  const p = 10 ** Math.floor(Math.log10(raw));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}

function niceDomain(lo: number, hi: number): { min: number; max: number; step: number } {
  if (lo === hi) {
    hi = lo === 0 ? 1 : lo > 0 ? lo * 1.2 : 0;
    lo = lo < 0 ? lo * 1.2 : 0;
  }
  const step = niceStep(hi - lo, 4);
  return { min: Math.floor(lo / step) * step, max: Math.ceil(hi / step) * step, step };
}

const r1 = (n: number): number => Math.round(n * 10) / 10;

export const chart: ControlRenderer = (ctx) => {
  const { h, s } = ctx.e;
  const captionId = ctx.id('chart');
  const caption = h('figcaption', { class: 'oad-c-chart-title', attrs: { id: captionId, dir: 'auto' } });
  const legend = h('ul', { class: 'oad-c-legend', attrs: { 'aria-label': 'Legend' } });
  const hintId = ctx.id('chart-hint');
  // How to use the plot's keys is read with it, and shown only while the plot has keyboard focus: it is the host's help, not the app's content.
  const plot = h('div', { class: 'oad-c-chart-plot', attrs: { role: 'group', 'aria-roledescription': 'chart', 'aria-labelledby': captionId, 'aria-describedby': hintId, tabindex: 0 } });
  const live = h('p', { class: 'oad-visually-hidden', attrs: { 'aria-live': 'polite' } });
  const hint = h('p', { class: 'oad-help oad-small oad-c-chart-hint', attrs: { id: hintId } });
  const tableBody = h('tbody', null);
  const tableHead = h('tr', null);
  const dataTable = h('table', { class: 'oad-c-table-grid oad-c-chart-table' }, h('thead', null, tableHead), tableBody);
  const details = h('details', { class: 'oad-c-chart-data' }, h('summary', null, 'Show the data as a table'), h('div', { class: 'oad-c-table-wrap' }, dataTable));
  const empty = h('p', { class: 'oad-c-empty oad-muted', attrs: { hidden: true } }, 'There is no data to show.');
  // The value under the pointer, or at the keyboard's place, next to its mark. Assistive technology hears it through the live region.
  const tip = h('div', { class: 'oad-c-chart-tip', attrs: { 'aria-hidden': 'true', hidden: true } });
  const element = h('figure', { class: 'oad-c-chart' }, caption, legend, plot, empty, live, hint, details);
  // With actions the caption holds the title and the actions on one line; the chart and its plot are named by the title alone.
  const titleId = ctx.id('chart-title');
  const titleText = h('span', { class: 'oad-c-chart-name', attrs: { id: titleId, dir: 'auto' } });
  const actions = headerActions(ctx, () => (titleText.parentNode === caption && titleText.textContent !== '' ? titleText : null));
  let data: Data | undefined;
  let active: { i: number; s: number } | undefined;
  let width = 0;
  let selectable = false;
  const marks = new Map<string, SVGElement>();

  const markId = (i: number, si: number): string => `${captionId}-m${i}-${si}`;
  // A series' own format comes first, then the chart's.
  const valueText = (v: number | undefined, si?: number): string => {
    if (v === undefined) return 'no value';
    const series = si === undefined ? undefined : data?.series[si];
    return ctx.format.number(v, series?.format ?? data?.format, series?.currency ?? data?.currency ?? ctx.currency, { maximumFractionDigits: 2 });
  };
  const pointWords = (i: number, si: number): string => {
    if (data === undefined) return '';
    const v = data.values[i]?.[si];
    const series = data.series[si];
    if (data.kind === 'pie') {
      const total = data.values.reduce((a, row) => a + Math.max(0, row[0] ?? 0), 0);
      const share = total > 0 && v !== undefined ? ` (${ctx.format.number(Math.max(0, v) / total, 'percent', undefined, { maximumFractionDigits: 0 })})` : '';
      return `${data.categories[i] ?? ''}: ${valueText(v, si)}${share}`;
    }
    if (data.kind === 'scatter') return `${series?.label ?? ''}: ${valueText(data.xs[i])}, ${valueText(v, si)}`;
    return `${data.categories[i] ?? ''}, ${series?.label ?? ''}: ${valueText(v, si)}`;
  };

  const colorOf = (si: number): string => ctx.colorVar(data?.series[si]?.token, '--oad-ui-accent');
  const pieColor = (i: number): string => ctx.colorVar(`category${(i % 8) + 1}`, '--oad-ui-accent');

  const marker = (shape: (typeof SHAPES)[number], x: number, y: number, size: number, cls: string, id: string, color: string, label: string): SVGElement => {
    const common = { class: ['oad-c-mark', cls], styles: { fill: color }, attrs: { id, role: 'img', 'aria-label': label } };
    let el: SVGElement;
    switch (shape) {
      case 'square':
        el = s('rect', { ...common, attrs: { ...common.attrs, x: r1(x - size), y: r1(y - size), width: r1(size * 2), height: r1(size * 2) } });
        break;
      case 'triangle':
        el = s('polygon', { ...common, attrs: { ...common.attrs, points: `${r1(x)},${r1(y - size * 1.2)} ${r1(x + size * 1.1)},${r1(y + size * 0.8)} ${r1(x - size * 1.1)},${r1(y + size * 0.8)}` } });
        break;
      case 'diamond':
        el = s('polygon', { ...common, attrs: { ...common.attrs, points: `${r1(x)},${r1(y - size * 1.3)} ${r1(x + size * 1.3)},${r1(y)} ${r1(x)},${r1(y + size * 1.3)} ${r1(x - size * 1.3)},${r1(y)}` } });
        break;
      default:
        el = s('circle', { ...common, attrs: { ...common.attrs, cx: r1(x), cy: r1(y), r: r1(size) } });
    }
    el.append(s('title', null, label));
    return el;
  };

  const draw = (): void => {
    plot.replaceChildren();
    marks.clear();
    if (data === undefined || data.categories.length === 0 || data.series.length === 0) {
      setAttr(plot, 'hidden', true);
      setAttr(empty, 'hidden', false);
      return;
    }
    setAttr(plot, 'hidden', false);
    setAttr(empty, 'hidden', true);
    const W = Math.max(240, Math.round(width || 600));
    const d = data;
    if (d.kind === 'pie') {
      drawPie(W, d);
      return;
    }
    const H = Math.round(Math.min(360, Math.max(220, W * 0.45)));
    const n = d.categories.length;
    // The value range, with stacks summed.
    let lo = 0;
    let hi = 0;
    for (const row of d.values) {
      if (d.stacked) {
        let pos = 0;
        let neg = 0;
        for (const v of row) if (v !== undefined) (v >= 0 ? (pos += v) : (neg += v));
        hi = Math.max(hi, pos);
        lo = Math.min(lo, neg);
      } else for (const v of row) if (v !== undefined) ((hi = Math.max(hi, v)), (lo = Math.min(lo, v)));
    }
    const dom = niceDomain(lo, hi);
    const ticks: number[] = [];
    for (let t = dom.min; t <= dom.max + dom.step / 2; t += dom.step) ticks.push(Number(t.toPrecision(12)));
    const tickText = (t: number): string => ctx.format.number(t, d.format, d.currency ?? ctx.currency, { maximumFractionDigits: 2, compact: Math.abs(dom.max) >= 10000 || Math.abs(dom.min) >= 10000 });
    const left = Math.min(90, 12 + Math.max(...ticks.map((t) => tickText(t).length)) * 7.5);
    const band0 = (W - left - 12) / Math.max(1, n);
    // Category names are turned only when the longest would not fit under its own bar.
    const longest = Math.max(0, ...d.categories.map((c) => [...c].length));
    const rotate = d.kind !== 'scatter' && Math.min(longest, 16) * 7 > band0 - 6;
    const bottom = rotate ? 70 : 34;
    const top = 12;
    const plotW = W - left - 12;
    const plotH = H - top - bottom;
    const y = (v: number): number => top + plotH - ((v - dom.min) / (dom.max - dom.min || 1)) * plotH;
    let xMin = 0;
    let xMax = 1;
    let xDom = { min: 0, max: 1, step: 1 };
    if (d.kind === 'scatter') {
      const xsv = d.xs.filter((x): x is number => x !== undefined);
      xMin = Math.min(...xsv, 0);
      xMax = Math.max(...xsv, 1);
      xDom = niceDomain(xMin, xMax);
    }
    const band = plotW / Math.max(1, n);
    const xCat = (i: number): number => left + band * (i + 0.5);
    const xNum = (v: number): number => left + ((v - xDom.min) / (xDom.max - xDom.min || 1)) * plotW;

    const svg = s('svg', { class: 'oad-c-chart-svg', attrs: { viewBox: `0 0 ${W} ${H}`, width: W, height: H, focusable: 'false' } });
    const grid = s('g', { class: 'oad-c-chart-grid' });
    for (const t of ticks) {
      const yy = r1(y(t));
      grid.append(s('line', { attrs: { x1: left, x2: W - 12, y1: yy, y2: yy } }));
      grid.append(s('text', { class: 'oad-c-chart-tick', attrs: { x: left - 6, y: yy, 'text-anchor': 'end', 'dominant-baseline': 'middle' } }, tickText(t)));
    }
    svg.append(grid);
    const axis = s('g', { class: 'oad-c-chart-axis' });
    axis.append(s('line', { attrs: { x1: left, x2: W - 12, y1: r1(y(Math.max(dom.min, Math.min(0, dom.max)))), y2: r1(y(Math.max(dom.min, Math.min(0, dom.max)))) } }));
    if (d.kind === 'scatter') {
      for (let t = xDom.min; t <= xDom.max + xDom.step / 2; t += xDom.step) {
        const xx = r1(xNum(t));
        axis.append(s('text', { class: 'oad-c-chart-tick', attrs: { x: xx, y: H - bottom + 18, 'text-anchor': 'middle' } }, ctx.format.number(Number(t.toPrecision(12)), 'plain', undefined, { compact: Math.abs(xDom.max) >= 10000 })));
      }
    } else {
      const longestShown = Math.min(longest, 16);
      const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(plotW / (rotate ? 22 : Math.max(28, Math.min(72, longestShown * 7 + 14)))))));
      const maxChars = rotate ? 14 : Math.max(4, Math.floor(band / 7.5));
      d.categories.forEach((c, i) => {
        if (i % every !== 0) return;
        const label = [...c].length > maxChars ? `${[...c].slice(0, maxChars - 1).join('')}…` : c;
        const xx = r1(xCat(i));
        const yy = H - bottom + 18;
        axis.append(s('text', { class: 'oad-c-chart-tick', attrs: rotate ? { x: xx, y: yy - 6, 'text-anchor': 'end', transform: `rotate(-40 ${xx} ${yy - 6})` } : { x: xx, y: yy, 'text-anchor': 'middle' } }, label));
      });
    }
    svg.append(axis);
    const marksG = s('g', { class: 'oad-c-chart-marks' });
    const m = d.series.length;
    if (d.kind === 'bar') {
      const inner = Math.min(band * 0.7, 56 * (d.stacked ? 1 : m));
      const barW = d.stacked ? inner : inner / m;
      d.values.forEach((row, i) => {
        let pos = 0;
        let neg = 0;
        row.forEach((v, si) => {
          if (v === undefined) return;
          let y0: number;
          let y1: number;
          if (d.stacked) {
            const base = v >= 0 ? pos : neg;
            y0 = y(base);
            y1 = y(base + v);
            if (v >= 0) pos += v;
            else neg += v;
          } else {
            y0 = y(Math.max(dom.min, Math.min(0, dom.max)));
            y1 = y(v);
          }
          const x = left + band * i + (band - inner) / 2 + (d.stacked ? 0 : barW * si);
          const id = markId(i, si);
          // Side by side bars are set apart by a gap; stacked segments by a hairline of the surface.
          const w = Math.max(1, barW - (d.stacked || m === 1 ? 0 : Math.min(2, barW * 0.25)));
          const rect = s('rect', { class: 'oad-c-mark oad-c-bar', styles: { fill: colorOf(si) }, attrs: { id, role: 'img', 'aria-label': pointWords(i, si), x: r1(x), y: r1(Math.min(y0, y1)), width: r1(w), height: r1(Math.max(1, Math.abs(y1 - y0))), rx: d.stacked ? 0 : r1(Math.min(4, w / 4)), 'data-index': i, 'data-series': si } });
          rect.append(s('title', null, pointWords(i, si)));
          marks.set(id, rect);
          marksG.append(rect);
        });
      });
    } else {
      // Line, area and scatter: one path or point set per series.
      const cumulative = d.values.map(() => 0);
      d.series.forEach((_, si) => {
        const color = colorOf(si);
        const pts: { i: number; x: number; y: number; base: number }[] = [];
        d.values.forEach((row, i) => {
          const v = row[si];
          if (v === undefined) return;
          const x = d.kind === 'scatter' ? d.xs[i] : 0;
          if (d.kind === 'scatter' && x === undefined) return;
          const base = d.stacked ? (cumulative[i] as number) : 0;
          const top_ = d.stacked ? base + v : v;
          if (d.stacked) cumulative[i] = top_;
          pts.push({ i, x: d.kind === 'scatter' ? xNum(x as number) : xCat(i), y: y(top_), base: y(d.stacked ? base : Math.max(dom.min, Math.min(0, dom.max))) });
        });
        if (d.kind === 'area' && pts.length > 0) {
          const upper = pts.map((p) => `${r1(p.x)},${r1(p.y)}`).join(' L');
          const lower = [...pts].reverse().map((p) => `${r1(p.x)},${r1(p.base)}`).join(' L');
          marksG.append(s('path', { class: 'oad-c-area', styles: { fill: color }, attrs: { d: `M${upper} L${lower} Z` } }));
        }
        if ((d.kind === 'line' || d.kind === 'area') && pts.length > 1) {
          marksG.append(s('path', { class: 'oad-c-line', styles: { stroke: color }, attrs: { d: `M${pts.map((p) => `${r1(p.x)},${r1(p.y)}`).join(' L')}` } }));
        }
        const shape = SHAPES[si % SHAPES.length] as (typeof SHAPES)[number];
        for (const p of pts) {
          const id = markId(p.i, si);
          const mk = marker(shape, p.x, p.y, d.kind === 'scatter' ? 5 : 4, 'oad-c-point', id, color, pointWords(p.i, si));
          setAttr(mk, 'data-index', p.i);
          setAttr(mk, 'data-series', si);
          marks.set(id, mk);
          marksG.append(mk);
        }
      });
    }
    svg.append(marksG);
    plot.append(svg, tip);
    highlight();
  };

  const drawPie = (W: number, d: Data): void => {
    const size = Math.min(W, 320);
    const H = size;
    const cx = W / 2;
    const cy = H / 2;
    const radius = size / 2 - 8;
    const total = d.values.reduce((a, row) => a + Math.max(0, row[0] ?? 0), 0);
    const svg = s('svg', { class: 'oad-c-chart-svg', attrs: { viewBox: `0 0 ${W} ${H}`, width: W, height: H, focusable: 'false' } });
    const g = s('g', { class: 'oad-c-chart-marks' });
    let angle = -Math.PI / 2;
    d.values.forEach((row, i) => {
      const v = Math.max(0, row[0] ?? 0);
      if (total <= 0 || v <= 0) return;
      const sweep = (v / total) * Math.PI * 2;
      const a0 = angle;
      const a1 = angle + sweep;
      angle = a1;
      const id = markId(i, 0);
      const words = pointWords(i, 0);
      let el: SVGElement;
      if (sweep >= Math.PI * 2 - 1e-6) {
        el = s('circle', { class: 'oad-c-mark oad-c-slice', styles: { fill: pieColor(i) }, attrs: { id, role: 'img', 'aria-label': words, cx: r1(cx), cy: r1(cy), r: r1(radius) } });
      } else {
        const large = sweep > Math.PI ? 1 : 0;
        const x0 = cx + radius * Math.cos(a0);
        const y0 = cy + radius * Math.sin(a0);
        const x1 = cx + radius * Math.cos(a1);
        const y1 = cy + radius * Math.sin(a1);
        el = s('path', { class: 'oad-c-mark oad-c-slice', styles: { fill: pieColor(i) }, attrs: { id, role: 'img', 'aria-label': words, d: `M${r1(cx)},${r1(cy)} L${r1(x0)},${r1(y0)} A${r1(radius)},${r1(radius)} 0 ${large} 1 ${r1(x1)},${r1(y1)} Z` } });
      }
      setAttr(el, 'data-index', i);
      setAttr(el, 'data-series', 0);
      el.append(s('title', null, words));
      marks.set(id, el);
      g.append(el);
    });
    svg.append(g);
    plot.append(svg, tip);
    highlight();
  };

  const points = (): { i: number; s: number }[] => {
    if (data === undefined) return [];
    const out: { i: number; s: number }[] = [];
    data.values.forEach((row, i) => row.forEach((v, si) => {
      if (v !== undefined && marks.has(markId(i, si))) out.push({ i, s: si });
    }));
    return out;
  };

  const highlight = (): void => {
    for (const el of marks.values()) el.classList.remove('oad-c-mark--active');
    if (active === undefined) {
      setAttr(plot, 'aria-activedescendant', null);
      return;
    }
    const id = markId(active.i, active.s);
    const el = marks.get(id);
    if (el === undefined) {
      setAttr(plot, 'aria-activedescendant', null);
      return;
    }
    el.classList.add('oad-c-mark--active');
    setAttr(plot, 'aria-activedescendant', id);
  };

  const showTip = (p: { i: number; s: number } | undefined): void => {
    const el = p === undefined ? undefined : marks.get(markId(p.i, p.s));
    if (p === undefined || el === undefined || typeof el.getBoundingClientRect !== 'function') {
      setAttr(tip, 'hidden', true);
      return;
    }
    setText(tip, pointWords(p.i, p.s));
    setAttr(tip, 'hidden', false);
    try {
      const box = plot.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const x = Math.max(0, Math.min(box.width - 8, r.left + r.width / 2 - box.left));
      const y = Math.max(0, r.top - box.top);
      tip.style.setProperty('left', `${Math.round(x)}px`);
      tip.style.setProperty('top', `${Math.round(y)}px`);
    } catch {
      // Without layout the tip stays where it is.
    }
  };
  plot.addEventListener('pointermove', (event) => {
    const t = (event.target as Element | null)?.closest('.oad-c-mark');
    if (t === null || t === undefined) return showTip(undefined);
    const i = Number(t.getAttribute('data-index'));
    const si = Number(t.getAttribute('data-series'));
    showTip(Number.isInteger(i) && Number.isInteger(si) ? { i, s: si } : undefined);
  });
  plot.addEventListener('pointerleave', () => showTip(plot.matches(':focus-visible') ? active : undefined));
  plot.addEventListener('blur', () => showTip(undefined));

  const focusPoint = (p: { i: number; s: number }): void => {
    active = p;
    highlight();
    setText(live, pointWords(p.i, p.s));
    showTip(p);
  };
  const choose = (p: { i: number; s: number }): void => {
    if (!selectable || data === undefined) return;
    const series = data.series[p.s];
    if (series === undefined) return;
    void ctx.event('select', { index: p.i, series: series.field });
  };

  plot.addEventListener('keydown', (event) => {
    const list_ = points();
    if (list_.length === 0) return;
    const cur = active === undefined ? -1 : list_.findIndex((p) => p.i === active!.i && p.s === active!.s);
    const sameSeries = (dir: 1 | -1): { i: number; s: number } | undefined => {
      const s0 = active?.s ?? list_[0]!.s;
      const inSeries = list_.filter((p) => p.s === s0);
      const at = inSeries.findIndex((p) => active !== undefined && p.i === active.i);
      return inSeries[Math.min(inSeries.length - 1, Math.max(0, at < 0 ? 0 : at + dir))];
    };
    let next: { i: number; s: number } | undefined;
    switch (event.key) {
      case 'ArrowRight':
        next = cur < 0 ? list_[0] : sameSeries(1);
        break;
      case 'ArrowLeft':
        next = cur < 0 ? list_[0] : sameSeries(-1);
        break;
      case 'ArrowDown':
      case 'ArrowUp': {
        if (active === undefined) next = list_[0];
        else {
          const dir = event.key === 'ArrowDown' ? 1 : -1;
          const others = list_.filter((p) => p.i === active!.i);
          const at = others.findIndex((p) => p.s === active!.s);
          next = others[Math.min(others.length - 1, Math.max(0, at + dir))];
        }
        break;
      }
      case 'Home':
        next = list_[0];
        break;
      case 'End':
        next = list_[list_.length - 1];
        break;
      case 'Enter':
      case ' ':
        if (active !== undefined) {
          event.preventDefault();
          choose(active);
        }
        return;
      default:
        return;
    }
    if (next !== undefined) {
      event.preventDefault();
      focusPoint(next);
    }
  });
  plot.addEventListener('click', (event) => {
    const t = (event.target as Element | null)?.closest('.oad-c-mark');
    if (t === null || t === undefined) return;
    const i = Number(t.getAttribute('data-index'));
    const si = Number(t.getAttribute('data-series'));
    if (!Number.isInteger(i) || !Number.isInteger(si)) return;
    focusPoint({ i, s: si });
    choose({ i, s: si });
  });

  const Observer = (ctx.document.defaultView as unknown as { ResizeObserver?: typeof ResizeObserver } | null)?.ResizeObserver;
  const observer =
    Observer === undefined
      ? undefined
      : new Observer(() => {
          const w = Math.round(plot.clientWidth);
          if (w > 0 && Math.abs(w - width) > 2) {
            width = w;
            draw();
          }
        });
  observer?.observe(plot);

  const drawLegend = (): void => {
    legend.replaceChildren();
    if (data === undefined) return;
    if (data.kind === 'pie') {
      if (data.categories.length === 0) return;
      const total = data.values.reduce((a, row) => a + Math.max(0, row[0] ?? 0), 0);
      data.categories.forEach((c, i) => {
        const v = data!.values[i]?.[0];
        legend.append(h('li', null, h('span', { class: 'oad-c-swatch', styles: { 'background-color': pieColor(i) }, attrs: { 'aria-hidden': 'true' } }), h('span', { attrs: { dir: 'auto' } }, c), ' ', h('span', { class: 'oad-muted' }, total > 0 && v !== undefined ? ctx.format.number(Math.max(0, v) / total, 'percent', undefined, { maximumFractionDigits: 0 }) : '')));
      });
      return;
    }
    // One series needs no legend: the title names it.
    if (data.series.length < 2 || data.categories.length === 0) return;
    data.series.forEach((series, si) => {
      const shape = SHAPES[si % SHAPES.length] as string;
      legend.append(h('li', null, h('span', { class: ['oad-c-swatch', `oad-c-swatch--${data!.kind === 'bar' ? 'square' : shape}`], styles: { 'background-color': colorOf(si) }, attrs: { 'aria-hidden': 'true' } }), h('span', { attrs: { dir: 'auto' } }, series.label)));
    });
  };

  const drawTable = (): void => {
    tableHead.replaceChildren();
    tableBody.replaceChildren();
    if (data === undefined) return;
    const d = data;
    tableHead.append(h('th', { attrs: { scope: 'col' } }, d.kind === 'scatter' ? 'Horizontal value' : 'Category'));
    for (const series of d.series) tableHead.append(h('th', { attrs: { scope: 'col', 'data-numeric': true } }, series.label));
    d.categories.forEach((c, i) => {
      const tr = h('tr', null, h('th', { attrs: { scope: 'row', dir: 'auto' } }, d.kind === 'scatter' ? valueText(d.xs[i]) : c));
      d.series.forEach((_, si) => tr.append(h('td', { attrs: { 'data-numeric': true } }, valueText(d.values[i]?.[si]))));
      tableBody.append(tr);
    });
  };

  return {
    element,
    update(node) {
      data = dataOf(ctx, node);
      selectable = ctx.can('select') && ctx.handles('select');
      const title = labelOf(node);
      if (actionNodes(node).length > 0) {
        if (titleText.parentNode !== caption) caption.replaceChildren(titleText);
        setText(titleText, title);
        setAttr(titleText, 'hidden', title === '');
      } else if (titleText.parentNode === caption) caption.replaceChildren();
      const acts = actions.update(node, title);
      place(actions, caption, titleText, acts);
      if (!acts) setText(caption, title);
      caption.classList.toggle('oad-c-headline', acts);
      setAttr(plot, 'aria-labelledby', acts ? titleId : captionId);
      setAttr(element, 'aria-labelledby', acts && title !== '' ? titleId : null);
      setAttr(element, 'data-kind', data.kind);
      if (active !== undefined && (data.values[active.i]?.[active.s] === undefined)) active = undefined;
      setText(hint, data.categories.length > 0 ? (selectable ? 'Use the arrow keys to move between values and Enter to pick one.' : 'Use the arrow keys to move between values.') : '');
      setAttr(hint, 'hidden', data.categories.length === 0);
      setAttr(plot, 'aria-describedby', data.categories.length === 0 ? null : hintId);
      setAttr(plot, 'data-selectable', selectable);
      setAttr(plot, 'data-stacked', data.stacked);
      setAttr(plot, 'data-several', data.series.length > 1);
      if (width === 0) width = Math.round(plot.clientWidth) || 600;
      draw();
      drawLegend();
      setAttr(legend, 'hidden', legend.children.length === 0);
      drawTable();
      setAttr(details, 'hidden', data.categories.length === 0);
    },
    dispose() {
      observer?.disconnect();
      actions.dispose();
    },
  };
};
