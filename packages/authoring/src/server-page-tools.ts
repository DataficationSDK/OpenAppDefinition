/**
 * The tools the app's page in the chat calls to use the real app: to see
 * it and send it the person's presses, to give the person's answer to what
 * the app asks them, to show a picture it stores, to open it in the
 * person's browser, and to read the draft's definition file for the person
 * to save. Each is a thin layer over the road to the draft's
 * running app (app-road.ts): the page key is checked first, then its input
 * against a shape that allows nothing else, then its handle (page-handle.ts);
 * the road is called, and the answer is shaped. A picture the app carries
 * in its own file (an asset) does not take the road: `app_file` answers it
 * from the pictures the tools keep for the draft and the drafts it includes
 * (page-pictures.ts), one bounded part at a time, so that it shows the same
 * whether the app runs on this computer or in the page.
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
 * one tool that reads it, `app_document`, gives the file Download writes,
 * the app with copies of the apps it includes, which a model that can call
 * these tools could read with `read_app` anyway; and the person's answer to what the app asks them is taken only on a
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
 *
 * A page says with `app_view` where its person is (`languages`, `timeZone`)
 * when it begins a session, and the language they chose for the app
 * (`language`, empty for none) when they choose: the road gives them to the
 * app's host as a browser page does, and each view of a running app says
 * the choice in force (`chosen`) when there is one. The record of calls
 * holds none of them.
 *
 * A page's question (`app_view` with no message) may say how long it is
 * willing to wait (`wait`, at most `MAX_HOLD_MS`). It is answered at once
 * when there is something the page was not given (a tree newer than the one
 * it holds, something the host said, a request it was not shown), and
 * otherwise held until the app's link takes something new or ends, or until
 * the time is over, and then answered. A held question takes no place among
 * the calls under way and no turn of its page while it waits: it takes a
 * place only to read what there is. At most one question of a page (its
 * handle) is held: a newer one ends the older, which is answered with
 * nothing new; so does `close`. One with a tree is answered no sooner than
 * `HELD_ANSWER_GAP_MS` after the page was last given one.
 */
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { FLOOR_ASSET_BYTES, MAX_PART_DEPTH, digestBytesSync, looksLikeAssetRef, readPictureHeader } from '@openappdefinition/core';
import type { AssetSource } from '@openappdefinition/core';
import { MAX_BODY_CHARS, MAX_MESSAGE_CHARS, MAX_PLACE_LANGUAGES, MAX_TAG_CHARS, MAX_ZONE_CHARS, TAG_TEXT, ZONE_TEXT, placeProblem } from './app-road.ts';
import { createTurns } from './app-road.ts';
import type { AppRoad, LinkMark, PagePlace, RoadRefusal, Turn, ViewInput } from './app-road.ts';
import { sizeBounds } from './sizes.ts';
import { shownInLine } from './languages.ts';
import { MAX_HANDLE_CHARS, PAGE_KEY_CHARS } from './page-handle.ts';
import type { PageHandles } from './page-handle.ts';
import type { PageCallRecord } from './server-journal.ts';
import { entryAtPart, entryWithDigest } from './page-pictures.ts';
import type { Parts } from './drafts-parts.ts';

export const PAGE_TOOL_NAMES = ['app_view', 'app_answer', 'app_file', 'app_open_in_browser', 'app_document'] as const;
export type PageToolName = (typeof PAGE_TOOL_NAMES)[number];

/** The furthest a part of the definition file may begin, in characters: the largest file of the largest limit a server may be given. */
const MAX_DOCUMENT_FROM = sizeBounds(1024 * 1024 * 1024).definitionFileBytes;

/** Calls of the page's tools under way at once across the server, at most. */
export const MAX_PAGE_CALLS = 16;
/** The largest time a page may say its previous call took, in milliseconds. */
export const MAX_TOOK_MS = 3_600_000;
/** The longest id of a request of the host, in characters. */
export const MAX_REQUEST_ID = 100;
/**
 * The longest a page's question waits at the tools for something new, in
 * milliseconds. Well under the 30 seconds the road and the page wait for an
 * answer (`CALL_WAIT_MS`), and under the 30 seconds a chat product was seen
 * to keep a call of a page open, so that a held question is always answered
 * before anything along the way gives up on it; and long enough that an app
 * at rest costs the page one question every five seconds, as its slow pace
 * does.
 */
export const MAX_HOLD_MS = 5000;
/**
 * The least time, in milliseconds, between the last answer that gave a page
 * a tree and a held question's answer with another. An app that changes its
 * picture twenty times a second then costs a page at most about ten
 * questions a second, each with the newest picture; what changed between
 * two of them is in the one that is sent.
 */
export const HELD_ANSWER_GAP_MS = 100;
/** Questions held at once on one connection, at most; one beyond them is answered at once. */
export const MAX_HELD_VIEWS = 32;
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
export const DOCUMENT_PART_REST = 1_000;
/**
 * The most bytes of a picture one answer of `app_file` gives: as many as
 * their base64 fits in a part of `app_document`, so that an answer of
 * either tool is at most `MAX_DOCUMENT_PART_CHARS` as JSON. The largest
 * picture every host accepts takes 27 parts.
 */
export const PICTURE_PART_BYTES = Math.floor((MAX_DOCUMENT_PART_CHARS - DOCUMENT_PART_REST) / 4) * 3;
/** A digest of a picture, as an asset entry names it. */
export const PICTURE_DIGEST = /^sha256-[A-Za-z0-9_-]{43}$/;
/** The longest part name in the path of a picture's part, in characters. */
export const MAX_PART_NAME = 128;
/** Pictures whose bytes one connection's tools keep for the next part, at most, and their bytes in all. */
const KEPT_PICTURES = 8;
const KEPT_PICTURE_BYTES = 8 * 1024 * 1024;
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
      wait: { type: 'integer', minimum: 0, maximum: MAX_HOLD_MS, description: 'Without a message: how long, in milliseconds, the answer may wait for something new to show.' },
      languages: {
        type: 'array',
        minItems: 1,
        maxItems: MAX_PLACE_LANGUAGES,
        uniqueItems: true,
        items: { type: 'string', minLength: 1, maxLength: MAX_TAG_CHARS, pattern: TAG_TEXT.source },
        description: "The person's languages in order of preference, their locale first; said when the page begins a session.",
      },
      timeZone: { type: 'string', minLength: 1, maxLength: MAX_ZONE_CHARS, pattern: ZONE_TEXT.source, description: "The person's time zone; said when the page begins a session." },
      language: { type: 'string', maxLength: MAX_TAG_CHARS, pattern: `^(?:${TAG_TEXT.source.slice(1, -1)})?$`, description: 'The language the person chose for the app; empty to follow their own languages again.' },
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
    properties: {
      key: KEY_SCHEMA,
      handle: HANDLE_SCHEMA,
      uri: { type: 'string', minLength: 1, maxLength: MAX_FILE_URI, description: 'The uri of a picture the app stores, or an asset reference (asset:<name>) of a picture it carries.' },
      part: { type: 'array', maxItems: MAX_PART_DEPTH, items: { type: 'string', minLength: 1, maxLength: MAX_PART_NAME }, description: 'With an asset reference: the path of part names of the node that draws it; none for the app itself.' },
      digest: { type: 'string', minLength: 50, maxLength: 50, pattern: PICTURE_DIGEST.source, description: 'In place of uri: the digest of a picture the app or one of its parts carries.' },
      from: { type: 'integer', minimum: 0, maximum: FLOOR_ASSET_BYTES, description: 'For a picture the app carries: where the part begins, in bytes of the whole; 0 by default.' },
    },
    required: ['key', 'handle'],
    additionalProperties: false,
  },
  app_open_in_browser: { type: 'object', properties: { key: KEY_SCHEMA, handle: HANDLE_SCHEMA }, required: ['key', 'handle'], additionalProperties: false },
  app_document: {
    type: 'object',
    properties: { key: KEY_SCHEMA, handle: HANDLE_SCHEMA, from: { type: 'integer', minimum: 0, maximum: MAX_DOCUMENT_FROM, description: 'Where the part begins, in characters of the whole; 0 by default.' } },
    required: ['key', 'handle'],
    additionalProperties: false,
  },
};

export const PAGE_DESCRIPTIONS: Record<PageToolName, string> = {
  app_view: "For the app's page in the chat only: shows the running app and sends it what the person does.",
  app_answer: "For the app's page in the chat only: gives the app the person's answer to what it asked them.",
  app_file: "For the app's page in the chat only: a picture the app stores, or one part of a picture it carries.",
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
/** The refusal of a picture that the draft and its parts do not name. */
export const NO_PICTURE = 'There is no such picture.';
/** The refusal of an answer on a connection that also carried a call of a model's tool: the person answers in the browser page. */
export const NOT_HERE = 'Answer this in the app in your browser: press "Open in browser".';

function refused(code: PageRefusalCode, message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true, structuredContent: { oadApp: 1, refused: code, message } };
}

function answered(text: string, data: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text }], structuredContent: { oadApp: 1, ...data } };
}

/**
 * The line that says which language the tree of an app that declares its languages is shown in, as the look says it;
 * undefined for a tree that says none.
 */
export function languageOfTree(tree: unknown): string | undefined {
  if (!isObj(tree) || typeof tree['language'] !== 'string') return undefined;
  const languages = Array.isArray(tree['languages']) ? tree['languages'].filter((l): l is string => typeof l === 'string') : [];
  const locale = typeof tree['locale'] === 'string' ? tree['locale'] : tree['language'];
  return shownInLine({ language: tree['language'], direction: tree['direction'] === 'rtl' ? 'rtl' : 'ltr', locale, languages });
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

/** The place the arguments of `app_view` say, as the road takes it. */
function placeOf(args: Record<string, unknown>): PagePlace {
  return { ...(args['languages'] === undefined ? {} : { languages: args['languages'] as string[] }), ...(args['timeZone'] === undefined ? {} : { timeZone: args['timeZone'] as string }) };
}

/** What the arguments of `app_view` give the road. */
function viewInput(args: Record<string, unknown>): ViewInput {
  const message = args['message'] as string | undefined;
  const said = args['languages'] !== undefined || args['timeZone'] !== undefined;
  const language = args['language'] as string | undefined;
  return {
    since: args['since'] as number,
    ...(message === undefined ? {} : { message }),
    ...(args['start'] === undefined ? {} : { start: args['start'] as boolean }),
    ...(said ? { place: placeOf(args) } : {}),
    // An empty choice is "follow my own languages again".
    ...(language === undefined ? {} : { language: language === '' ? null : language }),
  };
}

/** The arguments of a page's tool, held to its shape exactly: no other field, every string and number in its bounds. */
function checkArgs(tool: PageToolName, raw: unknown): Checked {
  const bad: Checked = { ok: false, code: 'bad-message', message: BAD_INPUT };
  if (!isObj(raw)) return bad;
  const schema = PAGE_INPUT_SCHEMAS[tool] as { properties: Record<string, unknown>; required: readonly string[] };
  const keys = Object.keys(raw);
  if (keys.length > Object.keys(schema.properties).length || keys.some((k) => !Object.hasOwn(schema.properties, k))) return bad;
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
      const wait = raw['wait'];
      if (wait !== undefined && (typeof wait !== 'number' || !Number.isSafeInteger(wait) || wait < 0 || wait > MAX_HOLD_MS || raw['message'] !== undefined)) return bad;
      // The person's place: tags in their canonical form, a zone of its shape (the app's host checks the zone further).
      if ((raw['languages'] !== undefined || raw['timeZone'] !== undefined) && placeProblem(placeOf(raw)) !== undefined) return bad;
      const language = raw['language'];
      if (language !== undefined && (typeof language !== 'string' || (language !== '' && !TAG_TEXT.test(language)))) return bad;
      break;
    }
    case 'app_answer':
      if (!text(raw['id'], MAX_REQUEST_ID, 1)) return bad;
      if (!boundedJson(raw['answer'], MAX_BODY_CHARS)) return { ok: false, code: 'too-large', message: 'That answer was too large to send to the app.' };
      break;
    case 'app_file': {
      const uri = raw['uri'];
      const digest = raw['digest'];
      // A picture is named by its uri or by its digest, never both.
      if ((uri === undefined) === (digest === undefined)) return bad;
      if (uri !== undefined && !text(uri, MAX_FILE_URI, 1)) return bad;
      if (digest !== undefined && (typeof digest !== 'string' || !PICTURE_DIGEST.test(digest))) return bad;
      const carried = digest !== undefined || looksLikeAssetRef(uri);
      const part = raw['part'];
      if (part !== undefined && (digest !== undefined || !carried || !Array.isArray(part) || part.length > MAX_PART_DEPTH || !part.every((n) => text(n, MAX_PART_NAME, 1)))) return bad;
      const from = raw['from'];
      if (from !== undefined && (!carried || typeof from !== 'number' || !Number.isSafeInteger(from) || from < 0 || from > FLOOR_ASSET_BYTES)) return bad;
      break;
    }
    case 'app_open_in_browser':
      break;
    case 'app_document': {
      const from = raw['from'];
      if (from !== undefined && (typeof from !== 'number' || !Number.isSafeInteger(from) || from < 0 || from > MAX_DOCUMENT_FROM)) return bad;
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
  /** Answers every held question with nothing new, and holds none from then on. */
  close(): void;
}

/** The timers a held question is timed by. */
export interface HoldClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
}

const SYSTEM_CLOCK: HoldClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/** A draft's definition file as `Drafts.documentFile` gives it. */
export type DocumentFile = { ok: true; text: string; digest: string; version: string; included?: number; designs?: number; catalogs?: readonly string[]; notCarried?: string } | { ok: false; code: string; message: string };

/** Where a draft's pictures are found, as `Drafts.pagePictures` gives it. */
export type DraftPictures = { ok: true; definition: Record<string, unknown>; parts: Parts; source: AssetSource } | { ok: false; code: string; message: string };

export interface PageToolsOptions {
  road: AppRoad;
  handles: PageHandles;
  /** Reads a draft's definition file exactly as stored, for `app_document`; without it, that tool refuses. */
  documents?: (name: string) => Promise<DocumentFile>;
  /** Finds the pictures a draft and its parts carry, for `app_file`; without it, a picture the app carries is refused. */
  pictures?: (name: string) => Promise<DraftPictures>;
  /** Whether the person may answer in the chat's page. Default `ANSWERS_IN_CHAT`. */
  answersInChat?: boolean;
  /** The timers of held questions; for a test that moves its own clock. */
  clock?: HoldClock;
}

/**
 * One reading of `app_view` for a held question: the call's answer, where
 * the link stood, whether it gives the page a tree, and whether it gives
 * anything else the page was not given (or is a refusal), which is answered
 * at once.
 */
interface ViewRead {
  call: PageCall;
  mark?: LinkMark;
  picture: boolean;
  urgent: boolean;
}

/** The page's tools of one connection: the gate of `app_answer` holds for this connection alone. */
export function createPageTools(options: PageToolsOptions): PageTools {
  const { road, handles } = options;
  const answersInChat = options.answersInChat ?? ANSWERS_IN_CHAT;
  const clock = options.clock ?? SYSTEM_CLOCK;
  let inFlight = 0;
  let closed = false;
  // The question each page holds now, by handle.
  const holds = new Map<string, AbortController>();
  // When each page was last given a tree, by handle, most recently given last.
  const pictured = new Map<string, number>();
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

  // The bytes of the pictures read last, by digest, most recently used last: a page reads a picture in many parts.
  const kept = new Map<string, Uint8Array>();
  const bytesOf = async (digest: string, type: string, source: AssetSource): Promise<Uint8Array | undefined> => {
    let bytes = kept.get(digest);
    if (bytes === undefined) {
      const got = await source.get(digest);
      const b = got?.bytes;
      // Only the picture the entry names: its digest, a header of its type, within what every host accepts.
      if (!(b instanceof Uint8Array) || b.length > FLOOR_ASSET_BYTES || digestBytesSync(b) !== digest) return undefined;
      bytes = b;
    }
    kept.delete(digest);
    kept.set(digest, bytes);
    let total = 0;
    for (const b of kept.values()) total += b.length;
    while (kept.size > KEPT_PICTURES || (kept.size > 1 && total > KEPT_PICTURE_BYTES)) {
      const oldest = kept.keys().next().value!;
      total -= kept.get(oldest)!.length;
      kept.delete(oldest);
    }
    return readPictureHeader(bytes)?.type === type ? bytes : undefined;
  };

  /** One part of a picture the app or one of its parts carries, named by an asset reference and its part, or by its digest. */
  const carried = async (app: string, args: Record<string, unknown>): Promise<PageCall> => {
    if (options.pictures === undefined) return { result: refused('unreadable', 'This picture cannot be shown from here.'), app, idle: false };
    const found = await options.pictures(app);
    if (!found.ok) return { result: refused(found.code === 'unknown-app' ? 'unknown-app' : 'unreadable', found.code === 'unknown-app' ? 'The app is not in the drafts any more.' : 'The picture could not be read.'), app, idle: false };
    const digest = args['digest'];
    const entry = typeof digest === 'string' ? entryWithDigest(found.definition, found.parts, digest) : entryAtPart(found.definition, found.parts, (args['part'] as string[] | undefined) ?? [], args['uri'] as string);
    if (entry === undefined) return { result: refused('bad-message', NO_PICTURE), app, idle: false };
    const bytes = await bytesOf(entry.digest, entry.type, found.source);
    if (bytes === undefined) return { result: refused('unreadable', 'The picture is not held here, so it cannot be shown.'), app, idle: false };
    const from = (args['from'] as number | undefined) ?? 0;
    if (from > bytes.length) return { result: refused('bad-message', 'The picture changed while it was being read. Try again.'), app, idle: false };
    const end = Math.min(bytes.length, from + PICTURE_PART_BYTES);
    const partBase64 = Buffer.from(bytes.buffer, bytes.byteOffset + from, end - from).toString('base64');
    return { result: answered('A part of a picture the app carries is in the data of this result.', { mediaType: entry.type, digest: entry.digest, size: bytes.length, from, partBase64, more: end < bytes.length }), app, idle: false };
  };
  // Where the person answers what the app asks them, as `app_answer` would hold it on this connection now.
  const answersHere = (): boolean => answersInChat && !answersClosed;

  // The messages each handle's page sends are handed to its app in the order its calls came on this connection.
  const turns = createTurns();

  /** An answer of `app_view` for the app `app`, named by `handle`, as the page is to be given it. */
  const viewOf = async (app: string, handle: string, newest: boolean, args: Record<string, unknown>, turn: Turn | undefined): Promise<ViewRead> => {
    const message = args['message'] as string | undefined;
    const v = await road.view(app, viewInput(args), turn);
    if (!v.ok) return { call: { result: fromRoad(v), app, idle: false }, picture: false, urgent: true };
    if (v.state === 'asleep') return { call: { result: answered('The app is not open.', { state: 'asleep', newest }), app, idle: message === undefined }, picture: false, urgent: true };
    const { ok: _ok, tree, mark, ...shown } = v;
    const rest = { ...shown, answers: answersHere() ? 'here' : 'browser' };
    if (!boundedJson(rest, MAX_VIEW_REST_CHARS)) return { call: { result: refused('too-large', 'This is too large to show here. Open the app in your browser to see it.'), app, idle: false }, picture: false, urgent: true };
    // Something the host said, or a request this page was not shown yet, is news to the page; a request it was shown is listed again.
    const shownBefore = watched.get(handle);
    const heard = (v.host ?? []).some((m) => !isObj(m) || m['type'] !== 'request' || typeof m['id'] !== 'string' || shownBefore?.has(m['id']) !== true);
    watch(handle, v.host);
    const idle = message === undefined && args['can'] === undefined && args['language'] === undefined && args['languages'] === undefined && args['timeZone'] === undefined && v.tree === undefined && v.host === undefined && v.started === undefined && v.id === undefined;
    const said = languageOfTree(tree);
    const call: PageCall = { result: answered(`The app as it is now is in the data of this result.${said === undefined ? '' : ` ${said}.`}`, { ...rest, ...(tree === undefined ? {} : { tree }), newest }), app, idle };
    return { call, mark, picture: tree !== undefined, urgent: heard || v.started !== undefined || v.id !== undefined };
  };

  /** The call of a reading, as it is given to the page `handle`: when it holds a tree, the time is kept. */
  const give = (handle: string, r: ViewRead): PageCall => {
    if (r.picture) {
      pictured.delete(handle);
      pictured.set(handle, clock.now());
      while (pictured.size > MAX_WATCHED_HANDLES) pictured.delete(pictured.keys().next().value!);
    }
    return r.call;
  };

  /** Runs `fn` in a place among the calls under way, when there is one. */
  const placed = async <T>(fn: () => Promise<T>, failed: (result: CallToolResult) => T): Promise<T> => {
    if (inFlight >= MAX_PAGE_CALLS) return failed(refused('busy', 'The app is still busy with earlier steps. Try again in a moment.'));
    inFlight++;
    try {
      return await fn();
    } catch {
      return failed(refused('unreachable', 'The app cannot be reached just now. Try again in a moment.'));
    } finally {
      inFlight--;
    }
  };

  /** Waits `ms` of the clock; false when `signal` was aborted first. */
  const pause = (ms: number, signal: AbortSignal): Promise<boolean> =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve(false);
      const onAbort = (): void => {
        clock.clearTimeout(timer);
        resolve(false);
      };
      const timer = clock.setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve(true);
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });

  /**
   * A page's question that may wait `wait` milliseconds for something new.
   * It takes a place among the calls under way only while it reads.
   */
  const hold = async (raw: Record<string, unknown>): Promise<PageCall> => {
    const checked = checkArgs('app_view', raw);
    if (!checked.ok) return { result: refused(checked.code, checked.message), idle: false };
    const args = checked.args;
    const handle = args['handle'] as string;
    const wait = args['wait'] as number;
    const named = await handles.check(handle);
    if (!named.ok) return { result: refused('bad-handle', BAD_HANDLE), idle: false };
    const app = named.name;
    const read = (): Promise<ViewRead> => placed(() => viewOf(app, handle, named.newest, args, undefined), (result) => ({ call: { result, app, idle: false }, picture: false, urgent: true }));
    const first = await read();
    const mark = first.mark;
    if (mark === undefined || wait === 0 || closed || first.urgent) return give(handle, first);
    // A tree no sooner than the least time after the last one this page was given, by any call.
    const gapLeft = (): number => (pictured.get(handle) ?? -Infinity) + HELD_ANSWER_GAP_MS - clock.now();
    if (first.picture && gapLeft() <= 0) return give(handle, first);
    if (!first.picture && !holds.has(handle) && holds.size >= MAX_HELD_VIEWS) return give(handle, first);
    // A newer question of the same page ends the one it held.
    holds.get(handle)?.abort();
    const mine = new AbortController();
    holds.set(handle, mine);
    try {
      let found = first;
      if (!first.picture) {
        let timedOut = false;
        const timer = clock.setTimeout(() => {
          timedOut = true;
          mine.abort();
        }, wait);
        let woke: 'changed' | 'aborted';
        try {
          woke = await road.changed(app, mark, mine.signal);
        } finally {
          clock.clearTimeout(timer);
        }
        // Time is over: the app as it is now, nothing new in it. Ended by a newer question or by `close`: nothing new.
        if (woke === 'aborted') return timedOut && !closed ? give(handle, await read()) : give(handle, first);
        found = await read();
        if (found.urgent || !found.picture) return give(handle, found);
      }
      const gap = gapLeft();
      if (gap <= 0 || !(await pause(gap, mine.signal))) return give(handle, found);
      // The newest tree once the gap is over, with whatever changed meanwhile.
      return give(handle, await read());
    } finally {
      if (holds.get(handle) === mine) holds.delete(handle);
    }
  };

  const work = async (tool: PageToolName, raw: unknown, turn: Turn | undefined): Promise<PageCall> => {
    const checked = checkArgs(tool, raw);
    if (!checked.ok) return { result: refused(checked.code, checked.message), idle: false };
    const args = checked.args;
    const handle = args['handle'] as string;
    const named = await handles.check(handle);
    if (!named.ok) return { result: refused('bad-handle', BAD_HANDLE), idle: false };
    const app = named.name;
    switch (tool) {
      case 'app_view':
        return give(handle, await viewOf(app, handle, named.newest, args, turn));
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
        // A picture the app carries is read from the draft, never through the road; its part's text is under a member a page that reads only `base64` does not read.
        if (args['digest'] !== undefined || looksLikeAssetRef(args['uri'])) return carried(app, args);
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
          return { result: refused(code, code === 'too-large' ? `The app cannot be saved from here: ${file.message}` : 'The app could not be read to save it.'), app, idle: false };
        }
        const from = (args['from'] as number | undefined) ?? 0;
        if (from > file.text.length) return { result: refused('bad-message', 'The app changed while it was being saved. Try again.'), app, idle: false };
        const text = documentPart(file.text, from, MAX_DOCUMENT_PART_CHARS - DOCUMENT_PART_REST);
        const name = `${app}.oad.json`;
        // What the file holds (how many apps and design systems it carries, the catalogs it needs at hand), or why it could not carry the apps: for the line the page says after the press.
        const holds = {
          ...(file.included === undefined || file.included === 0 ? {} : { included: file.included }),
          ...(file.designs === undefined || file.designs === 0 ? {} : { designs: file.designs }),
          ...catalogsShown(file.catalogs),
          ...(file.notCarried === undefined ? {} : { notCarried: file.notCarried }),
        };
        // The words besides the part are shortened to the room they have, the reason first; the part's text never is.
        const head = { name, version: file.version, digest: file.digest, total: file.text.length, from };
        return { result: answered("A part of the app's definition file is in the data of this result.", { ...head, text, more: from + text.length < file.text.length, ...withinRest(head, holds) }), app, idle: false };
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
        // A question that may wait holds a place only while it reads.
        if (tool === 'app_view' && raw['wait'] !== undefined && raw['message'] === undefined && raw['start'] === undefined) {
          try {
            return await hold(raw);
          } catch {
            return { result: refused('unreachable', 'The app cannot be reached just now. Try again in a moment.'), idle: false };
          }
        }
        return await placed(() => work(tool, raw, turn), (result) => ({ result, idle: false }));
      } finally {
        turn?.done();
      }
    },
    closeAnswers: () => {
      answersClosed = true;
      watched.clear();
    },
    close: () => {
      closed = true;
      for (const h of [...holds.values()]) h.abort();
      holds.clear();
    },
  };
}

/** The longest catalog `id` an answer of `app_document` names; a longer one is cut, still longer than the page shows. */
export const MAX_SHOWN_CATALOG = 160;

/**
 * The catalogs a saved file needs at hand, as an answer of `app_document`
 * names them: the first two `id`s, which the page shows, each cut at
 * `MAX_SHOWN_CATALOG` characters, and how many more there are, which it
 * counts. Nothing for none. The answer stays within the room it has
 * besides the part's text however many catalogs the app uses.
 */
export function catalogsShown(catalogs: readonly string[] | undefined): { catalogs?: string[]; moreCatalogs?: number } {
  const ids = (catalogs ?? []).filter((c) => typeof c === 'string' && c !== '');
  if (ids.length === 0) return {};
  const shown = ids.slice(0, 2).map((c) => (c.length > MAX_SHOWN_CATALOG ? c.slice(0, MAX_SHOWN_CATALOG) : c));
  return ids.length > 2 ? { catalogs: shown, moreCatalogs: ids.length - 2 } : { catalogs: shown };
}

/** The characters an answer of `app_document` with `head` and `holds` takes besides its part's text, as the JSON of its `structuredContent`. */
export function restChars(head: Record<string, unknown>, holds: Record<string, unknown>): number {
  return JSON.stringify({ oadApp: 1, ...head, text: '', more: false, ...holds }).length - JSON.stringify('').length;
}

/** `text` cut to `n` characters, never between the two halves of a character, with an ellipsis when anything was cut. */
function cutTo(text: string, n: number): string {
  const chars = [...text];
  return chars.length <= n ? text : `${chars.slice(0, n).join('')}…`;
}

/**
 * What a saved file holds (`holds`), as an answer of `app_document` with
 * `head` gives it, so that the answer takes at most `DOCUMENT_PART_REST`
 * characters as JSON besides its part's text: as it is when it fits;
 * otherwise with `notCarried` shortened first, to as much of it as fits,
 * with an ellipsis; and only when one character of it does not fit either,
 * with the catalogs' `id`s shortened too, each to the same length.
 * Characters JSON escapes (quotes, backslashes) take more room than they
 * hold, so a reason or an `id` full of them is what can need it.
 */
export function withinRest<T extends Record<string, unknown>>(head: Record<string, unknown>, holds: T): T {
  const fits = (h: T): boolean => restChars(head, h) <= DOCUMENT_PART_REST;
  if (fits(holds)) return holds;
  // The most characters `at` may keep, from 1 to `count`, found by halving: the room taken grows with the characters kept.
  const longest = (count: number, at: (n: number) => T): T | undefined => {
    if (!fits(at(1))) return undefined;
    let lo = 1;
    let hi = Math.max(1, count);
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (fits(at(mid))) lo = mid;
      else hi = mid - 1;
    }
    return at(lo);
  };
  const reason = holds['notCarried'];
  const withReason = (n: number): T => (typeof reason === 'string' ? { ...holds, notCarried: cutTo(reason, n) } : holds);
  if (typeof reason === 'string') {
    const fitted = longest([...reason].length, withReason);
    if (fitted !== undefined) return fitted;
  }
  const shorter = withReason(1);
  const catalogs = holds['catalogs'];
  if (!Array.isArray(catalogs)) return shorter;
  const ids = catalogs.filter((c): c is string => typeof c === 'string');
  const withIds = (n: number): T => ({ ...shorter, catalogs: ids.map((c) => cutTo(c, n)) });
  return longest(Math.max(1, ...ids.map((c) => [...c].length)), withIds) ?? withIds(1);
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
