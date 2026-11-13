/**
 * Models for the core catalog's controls that need more than props and a
 * handler: inputs, tabs, dialogs, alerts, forms, links, lists, tables,
 * charts and canvases. Layout and content controls (stack, grid, group,
 * divider, text, heading, image, icon, badge, stat, progress, button) need
 * no model: their props, remote addresses and handlers are handled for every
 * control alike.
 */
import {
  acceptsFile,
  choiceProblems,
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
import { isObject, jsonEqual, stableText } from './json.ts';
import type { ControlModel, EventContext, EventNode, EventOutcome, ModelNode, ModelServices, PrepareContext, SlotRequest, TokenRef } from './model.ts';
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
  if (missing > 0) diagnose('view.key', `${missing} item(s) have no usable ${field}; they are identified by position`);
  if (repeated > 0) diagnose('view.key', `${repeated} item(s) repeat the ${field} of an earlier item; they are identified by position`);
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

const choiceCheck: ValueCheck = (node, v) => (v === null || (typeof v === 'string' && optionValues(node.props).includes(v)) ? undefined : 'that is not one of the options');

const multiChoiceCheck: ValueCheck = (node, v) => {
  if (!Array.isArray(v)) return 'the value must be a list';
  const allowed = optionValues(node.props);
  if (v.some((x) => typeof x !== 'string' || !allowed.includes(x))) return 'every value must be one of the options';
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

/** A number input shows a value outside its range as a problem, so the person can type on, but a value between steps is refused. */
const numberCheck: ValueCheck = (node, v) => (typeof v === 'number' ? stepCheck(node, v) : undefined);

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
      ctx.diagnose('view.prop', `there is no tab at position ${selected}; the first is shown`);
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
        return writeThen(ctx, 'open', false, {});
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

/** Whether a link address is one a painter may follow: http, https, mailto or tel, with no spaces or control characters. */
export function safeLinkAddress(url: string): boolean {
  if (url.length === 0 || url.length > 2048 || CONTROL.test(url)) return false;
  if (/^https?:\/\/[^/?#\\@]+(@[^/?#\\]+)?([/?#]\S*)?$/i.test(url)) return true;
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
      ctx.diagnose('view.link', `there is no view ${view.slice(0, 64)} this link can open`);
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
    activate: {
      request: {},
      run: (ctx) => {
        const d = ctx.node.data;
        if (isObject(d) && typeof d['view'] === 'string') {
          ctx.navigate(d['view'], (d['input'] ?? {}) as Json);
          return { ok: true, payload: {}, handler: false };
        }
        if (isObject(d) && typeof d['url'] === 'string') return { ok: true, payload: {}, handler: false };
        return refuse('the link leads nowhere');
      },
    },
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

/** Orders two cell values: numbers by size, text without regard to case, then by type. */
export function compareCells(a: Json, b: Json): number {
  const ta = typeof a;
  const tb = typeof b;
  if (ta !== tb) return (TYPE_RANK[ta] ?? 4) - (TYPE_RANK[tb] ?? 4);
  if (ta === 'number') return (a as number) - (b as number);
  if (ta === 'string') {
    const la = (a as string).toLowerCase();
    const lb = (b as string).toLowerCase();
    if (la !== lb) return la < lb ? -1 : 1;
    return a === b ? 0 : (a as string) < (b as string) ? -1 : 1;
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
  const columns = list(p['columns']).filter((c): c is Record<string, Json> => isObject(c) && typeof c['field'] === 'string');
  const complete = p['complete'] !== false;
  const sortKey = isObject(p['sort']) && typeof p['sort']['field'] === 'string' && (p['sort']['direction'] === 'asc' || p['sort']['direction'] === 'desc') ? p['sort'] : null;
  let order = items.map((_, i) => i);
  if (complete && sortKey !== null) {
    const sortField = sortKey['field'] as string;
    if (!columns.some((c) => c['field'] === sortField)) {
      ctx.diagnose('view.prop', `the table has no column ${sortField.slice(0, 64)} to sort by`);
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
    props: { items: undefined, page },
    slots,
    display: { rows, count: items.length, page, pageCount, pageSize: size ?? null, total, sort: sortKey, complete },
    data: { items, shown, columns, field, pageCount } satisfies TableData,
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
        if (ctx.node.writable['page'] === 'local' && ctx.node.props['complete'] !== false) await ctx.write('page', 1);
        return { ok: true, payload: sort };
      },
    },
    page: {
      run: async (ctx, req) => {
        const d = tableData(ctx.node);
        const page = req['page'];
        if (typeof page !== 'number' || page < 1 || (d !== undefined && d.pageCount !== null && page > d.pageCount)) return invalid('there is no such page');
        return writeThen(ctx, 'page', page, { page });
      },
    },
  },
  inputs: {
    page: (v) => ({ event: 'page', payload: { page: v } }),
    sort: (v) => (isObject(v) ? { event: 'sort', payload: { field: v['field'] ?? null, direction: v['direction'] ?? null } } : undefined),
  },
  check: (node, prop, v) => {
    if (prop !== 'selected') return undefined;
    if (!Array.isArray(v)) return 'the selection must be a list of keys';
    if (node.props['selection'] !== 'multiple' && v.length > 1) return 'this table selects one row at a time';
    const d = tableData(node);
    const keys = new Set((d?.items ?? []).map((it) => stableText(cell(it, d!.field))));
    if (v.some((k) => !keys.has(stableText(k)))) return 'the selection names a row that is not in the table';
    return undefined;
  },
};

// Data and drawing

function chartFields(props: Readonly<Record<string, Json>>): string[] {
  return list(props['series']).map((s) => (isObject(s) ? s['field'] : undefined)).filter((f): f is string => typeof f === 'string');
}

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
    return { props: { items: slim }, data: { items, fields } };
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

function sceneIds(node: ModelNode): Set<string> {
  const ids = new Set<string>();
  for (const s of list(node.props['scene'])) if (isObject(s) && typeof s['id'] === 'string') ids.add(s['id']);
  return ids;
}

const canvas: ControlModel = {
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

/** The models of the core catalog, by fully qualified control name. */
export function coreModels(): Record<string, ControlModel> {
  const core = (name: string): string => `${CORE_CATALOG_ID}:${name}`;
  return {
    [core('textInput')]: inputModel(textProblems),
    [core('numberInput')]: inputModel(numberProblems, numberCheck),
    [core('dateInput')]: inputModel(dateProblems),
    [core('toggle')]: inputModel(() => []),
    [core('choice')]: inputModel(choiceProblems, choiceCheck),
    [core('multiChoice')]: inputModel(multiChoiceProblems, multiChoiceCheck),
    [core('slider')]: inputModel(sliderProblems, sliderCheck),
    [core('fileInput')]: inputModel(fileProblems, fileCheck),
    [core('tabs')]: tabs,
    [core('dialog')]: dialog,
    [core('alert')]: alert,
    [core('form')]: form,
    [core('link')]: link,
    [core('list')]: listModel,
    [core('table')]: table,
    [core('chart')]: chart,
    [core('canvas')]: canvas,
  };
}

