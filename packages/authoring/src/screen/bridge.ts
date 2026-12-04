/**
 * The screen's side of its conversation with the host: JSON-RPC 2.0 over
 * `postMessage` with the parent window, as the MCP Apps extension
 * (`io.modelcontextprotocol/ui`) describes it. Written by hand, with no
 * dependency.
 *
 * The definition and the data the page shows were written by a model that
 * may have been misled, so what the page may send is a closed list, and
 * `send` is the one function that posts anything. Each rule below is checked
 * there, whoever asks:
 *
 * 1. The page posts only to the window that drew it, and only the requests
 *    `ui/initialize`, `ui/request-display-mode`, `ui/open-link`,
 *    `ui/download-file` and `tools/call`, the notifications
 *    `ui/notifications/initialized` and `ui/notifications/size-changed`, and
 *    answers to requests of the host that it still owes. It never sends
 *    `ui/message`, `ui/update-model-context`, `sampling/createMessage`,
 *    `resources/read`, `tools/list`, or anything else.
 * 2. `ui/initialize` goes out once, first; `ui/notifications/initialized`
 *    once, after its answer; nothing else goes out before that answer.
 * 3. `ui/open-link` names only an address that the data of the page's tool
 *    result held or that an answer of `app_open_in_browser` gave, written as
 *    plain `http` on `127.0.0.1` with a port and no credentials, and only
 *    when the host said it opens links.
 * 4. `tools/call` names only `app_view`, `app_answer`, `app_file`,
 *    `app_open_in_browser` or `app_document`, only when the host said it passes tool calls,
 *    the page's tool result gave a handle and the page's own document gave
 *    it its key, and its arguments are the handle of that result, the key
 *    as `key`, and the members the tool takes, each of its type and within
 *    its bounds, and nothing more. The key goes out in no other place: a
 *    message that holds its text anywhere else is not sent.
 * 5. `app_view` sets `start` only on the page's first call of it, and on a
 *    call made within `ANSWER_WINDOW_MS` of a press of the person's own (a
 *    trusted event) on one of the page's buttons, one call per press. It
 *    sets `from` only on the first call, and `can` only on the first call,
 *    as exactly the names of `HOST_ABILITIES` that the host declared. The
 *    person's `languages`, `timeZone` and chosen `language` it may say on
 *    any call, each of its shape and within its bounds.
 * 6. `app_answer` answers only a request that an answer of `app_view`
 *    listed and that is still waiting, one answer per press: a permission
 *    request only within `ANSWER_WINDOW_MS` of a trusted press on its sheet
 *    made at least `ANSWER_DELAY_MS` after the sheet was shown; a step of
 *    the person's only with `{ done: false }`, the answer of someone who did
 *    not take it, and only within `ANSWER_WINDOW_MS` of a trusted press on
 *    the page's own button for that step (`allowStep`). The page answers
 *    nothing by itself.
 * 7. `ui/download-file` goes out only when the host said it saves files,
 *    within `DOWNLOAD_WINDOW_MS` of a press of the person's own (a trusted
 *    event) on the page's Download button, one request per press, with
 *    exactly one embedded text resource: its text is a document the bridge
 *    holds itself, either the definition of the page's own tool result
 *    (when the page cannot call the tools) or the definition file it
 *    assembled from `app_document` for its own handle and found to match
 *    the digest the tool gave, with the picture of each of its assets put
 *    in as `app_file` gave it by digest and the bridge checked it (see
 *    carried.ts); its address is `file:///` and the name that
 *    came with that document, which must match `DOCUMENT_NAME`; and its
 *    media type is `application/json`. No caller passes the text or the
 *    name: `download` reads them from the bridge's own state, and the rule
 *    compares the message with that state.
 * 8. Nothing the page shows, and nothing in a tree or an answer it was
 *    given, can add to this list: the rules read only the bridge's own
 *    state.
 */

import { FLOOR_ASSET_BYTES, carriedCopies, copyKind, joinAssets } from '@openappdefinition/core';
import { catalogsUsed } from '@openappdefinition/web';
import { DIGEST, MAX_PART_NAME, MAX_PART_PATH, createCarried } from './carried.ts';
import type { CarriedPictures } from './carried.ts';

/** The version of the extension's protocol this page speaks. */
export const PROTOCOL_VERSION = '2026-01-26';

/** The tools the page may call. */
export const PAGE_TOOLS: readonly string[] = ['app_view', 'app_answer', 'app_file', 'app_open_in_browser', 'app_document'];

/** What the page may tell the tools the host declared it can do, in this order (see `app_view`'s `can`). */
export const HOST_ABILITIES: readonly string[] = ['open-links', 'tool-calls', 'download-file', 'message', 'model-context', 'display-inline', 'display-fullscreen', 'display-pip'];

/** The name a saved definition file is given: a draft's name, then `.oad.json`. */
export const DOCUMENT_NAME = /^[a-z0-9-]{1,64}\.oad\.json$/;
/** The most languages of the person `app_view` says, a language tag as it may say one, and a time zone. */
export const MAX_VIEW_LANGUAGES = 8;
export const VIEW_TAG = /^[A-Za-z0-9-]{1,35}$/;
export const VIEW_ZONE = /^[A-Za-z0-9_+-]+(?:\/[A-Za-z0-9_+-]+){0,2}$/;
/** The largest document the page saves, in characters, before its pictures are put in: room for the app and as much again for the copies of the apps it includes. */
export const MAX_DOCUMENT_CHARS = 2 * 2 * 1024 * 1024;
/** Most parts of a document the page asks `app_document` for. */
export const MAX_DOCUMENT_PARTS = 1024;
/** How long after the person's press on Download the request to save may go out: it covers reading the document's parts. */
export const DOWNLOAD_WINDOW_MS = 60_000;
/** How long the page waits for the host to save a file (the host may ask the person first). */
export const DOWNLOAD_WAIT_MS = 120_000;

/** Where a tool result carries the handle of the app it shows, in its `_meta`. */
export const HANDLE_KEY = 'org.openappdefinition/handle';
/** Longest handle the page accepts. */
export const MAX_HANDLE = 512;
/** The name of the element of the page's document that carries the page's key. */
export const PAGE_KEY_NAME = 'oad-page-key';
/** What a page key is: 43 characters of base64url. */
export const PAGE_KEY = /^[A-Za-z0-9_-]{43}$/;
/** Longest session message the page sends in one `app_view` call. */
export const MAX_VIEW_MESSAGE = 65_536;
/** Longest file reference the page asks `app_file` for. */
export const MAX_URI = 2048;
/** Longest answer, written as JSON, the page sends with `app_answer`. */
export const MAX_ANSWER_CHARS = 65_536;
/** Longest request id the page answers. */
export const MAX_REQUEST_ID = 128;
/** Most requests of the tools the page keeps track of at once. */
export const MAX_REQUESTS = 64;
/** How long a permission sheet must have been shown before a press on it counts. */
export const ANSWER_DELAY_MS = 500;
/** How long after the person's press on a sheet its answer may go out. */
export const ANSWER_WINDOW_MS = 2000;

/** A name of an app as the drafts folder writes it: 1 to 64 lower-case letters, digits and hyphens. */
export const APP_NAME = /^[a-z0-9-]{1,64}$/;

/** Requests the page may send. */
export const PAGE_REQUESTS: readonly string[] = ['ui/initialize', 'ui/request-display-mode', 'ui/open-link', 'ui/download-file', 'tools/call'];

/** Notifications the page may send. */
export const PAGE_NOTIFICATIONS: readonly string[] = ['ui/notifications/initialized', 'ui/notifications/size-changed'];

/** How long the page waits for the host to answer `ui/initialize`. */
export const HOST_WAIT_MS = 3000;
/** How long the page waits for the answer to a display mode request. */
export const DISPLAY_MODE_WAIT_MS = 10_000;
/** How long the page waits for the host to open a link (the host may ask the person first). */
export const OPEN_LINK_WAIT_MS = 120_000;
/** How long the page waits for the answer of a tool call by default. Hosts cut such a call off after 60 seconds. */
export const TOOL_CALL_WAIT_MS = 65_000;
/** Most requests of the page waiting for an answer at once. */
export const MAX_PENDING = 8;
/** The longest an `app_view` without a message may ask the tools to hold its answer, in milliseconds. */
export const MAX_VIEW_WAIT_MS = 5000;
/** Most requests of the host the page owes an answer at once. */
export const MAX_OWED = 16;
/** Longest address the page opens or shows. */
export const MAX_ADDRESS = 2048;

/** The page's clock: a value, so that tests drive time themselves. */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export type DisplayMode = 'inline' | 'fullscreen';

/** What the page uses of the host's capabilities. */
export interface HostCapabilities {
  openLinks: boolean;
  serverTools: boolean;
  /** The host saves a file the page hands it (`ui/download-file`). */
  downloadFile: boolean;
  /** The host takes a message for the chat (`ui/message`); the page never sends one. */
  message: boolean;
  /** The host takes an update of the model's context (`ui/update-model-context`); the page never sends one. */
  updateModelContext: boolean;
}

/** What the page keeps of the host's context: known members only, each checked. */
export interface HostContext {
  theme?: 'light' | 'dark';
  displayMode?: 'inline' | 'fullscreen' | 'pip';
  availableDisplayModes?: ('inline' | 'fullscreen' | 'pip')[];
  containerDimensions?: { width?: number; maxWidth?: number; height?: number; maxHeight?: number };
  locale?: string;
  timeZone?: string;
  safeAreaInsets?: { top: number; right: number; bottom: number; left: number };
}

/** What the page hears from the host. */
export interface BridgeHandlers {
  /** The host answered `ui/initialize`; the page told it it is ready. */
  ready(capabilities: HostCapabilities, context: HostContext): void;
  /** No host answered `ui/initialize` in time, or the answer could not be read. The bridge is closed. */
  noHost(): void;
  /** The first tool result of the page's life: the `CallToolResult`, unread. */
  toolResult(result: Record<string, unknown>): void;
  /** The tool call was cancelled before any result came. */
  toolCancelled(): void;
  /** The host's context changed; this is the whole context after the change. */
  contextChanged(context: HostContext): void;
  /** The host is about to remove the page. The answer goes out when this settles. */
  teardown(): Promise<void>;
}

/** Anything a message can be posted to. */
export interface MessageTarget {
  postMessage(message: unknown, targetOrigin: string): void;
}

export interface BridgeOptions {
  /** The page's window, where the host's messages arrive. */
  window: { addEventListener(type: 'message', fn: (event: MessageEvent) => void): void; removeEventListener(type: 'message', fn: (event: MessageEvent) => void): void };
  /** The window that drew the page, or null when the page is not in a frame. */
  parent: MessageTarget | null;
  clock: Clock;
  handlers: BridgeHandlers;
  /** The name and version the page gives the host. */
  appInfo?: { name: string; version: string };
  /** The page's key, as its document held it; without one of the right shape the page calls no tool. */
  key?: string;
}

export type BridgeState = 'starting' | 'ready' | 'no-host' | 'closed';

/** What the page passes to `app_view`, besides the handle and `from`. */
export interface ViewArgs {
  /** The revision of the newest tree the page holds, or -1. */
  since: number;
  /** One message of the view session protocol. */
  message?: string;
  /** Start the app when nothing runs it. */
  start?: true;
  /** Whole milliseconds the page measured for its previous call. */
  took?: number;
  /** Without a message: how long, in whole milliseconds, the tools may hold the answer until there is something new to show. */
  wait?: number;
  /** The person's languages, their locale first, at most `MAX_VIEW_LANGUAGES`: said when the page begins a session. */
  languages?: readonly string[];
  /** The person's time zone: said when the page begins a session. */
  timeZone?: string;
  /** The language the person chose for the app, or '' to follow their own languages again. */
  language?: string;
}

/** The answer to a request: its result, or that it failed or was not answered; `unsent` when it never left the page, because the rules above do not allow it or the host could not be reached. */
export type Answer = { ok: true; result: Record<string, unknown> } | { ok: false; unsent?: true };

export interface Bridge {
  readonly state: BridgeState;
  readonly capabilities: HostCapabilities;
  readonly context: HostContext;
  /**
   * The one function that posts a message to the host. It returns false, and
   * posts nothing, for anything outside the page's fixed list.
   */
  send(message: unknown): boolean;
  /** Asks the host for another display mode; gives the mode the host set. */
  requestDisplayMode(mode: DisplayMode): Promise<DisplayMode | undefined>;
  /** Asks the host to open a local address; true when the host says it did. */
  openLink(url: string): Promise<boolean>;
  /** The handle the page's tool result gave, once it came; never shown and never sent but in the page's own tool calls. */
  readonly handle: string | undefined;
  /** Where the handle was found: the result's `_meta`, or its `structuredContent`. */
  readonly handleFrom: 'meta' | 'content' | undefined;
  /** Whether the page can call the tools: the host passes tool calls, the result gave a handle and the document gave a key. */
  readonly canCall: boolean;
  /**
   * Calls `app_view` with the handle. `from` is added on the first call; `start` is sent only where rule 5 allows it,
   * and a call that asks for it where it is not allowed is not sent at all. The answer's requests are noted for rule 6.
   */
  view(args: ViewArgs, waitMs?: number): Promise<Answer>;
  /** Calls `app_answer`, which goes out only where rule 6 allows it. */
  answerRequest(id: string, answer: Record<string, unknown>): Promise<Answer>;
  /** Calls `app_file` for one file reference. */
  file(uri: string): Promise<Answer>;
  /** The pictures the app carries, read in parts through `app_file` with the page's handle and kept by digest. */
  readonly carried: CarriedPictures;
  /** How many pictures the last document saved lacks, since they could not be had; 0 before any. */
  readonly missingPictures: number;
  /** What the last document saved holds besides the app: how many apps it includes it carries, and why it carries none when the tools could not write them in. */
  readonly savedHolds: SavedHolds;
  /** Calls `app_open_in_browser`; the address it answers with may then be opened. */
  openInBrowser(): Promise<{ ok: false } | { ok: true; address: string | undefined; result: Record<string, unknown> }>;
  /** Lets the next `app_view` call start the app, when `event` is a press of the person's own. */
  allowStart(event: { isTrusted?: unknown } | undefined): boolean;
  /** Notes that the sheet for a permission request is shown from now. */
  sheetShown(id: string): void;
  /** Lets the answer to a permission request go out, when `event` is a press of the person's own on its sheet, made late enough. */
  allowAnswer(id: string, event: { isTrusted?: unknown } | undefined): boolean;
  /** Lets the answer `{ done: false }` to a step of the person's go out, when `event` is a press of the person's own on the page's button for that step. */
  allowStep(id: string, event: { isTrusted?: unknown } | undefined): boolean;
  /**
   * Whether the page can save the app's definition: the host said it saves
   * files, and the page can call the tools (and work out a digest), or its
   * tool result held the whole definition of a draft.
   */
  readonly canDownload: boolean;
  /** Lets one request to save the document go out, when `event` is a press of the person's own on the Download button. */
  allowDownload(event: { isTrusted?: unknown } | undefined): boolean;
  /**
   * Saves the app's definition through the host, after `allowDownload`: the
   * file as `app_document` gives it, read in parts and checked against its
   * digest, or, when the page cannot call the tools, the definition its
   * tool result held. True when the host said it saved it. `gathered` is
   * called once the document is put together, before the host is asked.
   */
  download(gathered?: () => void): Promise<boolean>;
  /** Tells the host the page's height. */
  sizeChanged(height: number): boolean;
  /** Stops listening and sending. */
  close(): void;
}

type Plain = Record<string, unknown>;

function isPlain(v: unknown): v is Plain {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v) as unknown;
  return proto === Object.prototype || proto === null;
}

function hasOwn(o: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(o, key);
}

function validId(id: unknown): id is string | number {
  return (typeof id === 'string' && id.length <= 128) || (typeof id === 'number' && Number.isSafeInteger(id));
}

function validMethod(m: unknown): m is string {
  return typeof m === 'string' && m.length > 0 && m.length <= 128;
}

/**
 * The address as `URL` writes it when it is plain `http` on `127.0.0.1`,
 * `localhost` or `[::1]`, with a port and no credentials; otherwise undefined.
 */
export function localAddress(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ADDRESS) return undefined;
  // The URL parser drops tabs, newlines and outer spaces silently: an address holding any is refused instead.
  if (/[\u0000- \u007f-\u009f]/u.test(value)) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:') return undefined;
  if (url.username !== '' || url.password !== '') return undefined;
  if (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost' && url.hostname !== '[::1]') return undefined;
  if (url.port === '') return undefined;
  if (url.href.length > MAX_ADDRESS) return undefined;
  return url.href;
}

/** The address as `localAddress` gives it, when its host is `127.0.0.1`: the only addresses the page asks the host to open. */
export function loopbackAddress(value: unknown): string | undefined {
  const a = localAddress(value);
  return a !== undefined && new URL(a).hostname === '127.0.0.1' ? a : undefined;
}

function validHandle(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_HANDLE;
}

/** The first address in `text` that passes `pick` (by default `localAddress`). */
export function addressInText(text: unknown, pick: (value: unknown) => string | undefined = localAddress): string | undefined {
  if (typeof text !== 'string') return undefined;
  const pattern = /http:\/\/[^\s<>"'`]+/giu;
  let tries = 0;
  for (const m of text.slice(0, 20_000).matchAll(pattern)) {
    if (++tries > 50) break;
    const candidate = m[0].replace(/[.,;:!?)\]}]+$/u, '');
    const ok = pick(candidate);
    if (ok !== undefined) return ok;
  }
  return undefined;
}

/**
 * The address in the answer of `app_open_in_browser`: its
 * `structuredContent.address` when that passes `pick` (by default
 * `localAddress`), failing that the first address in its text that does.
 * Undefined for an error result or one with no such address.
 */
export function addressFromToolResult(result: unknown, pick: (value: unknown) => string | undefined = localAddress): string | undefined {
  if (!isPlain(result) || result['isError'] === true) return undefined;
  const structured = result['structuredContent'];
  if (isPlain(structured)) {
    const a = pick(structured['address']);
    if (a !== undefined) return a;
  }
  const content = result['content'];
  if (!Array.isArray(content)) return undefined;
  for (const block of content.slice(0, 20)) {
    if (isPlain(block) && block['type'] === 'text') {
      const a = addressInText(block['text'], pick);
      if (a !== undefined) return a;
    }
  }
  return undefined;
}

function finite(v: unknown, min = 0, max = 100_000): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}

const MODES = ['inline', 'fullscreen', 'pip'] as const;
type AnyMode = (typeof MODES)[number];
function isMode(v: unknown): v is AnyMode {
  return typeof v === 'string' && (MODES as readonly string[]).includes(v);
}

/** The known members of a host context, each checked; anything else is dropped. */
export function readContext(raw: unknown): HostContext {
  const out: HostContext = {};
  if (!isPlain(raw)) return out;
  if (raw['theme'] === 'light' || raw['theme'] === 'dark') out.theme = raw['theme'];
  if (isMode(raw['displayMode'])) out.displayMode = raw['displayMode'];
  const modes = raw['availableDisplayModes'];
  if (Array.isArray(modes) && modes.length <= 8) out.availableDisplayModes = [...new Set(modes.filter(isMode))];
  const dims = raw['containerDimensions'];
  if (isPlain(dims)) {
    const d: NonNullable<HostContext['containerDimensions']> = {};
    for (const k of ['width', 'maxWidth', 'height', 'maxHeight'] as const) if (finite(dims[k])) d[k] = dims[k];
    out.containerDimensions = d;
  }
  if (typeof raw['locale'] === 'string' && /^[A-Za-z0-9-]{1,64}$/u.test(raw['locale'])) out.locale = raw['locale'];
  if (typeof raw['timeZone'] === 'string' && /^[A-Za-z0-9_+\-/]{1,64}$/u.test(raw['timeZone'])) out.timeZone = raw['timeZone'];
  const insets = raw['safeAreaInsets'];
  if (isPlain(insets) && finite(insets['top'], 0, 500) && finite(insets['right'], 0, 500) && finite(insets['bottom'], 0, 500) && finite(insets['left'], 0, 500)) {
    out.safeAreaInsets = { top: insets['top'], right: insets['right'], bottom: insets['bottom'], left: insets['left'] };
  }
  return out;
}

function readCapabilities(raw: unknown): HostCapabilities {
  const caps = isPlain(raw) ? raw : {};
  return { openLinks: isPlain(caps['openLinks']), serverTools: isPlain(caps['serverTools']), downloadFile: isPlain(caps['downloadFile']), message: isPlain(caps['message']), updateModelContext: isPlain(caps['updateModelContext']) };
}

/** The names of `HOST_ABILITIES` the host declared, in that list's order. */
export function declaredAbilities(caps: HostCapabilities, context: HostContext): string[] {
  const modes = context.availableDisplayModes ?? [];
  const has: Record<string, boolean> = {
    'open-links': caps.openLinks,
    'tool-calls': caps.serverTools,
    'download-file': caps.downloadFile,
    message: caps.message,
    'model-context': caps.updateModelContext,
    'display-inline': modes.includes('inline'),
    'display-fullscreen': modes.includes('fullscreen'),
    'display-pip': modes.includes('pip'),
  };
  return HOST_ABILITIES.filter((a) => has[a] === true);
}

/** The SHA-256 of a text's UTF-8 bytes, in hex; undefined where the page cannot work it out. */
async function sha256Hex(text: string): Promise<string | undefined> {
  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  if (subtle === undefined || typeof subtle.digest !== 'function') return undefined;
  try {
    const bytes = new Uint8Array(await subtle.digest('SHA-256', new TextEncoder().encode(text)));
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return undefined;
  }
}

function canDigest(): boolean {
  const subtle = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto?.subtle;
  return subtle !== undefined && typeof subtle.digest === 'function';
}

/** A document the page may hand the host to save: the name it is saved under, and its text. */
interface SavedDocument {
  name: string;
  text: string;
  /** How many apps the file carries in `included`. */
  included?: number;
  /** How many design systems the file carries in `included`, as the tools counted them. */
  designs?: number;
  /** The catalogs the file needs at hand, as the tools named them: the first two, then a stand-in for each of the others. */
  catalogs?: string[];
  /** Why the file does not carry the apps the app includes, as the tools said it. */
  notCarried?: string;
  /** For a definition a result held whose app names a design system other than the format's own: whether the tools said the app as it runs finds it. */
  designFound?: boolean;
}

/** What a saved file holds besides the app, for the line after Download. */
export interface SavedHolds {
  /** How many apps it includes the file carries. */
  included: number;
  /** How many design systems the file carries. */
  designs?: number;
  /** The catalogs, other than the format's own, that the app or a copy the file carries uses: no file carries a catalog, so each must be at hand where it opens. */
  catalogs?: string[];
  /** Why it carries none of them, when the tools could not write them in. */
  notCarried?: string;
  /**
   * True when the page saved the definition its result held, without the tools, and that definition names an app it
   * includes that no copy in the file answers: this chat could not hand the page those apps, so the file will not open alone.
   */
  notHanded?: true;
  /**
   * True when the page saved the definition its result held, without the tools, and the app names a design system of its
   * own (`uses.design`, not one of the format's own) that no copy in the file answers, and the result did not say that
   * the tools find it nowhere: the file opens in the default look, and the Download of the app's page in the browser can put it in.
   */
  designNotHeld?: true;
  /**
   * Set in the place of `designNotHeld` when the result said that the tools find that design system nowhere: no
   * Download can put it in the file. The design system's id, as the line shows it, or empty when it is not shown.
   */
  designNotFound?: string;
}

/** The longest id of a design system the line after Download shows. */
export const MAX_SHOWN_DESIGN = 120;

/**
 * The id of the design system a definition's text names under the app's own `uses.design`, other than the format's
 * own, when no copy in the text answers it, by the lookup core does among the copies of a file; undefined when it
 * names none, one of the format's own, or one a copy answers.
 */
export function designUncarried(text: string): string | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return undefined;
  }
  if (!isPlain(value)) return undefined;
  const uses = value['uses'];
  const ref = isPlain(uses) ? uses['design'] : undefined;
  if (!isPlain(ref) || typeof ref['id'] !== 'string' || typeof ref['version'] !== 'string' || ref['id'].startsWith('org.openappdefinition.')) return undefined;
  try {
    return carriedCopies(value).design(ref['id'], ref['version']) === undefined ? ref['id'] : undefined;
  } catch {
    return ref['id'];
  }
}

/**
 * An id as the line after Download shows it: only one made of letters, digits, dots, hyphens and underscores, of at
 * most `MAX_SHOWN_DESIGN` characters, so that no id can read as words of the page; empty for any other.
 */
export function shownDesignId(id: string): string {
  return id.length <= MAX_SHOWN_DESIGN && /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(id) ? id : '';
}

/**
 * Whether a definition's text names, under the app's own `uses.design`, a design system other than the format's own
 * that no copy in the text answers, by the lookup core does among the copies of a file.
 */
export function namesDesignUncarried(text: string): boolean {
  return designUncarried(text) !== undefined;
}

/**
 * Whether a definition's text names an app it includes, under `uses.definitions` of the app or of a copy the text
 * carries, that no copy in the text answers, by the lookup core does among the copies of a file. The format's own
 * documents are never carried and are not counted.
 */
export function namesUncarried(text: string): boolean {
  let value: unknown;
  try {
    value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return false;
  }
  if (!isPlain(value)) return false;
  const scope = carriedCopies(value);
  const documents: unknown[] = [value, ...scope.copies.filter((c) => c.kind === 'definition').map((c) => c.document)];
  for (const doc of documents) {
    const uses = isPlain(doc) ? doc['uses'] : undefined;
    const defs = isPlain(uses) ? uses['definitions'] : undefined;
    if (!isPlain(defs)) continue;
    for (const ref of Object.values(defs)) {
      if (!isPlain(ref) || typeof ref['id'] !== 'string' || typeof ref['version'] !== 'string' || ref['id'].startsWith('org.openappdefinition.')) continue;
      let answered = false;
      try {
        answered = scope.definition(ref['id'], ref['version']) !== undefined;
      } catch {
        answered = false;
      }
      if (!answered) return true;
    }
  }
  return false;
}

/**
 * What a definition's text holds besides the app, for a file the page wrote
 * without the tools' count: how many copies of apps and of design systems it
 * carries, and the catalogs other than the format's own that the app or a
 * copy uses (`catalogsUsed`). Nothing for a text that is not a definition.
 */
export function holdsOfText(text: string): { included: number; designs: number; catalogs: string[] } {
  let value: unknown;
  try {
    value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return { included: 0, designs: 0, catalogs: [] };
  }
  const entries = isPlain(value) && Array.isArray(value['included']) ? (value['included'] as unknown[]) : [];
  return {
    included: entries.filter((c) => copyKind(c) === 'definition').length,
    designs: entries.filter((c) => copyKind(c) === 'design').length,
    catalogs: catalogsUsed(value),
  };
}

/**
 * What the line after Download says of the design system of a definition the page saved from its result: nothing
 * when the file carries it or the app names none of its own; that the tools find it nowhere when the result said so;
 * otherwise that the file does not hold it.
 */
function designHolds(doc: SavedDocument): { designNotHeld?: true; designNotFound?: string } {
  const id = designUncarried(doc.text);
  if (id === undefined) return {};
  return doc.designFound === false ? { designNotFound: shownDesignId(id) } : { designNotHeld: true };
}

/** The longest reason the page takes for a file that does not carry the apps it includes. */
export const MAX_NOT_CARRIED = 400;
/** The longest catalog `id` the page takes from the tools: they cut a longer one, and the line shows fewer characters still. */
const MAX_CATALOG_ID = 160;
/** The most catalogs the page counts in a file. */
const MAX_CATALOG_COUNT = 1024;
/** The most apps a file may carry, as the page takes the count. */
const MAX_CARRIED_COUNT = 1024;

interface Pending {
  method: string;
  timer: unknown;
  done(answer: Answer): void;
}

/**
 * The catalogs an answer of `app_document` names, as the page takes them: at
 * most the first two `id`s, each a string of at most `MAX_CATALOG_ID`
 * characters, then a stand-in for each of the `more` others, which the line
 * counts and never shows. Anything else is taken as no catalog.
 */
export function catalogsOfAnswer(shown: unknown, more: unknown): string[] {
  if (!Array.isArray(shown) || shown.length === 0 || shown.length > 2 || !shown.every((c) => typeof c === 'string' && c.length > 0 && c.length <= MAX_CATALOG_ID)) return [];
  const others = typeof more === 'number' && Number.isSafeInteger(more) && more > 0 && more <= MAX_CATALOG_COUNT && shown.length === 2 ? more : 0;
  return [...(shown as string[]), ...Array.from({ length: others }, () => '…')];
}

/** Starts the conversation with the host: sends `ui/initialize` at once. */
export function createBridge(options: BridgeOptions): Bridge {
  const { window: win, parent, clock, handlers } = options;
  /** The page's key: never shown, and never sent but as `key` in the page's own tool calls. */
  const key = typeof options.key === 'string' && PAGE_KEY.test(options.key) ? options.key : undefined;
  const appInfo = options.appInfo ?? { name: 'oad-screen', version: '0.2.0' };
  let state: BridgeState = 'starting';
  let capabilities: HostCapabilities = { openLinks: false, serverTools: false, downloadFile: false, message: false, updateModelContext: false };
  let context: HostContext = {};
  let nextId = 1;
  let initializeSent = false;
  let initializedSent = false;
  let resultSeen = false;
  let tearingDown = false;
  const pending = new Map<number, Pending>();
  const owed = new Set<string | number>();
  const teardownIds: (string | number)[] = [];
  let handle: string | undefined;
  let handleFrom: 'meta' | 'content' | undefined;
  /** Addresses the page may ask the host to open (rule 3). */
  const addresses = new Set<string>();
  let viewsSent = 0;
  /** When the person's last press that may start the app was made, until a call used it. */
  let startPressedAt: number | undefined;
  /** Requests of the tools still waiting, by id (rule 6). */
  const requests = new Map<string, { kind: 'approve' | 'interaction'; shownAt?: number; pressedAt?: number }>();
  /** The definition the page's own tool result held, written out once as it came, when it was a whole one of a draft (rule 7). */
  let resultDocument: SavedDocument | undefined;
  /** The document `download` is handing the host now: the only text and name a `ui/download-file` may carry (rule 7). */
  let saving: SavedDocument | undefined;
  /** When the person last pressed Download, until a request to save used it (rule 7). */
  let downloadPressedAt: number | undefined;
  let downloading = false;
  let missingPictures = 0;
  let savedHolds: SavedHolds = { included: 0 };
  /** The pictures the app carries, asked for with the page's own handle and key. */
  const carried = createCarried(
    (args) => (handle === undefined || key === undefined ? Promise.resolve({ ok: false, unsent: true }) : request('tools/call', { name: 'app_file', arguments: { handle, key, ...args } }, TOOL_CALL_WAIT_MS)),
    (ms) => new Promise((r) => clock.setTimeout(r, ms)),
  );

  // Every rule of what may leave the page is here, and only here.
  function allowed(message: unknown): boolean {
    if (state === 'closed' || state === 'no-host' || parent === null) return false;
    if (!isPlain(message) || message['jsonrpc'] !== '2.0') return false;
    const keys = Object.keys(message);
    if (!hasOwn(message, 'method')) {
      // An answer: only to a request of the host that is still owed, with a result or an error.
      const id = message['id'];
      if (!validId(id) || !owed.has(id)) return false;
      const hasResult = hasOwn(message, 'result');
      const hasError = hasOwn(message, 'error');
      if (hasResult === hasError) return false;
      if (hasResult && !isPlain(message['result'])) return false;
      if (hasError) {
        const e = message['error'];
        if (!isPlain(e) || typeof e['code'] !== 'number' || typeof e['message'] !== 'string') return false;
      }
      return keys.every((k) => k === 'jsonrpc' || k === 'id' || k === 'result' || k === 'error');
    }
    const method = message['method'];
    const params = message['params'];
    if (typeof method !== 'string') return false;
    if (!keys.every((k) => k === 'jsonrpc' || k === 'id' || k === 'method' || k === 'params')) return false;
    if (params !== undefined && !isPlain(params)) return false;
    const isRequest = hasOwn(message, 'id');
    if (isRequest) {
      if (!PAGE_REQUESTS.includes(method)) return false;
      if (typeof message['id'] !== 'number' || !pending.has(message['id'])) return false;
    } else if (!PAGE_NOTIFICATIONS.includes(method)) return false;
    const p = params ?? {};
    switch (method) {
      case 'ui/initialize':
        return !initializeSent && state === 'starting';
      case 'ui/notifications/initialized':
        return !initializedSent && state === 'ready';
      case 'ui/notifications/size-changed':
        return state === 'ready' && Object.keys(p).every((k) => k === 'height' || k === 'width') && finite(p['height'], 0, 1_000_000) && (p['width'] === undefined || finite(p['width'], 0, 1_000_000));
      case 'ui/request-display-mode':
        return state === 'ready' && Object.keys(p).length === 1 && (p['mode'] === 'inline' || p['mode'] === 'fullscreen');
      case 'ui/open-link':
        return state === 'ready' && capabilities.openLinks && Object.keys(p).length === 1 && typeof p['url'] === 'string' && addresses.has(p['url']) && loopbackAddress(p['url']) === p['url'];
      case 'ui/download-file':
        return state === 'ready' && downloadAllowed(p);
      case 'tools/call': {
        if (state !== 'ready' || !capabilities.serverTools || handle === undefined || key === undefined) return false;
        if (Object.keys(p).length !== 2 || typeof p['name'] !== 'string' || !PAGE_TOOLS.includes(p['name'])) return false;
        const args = p['arguments'];
        if (!isPlain(args) || args['handle'] !== handle || args['key'] !== key) return false;
        return argumentsAllowed(p['name'], args);
      }
      default:
        return false;
    }
  }

  /** Rule 7: one embedded text resource that is exactly the document the bridge is saving, within the window of the person's press. */
  function downloadAllowed(p: Plain): boolean {
    if (!capabilities.downloadFile || saving === undefined || !DOCUMENT_NAME.test(saving.name)) return false;
    if (downloadPressedAt === undefined || clock.now() - downloadPressedAt > DOWNLOAD_WINDOW_MS) return false;
    if (Object.keys(p).length !== 1 || !Array.isArray(p['contents']) || p['contents'].length !== 1) return false;
    const item = p['contents'][0] as unknown;
    if (!isPlain(item) || Object.keys(item).length !== 2 || item['type'] !== 'resource') return false;
    const r = item['resource'];
    if (!isPlain(r) || Object.keys(r).length !== 3) return false;
    return r['uri'] === `file:///${saving.name}` && r['mimeType'] === 'application/json' && typeof r['text'] === 'string' && r['text'] === saving.text;
  }

  /** Rules 4 to 6 for the arguments of one tool, the handle and the key already checked. */
  function argumentsAllowed(tool: string, args: Plain): boolean {
    const keys = Object.keys(args);
    const only = (allowedKeys: readonly string[]): boolean => keys.every((k) => allowedKeys.includes(k));
    switch (tool) {
      case 'app_view': {
        if (!only(['handle', 'key', 'since', 'message', 'start', 'from', 'took', 'can', 'wait', 'languages', 'timeZone', 'language'])) return false;
        const languages = args['languages'];
        if (hasOwn(args, 'languages') && (!Array.isArray(languages) || languages.length === 0 || languages.length > MAX_VIEW_LANGUAGES || !languages.every((l) => typeof l === 'string' && VIEW_TAG.test(l)))) return false;
        if (hasOwn(args, 'timeZone') && (typeof args['timeZone'] !== 'string' || args['timeZone'].length > 64 || !VIEW_ZONE.test(args['timeZone']))) return false;
        if (hasOwn(args, 'language') && (typeof args['language'] !== 'string' || (args['language'] !== '' && !VIEW_TAG.test(args['language'])))) return false;
        if (hasOwn(args, 'can') && (viewsSent > 0 || !sameList(args['can'], declaredAbilities(capabilities, context)))) return false;
        const since = args['since'];
        if (typeof since !== 'number' || !Number.isSafeInteger(since) || since < -1) return false;
        if (hasOwn(args, 'message') && (typeof args['message'] !== 'string' || args['message'].length === 0 || args['message'].length > MAX_VIEW_MESSAGE)) return false;
        if (hasOwn(args, 'start') && (args['start'] !== true || (viewsSent > 0 && (startPressedAt === undefined || clock.now() - startPressedAt > ANSWER_WINDOW_MS)))) return false;
        if (hasOwn(args, 'from') && (viewsSent > 0 || args['from'] !== handleFrom)) return false;
        if (hasOwn(args, 'took') && (typeof args['took'] !== 'number' || !Number.isSafeInteger(args['took']) || args['took'] < 0 || args['took'] > 600_000)) return false;
        if (hasOwn(args, 'wait') && (typeof args['wait'] !== 'number' || !Number.isSafeInteger(args['wait']) || args['wait'] < 0 || args['wait'] > MAX_VIEW_WAIT_MS || hasOwn(args, 'message'))) return false;
        return true;
      }
      case 'app_answer': {
        if (keys.length !== 4 || !only(['handle', 'key', 'id', 'answer'])) return false;
        const id = args['id'];
        const answer = args['answer'];
        if (typeof id !== 'string' || !isPlain(answer)) return false;
        const r = requests.get(id);
        if (r === undefined) return false;
        if (r.pressedAt === undefined || clock.now() - r.pressedAt > ANSWER_WINDOW_MS) return false;
        if (r.kind === 'interaction') return Object.keys(answer).length === 1 && answer['done'] === false;
        let text: string;
        try {
          text = JSON.stringify(answer);
        } catch {
          return false;
        }
        return text.length <= MAX_ANSWER_CHARS;
      }
      case 'app_file': {
        if (!only(['handle', 'key', 'uri', 'part', 'digest', 'from'])) return false;
        const uri = args['uri'];
        const digest = args['digest'];
        // A picture is named by its uri or by its digest, never both.
        if (hasOwn(args, 'uri') === hasOwn(args, 'digest')) return false;
        if (hasOwn(args, 'uri') && (typeof uri !== 'string' || uri.length === 0 || uri.length > MAX_URI)) return false;
        if (hasOwn(args, 'digest') && (typeof digest !== 'string' || !DIGEST.test(digest))) return false;
        const carried = hasOwn(args, 'digest') || (typeof uri === 'string' && uri.startsWith('asset:'));
        const part = args['part'];
        if (hasOwn(args, 'part') && (hasOwn(args, 'digest') || !carried || !Array.isArray(part) || part.length > MAX_PART_PATH || !part.every((n) => typeof n === 'string' && n.length > 0 && n.length <= MAX_PART_NAME))) return false;
        const from = args['from'];
        if (hasOwn(args, 'from') && (!carried || typeof from !== 'number' || !Number.isSafeInteger(from) || from < 0 || from > FLOOR_ASSET_BYTES)) return false;
        return true;
      }
      case 'app_open_in_browser':
        return keys.length === 2;
      case 'app_document':
        return keys.length === 3 && only(['handle', 'key', 'from']) && typeof args['from'] === 'number' && Number.isSafeInteger(args['from']) && args['from'] >= 0 && args['from'] <= MAX_DOCUMENT_CHARS;
      default:
        return false;
    }
  }

  function sameList(a: unknown, b: readonly string[]): boolean {
    return Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i]);
  }

  /** What sending an allowed message uses up. */
  function spent(m: Plain): void {
    // One request to save per press.
    if (m['method'] === 'ui/download-file') downloadPressedAt = undefined;
    if (m['method'] !== 'tools/call') return;
    const p = m['params'] as Plain;
    const args = p['arguments'] as Plain;
    if (p['name'] === 'app_view') {
      if (args['start'] === true && viewsSent > 0) startPressedAt = undefined;
      viewsSent++;
    } else if (p['name'] === 'app_answer') {
      // One answer per press.
      const r = requests.get(args['id'] as string);
      if (r !== undefined) r.pressedAt = undefined;
    }
  }

  /** Whether the key's text is in the message only where rule 4 puts it: once, as the `key` of a tool call. */
  function keyOnlyAsKey(message: Plain): boolean {
    if (key === undefined) return true;
    let text: string;
    try {
      text = JSON.stringify(message);
    } catch {
      return false;
    }
    const times = text.split(key).length - 1;
    return times === (message['method'] === 'tools/call' ? 1 : 0);
  }

  function send(message: unknown): boolean {
    if (!allowed(message) || !keyOnlyAsKey(message as Plain)) return false;
    // The press is used before the request leaves, so that nothing sent meanwhile can use it again.
    if ((message as Plain)['method'] === 'ui/download-file') downloadPressedAt = undefined;
    try {
      parent!.postMessage(message, '*');
    } catch {
      return false;
    }
    const m = message as Plain;
    spent(m);
    if (m['method'] === 'ui/initialize') initializeSent = true;
    if (m['method'] === 'ui/notifications/initialized') initializedSent = true;
    if (!hasOwn(m, 'method')) owed.delete(m['id'] as string | number);
    return true;
  }

  function request(method: string, params: Plain, waitMs: number): Promise<Answer> {
    return new Promise((resolve) => {
      if (pending.size >= MAX_PENDING) {
        resolve({ ok: false });
        return;
      }
      const id = nextId++;
      const entry: Pending = {
        method,
        timer: undefined,
        done: (answer) => {
          if (!pending.has(id)) return;
          pending.delete(id);
          clock.clearTimeout(entry.timer);
          resolve(answer);
        },
      };
      pending.set(id, entry);
      entry.timer = clock.setTimeout(() => entry.done({ ok: false }), waitMs);
      if (!send({ jsonrpc: '2.0', id, method, params })) entry.done({ ok: false, unsent: true });
    });
  }

  function answer(id: string | number, result: Plain): void {
    send({ jsonrpc: '2.0', id, result });
  }

  function owe(id: string | number): boolean {
    if (owed.has(id) || owed.size >= MAX_OWED) return false;
    owed.add(id);
    return true;
  }

  function onResponse(msg: Plain): void {
    const id = msg['id'];
    if (typeof id !== 'number') return;
    const p = pending.get(id);
    if (p === undefined) return;
    if (hasOwn(msg, 'error')) p.done({ ok: false });
    else if (isPlain(msg['result'])) p.done({ ok: true, result: msg['result'] });
    else p.done({ ok: false });
  }

  function onRequest(id: string | number, method: string): void {
    if (state !== 'ready') return;
    if (!owe(id)) return;
    if (method === 'ping') {
      answer(id, {});
      return;
    }
    if (method === 'ui/resource-teardown') {
      teardownIds.push(id);
      if (tearingDown) return;
      tearingDown = true;
      let finished: Promise<void>;
      try {
        finished = Promise.resolve(handlers.teardown());
      } catch {
        finished = Promise.resolve();
      }
      void finished
        .catch(() => {})
        .then(() => {
          for (const t of teardownIds.splice(0)) answer(t, {});
          close();
        });
      return;
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
  }

  function onNotification(method: string, params: unknown): void {
    if (state !== 'ready' || tearingDown) return;
    switch (method) {
      case 'ui/notifications/tool-result':
        if (resultSeen || !isPlain(params)) return;
        resultSeen = true;
        takeHandle(params);
        handlers.toolResult(params);
        return;
      case 'ui/notifications/tool-cancelled':
        if (resultSeen) return;
        resultSeen = true;
        handlers.toolCancelled();
        return;
      case 'ui/notifications/host-context-changed': {
        if (!isPlain(params)) return;
        const change = readContext(params);
        if (Object.keys(change).length === 0) return;
        context = { ...context, ...change };
        handlers.contextChanged(context);
        return;
      }
      default:
        // Tool input, whole or partial, and anything unknown: the page draws only what the server answered.
        return;
    }
  }

  /** The handle and the address of the page's one tool result, each kept only when it is well formed. */
  function takeHandle(result: Plain): void {
    const meta = result['_meta'];
    const structured = result['structuredContent'];
    const fromMeta = isPlain(meta) ? meta[HANDLE_KEY] : undefined;
    const fromContent = isPlain(structured) ? structured['handle'] : undefined;
    if (validHandle(fromMeta)) {
      handle = fromMeta;
      handleFrom = 'meta';
    } else if (fromMeta === undefined && validHandle(fromContent)) {
      handle = fromContent;
      handleFrom = 'content';
    }
    if (isPlain(structured)) {
      const a = loopbackAddress(structured['address']);
      if (a !== undefined) addresses.add(a);
      resultDocument = documentOfResult(structured);
    }
  }

  /** The whole definition a result's data held for a draft, written out as JSON, within `MAX_DOCUMENT_CHARS`; undefined for a marker or anything else. */
  function documentOfResult(sc: Plain): SavedDocument | undefined {
    if (sc['oadScreen'] !== 1 || hasOwn(sc, 'omitted') || typeof sc['app'] !== 'string' || !APP_NAME.test(sc['app']) || !isPlain(sc['definition'])) return undefined;
    const name = `${sc['app']}.oad.json`;
    if (!DOCUMENT_NAME.test(name)) return undefined;
    let text: string;
    try {
      text = `${JSON.stringify(sc['definition'], null, 2)}\n`;
    } catch {
      return undefined;
    }
    if (text.length > MAX_DOCUMENT_CHARS) return undefined;
    // Older tools say nothing of the design system; the line after Download is then as it was.
    const found = sc['designFound'];
    return { name, text, ...(typeof found === 'boolean' ? { designFound: found } : {}) };
  }

  /**
   * The draft's definition file, read from `app_document` part by part with
   * the page's own handle: each part must carry the same name, version,
   * digest and length as the first, and the whole must match the digest.
   * When the file changed between two parts, it is read once more from the
   * start; undefined when it cannot be had.
   */
  async function documentOfTools(): Promise<SavedDocument | undefined> {
    for (let attempt = 0; attempt < 2; attempt++) {
      let first: { name: string; version: string; digest: string; total: number; included: number; designs: number; catalogs: string[]; notCarried?: string } | undefined;
      let text = '';
      let changed = false;
      for (let part = 0; part < MAX_DOCUMENT_PARTS; part++) {
        if (handle === undefined || key === undefined) return undefined;
        const a = await request('tools/call', { name: 'app_document', arguments: { handle, key, from: text.length } }, TOOL_CALL_WAIT_MS);
        if (!a.ok || a.result['isError'] === true) return undefined;
        const sc = a.result['structuredContent'];
        if (!isPlain(sc) || sc['oadApp'] !== 1) return undefined;
        const { name, version, digest, total, from, more } = sc;
        const piece = sc['text'];
        if (typeof name !== 'string' || !DOCUMENT_NAME.test(name) || typeof version !== 'string' || version.length > 64 || typeof digest !== 'string' || !/^[0-9a-f]{64}$/u.test(digest)) return undefined;
        if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 || total > MAX_DOCUMENT_CHARS || typeof piece !== 'string' || typeof more !== 'boolean') return undefined;
        const count = sc['included'];
        const reason = sc['notCarried'];
        const included = typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 && count <= MAX_CARRIED_COUNT ? count : 0;
        const designs = typeof sc['designs'] === 'number' && Number.isSafeInteger(sc['designs']) && sc['designs'] >= 0 && sc['designs'] <= MAX_CARRIED_COUNT + 1 ? sc['designs'] : 0;
        const catalogs = catalogsOfAnswer(sc['catalogs'], sc['moreCatalogs']);
        const notCarried = typeof reason === 'string' && reason.length > 0 && reason.length <= MAX_NOT_CARRIED ? reason : undefined;
        if (first === undefined) first = { name, version, digest, total, included, designs, catalogs, ...(notCarried === undefined ? {} : { notCarried }) };
        else if (first.name !== name || first.version !== version || first.digest !== digest || first.total !== total) {
          changed = true;
          break;
        }
        if (from !== text.length || text.length + piece.length > total || (more && piece.length === 0)) return undefined;
        text += piece;
        if (!more) break;
      }
      if (changed) continue;
      if (first === undefined || text.length !== first.total) return undefined;
      if ((await sha256Hex(text)) !== first.digest) return undefined;
      return { name: first.name, text, included: first.included, designs: first.designs, catalogs: first.catalogs, ...(first.notCarried === undefined ? {} : { notCarried: first.notCarried }) };
    }
    return undefined;
  }

  /**
   * The document with the picture of every asset that came without one put
   * in (`joinAssets`), each the one the page holds or `app_file` gives by
   * digest, written as the text was: indented when it was, `assets` where it
   * was. `missing` counts the assets whose picture could not be had: they
   * stay entries without `data`. A text that is not a definition with
   * assets is given back as it is.
   */
  async function withPictures(doc: SavedDocument): Promise<{ doc: SavedDocument; missing: number }> {
    const bom = doc.text.charCodeAt(0) === 0xfeff;
    let value: unknown;
    try {
      value = JSON.parse(bom ? doc.text.slice(1) : doc.text);
    } catch {
      return { doc, missing: 0 };
    }
    if (!isPlain(value)) return { doc, missing: 0 };
    // The app's own pictures, and those of each copy of an app it includes that the file carries.
    const copies = Array.isArray(value['included']) ? value['included'].filter((c): c is Plain => isPlain(c) && hasOwn(c, 'oad') && isPlain(c['assets'])) : [];
    const wanted = new Map<string, string>();
    for (const holder of [value, ...copies]) {
      const assets = hasOwn(holder, 'assets') ? holder['assets'] : undefined;
      if (!isPlain(assets)) continue;
      for (const name of Object.keys(assets)) {
        const e = assets[name];
        if (isPlain(e) && !hasOwn(e, 'data') && typeof e['digest'] === 'string' && typeof e['type'] === 'string' && !wanted.has(e['digest'])) wanted.set(e['digest'], e['type']);
      }
    }
    if (wanted.size === 0) return { doc, missing: 0 };
    const bytes = new Map<string, Uint8Array>();
    await Promise.all(
      [...wanted].map(async ([digest, type]) => {
        const c = carried.held(digest) ?? (await carried.byDigest(digest));
        if (c !== undefined && c.type === type) bytes.set(digest, c.bytes);
      }),
    );
    const joined = await joinAssets(value, bytes);
    let missing = joined.missing.length;
    let whole = joined.definition;
    if (Array.isArray(whole['included'])) {
      const entries: unknown[] = [];
      for (const entry of whole['included']) {
        if (!isPlain(entry) || !hasOwn(entry, 'oad')) {
          entries.push(entry);
          continue;
        }
        const one = await joinAssets(entry, bytes);
        missing += one.missing.length;
        entries.push(one.definition);
      }
      whole = { ...whole, included: entries };
    }
    if (bytes.size === 0) return { doc, missing };
    const indented = /^\{\r?\n/u.test(bom ? doc.text.slice(1) : doc.text);
    const text = `${bom ? '\uFEFF' : ''}${indented ? JSON.stringify(whole, null, 2) : JSON.stringify(whole)}\n`;
    return { doc: { ...doc, text }, missing };
  }


  /** The assets a definition's text names without their picture, for a document the page cannot fill in. */
  function withoutPictures(doc: SavedDocument): number {
    try {
      const value = JSON.parse(doc.text) as unknown;
      const assets = isPlain(value) && hasOwn(value, 'assets') ? value['assets'] : undefined;
      return isPlain(assets) ? Object.values(assets).filter((e) => isPlain(e) && !hasOwn(e, 'data')).length : 0;
    } catch {
      return 0;
    }
  }

  /** Notes the requests an answer of `app_view` lists, and forgets those it says were withdrawn. */
  function noteRequests(result: Plain): void {
    const sc = result['structuredContent'];
    if (!isPlain(sc) || !Array.isArray(sc['host'])) return;
    for (const item of sc['host'].slice(0, MAX_REQUESTS)) {
      if (!isPlain(item) || typeof item['id'] !== 'string' || item['id'].length === 0 || item['id'].length > MAX_REQUEST_ID) continue;
      const id = item['id'];
      if (item['type'] === 'withdrawn') requests.delete(id);
      else if (item['type'] === 'request' && (item['kind'] === 'approve' || item['kind'] === 'interaction') && !requests.has(id)) {
        // The oldest is forgotten first: requests of a run the app has left are never withdrawn one by one.
        if (requests.size >= MAX_REQUESTS) requests.delete(requests.keys().next().value as string);
        requests.set(id, { kind: item['kind'] });
      }
    }
  }

  function onMessage(event: MessageEvent): void {
    if (state === 'closed' || state === 'no-host' || parent === null) return;
    if (event.source !== (parent as unknown)) return;
    const msg = event.data as unknown;
    if (!isPlain(msg) || msg['jsonrpc'] !== '2.0') return;
    const hasMethod = hasOwn(msg, 'method');
    const hasId = hasOwn(msg, 'id');
    try {
      if (!hasMethod) {
        if (hasId && validId(msg['id']) && (hasOwn(msg, 'result') || hasOwn(msg, 'error'))) onResponse(msg);
        return;
      }
      const method = msg['method'];
      if (!validMethod(method)) return;
      if (msg['params'] !== undefined && !isPlain(msg['params'])) return;
      if (hasId) {
        if (validId(msg['id'])) onRequest(msg['id'], method);
        return;
      }
      onNotification(method, msg['params']);
    } catch {
      // A handler that throws must not stop the page from hearing the next message.
    }
  }

  function close(): void {
    if (state === 'closed') return;
    if (state !== 'no-host') state = 'closed';
    win.removeEventListener('message', onMessage);
    for (const p of [...pending.values()]) p.done({ ok: false });
    owed.clear();
  }

  function giveUp(): void {
    if (state !== 'starting') return;
    close();
    state = 'no-host';
    handlers.noHost();
  }

  win.addEventListener('message', onMessage);
  if (parent === null) {
    // Not in a frame: nobody to talk to. Said on the next turn, so the caller has the bridge first.
    clock.setTimeout(giveUp, 0);
  } else {
    void request('ui/initialize', { appInfo: { name: appInfo.name, version: appInfo.version }, appCapabilities: { availableDisplayModes: ['inline', 'fullscreen'] }, protocolVersion: PROTOCOL_VERSION }, HOST_WAIT_MS).then((a) => {
      if (state !== 'starting') return;
      if (!a.ok || typeof a.result['protocolVersion'] !== 'string' || !isPlain(a.result['hostCapabilities']) || !isPlain(a.result['hostContext'])) {
        giveUp();
        return;
      }
      capabilities = readCapabilities(a.result['hostCapabilities']);
      context = readContext(a.result['hostContext']);
      state = 'ready';
      send({ jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} });
      handlers.ready(capabilities, context);
    });
  }

  return {
    get state() {
      return state;
    },
    get capabilities() {
      return capabilities;
    },
    get context() {
      return context;
    },
    send,
    async requestDisplayMode(mode) {
      const a = await request('ui/request-display-mode', { mode }, DISPLAY_MODE_WAIT_MS);
      if (!a.ok) return undefined;
      const set = a.result['mode'];
      return set === 'inline' || set === 'fullscreen' ? set : undefined;
    },
    async openLink(url) {
      const local = loopbackAddress(url);
      if (local === undefined || !addresses.has(local) || !capabilities.openLinks) return false;
      const a = await request('ui/open-link', { url: local }, OPEN_LINK_WAIT_MS);
      return a.ok && a.result['isError'] !== true;
    },
    get handle() {
      return handle;
    },
    get handleFrom() {
      return handleFrom;
    },
    get canCall() {
      return state === 'ready' && capabilities.serverTools && handle !== undefined && key !== undefined;
    },
    async view(args, waitMs = TOOL_CALL_WAIT_MS) {
      if (handle === undefined || key === undefined) return { ok: false };
      const a: Plain = { handle, key, since: args.since };
      if (args.message !== undefined) a['message'] = args.message;
      if (args.start === true) a['start'] = true;
      if (viewsSent === 0 && handleFrom !== undefined) a['from'] = handleFrom;
      if (viewsSent === 0) a['can'] = declaredAbilities(capabilities, context);
      if (args.took !== undefined) a['took'] = args.took;
      if (args.wait !== undefined) a['wait'] = args.wait;
      if (args.languages !== undefined && args.languages.length > 0) a['languages'] = [...args.languages];
      if (args.timeZone !== undefined) a['timeZone'] = args.timeZone;
      if (args.language !== undefined) a['language'] = args.language;
      const answer = await request('tools/call', { name: 'app_view', arguments: a }, waitMs);
      if (answer.ok) noteRequests(answer.result);
      return answer;
    },
    async answerRequest(id, answer) {
      if (handle === undefined || key === undefined) return { ok: false };
      const a = await request('tools/call', { name: 'app_answer', arguments: { handle, key, id, answer } }, TOOL_CALL_WAIT_MS);
      // A request the tools took the answer of is done; one they refused may be answered again, after another press.
      if (a.ok && a.result['isError'] !== true) requests.delete(id);
      return a;
    },
    async file(uri) {
      if (handle === undefined || key === undefined) return { ok: false };
      return request('tools/call', { name: 'app_file', arguments: { handle, key, uri } }, TOOL_CALL_WAIT_MS);
    },
    carried,
    get missingPictures() {
      return missingPictures;
    },
    get savedHolds() {
      return savedHolds;
    },
    async openInBrowser() {
      if (handle === undefined || key === undefined) return { ok: false };
      const answer = await request('tools/call', { name: 'app_open_in_browser', arguments: { handle, key } }, TOOL_CALL_WAIT_MS);
      if (!answer.ok) return { ok: false };
      const address = addressFromToolResult(answer.result, loopbackAddress);
      if (address !== undefined && addresses.size < 16) addresses.add(address);
      return { ok: true, address: address !== undefined && addresses.has(address) ? address : undefined, result: answer.result };
    },
    allowStart(event) {
      if (event?.isTrusted !== true) return false;
      startPressedAt = clock.now();
      return true;
    },
    sheetShown(id) {
      const r = requests.get(id);
      if (r !== undefined && r.kind === 'approve') {
        r.shownAt = clock.now();
        r.pressedAt = undefined;
      }
    },
    allowAnswer(id, event) {
      const r = requests.get(id);
      if (event?.isTrusted !== true || r === undefined || r.kind !== 'approve' || r.shownAt === undefined) return false;
      const now = clock.now();
      if (now - r.shownAt < ANSWER_DELAY_MS) return false;
      r.pressedAt = now;
      return true;
    },
    allowStep(id, event) {
      const r = requests.get(id);
      if (event?.isTrusted !== true || r === undefined || r.kind !== 'interaction') return false;
      r.pressedAt = clock.now();
      return true;
    },
    get canDownload() {
      if (state !== 'ready' || !capabilities.downloadFile) return false;
      return capabilities.serverTools && handle !== undefined && key !== undefined ? canDigest() : resultDocument !== undefined;
    },
    allowDownload(event) {
      if (event?.isTrusted !== true) return false;
      downloadPressedAt = clock.now();
      return true;
    },
    async download(gathered) {
      if (downloading || state !== 'ready' || !capabilities.downloadFile || downloadPressedAt === undefined || clock.now() - downloadPressedAt > DOWNLOAD_WINDOW_MS) return false;
      downloading = true;
      try {
        const viaTools = capabilities.serverTools && handle !== undefined && key !== undefined;
        const read = viaTools ? await documentOfTools() : resultDocument;
        if (read === undefined) return false;
        // The whole app: its pictures put in where the page can have them.
        const whole = viaTools ? await withPictures(read) : { doc: read, missing: withoutPictures(read) };
        const doc = whole.doc;
        missingPictures = whole.missing;
        // What the file holds: as the tools counted it, or worked out from the file the page wrote.
        const counted = viaTools ? { included: doc.included ?? 0, designs: doc.designs ?? 0, catalogs: doc.catalogs ?? [] } : holdsOfText(doc.text);
        savedHolds = {
          ...counted,
          ...(doc.notCarried === undefined ? {} : { notCarried: doc.notCarried }),
          ...(!viaTools && namesUncarried(doc.text) ? { notHanded: true as const } : {}),
          // The result's data holds no design system beside the definition: one the app names is in the file only when the file itself carries it.
          ...(viaTools ? {} : designHolds(doc)),
        };
        try {
          gathered?.();
        } catch {
          // What the strip shows is its own business.
        }
        saving = doc;
        const a = await request('ui/download-file', { contents: [{ type: 'resource', resource: { uri: `file:///${doc.name}`, mimeType: 'application/json', text: doc.text } }] }, DOWNLOAD_WAIT_MS);
        return a.ok && a.result['isError'] !== true;
      } finally {
        saving = undefined;
        downloading = false;
      }
    },
    sizeChanged(height) {
      return send({ jsonrpc: '2.0', method: 'ui/notifications/size-changed', params: { height } });
    },
    close,
  };
}
