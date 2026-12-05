/**
 * The inputs of the authoring tools: each tool's JSON Schema, and the checks
 * that hold every input to it before anything is done with it. A model
 * chooses every input, so each is bounded by size, count and shape, and an
 * unknown field is refused.
 */
import { MAX_DRAFT_NAME, MAX_INTENT, MAX_PATCH_OPERATIONS, MAX_POINTER } from './drafts.ts';
import { MAX_IMPORT_PATH } from './drafts-import.ts';
import { DEFAULT_MAX_ACTS, MAX_PAINT_CELLS, MAX_PAINT_GRID, MAX_SELECT_ROW, moveProblem, paintPlan, selectProblem } from './look.ts';
import type { LookAct, LookOptions } from './look.ts';
import { terminalText } from '@openappdefinition/host';
import { FLOOR_ASSET_DATA_CHARS } from '@openappdefinition/core';
import { MAX_CREDIT_CHARS, MAX_SOURCE_CHARS } from './add-asset.ts';
import type { PictureFetch } from './add-asset.ts';
import { FETCH_MAX_ADDRESS } from './fetch-bytes.ts';
import { DEFAULT_SIZES, limitWords } from './sizes.ts';
import type { SizeBounds } from './sizes.ts';

/** The most language tags an input names, and the longest tag. */
export const MAX_LANGUAGE_TAGS = 64;
export const MAX_LANGUAGE_TAG = 64;

/** Bounds of a look's options, as the look itself holds them. */
export const LOOK_BOUNDS = {
  /** At the default setting `maxActs`; `lookSchema` and `lookOptionsOf` take the server's own. */
  acts: DEFAULT_MAX_ACTS,
  actText: 500,
  waitText: 64,
  nth: 10_000,
  row: MAX_SELECT_ROW,
  paintCells: MAX_PAINT_CELLS,
  paintGrid: MAX_PAINT_GRID,
  setValueBytes: 64 * 1024,
  people: 64,
  personText: 200,
  languages: 16,
  roles: 64,
  roleText: 64,
  decline: 100,
  declineKey: 200,
} as const;

export type Checked<T> = { ok: true; value: T } | { ok: false; message: string };

const NAME_SCHEMA = { type: 'string', pattern: `^[a-z][a-z0-9-]{0,${MAX_DRAFT_NAME - 1}}$`, description: 'The app\'s name in the drafts folder: lower-case letters, digits and hyphens, starting with a letter, at most 40 characters, such as "water-tracker".' };
const INTENT_SCHEMA = { type: 'string', minLength: 1, maxLength: MAX_INTENT, description: 'What the person asked for, in a sentence of their words. It is recorded in the app\'s history.' };

const TEXT = (max: number, description?: string) => ({ type: 'string', maxLength: max, ...(description === undefined ? {} : { description }) });
const IN_NTH = {
  in: TEXT(LOOK_BOUNDS.actText, 'The row, item, card or group the control is in, named by the whole of one text it shows, or by a part of it of at least 3 characters that only one place shows.'),
  nth: { type: 'integer', minimum: 1, maximum: LOOK_BOUNDS.nth, description: 'Which of several controls with this name, counted from 1 in the order the look prints them.' },
};

const ACT_SCHEMA = {
  oneOf: [
    { type: 'object', properties: { section: TEXT(LOOK_BOUNDS.actText) }, required: ['section'], additionalProperties: false },
    { type: 'object', properties: { press: TEXT(LOOK_BOUNDS.actText), ...IN_NTH }, required: ['press'], additionalProperties: false },
    { type: 'object', properties: { set: TEXT(LOOK_BOUNDS.actText), value: {}, ...IN_NTH }, required: ['set', 'value'], additionalProperties: false },
    {
      type: 'object',
      properties: { select: TEXT(LOOK_BOUNDS.actText, 'The label of a list or a table that takes a selection.'), row: { type: 'integer', minimum: 1, maximum: LOOK_BOUNDS.row, description: 'Which row to select, counted from 1 in the order the look prints them.' }, nth: IN_NTH.nth },
      required: ['select', 'row'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        move: TEXT(LOOK_BOUNDS.actText, 'The label of a list whose items a person may move to other lists.'),
        row: { type: 'integer', minimum: 1, maximum: LOOK_BOUNDS.row, description: 'Which item to move, counted from 1 in the order the look prints them.' },
        to: TEXT(LOOK_BOUNDS.actText, 'The label of the list it goes to, as the item\'s Move menu names it. Left out, the item stays in its own list, which a person puts in order.'),
        at: { type: 'integer', minimum: 1, maximum: LOOK_BOUNDS.row, description: 'For a list a person puts in order: the row the item has after the move in the list it lands in, counted from 1.' },
        nth: IN_NTH.nth,
      },
      required: ['move', 'row'],
      additionalProperties: false,
    },
    {
      type: 'object',
      properties: {
        paint: TEXT(LOOK_BOUNDS.actText, 'The label of a canvas that takes the pointer.'),
        grid: {
          oneOf: [
            { type: 'integer', minimum: 1, maximum: LOOK_BOUNDS.paintGrid },
            { type: 'array', items: { type: 'integer', minimum: 1, maximum: LOOK_BOUNDS.paintGrid }, minItems: 2, maxItems: 2 },
          ],
          description: 'The columns and rows laid over the canvas: one number for as many of each, or [columns, rows].',
        },
        cells: {
          type: 'array',
          minItems: 1,
          maxItems: LOOK_BOUNDS.paintCells,
          items: { type: 'array', items: { type: 'integer', minimum: 0, maximum: LOOK_BOUNDS.paintGrid - 1 }, minItems: 2, maxItems: 2 },
          description: 'The cells to press, in order, each [column, row] counted from 0 at the top left.',
        },
        drag: { type: 'boolean', description: 'true: press at the first cell, drag through the others and release at the last. Otherwise each cell is pressed and released in turn.' },
        nth: IN_NTH.nth,
      },
      required: ['paint', 'grid', 'cells'],
      additionalProperties: false,
    },
    { type: 'object', properties: { back: { const: true } }, required: ['back'], additionalProperties: false },
    { type: 'object', properties: { answer: { enum: ['yes', 'no'] } }, required: ['answer'], additionalProperties: false },
    { type: 'object', properties: { as: TEXT(LOOK_BOUNDS.actText) }, required: ['as'], additionalProperties: false },
    { type: 'object', properties: { wait: TEXT(LOOK_BOUNDS.waitText) }, required: ['wait'], additionalProperties: false },
  ],
};

const PATCH_OP_SCHEMA = {
  type: 'object',
  properties: {
    op: { enum: ['add', 'remove', 'replace', 'move', 'copy', 'test'] },
    path: TEXT(MAX_POINTER),
    from: TEXT(MAX_POINTER),
    value: {},
  },
  required: ['op', 'path'],
  additionalProperties: false,
};

/** The input schema of each tool. */
export const INPUT_SCHEMAS = {
  guide: {
    type: 'object',
    properties: {
      topic: { type: 'string', maxLength: 64, description: 'A topic id, such as "state" or "views". Leave out both topic and example to start.' },
      example: { type: 'string', maxLength: 64, description: 'The name of a whole example app, such as "water".' },
    },
    additionalProperties: false,
  },
  create_app: {
    type: 'object',
    properties: {
      name: NAME_SCHEMA,
      definition: { type: 'object', description: `The whole definition, as a JSON object (at most ${limitWords(DEFAULT_SIZES.definitionBytes)} as compact JSON).` },
      sample: { type: 'object', description: `The sample document that answers for the services the app uses (at most ${limitWords(DEFAULT_SIZES.sampleBytes)} as compact JSON), when it uses any.` },
      intent: INTENT_SCHEMA,
    },
    required: ['name', 'definition', 'intent'],
    additionalProperties: false,
  },
  import_app: {
    type: 'object',
    properties: {
      path: { type: 'string', minLength: 1, maxLength: MAX_IMPORT_PATH, description: 'Where the definition file is on this computer, as the person gave it: a full path, or one that starts with "~/" for their home folder. Its name ends in .oad.json.' },
      name: { ...NAME_SCHEMA, description: `${NAME_SCHEMA.description} Made from the file's name when left out.` },
      intent: INTENT_SCHEMA,
    },
    required: ['path', 'intent'],
    additionalProperties: false,
  },
  change_app: {
    type: 'object',
    properties: {
      name: NAME_SCHEMA,
      patch: { type: 'array', maxItems: MAX_PATCH_OPERATIONS, items: PATCH_OP_SCHEMA, description: 'A JSON Patch (RFC 6902): at most 200 operations, applied in order to the definition as it is now.' },
      intent: INTENT_SCHEMA,
      sample: { type: ['object', 'null'], description: 'A new sample document that replaces the one the app has, or null to remove it. Leave it out to keep the sample as it is.' },
    },
    required: ['name', 'patch', 'intent'],
    additionalProperties: false,
  },
  add_asset: {
    type: 'object',
    properties: {
      name: NAME_SCHEMA,
      asset: { type: 'string', pattern: '^[a-z][a-zA-Z0-9]{0,63}$', description: 'The name the app shows the picture by, as "asset:<asset>": a lower-case letter followed by letters and digits, at most 64 characters, such as "headerPhoto".' },
      path: { type: 'string', minLength: 1, maxLength: MAX_IMPORT_PATH, description: 'A picture file on this computer that the person named: a full path, or one that starts with "~/" for their home folder, whose name ends in .png, .jpg, .jpeg, .webp or .gif. The path is never written into the app.' },
      address: { type: 'string', minLength: 1, maxLength: FETCH_MAX_ADDRESS, description: 'The https address of the picture file itself, on a host these tools fetch from.' },
      data: { type: 'string', minLength: 4, maxLength: FLOOR_ASSET_DATA_CHARS, description: 'The picture\'s bytes as base64, for a picture you made yourself: the standard alphabet with padding, without "data:" and without line breaks.' },
      credit: { type: 'string', minLength: 1, maxLength: MAX_CREDIT_CHARS, description: 'One line that credits the author and the license, when the license asks for one, such as "Photo by Ada Example, CC BY 4.0".' },
      source: { type: 'string', minLength: 1, maxLength: MAX_SOURCE_CHARS, description: 'The http or https address of the page the picture comes from, for people; never loaded. Left out for a picture fetched, it is the address the bytes came from.' },
      replace: { type: 'boolean', description: 'true to put this picture in the place of the asset of the same name.' },
      intent: { ...INTENT_SCHEMA, description: 'What the person asked for, in a sentence of their words. It is recorded in the app\'s history; left out, the history names the asset added.' },
    },
    required: ['name', 'asset'],
    additionalProperties: false,
  },
  look_at_app: {
    type: 'object',
    properties: {
      name: NAME_SCHEMA,
      acts: { type: 'array', maxItems: LOOK_BOUNDS.acts, items: ACT_SCHEMA, description: actsDescription(LOOK_BOUNDS.acts) },
      as: TEXT(LOOK_BOUNDS.personText, 'Whose screen to open on, by the id of one of people. Default: the owner.'),
      people: {
        type: 'array',
        minItems: 1,
        maxItems: LOOK_BOUNDS.people,
        description: 'Who shares the app in this look, the owner first. Default: one owner who holds every role.',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string', minLength: 1, maxLength: LOOK_BOUNDS.personText },
            name: TEXT(LOOK_BOUNDS.personText),
            roles: { type: 'array', maxItems: LOOK_BOUNDS.roles, items: TEXT(LOOK_BOUNDS.roleText) },
            languages: { type: 'array', maxItems: LOOK_BOUNDS.languages, items: { type: 'string', minLength: 1, maxLength: MAX_LANGUAGE_TAG }, description: 'The languages this person reads, in order of preference, such as ["ar-EG"].' },
          },
          required: ['id'],
          additionalProperties: false,
        },
      },
      languages: {
        type: 'array',
        maxItems: LOOK_BOUNDS.languages,
        items: { type: 'string', minLength: 1, maxLength: MAX_LANGUAGE_TAG },
        description: 'The languages of the person looked as, in order of preference, as a browser gives them, such as ["ar-EG"] or ["ja-JP", "en"]: an app whose texts are in several languages is shown as that person reads it. Default: the languages people gives that person, else the look\'s own (en-US).',
      },
      decline: { type: 'array', maxItems: LOOK_BOUNDS.decline, items: TEXT(LOOK_BOUNDS.declineKey), description: 'Permission requests to decline, by their key in the definition, to see the app without them.' },
      show: { enum: ['all', 'last'], description: 'Which screens are printed whole: "all" (the default), or "last" for a long walk, where each screen before the last is one line with its questions and problem lines.' },
    },
    required: ['name'],
    additionalProperties: false,
  },
  read_app: {
    type: 'object',
    properties: {
      name: NAME_SCHEMA,
      pointer: TEXT(MAX_POINTER, 'A JSON pointer to read one part, such as "/surfaces/visual/views/home". Leave out to read the whole definition.'),
      languages: {
        anyOf: [{ type: 'array', maxItems: MAX_LANGUAGE_TAGS, items: { type: 'string', minLength: 1, maxLength: MAX_LANGUAGE_TAG } }, { const: 'all' }],
        description: 'For a whole read of an app whose texts are in several languages: the tables of other languages to include beside the default one, by tag, such as ["ar"], or "all". Left out, only the default language\'s table is shown and the others are named after the JSON.',
      },
    },
    required: ['name'],
    additionalProperties: false,
  },
  open_app: { type: 'object', properties: { name: NAME_SCHEMA }, required: ['name'], additionalProperties: false },
  list_apps: { type: 'object', properties: {}, additionalProperties: false },
  undo_change: { type: 'object', properties: { name: NAME_SCHEMA }, required: ['name'], additionalProperties: false },
  read_use_report: { type: 'object', properties: { name: NAME_SCHEMA }, required: ['name'], additionalProperties: false },
  unpack_app: {
    type: 'object',
    properties: {
      name: NAME_SCHEMA,
      keepExisting: { type: 'boolean', description: 'true keeps a draft that has a copy\'s id and version with other content, and drops the copy.' },
      confirm: { type: 'boolean', description: 'true goes on when other drafts would then use a new draft; only after the person agreed.' },
    },
    required: ['name'],
    additionalProperties: false,
  },
} as const;

export type ToolName = keyof typeof INPUT_SCHEMAS;

/** The schema of create_app for a server's sizes: its definition and sample name the largest each may be. */
/** What the input `acts` of look_at_app says, at the setting `maxActs` in force. */
function actsDescription(maxActs: number): string {
  return `What to do after the app opens, in order, at most ${maxActs}. Leave out to see every main section once.`;
}

/** The input of look_at_app at the setting `maxActs` in force. */
export function lookSchema(maxActs: number): Record<string, unknown> {
  const schema = INPUT_SCHEMAS.look_at_app;
  return { ...schema, properties: { ...schema.properties, acts: { ...schema.properties.acts, maxItems: maxActs, description: actsDescription(maxActs) } } };
}

export function createSchema(sizes: Readonly<SizeBounds>): Record<string, unknown> {
  const schema = INPUT_SCHEMAS.create_app;
  return {
    ...schema,
    properties: {
      ...schema.properties,
      definition: { ...schema.properties.definition, description: `The whole definition, as a JSON object (at most ${limitWords(sizes.definitionBytes)} as compact JSON).` },
      sample: { ...schema.properties.sample, description: `The sample document that answers for the services the app uses (at most ${limitWords(sizes.sampleBytes)} as compact JSON), when it uses any.` },
    },
  };
}

/** The schema of add_asset for a server's settings of fetching: its address names the hosts fetched from. */
export function addAssetSchema(fetching: Pick<PictureFetch, 'allowed' | 'hosts'>): Record<string, unknown> {
  const schema = INPUT_SCHEMAS.add_asset;
  const hosts = fetching.hosts === 'any' ? 'any public host' : fetching.hosts.length === 0 ? 'no host' : fetching.hosts.slice(0, 20).join(', ') + (fetching.hosts.length > 20 ? ` and ${fetching.hosts.length - 20} more` : '');
  const said = fetching.allowed
    ? `The https address of the picture file itself, on a host these tools fetch from: ${hosts}.`
    : 'Fetching from the web is switched off for these tools, so an address is refused: give path or data instead.';
  return { ...schema, properties: { ...schema.properties, address: { ...schema.properties.address, description: said } } };
}

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isLanguageList(v: unknown): boolean {
  return Array.isArray(v) && v.length <= LOOK_BOUNDS.languages && v.every((t) => typeof t === 'string' && t.length > 0 && t.length <= MAX_LANGUAGE_TAG);
}

/** A list of language tags or "all", or why it is not one; undefined when left out. */
export function languagesField(value: unknown): Checked<string[] | 'all' | undefined> {
  if (value === undefined || value === 'all') return { ok: true, value };
  if (!Array.isArray(value) || value.length > MAX_LANGUAGE_TAGS || !value.every((t) => typeof t === 'string' && t.length > 0 && t.length <= MAX_LANGUAGE_TAG)) {
    return { ok: false, message: `read_app: languages is "all" or a list of at most ${MAX_LANGUAGE_TAGS} language tags, such as ["ar", "ja"].` };
  }
  return { ok: true, value: value as string[] };
}

/** The arguments as an object with only the fields the tool takes; an unknown field is refused. */
export function fieldsOf(tool: ToolName, args: unknown): Checked<Record<string, unknown>> {
  if (args === undefined || args === null) args = {};
  if (!isObj(args)) return { ok: false, message: `${tool} takes its input as an object.` };
  const schema = INPUT_SCHEMAS[tool] as { properties: Record<string, unknown>; required?: readonly string[] };
  const known = Object.keys(schema.properties);
  const keys = Object.keys(args);
  if (keys.length > 16) return { ok: false, message: `${tool} was given ${keys.length} fields; it takes ${known.length === 0 ? 'none' : known.join(', ')}.` };
  for (const k of keys) {
    if (!known.includes(k)) return { ok: false, message: `${tool} does not take the field "${terminalText(k, 40)}". It takes ${known.length === 0 ? 'no fields' : known.join(', ')}.` };
  }
  for (const k of schema.required ?? []) {
    if (!Object.hasOwn(args, k)) return { ok: false, message: `${tool} needs ${k}.` };
  }
  return { ok: true, value: args };
}

/** A text field of at most `max` characters, or why it is not one. */
export function textField(tool: string, field: string, value: unknown, max: number, optional = false): Checked<string | undefined> {
  if (value === undefined && optional) return { ok: true, value: undefined };
  if (typeof value !== 'string') return { ok: false, message: `${tool}: ${field} must be a text.` };
  if (value.length > max) return { ok: false, message: `${tool}: ${field} is ${value.length} characters long; it is at most ${max}.` };
  return { ok: true, value };
}

/** Whether `value` would be longer than `limit` characters as JSON, found without writing a longer one out. */
function longerThan(value: unknown, limit: number): boolean {
  let size = 0;
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length > 0) {
    const [v, depth] = stack.pop()!;
    if (depth > 64) return true;
    if (typeof v === 'string') size += v.length + 2;
    else if (Array.isArray(v)) {
      size += 2 + v.length;
      for (const x of v) stack.push([x, depth + 1]);
    } else if (isObj(v)) {
      for (const [k, x] of Object.entries(v)) {
        size += k.length + 4;
        stack.push([x, depth + 1]);
      }
    } else size += 5;
    if (size > limit) return true;
  }
  return false;
}

/** Checks one act against the shapes a look takes and their bounds, refusing anything else. */
function checkAct(act: unknown, n: number): Checked<LookAct> {
  const shapes = '{ "section" }, { "press", "in"?, "nth"? }, { "set", "value", "in"?, "nth"? }, { "select", "row", "nth"? }, { "move", "row", "to"?, "at"?, "nth"? }, { "paint", "grid", "cells", "drag"?, "nth"? }, { "back": true }, { "answer": "yes" | "no" }, { "as" } or { "wait" }';
  if (!isObj(act)) return { ok: false, message: `look_at_app: act ${n} must be one of ${shapes}.` };
  const keys = Object.keys(act);
  // The two acts with numbers and cells are checked whole by the look's own checks, their bounds included.
  if (Object.hasOwn(act, 'select') && !Object.hasOwn(act, 'paint')) {
    const why = selectProblem(act);
    return why === undefined ? { ok: true, value: act as LookAct } : { ok: false, message: `look_at_app: act ${n}: ${why}.` };
  }
  if (Object.hasOwn(act, 'move') && !Object.hasOwn(act, 'paint') && !Object.hasOwn(act, 'select')) {
    const why = moveProblem(act);
    return why === undefined ? { ok: true, value: act as LookAct } : { ok: false, message: `look_at_app: act ${n}: ${why}.` };
  }
  if (Object.hasOwn(act, 'paint')) {
    const plan = paintPlan(act);
    return typeof plan !== 'string' ? { ok: true, value: act as LookAct } : { ok: false, message: `look_at_app: act ${n}: ${plan}.` };
  }
  const kind = ['section', 'press', 'set', 'back', 'answer', 'as', 'wait'].find((k) => Object.hasOwn(act, k));
  const allowed: Record<string, string[]> = { section: ['section'], press: ['press', 'in', 'nth'], set: ['set', 'value', 'in', 'nth'], back: ['back'], answer: ['answer'], as: ['as'], wait: ['wait'] };
  if (kind === undefined || keys.some((k) => !allowed[kind]!.includes(k))) return { ok: false, message: `look_at_app: act ${n} must be one of ${shapes}, with no other fields.` };
  const text = (field: string, max: number): string | undefined => {
    const v = act[field];
    if (typeof v !== 'string') return `look_at_app: act ${n}: ${field} must be a text.`;
    if (v.length > max) return `look_at_app: act ${n}: ${field} is ${v.length} characters long; it is at most ${max}.`;
    return undefined;
  };
  let problem: string | undefined;
  if (kind === 'back') problem = act['back'] === true ? undefined : `look_at_app: act ${n}: back must be true.`;
  else if (kind === 'answer') problem = act['answer'] === 'yes' || act['answer'] === 'no' ? undefined : `look_at_app: act ${n}: answer must be "yes" or "no".`;
  else problem = text(kind, kind === 'wait' ? LOOK_BOUNDS.waitText : LOOK_BOUNDS.actText);
  if (problem === undefined && (kind === 'press' || kind === 'set')) {
    if (act['in'] !== undefined) problem = text('in', LOOK_BOUNDS.actText);
    const nth = act['nth'];
    if (problem === undefined && nth !== undefined && !(Number.isInteger(nth) && (nth as number) >= 1 && (nth as number) <= LOOK_BOUNDS.nth)) problem = `look_at_app: act ${n}: nth must be a whole number from 1 to ${LOOK_BOUNDS.nth}.`;
    if (problem === undefined && kind === 'set') {
      if (!Object.hasOwn(act, 'value')) problem = `look_at_app: act ${n}: set needs a value.`;
      else if (longerThan(act['value'], LOOK_BOUNDS.setValueBytes)) problem = `look_at_app: act ${n}: the value is larger than ${LOOK_BOUNDS.setValueBytes} characters as JSON.`;
    }
  }
  if (problem !== undefined) return { ok: false, message: problem };
  return { ok: true, value: act as LookAct };
}

/** The look's options from the tool's input, every bound held before the look is called. */
export function lookOptionsOf(args: Record<string, unknown>, maxActs: number = LOOK_BOUNDS.acts): Checked<LookOptions> {
  const out: LookOptions = {};
  if (args['acts'] !== undefined) {
    const acts = args['acts'];
    if (!Array.isArray(acts)) return { ok: false, message: 'look_at_app: acts must be a list of acts.' };
    if (acts.length > maxActs) {
      return { ok: false, message: `look_at_app: acts lists ${acts.length} acts; a look does at most ${maxActs} (the setting maxActs is ${maxActs}, and the person who runs these tools can raise it with oad author --max-acts), and each look starts from the app's first state. Give at most ${maxActs} acts, or ask the person to raise the setting.` };
    }
    const checked: LookAct[] = [];
    for (let i = 0; i < acts.length; i++) {
      const c = checkAct(acts[i], i + 1);
      if (!c.ok) return c;
      checked.push(c.value);
    }
    out.acts = checked;
  }
  if (args['people'] !== undefined) {
    const people = args['people'];
    if (!Array.isArray(people) || people.length === 0 || people.length > LOOK_BOUNDS.people) return { ok: false, message: `look_at_app: people must list from 1 to ${LOOK_BOUNDS.people} people, the owner first.` };
    const list: NonNullable<LookOptions['people']> = [];
    for (let i = 0; i < people.length; i++) {
      const p: unknown = people[i];
      if (!isObj(p) || Object.keys(p).some((k) => k !== 'id' && k !== 'name' && k !== 'roles' && k !== 'languages')) return { ok: false, message: `look_at_app: person ${i + 1} must be { "id", "name"?, "roles"?, "languages"? }.` };
      if (typeof p['id'] !== 'string' || p['id'] === '' || p['id'].length > LOOK_BOUNDS.personText) return { ok: false, message: `look_at_app: person ${i + 1} needs an id of 1 to ${LOOK_BOUNDS.personText} characters.` };
      if (p['name'] !== undefined && (typeof p['name'] !== 'string' || p['name'].length > LOOK_BOUNDS.personText)) return { ok: false, message: `look_at_app: the name of person ${i + 1} is a text of at most ${LOOK_BOUNDS.personText} characters.` };
      const roles = p['roles'];
      if (roles !== undefined && (!Array.isArray(roles) || roles.length > LOOK_BOUNDS.roles || !roles.every((r) => typeof r === 'string' && r.length <= LOOK_BOUNDS.roleText))) {
        return { ok: false, message: `look_at_app: the roles of person ${i + 1} are a list of at most ${LOOK_BOUNDS.roles} role names of ${LOOK_BOUNDS.roleText} characters.` };
      }
      const languages = p['languages'];
      if (languages !== undefined && !isLanguageList(languages)) return { ok: false, message: `look_at_app: the languages of person ${i + 1} are a list of at most ${LOOK_BOUNDS.languages} language tags of ${MAX_LANGUAGE_TAG} characters, such as ["ar-EG"].` };
      list.push({ id: p['id'], ...(p['name'] === undefined ? {} : { name: p['name'] as string }), ...(roles === undefined ? {} : { roles: roles as string[] }), ...(languages === undefined ? {} : { languages: languages as string[] }) });
    }
    out.people = list;
  }
  if (args['as'] !== undefined) {
    const as = textField('look_at_app', 'as', args['as'], LOOK_BOUNDS.personText);
    if (!as.ok) return as;
    out.as = as.value!;
  }
  if (args['languages'] !== undefined) {
    if (!isLanguageList(args['languages'])) return { ok: false, message: `look_at_app: languages is a list of at most ${LOOK_BOUNDS.languages} language tags of ${MAX_LANGUAGE_TAG} characters, such as ["ar-EG"] or ["ja-JP", "en"].` };
    out.languages = args['languages'] as string[];
  }
  if (args['decline'] !== undefined) {
    const decline = args['decline'];
    if (!Array.isArray(decline) || decline.length > LOOK_BOUNDS.decline || !decline.every((k) => typeof k === 'string' && k.length <= LOOK_BOUNDS.declineKey)) {
      return { ok: false, message: `look_at_app: decline is a list of at most ${LOOK_BOUNDS.decline} request keys of ${LOOK_BOUNDS.declineKey} characters.` };
    }
    out.decline = decline as string[];
  }
  if (args['show'] !== undefined) {
    const show = args['show'];
    if (show !== 'all' && show !== 'last') return { ok: false, message: 'look_at_app: show must be "all" or "last".' };
    out.show = show;
  }
  return { ok: true, value: out };
}
