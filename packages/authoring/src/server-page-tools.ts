/**
 * The tools the app's page in the chat calls to use the real app: to see
 * it and send it the person's presses, to give the person's answer to what
 * the app asks them, to show a picture it stores, to open it in the
 * person's browser, and to read the draft's definition file for the person
 * to save. Each is a thin layer over the road to the draft's
 * running app (app-road.ts): the page key is checked first, then its input
 * against a shape that allows nothing else, then its handle (page-handle.ts);
 * the road is called, and the answer is shaped.
 *
 * The page key is given only in the document of the page itself, never in
 * a tool's result, so that a model that was shown a handle cannot play the
 * page. A key that is missing, of another shape or wrong is refused exactly
 * as a wrong handle is, before anything else is looked at and before the
 * call takes a place among the calls under way.
 *
 * They are listed only to a client that draws screens, marked as callable
 * by the page alone. That mark is not a boundary: a server cannot tell a
 * model's call from a page's on one connection, and a chat product may
 * ignore it. So nothing here starts or changes a draft's definition; the
 * one tool that reads it, `app_document`, gives the file exactly as stored,
 * which a model that can call these tools could read with `read_app`
 * anyway; and the person's answer to what the app asks them is taken only on a
 * connection that never carried a call of a model's tool (`closeAnswers`
 * shuts it for good at the first such call), and there only for a request
 * this connection was shown by a call of `app_view` with the same handle.
 * Where one connection carries both the model's calls and the page's, a
 * permission is answered in the app's page in the browser alone; while
 * `ANSWERS_IN_CHAT` is false, it is so on every connection. Each view of a
 * running app says which (`answers`: `here` or `browser`).
 *
 * Every result carries `structuredContent` with `oadApp: 1` and a short
 * text that holds nothing a page sent, no key, no handle and no address.
 */
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { MAX_BODY_CHARS, MAX_MESSAGE_CHARS } from './app-road.ts';
import { createTurns } from './app-road.ts';
import type { AppRoad, RoadRefusal, Turn } from './app-road.ts';
import { MAX_DOCUMENT_BYTES } from './drafts.ts';
import { MAX_HANDLE_CHARS, PAGE_KEY_CHARS } from './page-handle.ts';
import type { PageHandles } from './page-handle.ts';
import type { PageCallRecord } from './server-journal.ts';

export const PAGE_TOOL_NAMES = ['app_view', 'app_answer', 'app_file', 'app_open_in_browser', 'app_document'] as const;
export type PageToolName = (typeof PAGE_TOOL_NAMES)[number];

/** Calls of the page's tools under way at once across the server, at most. */
export const MAX_PAGE_CALLS = 16;
/** The largest time a page may say its previous call took, in milliseconds. */
export const MAX_TOOK_MS = 3_600_000;
/** The longest id of a request of the host, in characters. */
export const MAX_REQUEST_ID = 100;
/** The longest uri of a stored file, in characters. */
export const MAX_FILE_URI = 1024;
/**
 * The largest answer of `app_view` apart from its tree, in characters of
 * JSON (counted at least as long as JSON writes it): what the host said, at
 * most 524,320 characters, the result of the message and the small fields.
 * The tree is held to the road's own bound, `MAX_TREE_CHARS`, measured as
 * the JSON text the app sent.
 */
export const MAX_VIEW_REST_CHARS = 600_000;
/** Handles whose requests are kept for the gate of `app_answer`, at most, on one connection; and requests kept for each. */
export const MAX_WATCHED_HANDLES = 32;
export const MAX_WATCHED_REQUESTS = 64;

/**
 * What a page may say the chat product declared it can do, on its first
 * `app_view`: open links, pass the page's tool calls on, save a file, add a
 * message to the chat, update the model's context, and each display mode it
 * offers. Nothing else is taken, and nothing of it changes what the page
 * may do: it is written into the record of calls, so that ordinary use
 * shows what chat products support.
 */
export const HOST_ABILITIES = ['open-links', 'tool-calls', 'download-file', 'message', 'model-context', 'display-inline', 'display-fullscreen', 'display-pip'] as const;
export type HostAbility = (typeof HOST_ABILITIES)[number];

/** The abilities in `value`, when it is a list of distinct names of `HOST_ABILITIES`; otherwise undefined. */
export function hostAbilities(value: unknown): HostAbility[] | undefined {
  if (!Array.isArray(value) || value.length > HOST_ABILITIES.length) return undefined;
  const seen = new Set<string>();
  for (const v of value) {
    if (typeof v !== 'string' || !(HOST_ABILITIES as readonly string[]).includes(v) || seen.has(v)) return undefined;
    seen.add(v);
  }
  return value as HostAbility[];
}

/**
 * The longest answer of `app_document`, as the JSON of its
 * `structuredContent`: well under `MAX_SCREEN_CONTENT_CHARS`, so that no chat
 * product cuts the result on its way to the page. Each part of the file is
 * as long as fits in it.
 */
export const MAX_DOCUMENT_PART_CHARS = 40_000;
/** Room in that answer for everything but the part's text. */
const DOCUMENT_PART_REST = 1_000;
/** The name a saved definition file is given: the draft's name, then `.oad.json`. */
export const DOCUMENT_NAME = /^[a-z0-9-]{1,64}\.oad\.json$/;

/**
 * Whether the person may answer in the chat's page what the app asks them.
 * While it is false, every answer is refused there as on a connection that
 * carried a call of a model's tool, and the person answers in the app's
 * page in their browser.
 */
export const ANSWERS_IN_CHAT = true;

export type PageRefusalCode = RoadRefusal['code'] | 'bad-handle' | 'not-here' | 'unreadable';

const KEY_SCHEMA = { type: 'string', minLength: PAGE_KEY_CHARS, maxLength: PAGE_KEY_CHARS, description: "The page's key." };
const HANDLE_SCHEMA = { type: 'string', minLength: 1, maxLength: MAX_HANDLE_CHARS, description: 'The handle the result that showed the app gave the page.' };

export const PAGE_INPUT_SCHEMAS: Record<PageToolName, Record<string, unknown>> = {
  app_view: {
    type: 'object',
    properties: {
      key: KEY_SCHEMA,
      handle: HANDLE_SCHEMA,
      since: { type: 'integer', minimum: -1, maximum: Number.MAX_SAFE_INTEGER, description: 'The revision of the newest tree the page holds; -1 when it holds none.' },
      message: { type: 'string', maxLength: MAX_MESSAGE_CHARS, description: 'One message of the view session protocol, as text.' },
      start: { type: 'boolean', description: 'Open the app when it is not open.' },
      from: { enum: ['meta', 'content'], description: 'Where the page found its handle; on its first call only.' },
      took: { type: 'integer', minimum: 0, maximum: MAX_TOOK_MS, description: 'Whole milliseconds the page measured for its previous call.' },
      can: { type: 'array', maxItems: HOST_ABILITIES.length, uniqueItems: true, items: { enum: [...HOST_ABILITIES] }, description: 'What the chat product said it can do; on the first call only.' },
    },
    required: ['key', 'handle', 'since'],
    additionalProperties: false,
  },
  app_answer: {
    type: 'object',
    properties: {
      key: KEY_SCHEMA,
      handle: HANDLE_SCHEMA,
      id: { type: 'string', minLength: 1, maxLength: MAX_REQUEST_ID, description: 'The id of the request the app put to the person.' },
      answer: { description: `The person's answer, as JSON of at most ${MAX_BODY_CHARS} characters.` },
    },
    required: ['key', 'handle', 'id', 'answer'],
    additionalProperties: false,
  },
  app_file: {
    type: 'object',
    properties: { key: KEY_SCHEMA, handle: HANDLE_SCHEMA, uri: { type: 'string', minLength: 1, maxLength: MAX_FILE_URI, description: 'The uri of a picture the app stores.' } },
    required: ['key', 'handle', 'uri'],
    additionalProperties: false,
  },
  app_open_in_browser: { type: 'object', properties: { key: KEY_SCHEMA, handle: HANDLE_SCHEMA }, required: ['key', 'handle'], additionalProperties: false },
  app_document: {
    type: 'object',
    properties: { key: KEY_SCHEMA, handle: HANDLE_SCHEMA, from: { type: 'integer', minimum: 0, maximum: MAX_DOCUMENT_BYTES, description: 'Where the part begins, in characters of the whole; 0 by default.' } },
    required: ['key', 'handle'],
    additionalProperties: false,
  },
};

export const PAGE_DESCRIPTIONS: Record<PageToolName, string> = {
  app_view: "For the app's page in the chat only: shows the running app and sends it what the person does.",
  app_answer: "For the app's page in the chat only: gives the app the person's answer to what it asked them.",
  app_file: "For the app's page in the chat only: a picture the app stores.",
  app_open_in_browser: "For the app's page in the chat only: the address that opens the app in the person's browser.",
  app_document: "For the app's page in the chat only: a part of the app's definition file, for the person to save.",
};

/** The page's tools as `tools/list` gives them to a client that draws screens: callable by the page alone. */
export function pageToolList(): Tool[] {
  return PAGE_TOOL_NAMES.map((name) => ({ name, description: PAGE_DESCRIPTIONS[name], inputSchema: PAGE_INPUT_SCHEMAS[name] as unknown as Tool['inputSchema'], _meta: { ui: { visibility: ['app'] } } }));
}

export function isPageTool(name: unknown): name is PageToolName {
  return typeof name === 'string' && (PAGE_TOOL_NAMES as readonly string[]).includes(name);
}

const BAD_HANDLE = 'This view of the app can no longer reach it. Ask in the chat to show the app again.';
const BAD_INPUT = 'That could not be done here.';
const NOT_WAITING = 'That question is not waiting for an answer here.';
/** The refusal of an answer on a connection that also carried a call of a model's tool: the person answers in the browser page. */
export const NOT_HERE = 'Answer this in the app in your browser: press "Open in browser".';

function refused(code: PageRefusalCode, message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true, structuredContent: { oadApp: 1, refused: code, message } };
}

function answered(text: string, data: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text }], structuredContent: { oadApp: 1, ...data } };
}

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Whether `value` is plain JSON of at most about `max` characters, found
 * without writing it out: each part is counted at least as long as JSON
 * writes it unescaped, so what is let through is written in a bounded time.
 */
export function boundedJson(value: unknown, max: number): boolean {
  let size = 0;
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length > 0) {
    const [v, depth] = stack.pop()!;
    if (depth > 64) return false;
    if (v === null || typeof v === 'boolean') size += 5;
    else if (typeof v === 'number') {
      if (!Number.isFinite(v)) return false;
      size += String(v).length + 1;
    } else if (typeof v === 'string') size += v.length + 3;
    else if (Array.isArray(v)) {
      size += 2 + v.length;
      if (size > max) return false;
      for (const x of v) stack.push([x, depth + 1]);
    } else if (isObj(v)) {
      const keys = Object.keys(v);
      size += 2 + keys.length;
      if (size > max) return false;
      for (const k of keys) {
        size += k.length + 3;
        stack.push([v[k], depth + 1]);
      }
    } else return false;
    if (size > max) return false;
  }
  return true;
}

type Checked = { ok: true; args: Record<string, unknown> } | { ok: false; code: PageRefusalCode; message: string };

/** The arguments of a page's tool, held to its shape exactly: no other field, every string and number in its bounds. */
function checkArgs(tool: PageToolName, raw: unknown): Checked {
  const bad: Checked = { ok: false, code: 'bad-message', message: BAD_INPUT };
  if (!isObj(raw)) return bad;
  const schema = PAGE_INPUT_SCHEMAS[tool] as { properties: Record<string, unknown>; required: readonly string[] };
  const keys = Object.keys(raw);
  if (keys.length > 8 || keys.some((k) => !Object.hasOwn(schema.properties, k))) return bad;
  if (schema.required.some((k) => !Object.hasOwn(raw, k))) return bad;
  const text = (v: unknown, max: number, min = 0): boolean => typeof v === 'string' && v.length >= min && v.length <= max;
  if (!text(raw['key'], PAGE_KEY_CHARS, PAGE_KEY_CHARS)) return bad;
  if (!text(raw['handle'], MAX_HANDLE_CHARS, 1)) return bad;
  switch (tool) {
    case 'app_view': {
      const since = raw['since'];
      if (typeof since !== 'number' || !Number.isSafeInteger(since) || since < -1) return bad;
      if (raw['message'] !== undefined) {
        if (typeof raw['message'] !== 'string') return bad;
        if (raw['message'].length > MAX_MESSAGE_CHARS) return { ok: false, code: 'too-large', message: 'That was too large to send to the app.' };
      }
      if (raw['start'] !== undefined && typeof raw['start'] !== 'boolean') return bad;
      if (raw['from'] !== undefined && raw['from'] !== 'meta' && raw['from'] !== 'content') return bad;
      const took = raw['took'];
      if (took !== undefined && (typeof took !== 'number' || !Number.isSafeInteger(took) || took < 0 || took > MAX_TOOK_MS)) return bad;
      if (raw['can'] !== undefined && hostAbilities(raw['can']) === undefined) return bad;
      break;
    }
    case 'app_answer':
      if (!text(raw['id'], MAX_REQUEST_ID, 1)) return bad;
      if (!boundedJson(raw['answer'], MAX_BODY_CHARS)) return { ok: false, code: 'too-large', message: 'That answer was too large to send to the app.' };
      break;
    case 'app_file':
      if (!text(raw['uri'], MAX_FILE_URI, 1)) return bad;
      break;
    case 'app_open_in_browser':
      break;
    case 'app_document': {
      const from = raw['from'];
      if (from !== undefined && (typeof from !== 'number' || !Number.isSafeInteger(from) || from < 0 || from > MAX_DOCUMENT_BYTES)) return bad;
      break;
    }
  }
  return { ok: true, args: raw };
}

/** What a call of a page's tool gave, for the record of calls: the app its handle named, and whether it was a poll that sent nothing and got nothing new. */
export interface PageCall {
  result: CallToolResult;
  app?: string;
  idle: boolean;
}

export interface PageTools {
  /** Answers one call of a page's tool. Never throws. */
  call(tool: PageToolName, args: unknown): Promise<PageCall>;
  /**
   * Says that this connection carried a call of a model's tool: from then
   * on, for good, no answer to what the app asks the person is taken here,
   * so that a model that can call the page's tools never answers a
   * permission.
   */
  closeAnswers(): void;
}

/** A draft's definition file as `Drafts.documentFile` gives it. */
export type DocumentFile = { ok: true; text: string; digest: string; version: string } | { ok: false; code: string; message: string };

export interface PageToolsOptions {
  road: AppRoad;
  handles: PageHandles;
  /** Reads a draft's definition file exactly as stored, for `app_document`; without it, that tool refuses. */
  documents?: (name: string) => Promise<DocumentFile>;
  /** Whether the person may answer in the chat's page. Default `ANSWERS_IN_CHAT`. */
  answersInChat?: boolean;
}

/** The page's tools of one connection: the gate of `app_answer` holds for this connection alone. */
export function createPageTools(options: PageToolsOptions): PageTools {
  const { road, handles } = options;
  const answersInChat = options.answersInChat ?? ANSWERS_IN_CHAT;
  let inFlight = 0;
  // Whether this connection carried a call of a model's tool: then it never takes an answer.
  let answersClosed = false;
  // The requests of the host each handle's `app_view` was shown, most recently used last.
  const watched = new Map<string, Set<string>>();

  const watch = (handle: string, host: readonly unknown[] | undefined): void => {
    const ids = (host ?? []).flatMap((m) => (isObj(m) && m['type'] === 'request' && typeof m['id'] === 'string' && m['id'].length <= MAX_REQUEST_ID ? [m['id']] : []));
    let set = watched.get(handle);
    if (set === undefined) {
      if (ids.length === 0) return;
      set = new Set();
    }
    watched.delete(handle);
    watched.set(handle, set);
    while (watched.size > MAX_WATCHED_HANDLES) watched.delete(watched.keys().next().value!);
    for (const id of ids) {
      set.delete(id);
      set.add(id);
    }
    while (set.size > MAX_WATCHED_REQUESTS) set.delete(set.values().next().value!);
  };

  const fromRoad = (r: RoadRefusal): CallToolResult => refused(r.code, r.message);
  // Where the person answers what the app asks them, as `app_answer` would hold it on this connection now.
  const answersHere = (): boolean => answersInChat && !answersClosed;

  // The messages each handle's page sends are handed to its app in the order its calls came on this connection.
  const turns = createTurns();

  const work = async (tool: PageToolName, raw: unknown, turn: Turn | undefined): Promise<PageCall> => {
    const checked = checkArgs(tool, raw);
    if (!checked.ok) return { result: refused(checked.code, checked.message), idle: false };
    const args = checked.args;
    const handle = args['handle'] as string;
    const named = await handles.check(handle);
    if (!named.ok) return { result: refused('bad-handle', BAD_HANDLE), idle: false };
    const app = named.name;
    switch (tool) {
      case 'app_view': {
        const message = args['message'] as string | undefined;
        const v = await road.view(app, { since: args['since'] as number, ...(message === undefined ? {} : { message }), ...(args['start'] === undefined ? {} : { start: args['start'] as boolean }) }, turn);
        if (!v.ok) return { result: fromRoad(v), app, idle: false };
        if (v.state === 'asleep') return { result: answered('The app is not open.', { state: 'asleep', newest: named.newest }), app, idle: message === undefined };
        const { ok: _ok, tree, ...shown } = v;
        const rest = { ...shown, answers: answersHere() ? 'here' : 'browser' };
        if (!boundedJson(rest, MAX_VIEW_REST_CHARS)) return { result: refused('too-large', 'This is too large to show here. Open the app in your browser to see it.'), app, idle: false };
        watch(handle, v.host);
        const idle = message === undefined && args['can'] === undefined && v.tree === undefined && v.host === undefined && v.started === undefined && v.id === undefined;
        return { result: answered('The app as it is now is in the data of this result.', { ...rest, ...(tree === undefined ? {} : { tree }), newest: named.newest }), app, idle };
      }
      case 'app_answer': {
        const id = args['id'] as string;
        if (!answersHere()) return { result: refused('not-here', NOT_HERE), app, idle: false };
        const ids = watched.get(handle);
        if (ids === undefined || !ids.has(id)) return { result: refused('bad-message', NOT_WAITING), app, idle: false };
        const r = await road.answer(app, id, args['answer']);
        if (r.ok || r.code === 'bad-message') ids.delete(id);
        if (!r.ok) return { result: fromRoad(r), app, idle: false };
        return { result: answered('The answer was given to the app.', {}), app, idle: false };
      }
      case 'app_file': {
        const r = await road.file(app, args['uri'] as string);
        if (!r.ok) return { result: fromRoad(r), app, idle: false };
        return { result: answered('The picture is in the data of this result.', { mediaType: r.mediaType, base64: r.base64 }), app, idle: false };
      }
      case 'app_open_in_browser': {
        const r = await road.browserAddress(app);
        if (!r.ok) return { result: fromRoad(r), app, idle: false };
        return { result: answered('The address that opens the app in the browser is in the data of this result.', { address: r.url }), app, idle: false };
      }
      case 'app_document': {
        if (options.documents === undefined) return { result: refused('unreadable', 'The app cannot be saved from here.'), app, idle: false };
        const file = await options.documents(app);
        if (!file.ok) {
          const code: PageRefusalCode = file.code === 'too-large' || file.code === 'unknown-app' ? file.code : 'unreadable';
          return { result: refused(code, code === 'too-large' ? `The app is larger than the ${MAX_DOCUMENT_BYTES} bytes that can be saved from here.` : 'The app could not be read to save it.'), app, idle: false };
        }
        const from = (args['from'] as number | undefined) ?? 0;
        if (from > file.text.length) return { result: refused('bad-message', 'The app changed while it was being saved. Try again.'), app, idle: false };
        const text = documentPart(file.text, from, MAX_DOCUMENT_PART_CHARS - DOCUMENT_PART_REST);
        const name = `${app}.oad.json`;
        return { result: answered("A part of the app's definition file is in the data of this result.", { name, version: file.version, digest: file.digest, total: file.text.length, from, text, more: from + text.length < file.text.length }), app, idle: false };
      }
    }
  };

  return {
    call: async (tool, raw) => {
      // A message's place in its page's order is taken as the call comes, before anything is waited for.
      const turn = tool === 'app_view' && isObj(raw) && typeof raw['message'] === 'string' && typeof raw['handle'] === 'string' && raw['handle'].length <= MAX_HANDLE_CHARS ? turns(raw['handle']) : undefined;
      try {
        // The page key before anything else: a caller without it is told only what a wrong handle is told.
        const keyed = isObj(raw) && (await handles.checkKey(raw['key']).catch(() => false));
        if (!keyed) return { result: refused('bad-handle', BAD_HANDLE), idle: false };
        if (inFlight >= MAX_PAGE_CALLS) return { result: refused('busy', 'The app is still busy with earlier steps. Try again in a moment.'), idle: false };
        inFlight++;
        try {
          return await work(tool, raw, turn);
        } catch {
          return { result: refused('unreachable', 'The app cannot be reached just now. Try again in a moment.'), idle: false };
        } finally {
          inFlight--;
        }
      } finally {
        turn?.done();
      }
    },
    closeAnswers: () => {
      answersClosed = true;
      watched.clear();
    },
  };
}

/**
 * The part of `text` that begins at `from`: as long as fits in `budget`
 * characters written as a JSON string, at most 32768 characters, and never
 * ending between the two halves of a character.
 */
export function documentPart(text: string, from: number, budget: number): string {
  let n = Math.min(32_768, text.length - from);
  for (;;) {
    let end = from + n;
    const last = text.charCodeAt(end - 1);
    if (end < text.length && n > 1 && last >= 0xd800 && last <= 0xdbff) end--;
    const part = text.slice(from, end);
    if (n <= 1 || JSON.stringify(part).length <= budget) return part;
    n = Math.floor(n / 2);
  }
}

/** The line of the record of calls for a call of a page's tool: nothing a page sent but its sizes, its own time and where it found its handle. */
export function pageCallRecord(call: { tool: PageToolName; args: unknown; arrived: number; ended: number; done: PageCall }): PageCallRecord {
  const args = isObj(call.args) ? call.args : {};
  let bytes = 0;
  try {
    bytes = Buffer.byteLength(JSON.stringify(call.args) ?? '', 'utf8');
  } catch {
    bytes = 0;
  }
  const result = call.done.result;
  let out = 0;
  for (const c of result.content) if (c.type === 'text') out += c.text.length;
  let data = 0;
  try {
    data = JSON.stringify(result.structuredContent ?? null).length;
  } catch {
    data = 0;
  }
  const sc = result.structuredContent;
  const line: PageCallRecord = {
    at: new Date(call.arrived).toISOString(),
    pid: process.pid,
    via: 'page',
    tool: call.tool,
    ...(call.done.app === undefined ? {} : { app: call.done.app }),
    ms: Math.max(0, Math.round(call.ended - call.arrived)),
    in: bytes,
    out,
    data,
    ok: result.isError !== true,
  };
  if (result.isError === true && sc !== undefined && typeof sc['refused'] === 'string') line.refused = sc['refused'];
  const took = args['took'];
  if (typeof took === 'number' && Number.isSafeInteger(took) && took >= 0 && took <= MAX_TOOK_MS) line.pageMs = took;
  if (args['from'] === 'meta' || args['from'] === 'content') line.from = args['from'];
  if (call.tool === 'app_view') {
    const can = hostAbilities(args['can']);
    if (can !== undefined) line.can = [...can];
  }
  return line;
}
