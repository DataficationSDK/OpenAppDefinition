/**
 * `runApp`: one process that loads one app and serves its instance to the
 * people who share it, each in a browser on each of their devices, and,
 * optionally, to an agent over MCP at the same time. Pages and the agent are
 * thin clients of this process, which is the one place where grants,
 * confirmation and the audit log are enforced.
 *
 * Each person has an address of their own per device, which carries a token
 * of its own. A page opened at an address is that person's session on that
 * device and nobody else's: nothing a page sends can name another person.
 * Paths, all under one address's token `/<token>/`:
 *
 *   GET  /<token>/                          the page
 *   GET  /<token>/app.js, app.css           its script and styles
 *   GET  /<token>/manifest.webmanifest      the web app manifest
 *   GET  /<token>/icon.svg                  the app's icon
 *   GET  /<token>/oad/fonts/<file>          the bundled typefaces
 *   GET  /<token>/events                    server-sent events: `connection`, `view`, `host`
 *   GET  /<token>/events/<can>              the same, for a page that says what it can do: `position`, `copy`, `paste`, `notify`, joined by `+`
 *   GET  /<token>/events/<can>/<languages>/<zone>  the same, for a page that also says its languages and time zone, the zone's slashes kept (place.ts);
 *                                          a page that can do nothing says `-` for <can>
 *   POST /<token>/view/<connection>         one view session protocol message
 *   POST /<token>/answer                    `{ id, answer, connection? }` for a request to this person
 *   POST /<token>/device/<connection>       `{ position, clipboardWrite, clipboardRead, notify }`: what the page can do, said after it connected
 *   POST /<token>/notifications             `{ do, ... }`: this person's notifications: list, seen, dismiss, open, clear
 *   POST /<token>/info                      `{ part, ... }`: App info, read as this person
 *   POST /<token>/reopen                    `{ allow }`: open again with declined requests allowed
 *   POST /<token>/language                  `{ language }`: the language this person chose for the app here, or null to follow their own
 *   GET  /<token>/files/<uri>               a stored file this instance was given
 *   GET  /<token>/files/<part>/.../asset:<name>  a picture the app carries: the asset of that name in the
 *                                           definition of the part (none for the app itself); for everyone it is served to
 *   GET  /<token>/download                  the app's definition, as a file to save: for the owner only
 *   POST /<token>/upload                    `{ name, mediaType, data }`, data in base64
 *   *    /mcp                               the agent endpoint, with its own bearer token
 *
 * An app can be started in place of a running one (`replaces`): the new one
 * serves on the same listener, which is never released, so a page that asks
 * its own address again only ever reaches this process. Between the old
 * app's last request and the new one's first, the listener answers every
 * request with 503 and reads nothing.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { egressOrigins } from '@openappdefinition/inspect';
import { createAgentServer } from '@openappdefinition/mcp';
import type { AgentServer, EndReason } from '@openappdefinition/mcp';
import { SystemClock } from '@openappdefinition/runtime';
import type { App, ApprovalContext, ApprovalRequest, Approver, Clock, DeclinedAtLoad, Decision, HostConfig, LoadResult, Principal, Surface } from '@openappdefinition/runtime';
import { createSession, serveSession, surfaceForm } from '@openappdefinition/view';
import type { LocalSession, SessionServer, ViewTransport } from '@openappdefinition/view';
import { fixedText, joinAssets, languageSetting, looksLikeAssetRef, withIncluded, withoutIncluded } from '@openappdefinition/core';
import type { AssetEntry, CarryProblem, CarryResult, Definition } from '@openappdefinition/core';
import { AssetBytes, assetEntryAt, carryReason, catalogsUsed, sectionsOf } from '@openappdefinition/web';
import { agentPrincipal, delegateToAgent, hasAgentSurface } from './agent.ts';
import type { AgentOptions, Delegation } from './agent.ts';
import { AGENT_ENV, DEFAULT_CLOSE_MS, agentFiles, assembleHost, carriedParts, checkInstance, checkPeople, loadFailure, loadInstance, markCarried, sameRoles, servedSurfaces, settleWork } from './assemble.ts';
import type { Assembled, HostBounds } from './assemble.ts';
import { openAppData } from './data.ts';
import type { AppData } from './data.ts';
import { jsonCopy, validateDecisions } from './decisions.ts';
import { HostError, messageOf } from './errors.ts';
import { SECURITY_HEADERS, Secret, discardBody, headerChecks, isJsonContentType, json, listen, notFound, plain, readBody } from './http.ts';
import type { Listening } from './http.ts';
import { NO_ABILITIES, abilitiesSaid, pageDevices, readAbilities } from './device.ts';
import type { DeviceAbility, PageAbilities } from './device.ts';
import { NotificationStore, pageNotification } from './notifications.ts';
import type { KeptNotification } from './notifications.ts';
import type { Notification } from '@openappdefinition/providers';
import { answerInfo } from './info.ts';
import type { DownloadHolds } from './info.ts';
import { pageInteractions } from './interactions.ts';
import { MARK_HEADER, RUN_HEADER } from './browser/rejoin.ts';
import { FILE_CSP, PAGE_CSS, fontFiles, iconSvg, manifestJson, pageBundle, pageCsp, pageHtml } from './page.ts';
import type { PageData } from './page.ts';
import { painterControls } from './painter.ts';
import { hostPlace, languagesOf, localeSaid, placeOf, placeSaid, samePlace } from './place.ts';
import type { Place } from './place.ts';
import { PageViews } from './shown.ts';
import { ScreenProblems } from './problems.ts';
import type { PageView } from './shown.ts';
import { HostRequests } from './requests.ts';
import { DEFAULT_DEFINITION_BYTES, loadSource } from './source.ts';
import type { AppSource, LoadedSource, Person } from './source.ts';
import { terminalText } from './text.ts';

export interface RunLimits {
  /** Pages connected at once across the addresses of everyone but the owner (event streams). Default 16. */
  streams: number;
  /** Requests waiting for one person at once. Default 16. */
  pendingRequests: number;
  /** Largest POST body other than an upload, in bytes. Default 262144. */
  bodyBytes: number;
  /** Largest upload body, in bytes. Default 14 MiB, enough for the file store's 10 MiB files in base64. */
  uploadBytes: number;
  /** Agent sessions open at once. Default 4. */
  agentSessions: number;
  /** Largest agent request body, in bytes. Default 1 MiB. */
  agentBodyBytes: number;
  /**
   * Requests at the agent endpoint under way at once, from the moment the
   * bearer token is accepted until the response has ended (a body being
   * read, a call that is held, an open stream). Default 8.
   */
  agentRequests: number;
  /**
   * TCP connections open at once. Default 64. It must be at least what
   * everyone but the owner can hold (`streams` + `requests` +
   * `agentRequests`) plus what one address of the owner holds
   * (`streamsPerAddress` + `requestsPerAddress`).
   */
  connections: number;
  /** Pages connected at once at one address (event streams), the owner's included. Default 4. */
  streamsPerAddress: number;
  /** Requests other than event streams under way at once at one address, the owner's included. Default 8. */
  requestsPerAddress: number;
  /** Requests other than event streams under way at once across the addresses of everyone but the owner. Default 24. */
  requests: number;
  /** Uploads one person may have waiting for something to take them. Default 8. */
  waitingUploads: number;
  /** Bytes of uploads one person may have waiting for something to take them. Default 16 MiB. */
  waitingUploadBytes: number;
  /** Uploads under way at once at one address, the owner's included. Default 2. */
  uploadsPerAddress: number;
  /** Uploads under way at once across the addresses of everyone but the owner. Default 4. */
  uploads: number;
  /**
   * Largest app definition the host takes, in bytes as compact JSON in
   * UTF-8. Default 16 MiB. Its file may be three times as large, room for
   * indentation, with 3 MiB more for the pictures it carries. Every host
   * takes at least 2621440 (2.5 MiB); a lower number refuses more.
   */
  definitionBytes: number;
}

export interface RunTimeouts {
  /** Longest wait for the owner to review the app's permissions as it opens. Default 600000 ms. */
  approvalMs?: number;
  /** Longest wait for a person's own step (choosing a file, saving one, a capture, sharing). Default 600000 ms. */
  interactionMs?: number;
  /**
   * How long a person's session on a device stays open after their last
   * page there disconnects, so that a reload does not run the app's `close`
   * and `open` rules. Default 3000 ms; 0 closes it at once.
   */
  pageGraceMs?: number;
  /**
   * Longest wait, as the host closes, for work the runtime is running or has
   * waiting (a rule a wake set off, say) before its clock stops, its code
   * worker ends and the last save is written. Default 5000 ms; on the app's
   * clock.
   */
  closeMs?: number;
  /**
   * How long a connection may take to send its request's head before it is
   * closed. Default 5000 ms.
   */
  headersMs?: number;
  /** How often connections are checked against `headersMs`. Default 1000 ms. */
  headersCheckMs?: number;
}

/** The agent offered over MCP: `true` for one acting for the owner. */
export type RunAgentOptions = AgentOptions;

export interface RunOptions extends AppSource {
  /** Port to listen on. Default 0: any free port. */
  port?: number;
  /** Serve an agent on the same instance over MCP (streamable HTTP): `true` for the owner's, or `{ for: <person id>, ... }`. */
  agent?: boolean | RunAgentOptions;
  /**
   * Called with each log line. `kind` says what a caller that prints may
   * want to pick out: `'listening'` for a line that says where a person's
   * pages are served, `'agent'` for the line that says where an agent is
   * served, `'unattended'` for a line that says the app runs with no page
   * open, `'problem'` for a line about a part of a screen sent to a page
   * that could not be drawn as the app gives it (a prop, a `when` or a view
   * title that could not be evaluated: see "Problems on the screens" in the
   * README); it is absent for every other line.
   */
  log?: (line: string, kind?: LogKind) => void;
  /** Include the addresses, with their tokens, in the listening lines. Default false. */
  logUrl?: boolean;
  timeouts?: RunTimeouts;
  limits?: Partial<RunLimits>;
  /**
   * The time source for the app: `env.now` and `env.today`, `every` rules,
   * flow `after` timers, sourced entries' `refresh.every`, scheduled
   * wake-ups, the times the grant store and audit log record, and the
   * minute over which a problem of the screens is counted. Default:
   * the system clock. Pass a `ManualClock` from the runtime package to move
   * time by hand in a test. Two of the host's own waits follow it too: how
   * long an upload waits to be taken (`timeouts.interactionMs`) and how long
   * closing waits for work that is running (`timeouts.closeMs`), so with a
   * clock nobody moves, closing waits for running work for as long as it
   * runs. The others
   * (the permission review, a person's own step, the grace period of a
   * session, the page heartbeat and the delay before writes to the data
   * directory) stay on real time.
   */
  clock?: Clock;
  /**
   * Whether the host starts with a network connection (`env.online`).
   * Default true. While offline, the providers that reach a network or a
   * service fail as an unreachable service would; `setOnline` changes it.
   * Left out on a start in place of another app (`replaces`), the new app
   * takes the state of the app it replaces, as it is once that app closed.
   */
  online?: boolean;
  /** Offers the developer part of App info: the resolution report as it stands and the log as each person's session reads it. Default false. */
  developer?: boolean;
  /** Bounds the runtime leaves to a host (see "Bounds" in the README). Default: the runtime's own. */
  bounds?: HostBounds;
  /**
   * Sends a page the result of each of its messages only once what was
   * changed until then is written to the data directory, so that an act
   * whose result a page received is kept even when the process is killed
   * right after. Default false: the result goes out at once, and the change
   * is written within the delay of writes (250 ms).
   */
  writeBeforeResult?: boolean;
  /**
   * Whose clipboard the app copies to and pastes from. `device` (the
   * default): the clipboard of the device on which a page of the person the
   * call is made for is open, asked through that page (see "The person's
   * device" in the README). `memory`: one clipboard per person kept in this
   * process's memory and nowhere else, for a program that embeds the host
   * and wants no page asked, and for tests. A capability a sample document
   * answers for is answered from it either way.
   */
  clipboard?: 'device' | 'memory';
  /**
   * Whether the host gives without asking what its own providers keep inside
   * the app: sample data and demonstration services, and notifications,
   * which this host shows on the app's pages. Default true. With
   * false, every request that is not given by use and is not for code is
   * asked, as on a host whose services are real: for trying how an app
   * behaves where it is asked.
   */
  keptInside?: boolean;
  /**
   * A running app of this process to start this one in place of, on the
   * same listener: the same app (`id`) on the same data directory, with
   * `port` left out or the port it listens on. Everything that can refuse
   * the start is checked first, and a refusal leaves the running app as it
   * was. Then the running app closes and this one serves at once, with the
   * same address for every person and device in both and the same bearer
   * token for the same agent acting for the same person.
   */
  replaces?: RunningApp;
}

export type ReadyResult = { ok: true } | { ok: false; error: HostError };

/** What a log line is about, for the lines a caller that prints may pick out. */
export type LogKind = 'listening' | 'agent' | 'unattended' | 'problem';

/** A replacement answer for one operation: a value to return, or a failure with a message. */
export type ProviderAnswer = { value: unknown } | { error: string };

/** One person's addresses, by device. */
export interface PersonAddresses {
  id: string;
  name: string;
  owner: boolean;
  /** The address of each of their devices, by device name. Each carries a token of its own. */
  urls: Record<string, string>;
}

export interface RunningApp {
  /**
   * The app's name (`meta.name`) as the person in front of this host reads
   * it: for an app with `localization`, in the language chosen from the
   * host's own languages (`AppSource.languages`, else this process's
   * locale). Not cleaned: a caller that prints it cleans it.
   */
  name: string;
  /** The definition's `id`. */
  readonly id: string;
  /** The definition's `version`. */
  readonly version: string;
  /** The owner's address on their first device. It carries the access token. */
  url: string;
  /** Every person's addresses, the owner first. */
  people: PersonAddresses[];
  /** MCP endpoint and bearer token for an agent, when one is served, and the person it acts for. */
  agent?: { url: string; token: string; for: string };
  /**
   * Resolves once the instance is set up (the owner's load succeeded, or it
   * resumed with no session), or with the error that stopped the owner's
   * load. The server keeps running after a failure so the page can show why.
   */
  ready: Promise<ReadyResult>;
  close(): Promise<void>;
  /** Resolves when the server has stopped serving this app: closed, or replaced by an app started in its place. */
  closed: Promise<void>;
  /**
   * Whether this app serves: true from the moment it serves until it stops
   * serving, by a close or by an app started in its place. After a start in
   * its place was refused it still serves; after one that failed once this
   * app had closed, it does not, and nothing serves.
   */
  readonly serving: boolean;
  /**
   * When a page of this app last sent something the person did: a press, an
   * edit, a step back, a choice of section, an answer to the app's question
   * or to what the host asked them, a permission turned on or off, a file
   * they added, or opening the app again with declined requests allowed. In milliseconds of the host's
   * clock (`Date.now()`); 0 before any. A greeting, a page that connects or
   * connects again, and a read are not the person's doing and leave it.
   */
  readonly lastActed: number;
  /**
   * Goes offline or back online: the providers that reach a network or a
   * service fail as unreachable (or work again), their events stop (or
   * resume), and `env.online` changes for the running app at once.
   */
  setOnline(online: boolean): void;
  /**
   * Delivers an event of a capability as its provider would, to the app's
   * subscriptions under `alias` (or a dotted part key such as
   * `savings.bank`). The runtime checks it like any capability event.
   * Returns how many subscriptions heard it. Throws a `HostError`
   * (`host.options`) when the app declares no such capability or event.
   */
  deliver(alias: string, event: string, payload: unknown): number;
  /**
   * Replaces the answer of one operation from now on: `{ value }` returns
   * that value, `{ error }` fails the call with that message, `undefined`
   * gives the provider its own answers back. The call is still checked
   * against the app's grants first. Throws a `HostError` (`host.options`)
   * when the app declares no such capability or operation.
   */
  answer(alias: string, operation: string, answer: ProviderAnswer | undefined): void;
  /**
   * Takes a member's access away during the run (the runtime's
   * `Host.dismiss`): their sessions and their agent's end at once, their
   * pages are told so, and every address of theirs answers from then on as
   * an address nobody has, whether a page was open there or not. Throws a `HostError` (`host.options`) for the owner
   * and for an id that is not one of the people. A person still listed at
   * the next start is admitted again then.
   *
   * Once an app is started in this one's place, `setOnline`, `deliver`,
   * `answer` and `dismiss` throw a `HostError` (`host.replaced`) and do
   * nothing; `close` resolves and does nothing.
   */
  dismiss(personId: string): void;
}

export const DEFAULT_LIMITS: Readonly<RunLimits> = Object.freeze({
  streams: 16,
  pendingRequests: 16,
  bodyBytes: 256 * 1024,
  uploadBytes: 14 * 1024 * 1024,
  agentSessions: 4,
  agentBodyBytes: 1024 * 1024,
  agentRequests: 8,
  connections: 64,
  streamsPerAddress: 4,
  requestsPerAddress: 8,
  requests: 24,
  waitingUploads: 8,
  waitingUploadBytes: 16 * 1024 * 1024,
  uploadsPerAddress: 2,
  uploads: 4,
  definitionBytes: DEFAULT_DEFINITION_BYTES,
});

/**
 * Bytes of upload bodies kept to be read and thrown away unread since the
 * process started, over every server it runs: a test can show with it that
 * a refused upload's body was never gathered, parsed or decoded.
 */
export const uploadBodies = { gathered: 0, discarded: 0 };

/** The most of an upload's body that is not its content in base64: the name, the media type and the JSON around them. */
const UPLOAD_OVERHEAD = 16 * 1024;

const MAX_STREAM_BUFFER = 32 * 1024 * 1024;
const DEFAULT_PAGE_GRACE_MS = 3_000;
const DEFAULT_HEADERS_MS = 5_000;
const DEFAULT_HEADERS_CHECK_MS = 1_000;
const HEARTBEAT_MS = 15_000;
const INLINE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'audio/mpeg', 'audio/mp4', 'audio/wav', 'audio/ogg', 'audio/webm', 'video/mp4', 'video/webm']);
const MAX_ALLOW = 64;
/** Longest text copied or pasted, in UTF-16 code units: the clipboard provider's own default. */
const CLIPBOARD_MAX_TEXT = 1024 * 1024;
/** The name a person is shown for the clipboard when it is their device's. */
const DEVICE_CLIPBOARD_NAME = "This device's clipboard";
const DEVICE_LOG_WORDS: Record<DeviceAbility | 'notify', string> = { position: 'tell where the device is', clipboardWrite: 'copy', clipboardRead: 'paste', notify: 'show notifications' };
/** How long notifications sent one right after another are gathered before they go to a page together, in ms. */
const NOTICE_GATHER_MS = 100;
/** Most notifications one message to a page carries; it says how many more there are. */
const NOTICES_PER_MESSAGE = 20;
/** Most notifications a page reads for the list in App info, newest first. */
const NOTICES_LISTED = 200;
/** Most ids one request of a page names. */
const NOTICE_IDS = 200;

function positiveInt(v: unknown, fallback: number, what: string): number {
  if (v === undefined) return fallback;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw new HostError('host.options', `${what} must be a positive whole number.`);
  return v;
}

function wholeMs(v: unknown, fallback: number, what: string): number {
  if (v === undefined) return fallback;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > 2_147_483_647) throw new HostError('host.options', `${what} must be a whole number of milliseconds.`);
  return v;
}

function readLimits(limits: Partial<RunLimits> | undefined): RunLimits {
  const out = { ...DEFAULT_LIMITS };
  if (limits === undefined) return out;
  for (const key of Object.keys(DEFAULT_LIMITS) as (keyof RunLimits)[]) out[key] = positiveInt(limits[key], DEFAULT_LIMITS[key], `limits.${key}`);
  // What everyone but the owner can hold, and what one address of the owner holds, fit in the connections together, so the owner is never kept out.
  const others = out.streams + out.requests + out.agentRequests;
  const owners = out.streamsPerAddress + out.requestsPerAddress;
  if (others + owners > out.connections) {
    throw new HostError(
      'host.options',
      `limits.connections (${out.connections}) must be at least limits.streams + limits.requests + limits.agentRequests (${others}, what everyone but the owner can hold) plus limits.streamsPerAddress + limits.requestsPerAddress (${owners}, what one address of the owner holds), so ${others + owners}. Raise limits.connections or lower the others.`,
    );
  }
  return out;
}

/**
 * Work done once and its result kept while it holds: every reading gets the
 * same promise, until that promise fails. A failure reaches whoever waits
 * for it then and is not kept, so the next reading does the work again.
 */
export function keptUnlessFailed<T>(work: () => Promise<T>): () => Promise<T> {
  let kept: Promise<T> | undefined;
  return () => {
    if (kept === undefined) {
      const attempt = Promise.resolve().then(work);
      kept = attempt;
      attempt.catch(() => {
        if (kept === attempt) kept = undefined;
      });
    }
    return kept;
  };
}

/** A log that never throws and never sees more than one line at a time. */
export function safeLog(log: ((line: string, kind?: LogKind) => void) | undefined): (line: string, kind?: LogKind) => void {
  return (line, kind) => {
    if (log === undefined) return;
    try {
      if (kind === undefined) log(line.replace(/[\r\n]+/g, ' '));
      else log(line.replace(/[\r\n]+/g, ' '), kind);
    } catch {
      // A failing log never stops the host.
    }
  };
}

function principalOf(p: Principal): Record<string, unknown> {
  return jsonCopy(p, 8192) as Record<string, unknown>;
}

/** The person a principal acts for, at the end of its chain. */
function personIdOf(p: Principal | undefined): string | undefined {
  for (let q: Principal | null | undefined = p, i = 0; q !== null && q !== undefined && i < 32; q = q.onBehalfOf, i++) {
    if (q.kind === 'person') return q.id;
  }
  return undefined;
}

/** The language a session in a place shows the app in, as the runtime works it out, and the app's name in that language. */
export interface ShownIn {
  /** One of the app's own language tags, or null for an app without `localization`. */
  language: string | null;
  direction: 'ltr' | 'rtl';
  /** The app's name (`meta.name`) as a person in that place reads it. */
  name: string;
}

/**
 * The shown language of a session in `place` and the app's name in it: the
 * rule the runtime applies to the session (`languageSetting`), worked out
 * here so a page knows it before the session has opened. For an app without
 * `localization`, no language, left to right, and the name as written.
 */
export function shownIn(definition: Definition, place: Place): ShownIn {
  const raw = (definition as { meta?: { name?: unknown } }).meta?.name;
  const name = typeof raw === 'string' ? raw : '';
  let setting: { language: string | null; direction: 'ltr' | 'rtl' };
  try {
    setting = languageSetting(definition, languagesOf(place), place.language ?? null);
  } catch {
    setting = { language: null, direction: 'ltr' };
  }
  return { language: setting.language, direction: setting.direction, name: setting.language === null ? name : fixedText(definition, name, setting.language) };
}

/** `Content-Disposition` for a stored file: inline only for media a browser shows without running anything. */
function disposition(name: string, mediaType: string): string {
  const type = mediaType.split(';')[0]!.trim().toLowerCase();
  const kind = INLINE_TYPES.has(type) ? 'inline' : 'attachment';
  const ascii = name.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 100) || 'file';
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

function strictBase64(text: string): Buffer | undefined {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return undefined;
  const bytes = Buffer.from(text, 'base64');
  return bytes.toString('base64') === text ? bytes : undefined;
}

/**
 * Whether a failed load left a required request unanswered that this person
 * answers (the owner any, a member their own): the sheet was closed or not
 * answered in time, which decides nothing, so it can be shown again.
 */
function leftUnanswered(result: Extract<LoadResult, { ok: false }>, owner: boolean): boolean {
  const items = Array.isArray(result.report?.items) ? result.report.items : [];
  return items.some((i) => {
    const detail = i.detail as { required?: unknown; personal?: unknown } | undefined;
    return i.kind === 'grant' && i.status === 'missing' && i.note === 'not asked yet' && detail?.required === true && (owner || detail.personal === true);
  });
}

/** The file Download writes, and what it holds besides the app. */
interface DownloadFile {
  definition: Record<string, unknown>;
  /** How many apps the file carries. */
  included: number;
  /** How many design systems the file carries. */
  designs: number;
  /** The catalogs the file's app and copies use, other than the format's own: no file carries them. */
  catalogs: string[];
  /** Why the copies could not be written, in a person's words; the file is then the app without them. */
  notCarried?: string;
}

interface Connection {
  id: string;
  seat: Seat;
  res: ServerResponse;
  view?: SessionServer;
  /** The person's session as this page shows it: the number of views side by side is the page's own. */
  page?: PageView;
  handler?: (text: string) => void;
  heartbeat: ReturnType<typeof setInterval>;
  closed: boolean;
  /** What the page said its browser lets it do; nothing until it says. */
  can: PageAbilities;
  /** When the person last acted in this page, in the order of the host's acts; 0 before any. */
  acted: number;
  /** When the page connected, in the same order, for pages the person has not acted in. */
  opened: number;
}

type SeatState = 'idle' | 'waiting' | 'loading' | 'ready' | 'declined' | 'failed' | 'ended' | 'unanswered';

/** One person on one device: their address, their pages there and their session. */
interface Seat {
  person: Person;
  device: string;
  token: string;
  /**
   * What the host proves itself with to the page at this address: made with
   * the token, as hard to guess and independent of it, kept in memory only
   * and never written, logged or put in an error. The page is given it in
   * its data and never sends it.
   */
  mark: string;
  secret: Secret;
  page: Buffer;
  pages: Map<string, Connection>;
  state: SeatState;
  status: Record<string, unknown>;
  app?: App;
  presenter?: LocalSession;
  declined?: DeclinedAtLoad;
  /** Opening and closing the session, one after another. */
  chain: Promise<void>;
  visualOpen: boolean;
  graceTimer?: ReturnType<typeof setTimeout>;
  /** Set while the host itself ends the session, so its end is not reported as lost access. */
  disposing: boolean;
  /** Requests other than event streams under way at this address. */
  requests: number;
  /** Uploads under way at this address: admitted, their body being read. */
  uploads: number;
  /**
   * The time zone and language of the newest page that connected here, with
   * the host's own for a field it did not say or that was ignored; none
   * before a page connected. The session here runs in it, and every page
   * here paints with it.
   */
  place?: Place;
  /** The place the session here was loaded with or last moved to, so that only what changed is given to it again. */
  given?: Place;
}

interface AgentSession {
  transport: StreamableHTTPServerTransport;
  served: AgentServer;
  app: App;
  /** When the session was last used, for closing the least recently used one when all are taken. */
  used: number;
}

/** The settings of a listener that cannot change while it listens. */
interface ListenerSettings {
  connections: number;
  headersMs: number;
  headersCheckMs: number;
}

/**
 * The socket the app servers of one `runApp` and the apps started in its
 * place serve on, one after another. It is bound once and never released
 * while an app serves on it, so nothing else on the machine can answer at
 * its port in between.
 */
/**
 * A segment of the files route that names a picture the app carries: the
 * last one, `asset:<name>` (written with `:` or `%3A`). The segments before it
 * are the path of a part, each a part name, which holds only letters and
 * digits and so is never taken for an asset reference or a file.
 */
function isAssetSegment(segment: string): boolean {
  try {
    return looksLikeAssetRef(decodeURIComponent(segment));
  } catch {
    return false;
  }
}

/** Whether an address has ended, read again after a wait. */
function ended(seat: Seat): boolean {
  return seat.state === 'ended';
}

/** A part name as a segment of the files route. */
const PART_SEGMENT = /^[a-z][a-zA-Z0-9]{0,63}$/;

class Listener {
  /** The app server that answers now; none from the moment one app stops serving until the next serves. */
  serving: AppServer | undefined;
  /** Set while an app is being started in place of the one that serves, so a second one is refused. */
  replacing = false;
  /** The run number of the latest app server on this listener, the first being 1. Not a secret: it opens nothing. */
  private runs = 1;
  private stopped: Promise<void> | undefined;

  readonly listening: Listening;
  readonly settings: ListenerSettings;

  constructor(listening: Listening, settings: ListenerSettings) {
    this.listening = listening;
    this.settings = settings;
  }

  static async open(port: number, settings: ListenerSettings): Promise<Listener> {
    let listener: Listener | undefined;
    let listening: Listening;
    try {
      listening = await listen((req, res) => listener!.handle(req, res), { port, maxConnections: settings.connections, headersTimeoutMs: settings.headersMs, checkIntervalMs: settings.headersCheckMs });
    } catch (e) {
      throw new HostError('host.listen', `The server could not listen on 127.0.0.1:${port}: ${messageOf(e)}`, { cause: e });
    }
    listener = new Listener(listening, settings);
    return listener;
  }

  get port(): number {
    return this.listening.port;
  }

  /** A run number that differs from the one before on this listener. */
  nextRun(): number {
    this.runs += 1;
    return this.runs;
  }

  handle(req: IncomingMessage, res: ServerResponse): void {
    const server = this.serving;
    // Between two apps: one answer for every request at every path, with no token compared and no body read.
    // Nothing in it makes a browser load anything: the listener may close before another app serves, and neither the host
    // nor its page ever makes a browser load the next program on the port. The words promise no more than that.
    if (server === undefined) return plain(res, 503, 'The app is being updated. Reload this page in a moment. If it then shows an error, close this tab and open the app again from where you started it.', { 'Retry-After': '1' });
    server.handle(req, res);
  }

  /** Stops listening and ends every connection. */
  close(): Promise<void> {
    this.serving = undefined;
    this.stopped ??= new Promise<void>((resolve) => {
      this.listening.server.close(() => resolve());
      this.listening.server.closeAllConnections();
    });
    return this.stopped;
  }
}

/** What an app started in place of another takes over from it, in memory only. */
interface Takeover {
  listener: Listener;
  /** Each seat's token and mark, by person and device. */
  tokens: Map<string, SeatKeys>;
  /** The agent's bearer token, for the same agent acting for the same person. */
  agentToken: string | undefined;
  /** The people whose access ended while the app ran: they are not admitted again by this start. */
  withoutAccess: ReadonlySet<string>;
  /** Whether the app replaced was online when this was taken: the new app takes it when its options do not give `online`. */
  online: boolean;
}

/** What opens a seat and what the host proves itself with there, handed over together. */
interface SeatKeys {
  token: string;
  mark: string;
}

/** A new secret for a seat: 32 random bytes, in the characters of a URL. */
function newSecret(): string {
  return randomBytes(32).toString('base64url');
}

/** The key of a seat among the tokens handed over. */
function seatKey(person: string, device: string): string {
  return `${person}\u0000${device}`;
}

/** The view session messages that are the person's doing; a greeting, the count of views shown and the design mode are the page's own. */
const ACTED_MESSAGES: ReadonlySet<string> = new Set(['event', 'input', 'back', 'section', 'answer']);

/** The type of a view session message, read without trusting anything else in it; undefined when it is not one. */
function messageType(text: string): string | undefined {
  try {
    const m = JSON.parse(text) as unknown;
    return m !== null && typeof m === 'object' && !Array.isArray(m) && typeof (m as { type?: unknown }).type === 'string' ? (m as { type: string }).type : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The runtime's bounds for an app this host serves: the ones it was given,
 * and the time limit of a call of an interactive operation, which is the
 * time a person has for their own step (`timeouts.interactionMs`), so that
 * the runtime never ends a step the person is still given time for.
 */
export function runtimeBounds(bounds: HostBounds | undefined, interactionMs: number): HostBounds & Pick<HostConfig, 'interactiveTimeoutMs'> {
  return { ...bounds, interactiveTimeoutMs: interactionMs };
}

class AppServer {
  readonly agentToken: string | undefined;
  /** When a page last sent something the person did, by `Date.now()`; 0 before any. */
  lastActed = 0;
  private readonly agentSecret: Secret | undefined;
  private readonly source: LoadedSource;
  /** The bytes of the pictures this run's definitions carry, then those of the asset source, checked against each entry. */
  private readonly pictures: AssetBytes;
  /**
   * What the file Download writes holds besides the app, for the words under
   * the button: worked out once for this run, and again at the next reading
   * when working it out failed.
   */
  private readonly downloadHolds = keptUnlessFailed<DownloadHolds>(() =>
    this.downloadFile().then((f) => ({
      included: f.included,
      ...(f.designs > 0 ? { designs: f.designs } : {}),
      ...(f.catalogs.length > 0 ? { catalogs: f.catalogs } : {}),
      ...(f.notCarried === undefined ? {} : { notCarried: f.notCarried }),
    })),
  );
  /** The parts whose definition came with the file, by path joined with dots: the page is told so with their requests. */
  private readonly carried: ReadonlySet<string>;
  private readonly data: AppData;
  private readonly assembled: Assembled;
  private readonly limits: RunLimits;
  private readonly log: (line: string, kind?: LogKind) => void;
  /** What could not be drawn on the screens sent to the pages of this start, for the log. */
  private readonly problems: ScreenProblems;
  private readonly requests: HostRequests;
  /** The words of the last upload refused for each person, which a step that person has open fails with. */
  private readonly refusedUploads = new Map<string, string>();
  readonly seats: Seat[] = [];
  private readonly connections = new Map<string, Connection>();
  /** The pages served from each presenter, with the number of views each shows. */
  private readonly pageViews = new WeakMap<LocalSession, PageViews>();
  private readonly agentSessions = new Map<string, AgentSession>();
  /** Requests at the agent endpoint under way now. */
  private agentRequests = 0;
  /** Agent sessions being started now, not open yet: they hold their place among `limits.agentSessions`. */
  private agentStarting = 0;
  /** The people whose access was taken away during this run: none of their addresses answers again. */
  private readonly withoutAccess = new Set<string>();
  private readonly statics: Map<string, { type: string; body: Buffer }>;
  private readonly approvalMs: number;
  private readonly agent: Principal | undefined;
  readonly agentFor: Person | undefined;
  private readonly agentOptions: AgentOptions | undefined;
  private readonly developer: boolean;
  /** Whether a page's result waits until the data directory holds what was changed. */
  private readonly writeBeforeResult: boolean;
  private readonly appName: string;
  private listening: Listening | undefined;
  /** The listener this app serves on, once it listens or was handed one. */
  listener: Listener | undefined;
  /** This start's run number on its listener, in the page's data and the first event of every stream. */
  private readonly run: number;
  /** Responses this app server is answering now, ended when it closes in place. */
  private readonly answering = new Set<ServerResponse>();
  /** Set when the app closes in order that another serves in its place. */
  private inPlace = false;
  /** Set when `close` was called while another app was being started in this one's place. */
  stopAsked = false;
  /** Set once an app started in this one's place serves: closing this one then changes nothing. */
  handedOver = false;
  /**
   * Set once what an app started in this one's place takes over was taken:
   * from then on nothing acts on this app, since an access ended now would
   * not hold in the app that serves in its place. `'failed'` once that start
   * failed.
   */
  private replacement: 'starting' | 'failed' | undefined;
  private checks: ReturnType<typeof headerChecks> | undefined;
  /** Whether the instance is set up: the owner's load succeeded, or it resumed with no session. */
  private setUp = false;
  private delegation: Delegation | undefined;
  private readonly serves: Surface[];
  private readonly pageGraceMs: number;
  private closing: Promise<void> | undefined;
  private started: Promise<void> | undefined;
  private resolveClosed!: () => void;
  readonly closed: Promise<void>;
  private resolveReady!: (r: ReadyResult) => void;
  readonly ready: Promise<ReadyResult>;
  /** Set when the agent could not be set up: the endpoint then answers as for an app that serves none. */
  private agentOff = false;
  private readonly closeMs: number;
  private readonly headersMs: number;
  private readonly headersCheckMs: number;
  /** Counts the person's acts and pages connecting, so that the page acted in most recently can be told. */
  private order = 0;
  /** Longest text read from a person's clipboard, as the clipboard provider takes it. */
  private readonly maxClipboardText: number;
  /** The notifications kept for each person, written to the data directory (see notifications.ts). */
  private readonly notifications: NotificationStore;
  /** Notifications that arrived for each person and go to their pages together once `NOTICE_GATHER_MS` has passed. */
  private readonly gathering = new Map<string, { ids: string[]; timer: ReturnType<typeof setTimeout> }>();
  private stopNotices: (() => void) | undefined;

  constructor(parts: {
    source: LoadedSource;
    data: AppData;
    script: string;
    limits: RunLimits;
    log: (line: string, kind?: LogKind) => void;
    approvalMs: number;
    interactionMs: number;
    agent: Principal | undefined;
    agentFor: Person | undefined;
    agentOptions: AgentOptions | undefined;
    clock: Clock | undefined;
    online: boolean;
    pageGraceMs: number;
    developer: boolean;
    bounds: HostBounds | undefined;
    writeBeforeResult?: boolean;
    closeMs?: number;
    headersMs?: number;
    headersCheckMs?: number;
    takeover?: Takeover;
    clipboard?: 'device' | 'memory';
    keptInside?: boolean;
  }) {
    const takeover = parts.takeover;
    this.source = parts.source;
    this.pictures = new AssetBytes(new Map(parts.source.assetBytes ?? []), parts.source.assetSource);
    this.carried = carriedParts(parts.source.linked);
    if (takeover !== undefined) {
      const l = takeover.listener.listening;
      this.listener = takeover.listener;
      this.listening = l;
      this.checks = headerChecks(() => l.host, () => l.origin);
      // The owner's access cannot be taken away, so the owner is always admitted.
      for (const id of takeover.withoutAccess) if (id !== this.source.people[0]?.id) this.withoutAccess.add(id);
    }
    this.run = takeover?.listener.nextRun() ?? 1;
    this.data = parts.data;
    this.limits = parts.limits;
    this.log = parts.log;
    this.problems = new ScreenProblems(parts.source.linked, parts.log, parts.clock ?? new SystemClock());
    this.approvalMs = parts.approvalMs;
    this.agent = parts.agent;
    this.agentFor = parts.agentFor;
    this.agentOptions = parts.agentOptions;
    this.pageGraceMs = parts.pageGraceMs;
    this.developer = parts.developer;
    this.writeBeforeResult = parts.writeBeforeResult === true;
    this.closeMs = parts.closeMs ?? DEFAULT_CLOSE_MS;
    this.headersMs = parts.headersMs ?? DEFAULT_HEADERS_MS;
    this.headersCheckMs = parts.headersCheckMs ?? DEFAULT_HEADERS_CHECK_MS;
    this.serves = servedSurfaces(this.source, { visual: true, agent: this.agent !== undefined });
    if (this.agent !== undefined) {
      this.agentToken = takeover?.agentToken ?? randomBytes(32).toString('base64url');
      this.agentSecret = new Secret(this.agentToken);
    }
    const meta = (this.source.definition as { meta?: { name?: unknown; icon?: unknown } }).meta ?? {};
    // The app's name as the person in front of this host reads it (the host's own languages), until a page says its own:
    // the page's first title, its manifest and the host's words to a person. Cleaned as the terminal cleans text from a definition.
    const ownName = shownIn(this.source.definition, hostPlace(this.source.languages)).name;
    this.appName = terminalText(ownName, 120).trim() || 'App';
    const icon = typeof meta.icon === 'string' ? meta.icon : null;
    const fonts = fontFiles();
    this.statics = new Map([
      ['app.js', { type: 'text/javascript; charset=utf-8', body: Buffer.from(parts.script, 'utf8') }],
      ['app.css', { type: 'text/css; charset=utf-8', body: Buffer.from(PAGE_CSS, 'utf8') }],
      ['manifest.webmanifest', { type: 'application/manifest+json; charset=utf-8', body: Buffer.from(manifestJson(this.appName), 'utf8') }],
      ['icon.svg', { type: 'image/svg+xml', body: Buffer.from(iconSvg(icon), 'utf8') }],
      ...[...fonts].map(([name, body]) => [`oad/fonts/${name}`, { type: 'font/woff2', body }] as [string, { type: string; body: Buffer }]),
    ]);
    const sections = sectionsOf(this.source.definition);
    for (const person of this.source.people) {
      // A person whose access ended while the app ran has no address in an app started in its place.
      if (!person.owner && this.withoutAccess.has(person.id)) continue;
      for (const device of person.devices) {
        // A seat's token and mark are made together, each from its own random bytes, and travel together.
        const keys = takeover?.tokens.get(seatKey(person.id, device)) ?? { token: newSecret(), mark: newSecret() };
        const token = keys.token;
        const data: PageData = { name: ownName, id: (this.source.definition as { id?: unknown }).id as string, icon, sections, form: surfaceForm(this.source.definition), you: person.id, developer: this.developer, run: this.run, mark: keys.mark };
        this.seats.push({
          person,
          device,
          token,
          mark: keys.mark,
          secret: new Secret(token),
          page: Buffer.from(pageHtml(this.appName, data), 'utf8'),
          pages: new Map(),
          state: 'idle',
          status: { type: 'status', state: 'loading' },
          chain: Promise.resolve(),
          visualOpen: false,
          disposing: false,
          requests: 0,
          uploads: 0,
        });
      }
    }
    this.closed = new Promise((r) => (this.resolveClosed = r));
    this.ready = new Promise((r) => (this.resolveReady = r));
    this.requests = new HostRequests({
      maxPending: this.limits.pendingRequests,
      connected: (person) => this.pagesOf(person).length,
      send: (person, m) => {
        const text = JSON.stringify(m);
        for (const conn of this.pagesOf(person)) this.send(conn, 'host', text);
      },
      sendTo: (person, page, m) => {
        const conn = this.pagesOf(person).find((c) => c.id === page);
        if (conn === undefined) return false;
        this.send(conn, 'host', JSON.stringify(m));
        return !conn.closed;
      },
      log: this.log,
    });
    this.maxClipboardText = CLIPBOARD_MAX_TEXT;
    // The position and the clipboard are those of the device a page of the person is open on, asked through that page.
    const devices = pageDevices({
      requests: this.requests,
      pageFor: (person, what) => this.pageFor(person, what),
      appName: this.appName,
      timeoutMs: parts.interactionMs,
      maxText: this.maxClipboardText,
      log: this.log,
    });
    const deviceClipboard = parts.clipboard !== 'memory';
    // Read back before anything can send one, so that a file that cannot be read stops the start before the app is assembled.
    this.notifications = new NotificationStore();
    this.data.keepNotifications(this.notifications);
    const approver: Approver = { decide: (requests, ctx) => this.approve(requests, ctx) };
    const people = this.source.people;
    this.assembled = assembleHost(this.source, this.data, {
      approver,
      interactions: pageInteractions({
        requests: this.requests,
        files: () => this.assembled.files,
        waiting: (id, person) => this.assembled.uploads.waitsFor(id, person),
        timeoutMs: parts.interactionMs,
        log: this.log,
        refusedUpload: (person) => {
          const why = this.refusedUploads.get(person);
          this.refusedUploads.delete(person);
          return why;
        },
      }),
      controls: painterControls(),
      surfaces: this.serves,
      online: parts.online,
      config: this.source.config,
      people: () => people.map((p) => p.id),
      // The runtime gives a call of an interactive operation as long as the person is given to take the step,
      // beside the bounds the host was given; the runtime reads every bound from this one value.
      bounds: runtimeBounds(parts.bounds, parts.interactionMs),
      ...(parts.clock === undefined ? {} : { clock: parts.clock }),
      // Shared among several people, the instance's optional requests are put to the owner at install, since no member can answer them.
      ...(people.length > 1 ? { askOptional: 'load' as const } : {}),
      uploads: { timeoutMs: parts.interactionMs, maxFiles: this.limits.waitingUploads, maxBytes: this.limits.waitingUploadBytes, log: this.log },
      agentSessions: this.limits.agentSessions,
      providers: {
        ...(parts.keptInside === false ? { keptInside: false } : {}),
        location: { source: devices.source },
        // The in-memory clipboard, when it is asked for, keeps the provider's own name, which says the host keeps it.
        clipboard: deviceClipboard ? { clipboard: devices.clipboard, name: DEVICE_CLIPBOARD_NAME, maxText: this.maxClipboardText } : { maxText: this.maxClipboardText },
      },
    });
    // Each notification the app sends is kept for its person and shown on their pages afterwards: the call never waits for a page.
    this.stopNotices = this.assembled.providers.reference.notify?.onNotification((n) => this.notified(n));
    this.data.audit.onAppend((record) => {
      // Access may have changed: tell the agent adapters once the grant store has finished.
      if (typeof record.kind === 'string' && (record.kind.startsWith('grant.') || record.kind === 'access')) setImmediate(() => this.refreshAgents());
    });
  }

  private pagesOf(person: string): Connection[] {
    const out: Connection[] = [];
    for (const seat of this.seats) if (seat.person.id === person && seat.state !== 'ended') out.push(...seat.pages.values());
    return out;
  }

  /**
   * The page of `person` to ask for what their device does: among their
   * pages that said they can do `what`, the one they most recently acted
   * in, and among pages they have not acted in, the one that connected
   * last. Undefined when no page of theirs said it can.
   */
  private pageFor(person: string, what: DeviceAbility): string | undefined {
    let best: Connection | undefined;
    for (const conn of this.pagesOf(person)) {
      if (conn.closed || conn.can[what] !== true) continue;
      if (best === undefined || conn.acted > best.acted || (conn.acted === best.acted && conn.opened > best.opened)) best = conn;
    }
    return best?.id;
  }

  urlOf(seat: Seat): string {
    return `${this.listening!.origin}/${seat.token}/`;
  }

  /** The app's name as the person in front of this host reads it (in the host's own languages), not cleaned. */
  get definitionName(): string {
    return shownIn(this.source.definition, this.assembled.place).name;
  }

  get agentUrl(): string {
    return `${this.listening!.origin}/mcp`;
  }

  get owner(): Person {
    return this.source.people[0]!;
  }

  /** Throws when an app was started in this one's place: nothing acts on this one any more. */
  private stillServed(): void {
    if (this.replacement === undefined) return;
    if (this.handedOver) throw new HostError('host.replaced', 'This app was replaced by an app started in its place, so nothing was done. Use the app that serves in its place.');
    if (this.replacement === 'failed') throw new HostError('host.replaced', 'This app was closed for an app to start in its place, and that start failed, so nothing was done and no app serves. Start the app anew.');
    throw new HostError('host.replaced', 'This app is being replaced by an app started in its place, so nothing was done. Use the app that serves in its place once it has started.');
  }

  /** The start of an app in this one's place failed after this one was handed over: nothing serves. */
  replacementFailed(): void {
    if (this.replacement !== undefined) this.replacement = 'failed';
  }

  setOnline(online: boolean): void {
    this.stillServed();
    if (typeof online !== 'boolean') throw new HostError('host.options', 'setOnline takes true or false.');
    if (online === this.assembled.online) return;
    this.assembled.setOnline(online);
    this.log(online ? 'the host is online again' : 'the host is offline: services cannot be reached');
  }

  deliver(alias: string, event: string, payload: unknown): number {
    this.stillServed();
    return this.assembled.deliver(alias, event, payload);
  }

  answer(alias: string, operation: string, answer: ProviderAnswer | undefined): void {
    this.stillServed();
    this.assembled.answer(alias, operation, answer);
  }

  dismiss(personId: string): void {
    this.stillServed();
    const person = typeof personId === 'string' ? this.source.people.find((p) => p.id === personId) : undefined;
    if (person === undefined) throw new HostError('host.options', 'Only one of the people of this app can be dismissed.');
    if (person.owner) throw new HostError('host.options', `The owner, ${terminalText(person.name, 80)}, set the app up and owns it, so their access cannot be taken away.`);
    const revoked = this.assembled.host.dismiss({ id: this.data.appId, instance: this.data.instance }, { id: person.id, kind: 'person' });
    this.log(revoked.length > 0 ? `${person.name}'s access was taken away while the app runs` : `${person.name} held no access to take away`);
    this.accessEnded(person, 'dismissed');
  }

  /**
   * A person's access was taken away: every address of theirs is ended at
   * once, whether a session or a page is open there or not, what waits for
   * their answer is refused, their waiting uploads are removed, and an agent
   * acting for them is served no more.
   */
  private accessEnded(person: Person, reason: string): void {
    if (this.withoutAccess.has(person.id)) return;
    this.withoutAccess.add(person.id);
    for (const seat of this.seats) if (seat.person.id === person.id) this.endSeat(seat, reason);
    this.requests.refuseAll(person.id);
    this.refusedUploads.delete(person.id);
    const removed = this.assembled.uploads.removeAll(person.id);
    if (removed > 0) this.log(`${removed} file${removed === 1 ? '' : 's'} chosen earlier and not used yet ${removed === 1 ? 'was' : 'were'} removed`);
    if (this.agentFor?.id === person.id && this.agent !== undefined && !this.agentOff) {
      this.agentOff = true;
      this.log("the agent's person no longer has access, so the agent is served no more");
      // The runtime ends the agent's sessions itself; any it has not ended by the next turn is closed here.
      setImmediate(() => {
        for (const [id, s] of [...this.agentSessions]) {
          this.agentSessions.delete(id);
          this.log("the agent's session ended, so its connection was closed");
          void s.transport.close().catch(() => {});
          void s.served.close().catch(() => {});
          void s.app.dispose().catch(() => {});
        }
      });
    }
  }

  async listen(port: number): Promise<void> {
    const listener = await Listener.open(port, { connections: this.limits.connections, headersMs: this.headersMs, headersCheckMs: this.headersCheckMs });
    this.listener = listener;
    this.serveOn(listener);
  }

  /** Serves on `listener` from now on: every request it receives is this app server's. */
  serveOn(listener: Listener): void {
    const l = listener.listening;
    this.listening = l;
    this.checks = headerChecks(() => l.host, () => l.origin);
    listener.serving = this;
  }

  /** The app's data as this app server holds it open, for checking an app started in its place. */
  get openData(): AppData {
    return this.data;
  }

  /** The source this app server serves. */
  get served(): LoadedSource {
    return this.source;
  }

  /** The agent principal served, if any. */
  get agentPrincipal(): Principal | undefined {
    return this.agent;
  }

  /** Whether this app server still serves: it was neither closed nor replaced. */
  get serving(): boolean {
    return this.closing === undefined && this.listener !== undefined && this.listener.serving === this;
  }

  /** What an app started in this one's place takes over: the tokens and marks, by person and device, who lost access, and whether it is online. */
  handover(): { tokens: Map<string, SeatKeys>; withoutAccess: ReadonlySet<string>; online: boolean } {
    this.replacement = 'starting';
    const tokens = new Map<string, SeatKeys>();
    for (const seat of this.seats) if (!this.withoutAccess.has(seat.person.id)) tokens.set(seatKey(seat.person.id, seat.device), { token: seat.token, mark: seat.mark });
    return { tokens, withoutAccess: new Set(this.withoutAccess), online: this.assembled.online };
  }

  start(): void {
    this.started = this.begin().catch((e: unknown) => {
      const error = e instanceof HostError ? e : new HostError('host.load', `The app could not be opened: ${messageOf(e)}`, { cause: e });
      this.log(`error: ${error.message.split('\n')[0]}`);
      this.resolveReady({ ok: false, error });
    });
  }

  // Starting

  /**
   * An instance that may run with nobody present starts again with no
   * session and asks nobody anything; otherwise the owner's session on their
   * first device is loaded, which asks the owner what the app needs.
   */
  private async begin(): Promise<void> {
    const ref = { id: this.data.appId, instance: this.data.instance };
    if (this.data.grants.owner(ref) !== undefined) {
      const resumed = await this.assembled.host.resume(this.source.definition, this.data.instance);
      if (this.closing !== undefined) return;
      if (resumed.ok) {
        this.log('the app is running with no page open: it holds permission to run in the background', 'unattended');
        await this.instanceSetUp();
        return;
      }
    }
    const seat = this.seats.find((s) => s.person.owner)!;
    await this.loadSeat(seat);
  }

  /** The owner's load succeeded or the instance resumed: people are admitted or dismissed, the agent is given access, and waiting pages open. */
  private async instanceSetUp(): Promise<void> {
    if (this.setUp) return;
    const notAdmitted = this.syncPeople();
    if (this.agent !== undefined && this.agentFor !== undefined) {
      try {
        this.delegation = delegateToAgent(this.data.grants, { id: this.data.appId, instance: this.data.instance }, this.source.linked, this.agentFor.principal, this.agent, this.agentOptions);
        if (this.delegation.ignored.length > 0) this.log(`the agent surface does not offer ${this.delegation.ignored.length} of the names asked for; they were left out`);
        this.log(`the agent may use ${this.delegation.actions.length} tools and read ${this.delegation.resources.length} resources`);
      } catch (e) {
        // The agent never keeps the people out: none is served, and the app opens as if none had been asked for.
        this.delegation = undefined;
        this.agentOff = true;
        this.log(`error: no agent is served: ${messageOf(e).split('\n')[0]}`);
      }
    }
    this.setUp = true;
    this.resolveReady(notAdmitted === undefined ? { ok: true } : { ok: false, error: notAdmitted });
    // Waiting pages open, and so do the owner's other devices whose page shows a decline or an unanswered sheet that no longer holds.
    for (const seat of this.seats) if (seat.state === 'waiting' || (seat.pages.size > 0 && (seat.state === 'idle' || seat.state === 'declined' || seat.state === 'unanswered'))) void this.openSeat(seat);
  }

  /**
   * Admits the people given with their roles, and dismisses anyone admitted
   * before who is no longer among them, both worked out against the owner
   * the instance holds, so a person who is listed is never dismissed. A
   * person who could not be given access is the error `ready` carries.
   */
  private syncPeople(): HostError | undefined {
    const ref = { id: this.data.appId, instance: this.data.instance };
    const owner = this.data.grants.owner(ref);
    if (owner === undefined) return undefined;
    let failure: HostError | undefined;
    const host = this.assembled.host;
    const members = this.data.grants.list({ kind: 'access', app: ref, valid: true }).filter((g) => g.holder.kind === 'person' && g.holder.id !== owner.id && g.issuer.id === owner.id);
    // Someone whose access was taken away during this run stays without it until the next start.
    const wanted = new Map(this.source.people.filter((p) => p.id !== owner.id && !this.withoutAccess.has(p.id)).map((p) => [p.id, p]));
    for (const m of members) {
      if (wanted.has(m.holder.id)) continue;
      host.dismiss(ref, { id: m.holder.id, kind: 'person' });
      this.log(`${m.holder.id} is no longer one of the people of this app, so their access was taken away`);
    }
    for (const p of wanted.values()) {
      const held = members.find((m) => m.holder.id === p.id);
      const roles = p.roles ?? [];
      if (held !== undefined && sameRoles(held.roles as string[] | undefined, roles)) continue;
      try {
        host.admit(ref, p.principal, { roles });
        this.log(`${p.name} was given access${roles.length > 0 ? ` with the roles ${roles.join(', ')}` : ''}`);
      } catch (e) {
        this.log(`error: ${p.name} could not be given access: ${messageOf(e)}`);
        failure ??= new HostError('host.load', `${terminalText(p.name, 80)} could not be given access: ${messageOf(e)}`, { cause: e });
      }
    }
    return failure;
  }

  // Sessions

  private setStatus(seat: Seat, status: Record<string, unknown>): void {
    seat.status = { type: 'status', ...status };
    const text = JSON.stringify(seat.status);
    for (const conn of seat.pages.values()) this.send(conn, 'host', text);
  }

  /** Opens (or joins) the session of a seat whose page connected. */
  private openSeat(seat: Seat): Promise<void> {
    if (this.closing !== undefined) return Promise.resolve();
    switch (seat.state) {
      case 'ready':
        return this.startPresenter(seat);
      case 'idle':
      case 'failed':
      case 'waiting':
      case 'unanswered':
      case 'declined':
        if (!this.setUp && !seat.person.owner) {
          if (seat.state !== 'waiting') {
            seat.state = 'waiting';
            this.setStatus(seat, { state: 'waiting', owner: this.owner.name });
          }
          return Promise.resolve();
        }
        if (!this.setUp && seat.person.owner && this.seats.some((s) => s.person.owner && s.state === 'loading')) {
          // The owner's first load is under way on another device; this one opens once it is set up.
          seat.state = 'waiting';
          this.setStatus(seat, { state: 'loading' });
          return Promise.resolve();
        }
        return this.loadSeat(seat);
      default:
        return Promise.resolve();
    }
  }

  private async loadSeat(seat: Seat, allow?: string[]): Promise<void> {
    seat.state = 'loading';
    seat.declined = undefined;
    this.setStatus(seat, { state: 'loading' });
    const owner = seat.person.owner;
    seat.given = seat.place ?? this.assembled.place;
    const result: LoadResult = await loadInstance(this.assembled, this.source, this.data, {
      principal: seat.person.principal,
      device: seat.device,
      // The place of the newest page here, when one connected; the owner's session loaded as the host starts has the host's own.
      ...(seat.place === undefined ? {} : { place: seat.place }),
      ...(allow === undefined ? {} : { allow }),
      ...(owner && seat.person.roles !== undefined ? { ownerRoles: seat.person.roles } : {}),
    });
    if (this.closing !== undefined || (seat.state as SeatState) === 'ended') {
      if (result.ok) await result.app.dispose().catch(() => {});
      return;
    }
    if (!result.ok) {
      if (result.declined !== undefined) {
        seat.state = 'declined';
        seat.declined = result.declined;
        this.setStatus(seat, { state: 'declined', declined: jsonCopy(result.declined, 4 * 1024 * 1024) ?? { requests: [], others: true } });
      } else if (leftUnanswered(result, owner)) {
        // Closing the sheet decides nothing: the app stays closed for now, and the sheet can be shown again.
        seat.state = 'unanswered';
        this.setStatus(seat, { state: 'unanswered' });
      } else {
        seat.state = 'failed';
        // A person without access is told so in a person's words, never the runtime's; other failures keep the runtime's words.
        const words = !owner && result.error.code === 'instance.forbidden' ? `You do not have access to ${this.appName}. ${terminalText(this.owner.name, 80)} set it up here; ask them for access.` : result.error.message.split('\n')[0];
        this.setStatus(seat, { state: 'failed', message: words });
      }
      this.log(`a session did not open for ${seat.person.name}: ${result.error.message.split('\n')[0]}`);
      if (owner && !this.setUp) {
        const error = loadFailure(result);
        this.resolveReady({ ok: false, error });
      }
      return;
    }
    const app = result.app;
    seat.app = app;
    seat.disposing = false;
    app.onEnd((end) => this.seatEnded(seat, app, end.reason));
    // A page that connected while the session loaded may have said another place.
    this.followPlace(seat);
    seat.state = 'ready';
    this.log(`a session opened for ${seat.person.name}`);
    if (owner && !this.setUp) await this.instanceSetUp();
    this.setStatus(seat, { state: 'ready' });
    if (seat.pages.size > 0) await this.startPresenter(seat);
    else this.pagesChanged(seat);
  }

  /** The presenter and the visual surface follow the seat's pages: open while one is connected. */
  private startPresenter(seat: Seat): Promise<void> {
    seat.chain = seat.chain
      .then(async () => {
        const app = seat.app;
        if (app === undefined || seat.state !== 'ready' || seat.pages.size === 0 || this.closing !== undefined) return;
        // The `open` rules run in the place of the page that opens the app.
        this.followPlace(seat);
        if (!seat.visualOpen && this.serves.includes('visual')) {
          seat.visualOpen = true;
          this.log(`the app is open on a page for ${seat.person.name}`);
          await app.open('visual');
        }
        if (seat.presenter === undefined) {
          const files = this.assembled.files;
          seat.presenter = createSession(app, {
            registry: this.source.registry,
            controls: painterControls(),
            acceptFiles: (list) => Array.isArray(list) && list.every((f) => files.owns(f, app.ref)),
          });
        }
        for (const conn of seat.pages.values()) this.attachView(conn);
      })
      .catch((e: unknown) => this.log(`error: the app's page could not be opened: ${messageOf(e)}`));
    return seat.chain;
  }

  /**
   * A living session follows the place of the newest page of its seat: where
   * its zone or language is not that place's, the runtime is told the change,
   * and everything that reads `env` is evaluated again. The place reaches
   * this session only.
   */
  private followPlace(seat: Seat): void {
    const app = seat.app;
    const place = seat.place;
    if (app === undefined || place === undefined || seat.state === 'ended') return;
    let env: Record<string, unknown>;
    try {
      env = app.snapshot().env as Record<string, unknown>;
    } catch {
      return;
    }
    // An app with `localization` shows a locale of its own in `env.locale` (the one its texts are formatted in), so
    // there the locale the session was given is what is compared; so are the languages and the chosen language.
    const given = seat.given ?? this.assembled.place;
    let localized = false;
    try {
      localized = app.language().language !== null;
    } catch {
      localized = false;
    }
    const languages = languagesOf(place);
    const before = languagesOf(given);
    const saidLanguages = place.languages !== undefined || given.languages !== undefined;
    const patch = {
      ...(env['timezone'] === place.timezone ? {} : { timezone: place.timezone }),
      ...((localized ? given.locale : env['locale']) === place.locale ? {} : { locale: place.locale }),
      ...(saidLanguages && (languages.length !== before.length || languages.some((l, i) => l !== before[i])) ? { languages } : {}),
      ...((given.language ?? null) === (place.language ?? null) ? {} : { language: place.language ?? null }),
    };
    seat.given = place;
    if (Object.keys(patch).length === 0) return;
    try {
      app.setEnvironment(patch);
    } catch (e) {
      this.log(`error: the place of a page could not be given to its session: ${messageOf(e)}`);
    }
  }

  /** Ends a seat's session after its last page has gone (and the grace period after it). */
  private stopSeat(seat: Seat): Promise<void> {
    seat.chain = seat.chain
      .then(async () => {
        if (seat.pages.size > 0 || seat.graceTimer !== undefined) return;
        const app = seat.app;
        const presenter = seat.presenter;
        seat.presenter = undefined;
        await presenter?.dispose().catch(() => {});
        if (app === undefined || seat.state !== 'ready') return;
        let background = false;
        try {
          background = app.grants().some((r) => r.status === 'held' && r.request?.traits?.background === true);
        } catch {
          background = false;
        }
        seat.disposing = true;
        if (seat.visualOpen) {
          seat.visualOpen = false;
          await app.close('visual').catch(() => {});
        }
        await app.dispose().catch(() => {});
        seat.app = undefined;
        seat.state = 'idle';
        seat.status = { type: 'status', state: 'loading' };
        this.log(`no page is open for ${seat.person.name} on ${seat.device}, so their session there closed`);
        if (background && this.seats.every((s) => s.app === undefined) && this.agentSessions.size === 0) {
          this.log('the app is running with no page open: it holds permission to run in the background', 'unattended');
        }
      })
      .catch((e: unknown) => this.log(`error: a session could not be closed: ${messageOf(e)}`));
    return seat.chain;
  }

  /**
   * The runtime ended a seat's session: its pages are told once, then its
   * streams end (which frees their places), its presenter goes and its grace
   * timer is cleared, and every later request at its address gets the one 404.
   * When the end means the person no longer has access (`access`,
   * `dismissed`), every address of that person is ended so, not only this one.
   */
  private seatEnded(seat: Seat, app: App, reason: string): void {
    if (seat.app !== app || seat.disposing) return;
    // An end that means the person no longer has access ends every address of theirs; any other ends this one.
    if (reason === 'access' || reason === 'dismissed') this.accessEnded(seat.person, reason);
    else this.endSeat(seat, reason);
  }

  /** Ends one address: see `seatEnded`. Its session, when one is open and still running, is disposed of. */
  private endSeat(seat: Seat, reason: string): void {
    if (seat.state === 'ended') return;
    const app = seat.app;
    seat.app = undefined;
    seat.state = 'ended';
    seat.visualOpen = false;
    if (seat.graceTimer !== undefined) {
      clearTimeout(seat.graceTimer);
      seat.graceTimer = undefined;
    }
    this.log(app !== undefined ? `the session of ${seat.person.name} on ${seat.device} ended (${reason})` : `the address of ${seat.person.name} on ${seat.device} was ended (${reason})`);
    this.setStatus(seat, { state: 'ended', reason });
    // After whatever is opening or closing the session now, and after the presenter's last tree, which carries the end, has gone out.
    seat.chain = seat.chain.then(async () => {
      await new Promise((r) => setImmediate(r));
      for (const conn of [...seat.pages.values()]) this.drop(conn);
      const presenter = seat.presenter;
      seat.presenter = undefined;
      await presenter?.dispose().catch(() => {});
      if (app !== undefined) {
        seat.disposing = true;
        await app.dispose().catch(() => {});
      }
    });
  }

  /** Follows a seat's pages connecting or going away. */
  private pagesChanged(seat: Seat): void {
    if (this.closing !== undefined) return;
    if (seat.pages.size > 0) {
      if (seat.graceTimer !== undefined) {
        clearTimeout(seat.graceTimer);
        seat.graceTimer = undefined;
      }
      void this.openSeat(seat);
      return;
    }
    if (seat.state !== 'ready' || seat.graceTimer !== undefined) return;
    // A session no page has opened yet (the owner's, loaded as the host starts) waits for one.
    if (!seat.visualOpen && seat.presenter === undefined) return;
    if (this.pageGraceMs === 0) {
      void this.stopSeat(seat);
      return;
    }
    seat.graceTimer = setTimeout(() => {
      seat.graceTimer = undefined;
      void this.stopSeat(seat);
    }, this.pageGraceMs);
    seat.graceTimer.unref();
  }

  // Requests to a person

  private async approve(requests: ApprovalRequest[], ctx: ApprovalContext): Promise<Record<string, Decision>> {
    const asked = Array.isArray(requests) ? requests : [];
    const person = personIdOf(ctx?.principal);
    if (person === undefined || !this.source.people.some((p) => p.id === person)) return {};
    const name = this.source.people.find((p) => p.id === person)!.name;
    // As the app opens, the person is waited for; at any other moment they are present, or not asked.
    const waitForPage = ctx.moment === undefined || ctx.moment === 'load' || ctx.moment === 'update';
    // Shared among several people, the optional requests put as the app opens are the instance's, to the owner;
    // a person's own optional requests stay unanswered until their own act first needs them, as with one person.
    const list = waitForPage && this.source.people.length > 1 ? asked.filter((r) => r.required || r.personal !== true) : asked;
    if (list.length === 0) return {};
    this.log(`asking ${name} to review ${list.length} permission${list.length === 1 ? '' : 's'} in the browser`);
    const message = {
      requests: jsonCopy(markCarried(list, this.carried), 4 * 1024 * 1024) ?? [],
      app: jsonCopy(ctx.app, 4096),
      principal: principalOf(ctx.principal),
      meta: ctx.meta ?? { name: '', description: '' },
      ...(ctx.moment === undefined ? {} : { moment: ctx.moment }),
    };
    const refusal: Record<string, Decision> = {};
    const decisions = await this.requests.ask(person, 'approve', message, {
      timeoutMs: this.approvalMs,
      waitForPage,
      refusal,
      validate: (raw) => validateDecisions(list, raw, (n) => this.log(`an answer to a permission review held ${n} value${n === 1 ? '' : 's'} that ${n === 1 ? 'is' : 'are'} neither a decline nor a narrowing of the request, so ${n === 1 ? 'it stays' : 'they stay'} unanswered`)),
    });
    if (decisions === refusal) {
      this.log(`the permission review was not answered by ${name}, so nothing was decided`);
      return decisions;
    }
    const given = Object.values(decisions).filter((d) => d !== false).length;
    const declined = Object.keys(decisions).length - given;
    const open = list.length - given - declined;
    this.log(`permissions reviewed by ${name}: ${given} given, ${declined} declined${open > 0 ? `, ${open} left unanswered` : ''}`);
    return decisions;
  }

  private refreshAgents(): void {
    for (const s of this.agentSessions.values()) {
      try {
        s.served.refresh();
      } catch {
        // The next request reflects the change anyway.
      }
    }
  }

  // Pages

  private send(conn: Connection, event: string, data: string): void {
    if (conn.closed) return;
    if (conn.res.writableLength > MAX_STREAM_BUFFER) {
      // A page that does not keep up is dropped; it reconnects and starts from the current tree.
      this.drop(conn);
      return;
    }
    conn.res.write(`event: ${event}\ndata: ${data}\n\n`);
  }

  private attachView(conn: Connection): void {
    const presenter = conn.seat.presenter;
    if (presenter === undefined || conn.view !== undefined || conn.closed) return;
    const transport: ViewTransport = {
      // A result is the session's message that starts with its type after the version, as the protocol writes it.
      send: (text) => {
        // A screen is the page's tree as the session has it now: its problems are counted from the list it already holds.
        if (text.startsWith('{"v":2,"type":"tree"') && !conn.closed) this.countScreen(conn);
        if (this.writeBeforeResult && text.startsWith('{"v":2,"type":"result"')) void this.data.written().then(() => this.send(conn, 'view', text));
        else this.send(conn, 'view', text);
      },
      listen: (handler) => {
        conn.handler = handler;
        return () => {
          if (conn.handler === handler) conn.handler = undefined;
        };
      },
    };
    let pages = this.pageViews.get(presenter);
    if (pages === undefined) {
      pages = new PageViews(presenter);
      this.pageViews.set(presenter, pages);
    }
    conn.page = pages.page();
    conn.view = serveSession(conn.page, transport, { maxMessageLength: 65536, maxPending: 64 });
  }

  /** Counts the screen a page is sent now, by the diagnostics of its tree. */
  private countScreen(conn: Connection): void {
    try {
      this.problems.screen(conn.page?.current().diagnostics);
    } catch {
      // Counting changes nothing for the page.
    }
  }

  private drop(conn: Connection): void {
    if (conn.closed) return;
    conn.closed = true;
    clearInterval(conn.heartbeat);
    try {
      conn.view?.close();
      conn.page?.close();
    } catch {
      // Already closed.
    }
    this.connections.delete(conn.id);
    conn.seat.pages.delete(conn.id);
    // What was asked of this page's device is refused: no other page answers for it.
    this.requests.pageGone(conn.id);
    try {
      conn.res.end();
    } catch {
      // The socket is gone.
    }
    if (this.closing === undefined) {
      this.log(`a page disconnected for ${conn.seat.person.name} (${conn.seat.pages.size} open)`);
      this.pagesChanged(conn.seat);
    }
  }

  /**
   * The largest answer an address may send: the usual bound, or, while a
   * page there is asked for what is on its clipboard, room for the longest
   * text the clipboard provider takes, written out as JSON.
   */
  private answerBytes(seat: Seat): number {
    for (const conn of seat.pages.values()) {
      if (this.requests.waitingAt(conn.id).some((m) => (m['device'] as { what?: unknown } | undefined)?.what === 'paste')) return Math.max(this.limits.bodyBytes, 6 * this.maxClipboardText + 4096);
    }
    return this.limits.bodyBytes;
  }

  /** What the addresses of everyone but the owner hold together, so that no member can keep the owner out. */
  private membersHold(count: (seat: Seat) => number): number {
    let n = 0;
    for (const seat of this.seats) if (!seat.person.owner) n += count(seat);
    return n;
  }

  /**
   * Counts a request other than an event stream while it is under way at its
   * address. Refused with 503 when the address holds as many as it may, or
   * when the people other than the owner hold as many as they may together.
   */
  private admitRequest(seat: Seat, res: ServerResponse): boolean {
    if (seat.requests >= this.limits.requestsPerAddress || (!seat.person.owner && this.membersHold((s) => s.requests) >= this.limits.requests)) {
      plain(res, 503, 'Too many requests are under way at this address. Try again in a moment.');
      return false;
    }
    seat.requests++;
    res.once('close', () => seat.requests--);
    return true;
  }

  /** One line of the log for what a page said it can do. */
  private logAbilities(conn: Connection): void {
    const said = (['position', 'clipboardWrite', 'clipboardRead', 'notify'] as const).filter((k) => conn.can[k]);
    this.log(`a page of ${conn.seat.person.name} can ${said.length === 0 ? 'do none of position, copy, paste and showing notifications' : said.map((k) => DEVICE_LOG_WORDS[k]).join(', ')}`);
  }

  private openStream(seat: Seat, req: IncomingMessage, res: ServerResponse, can: PageAbilities = NO_ABILITIES, said: Partial<Place> = {}): void {
    if (seat.pages.size >= this.limits.streamsPerAddress || (!seat.person.owner && this.membersHold((s) => s.pages.size) >= this.limits.streams)) {
      plain(res, 503, 'Too many pages are open for this app. Close one and reload.');
      return;
    }
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    const conn: Connection = {
      id: randomUUID(),
      seat,
      res,
      closed: false,
      // What the page said in the address of its stream is known before anything is done for it; nothing, unless it said.
      can,
      acted: 0,
      opened: ++this.order,
      heartbeat: setInterval(() => {
        if (!conn.closed) res.write(': keep-alive\n\n');
      }, HEARTBEAT_MS),
    };
    conn.heartbeat.unref();
    this.connections.set(conn.id, conn);
    seat.pages.set(conn.id, conn);
    req.on('close', () => this.drop(conn));
    res.on('error', () => this.drop(conn));
    // The newest page here sets the place of the session here; a page that says nothing has the host's own, as before.
    const place = placeOf(said, this.assembled.place);
    const moved = seat.place !== undefined && !samePlace(seat.place, place);
    seat.place = place;
    // The mark proves the stream the host's; the run number tells a page that connects again whether the app it loaded is the one that serves now.
    // The place is the one the host holds for the session here, which the page paints with.
    // For an app with `localization`, `shown` is the language the session here shows the app in and the app's name in
    // it, so the page names the app and turns its frame before the session has opened.
    const shown = this.shownFor(place);
    this.send(conn, 'connection', JSON.stringify({ id: conn.id, run: this.run, mark: seat.mark, place, ...(shown === undefined ? {} : { shown }) }));
    if (moved) {
      // The other pages here paint with the place the session now runs in.
      const text = JSON.stringify({ type: 'place', ...place, ...(shown === undefined ? {} : { shown }) });
      for (const other of seat.pages.values()) if (other !== conn) this.send(other, 'host', text);
    }
    this.followPlace(seat);
    this.send(conn, 'host', JSON.stringify(seat.status));
    if (seat.state !== 'ended') for (const m of this.requests.waiting(seat.person.id)) this.send(conn, 'host', JSON.stringify(m));
    // A page that shows notifications is shown, as it connects, every one not seen yet.
    if (seat.state !== 'ended' && can.notify) this.sendUnseen(conn);
    this.log(`a page connected for ${seat.person.name} (${seat.pages.size} open)`);
    if (can !== NO_ABILITIES) this.logAbilities(conn);
    this.pagesChanged(seat);
  }

  /** What a page is told of the language a session in `place` shows the app in; undefined for an app without `localization`. */
  private shownFor(place: Place): ShownIn | undefined {
    const shown = shownIn(this.source.definition, place);
    return shown.language === null ? undefined : shown;
  }

  /**
   * The language this person chose for the app on this device, said by one of
   * their pages: a tag checked as a page's languages are (the runtime takes it
   * only when it is one of the app's own), or null to follow their own
   * languages again. The session here is moved to it, and every page here is
   * told, as for a place said on a stream; the page that said it keeps it and
   * says it in the address of every stream it opens after.
   */
  private chooseLanguage(seat: Seat, v: Record<string, unknown>, res: ServerResponse): void {
    const raw = v['language'];
    const chosen = raw === null ? null : typeof raw === 'string' ? localeSaid(raw) : undefined;
    if (chosen === undefined) return plain(res, 400, 'Send a language tag, or null.');
    const { language: _before, ...rest } = seat.place ?? this.assembled.place;
    const place: Place = chosen === null ? rest : { ...rest, language: chosen };
    const moved = seat.place === undefined || !samePlace(seat.place, place);
    seat.place = place;
    this.followPlace(seat);
    const shown = this.shownFor(place);
    if (moved) {
      const text = JSON.stringify({ type: 'place', ...place, ...(shown === undefined ? {} : { shown }) });
      for (const page of seat.pages.values()) this.send(page, 'host', text);
    }
    json(res, 200, { place, ...(shown === undefined ? {} : { shown }) });
  }

  // Routing

  /** The seat whose token begins the path. Every seat's token is compared, in constant time each. */
  private seatOf(segment: string | undefined): Seat | undefined {
    let found: Seat | undefined;
    for (const seat of this.seats) if (seat.secret.matches(segment) && found === undefined) found = seat;
    return found;
  }

  handle(req: IncomingMessage, res: ServerResponse): void {
    // Counted while it is answered, so that closing in place ends every one of them before another app serves.
    this.answering.add(res);
    res.once('close', () => this.answering.delete(res));
    if (this.closing !== undefined || this.checks === undefined || !this.checks(req)) return notFound(res);
    const target = req.url ?? '';
    if (!target.startsWith('/') || target.length > 4096 || target.includes('?') || target.includes('#')) return notFound(res);
    if (target === '/mcp') {
      if (this.agentSecret === undefined || this.agentOff) return notFound(res);
      void this.mcp(req, res).catch((e: unknown) => {
        this.log(`error: an agent request failed: ${messageOf(e)}`);
        if (!res.headersSent) json(res, 500, { jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
        else res.destroy();
      });
      return;
    }
    const segments = target.split('/');
    if (segments.length < 3) return notFound(res);
    const seat = this.seatOf(segments[1]);
    if (seat === undefined) return notFound(res);
    // A session the runtime ended leaves nothing served at its address.
    if (seat.state === 'ended') return notFound(res);
    const rest = segments.slice(2);
    const method = req.method;
    const route = rest.join('/');
    // An event stream is counted as a page; every other request while it is under way, so that no address can hold the connections open.
    // What follows what the page can do is its place: checked, and ignored where it does not pass, never a reason to refuse the stream.
    const stream = method === 'GET' && rest[0] === 'events' && (rest.length <= 2 || rest[1] !== '');
    if (!stream && !this.admitRequest(seat, res)) return;
    if (method === 'GET') {
      if (rest.length === 1 && rest[0] === '') return this.page(seat, res);
      if (this.statics.has(route)) {
        const s = this.statics.get(route)!;
        res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': s.type, 'Content-Length': String(s.body.byteLength) });
        res.end(s.body);
        return;
      }
      if (route === 'events') return this.openStream(seat, req, res);
      if (stream) {
        // A page that says what it can do says it here, so that it is known before the app does anything for the page; so is its place.
        const can = abilitiesSaid(rest[1]!);
        return can === undefined ? notFound(res) : this.openStream(seat, req, res, can, rest.length > 2 ? placeSaid(rest.slice(2)) : {});
      }
      if (rest.length >= 2 && rest[0] === 'files' && isAssetSegment(rest[rest.length - 1]!)) {
        void this.picture(seat, rest.slice(1, -1), rest[rest.length - 1]!, res).catch((e: unknown) => {
          this.log(`error: a picture could not be served: ${messageOf(e)}`);
          if (!res.headersSent) notFound(res);
          else res.destroy();
        });
        return;
      }
      if (rest.length === 2 && rest[0] === 'files') return this.file(seat, rest[1]!, res);
      if (route === 'download') {
        void this.download(seat, res).catch((e: unknown) => {
          this.log(`error: the definition could not be given: ${messageOf(e)}`);
          if (!res.headersSent) plain(res, 500, 'The definition could not be given.');
          else res.destroy();
        });
        return;
      }
      return notFound(res);
    }
    if (method === 'POST') {
      const kind = rest.length === 2 && (rest[0] === 'view' || rest[0] === 'device') ? rest[0] : rest.length === 1 && ['answer', 'upload', 'info', 'reopen', 'notifications', 'language'].includes(rest[0]!) ? rest[0]! : undefined;
      if (kind === undefined) return notFound(res);
      if (!isJsonContentType(req.headers['content-type'])) return plain(res, 415, 'Send JSON.');
      void this.post(seat, kind, rest[1], req, res).catch((e: unknown) => {
        this.log(`error: a request failed: ${messageOf(e)}`);
        if (!res.headersSent) plain(res, 500, 'The request failed.');
      });
      return;
    }
    return notFound(res);
  }

  private page(seat: Seat, res: ServerResponse): void {
    const origins = egressOrigins(this.source.linked)
      .map((o) => o.origin)
      .filter((o): o is string => typeof o === 'string');
    // The mark and the run prove the page the host's to a page that looks for its app at this address.
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': String(seat.page.byteLength), 'Content-Security-Policy': pageCsp(origins), [MARK_HEADER]: seat.mark, [RUN_HEADER]: String(this.run) });
    res.end(seat.page);
  }

  /** The name the definition is saved under: the app's id, kept to letters, digits, dots, hyphens and underscores, then `.oad.json`. */
  private downloadName(): string {
    const id = (this.source.definition as { id?: unknown }).id;
    const stem = (typeof id === 'string' ? id : '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+/, '').slice(0, 64).replace(/[.-]+$/, '');
    return `${stem === '' ? 'app' : stem}.oad.json`;
  }

  /**
   * The file Download writes: the app's definition as the host loaded it,
   * with its pictures inside (the `data` of each asset put back from the
   * bytes the load took out and from the asset source, each checked against
   * its entry, `assets` written after the other members), in the carried form
   * core's `withIncluded` writes: `included` holds a copy of every definition
   * its references reach and of each design system they name, each copy with
   * its pictures as far as the host holds their bytes, so that the file opens
   * alone. A picture the host holds no bytes for stays an entry without
   * `data`. When the carried form cannot be written (`withIncluded` names a
   * problem), the file is the app without `included`, and `notCarried` says
   * why in a person's words (`carryReason`, with this computer as the place
   * that has the apps and the setting `maxIncluded` in force). Either way the
   * file has the digest of the definition loaded. `included` and `designs`
   * count the apps and design systems the file carries, and `catalogs` names
   * the catalogs the file's app and copies use, which no file carries.
   */
  private async downloadFile(): Promise<DownloadFile> {
    const definition = this.source.definition as unknown as Record<string, unknown>;
    const assets = definition['assets'];
    const entries = assets !== null && typeof assets === 'object' ? Object.values(assets as Record<string, AssetEntry>) : [];
    const { definition: joined } = await joinAssets(definition, this.pictures.sourceFor(entries));
    const { assets: own, ...rest } = joined;
    const plain: Record<string, unknown> = own === undefined ? rest : { ...rest, assets: own };
    const options = { maxIncluded: this.source.maxIncluded, maxDefinitionBytes: this.limits.definitionBytes };
    const notCarried = (problems: readonly CarryProblem[]): DownloadFile => {
      const definition = withoutIncluded(plain);
      const why = carryReason(problems, plain, this.source.registry, { holder: 'this computer', maxIncluded: this.source.maxIncluded });
      return { definition, included: 0, designs: 0, catalogs: catalogsUsed(definition), notCarried: terminalText(why, 400) };
    };
    let written: CarryResult<Record<string, unknown>>;
    try {
      written = withIncluded(plain, this.source.registry, { ...options, pictures: this.pictures.all });
      if (written.ok && written.missingPictures.length > 0) {
        // Pictures of the copies that only the asset source holds: asked for once each, checked against their entries, then written again.
        const more = new Map(this.pictures.all);
        const copies = Array.isArray(written.definition['included']) ? (written.definition['included'] as Record<string, unknown>[]) : [];
        for (const m of written.missingPictures) {
          const copy = copies.find((c) => c['id'] === m.id && c['version'] === m.version);
          const entry = (copy?.['assets'] as Record<string, AssetEntry> | undefined)?.[m.name];
          if (entry === undefined || more.has(m.digest)) continue;
          const bytes = await this.pictures.get(entry);
          if (bytes !== undefined) more.set(m.digest, bytes);
        }
        if (more.size > this.pictures.all.size) written = withIncluded(plain, this.source.registry, { ...options, pictures: more });
      }
    } catch (e) {
      return notCarried([{ code: 'carry.invalid', message: messageOf(e) }]);
    }
    if (!written.ok) return notCarried(written.problems);
    const apps = written.carried.filter((c) => c.kind === 'definition').length;
    return { definition: written.definition, included: apps, designs: written.carried.length - apps, catalogs: catalogsUsed(written.definition) };
  }

  /**
   * The app's definition as a file to save (`downloadFile`). Only the
   * owner's addresses are answered: a definition holds the text of its
   * rules, which is not for every person of a shared app, and everyone else
   * is answered as for anything unknown.
   */
  private async download(seat: Seat, res: ServerResponse): Promise<void> {
    if (!seat.person.owner || seat.state === 'ended') return notFound(res);
    const { definition: out } = await this.downloadFile();
    // The address may have ended while the pictures were gathered.
    if (ended(seat) || res.destroyed) return;
    const body = Buffer.from(`${JSON.stringify(out, null, 2)}\n`, 'utf8');
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(body.byteLength),
      'Content-Security-Policy': FILE_CSP,
      'Content-Disposition': disposition(this.downloadName(), 'application/json'),
    });
    res.end(body);
  }

  /**
   * A picture the app carries, for everyone the app is served to, as they
   * may see the app: the asset `asset:<name>` of the definition of the part
   * whose path the segments before it give (none for the app itself), its
   * bytes checked against the entry, sent with the entry's `type`, no
   * sniffing and the policy every file is sent with. The entry and the bytes
   * are this run's: an app started in place of this one serves its own, and
   * a page loads itself again when another run serves, so it never shows a
   * picture kept from before (nothing here may be stored: `no-store`).
   */
  private async picture(seat: Seat, part: readonly string[], segment: string, res: ServerResponse): Promise<void> {
    if (seat.state === 'ended' || part.length > 8) return notFound(res);
    let ref: string;
    try {
      ref = decodeURIComponent(segment);
    } catch {
      return notFound(res);
    }
    if (!part.every((p) => PART_SEGMENT.test(p))) return notFound(res);
    const found = assetEntryAt(this.source.linked, part, ref);
    if (found === undefined) return notFound(res);
    const bytes = await this.pictures.get(found.entry);
    if (bytes === undefined || ended(seat) || res.destroyed) return notFound(res);
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': found.entry.type,
      'Content-Length': String(bytes.byteLength),
      'Content-Security-Policy': FILE_CSP,
    });
    res.end(Buffer.from(bytes));
  }

  private file(seat: Seat, segment: string, res: ServerResponse): void {
    let uri: string;
    try {
      uri = decodeURIComponent(segment);
    } catch {
      return notFound(res);
    }
    if (seat.state === 'ended') return notFound(res);
    const ref = { id: this.data.appId, instance: this.data.instance };
    const f = this.assembled.files.resolve(uri, ref);
    if (f === undefined) return notFound(res);
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': f.mediaType,
      'Content-Length': String(f.bytes.byteLength),
      'Content-Security-Policy': FILE_CSP,
      'Content-Disposition': disposition(f.name, f.mediaType),
    });
    res.end(Buffer.from(f.bytes));
  }

  private async post(seat: Seat, kind: string, param: string | undefined, req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (kind === 'upload') return this.upload(seat, req, res);
    const body = await readBody(req, kind === 'answer' ? this.answerBytes(seat) : this.limits.bodyBytes);
    // An address ended while the body arrived answers as every ended address does.
    if (seat.state === 'ended') return notFound(res);
    if (!body.ok) {
      return plain(res, body.status, body.status === 413 ? 'The request is too large.' : 'The request could not be read.');
    }
    if (kind === 'view') {
      // A connection is answered only through the address it was opened at.
      const conn = param === undefined ? undefined : this.connections.get(param);
      if (conn === undefined || conn.seat !== seat) return notFound(res);
      if (conn.handler !== undefined && ACTED_MESSAGES.has(messageType(body.text) ?? '')) {
        this.lastActed = Date.now();
        conn.acted = ++this.order;
      }
      conn.handler?.(body.text);
      res.writeHead(204, SECURITY_HEADERS);
      res.end();
      return;
    }
    let value: unknown;
    try {
      value = JSON.parse(body.text);
    } catch {
      return plain(res, 400, 'The request is not JSON.');
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return plain(res, 400, 'The request is not an object.');
    const v = value as Record<string, unknown>;
    if (kind === 'device') {
      // What a page can do is said only over its own address, for itself.
      const conn = param === undefined ? undefined : this.connections.get(param);
      if (conn === undefined || conn.seat !== seat) return notFound(res);
      const before = conn.can.notify;
      conn.can = readAbilities(v);
      this.logAbilities(conn);
      if (!before && conn.can.notify) this.sendUnseen(conn);
      res.writeHead(204, SECURITY_HEADERS);
      res.end();
      return;
    }
    if (kind === 'answer') {
      // The page an answer came over, when it names one of this address.
      const named = typeof v['connection'] === 'string' ? this.connections.get(v['connection']) : undefined;
      const conn = named !== undefined && named.seat === seat ? named : undefined;
      if (!this.requests.answer(seat.person.id, v['id'], v['answer'], conn?.id)) return plain(res, 409, 'That request is not waiting for an answer.');
      if (conn !== undefined) conn.acted = ++this.order;
      this.lastActed = Date.now();
      res.writeHead(204, SECURITY_HEADERS);
      res.end();
      return;
    }
    if (kind === 'reopen') {
      this.lastActed = Date.now();
      return this.reopen(seat, v, res);
    }
    if (kind === 'notifications') return this.noticeRequest(seat, v, res);
    if (kind === 'language') return this.chooseLanguage(seat, v, res);
    const app = seat.app;
    if (app === undefined || seat.state !== 'ready') return plain(res, 503, 'The app is not open here.');
    const answer = await answerInfo(app, v, { developer: this.developer, ...(seat.person.owner ? { download: this.downloadName(), downloadHolds: () => this.downloadHolds() } : {}) });
    if (answer === undefined) return plain(res, 400, 'That is not something App info reads.');
    // Turning a permission on or off is the person's doing; reading App info is not.
    if (v['part'] === 'setPermission') this.lastActed = Date.now();
    return json(res, 200, answer);
  }

  /**
   * An upload: a file the person chose, handed over by them, which waits
   * until something takes it (see uploads.ts). Everything that can refuse it
   * without its content is looked at before any of the body is kept: the
   * address is open, it has a length within `limits.uploadBytes`, fewer
   * uploads than allowed are under way here and across the members, and
   * the least the file can be, from its length alone, fits in what the
   * person may still have waiting and in the members' share. A body refused
   * so is read and thrown away as it arrives, and then the refusal is sent,
   * so the page receives its words and not a broken connection.
   */
  private async upload(seat: Seat, req: IncomingMessage, res: ServerResponse): Promise<void> {
    const person = seat.person.id;
    const refuse = async (status: number, words: string, remember = true): Promise<void> => {
      await discardBody(req, this.limits.uploadBytes, (n) => (uploadBodies.discarded += n));
      if (seat.state === 'ended') return notFound(res);
      // A step of this person's that the file was chosen for fails with the same words.
      if (remember) this.refusedUploads.set(person, words);
      return plain(res, status, words);
    };
    const before = seat.app;
    if (before === undefined || seat.state !== 'ready') return refuse(503, 'The app is not open here.', false);
    const declared = req.headers['content-length'];
    if (declared === undefined || !/^\d{1,15}$/.test(declared)) return refuse(411, 'The file could not be added: it was sent without its length. Choose it again.');
    const length = Number(declared);
    if (length > this.limits.uploadBytes) return refuse(413, 'The file could not be added: it is larger than this app accepts.');
    if (seat.uploads >= this.limits.uploadsPerAddress || (!seat.person.owner && this.membersHold((s) => s.uploads) >= this.limits.uploads)) {
      return refuse(503, 'The file could not be added: other files are still being sent. Wait for them to finish, then choose this file again.');
    }
    // The least the file can be: its content in base64 is all of the body but at most UPLOAD_OVERHEAD bytes.
    const least = Math.max(0, Math.floor((length - UPLOAD_OVERHEAD) / 4) * 3 - 2);
    try {
      this.assembled.uploads.check(person, least);
      this.assembled.uploads.checkShare(person, before.ref, least);
    } catch (e) {
      return refuse(400, `The file could not be added: ${messageOf(e)}`);
    }
    seat.uploads++;
    res.once('close', () => seat.uploads--);
    const body = await readBody(req, this.limits.uploadBytes, (n) => (uploadBodies.gathered += n));
    if ((seat.state as SeatState) === 'ended') return notFound(res);
    if (!body.ok) return plain(res, body.status, body.status === 413 ? 'The file could not be added: it is larger than this app accepts.' : 'The file could not be added: it did not arrive whole. Choose it again.');
    const app = seat.app;
    if (app === undefined || seat.state !== 'ready') return plain(res, 503, 'The app is not open here.');
    let value: unknown;
    try {
      value = JSON.parse(body.text);
    } catch {
      return plain(res, 400, 'The request is not JSON.');
    }
    const v = (value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
    const { name, mediaType, data } = v;
    if (typeof name !== 'string' || typeof mediaType !== 'string' || typeof data !== 'string') return plain(res, 400, 'A file needs a name, a media type and its content in base64.');
    // What is not the content is bounded, so the length alone bounds the file from below (see above).
    if (Buffer.byteLength(body.text, 'utf8') - data.length > UPLOAD_OVERHEAD) return plain(res, 400, "The file could not be added: its name or media type is too long.");
    const bytes = strictBase64(data);
    if (bytes === undefined) return plain(res, 400, 'The file content is not base64.');
    try {
      const ref = this.assembled.uploads.add({ name, mediaType, bytes: new Uint8Array(bytes) }, app.ref, person);
      this.lastActed = Date.now();
      this.log('a file was added');
      return json(res, 200, ref);
    } catch (e) {
      const words = `The file could not be added: ${messageOf(e)}`;
      this.refusedUploads.set(person, words);
      return plain(res, 400, words);
    }
  }

  /** Opens a seat again whose load failed on declined requests, with the requests the person turned on allowed. */
  private async reopen(seat: Seat, v: Record<string, unknown>, res: ServerResponse): Promise<void> {
    if (seat.state === 'unanswered' && Object.keys(v).length === 0) {
      // What the app needs went unanswered: it is asked again, and the sheet is shown on this person's pages.
      this.log(`${seat.person.name} asked to see what the app needs again`);
      void this.openSeat(seat);
      return json(res, 200, seat.status);
    }
    const allow = v['allow'];
    const offered = new Set((seat.declined?.requests ?? []).map((r) => r.key));
    if (seat.state !== 'declined' || !Array.isArray(allow) || allow.length === 0 || allow.length > MAX_ALLOW || !allow.every((k) => typeof k === 'string' && offered.has(k))) {
      return plain(res, 409, 'There is nothing to turn on here.');
    }
    this.log(`${seat.person.name} turned on ${allow.length} permission${allow.length === 1 ? '' : 's'} the app needs`);
    await this.loadSeat(seat, [...new Set(allow as string[])]);
    return json(res, 200, seat.status);
  }

  // Notifications

  /** A person's name as the host knows them. */
  private nameOf(id: string): string | undefined {
    return this.source.people.find((p) => p.id === id)?.name;
  }

  /** The pages of `person` that show notifications. */
  private noticePages(person: string): Connection[] {
    return this.pagesOf(person).filter((c) => !c.closed && c.can.notify && c.seat.state !== 'ended');
  }

  /**
   * The provider sent a notification: it is kept for its person and goes to
   * their pages that show notifications once the ones sent right after it
   * have gathered. Nothing here waits: the call that sent it has its answer
   * whatever the pages do.
   */
  private notified(n: Notification): void {
    const to = typeof n?.to === 'string' ? n.to : '';
    if (!this.source.people.some((p) => p.id === to) || this.withoutAccess.has(to)) {
      this.log('a notification for someone who is not one of the people of this app was shown to nobody');
      return;
    }
    const kept = this.notifications.add(n);
    if (kept === undefined) {
      this.log('a notification was larger than what is kept for one person, so it was not kept');
      return;
    }
    let g = this.gathering.get(to);
    if (g === undefined) {
      const timer = setTimeout(() => this.flushNotices(to), NOTICE_GATHER_MS);
      timer.unref();
      g = { ids: [], timer };
      this.gathering.set(to, g);
    }
    g.ids.push(kept.id);
  }

  /** Sends the notifications gathered for `person` to every page of theirs that shows notifications. */
  private flushNotices(person: string): void {
    const g = this.gathering.get(person);
    this.gathering.delete(person);
    if (g === undefined || this.closing !== undefined) return;
    const ids = new Set(g.ids);
    // Still kept and not seen meanwhile, newest first.
    const fresh = this.notifications.unseen(person).filter((n) => ids.has(n.id));
    if (fresh.length === 0) return;
    const pages = this.noticePages(person);
    if (pages.length === 0) return;
    const text = this.noticeMessage(fresh);
    for (const conn of pages) this.send(conn, 'host', text);
  }

  /** The message that shows notifications on a page: the newest `NOTICES_PER_MESSAGE`, and how many more there are. */
  private noticeMessage(list: KeptNotification[]): string {
    const shown = list.slice(0, NOTICES_PER_MESSAGE);
    return JSON.stringify({ type: 'notifications', added: shown.map((n) => pageNotification(n, (id) => this.nameOf(id))), more: list.length - shown.length });
  }

  /** Shows a page that shows notifications every one its person has not seen yet. */
  private sendUnseen(conn: Connection): void {
    const unseen = this.notifications.unseen(conn.seat.person.id);
    if (unseen.length > 0) this.send(conn, 'host', this.noticeMessage(unseen));
  }

  /** Tells every page of `person` that shows notifications what changed, so that each takes down what no longer waits. */
  private noticeChange(person: string, message: Record<string, unknown>): void {
    const text = JSON.stringify(message);
    for (const conn of this.noticePages(person)) this.send(conn, 'host', text);
  }

  /**
   * A page's request about its person's notifications. Every one names only
   * that person's own: `list` reads them, newest first; `seen` (from a page
   * that shows notifications, for notices that were in view) and `dismiss`
   * mark them seen; `open` marks one seen and shows the view it names, with
   * its input, on top of what is open, or the start view when that view
   * does not exist or the input does not fit; `clear` forgets them all.
   */
  private async noticeRequest(seat: Seat, v: Record<string, unknown>, res: ServerResponse): Promise<void> {
    const person = seat.person.id;
    const named = typeof v['connection'] === 'string' ? this.connections.get(v['connection']) : undefined;
    const conn = named !== undefined && named.seat === seat ? named : undefined;
    const ids = (raw: unknown): string[] | undefined => (Array.isArray(raw) && raw.length <= NOTICE_IDS && raw.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 256) ? (raw as string[]) : undefined);
    const acted = (): void => {
      this.lastActed = Date.now();
      if (conn !== undefined) conn.acted = ++this.order;
    };
    const seen = (list: string[]): void => {
      const changed = this.notifications.markSeen(person, list);
      if (changed.length > 0) this.noticeChange(person, { type: 'notificationsSeen', ids: changed });
    };
    switch (v['do']) {
      case 'list': {
        const all = this.notifications.list(person);
        return json(res, 200, { items: all.slice(0, NOTICES_LISTED).map((n) => pageNotification(n, (id) => this.nameOf(id))), unseen: all.filter((n) => !n.seen).length });
      }
      case 'seen': {
        const list = ids(v['ids']);
        if (list === undefined) return plain(res, 400, 'Name the notifications by their ids.');
        // Only a page that shows notifications says that its person saw them.
        if (conn === undefined || !conn.can.notify) return plain(res, 409, 'This page does not show notifications.');
        seen(list);
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
        return;
      }
      case 'dismiss': {
        if (typeof v['id'] !== 'string' || v['id'].length > 256) return plain(res, 400, 'Name the notification by its id.');
        seen([v['id']]);
        acted();
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
        return;
      }
      case 'clear': {
        const n = this.notifications.clear(person);
        if (n > 0) this.noticeChange(person, { type: 'notificationsCleared' });
        acted();
        res.writeHead(204, SECURITY_HEADERS);
        res.end();
        return;
      }
      case 'open': {
        const id = v['id'];
        const n = typeof id === 'string' && id.length <= 256 ? this.notifications.get(person, id) : undefined;
        if (n === undefined) return plain(res, 409, 'That notification is no longer kept.');
        seen([n.id]);
        acted();
        const presenter = seat.presenter;
        if (presenter === undefined || seat.state !== 'ready') return plain(res, 503, 'The app is not open here.');
        const start = (this.source.definition as { surfaces?: { visual?: { start?: unknown } } }).surfaces?.visual?.start;
        let result = n.view === undefined ? undefined : await presenter.navigate(n.view, n.viewInput ?? {});
        // A view that does not exist, or an input that does not fit it: the start view.
        if ((result === undefined || !result.ok) && typeof start === 'string') result = await presenter.navigate(start, {});
        if (result === undefined || !result.ok) return plain(res, 409, 'The app could not show that now.');
        return json(res, 200, { ok: true });
      }
      default:
        return plain(res, 400, 'That is not something done with notifications.');
    }
  }

  // The agent endpoint

  private async mcp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const auth = req.headers.authorization;
    const bearer = typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7) : undefined;
    if (!this.agentSecret!.matches(bearer)) return notFound(res);
    // Counted from here until the response has ended, by the endpoint's own bound, before any of the body is read.
    if (this.agentRequests >= this.limits.agentRequests) {
      return json(res, 503, { jsonrpc: '2.0', error: { code: -32000, message: 'Too many agent requests are under way. Try again in a moment.' }, id: null });
    }
    this.agentRequests++;
    res.once('close', () => this.agentRequests--);
    if (!this.setUp || this.delegation === undefined) {
      req.resume();
      return json(res, 503, { jsonrpc: '2.0', error: { code: -32000, message: 'The app is not open yet.' }, id: null });
    }
    const header = req.headers['mcp-session-id'];
    const sid = typeof header === 'string' ? header : undefined;
    if (req.method === 'POST') {
      if (!isJsonContentType(req.headers['content-type'])) return plain(res, 415, 'Send JSON.');
      const body = await readBody(req, this.limits.agentBodyBytes);
      if (!body.ok) {
          return plain(res, body.status, body.status === 413 ? 'The request is too large.' : 'The request could not be read.');
      }
      let message: unknown;
      try {
        message = JSON.parse(body.text);
      } catch {
        return json(res, 400, { jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null });
      }
      if (sid !== undefined) {
        const s = this.agentSessions.get(sid);
        if (s === undefined) return json(res, 404, { jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null });
        s.used = Date.now();
        await s.transport.handleRequest(req, res, message);
        return;
      }
      if (!isInitializeRequest(message)) return json(res, 400, { jsonrpc: '2.0', error: { code: -32000, message: 'Start a session with initialize first.' }, id: null });
      // Every session belongs to the same agent, so a new one replaces the one used least recently, which an agent that went away without closing leaves behind.
      // Its place is taken before anything is awaited, so that sessions open and sessions being started never number more than the limit.
      let making: Promise<void> | undefined;
      if (this.agentSessions.size + this.agentStarting >= this.limits.agentSessions) {
        if (this.agentSessions.size === 0) return json(res, 503, { jsonrpc: '2.0', error: { code: -32000, message: 'Every agent session is being started now. Try again in a moment.' }, id: null });
        making = this.closeLeastRecentAgentSession();
      }
      this.agentStarting++;
      try {
        await making;
        await this.startAgentSession(req, res, message);
      } finally {
        this.agentStarting--;
      }
      return;
    }
    if (req.method === 'GET' || req.method === 'DELETE') {
      const s = sid === undefined ? undefined : this.agentSessions.get(sid);
      if (s === undefined) return json(res, 404, { jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null });
      s.used = Date.now();
      await s.transport.handleRequest(req, res);
      return;
    }
    return notFound(res);
  }

  /**
   * A new MCP session is the agent's own session on the instance, loaded
   * for the agent principal, with an adapter of its own. When the runtime
   * ends it, the connection is closed and never serves again; access given
   * again means a new session and a new adapter.
   */
  private async startAgentSession(req: IncomingMessage, res: ServerResponse, message: unknown): Promise<void> {
    const loaded = await this.assembled.host.load(this.source.definition, { principal: this.agent!, instance: this.data.instance, env: AGENT_ENV });
    if (!loaded.ok) {
      this.log(`the agent's session did not open: ${loaded.error.message.split('\n')[0]}`);
      return json(res, 503, { jsonrpc: '2.0', error: { code: -32000, message: 'The agent holds no access to this app now.' }, id: null });
    }
    const app = loaded.app;
    let id: string | undefined;
    let transport: StreamableHTTPServerTransport | undefined;
    const served = createAgentServer({
      host: this.assembled.host,
      app,
      // The agent never confirms for itself: the runtime asks its person, through that person's pages.
      confirmation: 'ask',
      files: agentFiles(this.assembled, this.log),
      onEnd: (reason: EndReason) => {
        if (reason === 'ended') {
          this.log("the agent's session ended, so its connection was closed");
          if (id !== undefined) this.agentSessions.delete(id);
          void transport?.close().catch(() => {});
          void served.close().catch(() => {});
        }
        void app.dispose().catch(() => {});
      },
    });
    transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sessionId) => {
        id = sessionId;
        this.agentSessions.set(sessionId, { transport: transport!, served, app, used: Date.now() });
        this.log(`an agent connected (${this.agentSessions.size} open)`);
      },
    });
    const previous = served.server.onclose;
    served.server.onclose = () => {
      previous?.();
      if (id !== undefined && this.agentSessions.delete(id)) this.log('an agent disconnected');
    };
    await served.server.connect(transport);
    await transport.handleRequest(req, res, message);
    if (id === undefined) {
      await served.close().catch(() => {});
      await app.dispose().catch(() => {});
    }
  }

  private async closeLeastRecentAgentSession(): Promise<void> {
    let oldest: [string, AgentSession] | undefined;
    for (const entry of this.agentSessions) if (oldest === undefined || entry[1].used < oldest[1].used) oldest = entry;
    if (oldest === undefined) return;
    this.agentSessions.delete(oldest[0]);
    this.log('closed the agent session used least recently to make room for a new one');
    await oldest[1].transport.close().catch(() => {});
    await oldest[1].served.close().catch(() => {});
    await oldest[1].app.dispose().catch(() => {});
  }

  // Closing

  close(): Promise<void> {
    if (this.inPlace) {
      if (this.handedOver) return this.closing!;
      // Another app was to start in this one's place: nothing starts, and the listener is closed once this app has stopped.
      this.stopAsked = true;
      return this.closing!.catch(() => {}).then(() => this.listener?.close());
    }
    this.closing ??= this.shutdown(false);
    return this.closing;
  }

  /**
   * Closes as `close` does, with two differences: the pages are told that
   * the app stops in order to return, and the listener stays bound. Every
   * request this app server is still answering is ended before it resolves,
   * so that it holds nothing once another app serves.
   */
  closeInPlace(): Promise<void> {
    if (this.closing !== undefined) return this.closing;
    this.inPlace = true;
    this.closing = this.shutdown(true);
    return this.closing;
  }

  /**
   * After a close in place that failed: whatever the close left open is
   * released as far as it can be (pages, requests, agent sessions, sessions,
   * the clock and the code worker, the data directory), and the app counts
   * as closed.
   */
  async abandon(): Promise<void> {
    this.replacement = 'failed';
    this.stopNotices?.();
    for (const g of this.gathering.values()) clearTimeout(g.timer);
    this.gathering.clear();
    for (const conn of [...this.connections.values()]) this.drop(conn);
    this.problems.close();
    for (const res of [...this.answering]) res.destroy();
    for (const s of [...this.agentSessions.values()]) {
      await s.transport.close().catch(() => {});
      await s.served.close().catch(() => {});
      await s.app.dispose().catch(() => {});
    }
    this.agentSessions.clear();
    for (const seat of this.seats) {
      await seat.presenter?.dispose().catch(() => {});
      seat.presenter = undefined;
      seat.disposing = true;
      await seat.app?.dispose().catch(() => {});
      seat.app = undefined;
    }
    try {
      this.assembled.dispose();
    } catch {
      // Already disposed of.
    }
    await this.data.close().catch(() => {});
    this.closing = Promise.resolve();
    this.resolveReady({ ok: false, error: new HostError('host.load', 'The app was closed before it opened.') });
    this.resolveClosed();
  }

  private async shutdown(inPlace: boolean): Promise<void> {
    const server = inPlace ? undefined : this.listener?.listening.server;
    const stopped = new Promise<void>((resolve) => {
      if (server === undefined) resolve();
      else server.close(() => resolve());
    });
    this.requests.close();
    this.stopNotices?.();
    for (const g of this.gathering.values()) clearTimeout(g.timer);
    this.gathering.clear();
    for (const seat of this.seats) {
      if (seat.graceTimer !== undefined) {
        clearTimeout(seat.graceTimer);
        seat.graceTimer = undefined;
      }
      // Pages are told whether the app stops in order to return at the same address.
      this.setStatus(seat, inPlace ? { state: 'closed', returning: true } : { state: 'closed' });
    }
    for (const conn of [...this.connections.values()]) this.drop(conn);
    // No page is sent a screen any more: the problems still counted get their last count.
    this.problems.close();
    for (const s of [...this.agentSessions.values()]) {
      await s.transport.close().catch(() => {});
      await s.served.close().catch(() => {});
      await s.app.dispose().catch(() => {});
    }
    this.agentSessions.clear();
    server?.closeAllConnections();
    // Closing in place, the listener stays, so what this app server still answers is ended here instead.
    if (inPlace) for (const res of [...this.answering]) res.destroy();
    await this.started?.catch(() => {});
    for (const seat of this.seats) {
      await seat.chain;
      await seat.presenter?.dispose().catch(() => {});
      seat.presenter = undefined;
      const app = seat.app;
      if (app === undefined) continue;
      seat.disposing = true;
      // `close` rules run once, when the open surface closes.
      if (seat.visualOpen) await app.close('visual').catch(() => {});
      await app.dispose().catch(() => {});
      seat.app = undefined;
    }
    if (inPlace) await inPlaceHooks.closing?.();
    // Work still running (a rule a wake set off, say) finishes before the clock stops and the code worker ends.
    await settleWork(this.assembled, this.data, this.closeMs, this.log);
    this.assembled.dispose();
    await this.data.close();
    await stopped;
    this.resolveReady({ ok: false, error: new HostError('host.load', 'The app was closed before it opened.') });
    this.log(inPlace ? 'stopped, for the app to start again in its place' : 'stopped');
    this.resolveClosed();
  }
}

/**
 * For tests: `gap` is awaited while an app is started in place of another,
 * after the old one has closed and before the new one opens its data, so a
 * test can act while the listener answers every request with 503.
 * `closing` is awaited while the old app closes in place, after its
 * sessions have closed and before its work is settled and its data
 * released, so a test can act during the close or make it fail.
 */
export const inPlaceHooks: { gap?: () => void | Promise<void>; closing?: () => void | Promise<void> } = {};

/** The app servers behind the apps `runApp` returned in this process, for starting another in place of one. */
const serversOf = new WeakMap<object, AppServer>();

/**
 * The running app an app is to start in place of, checked before anything
 * else: one of this process that still serves, not being replaced already,
 * with `port` left out or its own.
 */
function replacedServer(replaces: unknown, port: number | undefined): AppServer {
  const old = typeof replaces === 'object' && replaces !== null ? serversOf.get(replaces) : undefined;
  if (old === undefined) throw new HostError('host.options', 'replaces must be an app that runApp started in this process.');
  if (!old.serving) throw new HostError('host.options', 'The app to start in place of has stopped serving, so nothing can start in its place. Start the app anew.');
  if (old.listener!.replacing) throw new HostError('host.options', 'Another app is being started in place of this one already. Wait until that start has finished.');
  if (port !== undefined && port !== old.listener!.port) throw new HostError('host.options', `port must be left out or be ${old.listener!.port}, the port the app to start in place of listens on: an app started in its place serves on the same listener.`);
  return old;
}

/** Loads an app from disk and serves it to its people in a browser and, optionally, an agent. */
export async function runApp(options: RunOptions): Promise<RunningApp> {
  if (options === null || typeof options !== 'object') throw new HostError('host.options', 'runApp needs options.');
  if (options.port !== undefined && (typeof options.port !== 'number' || !Number.isSafeInteger(options.port) || options.port < 0 || options.port > 65535)) throw new HostError('host.options', 'port must be a whole number from 0 to 65535.');
  if (options.replaces === undefined) return startApp(options, undefined);
  const old = replacedServer(options.replaces, options.port);
  const listener = old.listener!;
  // Claimed at once, so that a second start in the same place is refused while this one is checked.
  listener.replacing = true;
  try {
    return await startApp(options, old);
  } finally {
    listener.replacing = false;
  }
}

async function startApp(options: RunOptions, old: AppServer | undefined): Promise<RunningApp> {
  const port = options.port ?? 0;
  const listener = old?.listener;
  // A listener's own settings stay as they were while it listens.
  const kept = listener?.settings;
  const limits = readLimits(kept === undefined ? options.limits : { ...(options.limits ?? {}), connections: kept.connections });
  const approvalMs = positiveInt(options.timeouts?.approvalMs, 600_000, 'timeouts.approvalMs');
  const interactionMs = positiveInt(options.timeouts?.interactionMs, 600_000, 'timeouts.interactionMs');
  const pageGraceMs = wholeMs(options.timeouts?.pageGraceMs, DEFAULT_PAGE_GRACE_MS, 'timeouts.pageGraceMs');
  const closeMs = wholeMs(options.timeouts?.closeMs, DEFAULT_CLOSE_MS, 'timeouts.closeMs');
  const headersMs = positiveInt(options.timeouts?.headersMs, DEFAULT_HEADERS_MS, 'timeouts.headersMs');
  const headersCheckMs = positiveInt(options.timeouts?.headersCheckMs, DEFAULT_HEADERS_CHECK_MS, 'timeouts.headersCheckMs');
  // A request's head comes before its body, so it cannot be given longer than the whole request.
  if (headersMs > 60_000 || headersCheckMs > 60_000) throw new HostError('host.options', 'timeouts.headersMs and timeouts.headersCheckMs must be at most 60000 ms, the time a whole request may take.');
  if (options.online !== undefined && typeof options.online !== 'boolean') throw new HostError('host.options', 'online must be true or false.');
  if (options.developer !== undefined && typeof options.developer !== 'boolean') throw new HostError('host.options', 'developer must be true or false.');
  if (options.clipboard !== undefined && options.clipboard !== 'device' && options.clipboard !== 'memory') throw new HostError('host.options', 'clipboard must be "device" or "memory".');
  if (options.keptInside !== undefined && typeof options.keptInside !== 'boolean') throw new HostError('host.options', 'keptInside must be true or false.');
  const log = safeLog(options.log);
  const loaded = await loadSource(options, { definitionBytes: limits.definitionBytes });
  if (old !== undefined) {
    const was = old.served;
    if (loaded.linked.definition.id !== was.linked.definition.id) {
      throw new HostError('host.options', `The definition describes the app ${terminalText(loaded.linked.definition.id, 200)}, not ${terminalText(was.linked.definition.id, 200)}, which runs: an app started in place of another must be the same app.`);
    }
    if (loaded.dataDir !== was.dataDir) throw new HostError('host.options', 'An app started in place of another must use the same data directory.');
  }
  for (const w of loaded.warnings) log(`warning: ${w}`);
  const source = loaded;
  let agent: Principal | undefined;
  let agentFor: Person | undefined;
  const agentOptions = typeof options.agent === 'object' && options.agent !== null ? options.agent : undefined;
  if (options.agent !== undefined && options.agent !== false) {
    const forId = agentOptions?.for;
    if (forId !== undefined && (typeof forId !== 'string' || !source.people.some((p) => p.id === forId))) throw new HostError('host.options', "The agent's person must be one of the people.");
    agentFor = forId === undefined ? source.people[0]! : source.people.find((p) => p.id === forId)!;
    agent = agentPrincipal(agentOptions, agentFor.principal);
    if (source.people.some((p) => p.id === agent!.id)) throw new HostError('host.options', "The agent's id must differ from every person's.");
    if (!hasAgentSurface(source.linked)) {
      log('the app has no agent surface, so no agent is served');
      agent = undefined;
      agentFor = undefined;
    }
  }
  const page = await pageBundle();
  if (page.needs.length > 0) log(`warning: the page script uses ${page.needs.join(' and ')}, which its Content Security Policy does not allow`);
  const clock = options.clock;
  if (clock !== undefined && (clock === null || typeof clock !== 'object' || typeof clock.now !== 'function' || typeof clock.setTimer !== 'function' || typeof clock.clearTimer !== 'function')) {
    throw new HostError('host.options', 'clock must have now, setTimer and clearTimer.');
  }
  checkPeople(source);
  let takeover: Takeover | undefined;
  let data: AppData;
  if (old === undefined || listener === undefined) {
    data = await openAppData(source.dataDir, source.linked.definition.id, { log, ...(clock === undefined ? {} : { clock }) });
  } else {
    // What the instance admits is checked against the data the running app holds open, before it is touched.
    checkInstance(source, old.openData);
    if (!old.serving) throw new HostError('host.options', 'The app to start in place of stopped while this start was checked, so nothing started in its place.');
    if (headersMs !== kept!.headersMs || headersCheckMs !== kept!.headersCheckMs || (options.limits?.connections !== undefined && options.limits.connections !== kept!.connections)) {
      log('limits.connections, timeouts.headersMs and timeouts.headersCheckMs stay as they were, since the listener keeps listening; a new start of the host changes them');
    }
    // From here the running app is touched: it stops serving, and the listener answers 503 until this one serves.
    listener.serving = undefined;
    try {
      await old.closeInPlace();
    } catch (e) {
      // A close that failed is a failure after the close: whatever it left is released, and nothing is left answering.
      await old.abandon();
      await listener.close();
      throw e;
    }
    if (old.stopAsked) {
      await listener.close();
      throw new HostError('host.options', 'The app was stopped while another was starting in its place, so nothing started in its place.');
    }
    // Taken once the old app has closed, so that an access that ended while it closed holds here too. A person whose
    // access ended while the app ran stays without it until the next start in a new process.
    const handed = old.handover();
    const left = source.people.filter((p) => !p.owner && handed.withoutAccess.has(p.id));
    const was = old.agentPrincipal;
    const sameAgent = agent !== undefined && was !== undefined && was.id === agent.id && old.agentFor?.id === agentFor?.id;
    for (const p of left) log(`${p.name} is not given access by this start: their access ended while the app ran, and a start of the host in a new process admits them again`);
    if (agentFor !== undefined && handed.withoutAccess.has(agentFor.id) && !agentFor.owner) {
      log(`no agent is served for ${terminalText(agentFor.name, 80)}: their access ended while the app ran`);
      agent = undefined;
      agentFor = undefined;
    }
    takeover = { listener, tokens: handed.tokens, agentToken: sameAgent && agent !== undefined ? old.agentToken : undefined, withoutAccess: handed.withoutAccess, online: handed.online };
    try {
      await inPlaceHooks.gap?.();
      data = await openAppData(source.dataDir, source.linked.definition.id, { log, ...(clock === undefined ? {} : { clock }) });
    } catch (e) {
      old.replacementFailed();
      await listener.close();
      throw e;
    }
    if (old.stopAsked) {
      old.replacementFailed();
      await data.close();
      await listener.close();
      throw new HostError('host.options', 'The app was stopped while another was starting in its place, so nothing started in its place.');
    }
  }
  // Online as the options say; when they do not say, as the app replaced was when its handover was taken.
  const online = options.online ?? takeover?.online ?? true;
  let server: AppServer;
  try {
    checkInstance(source, data);
    server = new AppServer({
      source,
      data,
      script: page.script,
      limits,
      log,
      approvalMs,
      interactionMs,
      agent,
      agentFor,
      agentOptions,
      clock,
      online,
      pageGraceMs,
      developer: options.developer === true,
      writeBeforeResult: options.writeBeforeResult === true,
      bounds: options.bounds,
      closeMs,
      headersMs: kept?.headersMs ?? headersMs,
      headersCheckMs: kept?.headersCheckMs ?? headersCheckMs,
      ...(takeover === undefined ? {} : { takeover }),
      ...(options.clipboard === undefined ? {} : { clipboard: options.clipboard }),
      ...(options.keptInside === false ? { keptInside: false } : {}),
    });
    if (takeover === undefined) await server.listen(port);
  } catch (e) {
    await data.close();
    // An app that could not start after the one it replaces closed leaves nothing listening: its addresses are dead.
    if (takeover !== undefined) {
      old?.replacementFailed();
      await takeover.listener.close();
    }
    throw e;
  }
  const people: PersonAddresses[] = source.people
    .filter((p) => server.seats.some((s) => s.person === p))
    .map((p) => ({
      id: p.id,
      name: p.name,
      owner: p.owner,
      urls: Object.fromEntries(server.seats.filter((s) => s.person === p).map((s) => [s.device, server.urlOf(s)])),
    }));
  for (const p of people) {
    for (const [device, url] of Object.entries(p.urls)) {
      const whose = `${terminalText(p.name, 80)}${p.owner ? ' (owner)' : ''}${Object.keys(p.urls).length > 1 ? ` on ${device}` : ''}`;
      log(options.logUrl === true ? `listening for ${whose} at ${url}` : `listening for ${whose} at ${new URL(url).origin}`, 'listening');
    }
  }
  if (agent !== undefined) log(`serving an agent for ${terminalText(agentFor!.name, 80)} at ${server.agentUrl}`, 'agent');
  if (!online) log('the host starts offline: services cannot be reached');
  if (source.without.length > 0) log(`left unbound: ${source.without.join(', ')}`);
  if (takeover !== undefined) {
    old!.handedOver = true;
    server.serveOn(takeover.listener);
  }
  server.start();
  const running = new Running(server, people, agent !== undefined && server.agentToken !== undefined ? { url: server.agentUrl, token: server.agentToken, for: agentFor!.id } : undefined);
  serversOf.set(running, server);
  return running;
}

/** What `runApp` returns. The addresses, `ready`, `close` and `closed` are its own fields; the controls are methods. */
class Running implements RunningApp {
  readonly name: string;
  readonly id: string;
  readonly version: string;
  readonly url: string;
  readonly people: PersonAddresses[];
  declare readonly agent?: { url: string; token: string; for: string };
  readonly ready: Promise<ReadyResult>;
  readonly close: () => Promise<void>;
  readonly closed: Promise<void>;
  readonly #server: AppServer;

  constructor(server: AppServer, people: PersonAddresses[], agent: { url: string; token: string; for: string } | undefined) {
    this.#server = server;
    this.name = server.definitionName;
    const definition = server.served.linked.definition as { id: string; version?: unknown };
    this.id = definition.id;
    this.version = typeof definition.version === 'string' ? definition.version : '';
    this.people = people;
    this.url = Object.values(people[0]!.urls)[0]!;
    if (agent !== undefined) this.agent = agent;
    this.ready = server.ready;
    this.close = () => server.close();
    this.closed = server.closed;
  }

  get serving(): boolean {
    return this.#server.serving;
  }

  get lastActed(): number {
    return this.#server.lastActed;
  }

  setOnline(online: boolean): void {
    this.#server.setOnline(online);
  }

  deliver(alias: string, event: string, payload: unknown): number {
    return this.#server.deliver(alias, event, payload);
  }

  answer(alias: string, operation: string, answer: ProviderAnswer | undefined): void {
    this.#server.answer(alias, operation, answer);
  }

  dismiss(personId: string): void {
    this.#server.dismiss(personId);
  }
}
