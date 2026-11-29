/**
 * Models for the core catalog's controls that need more than props and a
 * handler: inputs, tabs, dialogs, alerts, forms, links, formatted texts,
 * lists, tables, charts, canvases and diagrams. Layout and content controls
 * (stack, grid, group, divider, heading, image, icon, badge, stat, progress,
 * button, and a plain text) need no model: their props, remote addresses and
 * handlers are handled for every control alike.
 */
import {
  acceptsFile,
  choiceProblems,
  dateForm,
  dateProblems,
  fileProblems,
  multiChoiceProblems,
  numberProblems,
  onStep,
  optionValues,
  sliderProblems,
  stepWords,
  textProblems,
} from './constraints.ts';
import { FORMATTED_TEXT_LIMITS, readFormattedText } from './formatted.ts';
import type { FormattedText } from './formatted.ts';
import { isObject, jsonEqual, stableText } from './json.ts';
import type { ControlModel, EventContext, EventNode, EventOutcome, ModelNode, ModelServices, Prepared, PrepareContext, SlotRequest, TokenRef } from './model.ts';
import type { Json, ViewProblem } from './types.ts';

export const CORE_CATALOG_ID = 'org.openappdefinition.core';

function refuse(message: string, code = 'action.forbidden'): EventOutcome {
  return { ok: false, error: { code, message } };
}

function invalid(message: string): EventOutcome {
  return refuse(message, 'action.invalidInput');
}

async function writeThen(ctx: EventContext, prop: string, value: Json, payload: Json): Promise<EventOutcome> {
  const r = await ctx.write(prop, value);
  if (!r.ok) return r;
  return { ok: true, payload };
}

function int(v: Json | undefined): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) ? v : undefined;
}

function list(v: Json | undefined): Json[] {
  return Array.isArray(v) ? v : [];
}

function scalarKey(v: Json | undefined): string | undefined {
  if (typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) {
    const t = JSON.stringify(v);
    return t.length <= 200 ? t : undefined;
  }
  return undefined;
}

/**
 * Identities of items by the value of their key field. An item whose key is
 * missing or repeats an earlier one is identified by its position instead.
 */
export function itemIds(items: readonly Json[], field: string, diagnose: (code: string, message: string) => void): string[] {
  const seen = new Set<string>();
  let missing = 0;
  let repeated = 0;
  const ids = items.map((item, i) => {
    const k = isObject(item) && Object.hasOwn(item, field) ? scalarKey(item[field]) : undefined;
    if (k === undefined) {
      missing++;
      return `#${i}`;
    }
    if (seen.has(k)) {
      repeated++;
      return `#${i}`;
    }
    seen.add(k);
    return k;
  });
  // The key field is the definition's text: written as a JSON string, so that nothing in it reads as the presenter's words.
  const named = JSON.stringify(field.length > 64 ? `${field.slice(0, 64)}...` : field);
  if (missing > 0) diagnose('view.key', `${missing} item(s) have no usable ${named}; they are identified by position`);
  if (repeated > 0) diagnose('view.key', `${repeated} item(s) repeat the ${named} of an earlier item; they are identified by position`);
  return ids;
}

// Inputs

type Problems = (props: Readonly<Record<string, Json>>) => ViewProblem[];
type ValueCheck = (node: EventNode, value: Json, services: ModelServices) => string | undefined;

function inputModel(problems: Problems, check?: ValueCheck): ControlModel {
  return {
    problems: (node) => problems(node.props),
    events: {
      change: {
        run: async (ctx, req) => {
          const v = req['value'] ?? null;
          const message = check?.(ctx.node, v, ctx.services);
          if (message !== undefined) return invalid(message);
          return writeThen(ctx, 'value', v, { value: v });
        },
      },
    },
    inputs: { value: (v) => ({ event: 'change', payload: { value: v } }) },
    check: (node, prop, value, services) => (prop === 'value' && check !== undefined ? check(node, value, services) : undefined),
  };
}

/** Option values are strings, numbers or booleans, compared as `==` compares them: `1` and `"1"` are different options. */
const choiceCheck: ValueCheck = (node, v) => (v === null || optionValues(node.props).includes(v as never) ? undefined : 'that is not one of the options');

const multiChoiceCheck: ValueCheck = (node, v) => {
  if (!Array.isArray(v)) return 'the value must be a list';
  const allowed = optionValues(node.props);
  if (v.some((x) => !allowed.includes(x as never))) return 'every value must be one of the options';
  if (new Set(v).size !== v.length) return 'an option is picked more than once';
  return undefined;
};

/** A value between two steps is refused as one outside the range is. Steps count from `min`, or from 0 without one. */
function stepCheck(node: EventNode, v: number): string | undefined {
  const step = node.props['step'];
  const min = node.props['min'];
  const base = typeof min === 'number' ? min : 0;
  if (typeof step !== 'number' || onStep(v, base, step)) return undefined;
  return `the value is between two steps; it moves in steps of ${step}: ${stepWords(base, step)}`;
}

const sliderCheck: ValueCheck = (node, v) => {
  if (typeof v !== 'number') return 'the value must be a number';
  const min = node.props['min'];
  const max = node.props['max'];
  if (typeof min === 'number' && v < min) return `the value is below ${min}`;
  if (typeof max === 'number' && v > max) return `the value is above ${max}`;
  return stepCheck(node, v);
};

/** A number input refuses a number outside `min` and `max`, and one between two steps. Clearing it is always allowed. */
const numberCheck: ValueCheck = (node, v) => {
  if (typeof v !== 'number') return undefined;
  const min = node.props['min'];
  const max = node.props['max'];
  if (typeof min === 'number' && v < min) return `the value is below ${min}`;
  if (typeof max === 'number' && v > max) return `the value is above ${max}`;
  return stepCheck(node, v);
};

/**
 * A date input takes a value only in the form its mode sets, and refuses one before `min` or after
 * `max` (each in the same form; values of one form compare as text). Clearing it is always allowed.
 */
const dateCheck: ValueCheck = (node, v) => {
  if (v === null) return undefined;
  const mode = node.props['mode'];
  if (typeof v !== 'string' || !dateForm(mode, v)) {
    return mode === 'time' ? 'a time is written HH:MM on a 24-hour clock' : mode === 'datetime' ? 'a date and time is written YYYY-MM-DDTHH:MM:SSZ, in UTC' : 'a date is written YYYY-MM-DD';
  }
  const min = node.props['min'];
  const max = node.props['max'];
  if (typeof min === 'string' && dateForm(mode, min) && v < min) return `the value is before ${min}`;
  if (typeof max === 'string' && dateForm(mode, max) && v > max) return `the value is after ${max}`;
  return undefined;
};

const fileCheck: ValueCheck = (node, v, services) => {
  if (!Array.isArray(v)) return 'the value must be a list of files';
  if (v.length > 1 && node.props['multiple'] !== true) return 'this input takes one file';
  const held = new Set(list(node.props['value']).map((f) => stableText(f)));
  const added = v.filter((f) => !held.has(stableText(f)));
  if (added.length === 0) return undefined;
  // The kind is told here, from the reference, so every painter gets the same answer; files the app put there may stay.
  if (added.some((f) => !acceptsFile(node.props['accept'], f))) return 'a file is not of a kind this input accepts';
  if (!services.acceptFiles(added, node)) return 'the host did not issue these files';
  return undefined;
};

// Containers and actions

const tabs: ControlModel = {
  prepare(ctx) {
    const n = ctx.panels.length;
    if (n === 0) return { panels: [], display: { selected: null, tabs: [] }, data: { count: 0 } };
    let selected = int(ctx.node.props['selected']) ?? 0;
    if (selected < 0 || selected >= n) {
      ctx.diagnose('view.prop', 'there is no tab at the selected position; the first is shown', `selected: ${selected}`);
      selected = 0;
    }
    return {
      panels: [selected],
      props: { selected },
      display: { selected, tabs: ctx.panels.map((p, index) => ({ index, label: p.label })) },
      data: { count: n },
    };
  },
  events: {
    change: {
      run: async (ctx, req) => {
        const v = req['value'];
        const count = isObject(ctx.node.data) && typeof ctx.node.data['count'] === 'number' ? ctx.node.data['count'] : 0;
        if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v >= count) return invalid('there is no tab at that position');
        return writeThen(ctx, 'selected', v, { value: v });
      },
    },
  },
  inputs: { selected: (v) => ({ event: 'change', payload: { value: v } }) },
};

/**
 * Only the app opens a dialog. When the person dismisses it, `dismiss` is
 * raised and, when `open` is bound, `false` is written; an unbound dialog
 * stays open until the app makes `open` false.
 */
const dialog: ControlModel = {
  prepare(ctx) {
    const open = ctx.node.props['open'] === true;
    return open ? { display: { open } } : { panels: [], display: { open } };
  },
  events: {
    dismiss: {
      run: async (ctx) => {
        if (ctx.node.props['open'] !== true) return refuse('the dialog is not open');
        if (ctx.node.props['dismissible'] === false) return refuse('this dialog cannot be dismissed');
        if (ctx.node.writable['open'] === 'bound') return writeThen(ctx, 'open', false, {});
        return { ok: true, payload: {} };
      },
    },
  },
  inputs: { open: (v) => (v === false ? { event: 'dismiss', payload: {} } : undefined) },
  check: (_node, prop, v) => (prop === 'open' && v !== false ? 'only the app opens a dialog' : undefined),
};

const alert: ControlModel = {
  events: {
    dismiss: { run: (ctx) => (ctx.node.props['dismissible'] === true ? { ok: true, payload: {} } : refuse('this alert cannot be dismissed')) },
  },
};

const form: ControlModel = {
  collectsInputs: true,
  finish(ctx) {
    const failing = ctx.inputs.filter((i) => i.problems.length > 0);
    const valid = failing.length === 0;
    return { outputs: { valid }, display: { valid, attempted: ctx.node.memory['attempted'] === true, invalid: failing.map((i) => i.key) } };
  },
  events: {
    submit: {
      run: (ctx) => {
        const d = ctx.node.display;
        if (!isObject(d) || d['valid'] !== true) {
          ctx.node.memory['attempted'] = true;
          return invalid('some inputs in the form are not acceptable yet');
        }
        ctx.node.memory['attempted'] = false;
        return { ok: true, payload: {} };
      },
    },
    cancel: { run: (ctx) => (typeof ctx.node.props['cancelLabel'] === 'string' ? { ok: true, payload: {} } : refuse('the form offers no cancel action')) },
  },
};

const CONTROL = /[\u0000-\u0020\u007f-\u009f\u2028\u2029]/;

/** Whether a link address is one a painter may follow: http, https, mailto or tel, with no user name or password before the host and no spaces or control characters. */
export function safeLinkAddress(url: string): boolean {
  if (url.length === 0 || url.length > 2048 || CONTROL.test(url)) return false;
  // An address that names a user before its host can show one site and lead to another, so it is never a link.
  if (/^https?:\/\/[^/?#\\@]+([/?#]\S*)?$/i.test(url)) return true;
  if (/^mailto:[^/\\]\S*$/i.test(url)) return true;
  return /^tel:\+?[0-9().-]+$/i.test(url);
}

const link: ControlModel = {
  prepare(ctx) {
    const p = ctx.node.props;
    const props: Record<string, Json | undefined> = {};
    let url = typeof p['url'] === 'string' ? p['url'] : undefined;
    let view = typeof p['view'] === 'string' ? p['view'] : undefined;
    if (url !== undefined && !safeLinkAddress(url)) {
      ctx.diagnose('view.link', 'the link address is not an http, https, mailto or tel address; it is left out');
      props['url'] = undefined;
      url = undefined;
    }
    if (view !== undefined && !ctx.views.includes(view)) {
      ctx.diagnose('view.link', 'the link names no view this link can open', `view: ${view.slice(0, 64)}`);
      props['view'] = undefined;
      props['input'] = undefined;
      view = undefined;
    }
    if (view !== undefined && url !== undefined) {
      ctx.diagnose('view.link', 'the link names both a view and an address; it opens the view');
      props['url'] = undefined;
      url = undefined;
    }
    const target = view !== undefined ? 'view' : url !== undefined ? 'url' : null;
    return { props, display: { target }, data: { view: view ?? null, url: url ?? null, input: p['input'] ?? {} } };
  },
  events: {
    // The author's activate handler runs first; a view link then opens its view as a navigate step would.
    activate: {
      run: (ctx) => {
        const d = ctx.node.data;
        if (isObject(d) && typeof d['view'] === 'string') {
          ctx.navigate(d['view'], (d['input'] ?? {}) as Json);
          return { ok: true, payload: {} };
        }
        if (isObject(d) && typeof d['url'] === 'string') return { ok: true, payload: {} };
        return refuse('the link leads nowhere');
      },
    },
  },
};

/** What the bounds of a formatted text left out, in words that name no value. */
function formattedLeftOut(t: FormattedText): string[] {
  const L = FORMATTED_TEXT_LIMITS;
  const o = t.leftOut;
  const out: string[] = [];
  if (o.characters > 0) out.push(`the text is longer than ${L.characters} characters; the rest is not shown`);
  if (o.blocks > 0) out.push(`the text has more than ${L.blocks} blocks and list items; the rest are not shown`);
  if (o.rows > 0) out.push(`a table in the text has more than ${L.tableRows} rows; the rest are not shown`);
  if (o.columns > 0) out.push(`a table in the text has more than ${L.tableColumns} columns; the rest are not shown`);
  if (o.nesting > 0) out.push(`the text nests quotations and lists more than ${L.nesting} deep; the deeper markers are shown as characters`);
  return out;
}

/**
 * A text whose format is markdown is read here, once, for every painter:
 * the node's display carries its blocks and runs, and no painter reads the
 * markup. A plain text, or a value that is not text, has no display.
 */
const text: ControlModel = {
  prepare(ctx) {
    const p = ctx.node.props;
    if (p['format'] !== 'markdown' || typeof p['value'] !== 'string') return {};
    const read = readFormattedText(p['value'], safeLinkAddress);
    const degraded = formattedLeftOut(read);
    for (const d of degraded) ctx.diagnose('view.limit', d);
    return { display: { format: 'markdown', blocks: read.blocks, links: read.links, leftOut: read.leftOut } as unknown as Json, degraded };
  },
};

// Collections

function listItems(ctx: EventContext): Json[] {
  return isObject(ctx.node.data) && Array.isArray(ctx.node.data['items']) ? (ctx.node.data['items'] as Json[]) : [];
}

const listModel: ControlModel = {
  prepare(ctx) {
    const items = list(ctx.node.props['items']);
    const field = typeof ctx.node.props['itemKey'] === 'string' ? ctx.node.props['itemKey'] : 'id';
    const ids = itemIds(items, field, ctx.diagnose);
    return {
      props: { items: undefined },
      slots: items.map((item, index) => ({ slot: 'item', id: ids[index]!, locals: { item, index } })),
      display: { count: items.length },
      data: { items },
    };
  },
  events: {
    select: {
      request: { index: { type: 'integer', description: 'Position of the picked item, counting from 0.' } },
      run: (ctx, req) => {
        const items = listItems(ctx);
        const i = req['index'];
        if (typeof i !== 'number' || i < 0 || i >= items.length) return invalid('there is no item at that position');
        return { ok: true, payload: { item: items[i]!, index: i } };
      },
    },
  },
};

const TYPE_RANK: Record<string, number> = { number: 0, string: 1, boolean: 2, object: 3 };

/** Orders two cell values: numbers by size, text without regard to case (text equal but for case is equal), then by type. */
export function compareCells(a: Json, b: Json): number {
  const ta = typeof a;
  const tb = typeof b;
  if (ta !== tb) return (TYPE_RANK[ta] ?? 4) - (TYPE_RANK[tb] ?? 4);
  if (ta === 'number') return (a as number) - (b as number);
  if (ta === 'string') {
    const la = (a as string).toLowerCase();
    const lb = (b as string).toLowerCase();
    // Text that differs only in case is equal, so such rows keep the order they were given in.
    return la === lb ? 0 : la < lb ? -1 : 1;
  }
  if (ta === 'boolean') return (a ? 1 : 0) - (b ? 1 : 0);
  const sa = stableText(a);
  const sb = stableText(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function cell(item: Json, field: string): Json {
  return isObject(item) && Object.hasOwn(item, field) ? (item[field] ?? null) : null;
}

interface TableData {
  items: Json[];
  shown: number[];
  columns: Record<string, Json>[];
  field: string;
  pageCount: number | null;
  page: number;
  /** Whether a next page is offered. */
  hasNext: boolean;
}

function tableData(node: EventNode): TableData | undefined {
  return isObject(node.data) && Array.isArray(node.data['items']) ? (node.data as unknown as TableData) : undefined;
}

/** Without `pageSize`, a complete table of more than this many rows is paged. */
export const TABLE_AUTO_PAGE_ABOVE = 100;
export const TABLE_AUTO_PAGE_SIZE = 50;

function prepareTable(ctx: PrepareContext): ReturnType<NonNullable<ControlModel['prepare']>> {
  const p = ctx.node.props;
  const items = list(p['items']);
  const field = typeof p['itemKey'] === 'string' ? p['itemKey'] : 'id';
  const ids = itemIds(items, field, ctx.diagnose);
  // A currency column with no currency takes env.currency; with neither its values are plain numbers.
  let columnsChanged = false;
  const columns = list(p['columns'])
    .filter((c): c is Record<string, Json> => isObject(c) && typeof c['field'] === 'string')
    .map((c) => {
      if (c['format'] !== 'currency' || typeof c['currency'] === 'string') return c;
      columnsChanged = true;
      return ctx.currency !== null ? { ...c, currency: ctx.currency } : { ...c, format: 'number' };
    });
  const complete = p['complete'] !== false;
  const sortKey = isObject(p['sort']) && typeof p['sort']['field'] === 'string' && (p['sort']['direction'] === 'asc' || p['sort']['direction'] === 'desc') ? p['sort'] : null;
  let order = items.map((_, i) => i);
  if (complete && sortKey !== null) {
    const sortField = sortKey['field'] as string;
    if (!columns.some((c) => c['field'] === sortField)) {
      ctx.diagnose('view.prop', 'the table has no column of that name to sort by', `field: ${sortField.slice(0, 64)}`);
    } else {
      const dir = sortKey['direction'] === 'desc' ? -1 : 1;
      order = [...order].sort((a, b) => {
        const va = cell(items[a]!, sortField);
        const vb = cell(items[b]!, sortField);
        if (va === null || vb === null) return va === vb ? a - b : va === null ? 1 : -1;
        return compareCells(va, vb) * dir || a - b;
      });
    }
  }
  const pageSize = int(p['pageSize']) !== undefined && (p['pageSize'] as number) >= 1 ? (p['pageSize'] as number) : undefined;
  const size = pageSize ?? (complete && items.length > TABLE_AUTO_PAGE_ABOVE ? TABLE_AUTO_PAGE_SIZE : undefined);
  const givenTotal = int(p['total']);
  const total = complete ? items.length : givenTotal !== undefined && givenTotal >= 0 ? givenTotal : null;
  const pageCount = size === undefined ? 1 : total === null ? null : Math.max(1, Math.ceil(total / size));
  if (!complete && pageSize !== undefined && items.length > pageSize) ctx.diagnose('view.prop', `the table holds ${items.length} rows, more than its page size of ${pageSize}; all of them are shown`);
  let page = int(p['page']) ?? 1;
  if (page < 1) page = 1;
  if (pageCount !== null && page > pageCount) page = pageCount;
  const shown = complete && size !== undefined ? order.slice((page - 1) * size, page * size) : order;
  // Without a total, a partial table offers a next page while the current one is full.
  const hasNext = pageCount !== null ? page < pageCount : size !== undefined && items.length >= size;
  // Rows can be picked when the app handles select or keeps the selection; such a table is presented as a grid.
  const selectable = ctx.handled.includes('select') || ctx.node.writable['selected'] === 'bound';
  const selected = new Set(list(p['selected']).map((k) => stableText(k)));
  const templates = ctx.slots.includes('cell');
  const custom = columns.filter((c) => c['format'] === 'custom');
  if (custom.length > 0 && !templates) ctx.diagnose('view.slot', 'the table has custom columns but no cell template; their raw values are shown');
  const slots: SlotRequest[] = [];
  const rows = shown.map((i) => {
    const item = items[i]!;
    const cells = columns.map((c) => {
      const f = c['field'] as string;
      const value = cell(item, f);
      const slot = c['format'] === 'custom' && templates ? `${ids[i]}/${f}` : null;
      if (slot !== null) slots.push({ slot: 'cell', id: slot, locals: { item, index: i, column: c, value } });
      return { field: f, value, slot };
    });
    return { id: ids[i]!, index: i, selected: isObject(item) && Object.hasOwn(item, field) && selected.has(stableText(item[field])), cells };
  });
  return {
    props: { items: undefined, page, ...(columnsChanged ? { columns: columns as Json } : {}) },
    slots,
    display: { rows, count: items.length, page, pageCount, hasNext, pageSize: size ?? null, total, sort: sortKey, complete, selectable },
    data: { items, shown, columns, field, pageCount, page, hasNext } satisfies TableData,
    ...(selectable ? { role: 'grid' } : { unavailable: ['select'] }),
  };
}

const table: ControlModel = {
  prepare: prepareTable,
  events: {
    select: {
      request: { index: { type: 'integer', description: 'Position of the row among items, counting from 0.' } },
      run: async (ctx, req) => {
        const d = tableData(ctx.node);
        const i = req['index'];
        if (d === undefined || typeof i !== 'number' || !d.shown.includes(i)) return invalid('there is no row at that position on this page');
        const item = d.items[i]!;
        const key = cell(item, d.field);
        if (key === null) return invalid('the row has no key to select it by');
        const current = list(ctx.node.props['selected']);
        let next: Json[];
        if (ctx.node.props['selection'] === 'multiple') next = current.some((k) => jsonEqual(k, key)) ? current.filter((k) => !jsonEqual(k, key)) : [...current, key];
        else next = current.length === 1 && jsonEqual(current[0], key) ? [] : [key];
        return writeThen(ctx, 'selected', next, { item, index: i, selected: next });
      },
    },
    sort: {
      run: async (ctx, req) => {
        const d = tableData(ctx.node);
        const column = d?.columns.find((c) => c['field'] === req['field']);
        if (column === undefined || column['sortable'] !== true) return invalid('that column cannot be sorted');
        const sort = { field: req['field']!, direction: req['direction']! };
        const r = await ctx.write('sort', sort);
        if (!r.ok) return r;
        // A complete table returns to page 1 after sorting.
        if (ctx.node.writable['page'] !== undefined && ctx.node.props['complete'] !== false && ctx.node.props['page'] !== 1) {
          const back = await ctx.write('page', 1);
          if (!back.ok) return back;
        }
        return { ok: true, payload: sort };
      },
    },
    page: {
      run: async (ctx, req) => {
        const d = tableData(ctx.node);
        const page = req['page'];
        const last = d === undefined ? undefined : d.pageCount !== null ? d.pageCount : d.hasNext ? d.page + 1 : d.page;
        if (typeof page !== 'number' || page < 1 || (last !== undefined && page > last)) return invalid('there is no such page');
        return writeThen(ctx, 'page', page, { page });
      },
    },
  },
  inputs: {
    page: (v) => ({ event: 'page', payload: { page: v } }),
    sort: (v) => (isObject(v) ? { event: 'sort', payload: { field: v['field'] ?? null, direction: v['direction'] ?? null } } : undefined),
  },
  // Picking a row is the select event; a painter never writes the selection itself.
  eventOnly: ['selected'],
};

// Data and drawing

function chartFields(props: Readonly<Record<string, Json>>): string[] {
  return list(props['series']).map((s) => (isObject(s) ? s['field'] : undefined)).filter((f): f is string => typeof f === 'string');
}

/** Categories a horizontal bar chart draws, at most; the painter draws the same number and its table holds them all. */
export const CHART_HORIZONTAL_BARS = 30;

const chart: ControlModel = {
  prepare(ctx) {
    const p = ctx.node.props;
    const items = list(p['items']);
    const category = typeof p['category'] === 'string' ? p['category'] : undefined;
    const fields = chartFields(p);
    // Only the fields the chart plots reach the painter.
    const keep = category === undefined ? fields : [category, ...fields];
    const slim = items.map((item) => {
      const out: Record<string, Json> = {};
      for (const f of keep) if (isObject(item) && Object.hasOwn(item, f)) out[f] = item[f] ?? null;
      return out;
    });
    const props: Record<string, Json | undefined> = { items: slim };
    const kind = p['kind'];
    // Props a kind has no use for are ignored, and the presenter says so.
    if (p['orientation'] === 'horizontal' && kind !== 'bar') {
      ctx.diagnose('view.prop', 'orientation applies to a bar chart only; it is ignored', `kind: ${String(kind).slice(0, 16)}`);
      props['orientation'] = undefined;
    }
    if (p['goal'] !== undefined && (kind === 'pie' || kind === 'scatter')) {
      ctx.diagnose('view.prop', 'a goal applies to a bar, line or area chart only; it is ignored', `kind: ${kind}`);
      props['goal'] = undefined;
    }
    if (p['orientation'] === 'horizontal' && kind === 'bar' && items.length > CHART_HORIZONTAL_BARS) {
      ctx.diagnose('view.limit', `the horizontal bar chart has ${items.length} categories; the first ${CHART_HORIZONTAL_BARS} are drawn, and the table of its data holds them all`);
    }
    const series = list(p['series']);
    const drawn = (kind === 'pie' ? series.slice(0, 1) : series).filter((s): s is { [key: string]: Json } => isObject(s));
    // A unit is said with plain numbers only: money and shares are shown without it.
    const unitless = drawn.filter((s) => {
      const unit = s['unit'] ?? p['unit'];
      const format = s['format'] ?? p['format'];
      return typeof unit === 'string' && (format === 'currency' || format === 'percent');
    });
    if (unitless.length > 0) ctx.diagnose('view.prop', 'a unit is shown with plain numbers only; values formatted as currency or percent are shown without it', `series: ${unitless.map((s) => String(s['field']).slice(0, 32)).join(', ').slice(0, 128)}`);
    // A series of its own currency format uses the chart's currency, else env.currency; with neither it is shown plainly, still without a unit.
    if (series.some((s) => isObject(s) && s['format'] === 'currency')) {
      const currency = typeof p['currency'] === 'string' ? p['currency'] : ctx.currency;
      if (currency !== null && typeof p['currency'] !== 'string') props['currency'] = currency;
      if (currency === null) props['series'] = series.map((s) => (isObject(s) && s['format'] === 'currency' ? { ...s, format: 'plain', ...(typeof (s['unit'] ?? p['unit']) === 'string' ? { unit: '' } : {}) } : s));
    }
    return { props, data: { items, fields } };
  },
  events: {
    select: {
      request: {
        index: { type: 'integer', description: 'Position of the picked record among items, counting from 0.' },
        series: { type: 'string', description: 'Field of the series picked.' },
      },
      run: (ctx, req) => {
        const d = ctx.node.data;
        const items = isObject(d) && Array.isArray(d['items']) ? (d['items'] as Json[]) : [];
        const fields = isObject(d) && Array.isArray(d['fields']) ? (d['fields'] as string[]) : [];
        const i = req['index'];
        if (typeof i !== 'number' || i < 0 || i >= items.length) return invalid('there is no record at that position');
        const allowed = ctx.node.props['kind'] === 'pie' ? fields.slice(0, 1) : fields;
        if (typeof req['series'] !== 'string' || !allowed.includes(req['series'])) return invalid('that is not a series of the chart');
        return { ok: true, payload: { item: items[i]!, series: req['series'] } };
      },
    },
  },
  tokens(node) {
    const out: TokenRef[] = [];
    list(node.props['series']).forEach((s, i) => {
      if (isObject(s) && typeof s['color'] === 'string') out.push({ group: 'color', name: s['color'], prop: 'series', path: `/${i}/color`, fallback: `category${(i % 8) + 1}` });
    });
    return out;
  },
};

/**
 * A choice whose options name colors (`swatch`) is checked as a canvas is:
 * a color the design lacks is replaced by `accent`, the fallback of a
 * canvas shape's fill, and the node is reported as degraded.
 */
const choice: ControlModel = {
  ...inputModel(choiceProblems, choiceCheck),
  tokens(node) {
    const out: TokenRef[] = [];
    list(node.props['options']).forEach((o, i) => {
      if (isObject(o) && typeof o['swatch'] === 'string') out.push({ group: 'color', name: o['swatch'], prop: 'options', path: `/${i}/swatch`, fallback: 'accent' });
    });
    return out;
  },
};

function sceneIds(node: ModelNode): Set<string> {
  const ids = new Set<string>();
  for (const s of list(node.props['scene'])) if (isObject(s) && typeof s['id'] === 'string') ids.add(s['id']);
  return ids;
}

/**
 * What a canvas draws at most, in scene order: shapes, and the points of its
 * paths in all. The rest is left out, counted and reported as degraded. The
 * whole scene is drawn again for each move of a drag, and a scene within
 * both is still drawn quickly enough to follow a pen.
 */
export const CANVAS_LIMITS = Object.freeze({ shapes: 5000, points: 50000 });

/** Whether a point of a path is drawn: an object with two finite numbers `x` and `y`. */
function drawnPoint(p: Json): boolean {
  return isObject(p) && typeof p['x'] === 'number' && Number.isFinite(p['x']) && typeof p['y'] === 'number' && Number.isFinite(p['y']);
}

const CONTROL_FIELDS = ['cx', 'cy', 'c1x', 'c1y', 'c2x', 'c2y'] as const;
const finiteField = (p: Record<string, Json>, k: string): boolean => typeof p[k] === 'number' && Number.isFinite(p[k]);

/**
 * Whether a drawn point of a path names control points that make no curve:
 * it has a control field, but neither `c1x`, `c1y`, `c2x` and `c2y` (a cubic
 * curve) nor `cx` and `cy` (a quadratic one) all as finite numbers. The
 * segment that ends at it is drawn straight.
 */
function looseBend(p: Json): boolean {
  if (!isObject(p) || !CONTROL_FIELDS.some((k) => Object.hasOwn(p, k))) return false;
  return !(finiteField(p, 'c1x') && finiteField(p, 'c1y') && finiteField(p, 'c2x') && finiteField(p, 'c2y')) && !(finiteField(p, 'cx') && finiteField(p, 'cy'));
}

/**
 * A canvas's scene as it is drawn: its first `CANVAS_LIMITS.shapes` shapes,
 * and the points of its paths up to `CANVAS_LIMITS.points` in all, a path
 * past that keeping the points before it and a later path none. A point a
 * host passes over counts toward nothing, and such points are counted and
 * reported too, as are points whose control fields make no curve. A point
 * that bends counts once, as every point does. The scene is passed on as it
 * is when it is within both.
 */
function prepareCanvas(ctx: PrepareContext): Prepared {
  const scene = ctx.node.props['scene'];
  if (!Array.isArray(scene)) return {};
  const shapesOver = Math.max(0, scene.length - CANVAS_LIMITS.shapes);
  const end = scene.length - shapesOver;
  let left: number = CANVAS_LIMITS.points;
  let pointsOver = 0;
  let firstCut = -1;
  let passed = 0;
  let loose = 0;
  for (let i = 0; i < end; i++) {
    const s = scene[i];
    if (!isObject(s) || s['kind'] !== 'path' || !Array.isArray(s['points'])) continue;
    let n = 0;
    for (const p of s['points']) {
      if (!drawnPoint(p)) continue;
      n++;
      if (looseBend(p)) loose++;
    }
    passed += s['points'].length - n;
    if (n > left && firstCut < 0) firstCut = i;
    pointsOver += Math.max(0, n - left);
    left = Math.max(0, left - n);
  }
  const notPoints = passed === 0 ? [] : [`${passed} of the points of a path ${passed === 1 ? 'is not an object' : 'are not objects'} with two numbers, x and y, and ${passed === 1 ? 'is' : 'are'} not drawn`];
  if (loose > 0) notPoints.push(`${loose} of the points of a path ${loose === 1 ? 'has' : 'have'} control fields that make no curve (cx and cy, or c1x, c1y, c2x and c2y, each a number), and the segment${loose === 1 ? '' : 's'} ending there ${loose === 1 ? 'is' : 'are'} drawn straight`);
  for (const words of notPoints) ctx.diagnose('view.prop', words);
  if (shapesOver === 0 && pointsOver === 0) return notPoints.length === 0 ? {} : { degraded: notPoints };
  const drawn: Json[] = scene.slice(0, end);
  if (firstCut >= 0) {
    let budget: number = CANVAS_LIMITS.points;
    for (let i = 0; i < drawn.length; i++) {
      const s = drawn[i];
      if (!isObject(s) || s['kind'] !== 'path' || !Array.isArray(s['points'])) continue;
      const points = s['points'].filter(drawnPoint);
      if (i >= firstCut) drawn[i] = { ...s, points: points.slice(0, budget) };
      budget = Math.max(0, budget - points.length);
    }
  }
  const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
  const over = [shapesOver > 0 ? plural(shapesOver, 'shape', 'shapes') : '', pointsOver > 0 ? plural(pointsOver, 'path point', 'path points') : ''].filter((x) => x !== '');
  const total = shapesOver + pointsOver;
  const words = `${over.join(' and ')} ${total === 1 ? 'is' : 'are'} not drawn: a canvas draws at most ${CANVAS_LIMITS.shapes} shapes and ${CANVAS_LIMITS.points} path points`;
  ctx.diagnose('view.limit', words);
  return { props: { scene: drawn }, degraded: [...notPoints, words] };
}

const canvas: ControlModel = {
  prepare: prepareCanvas,
  addresses(prop, value) {
    if (prop !== 'scene' || !Array.isArray(value)) return [];
    const out: string[] = [];
    value.forEach((s, i) => {
      if (isObject(s) && s['kind'] === 'image' && Object.hasOwn(s, 'source')) out.push(`/${i}/source`);
    });
    return out;
  },
  tokens(node) {
    const out: TokenRef[] = [];
    if (typeof node.props['background'] === 'string') out.push({ group: 'color', name: node.props['background'], prop: 'background', path: '', fallback: 'surface' });
    list(node.props['scene']).forEach((s, i) => {
      if (!isObject(s)) return;
      for (const f of ['fill', 'stroke']) if (typeof s[f] === 'string') out.push({ group: 'color', name: s[f] as string, prop: 'scene', path: `/${i}/${f}`, fallback: f === 'fill' && s['kind'] !== 'text' ? 'accent' : 'text' });
    });
    return out;
  },
  events: {
    pointer: {
      run: (ctx, req) => {
        const target = req['target'] ?? null;
        if (target !== null && (typeof target !== 'string' || !sceneIds(ctx.node).has(target))) return invalid('the target is not a named shape on the canvas');
        return { ok: true, payload: { phase: req['phase']!, x: req['x']!, y: req['y']!, target } };
      },
    },
    key: {
      run: (ctx, req) => {
        const keys = list(ctx.node.props['keys']);
        if (req['key'] === 'Tab' || !keys.includes(req['key']!)) return invalid('the canvas does not take that key');
        return { ok: true, payload: req };
      },
    },
  },
};

/** What a diagram draws at most; the rest is left out, counted and reported as degraded. */
export const DIAGRAM_LIMITS = Object.freeze({ boxes: 60, connections: 120, groups: 12 });

interface DiagramData {
  /** The boxes drawn, exactly as the app passed them, and their ids. */
  boxes: Json[];
  ids: string[];
}

function diagramData(node: EventNode): DiagramData {
  const d = node.data;
  return isObject(d) && Array.isArray(d['boxes']) && Array.isArray(d['ids']) ? (d as unknown as DiagramData) : { boxes: [], ids: [] };
}

/**
 * A diagram's data as it is drawn: a box whose id repeats an earlier one, a
 * connection that names a box the diagram does not have and an id in
 * highlight that names nothing are left out; a box that names a group the
 * diagram does not have is drawn without one. Each is a view diagnostic.
 * Beyond the bounds, what comes later is left out, and the diagram says how
 * much in `display.leftOut` and is reported as degraded.
 */
function prepareDiagram(ctx: PrepareContext): Prepared {
  const p = ctx.node.props;
  const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
  const leftOut = { boxes: 0, connections: 0, groups: 0 };
  const groups: Json[] = [];
  const groupIds = new Set<string>();
  const beyondGroups = new Set<string>();
  let repeatedGroups = 0;
  for (const g of list(p['groups'])) {
    if (!isObject(g) || typeof g['id'] !== 'string') continue;
    if (groupIds.has(g['id']) || beyondGroups.has(g['id'])) {
      repeatedGroups++;
      continue;
    }
    if (groups.length >= DIAGRAM_LIMITS.groups) {
      beyondGroups.add(g['id']);
      leftOut.groups++;
      continue;
    }
    groupIds.add(g['id']);
    groups.push(g);
  }
  if (repeatedGroups > 0) ctx.diagnose('view.key', `${plural(repeatedGroups, 'group repeats', 'groups repeat')} the id of an earlier group; ${repeatedGroups === 1 ? 'it is' : 'they are'} left out`);

  const boxes: Json[] = [];
  const kept: Json[] = [];
  const ids: string[] = [];
  const known = new Set<string>();
  const beyond = new Set<string>();
  let repeated = 0;
  let unknownGroup = 0;
  for (const b of list(p['boxes'])) {
    if (!isObject(b) || typeof b['id'] !== 'string') continue;
    const id = b['id'];
    if (known.has(id) || beyond.has(id)) {
      repeated++;
      continue;
    }
    if (boxes.length >= DIAGRAM_LIMITS.boxes) {
      beyond.add(id);
      leftOut.boxes++;
      continue;
    }
    known.add(id);
    ids.push(id);
    kept.push(b);
    const group = b['group'];
    if (typeof group === 'string' && !groupIds.has(group)) {
      // A group beyond the bounds exists, and is only not drawn; a group nobody declared is said.
      if (!beyondGroups.has(group)) unknownGroup++;
      const { group: _missing, ...rest } = b;
      boxes.push(rest);
    } else boxes.push(b);
  }
  if (repeated > 0) ctx.diagnose('view.key', `${plural(repeated, 'box repeats', 'boxes repeat')} the id of an earlier box; ${repeated === 1 ? 'it is' : 'they are'} left out`);
  if (unknownGroup > 0) ctx.diagnose('view.prop', `${plural(unknownGroup, 'box names', 'boxes name')} a group the diagram does not have; ${unknownGroup === 1 ? 'it is' : 'they are'} drawn without a group`);

  const connections: Json[] = [];
  const connectionIds = new Set<string>();
  let broken = 0;
  let repeatedConnections = 0;
  for (const c of list(p['connections'])) {
    if (!isObject(c) || typeof c['from'] !== 'string' || typeof c['to'] !== 'string') continue;
    const ends = [c['from'], c['to']];
    if (ends.some((e) => !known.has(e))) {
      if (ends.every((e) => known.has(e) || beyond.has(e))) leftOut.connections++;
      else broken++;
      continue;
    }
    if (connections.length >= DIAGRAM_LIMITS.connections) {
      leftOut.connections++;
      continue;
    }
    if (typeof c['id'] === 'string' && connectionIds.has(c['id'])) {
      repeatedConnections++;
      const { id: _repeated, ...rest } = c;
      connections.push(rest);
      continue;
    }
    if (typeof c['id'] === 'string') connectionIds.add(c['id']);
    connections.push(c);
  }
  if (broken > 0) ctx.diagnose('view.prop', `${plural(broken, 'connection names', 'connections name')} a box the diagram does not have; ${broken === 1 ? 'it is' : 'they are'} left out`);
  if (repeatedConnections > 0) ctx.diagnose('view.key', `${plural(repeatedConnections, 'connection repeats', 'connections repeat')} the id of an earlier connection; ${repeatedConnections === 1 ? 'it is' : 'they are'} drawn without it`);

  const highlight: Json[] = [];
  let nameless = 0;
  for (const h of list(p['highlight'])) {
    if (typeof h !== 'string') continue;
    if (known.has(h) || connectionIds.has(h)) {
      if (!highlight.includes(h)) highlight.push(h);
    } else if (!beyond.has(h)) nameless++;
  }
  if (nameless > 0) ctx.diagnose('view.prop', `${plural(nameless, 'id', 'ids')} in highlight ${nameless === 1 ? 'names' : 'name'} no box or connection of the diagram; ${nameless === 1 ? 'it is' : 'they are'} left out`);

  let selected = typeof p['selected'] === 'string' ? p['selected'] : null;
  if (selected !== null && !known.has(selected)) {
    if (!beyond.has(selected)) ctx.diagnose('view.prop', 'selected names no box of the diagram; nothing is shown selected');
    selected = null;
  }

  const degraded: string[] = [];
  const over = [leftOut.boxes > 0 ? plural(leftOut.boxes, 'box', 'boxes') : '', leftOut.connections > 0 ? plural(leftOut.connections, 'connection', 'connections') : '', leftOut.groups > 0 ? plural(leftOut.groups, 'group', 'groups') : ''].filter((x) => x !== '');
  if (over.length > 0) {
    const words = `${over.length === 1 ? over[0] : `${over.slice(0, -1).join(', ')} and ${over[over.length - 1]}`} are not shown: a diagram shows at most ${DIAGRAM_LIMITS.boxes} boxes, ${DIAGRAM_LIMITS.connections} connections and ${DIAGRAM_LIMITS.groups} groups`;
    degraded.push(words);
    ctx.diagnose('view.limit', words);
  }
  return {
    props: { boxes, connections, groups: p['groups'] === undefined ? undefined : groups, highlight, selected },
    display: { leftOut, count: { boxes: boxes.length, connections: connections.length, groups: groups.length } },
    data: { boxes: kept, ids } satisfies DiagramData,
    degraded,
  };
}

/**
 * Pressing a box selects it, and pressing the selected box again clears the
 * selection, as a table's single selection does; pressing empty space, or
 * Escape, sends no box and clears it. A painter never writes `selected`
 * itself: the event does, through the binding or into the view's own state.
 */
const diagram: ControlModel = {
  prepare: prepareDiagram,
  events: {
    select: {
      request: { id: { type: 'string?', description: 'id of the box pressed, or null for empty space.' } },
      run: async (ctx, req) => {
        const d = diagramData(ctx.node);
        const id = req['id'] ?? null;
        if (id !== null && (typeof id !== 'string' || !d.ids.includes(id))) return invalid('there is no box with that id in the diagram');
        const current = ctx.node.props['selected'];
        const next = id === null || current === id ? null : id;
        const box = id === null ? null : (d.boxes[d.ids.indexOf(id)] ?? null);
        return writeThen(ctx, 'selected', next, { box, selected: next });
      },
    },
  },
  eventOnly: ['selected'],
};

/** The models of the core catalog, by fully qualified control name. */
export function coreModels(): Record<string, ControlModel> {
  const core = (name: string): string => `${CORE_CATALOG_ID}:${name}`;
  return {
    [core('textInput')]: inputModel(textProblems),
    [core('numberInput')]: inputModel(numberProblems, numberCheck),
    [core('dateInput')]: inputModel(dateProblems, dateCheck),
    [core('toggle')]: inputModel(() => []),
    [core('choice')]: choice,
    [core('multiChoice')]: inputModel(multiChoiceProblems, multiChoiceCheck),
    [core('slider')]: inputModel(sliderProblems, sliderCheck),
    [core('fileInput')]: inputModel(fileProblems, fileCheck),
    [core('tabs')]: tabs,
    [core('dialog')]: dialog,
    [core('alert')]: alert,
    [core('form')]: form,
    [core('link')]: link,
    [core('text')]: text,
    [core('list')]: listModel,
    [core('table')]: table,
    [core('chart')]: chart,
    [core('canvas')]: canvas,
    [core('diagram')]: diagram,
  };
}

