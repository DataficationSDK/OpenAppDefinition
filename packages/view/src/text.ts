/**
 * A plain-text outline of a resolved view: roles, labels, values and state,
 * one node per line. Used in tests, in terminals and to read a view without
 * a browser. The output depends only on the tree, so it is deterministic.
 */
import { choiceForm, choiceOptions, choiceRole, optionMark, paletteMiss, PALETTE_LIMIT } from './choice.ts';
import type { ChoiceForm, ChoiceOption } from './choice.ts';
import { CANVAS_DEPTH, SceneCounter, symbolTable } from './canvas-scene.ts';
import { listMove } from './core-models.ts';
import { isObject } from './json.ts';
import { SLOT_ONCE } from './slots.ts';
import type { DoneMessage, Json, NavigationSectionItem, Question, ResolvedSurface, Section, ViewNode } from './types.ts';

const CORE = 'org.openappdefinition.core:';

/**
 * Characters removed from the outline, which a model or a terminal reads as
 * a string: the direction marks (U+200E, U+200F, U+061C), embeddings and
 * overrides (U+202A to U+202E), isolates (U+2066 to U+2069, which a text
 * of the app holds around each value it inserts), and the invisible U+200B,
 * U+2060 to U+2065 and U+FEFF. The joiners U+200C and U+200D are kept:
 * Persian words and joined emoji need them.
 */
const UNSHOWN = /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu;

/**
 * A value as JSON, at most about 200 characters: a long text cut before it
 * is quoted; a list or an object with its texts cut first, and named in
 * words when it is still too long, so that no quotation is left open.
 */
/**
 * What the groups and placed symbols of a scene hold: the groups, with the
 * shapes inside them counted, and the placements of each symbol, with the
 * shapes of the symbol and how many shapes the scene draws in all.
 */
function heldWords(scene: readonly Json[], symbols: Json | undefined): string {
  let groups = 0;
  let inGroups = 0;
  const uses = new Map<string, number>();
  const walk = (shapes: readonly Json[], depth: number, top: boolean): void => {
    for (const s of shapes) {
      if (!isObject(s)) continue;
      if (!top) inGroups++;
      if (s['kind'] === 'use' && typeof s['symbol'] === 'string') uses.set(s['symbol'], (uses.get(s['symbol']) ?? 0) + 1);
      if (s['kind'] === 'group') {
        groups++;
        if (Array.isArray(s['shapes']) && depth < CANVAS_DEPTH) walk(s['shapes'], depth + 1, false);
      }
    }
  };
  walk(scene, 0, true);
  if (groups === 0 && uses.size === 0) return '';
  const table = symbolTable(symbols);
  const parts: string[] = [];
  if (groups > 0) parts.push(`${groups} group(s) holding ${inGroups} shape(s)`);
  const names = [...uses.keys()];
  for (const name of names.slice(0, 5)) {
    const held = table.shapes.get(name);
    parts.push(`${uses.get(name)} use(s) of ${q(name)}${held === undefined ? ', not a symbol' : ` of ${held.length} shape(s)`}`);
  }
  if (names.length > 5) parts.push(`uses of ${names.length - 5} more symbol(s)`);
  if (uses.size > 0) parts.push(`${new SceneCounter(table).list(scene, 0).shapes} shape(s) drawn in all`);
  return `, ${parts.join(', ')}`;
}

function q(v: Json | undefined): string {
  if (typeof v === 'string') return JSON.stringify(v.length > 200 ? `${v.slice(0, 200)}...` : v);
  if (v === undefined) return 'none';
  const t = JSON.stringify(v);
  if (t.length <= 200) return t;
  const shorter = JSON.stringify(v, (_k, x: unknown) => (typeof x === 'string' && x.length > 40 ? `${x.slice(0, 40)}...` : x));
  return shorter.length <= 200 ? shorter : `(${Array.isArray(v) ? 'a list' : 'a value'} too long to print)`;
}

/**
 * A word the outline prints without quoting it (an id, a code, a name from
 * the definition): as it is when it is a plain word, else quoted as a text
 * is, so that nothing the app holds can pose as the outline's own words.
 */
function word(v: Json | undefined): string {
  const t = typeof v === 'string' ? v : String(v);
  return /^[A-Za-z0-9_.:\-#@/+$~]{1,200}$/.test(t) ? t : q(t);
}

/** A slot instance's id: a key the presenter already wrote as JSON (such as `"flights"` or `3`), or a plain word, as it is; anything else quoted. */
function instanceId(id: string): string {
  if (id.startsWith('"')) {
    try {
      if (typeof JSON.parse(id) === 'string' && id.length <= 202) return id;
    } catch {
      // Not a key written as JSON.
    }
  }
  return word(id);
}

/** What the host that draws the view tells the outline about how it draws. */
export interface TextHost {
  /** Whether the host draws the symbol of this name. */
  drawsIcon(name: string): boolean;
}

/**
 * The host of the outline being written: set by `renderText` for the time
 * it writes, which is synchronous. Without one a choice is named by the
 * catalog's role and its options without the form a host gives them.
 */
let host: TextHost | undefined;

function shortName(control: string | null): string {
  if (control === null) return 'placeholder';
  return control.startsWith(CORE) ? control.slice(CORE.length) : control;
}

/** Formats of a number the page shows in the person's own notation, and of a table column besides; plain and text are shown as they are. */
const NUMBER_FORMATS: ReadonlySet<string> = new Set(['currency', 'percent']);
const COLUMN_FORMATS: ReadonlySet<string> = new Set(['number', 'currency', 'percent', 'date', 'datetime', 'boolean']);
/** The one format a progress shows in a notation of its own: its share is always a percentage. */
const CURRENCY_ONLY: ReadonlySet<string> = new Set(['currency']);

/**
 * The words beside a value whose format is money where no currency is
 * known for the person: the page shows it as a plain number. A currency
 * format with `currency: null` is such a value: the presenter itself turns
 * it into a plain number, and a reader that knows the definition asked for
 * money (a look does) gives it back as `currency` with `currency: null`.
 */
export const NO_CURRENCY_WORDS = 'currency format, shown as a plain number because the host knows no currency for this person';

/**
 * The format the definition gives a value, in its own words in brackets,
 * such as ` (currency)` or ` (currency EUR)`: the page shows the value in
 * the person's notation, and the outline names the format beside the value
 * as it is stored. Empty for a format that shows the value as it is.
 */
function formatWords(format: Json | undefined, currency: Json | undefined, known: ReadonlySet<string>): string {
  if (typeof format !== 'string' || !known.has(format)) return '';
  if (format === 'currency' && currency === null) return ` (${NO_CURRENCY_WORDS})`;
  const code = format === 'currency' && typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? ` ${currency}` : '';
  return ` (${format}${code})`;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Whether a text is a calendar date, which the page shows as a date. */
function isDate(s: string): boolean {
  const m = ISO_DATE.exec(s);
  if (m === null) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** Whether a text is a date and a time, which the page shows as one. */
function isStamp(s: string): boolean {
  return ISO_STAMP.test(s) && Number.isFinite(Date.parse(s));
}

/** Series of a chart the page draws, at most; a pie draws only the first. */
const MAX_SERIES = 24;

/** A series by the words the page gives it: its label, or else its field. */
function seriesLabel(s: { [key: string]: Json }): string {
  return typeof s['label'] === 'string' ? s['label'] : String(s['field']);
}

/** The series a chart draws: those that name a field, at most `MAX_SERIES`, and only the first of a pie. */
function drawnSeries(p: Record<string, Json>): { [key: string]: Json }[] {
  const series = (Array.isArray(p['series']) ? p['series'] : []).filter((s): s is { [key: string]: Json } => isObject(s) && typeof s['field'] === 'string').slice(0, MAX_SERIES);
  return p['kind'] === 'pie' ? series.slice(0, 1) : series;
}

/**
 * A progress's share as the page writes it, a whole percentage by `Intl`
 * (so 11.5 of 20 is 58%), in one fixed locale so that the outline is the
 * same on every machine.
 */
const SHARE = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 0 });

/** Records of a chart printed, at most. */
const MAX_RECORDS = 12;

function own(record: Json | undefined, key: Json | undefined): Json | undefined {
  return isObject(record) && typeof key === 'string' && Object.hasOwn(record, key) ? record[key] : undefined;
}

function optionLabel(props: Record<string, Json>, value: Json | undefined): string {
  const options = Array.isArray(props['options']) ? props['options'] : [];
  const found = options.find((o) => isObject(o) && o['value'] === value);
  return isObject(found) && typeof found['label'] === 'string' ? q(found['label']) : q(value);
}

/** A color's name or a symbol's name as the outline prints it: a plain word as it is, anything else quoted, a long one cut. */
function markName(name: string): string {
  return name.length > 40 ? q(`${name.slice(0, 40)}...`) : word(name);
}

/** An option's label as the outline prints it: its own label, or else its value. */
function optionWords(o: ChoiceOption): string {
  return o.label === undefined ? q(o.value) : q(o.label);
}

/**
 * A choice as the host draws it: the form when it is a palette, the picked
 * option, the options the host offers each with the color or the symbol it
 * shows (`(name)` in a palette, `(color name)` or `(symbol name)` before a
 * radio button's label), and, when options name colors or symbols and no
 * palette is drawn, why not.
 */
function drawnChoice(p: Record<string, Json>, h: TextHost): string[] {
  const options = choiceOptions(p['options'], (name) => h.drawsIcon(name));
  const form: ChoiceForm = choiceForm(options);
  const out: string[] = [];
  if (form === 'swatch') out.push('color palette');
  if (form === 'icon') out.push('symbol palette');
  out.push(`value ${p['value'] === null || p['value'] === undefined ? 'none' : optionLabel(p, p['value'])}`);
  const palette = form === 'swatch' || form === 'icon';
  out.push(`options ${options.map((o) => {
    const mark = optionMark(o, form);
    if (mark === undefined) return optionWords(o);
    return `${optionWords(o)} (${palette ? '' : mark.kind === 'swatch' ? 'color ' : 'symbol '}${markName(mark.name)})`;
  }).join(', ')}`);
  if (p['required'] === true) out.push('required');
  const miss = paletteMiss(options);
  if (miss !== undefined) {
    const why = miss.reason === 'many' ? `${miss.count} options, at most ${PALETTE_LIMIT}` : miss.reason === 'mixed' ? 'colors and symbols mixed' : `${optionWords(miss.option)} has no ${miss.kind === 'swatch' ? 'color' : 'symbol the host draws'}`;
    out.push(`[not a palette: ${why}]`);
  }
  return out;
}

/** The role a node is drawn with: a choice's comes from the form the host gives it, when the outline knows the host. */
function roleOf(node: ViewNode): string {
  if (host === undefined || node.control !== `${CORE}choice`) return node.accessibility.role;
  return choiceRole(choiceForm(choiceOptions(node.props['options'], (name) => host!.drawsIcon(name))));
}

/** Facts about a node beyond its role and label, by control. */
function facts(node: ViewNode): string[] {
  const p = node.props;
  const out: string[] = [];
  const d = isObject(node.display) ? node.display : {};
  switch (shortName(node.control)) {
    case 'stack':
      if (p['direction'] === 'horizontal') out.push('horizontal');
      break;
    case 'grid':
      out.push(`${q(p['columns'])} columns`);
      break;
    case 'group':
      if (typeof p['description'] === 'string') out.push(q(p['description']));
      break;
    case 'text':
      out.push(d['format'] === 'markdown' ? 'markdown' : q(p['value']));
      if (p['style'] !== undefined && p['style'] !== 'body') out.push(word(p['style']));
      break;
    case 'heading':
      out.push(`level ${q(p['level'])}`, q(p['value']));
      break;
    case 'stat': {
      // A number is shown in its format; a date or a date and time as one; any other text as it is.
      const v = p['value'];
      const words = typeof v === 'number' ? formatWords(p['format'], p['currency'], NUMBER_FORMATS) : typeof v === 'string' ? (isDate(v) ? ' (date)' : isStamp(v) ? ' (datetime)' : '') : '';
      out.push(`value ${q(v)}${words}`);
      if (isObject(p['trend'])) out.push(`trend ${q(p['trend']['direction'])}${typeof p['trend']['label'] === 'string' ? ` ${q(p['trend']['label'])}` : ''}`);
      break;
    }
    case 'progress': {
      // As the page shows it: the share of the most, which is 100 when none is given, and with a percent format the share alone; only money is a format of its own.
      const v = typeof p['value'] === 'number' && Number.isFinite(p['value']) ? p['value'] : undefined;
      const max = typeof p['max'] === 'number' && Number.isFinite(p['max']) && p['max'] > 0 ? p['max'] : 100;
      const share = v === undefined ? '' : SHARE.format(Math.min(max, Math.max(0, v)) / max);
      out.push(v === undefined ? 'in progress' : p['format'] === 'percent' ? share : `${q(v)} of ${q(max)} (${share})${formatWords(p['format'], p['currency'], CURRENCY_ONLY)}`);
      break;
    }
    case 'badge':
      if (p['tone'] !== undefined && p['tone'] !== 'neutral') out.push(word(p['tone']));
      break;
    case 'alert':
      out.push(word(p['tone']));
      if (typeof p['message'] === 'string') out.push(q(p['message']));
      if (p['dismissible'] === true) out.push('dismissible');
      break;
    case 'button':
      if (p['emphasis'] !== undefined && p['emphasis'] !== 'medium') out.push(`${word(p['emphasis'])} emphasis`);
      if (p['destructive'] === true) out.push('destructive');
      if (typeof p['icon'] === 'string') out.push(`icon ${word(p['icon'])}`);
      if (p['iconOnly'] === true) out.push('icon only');
      break;
    case 'link':
      if (typeof p['view'] === 'string') out.push(`to view ${word(p['view'])}`);
      else if (typeof p['url'] === 'string') out.push(`to ${q(p['url'])}`);
      else out.push('to nowhere');
      break;
    case 'image':
      out.push(p['source'] === null || p['source'] === undefined ? 'not loaded' : `source ${q(p['source'])}`);
      break;
    case 'icon':
      out.push(word(p['name']));
      break;
    case 'textInput':
    case 'numberInput':
    case 'dateInput':
    case 'slider':
      out.push(`value ${q(p['value'] ?? null)}${shortName(node.control) === 'numberInput' || shortName(node.control) === 'slider' ? formatWords(p['format'], p['currency'], NUMBER_FORMATS) : ''}`);
      if (p['required'] === true) out.push('required');
      break;
    case 'toggle':
      out.push(p['value'] === true ? 'on' : 'off');
      break;
    case 'choice':
      if (host !== undefined) {
        out.push(...drawnChoice(p, host));
        break;
      }
      out.push(`value ${p['value'] === null || p['value'] === undefined ? 'none' : optionLabel(p, p['value'])}`);
      out.push(`options ${(Array.isArray(p['options']) ? p['options'] : []).map((o) => optionLabel(p, isObject(o) ? o['value'] : null)).join(', ')}`);
      if (p['required'] === true) out.push('required');
      break;
    case 'multiChoice':
      out.push(`value ${(Array.isArray(p['value']) ? p['value'] : []).map((v) => optionLabel(p, v)).join(', ') || 'none'}`);
      break;
    case 'fileInput':
      out.push(`${Array.isArray(p['value']) ? p['value'].length : 0} file(s)`);
      if (p['required'] === true) out.push('required');
      break;
    case 'form':
      out.push(d['valid'] === true ? 'valid' : 'not valid');
      if (typeof p['submitLabel'] === 'string') out.push(`submit ${q(p['submitLabel'])}`);
      if (typeof p['cancelLabel'] === 'string') out.push(`cancel ${q(p['cancelLabel'])}`);
      break;
    case 'list': {
      out.push(`${q(d['count'] ?? 0)} item(s)`);
      if (d['count'] === 0 && typeof p['empty'] === 'string') out.push(`empty ${q(p['empty'])}`);
      // Whether a person puts its items in order, and the lists of its move group its items can go to, by the labels a host names them by.
      const move = listMove(node);
      if (move?.reorderable === true) out.push('ordered by a person');
      const to = move?.to ?? [];
      if (to.length > 0) out.push(`moves items to ${to.map((t) => q(t.label)).join(', ')}`);
      break;
    }
    case 'table':
      out.push(`${q(d['count'] ?? 0)} row(s)`);
      if (d['pageCount'] !== 1) out.push(`page ${q(d['page'])} of ${d['pageCount'] === null ? `unknown${d['hasNext'] === true ? ', more' : ''}` : q(d['pageCount'])}`);
      if (isObject(d['sort'])) out.push(`sorted by ${q(d['sort']['field'])} ${word(d['sort']['direction'])}`);
      if (d['count'] === 0 && typeof p['empty'] === 'string') out.push(`empty ${q(p['empty'])}`);
      break;
    case 'chart': {
      out.push(word(p['kind']), ...(p['kind'] === 'bar' && p['orientation'] === 'horizontal' ? ['horizontal'] : []), `${Array.isArray(p['items']) ? p['items'].length : 0} record(s)`);
      const drawn = drawnSeries(p);
      // A unit is said with plain numbers only; a series' own, which overrides the chart's, beside its name.
      const plain = (s: { [key: string]: Json }): boolean => !NUMBER_FORMATS.has(String(s['format'] ?? p['format']));
      const ownUnit = (s: { [key: string]: Json }): string => (typeof s['unit'] === 'string' && s['unit'] !== '' && plain(s) ? ` (unit ${q(s['unit'])})` : '');
      out.push(`series ${drawn.map((s) => `${q(seriesLabel(s))}${formatWords(s['format'] ?? p['format'], s['currency'] ?? p['currency'], NUMBER_FORMATS)}${ownUnit(s)}`).join(', ')}`);
      if (typeof p['unit'] === 'string' && drawn.some((s) => s['unit'] === undefined && plain(s))) out.push(`unit ${q(p['unit'])}`);
      if (typeof p['categoryLabel'] === 'string') out.push(`category axis ${q(p['categoryLabel'])}`);
      if (typeof p['valueLabel'] === 'string') out.push(`value axis ${q(p['valueLabel'])}`);
      const goal = p['goal'];
      if (isObject(goal) && typeof goal['value'] === 'number') out.push(`goal ${q(goal['value'])}${typeof goal['label'] === 'string' ? ` ${q(goal['label'])}` : ''}`);
      // The value selected, by its record's category and its series' label, as the page says it.
      const sel = isObject(d['selected']) ? d['selected'] : null;
      const at = sel !== null && Array.isArray(sel['items']) ? sel['items'][0] : undefined;
      if (sel !== null && typeof at === 'number') {
        const records = Array.isArray(p['items']) ? p['items'] : [];
        const s = drawn.find((x) => x['field'] === sel['series']);
        out.push(`selected ${categoryOf(records[at], p['category'], at)}, ${q(s === undefined ? String(sel['series']) : seriesLabel(s))}`);
      }
      break;
    }
    case 'diagram': {
      const boxes = Array.isArray(p['boxes']) ? p['boxes'] : [];
      const groups = Array.isArray(p['groups']) ? p['groups'] : [];
      out.push(`${boxes.length} box(es), ${Array.isArray(p['connections']) ? p['connections'].length : 0} connection(s)${groups.length > 0 ? `, ${groups.length} group(s)` : ''}`);
      if (typeof p['selected'] === 'string') out.push(`selected ${q(boxLabel(p, p['selected']))}`);
      const lit = Array.isArray(p['highlight']) ? p['highlight'] : [];
      if (lit.length > 0) out.push(`highlight ${lit.map((id) => highlightName(p, id)).join(', ')}`);
      if (typeof p['summary'] === 'string') out.push(q(p['summary']));
      break;
    }
    case 'canvas': {
      const scene = Array.isArray(p['scene']) ? p['scene'] : [];
      let paths = 0;
      let points = 0;
      for (const s of scene) {
        if (!isObject(s) || s['kind'] !== 'path') continue;
        paths++;
        if (Array.isArray(s['points'])) for (const pt of s['points']) if (isObject(pt) && typeof pt['x'] === 'number' && Number.isFinite(pt['x']) && typeof pt['y'] === 'number' && Number.isFinite(pt['y'])) points++;
      }
      out.push(`${scene.length} shape(s)${paths > 0 ? `, ${paths} path(s) through ${points} point(s)` : ''}${heldWords(scene, p['symbols'])}`);
      if (p['mode'] === 'light' || p['mode'] === 'dark') out.push(`drawn in ${p['mode']} mode`);
      if (typeof p['summary'] === 'string') out.push(q(p['summary']));
      break;
    }
    case 'tabs':
      out.push(`tabs ${(Array.isArray(d['tabs']) ? d['tabs'] : []).map((t) => (isObject(t) ? `${t['index'] === d['selected'] ? '*' : ''}${q(t['label'])}` : '')).join(', ')}`);
      break;
    case 'dialog':
      out.push(p['open'] === true ? 'open' : 'closed');
      break;
    default:
      if (!node.control?.startsWith(CORE)) {
        for (const k of Object.keys(p).sort()) {
          const v = p[k];
          if (v === null || typeof v === 'object' || k === labelPropOf(node)) continue;
          out.push(`${k} ${q(v)}`);
        }
      }
  }
  return out;
}

function labelPropOf(node: ViewNode): string | undefined {
  for (const [k, v] of Object.entries(node.props)) if (typeof v === 'string' && v === node.accessibility.label) return k;
  return undefined;
}

function flags(node: ViewNode): string[] {
  const out: string[] = [];
  if (node.replaced !== null) out.push(`${word(node.replaced.by)} for ${word(shortName(node.replaced.requested))}`);
  if (node.variant !== null) out.push(`variant ${word(node.variant)}`);
  if (node.hidden) out.push('hidden');
  if (node.disabled) out.push('disabled');
  for (const p of node.problems) out.push(`problem: ${q(p.message)}`);
  for (const b of node.blocked) out.push(`blocked ${word(`${b.prop}${b.path}`)} (${word(b.code)})`);
  for (const d of node.degraded) out.push(`degraded: ${d}`);
  if (node.error !== null) out.push(`error (${node.error.by === 'app' ? "app's words" : "host's words"}): ${q(node.error.message)}`);
  if (node.handled.length > 0) out.push(`on ${node.handled.map(word).join(', ')}`);
  const bound = Object.entries(node.writable).filter(([, m]) => m === 'bound').map(([k]) => k);
  if (bound.length > 0) out.push(`bound ${bound.map(word).join(', ')}`);
  return out;
}

/** A node's line; `labelled` is false for a group that is a tab's panel, whose title its tab already shows, as the page does. */
function line(node: ViewNode, depth: number, labelled = true): string {
  const head = `${'  '.repeat(depth)}- ${roleOf(node)} (${shortName(node.control)})${node.accessibility.label === null || !labelled ? '' : ` ${q(node.accessibility.label)}`}`;
  const rest = [...facts(node), ...flags(node).map((f) => `[${f}]`)];
  return rest.length === 0 ? head : `${head} ${rest.join(' ')}`;
}

function inline(node: ViewNode): string {
  const rest = [...facts(node), ...flags(node).map((f) => `[${f}]`)];
  return `${roleOf(node)} (${shortName(node.control)})${node.accessibility.label === null ? '' : ` ${q(node.accessibility.label)}`}${rest.length === 0 ? '' : ` ${rest.join(' ')}`}`;
}

function isLeaf(node: ViewNode): boolean {
  return node.children.length === 0 && Object.values(node.slots).every((s) => s.length === 0);
}

function rows(node: ViewNode, depth: number, out: string[]): void {
  const d = isObject(node.display) ? node.display : {};
  const cells = Array.isArray(node.slots['cell']) ? node.slots['cell'] : [];
  const byId = new Map(cells.map((c) => [c.id, c.nodes]));
  const columns = Array.isArray(node.props['columns']) ? node.props['columns'] : [];
  const pad = '  '.repeat(depth + 1);
  out.push(`${pad}columns: ${columns.map((c) => (isObject(c) ? `${q(c['label'])}${formatWords(c['format'], c['currency'], COLUMN_FORMATS)}` : '')).join(' | ')}`);
  for (const row of Array.isArray(d['rows']) ? d['rows'] : []) {
    if (!isObject(row)) continue;
    const nested: [string, ViewNode[]][] = [];
    const parts = (Array.isArray(row['cells']) ? row['cells'] : []).map((c) => {
      if (!isObject(c)) return '';
      if (typeof c['slot'] === 'string') {
        const found = byId.get(c['slot']) ?? [];
        if (found.length === 0) return '(empty)';
        if (found.every(isLeaf)) return `(${found.map(inline).join('; ')})`;
        nested.push([String(c['field']), found]);
        return '(below)';
      }
      return q(c['value']);
    });
    out.push(`${pad}row${row['selected'] === true ? ' [selected]' : ''}: ${parts.join(' | ')}`);
    for (const [field, found] of nested) {
      out.push(`${pad}  cell ${word(field)}:`);
      for (const n of found) walk(n, depth + 3, out);
    }
  }
}

/** The category of a chart's record as the page shows it when it is not a text or a number: yes or no, or the record's place. */
function categoryOf(item: Json | undefined, category: Json | undefined, i: number): string {
  const v = own(item, category);
  if ((typeof v === 'string' && v !== '') || (typeof v === 'number' && Number.isFinite(v))) return q(v);
  if (typeof v === 'boolean') return q(v ? 'Yes' : 'No');
  return q(`Item ${i + 1}`);
}

/**
 * A chart's records, at most `MAX_RECORDS`, one line each: the category and
 * the value of each series it draws (a pie draws only the first), as stored.
 * A value that is not a number is not drawn, and the line says so.
 */
function records(node: ViewNode, depth: number, out: string[]): void {
  const p = node.props;
  const items = Array.isArray(p['items']) ? p['items'] : [];
  const drawn = drawnSeries(p);
  const pad = '  '.repeat(depth + 1);
  items.slice(0, MAX_RECORDS).forEach((item, i) => {
    out.push(`${pad}record ${categoryOf(item, p['category'], i)}: ${drawn.map((s) => {
      const v = own(item, s['field']);
      return `${q(seriesLabel(s))} ${typeof v === 'number' && Number.isFinite(v) ? q(v) : 'not drawn'}`;
    }).join(', ')}`);
  });
  if (items.length > MAX_RECORDS) out.push(`${pad}and ${items.length - MAX_RECORDS} more`);
}

/** Lines of a diagram printed for its boxes and for its connections, each at most; the page shows a table no longer than this. */
const MAX_DIAGRAM_LINES = 50;

/** A box of a diagram by the words the page shows on it: its label, or else its id. */
function boxLabel(p: Record<string, Json>, id: Json | undefined): string {
  const found = (Array.isArray(p['boxes']) ? p['boxes'] : []).find((b) => isObject(b) && b['id'] === id);
  return isObject(found) && typeof found['label'] === 'string' ? found['label'] : String(id);
}

/** What an id of highlight names: a box by its label, or a connection by its ends. */
function highlightName(p: Record<string, Json>, id: Json): string {
  const c = (Array.isArray(p['connections']) ? p['connections'] : []).find((x) => isObject(x) && x['id'] === id);
  return isObject(c) ? `${q(boxLabel(p, c['from']))} to ${q(boxLabel(p, c['to']))}` : q(boxLabel(p, id));
}

/**
 * A diagram's groups with their boxes, then its connections as `A to B:
 * label`, at most `MAX_DIAGRAM_LINES` of each. A box of no group, in a
 * diagram with groups, is printed after them under `no group`.
 */
function diagramLines(node: ViewNode, depth: number, out: string[]): void {
  const p = node.props;
  const pad = '  '.repeat(depth + 1);
  const boxes = (Array.isArray(p['boxes']) ? p['boxes'] : []).filter((x): x is { [key: string]: Json } => isObject(x));
  const groups = (Array.isArray(p['groups']) ? p['groups'] : []).filter((x): x is { [key: string]: Json } => isObject(x));
  const boxLine = (b: { [key: string]: Json }, indent: string): string =>
    `${indent}box ${q(b['label'])}${typeof b['kind'] === 'string' && b['kind'] !== 'box' ? ` (${word(b['kind'])})` : ''}${typeof b['detail'] === 'string' ? `: ${q(b['detail'])}` : ''}`;
  let printed = 0;
  const print = (list: { [key: string]: Json }[], indent: string): void => {
    for (const b of list) {
      if (printed++ < MAX_DIAGRAM_LINES) out.push(boxLine(b, indent));
    }
  };
  if (groups.length === 0) print(boxes, pad);
  else {
    const ids = new Set(groups.map((g) => g['id']));
    for (const g of groups) {
      const inGroup = boxes.filter((b) => b['group'] === g['id']);
      if (printed < MAX_DIAGRAM_LINES) out.push(`${pad}group ${q(g['label'])}:`);
      print(inGroup, `${pad}  `);
    }
    const loose = boxes.filter((b) => !ids.has(b['group'] ?? null));
    if (loose.length > 0) {
      if (printed < MAX_DIAGRAM_LINES) out.push(`${pad}no group:`);
      print(loose, `${pad}  `);
    }
  }
  if (boxes.length > MAX_DIAGRAM_LINES) out.push(`${pad}and ${boxes.length - MAX_DIAGRAM_LINES} more box(es)`);
  const connections = (Array.isArray(p['connections']) ? p['connections'] : []).filter((x): x is { [key: string]: Json } => isObject(x));
  for (const c of connections.slice(0, MAX_DIAGRAM_LINES)) {
    const how = [c['style'] === 'dashed' ? 'dashed' : '', c['arrows'] === 'both' ? 'both ways' : c['arrows'] === 'none' ? 'no arrows' : ''].filter((x) => x !== '');
    out.push(`${pad}${q(boxLabel(p, c['from']))} to ${q(boxLabel(p, c['to']))}${typeof c['label'] === 'string' ? `: ${q(c['label'])}` : ''}${how.length > 0 ? ` (${how.join(', ')})` : ''}`);
  }
  if (connections.length > MAX_DIAGRAM_LINES) out.push(`${pad}and ${connections.length - MAX_DIAGRAM_LINES} more connection(s)`);
}

/** Lines of a formatted text printed at most, and rows of each of its tables. */
const MAX_FORMATTED_LINES = 40;
const MAX_FORMATTED_ROWS = 8;

type Rec = { [key: string]: Json };

function recs(v: Json | undefined): Rec[] {
  return Array.isArray(v) ? v.filter((x): x is Rec => isObject(x)) : [];
}

/** The words of runs without their markup. */
function words(runs: Json | undefined): string {
  return recs(runs).map((r) => (typeof r['text'] === 'string' ? r['text'] : '')).join('');
}

/** The links of runs, as `[link "words": address]`, one per link. */
function linkFlags(runs: Json | undefined, links: Json[]): string {
  const out: string[] = [];
  let at: number | undefined;
  let said = '';
  const close = (): void => {
    if (at !== undefined) out.push(`[link ${q(said)}: ${q(links[at])}]`);
    at = undefined;
    said = '';
  };
  for (const r of recs(runs)) {
    const l = typeof r['link'] === 'number' ? r['link'] : undefined;
    if (l !== at) close();
    if (l !== undefined) {
      at = l;
      said += typeof r['text'] === 'string' ? r['text'] : '';
    }
  }
  close();
  return out.length === 0 ? '' : ` ${out.join(' ')}`;
}

/**
 * A formatted text's blocks, one line each, without the markup: headings
 * with their level, paragraphs and list items as their words with their
 * links after them, code as one quoted text, quotations with their blocks
 * below, and tables by their columns and rows. At most
 * `MAX_FORMATTED_LINES` lines are printed, and the rest are counted.
 */
function formattedLines(node: ViewNode, depth: number, out: string[]): void {
  const d = isObject(node.display) ? node.display : {};
  const links = Array.isArray(d['links']) ? d['links'] : [];
  let printed = 0;
  let over = 0;
  const say = (pad: number, line: string): void => {
    if (printed < MAX_FORMATTED_LINES) out.push(`${'  '.repeat(pad)}${line}`);
    else over++;
    printed++;
  };
  const blocks = (list: Json | undefined, pad: number): void => {
    for (const b of recs(list)) block(b, pad, '');
  };
  const block = (b: Rec, pad: number, lead: string): void => {
    switch (b['kind']) {
      case 'heading':
        say(pad, `${lead}heading ${q(b['level'])}: ${q(words(b['runs']))}${linkFlags(b['runs'], links)}`);
        break;
      case 'paragraph':
        say(pad, `${lead}${q(words(b['runs']))}${linkFlags(b['runs'], links)}`);
        break;
      case 'code':
        say(pad, `${lead}code ${q(b['text'])}`);
        break;
      case 'rule':
        say(pad, `${lead}rule`);
        break;
      case 'quote':
        say(pad, `${lead}quote:`);
        blocks(b['blocks'], pad + 1);
        break;
      case 'list': {
        const start = typeof b['start'] === 'number' ? b['start'] : 1;
        const items = Array.isArray(b['items']) ? b['items'] : [];
        items.forEach((item, i) => {
          const parts = recs(item);
          const mark = b['ordered'] === true ? `${start + i}.` : '-';
          const first = parts[0];
          if (first === undefined) say(pad, `${mark} (empty)`);
          else block(first, pad, `${mark} `);
          for (const rest of parts.slice(1)) block(rest, pad + 1, '');
        });
        break;
      }
      case 'table': {
        const rows = Array.isArray(b['rows']) ? b['rows'] : [];
        const cells = (row: Json | undefined): string => (Array.isArray(row) ? row.map((c) => q(words(c))).join(' | ') : '');
        say(pad, `${lead}table of ${rows.length} row${rows.length === 1 ? '' : 's'}, columns: ${cells(b['header'])}`);
        for (const row of rows.slice(0, MAX_FORMATTED_ROWS)) say(pad + 1, `row: ${cells(row)}`);
        if (rows.length > MAX_FORMATTED_ROWS) say(pad + 1, `and ${rows.length - MAX_FORMATTED_ROWS} more rows`);
        break;
      }
    }
  };
  blocks(d['blocks'], depth + 1);
  if (over > 0) out.push(`${'  '.repeat(depth + 1)}and ${over} more line${over === 1 ? '' : 's'}`);
}

/** Whether a slot holds the one instance of a slot filled once, such as a control's `actions`. */
function once(instances: readonly { id: string }[]): boolean {
  return instances.length === 1 && instances[0]!.id === SLOT_ONCE;
}

/**
 * The slots filled once, each on a line of its own right under the control,
 * named: `actions: button (button) "Export" icon download [on press]`. A
 * horizontal row of parts that each fit on a line is written on that line,
 * one part after another; anything larger is written below the name.
 */
function onceSlots(node: ViewNode, depth: number, out: string[]): void {
  const pad = '  '.repeat(depth + 1);
  for (const [slot, instances] of Object.entries(node.slots).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!once(instances)) continue;
    const nodes = instances[0]!.nodes;
    if (nodes.length === 0) continue;
    const parts = nodes.flatMap((n) => (n.control === `${CORE}stack` && !n.hidden && n.children.length > 0 && flags(n).length === 0 ? n.children : [n]));
    if (parts.every(isLeaf)) out.push(`${pad}${word(slot)}: ${parts.map(inline).join('; ')}`);
    else {
      out.push(`${pad}${word(slot)}:`);
      for (const n of nodes) walk(n, depth + 2, out);
    }
  }
}

function walk(node: ViewNode, depth: number, out: string[], panel = false): void {
  out.push(line(node, depth, !(panel && node.control === `${CORE}group`)));
  onceSlots(node, depth, out);
  if (node.control === `${CORE}chart`) records(node, depth, out);
  if (node.control === `${CORE}diagram`) diagramLines(node, depth, out);
  if (node.control === `${CORE}text` && isObject(node.display) && node.display['format'] === 'markdown') formattedLines(node, depth, out);
  if (node.control === `${CORE}table`) {
    rows(node, depth, out);
  } else {
    for (const [slot, instances] of Object.entries(node.slots).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (once(instances)) continue;
      for (const inst of instances) {
        if (inst.nodes.length === 0) continue;
        out.push(`${'  '.repeat(depth + 1)}${word(slot)} ${instanceId(inst.id)}:`);
        for (const n of inst.nodes) walk(n, depth + 2, out);
      }
    }
  }
  for (const c of node.children) walk(c, depth + 1, out, node.control === `${CORE}tabs`);
}

/** Where a question waits: the node that asked, by role and label, or the host itself. */
function questionLine(question: Question, byKey: ReadonlyMap<string, ViewNode>): string {
  const at = question.key === null ? undefined : byKey.get(question.key);
  const where = question.kind === 'agent' ? `asked by agent ${q(question.agent?.name ?? question.agent?.id ?? '')}` : question.kind === 'person' ? 'asked by you from another session' : `at ${at === undefined ? 'a node no longer shown' : `${roleOf(at)} (${shortName(at.control)})${at.accessibility.label === null ? '' : ` ${q(at.accessibility.label)}`}`}`;
  const message = question.message === null ? '' : ` ${q(question.message.text)} (${question.message.by === 'app' ? "app's words" : "host's words"})`;
  const cut = Array.isArray(question.cut) && question.cut.length > 0 ? ` [cut: ${question.cut.map((c) => `${c.pointer === '' ? 'the whole input' : word(c.pointer)} of ${c.length} characters`).join(', ')}]` : '';
  // The input is printed whole: it is already bounded, and every field of it is part of what is confirmed.
  const input = ` input ${JSON.stringify(question.input)}${cut}`;
  return `question ${word(question.id)}: confirm ${word(`${question.part.length > 0 ? `${question.part.join('.')}.` : ''}${question.action}`)} ${where}${message}${input}`;
}

function index(node: ViewNode, byKey: Map<string, ViewNode>): void {
  byKey.set(node.key, node);
  for (const instances of Object.values(node.slots)) for (const i of instances) for (const n of i.nodes) index(n, byKey);
  for (const c of node.children) index(c, byKey);
}

/**
 * The offered sections on one line, in order: each with its label, view,
 * icon and a count above zero, the current one marked with `*`; a group in
 * square brackets, its heading and a colon first and its sections after
 * it, so that where the group ends is plain; and how many more were left
 * out.
 */
function sectionsText(surface: ResolvedSurface): string {
  const sections = surface.sections ?? [];
  const one = (s: Section): string => `${s.current ? '*' : ''}${q(s.label)} (${word(s.view)}${s.icon === null ? '' : `, icon ${word(s.icon)}`}${typeof s.count === 'number' && s.count > 0 ? `, count ${s.count}` : ''})`;
  const nav = surface.navigation;
  const parts: string[] = [];
  if (nav === null || nav === undefined || !Array.isArray(nav.items)) parts.push(...sections.map(one));
  else {
    const items = (list: NavigationSectionItem[]): string[] => list.flatMap((item) => item.sections.map((i) => sections[i]).filter((s): s is Section => s !== undefined).map(one));
    for (const item of nav.items) {
      if (item.kind === 'group') {
        const inner = items(item.items);
        parts.push(`[${q(item.heading)}: ${inner.length === 0 ? 'none offered' : inner.join(', ')}]`);
      } else parts.push(...items([item]));
    }
  }
  if (parts.length === 0) parts.push('(none offered)');
  const more = nav?.leftOut ?? 0;
  return `${parts.join(', ')}${more > 0 ? `, and ${more} more` : ''}`;
}

/**
 * Renders a resolved surface as an indented plain-text outline: the
 * sections, every shown view, waiting questions and diagnostics. Given the
 * host that draws it, a choice is named as that host draws it.
 */
export function renderText(surface: ResolvedSurface, drawnBy?: TextHost): string {
  host = drawnBy;
  try {
    return outline(surface);
  } finally {
    host = undefined;
  }
}

function outline(surface: ResolvedSurface): string {
  const out: string[] = [];
  if (surface.ended) out.push(surface.end === null ? 'session ended' : `session ended (${word(surface.end.reason)})`);
  // An app of one view and no navigation is drawn as one card headed by the view's title.
  if (surface.form === 'card') out.push('drawn as a card');
  if (surface.sections !== null) out.push(`sections: ${sectionsText(surface)}`);
  // The language the app is shown in, for an app that declares its languages.
  if (typeof surface.language === 'string') {
    const formats = typeof surface.locale === 'string' ? `, numbers and dates for ${word(surface.locale)}` : '';
    const carried = Array.isArray(surface.languages) && surface.languages.length > 1 ? `, of ${surface.languages.map((l) => word(l)).join(', ')}` : '';
    out.push(`language ${word(surface.language)}, ${surface.direction === 'rtl' ? 'right to left' : 'left to right'}${formats}${carried}`);
  }
  const views = surface.views;
  const header = (i: number): string => {
    const v = views[i]!;
    const top = i === views.length - 1;
    const place = surface.depth > 1 ? ` [${v.position + 1} of ${surface.depth}]` : '';
    return `view ${word(v.view)}${v.title === null ? '' : ` ${q(v.title)}`}${place}${top && surface.canGoBack ? ' [can go back]' : ''}${v.modal === null ? '' : ' [dialog open]'}`;
  };
  out.push(views.length === 0 ? 'view (none)' : header(0));
  out.push(`design ${word(surface.design.id)} ${word(surface.design.version)}${surface.design.mode === null ? '' : ` mode ${word(surface.design.mode)}`}`);
  const byKey = new Map<string, ViewNode>();
  views.forEach((v, i) => {
    if (i > 0) out.push(header(i));
    if (v.root !== null) {
      walk(v.root, 0, out);
      index(v.root, byKey);
    } else out.push('(nothing to show)');
  });
  if (views.length === 0) out.push('(nothing to show)');
  for (const question of surface.questions) out.push(questionLine(question, byKey));
  if (surface.diagnostics.length > 0) {
    out.push('diagnostics:');
    for (const d of surface.diagnostics) out.push(`  ${word(d.code)}: ${d.message}${d.pointer === undefined ? '' : ` at ${word(`${d.part !== undefined && d.part.length > 0 ? `${d.part.join('.')}:` : ''}${d.pointer}`)}`}`);
  }
  return `${out.join('\n').replace(UNSHOWN, '')}\n`;
}

/** The longest done message carried, in characters: what a host keeps of it. */
const MAX_DONE = 200;

/**
 * What a result says the app did (`SessionResult.done`), checked: a message
 * of plain text on one line, at most 200 characters, and whose words they
 * are. Undefined for a result that carries none, or none that fits.
 */
export function doneOf(result: unknown): DoneMessage | undefined {
  const done = isObject(result) ? (result as Record<string, unknown>)['done'] : undefined;
  if (!isObject(done) || typeof done['message'] !== 'string') return undefined;
  const chars = [...done['message'].replace(/\s+/g, ' ').trim()];
  if (chars.length === 0) return undefined;
  const message = chars.length <= MAX_DONE ? chars.join('') : `${chars.slice(0, MAX_DONE - 1).join('')}…`;
  return { message, by: done['by'] === 'host' ? 'host' : 'app' };
}

/**
 * The line the text form gives what the app said after an act, such as
 * `said: "Request sent."`, quoted so that it cannot pose as the outline's
 * own words; the host's words are marked as such. Undefined when the result
 * says nothing.
 */
export function doneLine(result: unknown): string | undefined {
  const done = doneOf(result);
  if (done === undefined) return undefined;
  return `said${done.by === 'host' ? " (host's words)" : ''}: ${JSON.stringify(done.message).replace(UNSHOWN, '')}`;
}
