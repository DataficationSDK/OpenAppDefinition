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
import { CANVAS_DEPTH, CANVAS_LIMITS, GIVEN_COLOR, MOTION_LONGEST, SceneCounter, drawnPoint, motionOf, symbolTable, unplaced } from './canvas-scene.ts';
import type { SymbolTable } from './canvas-scene.ts';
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

/** What a list's model keeps for its events. */
interface ListData {
  items: Json[];
  /** The identity of each item: the id of its instance of the item slot. */
  ids: string[];
  /** The name of the field that holds each item's key: the list's `itemKey`. */
  field: string;
  /** The list's `moveGroup`, when it has one and handles `move`. */
  group: string | null;
  /** Whether a person may put an item of the list at a place of their choosing: it is `reorderable` and handles `move`. */
  reorderable: boolean;
  /** Set by the presenter once the whole view is resolved, while the list takes part in moving items. */
  move: { scope: string } | null;
}

function listData(node: EventNode): ListData | undefined {
  return isObject(node.data) && Array.isArray(node.data['items']) && Array.isArray(node.data['ids']) ? (node.data as unknown as ListData) : undefined;
}

/**
 * The value of an item's key field exactly as it is in the item, or `null`
 * when it cannot identify the item: it is missing, or is not a short string,
 * a number or a boolean. A key that repeats another's is still given.
 */
function keyValue(item: Json, field: string): Json {
  return isObject(item) && Object.hasOwn(item, field) && scalarKey(item[field]) !== undefined ? item[field]! : null;
}

/** Whether an item's identity is its position, given when it has no key of its own or repeats another's. */
function byPosition(id: string): boolean {
  return id.startsWith('#');
}

/**
 * One other list a list's items may move to, as the presenter gives it in
 * the list's `display.move.to`: `list` is the node key a renderer raises
 * `move` on, `label` names the list to the person, and `reorderable` says
 * whether a move onto it names the place the item takes there.
 */
export interface MoveTarget {
  list: string;
  label: string;
  reorderable: boolean;
}

/**
 * The `display.move` of a `core:list` that takes part in moving items: the
 * other lists of its group on the same view, in the order of the view; the
 * ids of the items that cannot move because they have no key of their own
 * (they are identified by position); and whether a person may put an item
 * of this list at a place of their choosing. A renderer moves an item by
 * raising `move` on the list it lands in with `{ from, id, index }`: `from`
 * the key of the list it comes from (this list itself only when it is
 * reorderable), `id` the id of the item's instance of the item slot, and,
 * only when the list it lands in is reorderable, `index` the place it takes
 * among that list's items as they are without it, from 0 up to their number.
 */
export interface ListMove {
  to: MoveTarget[];
  fixed: string[];
  reorderable: boolean;
}

/** The move targets of a list node, or `null` when it takes no part in moving items. */
export function listMove(node: { control: string | null; display: Json }): ListMove | null {
  if (node.control !== `${CORE_CATALOG_ID}:list` || !isObject(node.display) || !isObject(node.display['move'])) return null;
  const m = node.display['move'];
  const to = list(m['to'])
    .filter((t): t is { list: string; label: string; reorderable?: Json } => isObject(t) && typeof t['list'] === 'string' && typeof t['label'] === 'string')
    .map((t) => ({ list: t.list, label: t.label, reorderable: t.reorderable === true }));
  const fixed = list(m['fixed']).filter((id): id is string => typeof id === 'string');
  return { to, fixed, reorderable: m['reorderable'] === true };
}

/** A list that may take part in moving items, before the presenter has seen the rest of the view. */
export interface MoveCandidate {
  key: string;
  /** Its `moveGroup`, or `null` for a reorderable list that names none: such a list moves its items only within itself. */
  group: string | null;
  reorderable: boolean;
  /** Identifies the view state the list belongs to: lists of one visit of a view, or of one embedded part view, share it. */
  scope: object;
  label: string | null;
  /** Whether a person may act on the list now: shown, enabled and not behind a dialog. */
  usable: boolean;
  data: unknown;
  display: Json;
  setDisplay(display: Json): void;
}

/**
 * Joins the lists of one resolve that share a `moveGroup` and a scope:
 * each that a person may act on takes part, and its `display.move` names
 * the others. A list without a `label` is named `List` followed by its
 * position among the lists of its group, counted from 1. A reorderable list
 * that names no group takes part alone, with no other list to name.
 */
export function joinMoveGroups(candidates: readonly MoveCandidate[], scopeName: (scope: object) => string): void {
  const buckets = new Map<object, Map<string | MoveCandidate, MoveCandidate[]>>();
  for (const c of candidates) {
    if (!c.usable) continue;
    const byGroup = buckets.get(c.scope) ?? new Map<string | MoveCandidate, MoveCandidate[]>();
    buckets.set(c.scope, byGroup);
    const members = byGroup.get(c.group ?? c) ?? [];
    byGroup.set(c.group ?? c, members);
    members.push(c);
  }
  for (const [scope, byGroup] of buckets) {
    const name = scopeName(scope);
    for (const members of byGroup.values()) {
      const named = members.map((m, i) => ({ list: m.key, label: m.label ?? `List ${i + 1}`, reorderable: m.reorderable }));
      for (const m of members) {
        const data = isObject(m.data) ? (m.data as unknown as ListData) : undefined;
        if (data === undefined) continue;
        data.move = { scope: name };
        const fixed = data.ids.filter(byPosition);
        const move = { to: named.filter((t) => t.list !== m.key), fixed, reorderable: m.reorderable };
        m.setDisplay({ ...(isObject(m.display) ? m.display : {}), move } as unknown as Json);
      }
    }
  }
}

const listModel: ControlModel = {
  prepare(ctx) {
    const items = list(ctx.node.props['items']);
    const field = typeof ctx.node.props['itemKey'] === 'string' ? ctx.node.props['itemKey'] : 'id';
    const ids = itemIds(items, field, ctx.diagnose);
    const g = ctx.node.props['moveGroup'];
    const handles = ctx.handled.includes('move');
    // A list takes items from the others of its group only when it names one and handles move.
    const group = typeof g === 'string' && g !== '' && handles ? g : null;
    // A person puts its items in order only when it is reorderable and handles move.
    const reorderable = ctx.node.props['reorderable'] === true && handles;
    return {
      props: { items: undefined },
      slots: items.map((item, index) => ({ slot: 'item', id: ids[index]!, locals: { item, index } })),
      display: { count: items.length },
      data: { items, ids, field, group, reorderable, move: null } satisfies ListData,
      ...(group === null && !reorderable ? { unavailable: ['move'] } : {}),
    };
  },
  events: {
    select: {
      request: { index: { type: 'integer', description: 'Position of the picked item, counting from 0.' } },
      run: (ctx, req) => {
        const items = listData(ctx.node)?.items ?? [];
        const i = req['index'];
        if (typeof i !== 'number' || i < 0 || i >= items.length) return invalid('there is no item at that position');
        return { ok: true, payload: { item: items[i]!, index: i } };
      },
    },
    move: {
      request: {
        from: { type: 'string', description: 'Key of the list the item comes from; this list itself only when it is reorderable.' },
        id: { type: 'string', description: 'Identity of the item in that list: the id of its instance of the item slot.' },
        index: {
          type: 'integer?',
          required: false,
          description: 'Only for a reorderable list: the place the item takes among the items of this list as they are without it, from 0 up to their number. A place beyond the end is the end.',
        },
      },
      // Raised on the list the item lands in. The item is found in the list it comes from, by its key, as that list is now.
      run: (ctx, req) => {
        const here = listData(ctx.node);
        if (here === undefined || here.move === null) return refuse('this list takes no part in moving items');
        const from = req['from'];
        const id = req['id'];
        const index = req['index'] ?? null;
        if (here.reorderable && index === null) return invalid('this list is reorderable, so a move onto it names the place the item takes: index');
        if (!here.reorderable && index !== null) return invalid('this list is not reorderable, so a move onto it names no place');
        if (typeof index === 'number' && index < 0) return invalid('there is no place before the first item');
        const within = from === ctx.node.key;
        if (within && !here.reorderable) return invalid('the item is already in this list');
        let there = here;
        if (!within) {
          const source = typeof from === 'string' ? ctx.peer(from) : undefined;
          const other = source === undefined || source.control !== ctx.node.control ? undefined : listData(source);
          if (other === undefined || other.group === null || other.move === null) return refuse('the list the item comes from does not give items to other lists');
          if (here.group === null) return refuse('this list names no move group, so it takes items only from itself');
          if (other.group !== here.group) return refuse('the two lists are not of the same move group');
          if (other.move.scope !== here.move.scope) return refuse('the two lists are not on the same view');
          there = other;
        }
        const at = typeof id === 'string' ? there.ids.indexOf(id) : -1;
        if (at < 0) return invalid('there is no such item in the list it comes from');
        if (byPosition(id as string)) return invalid('the item has no key of its own, so it cannot be moved');
        const item = there.items[at]!;
        if (!here.reorderable) return { ok: true, payload: { item, index: null, order: null } };
        // The place counts the items of this list as they are without the moved one; one beyond the end is the end.
        const rest = within ? here.items.filter((_, i) => i !== at) : here.items;
        const place = Math.min(index as number, rest.length);
        if (within && place === at) return invalid('the item is already at that place');
        const order = [...rest.slice(0, place), item, ...rest.slice(place)].map((it) => keyValue(it, here.field));
        return { ok: true, payload: { item, index: place, order } };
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

/** The field that names a chart's records in its selection: `itemKey`, or else the category field. */
function chartKeyField(props: Readonly<Record<string, Json>>): string | undefined {
  if (typeof props['itemKey'] === 'string') return props['itemKey'];
  return typeof props['category'] === 'string' ? props['category'] : undefined;
}

/** The value a record is named by in a chart's selection, a string, a number or a boolean, or `undefined` when it has none. */
function chartKey(item: Json, field: string | undefined): Json | undefined {
  if (field === undefined || !isObject(item) || !Object.hasOwn(item, field)) return undefined;
  const v = item[field];
  return typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) ? v : undefined;
}

/** What the painter is told of the selection: the positions of the records it names and the field of its series. */
export interface ChartSelection {
  items: number[];
  series: string;
}

/**
 * The records a chart's selection names, among those drawn, in the series
 * it names. A selection that names nothing the chart draws now marks
 * nothing; it is kept, and marks its record again when that is drawn.
 */
function chartSelection(selected: Json | undefined, items: readonly Json[], field: string | undefined, drawnFields: readonly string[]): ChartSelection | null {
  if (!isObject(selected) || typeof selected['series'] !== 'string' || !drawnFields.includes(selected['series'])) return null;
  const want = selected['item'];
  if (want === null || want === undefined) return null;
  const at: number[] = [];
  items.forEach((item, i) => {
    const k = chartKey(item, field);
    if (k !== undefined && jsonEqual(k, want)) at.push(i);
  });
  return at.length === 0 ? null : { items: at, series: selected['series'] };
}

/** Whether the chart draws record `i` of `items` in `series`: a number there, more than nothing in a pie, and among the bars a horizontal chart draws. */
function chartDraws(props: Readonly<Record<string, Json>>, items: readonly Json[], i: number, series: string): boolean {
  const item = items[i];
  const v = isObject(item) ? item[series] : undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) return false;
  if (props['kind'] === 'pie') return v > 0;
  return !(props['kind'] === 'bar' && props['orientation'] === 'horizontal' && i >= CHART_HORIZONTAL_BARS);
}

/**
 * Escape clears the selection. The event names the value whose selection it
 * clears, the first drawn record of its key, so `item` and `series` are never
 * null; `selected` is null. Only an app that gave `selected` (bound, a value
 * or an expression) hears it: an app that gave none was written for presses,
 * and its handler may do what must not happen twice, so the host clears its
 * own mark without calling it. With nothing drawn selected, nothing changes.
 */
async function clearChart(ctx: EventContext, items: readonly Json[], allowed: readonly string[]): Promise<EventOutcome> {
  const p = ctx.node.props;
  const current = p['selected'];
  const selection = chartSelection(current, items, chartKeyField(p), allowed);
  const at = selection === null ? undefined : selection.items.find((i) => chartDraws(p, items, i, selection.series));
  // Nothing drawn is selected (a stale press of Escape): nothing is written and no handler is called, so this payload reaches no one.
  if (selection === null || at === undefined) return { ok: true, payload: { item: null, series: '', selected: (current ?? null) as Json }, handler: false };
  const given = ctx.node.writable['selected'] === 'bound' || (ctx.node.given ?? []).includes('selected');
  const r = await ctx.write('selected', null);
  if (!r.ok) return r;
  return { ok: true, payload: { item: items[at]!, series: selection.series, selected: null }, ...(given ? {} : { handler: false }) };
}

const chart: ControlModel = {
  prepare(ctx) {
    const p = ctx.node.props;
    const items = list(p['items']);
    const category = typeof p['category'] === 'string' ? p['category'] : undefined;
    const fields = chartFields(p);
    // Values can be selected when the app handles select or keeps the selection, as a table's rows can.
    const selectable = ctx.handled.includes('select') || ctx.node.writable['selected'] === 'bound';
    const keyField = chartKeyField(p);
    if (selectable && keyField !== undefined) {
      const seen = new Set<string>();
      let repeated = 0;
      for (const item of items) {
        const k = chartKey(item, keyField);
        if (k === undefined) continue;
        const text = stableText(k);
        if (seen.has(text)) repeated++;
        else seen.add(text);
      }
      const named = JSON.stringify(keyField.length > 64 ? `${keyField.slice(0, 64)}...` : keyField);
      if (repeated > 0) ctx.diagnose('view.key', `${repeated} record(s) repeat the ${named} of an earlier record; selecting one marks every record of that ${named}; give itemKey a field that tells them apart`);
    }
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
    // The painter is told which records are selected by position, since the field that names them does not reach it.
    const drawnFields = kind === 'pie' ? fields.slice(0, 1) : fields;
    const selection = selectable ? chartSelection(p['selected'], items, keyField, drawnFields) : null;
    return { props, data: { items, fields }, display: { selectable, selected: selection as Json }, ...(selectable ? {} : { unavailable: ['select'] }) };
  },
  events: {
    select: {
      request: {
        index: { type: 'integer?', description: 'Position of the pressed record among items, counting from 0, or null to clear the selection.' },
        series: { type: 'string?', description: 'Field of the series pressed, or null to clear the selection.' },
      },
      run: async (ctx, req) => {
        const d = ctx.node.data;
        const items = isObject(d) && Array.isArray(d['items']) ? (d['items'] as Json[]) : [];
        const fields = isObject(d) && Array.isArray(d['fields']) ? (d['fields'] as string[]) : [];
        const i = req['index'] ?? null;
        const allowed = ctx.node.props['kind'] === 'pie' ? fields.slice(0, 1) : fields;
        if (i === null) return clearChart(ctx, items, allowed);
        if (typeof i !== 'number' || i < 0 || i >= items.length) return invalid('there is no record at that position');
        if (typeof req['series'] !== 'string' || !allowed.includes(req['series'])) return invalid('that is not a series of the chart');
        const item = items[i]!;
        const series = req['series'];
        const key = chartKey(item, chartKeyField(ctx.node.props));
        const current = ctx.node.props['selected'];
        // Pressing the selected value again clears the selection; a record with no key cannot be kept selected.
        const same = isObject(current) && current['series'] === series && key !== undefined && jsonEqual(current['item'], key);
        const next: Json = key === undefined || same ? null : { item: key, series };
        return writeThen(ctx, 'selected', next, { item, series, selected: next });
      },
    },
  },
  // Pressing a value is the select event; a painter never writes the selection itself.
  eventOnly: ['selected'],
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


/** A JSON Pointer token for a name. */
const pointerToken = (name: string): string => name.replace(/~/g, '~0').replace(/\//g, '~1');

/** How deep a scene is read for its ids, colors and addresses; deeper than anything is drawn. */
const READ_DEPTH = 64;

/**
 * Calls `visit` for each shape of a canvas's scene and of its symbols, with
 * its prop, its JSON Pointer in that prop and whether it is part of a
 * symbol, through groups at any depth up to `READ_DEPTH`.
 */
function eachShape(props: Record<string, Json>, visit: (s: Record<string, Json>, prop: 'scene' | 'symbols', at: string, inSymbol: boolean) => void): void {
  const walk = (shapes: readonly Json[], prop: 'scene' | 'symbols', base: string, inSymbol: boolean, depth: number): void => {
    shapes.forEach((s, i) => {
      if (!isObject(s)) return;
      const at = `${base}/${i}`;
      visit(s, prop, at, inSymbol);
      if (s['kind'] === 'group' && depth < READ_DEPTH) walk(list(s['shapes']), prop, `${at}/shapes`, inSymbol, depth + 1);
    });
  };
  walk(list(props['scene']), 'scene', '', false, 0);
  const symbols = props['symbols'];
  if (isObject(symbols)) for (const [name, v] of Object.entries(symbols)) if (Array.isArray(v)) walk(v, 'symbols', `/${pointerToken(name)}`, true, 0);
}

function sceneIds(node: ModelNode): Set<string> {
  const ids = new Set<string>();
  eachShape(node.props, (s) => {
    if (typeof s['id'] === 'string') ids.add(s['id']);
  });
  return ids;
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

/** What is left to draw, and whether a path has already been cut short. */
interface Budget {
  shapes: number;
  points: number;
  /** Shapes drawn so far. */
  drawn: number;
  /** Points of the paths drawn that were left out. */
  pointsOut: number;
  /** Whether the points ran out: every later path then keeps only the points it draws, and none past the limit. */
  cut: boolean;
}

/** The color of a placement: its own, or the one it is given when it names `given` inside a symbol placed with a color. */
function placementColor(s: Record<string, Json>, given: { color: string | undefined } | null): string | undefined {
  const c = s['color'];
  if (c === GIVEN_COLOR && given !== null) return given.color;
  return typeof c === 'string' ? c : undefined;
}

/**
 * A shape of a symbol, whole, as it is written into the group that draws a
 * placement cut short: a fill or stroke `given` becomes the placement's
 * color, or the color the field has by default; a placement inside it that
 * closes a circle is left out, as it is not drawn.
 */
function withGiven(s: Json, given: { color: string | undefined }, table: SymbolTable, within: string): Json | undefined {
  if (!isObject(s)) return s;
  const out: Record<string, Json> = { ...s };
  for (const f of ['fill', 'stroke']) if (s[f] === GIVEN_COLOR) out[f] = given.color ?? (f === 'fill' && s['kind'] !== 'text' ? 'accent' : 'text');
  const fill = s['fill'];
  if (isObject(fill) && Array.isArray(fill['stops']) && fill['stops'].some((c) => c === GIVEN_COLOR || (isObject(c) && c['color'] === GIVEN_COLOR))) {
    const color = given.color ?? (s['kind'] !== 'text' ? 'accent' : 'text');
    out['fill'] = { ...fill, stops: fill['stops'].map((c) => (c === GIVEN_COLOR ? color : isObject(c) && c['color'] === GIVEN_COLOR ? { ...c, color } : c)) };
  }
  if (s['kind'] === 'use') {
    if (unplaced(table, s, within) === 'circle') return undefined;
    const c = placementColor(s, given);
    if (c === undefined) delete out['color'];
    else out['color'] = c;
  }
  if (s['kind'] === 'group' && Array.isArray(s['shapes'])) out['shapes'] = s['shapes'].map((c) => withGiven(c, given, table, within)).filter((c): c is Json => c !== undefined);
  return out;
}

/**
 * The shapes of a list at `level` that are drawn within the budget, in
 * drawing order: a shape that fits whole is kept as it is; the one that
 * crosses a limit keeps what it draws before it, a placement of a symbol
 * then written out as a group of the same place, size, turn, opacity and shadow.
 */
function cutList(shapes: readonly Json[], level: number, b: Budget, counter: SceneCounter, within: string | undefined, given: { color: string | undefined } | null): Json[] {
  const out: Json[] = [];
  for (const s of shapes) {
    if (b.shapes <= 0) break;
    const c = counter.shape(s, level, within);
    if (!b.cut && c.shapes <= b.shapes && c.points <= b.points) {
      b.shapes -= c.shapes;
      b.points -= c.points;
      b.drawn += c.shapes;
      const kept = given === null || within === undefined ? s : withGiven(s, given, counter.table, within);
      if (kept !== undefined) out.push(kept);
      continue;
    }
    b.shapes--;
    b.drawn++;
    if (!isObject(s)) {
      out.push(s);
      continue;
    }
    const kind = s['kind'];
    if (kind === 'path' && Array.isArray(s['points'])) {
      const points = s['points'].filter(drawnPoint);
      const keep = Math.min(points.length, b.points);
      b.pointsOut += points.length - keep;
      b.points -= keep;
      b.cut = true;
      out.push(given === null || within === undefined ? { ...s, points: points.slice(0, keep) } : { ...(withGiven(s, given, counter.table, within) as Record<string, Json>), points: points.slice(0, keep) });
    } else if (kind === 'group' && level < CANVAS_DEPTH) {
      const g = given === null || within === undefined ? { ...s } : { ...(withGiven({ ...s, shapes: [] }, given, counter.table, within) as Record<string, Json>) };
      g['shapes'] = cutList(list(s['shapes']), level + 1, b, counter, within, given);
      out.push(g);
    } else if (kind === 'use' && level < CANVAS_DEPTH && unplaced(counter.table, s, within) === undefined) {
      const g: Record<string, Json> = { kind: 'group' };
      for (const k of ['id', 'x', 'y', 'scale', 'rotation', 'opacity', 'motion', 'shadow']) if (Object.hasOwn(s, k)) g[k] = s[k]!;
      const name = s['symbol'] as string;
      g['shapes'] = cutList(counter.table.shapes.get(name) ?? [], level + 1, b, counter, name, { color: placementColor(s, given) });
      out.push(g);
    } else out.push(given === null || within === undefined ? s : (withGiven(s, given, counter.table, within) ?? s));
  }
  return out;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * A canvas's scene as it is drawn: in drawing order, every shape counted as
 * often as it is drawn (a group and a placement of a symbol as one shape
 * each, and the shapes they hold again for every placement), its first
 * `CANVAS_LIMITS.shapes` shapes, and the points of its paths up to
 * `CANVAS_LIMITS.points` in all, a path past that keeping the points before
 * it and a later path none. A placement cut short is written out as a group.
 * A point a host passes over counts toward nothing, and such points are
 * counted and reported too, as are points whose control fields make no
 * curve. A point that bends counts once, as every point does. Placements of
 * a name that is not a symbol, placements that close a circle of symbols,
 * groups and placements nested deeper than `CANVAS_DEPTH`, and motions longer
 * than `MOTION_LONGEST` are reported. The scene is passed on as it is when it
 * is within both limits.
 */
function prepareCanvas(ctx: PrepareContext): Prepared {
  const scene = ctx.node.props['scene'];
  if (!Array.isArray(scene)) return {};
  const counter = new SceneCounter(symbolTable(ctx.node.props['symbols']));
  const whole = counter.list(scene, 0);
  // The points a writer wrote wrongly, each where it is written: in the scene's first shapes that are drawn, and in each symbol once.
  let passed = 0;
  let loose = 0;
  const top = motionOf(ctx.node.props['motion']);
  let longer = top?.kind === 'over' && top.longer ? 1 : 0;
  const firstShapes = new Set(scene.slice(0, CANVAS_LIMITS.shapes));
  eachShape(ctx.node.props, (s, prop, at) => {
    if (prop === 'scene' && at.lastIndexOf('/') === 0 && !firstShapes.has(s)) return;
    const m = motionOf(s['motion']);
    if (m?.kind === 'over' && m.longer) longer++;
    if (s['kind'] !== 'path' || !Array.isArray(s['points'])) return;
    for (const p of s['points']) {
      if (!drawnPoint(p)) passed++;
      else if (looseBend(p)) loose++;
    }
  });
  const notes = passed === 0 ? [] : [`${passed} of the points of a path ${passed === 1 ? 'is not an object' : 'are not objects'} with two numbers, x and y, and ${passed === 1 ? 'is' : 'are'} not drawn`];
  if (loose > 0) notes.push(`${loose} of the points of a path ${loose === 1 ? 'has' : 'have'} control fields that make no curve (cx and cy, or c1x, c1y, c2x and c2y, each a number), and the segment${loose === 1 ? '' : 's'} ending there ${loose === 1 ? 'is' : 'are'} drawn straight`);
  if (whole.unknown > 0) notes.push(`${plural(whole.unknown, 'placement names', 'placements name')} a symbol the canvas's symbols do not hold, and ${whole.unknown === 1 ? 'is' : 'are'} not drawn`);
  if (whole.circles > 0) notes.push(`${plural(whole.circles, 'placement of a symbol places', 'placements of a symbol place')} that symbol inside itself, directly or through other symbols, and ${whole.circles === 1 ? 'is' : 'are'} not drawn`);
  if (whole.deep > 0) notes.push(`${plural(whole.deep, 'group or placement is', 'groups or placements are')} nested more than ${CANVAS_DEPTH} deep, and ${whole.deep === 1 ? 'is' : 'are'} not drawn`);
  if (longer > 0) notes.push(`${plural(longer, 'motion is', 'motions are')} longer than ${MOTION_LONGEST / 1000} seconds, and ${longer === 1 ? 'is' : 'are'} drawn over ${MOTION_LONGEST / 1000} seconds`);
  for (const words of notes) ctx.diagnose('view.prop', words);
  if (whole.shapes <= CANVAS_LIMITS.shapes && whole.points <= CANVAS_LIMITS.points) return notes.length === 0 ? {} : { degraded: notes };
  const b: Budget = { shapes: CANVAS_LIMITS.shapes, points: CANVAS_LIMITS.points, drawn: 0, pointsOut: 0, cut: false };
  const drawn = cutList(scene, 0, b, counter, undefined, null);
  const shapesOver = Math.max(0, whole.shapes - b.drawn);
  const pointsOver = b.pointsOut;
  const over = [shapesOver > 0 ? plural(shapesOver, 'shape', 'shapes') : '', pointsOver > 0 ? plural(pointsOver, 'path point', 'path points') : ''].filter((x) => x !== '');
  const total = shapesOver + pointsOver;
  const words = `${over.join(' and ')} ${total === 1 ? 'is' : 'are'} not drawn: a canvas draws at most ${CANVAS_LIMITS.shapes} shapes and ${CANVAS_LIMITS.points} path points`;
  ctx.diagnose('view.limit', words);
  return { props: { scene: drawn }, degraded: [...notes, words] };
}

const canvas: ControlModel = {
  prepare: prepareCanvas,
  // A key's press (and each repeat of it) holds the key until its release.
  holds(event, payload) {
    if (event !== 'key' || !isObject(payload) || typeof payload['key'] !== 'string') return undefined;
    if (payload['phase'] === 'down') return { holds: payload['key'], release: { key: payload['key'], phase: 'up', repeat: false } };
    if (payload['phase'] === 'up') return { letsGo: payload['key'] };
    return undefined;
  },
  addresses(prop, value) {
    if ((prop !== 'scene' || !Array.isArray(value)) && (prop !== 'symbols' || !isObject(value))) return [];
    const out: string[] = [];
    eachShape({ [prop]: value }, (s, _prop, at) => {
      if (s['kind'] === 'image' && Object.hasOwn(s, 'source')) out.push(`${at}/source`);
    });
    return out;
  },
  tokens(node) {
    const out: TokenRef[] = [];
    if (typeof node.props['background'] === 'string') out.push({ group: 'color', name: node.props['background'], prop: 'background', path: '', fallback: 'surface' });
    const motion = (prop: string, path: string, v: Json | undefined): void => {
      if (motionOf(v)?.kind === 'token') out.push({ group: 'motion', name: v as string, prop, path, fallback: 'standard' });
    };
    motion('motion', '', node.props['motion']);
    eachShape(node.props, (s, prop, at, inSymbol) => {
      // A shape of a symbol that names the given color takes its placement's.
      for (const f of ['fill', 'stroke']) if (typeof s[f] === 'string' && !(inSymbol && s[f] === GIVEN_COLOR)) out.push({ group: 'color', name: s[f] as string, prop, path: `${at}/${f}`, fallback: f === 'fill' && s['kind'] !== 'text' ? 'accent' : 'text' });
      // Each color a gradient runs through, where it is written: a stop is a color name, or an object whose color is one.
      const fill = s['fill'];
      if (isObject(fill) && Array.isArray(fill['stops'])) {
        fill['stops'].forEach((c, k) => {
          const name = typeof c === 'string' ? c : isObject(c) && typeof c['color'] === 'string' ? c['color'] : undefined;
          if (name !== undefined && !(inSymbol && name === GIVEN_COLOR)) out.push({ group: 'color', name, prop, path: `${at}/fill/stops/${k}${typeof c === 'string' ? '' : '/color'}`, fallback: s['kind'] !== 'text' ? 'accent' : 'text' });
        });
      }
      if (s['kind'] === 'use' && typeof s['color'] === 'string' && !(inSymbol && s['color'] === GIVEN_COLOR)) out.push({ group: 'color', name: s['color'], prop, path: `${at}/color`, fallback: 'accent' });
      motion(prop, `${at}/motion`, s['motion']);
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

