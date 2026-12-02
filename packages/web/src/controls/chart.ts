/**
 * The chart control, drawn as SVG with the element helper for every kind
 * the contract declares: bar, line, area, pie and scatter. Series colours
 * come from the design's category tokens (or the token a series names);
 * values and axis labels are formatted with `Intl`. Each series also has its
 * own marker shape, so series never differ by colour alone.
 *
 * The plot takes focus as one stop: the arrow keys move among the data
 * points, and Enter selects the focused one when the app handles `select`
 * or keeps `selected`; pressing a mark does the same, and Escape clears the
 * selection. Two marks are drawn over the data, never confused: the
 * selected value keeps a solid outline in the colour of the text until it
 * is cleared, and the place of the keys has a dashed ring in the focus
 * colour, shown only while the keyboard is in the plot. The same data is
 * always available as a table below the chart, the selected value marked.
 *
 * The plot is drawn left to right in every language, so each text anchor and
 * offset in it means the same in an app read from right to left; each text
 * drawn in it keeps the order of its own words. The header, the legend, the
 * caption, the tip and the table follow the app's direction.
 */
import { clean, setAttr } from '../dom.ts';
import { firstStrong, inOnePiece, isolated } from '../direction.ts';
import type { ViewNode } from '@openappdefinition/view';
import type { ControlRenderer, RenderContext } from '../paint/types.ts';
import { bool, isPlain, list, oneOf, records, str } from '../paint/tree.ts';
import { isIsoDate, isIsoStamp } from '../paint/format.ts';
import { labelOf, setText } from './common.ts';
import { actionNodes, cardHeading, headerActions, ownName, place } from './header.ts';
import { CHART_HORIZONTAL_BARS } from '@openappdefinition/view';

type Kind = 'bar' | 'line' | 'area' | 'pie' | 'scatter';
const KINDS: readonly Kind[] = ['bar', 'line', 'area', 'pie', 'scatter'];

interface Series {
  field: string;
  label: string;
  token: string;
  format: string | undefined;
  currency: string | undefined;
  /** What the series' numbers count, said after each of them; absent for money and shares. */
  unit: string | undefined;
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
  /** What the categories and the values are, or empty. */
  categoryLabel: string;
  valueLabel: string;
  /** Bars on their side: categories down the side, values along the bottom. */
  horizontal: boolean;
  /** A value to measure against; its label is empty when the app gave none. */
  goal: { value: number; label: string } | undefined;
}

const SHAPES = ['circle', 'square', 'triangle', 'diamond'] as const;
const MAX_POINTS = 2000;
/** The width the drawing allows for one character of its 11 pixel text. */
const CH = 6.6;

/** Whether a character is written the full height of the text: Chinese, Japanese and Korean writing, full-width forms and picture characters. */
const fullWidth = (cp: number): boolean =>
  (cp >= 0x1100 && cp <= 0x115f) ||
  (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
  (cp >= 0xac00 && cp <= 0xd7a3) ||
  (cp >= 0xf900 && cp <= 0xfaff) ||
  (cp >= 0xfe30 && cp <= 0xfe4f) ||
  (cp >= 0xff00 && cp <= 0xff60) ||
  (cp >= 0xffe0 && cp <= 0xffe6) ||
  (cp >= 0x1f300 && cp <= 0x1faff) ||
  (cp >= 0x20000 && cp <= 0x3fffd);

/** A character that takes no room of its own: a mark written on another character, or a formatting character. */
const NO_ROOM = /[\p{Mn}\p{Me}\p{Cf}]/u;

/**
 * The room a text takes in the drawing, in thirds of `CH`: three for a
 * character of Latin text, five for one written the full height of the text
 * (11 pixels), none for a mark written on another character. Whole numbers,
 * so that no comparison rests on a rounded fraction.
 */
function thirds(text: string): number {
  let room = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) as number;
    room += cp < 0x300 ? 3 : fullWidth(cp) ? 5 : NO_ROOM.test(ch) ? 0 : 3;
  }
  return room;
}

/** The room a text takes in the drawing, counted in characters of its Latin text: a text of plain Latin letters takes one for each. */
const roomOf = (text: string): number => thirds(text) / 3;

let segmenter: Intl.Segmenter | null | undefined;

/** The characters of a text as they are written: a letter with its marks is one, and so is a picture character made of several. */
function written(text: string): string[] {
  if (segmenter === undefined) {
    try {
      const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
      segmenter = Segmenter === undefined ? null : new Segmenter(undefined, { granularity: 'grapheme' });
    } catch {
      segmenter = null;
    }
  }
  return segmenter === null ? [...text] : Array.from(segmenter.segment(text), (s) => s.segment);
}

/** The start of a text that takes at most `most` characters' room, ending between two written characters; it holds at least one. */
function startOf(text: string, most: number): string {
  let kept = '';
  let room = 0;
  for (const ch of written(text)) {
    room += thirds(ch);
    if (kept !== '' && room > most * 3) break;
    kept += ch;
  }
  return kept;
}

/** Text that takes at most `most` characters' room, cut with an ellipsis. */
function cut(text: string, most: number): string {
  const n = Math.max(2, most);
  return roomOf(text) <= n ? text : `${startOf(text, n - 1).trimEnd()}…`;
}

/** Text cut to about `px` pixels of the drawing's text. */
const fit = (text: string, px: number): string => cut(text, Math.floor(px / CH));

/** A name in at most two lines of at most `most` characters' room, broken between words where it can be; the second line is cut with an ellipsis. */
function wrapName(name: string, most: number): string[] {
  if (roomOf(name) <= most) return [name];
  const words = name.split(/\s+/).filter((w) => w !== '');
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const next = line === '' ? word : `${line} ${word}`;
    if (roomOf(next) <= most || line === '') {
      line = next;
      continue;
    }
    lines.push(line);
    line = word;
  }
  if (line !== '') lines.push(line);
  const first = lines[0] ?? '';
  // A first word longer than the line is broken where the line ends.
  if (roomOf(first) > most) {
    const head = startOf(first, most);
    return [head, cut(first.slice(head.length) + (lines.length > 1 ? ` ${lines.slice(1).join(' ')}` : ''), most)];
  }
  if (lines.length <= 1) return [lines[0] ?? ''];
  const rest = lines.slice(1).join(' ');
  return [lines[0] as string, cut(rest, most)];
}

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
  const chartUnit = node.props['unit'];
  // A series' own unit overrides the chart's (an empty one says it has none); money and shares are shown without one.
  const unitOf = (s: Record<string, unknown>): string | undefined => {
    const format = s['format'] ?? node.props['format'];
    if (format === 'currency' || format === 'percent') return undefined;
    const u = typeof s['unit'] === 'string' ? s['unit'] : chartUnit;
    const text = typeof u === 'string' ? clean(u, 24).trim() : '';
    return text === '' ? undefined : text;
  };
  const series = records(list(node.props, 'series'))
    .filter((s) => typeof s['field'] === 'string')
    .slice(0, 24)
    .map((s, i) => ({ field: s['field'] as string, label: clean(typeof s['label'] === 'string' ? s['label'] : (s['field'] as string), 120), token: typeof s['color'] === 'string' ? s['color'] : `category${(i % 8) + 1}`, format: typeof s['format'] === 'string' ? s['format'] : undefined, currency: typeof s['currency'] === 'string' ? s['currency'] : undefined, unit: unitOf(s) }));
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
  const words = (name: string): string => {
    const v = node.props[name];
    return typeof v === 'string' ? clean(v, 80).trim() : '';
  };
  const g = node.props['goal'];
  const goalValue = isPlain(g) ? g['value'] : undefined;
  const goalLabel = isPlain(g) && typeof g['label'] === 'string' ? clean(g['label'], 40).trim() : '';
  const goal = (kind === 'bar' || kind === 'line' || kind === 'area') && typeof goalValue === 'number' && Number.isFinite(goalValue) ? { value: goalValue, label: goalLabel } : undefined;
  return { kind, categories, xs, series: used, values, stacked: bool(node.props, 'stacked') && (kind === 'bar' || kind === 'area'), format: node.props['format'], currency: node.props['currency'], categoryLabel: words('categoryLabel'), valueLabel: words('valueLabel'), horizontal: kind === 'bar' && node.props['orientation'] === 'horizontal', goal };
}

/** The unit every series shares, said once on the value axis; none when they differ. */
function sharedUnit(d: Data): string | undefined {
  const first = d.series[0]?.unit;
  return first !== undefined && d.series.every((s) => s.unit === first) ? first : undefined;
}

/** The lowest and highest values plotted, with stacks summed, and the goal, which the axis always reaches. */
function valueRange(d: Data, count: number): { lo: number; hi: number } {
  let lo = 0;
  let hi = 0;
  for (const row of d.values.slice(0, count)) {
    if (d.stacked) {
      let pos = 0;
      let neg = 0;
      for (const v of row) if (v !== undefined) (v >= 0 ? (pos += v) : (neg += v));
      hi = Math.max(hi, pos);
      lo = Math.min(lo, neg);
    } else for (const v of row) if (v !== undefined) ((hi = Math.max(hi, v)), (lo = Math.min(lo, v)));
  }
  if (d.goal !== undefined) {
    hi = Math.max(hi, d.goal.value);
    lo = Math.min(lo, d.goal.value);
  }
  return { lo, hi };
}

/**
 * Whether every value plotted on the value axis (the first `count` rows) and
 * the goal are whole numbers, so the axis counts in whole steps. Shares
 * written as percentages are fractions of one and never count as whole.
 */
function wholeValues(d: Data, count: number): boolean {
  if (d.format === 'percent') return false;
  for (const row of d.values.slice(0, count)) for (const v of row) if (v !== undefined && !Number.isInteger(v)) return false;
  return d.goal === undefined || Number.isInteger(d.goal.value);
}

/**
 * A round step for about `count` ticks across a range. With `whole`, for
 * values that are all whole numbers, the step is a whole number too: never
 * below one, and two and a half becomes five.
 */
export function niceStep(range: number, count: number, whole = false): number {
  if (!(range > 0)) return 1;
  const raw = range / count;
  const p = 10 ** Math.floor(Math.log10(raw));
  const f = raw / p;
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
  if (!whole || Number.isInteger(step)) return step;
  // Below one every round step is a fraction of one; at one and above only two and a half is.
  return step < 1 ? 1 : 5;
}

/** The axis from `lo` to `hi`, widened to whole steps; with `whole` the steps are whole numbers (`niceStep`). */
export function niceDomain(lo: number, hi: number, whole = false): { min: number; max: number; step: number } {
  if (lo === hi) {
    hi = lo === 0 ? 1 : lo > 0 ? lo * 1.2 : 0;
    lo = lo < 0 ? lo * 1.2 : 0;
  }
  const step = niceStep(hi - lo, 4, whole);
  return { min: Math.floor(lo / step) * step, max: Math.ceil(hi / step) * step, step };
}

const r1 = (n: number): number => Math.round(n * 10) / 10;

/** Whether an element is laid out right to left, by its computed direction; left to right where that cannot be read. */
function readsRightToLeft(el: Element): boolean {
  try {
    return el.ownerDocument.defaultView?.getComputedStyle(el).direction === 'rtl';
  } catch {
    return false;
  }
}

/** The words of a goal as the plot draws them: in words read from right to left the value is kept in one piece, so a sign or a currency symbol stays with its digits. */
function drawnGoal(label: string, value: string): string {
  return firstStrong(label) === 'rtl' ? isolated(`${label}: ${inOnePiece(value)}`) : isolated(`${label}: ${value}`);
}

export const chart: ControlRenderer = (ctx) => {
  const { h, s } = ctx.e;
  const captionId = ctx.id('chart');
  const caption = h('figcaption', { class: ['oad-c-chart-title', 'oad-own-order'], attrs: { id: captionId } });
  const legend = h('ul', { class: 'oad-c-legend', attrs: { 'aria-label': 'Legend' } });
  const hintId = ctx.id('chart-hint');
  // How to use the plot's keys is read with it, and shown only while the plot has keyboard focus: it is the host's help, not the app's content.
  const plot = h('div', { class: 'oad-c-chart-plot', attrs: { role: 'group', 'aria-roledescription': 'chart', 'aria-labelledby': captionId, 'aria-describedby': hintId, tabindex: 0 } });
  const live = h('p', { class: 'oad-visually-hidden', attrs: { 'aria-live': 'polite' } });
  const hint = h('p', { class: 'oad-help oad-small oad-c-chart-hint', attrs: { id: hintId } });
  const tableBody = h('tbody', null);
  const tableHead = h('tr', null);
  // The goal, when there is one, is the table's caption.
  const tableCaption = h('caption', { class: 'oad-c-chart-table-caption', attrs: { hidden: true } });
  const dataTable = h('table', { class: 'oad-c-table-grid oad-c-chart-table' }, tableCaption, h('thead', null, tableHead), tableBody);
  const details = h('details', { class: 'oad-c-chart-data' }, h('summary', null, 'Show the data as a table'), h('div', { class: 'oad-c-table-wrap' }, dataTable));
  const empty = h('p', { class: 'oad-c-empty oad-muted', attrs: { hidden: true } }, 'There is no data to show.');
  // What the axes show, the unit and the goal, read with the plot.
  const descId = ctx.id('chart-desc');
  const desc = h('p', { class: 'oad-visually-hidden', attrs: { id: descId, hidden: true } });
  // Said under the plot when a horizontal chart draws only its first categories.
  const note = h('p', { class: 'oad-help oad-small oad-c-chart-note', attrs: { hidden: true } });
  // The value under the pointer, or at the keyboard's place, next to its mark. Assistive technology hears it through the live region.
  const tip = h('div', { class: 'oad-c-chart-tip', attrs: { 'aria-hidden': 'true', hidden: true } });
  const element = h('figure', { class: 'oad-c-chart' }, caption, legend, plot, note, empty, live, desc, hint, details);
  // With actions the caption holds the title and the actions on one line; the chart and its plot are named by the title alone.
  const titleId = ctx.id('chart-title');
  const titleText = h('span', { class: ['oad-c-chart-name', 'oad-own-order'], attrs: { id: titleId } });
  const actions = headerActions(ctx, () => (titleText.parentNode === caption && titleText.textContent !== '' ? titleText : null));
  let data: Data | undefined;
  let active: { i: number; s: number } | undefined;
  let width = 0;
  let selectable = false;
  const marks = new Map<string, SVGElement>();
  /** The middle and size of each point mark, around which the place of the keys is ringed. */
  const centers = new Map<string, { x: number; y: number; r: number }>();
  /** Ids of the marks of the selected value: one, or one per record when records share the key that names them. */
  let chosen = new Set<string>();
  /** The selection as last drawn, to say when it changes; undefined before the first draw. */
  let said: string | undefined;
  /** Whether the keyboard is in the plot: the place of the keys is shown only then. */
  let keys = false;
  /** The group the two marks are drawn in, over the data. */
  let rings: SVGElement | undefined;

  const markId = (i: number, si: number): string => `${captionId}-m${i}-${si}`;
  const isChosen = (i: number, si: number): boolean => chosen.has(markId(i, si));
  // A series' own format comes first, then the chart's.
  const numberText = (v: number | undefined, si?: number): string => {
    if (v === undefined) return 'no value';
    const series = si === undefined ? undefined : data?.series[si];
    return ctx.format.number(v, series?.format ?? data?.format, series?.currency ?? data?.currency ?? ctx.currency, { maximumFractionDigits: 2 });
  };
  // A value is read with its series' unit, exactly as the app wrote it.
  const valueText = (v: number | undefined, si?: number): string => {
    const unit = si === undefined || v === undefined ? undefined : data?.series[si]?.unit;
    return unit === undefined ? numberText(v, si) : `${numberText(v, si)} ${unit}`;
  };
  // The goal in the format the series share (else the chart's), with the unit they share; on the drawing, as short as the axis when it is.
  const goalText = (d: Data, compact = false): string => {
    if (d.goal === undefined) return '';
    const formatOf = (s: Series | undefined): unknown => s?.format ?? d.format;
    const same = d.series.every((s) => formatOf(s) === formatOf(d.series[0]) && s.currency === d.series[0]?.currency);
    const s0 = same ? d.series[0] : undefined;
    const n = ctx.format.number(d.goal.value, s0?.format ?? d.format, s0?.currency ?? d.currency ?? ctx.currency, { maximumFractionDigits: 2, compact });
    const unit = sharedUnit(d);
    return unit === undefined ? n : `${n} ${unit}`;
  };
  // The words of a point, and that it is selected when it is: its name, its title, the tip and the live region say them.
  const pointWords = (i: number, si: number): string => {
    if (data === undefined) return '';
    const v = data.values[i]?.[si];
    const series = data.series[si];
    const tail = isChosen(i, si) ? ', selected' : '';
    if (data.kind === 'pie') {
      const total = data.values.reduce((a, row) => a + Math.max(0, row[0] ?? 0), 0);
      const share = total > 0 && v !== undefined ? ` (${ctx.format.number(Math.max(0, v) / total, 'percent', undefined, { maximumFractionDigits: 0 })})` : '';
      return `${data.categories[i] ?? ''}: ${valueText(v, si)}${share}${tail}`;
    }
    if (data.kind === 'scatter') return `${series?.label ?? ''}: ${valueText(data.xs[i])}, ${valueText(v, si)}${tail}`;
    return `${data.categories[i] ?? ''}, ${series?.label ?? ''}: ${valueText(v, si)}${tail}`;
  };
  /**
   * The words of a point as its tip shows them: those of `pointWords`, with
   * each text of the app (a category, a series, a unit) kept in its own
   * order, and, in a tip read from right to left, each number kept in one
   * piece, so a sign or a currency symbol stays with its digits. A tip read
   * from left to right with no right-to-left character shows exactly the
   * words of `pointWords`.
   */
  const tipWords = (i: number, si: number): string => {
    if (data === undefined) return '';
    const rtl = readsRightToLeft(tip);
    const num = (text: string): string => (rtl ? inOnePiece(text) : isolated(text));
    const value = (v: number | undefined, at?: number): string => {
      if (v === undefined) return numberText(v, at);
      const unit = at === undefined ? undefined : data?.series[at]?.unit;
      return unit === undefined ? num(numberText(v, at)) : `${num(numberText(v, at))} ${isolated(unit)}`;
    };
    const v = data.values[i]?.[si];
    const series = data.series[si];
    const tail = isChosen(i, si) ? ', selected' : '';
    if (data.kind === 'pie') {
      const total = data.values.reduce((a, row) => a + Math.max(0, row[0] ?? 0), 0);
      const share = total > 0 && v !== undefined ? ` (${num(ctx.format.number(Math.max(0, v) / total, 'percent', undefined, { maximumFractionDigits: 0 }))})` : '';
      return `${isolated(data.categories[i] ?? '')}: ${value(v, si)}${share}${tail}`;
    }
    if (data.kind === 'scatter') return `${isolated(series?.label ?? '')}: ${value(data.xs[i])}, ${value(v, si)}${tail}`;
    return `${isolated(data.categories[i] ?? '')}, ${isolated(series?.label ?? '')}: ${value(v, si)}${tail}`;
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
    centers.clear();
    rings = undefined;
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
    if (d.horizontal) {
      drawHorizontal(W, d);
      return;
    }
    // Axis titles and the goal's label take rows of their own, so the plot keeps its size.
    const valueTitle = axisTitle(d);
    const extraTop = (valueTitle === '' ? 0 : 18) + (d.goal === undefined ? 0 : 14);
    const extraBottom = d.categoryLabel === '' ? 0 : 18;
    const H = Math.round(Math.min(360, Math.max(220, W * 0.45))) + extraTop + extraBottom;
    const n = d.categories.length;
    // The value range, with stacks summed.
    const { lo, hi } = valueRange(d, n);
    const dom = niceDomain(lo, hi, wholeValues(d, n));
    const ticks: number[] = [];
    for (let t = dom.min; t <= dom.max + dom.step / 2; t += dom.step) ticks.push(Number(t.toPrecision(12)));
    const tickText = (t: number): string => ctx.format.number(t, d.format, d.currency ?? ctx.currency, { maximumFractionDigits: 2, compact: Math.abs(dom.max) >= 10000 || Math.abs(dom.min) >= 10000 });
    const left = Math.min(90, 12 + Math.max(...ticks.map((t) => tickText(t).length)) * 7.5);
    const band0 = (W - left - 12) / Math.max(1, n);
    // Category names are turned only when the longest would not fit under its own bar.
    const longest = Math.max(0, ...d.categories.map(roomOf));
    const rotate = d.kind !== 'scatter' && Math.min(longest, 16) * 7 > band0 - 6;
    const bottom = (rotate ? 70 : 34) + extraBottom;
    const top = 12 + extraTop;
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
      xDom = niceDomain(xMin, xMax, xsv.every((x) => Number.isInteger(x)));
    }
    const band = plotW / Math.max(1, n);
    const xCat = (i: number): number => left + band * (i + 0.5);
    const xNum = (v: number): number => left + ((v - xDom.min) / (xDom.max - xDom.min || 1)) * plotW;

    const svg = s('svg', { class: 'oad-c-chart-svg', attrs: { viewBox: `0 0 ${W} ${H}`, width: W, height: H, focusable: 'false' } });
    const grid = s('g', { class: 'oad-c-chart-grid' });
    for (const t of ticks) {
      const yy = r1(y(t));
      grid.append(s('line', { attrs: { x1: left, x2: W - 12, y1: yy, y2: yy } }));
      grid.append(s('text', { class: 'oad-c-chart-tick', attrs: { x: left - 6, y: yy, 'text-anchor': 'end', 'dominant-baseline': 'middle' } }, isolated(tickText(t))));
    }
    svg.append(grid);
    const axis = s('g', { class: 'oad-c-chart-axis' });
    axis.append(s('line', { attrs: { x1: left, x2: W - 12, y1: r1(y(Math.max(dom.min, Math.min(0, dom.max)))), y2: r1(y(Math.max(dom.min, Math.min(0, dom.max)))) } }));
    if (d.kind === 'scatter') {
      for (let t = xDom.min; t <= xDom.max + xDom.step / 2; t += xDom.step) {
        const xx = r1(xNum(t));
        axis.append(s('text', { class: 'oad-c-chart-tick', attrs: { x: xx, y: H - bottom + 18, 'text-anchor': 'middle' } }, isolated(ctx.format.number(Number(t.toPrecision(12)), 'plain', undefined, { compact: Math.abs(xDom.max) >= 10000 }))));
      }
    } else {
      const longestShown = Math.min(longest, 16);
      const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(plotW / (rotate ? 22 : Math.max(28, Math.min(72, longestShown * 7 + 14)))))));
      const maxChars = rotate ? 14 : Math.max(4, Math.floor(band / 7.5));
      d.categories.forEach((c, i) => {
        if (i % every !== 0) return;
        const label = roomOf(c) > maxChars ? `${startOf(c, maxChars - 1)}…` : c;
        const xx = r1(xCat(i));
        const yy = H - bottom + 18;
        axis.append(s('text', { class: 'oad-c-chart-tick', attrs: rotate ? { x: xx, y: yy - 6, 'text-anchor': 'end', transform: `rotate(-40 ${xx} ${yy - 6})` } : { x: xx, y: yy, 'text-anchor': 'middle' } }, isolated(label)));
      });
    }
    // The value axis is named above it, level with its numbers, and the category axis under its names: never turned on its side.
    if (valueTitle !== '') axis.append(axisLabel(valueTitle, 0, 10, 'start', W - 12));
    // Under turned names the title follows the longest of them, not the room kept for the longest possible.
    const turned = Math.min(H - 6, H - bottom + 12 + Math.min(longest, 14) * CH * 0.64 + 16);
    if (d.categoryLabel !== '') axis.append(axisLabel(d.categoryLabel, left + plotW / 2, rotate ? turned : H - 6, 'middle', plotW));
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
          const size = d.kind === 'scatter' ? 5 : 4;
          const mk = marker(shape, p.x, p.y, size, 'oad-c-point', id, color, pointWords(p.i, si));
          setAttr(mk, 'data-index', p.i);
          setAttr(mk, 'data-series', si);
          marks.set(id, mk);
          centers.set(id, { x: p.x, y: p.y, r: size * 1.3 });
          marksG.append(mk);
        }
      });
    }
    svg.append(marksG);
    // The goal runs across the plot over the marks, its label at the trailing end: above the line where
    // the marks under the label stay below it, else below the line where they stay above it, else above, outlined in the surface.
    if (d.goal !== undefined) {
      const goal = d.goal.value;
      const gy = r1(y(goal));
      const room = plotW * 0.7;
      const compact = Math.abs(dom.max) >= 10000 || Math.abs(dom.min) >= 10000;
      const words = goalWords(d, compact);
      const labelW = Math.min(room, roomOf(words) * CH) + 8;
      let reachAbove = false;
      let reachBelow = false;
      d.values.forEach((row, i) => {
        const cx = xCat(i);
        if (cx + band / 2 < W - 12 - labelW || cx - band / 2 > W - 12) return;
        let lowV = d.kind === 'line' ? Infinity : 0;
        let highV = d.kind === 'line' ? -Infinity : 0;
        let pos = 0;
        let neg = 0;
        for (const v of row) {
          if (v === undefined) continue;
          const top_ = d.stacked ? (v >= 0 ? (pos += v) : (neg += v)) : v;
          lowV = Math.min(lowV, top_);
          highV = Math.max(highV, top_);
        }
        if (highV > goal) reachAbove = true;
        if (lowV < goal) reachBelow = true;
      });
      const below = reachAbove && !reachBelow;
      svg.append(goalMark({ x1: left, x2: W - 12, y1: gy, y2: gy }, W - 12, below ? gy + 15 : gy - 6, 'end', room, words, goalDrawn(d, compact), reachAbove && reachBelow, d.kind !== 'line'));
    }
    finish(svg);
  };

  /** Puts the group of the two marks over everything drawn, and the plot's tip after it. */
  const finish = (svg: SVGElement): void => {
    rings = s('g', { class: 'oad-c-chart-rings', attrs: { 'aria-hidden': 'true' } });
    svg.append(rings);
    plot.append(svg, tip);
    highlight();
  };

  /** The words of a goal's label: its name and its value. */
  const goalWords = (d: Data, compact: boolean): string => (d.goal === undefined ? '' : `${d.goal.label || 'Goal'}: ${goalText(d, compact)}`);
  /** The same words as the plot draws them in full. */
  const goalDrawn = (d: Data, compact: boolean): string => (d.goal === undefined ? '' : drawnGoal(d.goal.label || 'Goal', goalText(d, compact)));

  /** The width of a goal's label in the stylesheet's font for it, or an estimate a little wider where text cannot be measured. */
  let pen: CanvasRenderingContext2D | null | undefined;
  const labelWidth = (text: string): number => {
    if (pen === undefined) {
      try {
        pen = h('canvas', null).getContext('2d');
      } catch {
        pen = null;
      }
    }
    if (pen !== null && pen !== undefined) {
      pen.font = `500 11px ${ctx.fontFamily('body')}`;
      const m = pen.measureText(text).width;
      if (Number.isFinite(m) && m > 0) return m;
    }
    return roomOf(text) * CH;
  };

  /**
   * A goal: a dashed line over the marks, and its label beside it, outlined
   * in the surface where it would cross them. Over filled marks (bars and
   * areas) the dashes lie on a thin band of the surface, so they read over a
   * mark of any colour, and a label that crosses the marks stands on a plate
   * of the surface. Over lines and points there is neither: the goal never
   * hides a line or a point of the data.
   */
  const goalMark = (line: Record<string, number>, x: number, yy: number, anchor: 'start' | 'end', room: number, words: string, drawn: string, crossing: boolean, filled: boolean): SVGElement => {
    const g = s('g', { class: 'oad-c-chart-goal', attrs: { 'aria-hidden': 'true' } });
    if (filled) g.append(s('line', { class: 'oad-c-chart-goal-casing', attrs: line }));
    g.append(s('line', { attrs: line }));
    const shown = fit(words, room);
    if (crossing && filled) {
      const w = labelWidth(shown) + 6;
      g.append(s('rect', { class: 'oad-c-chart-goal-plate', attrs: { x: r1(anchor === 'end' ? x - w + 3 : x - 3), y: r1(yy - 11), width: r1(w), height: 15, rx: 3 } }));
    }
    const label = s('text', { class: ['oad-c-chart-goal-label', ...(crossing ? ['oad-c-chart-goal-label--over'] : [])], attrs: { x: r1(x), y: r1(yy), 'text-anchor': anchor } }, shown === words ? drawn : isolated(shown));
    if (shown !== words) label.append(s('title', null, words));
    g.append(label);
    return g;
  };

  /** An axis title: quiet text, cut to its room, with the whole of it as its title when cut. */
  const axisLabel = (text: string, x: number, yy: number, anchor: 'start' | 'middle' | 'end', room: number): SVGElement => {
    const shown = fit(text, room);
    const el = s('text', { class: 'oad-c-chart-axis-title', attrs: { x: r1(x), y: r1(yy), 'text-anchor': anchor } }, isolated(shown));
    if (shown !== text) el.append(s('title', null, text));
    return el;
  };

  /** What the value axis is called: the value label, the unit the series share, or both. */
  const axisTitle = (d: Data): string => {
    const unit = sharedUnit(d);
    if (d.valueLabel !== '' && unit !== undefined) return `${d.valueLabel} (${unit})`;
    return d.valueLabel !== '' ? d.valueLabel : (unit ?? '');
  };

  /**
   * Bars on their side: the categories down the side, the first at the top,
   * with their names in full where they fit and on two lines, then cut,
   * where they do not; values along the bottom. The chart grows with its
   * categories and draws at most `CHART_HORIZONTAL_BARS` of them, saying so
   * under the plot; the table holds them all.
   */
  const drawHorizontal = (W: number, d: Data): void => {
    const n = Math.min(d.categories.length, CHART_HORIZONTAL_BARS);
    const m = d.series.length;
    const { lo, hi } = valueRange(d, n);
    const dom = niceDomain(lo, hi, wholeValues(d, n));
    const ticks: number[] = [];
    for (let t = dom.min; t <= dom.max + dom.step / 2; t += dom.step) ticks.push(Number(t.toPrecision(12)));
    const tickText = (t: number): string => ctx.format.number(t, d.format, d.currency ?? ctx.currency, { maximumFractionDigits: 2, compact: Math.abs(dom.max) >= 10000 || Math.abs(dom.min) >= 10000 });
    // Names take up to half the width when the longest then fits on one line, else two fifths; a phone keeps at least 72 pixels for them.
    const longest = Math.max(...d.categories.slice(0, n).map(roomOf)) * CH;
    const most = Math.max(8, Math.floor(Math.min(260, Math.max(72, W * (longest <= Math.min(260, W * 0.5) ? 0.5 : 0.4))) / CH));
    const names = d.categories.slice(0, n).map((c) => wrapName(c, most));
    const lines = Math.max(1, ...names.map((l) => l.length));
    const nameW = Math.max(...names.flat().map(roomOf)) * CH;
    const left = Math.round(Math.min(most * CH, nameW) + 12);
    const lastTick = tickText(ticks[ticks.length - 1] ?? 0);
    const right = Math.max(12, Math.round((roomOf(lastTick) * CH) / 2 + 4));
    const plotW = W - left - right;
    const valueTitle = axisTitle(d);
    const top = 8 + (d.categoryLabel === '' ? 0 : 18) + (d.goal === undefined ? 0 : 18);
    const bottom = 26 + (valueTitle === '' ? 0 : 18);
    const rowMin = Math.max(lines === 2 ? 38 : 30, (d.stacked ? 1 : m) * 10 + 14);
    const band = Math.max(rowMin, Math.min(56, 168 / Math.max(1, n)));
    const plotH = band * n;
    const H = Math.round(top + plotH + bottom);
    const x = (v: number): number => left + ((v - dom.min) / (dom.max - dom.min || 1)) * plotW;
    const zero = x(Math.max(dom.min, Math.min(0, dom.max)));
    const svg = s('svg', { class: 'oad-c-chart-svg', attrs: { viewBox: `0 0 ${W} ${H}`, width: W, height: H, focusable: 'false' } });
    const grid = s('g', { class: 'oad-c-chart-grid' });
    for (const t of ticks) {
      const xx = r1(x(t));
      grid.append(s('line', { attrs: { x1: xx, x2: xx, y1: top, y2: r1(top + plotH) } }));
      grid.append(s('text', { class: 'oad-c-chart-tick', attrs: { x: xx, y: r1(top + plotH + 18), 'text-anchor': 'middle' } }, isolated(tickText(t))));
    }
    svg.append(grid);
    const axis = s('g', { class: 'oad-c-chart-axis' });
    axis.append(s('line', { attrs: { x1: r1(zero), x2: r1(zero), y1: top, y2: r1(top + plotH) } }));
    names.forEach((nameLines, i) => {
      const cy = top + band * (i + 0.5);
      const text = s('text', { class: 'oad-c-chart-tick oad-c-chart-name-tick', attrs: { x: left - 8, y: r1(cy - ((nameLines.length - 1) * 14) / 2), 'text-anchor': 'end', 'dominant-baseline': 'middle' } });
      nameLines.forEach((line, li) => text.append(s('tspan', { attrs: { x: left - 8, ...(li > 0 ? { dy: 14 } : {}) } }, isolated(line))));
      const whole = d.categories[i] ?? '';
      if (nameLines.join(' ') !== whole) text.append(s('title', null, whole));
      axis.append(text);
    });
    if (d.categoryLabel !== '') axis.append(axisLabel(d.categoryLabel, 0, 11, 'start', W - 12));
    if (valueTitle !== '') axis.append(axisLabel(valueTitle, left + plotW / 2, H - 6, 'middle', plotW));
    svg.append(axis);
    const marksG = s('g', { class: 'oad-c-chart-marks' });
    const inner = Math.min(band * 0.66, 28 * (d.stacked ? 1 : m));
    const barH = d.stacked ? inner : inner / m;
    d.values.slice(0, n).forEach((row, i) => {
      let pos = 0;
      let neg = 0;
      row.forEach((v, si) => {
        if (v === undefined) return;
        let x0: number;
        let x1: number;
        if (d.stacked) {
          const base = v >= 0 ? pos : neg;
          x0 = x(base);
          x1 = x(base + v);
          if (v >= 0) pos += v;
          else neg += v;
        } else {
          x0 = zero;
          x1 = x(v);
        }
        const yy = top + band * i + (band - inner) / 2 + (d.stacked ? 0 : barH * si);
        const id = markId(i, si);
        const hh = Math.max(1, barH - (d.stacked || m === 1 ? 0 : Math.min(2, barH * 0.25)));
        const words = pointWords(i, si);
        const rect = s('rect', { class: 'oad-c-mark oad-c-bar', styles: { fill: colorOf(si) }, attrs: { id, role: 'img', 'aria-label': words, x: r1(Math.min(x0, x1)), y: r1(yy), width: r1(Math.max(1, Math.abs(x1 - x0))), height: r1(hh), rx: d.stacked ? 0 : r1(Math.min(4, hh / 4)), 'data-index': i, 'data-series': si } });
        rect.append(s('title', null, words));
        marks.set(id, rect);
        marksG.append(rect);
      });
    });
    svg.append(marksG);
    // The goal runs down the plot; its label sits above the plot, on the side of the line with more room.
    if (d.goal !== undefined) {
      const gx = r1(x(d.goal.value));
      const toLeft = gx > left + plotW / 2;
      const compact = Math.abs(dom.max) >= 10000 || Math.abs(dom.min) >= 10000;
      svg.append(goalMark({ x1: gx, x2: gx, y1: top - 4, y2: r1(top + plotH) }, toLeft ? gx - 4 : gx + 4, top - 8, toLeft ? 'end' : 'start', toLeft ? gx - 8 : W - gx - 8, goalWords(d, compact), goalDrawn(d, compact), false, true));
    }
    finish(svg);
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
    finish(svg);
  };

  const points = (): { i: number; s: number }[] => {
    if (data === undefined) return [];
    const out: { i: number; s: number }[] = [];
    data.values.forEach((row, i) => row.forEach((v, si) => {
      if (v !== undefined && marks.has(markId(i, si))) out.push({ i, s: si });
    }));
    return out;
  };

  /**
   * One of the two marks, drawn over a mark of the data. The selected value
   * is outlined on the edge of a bar or a slice, and ringed close around a
   * point, which is too small to outline without hiding its colour; the
   * place of the keys is ringed a little outside a bar and further out
   * around a point, as a focus ring stands off what it rings, and on the
   * edge of a slice.
   */
  const ring = (el: SVGElement, id: string, which: 'selected' | 'keys'): SVGElement => {
    const cls = ['oad-c-ring', `oad-c-ring--${which}`];
    const at = (name: string): number => Number(el.getAttribute(name));
    const point = centers.get(id);
    if (point !== undefined) return s('circle', { class: cls, attrs: { cx: r1(point.x), cy: r1(point.y), r: r1(point.r + (which === 'keys' ? 7 : 2.5)) } });
    const out = which === 'keys' ? 3.5 : 0;
    if (el.localName === 'rect') return s('rect', { class: cls, attrs: { x: r1(at('x') - out), y: r1(at('y') - out), width: r1(at('width') + out * 2), height: r1(at('height') + out * 2), rx: r1((at('rx') || 0) + (out > 0 ? out : 0)) } });
    if (el.localName === 'circle') return s('circle', { class: cls, attrs: { cx: at('cx'), cy: at('cy'), r: r1(at('r') + out) } });
    return s('path', { class: cls, attrs: { d: el.getAttribute('d') ?? '' } });
  };

  const highlight = (): void => {
    for (const [id, el] of marks) setAttr(el, 'data-selected', chosen.has(id));
    rings?.replaceChildren();
    for (const id of chosen) {
      const el = marks.get(id);
      if (el !== undefined) rings?.append(ring(el, id, 'selected'));
    }
    const id = active === undefined ? undefined : markId(active.i, active.s);
    const el = id === undefined ? undefined : marks.get(id);
    if (id === undefined || el === undefined) {
      setAttr(plot, 'aria-activedescendant', null);
      return;
    }
    setAttr(plot, 'aria-activedescendant', id);
    // The place of the keys is shown only while the keyboard is in the plot.
    if (keys) rings?.append(ring(el, id, 'keys'));
  };

  /** Whether the plot has keyboard focus: it was reached with Tab, or a key has been used in it since the last press. */
  const keyboardIn = (): boolean => {
    try {
      return plot.matches(':focus-visible');
    } catch {
      return false;
    }
  };
  const setKeys = (on: boolean): void => {
    if (keys === on) return;
    keys = on;
    highlight();
  };
  plot.addEventListener('focus', () => setKeys(keyboardIn()));
  plot.addEventListener('pointerdown', () => setKeys(false));

  const showTip = (p: { i: number; s: number } | undefined): void => {
    const el = p === undefined ? undefined : marks.get(markId(p.i, p.s));
    if (p === undefined || el === undefined || typeof el.getBoundingClientRect !== 'function') {
      setAttr(tip, 'hidden', true);
      return;
    }
    setText(tip, tipWords(p.i, p.s));
    setAttr(tip, 'hidden', false);
    try {
      const box = plot.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      // The tip is centred over its mark, and kept inside the plot where a mark is near its edge.
      const half = Math.min(box.width / 2, tip.getBoundingClientRect().width / 2);
      const x = Math.max(half, Math.min(box.width - half, r.left + r.width / 2 - box.left));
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
  plot.addEventListener('pointerleave', () => showTip(keys ? active : undefined));
  plot.addEventListener('blur', () => {
    showTip(undefined);
    setKeys(false);
  });

  /** Moves the place of the keys; `say` puts its words in the live region, which a press that changes the selection leaves to the change. */
  const focusPoint = (p: { i: number; s: number }, say = true): void => {
    active = p;
    highlight();
    if (say) setText(live, pointWords(p.i, p.s));
    showTip(p);
  };
  const choose = (p: { i: number; s: number }): void => {
    if (!selectable || data === undefined) return;
    const series = data.series[p.s];
    if (series === undefined) return;
    void ctx.event('select', { index: p.i, series: series.field });
  };

  plot.addEventListener('keydown', (event) => {
    // Escape clears a selection the chart shows; with none shown it is left to what is around the chart.
    if (event.key === 'Escape') {
      if (selectable && chosen.size > 0) {
        event.preventDefault();
        void ctx.event('select', { index: null, series: null });
      }
      return;
    }
    const list_ = points();
    if (list_.length === 0) return;
    const cur = active === undefined ? -1 : list_.findIndex((p) => p.i === active!.i && p.s === active!.s);
    const sameSeries = (dir: 1 | -1): { i: number; s: number } | undefined => {
      const s0 = active?.s ?? list_[0]!.s;
      const inSeries = list_.filter((p) => p.s === s0);
      // A scatter's points are taken in the order they stand across the plot, which need not be the order of the records.
      const xs = data?.kind === 'scatter' ? data.xs : undefined;
      if (xs !== undefined) inSeries.sort((a, b) => (xs[a.i] ?? 0) - (xs[b.i] ?? 0) || a.i - b.i);
      const at = inSeries.findIndex((p) => active !== undefined && p.i === active.i);
      return inSeries[Math.min(inSeries.length - 1, Math.max(0, at < 0 ? 0 : at + dir))];
    };
    const sameCategory = (dir: 1 | -1): { i: number; s: number } | undefined => {
      if (active === undefined) return list_[0];
      const others = list_.filter((p) => p.i === active!.i);
      const at = others.findIndex((p) => p.s === active!.s);
      return others[Math.min(others.length - 1, Math.max(0, at + dir))];
    };
    // The keys follow what is seen: along the categories, and across the series of one category.
    const horizontal = data?.horizontal === true;
    let next: { i: number; s: number } | undefined;
    switch (event.key) {
      case 'ArrowRight':
        next = horizontal ? sameCategory(1) : cur < 0 ? list_[0] : sameSeries(1);
        break;
      case 'ArrowLeft':
        next = horizontal ? sameCategory(-1) : cur < 0 ? list_[0] : sameSeries(-1);
        break;
      case 'ArrowDown':
        next = horizontal ? (cur < 0 ? list_[0] : sameSeries(1)) : sameCategory(1);
        break;
      case 'ArrowUp':
        next = horizontal ? (cur < 0 ? list_[0] : sameSeries(-1)) : sameCategory(-1);
        break;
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
          setKeys(true);
          choose(active);
        }
        return;
      default:
        return;
    }
    if (next !== undefined) {
      event.preventDefault();
      keys = true;
      focusPoint(next);
    }
  });
  // A press selects what it lands on; a press of empty space changes nothing, since marks are thin and a miss must not lose the selection.
  plot.addEventListener('click', (event) => {
    const t = (event.target as Element | null)?.closest('.oad-c-mark');
    if (t === null || t === undefined) return;
    const i = Number(t.getAttribute('data-index'));
    const si = Number(t.getAttribute('data-series'));
    if (!Number.isInteger(i) || !Number.isInteger(si)) return;
    focusPoint({ i, s: si }, !selectable);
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
        legend.append(h('li', null, h('span', { class: 'oad-c-swatch', styles: { 'background-color': pieColor(i) }, attrs: { 'aria-hidden': 'true' } }), ctx.ordered(c), ' ', h('span', { class: 'oad-muted' }, total > 0 && v !== undefined ? ctx.ordered(ctx.format.number(Math.max(0, v) / total, 'percent', undefined, { maximumFractionDigits: 0 })) : '')));
      });
      return;
    }
    // One series needs no legend: the title names it.
    if (data.series.length < 2 || data.categories.length === 0) return;
    data.series.forEach((series, si) => {
      const shape = SHAPES[si % SHAPES.length] as string;
      legend.append(h('li', null, h('span', { class: ['oad-c-swatch', `oad-c-swatch--${data!.kind === 'bar' ? 'square' : shape}`], styles: { 'background-color': colorOf(si) }, attrs: { 'aria-hidden': 'true' } }), ctx.ordered(series.label)));
    });
  };

  const drawTable = (): void => {
    tableHead.replaceChildren();
    tableBody.replaceChildren();
    if (data === undefined) return;
    const d = data;
    // What the categories are heads their column; a series' unit is said once, in its heading.
    tableHead.append(h('th', { attrs: { scope: 'col' } }, d.categoryLabel !== '' ? ctx.ordered(d.categoryLabel) : ctx.hostWords(d.kind === 'scatter' ? 'Horizontal value' : 'Category')));
    for (const series of d.series) tableHead.append(h('th', { attrs: { scope: 'col', 'data-numeric': true } }, ctx.ordered(series.unit === undefined ? series.label : `${series.label} (${series.unit})`)));
    d.categories.forEach((c, i) => {
      const tr = h('tr', null, h('th', { attrs: { scope: 'row' } }, ctx.ordered(d.kind === 'scatter' ? numberText(d.xs[i]) : c)));
      // The selected value's cell is marked, and says so to those who hear the table.
      d.series.forEach((_, si) => {
        const on = isChosen(i, si);
        tr.append(h('td', { attrs: { 'data-numeric': true, 'data-selected': on } }, numberText(d.values[i]?.[si], si), ...(on ? [h('span', { class: 'oad-visually-hidden' }, ', selected')] : [])));
      });
      tableBody.append(tr);
    });
    setText(tableCaption, goalSentence(d));
    setAttr(tableCaption, 'hidden', d.goal === undefined);
  };

  /** The goal in words, with how many categories are at or above it when that can be counted: for one series, or for stacks. */
  const goalSentence = (d: Data): string => {
    if (d.goal === undefined) return '';
    const goal = d.goal.value;
    const shown = d.horizontal ? Math.min(d.categories.length, CHART_HORIZONTAL_BARS) : d.categories.length;
    let count = '';
    if (d.series.length === 1 || d.stacked) {
      const totals = d.values.slice(0, shown).map((row) => (row.every((v) => v === undefined) ? undefined : row.reduce<number>((a, v) => a + (v ?? 0), 0)));
      const known = totals.filter((t): t is number => t !== undefined);
      const reached = known.filter((t) => t >= goal).length;
      count = ` ${reached} of ${known.length} ${known.length === 1 ? 'is' : 'are'} at or above it.`;
    }
    return `${d.goal.label === '' ? 'Goal' : `Goal, ${d.goal.label}`}: ${goalText(d)}.${count}`;
  };

  /** What assistive technology is told with the plot: what the axes show, the unit, and the goal. */
  const describe = (d: Data): string => {
    const out: string[] = [];
    const unit = sharedUnit(d);
    if (d.categoryLabel !== '') out.push(`${d.kind === 'scatter' ? 'Horizontal axis' : d.kind === 'pie' ? 'Slices' : 'Categories'}: ${d.categoryLabel}.`);
    const values = d.kind === 'scatter' ? 'Vertical axis' : 'Values';
    if (d.valueLabel !== '') out.push(`${values}: ${d.valueLabel}${unit === undefined ? '' : `, in ${unit}`}.`);
    else if (unit !== undefined) out.push(`${values} in ${unit}.`);
    if (d.goal !== undefined) out.push(goalSentence(d));
    return out.join(' ');
  };

  return {
    element,
    update(node) {
      data = dataOf(ctx, node);
      // The presenter says whether values can be selected (the app handles select or keeps selected) and which are.
      const shown = isPlain(node.display) ? node.display : {};
      selectable = ctx.can('select') && (shown['selectable'] === true || (shown['selectable'] === undefined && ctx.handles('select')));
      const sel = selectable && isPlain(shown['selected']) ? shown['selected'] : undefined;
      const si = sel === undefined ? -1 : data.series.findIndex((x) => x.field === sel['series']);
      const picked = si < 0 || !Array.isArray(sel?.['items']) ? [] : (sel['items'] as unknown[]).filter((i): i is number => typeof i === 'number' && data!.values[i]?.[si] !== undefined);
      chosen = new Set(picked.map((i) => markId(i, si)));
      const label = labelOf(node);
      // As the app's card, the head shows the view's title as the page's heading, and the figure is only the card
      // around it: the label stays the accessible name of the plot.
      const cardTitle = ctx.card?.() ?? null;
      const card = cardTitle !== null;
      const title = cardTitle ?? label;
      if (actionNodes(node).length > 0 || card) {
        if (titleText.parentNode !== caption) caption.replaceChildren(titleText);
        setText(titleText, title);
        setAttr(titleText, 'hidden', title === '');
      } else if (titleText.parentNode === caption) caption.replaceChildren();
      cardHeading(titleText, card);
      const acts = actions.update(node, title);
      place(actions, caption, titleText, acts);
      if (!acts && !card) setText(caption, title);
      caption.classList.toggle('oad-c-headline', acts);
      setAttr(plot, 'aria-labelledby', card ? null : acts ? titleId : captionId);
      setAttr(plot, 'aria-label', card ? ownName(label, cardTitle) : null);
      setAttr(element, 'aria-labelledby', !card && acts && title !== '' ? titleId : null);
      setAttr(element, 'role', card ? 'none' : null);
      setAttr(element, 'data-app-card', card);
      setAttr(element, 'data-kind', data.kind);
      if (active !== undefined && (data.values[active.i]?.[active.s] === undefined)) active = undefined;
      setText(hint, data.categories.length > 0 ? (selectable ? 'Use the arrow keys to move between values, Enter to select one and Escape to clear the selection.' : 'Use the arrow keys to move between values.') : '');
      setAttr(hint, 'hidden', data.categories.length === 0);
      const described = data.categories.length === 0 ? '' : describe(data);
      setText(desc, described);
      setAttr(desc, 'hidden', described === '');
      setAttr(plot, 'aria-describedby', data.categories.length === 0 ? null : described === '' ? hintId : `${descId} ${hintId}`);
      const left = data.horizontal ? data.categories.length - CHART_HORIZONTAL_BARS : 0;
      setText(note, left > 0 ? `The first ${CHART_HORIZONTAL_BARS} of ${data.categories.length} categories are drawn; the table of the data lists them all.` : '');
      setAttr(note, 'hidden', left <= 0);
      setAttr(plot, 'data-selectable', selectable);
      setAttr(plot, 'data-stacked', data.stacked);
      setAttr(plot, 'data-several', data.series.length > 1);
      if (width === 0) width = Math.round(plot.clientWidth) || 600;
      draw();
      drawLegend();
      setAttr(legend, 'hidden', legend.children.length === 0);
      drawTable();
      setAttr(details, 'hidden', data.categories.length === 0);
      // A change of the selection is said, as a diagram says its own: the value now selected, or that the app cleared it.
      // A selection the chart no longer draws (its record filtered away) is not called cleared, since the app keeps it.
      const now = picked.length === 0 ? '' : `${picked.map((i) => data!.categories[i] ?? '').join('\n')}\n${data.series[si]?.field ?? ''}`;
      if (said !== undefined && now !== said) {
        const first = picked[0];
        if (first !== undefined) setText(live, pointWords(first, si));
        else if (node.props['selected'] === null || node.props['selected'] === undefined) setText(live, 'Selection cleared.');
      }
      said = now;
    },
    dispose() {
      observer?.disconnect();
      actions.dispose();
    },
  };
};
