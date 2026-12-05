/**
 * The tool server that lets a model write an app for a person and see it
 * running: a Model Context Protocol server over a drafts folder, with tools
 * to read the guide, create an app, change it, look at it, read it, open it,
 * list the apps and take a change back. For a client that draws pages under
 * tool calls, the page shows the app itself, and the tools of the page
 * (server-page-tools.ts) reach the one running instance of it, in this
 * process or in another one on the same drafts folder.
 *
 * What an app may reach outside itself is allowed by the person, in the
 * app's page, and by nobody else: no tool of the model answers a permission,
 * approves one in advance or passes an approval along, and no tool takes a
 * statement that the person agreed. The page's tool that gives the person's
 * answer takes none on a connection that carried a call of a model's tool. A change that widens what the app may do in other ways
 * is applied, since the model builds the draft at the person's request, and
 * its result names each such change for the model to tell the person.
 */
import { readFileSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolRequest, CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { appLanguages, assetLocationWarning, assetsWithLocation, parsePointer, pictureTypeName, withoutIncluded } from '@openappdefinition/core';
import { andWords, hasIncluded } from './drafts-carried.ts';
import { NO_PARTS } from './drafts-parts.ts';
import type { UnpackResult } from './drafts.ts';
import { picturesWords } from './drafts-unpack.ts';
import type { HistoryAuthor } from '@openappdefinition/core';
import { sizeWords, terminalText } from '@openappdefinition/host';
import type { RunOptions } from '@openappdefinition/host';
import { MAX_DRAFT_NAME, MAX_INTENT, OUTSIDE_INTENT, TOOLS_AUTHOR, draftNameProblem, majorAbove, openDrafts, raiseMajor, raiseVersion } from './drafts.ts';
import { nameFromFile, readImportFile } from './drafts-import.ts';
import type { ImportRefusalCode } from './drafts-import.ts';
import type { ChangeResult, CreateResult, DraftRefusal, Drafts, RefusalCode } from './drafts.ts';
import type { UnfinishedRecord } from './drafts-unfinished.ts';
import { DEFAULT_FETCH_HOSTS, askedPicture, fetchHostsProblem, fetchUserAgentProblem } from './add-asset.ts';
import type { FitSettings } from './fit-picture.ts';
import type { PictureFetch } from './add-asset.ts';
import type { FetchBytesOptions } from './fetch-bytes.ts';
import type { BytesRefusalCode } from './bytes-result.ts';
import { guideExamples, guideTopics, readGuide } from './guide.ts';
import { DEFAULT_MAX_ACTS, lookText, maxActsProblem } from './look.ts';
import type { LookResult } from './look.ts';
import { INPUT_SCHEMAS, addAssetSchema, createSchema, fieldsOf, languagesField, lookOptionsOf, lookSchema, textField } from './server-input.ts';
import { leftOutLines, withLanguages } from './languages.ts';
import type { ToolName } from './server-input.ts';
import { createAppRoad } from './app-road.ts';
import { RunningProblems, runningProblemLine, takeProblems } from './app-road-problems.ts';
import { PageHandles } from './page-handle.ts';
import { CallJournal, IdleCalls, callRecord } from './server-journal.ts';
import type { Refusal } from './server-journal.ts';
import { createPageTools, isPageTool, pageCallRecord, pageToolList } from './server-page-tools.ts';
import type { PageCall } from './server-page-tools.ts';
import { DraftRuns, MAX_START_CHECK_MS, slowWords, stoppedWords } from './server-runs.ts';
import type { Replaced } from './server-runs.ts';
import { unfinishedBesideLine, unfinishedListHead, unfinishedListLine, unfinishedReadLines } from './server-text.ts';
import { INSTRUCTIONS, MAX_RESULT_CHARS, SERVER_DESCRIPTION, SERVER_TITLE, SERVER_WEBSITE, shownDescriptions, toolDescriptions, titled, askedLines, costLines, cut, noteLines, pageLines, problemLines, safeJson, toldLines, warningLines } from './server-text.ts';
import { CHANGED_SENTENCE, CREATED_OPEN_SENTENCE, ELSEWHERE_SENTENCE, IMPORTED_SENTENCE, OPENED_SENTENCE, SCREEN_SENTENCE, closedWords, designNotFoundLines, designNotFoundSentence, notShownSentence } from './server-text.ts';
import { SCREEN_SERVER_CAPABILITIES } from './screen-server.ts';
import { serverIcons } from './server-icon.ts';
import { lookLimits } from './look-run.ts';
import { USE_REPORT_TOOL, markShown, readShown, useLine, useOf, useReportText } from './use-report.ts';
import { omittedOf, wireScreen } from './server-screen.ts';
import type { ScreenBuilder } from './server-screen.ts';

/** What taking a draft apart did, in sentences a model can pass on. */
export function unpackLines(done: UnpackResult): string[] {
  const lines: string[] = [];
  const made = done.made.map((m) => `${m.label} is now the draft "${m.name}"`);
  lines.push(made.length === 0 ? `Took "${done.name}" apart.` : `Took "${done.name}" apart: ${andWords(made)}.`);
  for (const r of done.reused) {
    const added = r.added.length === 0 ? '' : `; ${picturesWords(r.added)}, which it was without, ${r.added.length === 1 ? 'was' : 'were'} added from the copy`;
    lines.push(`The draft "${r.name}" already held ${r.label} as it came, so it is used${added}.`);
  }
  for (const d of done.dropped) lines.push(`The copy of ${d.label} was dropped: "${done.name}" now runs with the draft "${d.name}" that was there${d.which ?? ''}.`);
  lines.push(...done.now);
  for (const d of done.designs) lines.push(`The design system ${d.label} stays carried in the file of ${andWords(d.in.map((n) => `"${n}"`))}, since drafts keep no design systems of their own.`);
  lines.push(`"${done.name}" keeps its definition and history, and finds the apps it includes among the drafts now: change them there. Download writes the one file with copies again.`);
  return lines;
}

export { DESCRIPTIONS, INSTRUCTIONS } from './server-text.ts';

/** What a change may remove only with a new major version, in words for a model. */
const RELIED_ON = 'something other apps or agents may rely on (an action, an input of an action, an export or a value agents can read)';

/** Calls under way at once across the server, at most. */
export const MAX_CALLS = 8;
/** The longest text read_app returns. */
export const MAX_READ_CHARS = 200_000;
/** The author id recorded for a client that gives no name, or a blank one: never the tools' own id. */
export const DEFAULT_AUTHOR_ID = 'unnamed-client';
/**
 * The longest a closing server waits for the last lines of the record of
 * calls to be written, in milliseconds: long enough for a busy computer to
 * write them all, so that only a file system that does not answer at all
 * keeps the process from ending sooner.
 */
export const RECORD_CLOSE_WAIT_MS = 15_000;

export interface AuthoringServerOptions {
  /** The drafts folder, an absolute path: the one folder every look and every run of this server reads from. */
  drafts: string;
  /**
   * When the kept pictures of the drafts folder are swept besides when the
   * place is full (see `PictureStore.sweepOnSchedule`): by default soon
   * after the server starts and once a day while it runs; other times, for
   * a test; or false for never.
   */
  sweepPictures?: boolean | { firstMs?: number; everyMs?: number; swept?: (result: { removed: number; ms: number }) => void };
  /**
   * The largest definition the tools take, in bytes as compact JSON in
   * UTF-8. Default `DEFAULT_DEFINITION_BYTES` (2.5 MiB), the size every host
   * accepts; a lower one refuses more. The bounds of patches, files, histories
   * and messages follow from it (see `sizeBounds`).
   */
  maxDefinitionBytes?: number;
  /**
   * The most apps one app includes in all, counting the parts of its parts
   * once each, whether they are drafts or copies its file carries: a whole
   * number from 0 to 1024. Default 16. Every look, start and check passes it
   * to the loader, and Download writes the carried form within it. A refusal
   * says the number in force and that `oad author --max-included` raises it.
   */
  maxIncluded?: number;
  /**
   * The most acts one look_at_app does: a whole number from 1 to `MAX_ACTS_CEILING` (1000). Default `DEFAULT_MAX_ACTS` (100).
   * The tool's description and its input say the number in force, and a refusal of more acts says that `oad author --max-acts`
   * raises it. Each look still starts from the app's first state and keeps its own time limit and limit on returned text.
   */
  maxActs?: number;
  /** Drafts that run at once, at most. Default 3. */
  maxRunning?: number;
  /** The time limit of each look, in milliseconds. Default: the look's own. */
  lookTimeoutMs?: number;
  /** The time limit for working out what a change does, in milliseconds. Default: the time limit of a look. */
  explainTimeoutMs?: number;
  /** The longest the checks of a version, with its sample document, may have taken in a thread for it to be started, in milliseconds. Default 2000. */
  maxStartCheckMs?: number;
  /** The entry of the threads the drafts' work runs in; for a test that stands in for them. Default: the tools' own. */
  threadEntry?: URL;
  /** Further options for the host that runs the drafts: its timeouts and limits, and whether a page is sent the result of an act only once what it changed is written. */
  host?: Pick<RunOptions, 'timeouts' | 'limits' | 'writeBeforeResult'>;
  /**
   * Whether the server appends a line to `.calls.jsonl` in the drafts folder
   * as it starts and as each call ends: the tool, how long the call took, how
   * large its input and its answer were, and nothing a caller wrote. Default
   * false here; `serveAuthoringStdio` keeps the record unless this is false.
   */
  recordCalls?: boolean;
  /** The size of `.calls.jsonl`, in bytes, past which it is moved to `.calls.1.jsonl` and begun again. Default 1 MiB. */
  maxCallsFileBytes?: number;
  /** The clock the record times calls by, in milliseconds since 1970. Default `Date.now`. */
  clock?: () => number;
  /**
   * Whether the server carries the app's screen for a client that draws
   * pages under tool calls: the page shows the app in the chat, and reaches
   * its running instance through the tools of the page. A client that does
   * not say it draws them sees no difference. Default true.
   */
  screen?: boolean;
  /** The server's own lines, such as why the screen's page could not be built. Never written to the protocol stream. Default: standard error. */
  log?: (line: string) => void;
  /** Builds the screen's page in place of the package's own; for a test. */
  screenBuilder?: ScreenBuilder;
  /** How long a request waits for the screen's page to be built, in milliseconds; for a test. Default 15000. */
  screenWaitMs?: number;
  /** Whether add_asset may fetch a picture from the web. Default true. */
  fetch?: boolean;
  /**
   * The hosts add_asset fetches from: a list of host names, where one that
   * starts with a dot takes every host under it, or `'any'`. Default
   * `DEFAULT_FETCH_HOSTS`, libraries of pictures that are free to reuse.
   */
  fetchHosts?: 'any' | readonly string[];
  /** The `User-Agent` of a fetch in place of the tools' own: 1 to 200 characters from space to tilde. */
  fetchUserAgent?: string;
  /** Only for tests, to lead a fetch to a server of the test's own: see `FetchBytesOptions.testOnly`. Nothing else sets it. */
  testOnlyFetch?: FetchBytesOptions['testOnly'];
  /**
   * Whether add_asset makes a person's own picture fit, given by its path,
   * when it is larger than one picture may be or a HEIC: on a Mac, with the
   * picture tool every Mac has (see `fit-picture.ts`). Default true.
   */
  shrink?: boolean;
  /** Only for tests, a stand-in for the picture tool and the system: see `FitSettings.testOnly`. Nothing else sets it. */
  testOnlyFit?: FitSettings['testOnly'];
}

export interface AuthoringServer {
  /** The SDK server, to connect to a transport. */
  server: Server;
  drafts: Drafts;
  /** Closes every draft that runs, then the server. */
  close(): Promise<void>;
  /** Resolves once everything is closed. */
  closed: Promise<void>;
}

function version(): string {
  try {
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: unknown };
    return typeof manifest.version === 'string' ? manifest.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function text(lines: readonly string[]): CallToolResult {
  return { content: [{ type: 'text', text: cut(lines.join('\n'), MAX_RESULT_CHARS, 'the rest was left out') }] };
}

/** Why a call of the tools themselves was refused, beside the refusals of the drafts store. */
type ToolRefusalCode = 'unknown-tool' | 'stopping' | 'busy' | 'bad-input' | 'unknown-topic' | 'unknown-example' | 'no-value' | 'failed' | BytesRefusalCode;

/** The refusal behind each refused result, for the record of calls: its code, and the diagnostics of a draft that failed its checks. */
const refusals = new WeakMap<CallToolResult, Refusal>();

function refuse(code: RefusalCode | ToolRefusalCode | ImportRefusalCode, message: string, extra: readonly string[] = [], diagnostics?: readonly unknown[]): CallToolResult {
  const result: CallToolResult = { content: [{ type: 'text', text: cut([message, ...extra].join('\n'), MAX_RESULT_CHARS, 'the rest was left out') }], isError: true };
  refusals.set(result, { code, ...(diagnostics === undefined ? {} : { diagnostics }) });
  return result;
}

/** The results that kept a definition unfinished, or made the app from one, for the record of calls. */
const unfinishedOutcomes = new WeakMap<CallToolResult, 'kept' | 'made'>();

function fromRefusal(r: DraftRefusal): CallToolResult {
  // A message that ends with a colon leads into the diagnostics itself.
  const extra = r.diagnostics === undefined ? [] : [...(r.message.endsWith(':') ? [] : ['Diagnostics:']), ...r.diagnostics.map((d) => `- ${d}`)];
  if (r.look !== undefined && r.diagnostics === undefined) extra.push(...noteLines(r.look));
  if (r.after !== undefined) extra.push(...r.after);
  const result = refuse(r.code, r.message, extra, r.code === 'checks' ? r.look?.diagnostics : undefined);
  if (r.kept === true) unfinishedOutcomes.set(result, 'kept');
  return result;
}

/** `to` with the screen's data or marker and the handle `from` carries. */
function carried(from: CallToolResult, to: CallToolResult): CallToolResult {
  if (from.structuredContent !== undefined) to.structuredContent = from.structuredContent;
  if (from._meta !== undefined) to._meta = from._meta;
  return to;
}

/**
 * Ends `result` with `line` as its last line, in place, within the bound
 * its text keeps: `bound`, or its own length when that is longer (a text
 * cut at its bound carries a note past it). A text that would grow past
 * that is cut first, with a note, so that the line is always there and the
 * bound always holds.
 */
export function endWith(result: CallToolResult, line: string, bound: number): CallToolResult {
  let at = -1;
  for (let i = result.content.length - 1; i >= 0; i--) {
    if (result.content[i]!.type === 'text') {
      at = i;
      break;
    }
  }
  if (at < 0) {
    result.content.push({ type: 'text', text: line });
    return result;
  }
  const text = (result.content[at] as { type: 'text'; text: string }).text.replace(/\n+$/, '');
  const limit = Math.max(bound, text.length);
  let body = text;
  if (body.length + 1 + line.length > limit) {
    const mark = '\n[cut to make room for the line below]';
    body = `${body.slice(0, Math.max(0, limit - 1 - line.length - mark.length))}${mark}`;
  }
  result.content[at] = { type: 'text', text: `${body}\n${line}` };
  return result;
}

function indented(screen: string): string[] {
  return screen.split('\n').map((l) => `  ${l}`);
}

/** Creates the authoring tool server over a drafts folder, which is made (readable by its owner only) when it does not exist. */
export async function createAuthoringServer(options: AuthoringServerOptions): Promise<AuthoringServer> {
  if (options.fetch !== undefined && typeof options.fetch !== 'boolean') throw new Error('fetch must be true or false.');
  if (options.shrink !== undefined && typeof options.shrink !== 'boolean') throw new Error('shrink must be true or false.');
  if (options.maxActs !== undefined) {
    const problem = maxActsProblem(options.maxActs);
    if (problem !== undefined) throw new Error(problem);
  }
  const maxActs = options.maxActs ?? DEFAULT_MAX_ACTS;
  const fitting: FitSettings = { enabled: options.shrink !== false, ...(options.testOnlyFit === undefined ? {} : { testOnly: options.testOnlyFit }) };
  if (options.fetchHosts !== undefined) {
    const problem = fetchHostsProblem(options.fetchHosts);
    if (problem !== undefined) throw new Error(problem);
  }
  if (options.fetchUserAgent !== undefined) {
    const problem = fetchUserAgentProblem(options.fetchUserAgent);
    if (problem !== undefined) throw new Error(problem);
  }
  const fetching: PictureFetch = {
    allowed: options.fetch !== false,
    hosts: options.fetchHosts === undefined ? DEFAULT_FETCH_HOSTS : options.fetchHosts === 'any' ? 'any' : [...options.fetchHosts],
    ...(options.fetchUserAgent === undefined ? {} : { userAgent: options.fetchUserAgent }),
    ...(options.testOnlyFetch === undefined ? {} : { testOnly: options.testOnlyFetch }),
  };
  const drafts = await openDrafts({
    folder: options.drafts,
    ...(options.maxDefinitionBytes === undefined ? {} : { maxDefinitionBytes: options.maxDefinitionBytes }),
    ...(options.maxIncluded === undefined ? {} : { maxIncluded: options.maxIncluded }),
    ...(options.lookTimeoutMs === undefined ? {} : { lookTimeoutMs: options.lookTimeoutMs }),
    ...(options.explainTimeoutMs === undefined ? {} : { explainTimeoutMs: options.explainTimeoutMs }),
    ...(options.threadEntry === undefined ? {} : { threadEntry: options.threadEntry }),
    // The store times a start's checks by the same bound the server starts a version by.
    ...(options.maxStartCheckMs === undefined ? {} : { maxStartCheckMs: options.maxStartCheckMs }),
  });
  // The kept pictures are swept soon after the server starts and once a day after that, in the background.
  const stopSweeps = options.sweepPictures === false ? () => {} : drafts.pictures.sweepOnSchedule(options.sweepPictures === undefined || options.sweepPictures === true ? {} : options.sweepPictures);
  const runs = new DraftRuns({ drafts, ...(options.maxRunning === undefined ? {} : { maxRunning: options.maxRunning }), ...(options.host === undefined ? {} : { host: options.host }), ...(options.maxStartCheckMs === undefined ? {} : { maxStartCheckMs: options.maxStartCheckMs }) });
  const serverVersion = version();
  const screenOn = options.screen !== false;
  const server = new Server({ name: 'oad-author', title: SERVER_TITLE, version: serverVersion, description: SERVER_DESCRIPTION, websiteUrl: SERVER_WEBSITE, icons: serverIcons() }, { capabilities: screenOn ? { tools: {}, resources: {}, ...SCREEN_SERVER_CAPABILITIES } : { tools: {} }, instructions: INSTRUCTIONS });
  const clock = options.clock ?? Date.now;
  const journal = options.recordCalls === true ? new CallJournal(drafts.folder, options.maxCallsFileBytes === undefined ? {} : { maxBytes: options.maxCallsFileBytes }) : undefined;
  let inFlight = 0;
  let stopping = false;
  const log = options.log ?? ((line: string): void => void process.stderr.write(`${line}\n`));
  // The handles that name a draft for the page, and the page key that only the page's own document carries.
  const handles = screenOn ? new PageHandles(drafts, { log }) : undefined;
  const screen = screenOn ? wireScreen(server, drafts, { log, ...(handles === undefined ? {} : { pageKey: () => handles.pageKey() }), ...(options.screenBuilder === undefined ? {} : { builder: options.screenBuilder }), ...(options.screenWaitMs === undefined ? {} : { waitMs: options.screenWaitMs }) }) : undefined;
  // The road to each draft's running app, and the page's tools, for a client that draws screens.
  // What could not be evaluated while a draft's app ran in the chat, for the next result of a tool about it.
  const running = new RunningProblems(drafts.folder);
  const road = screenOn ? createAppRoad({ runs, drafts, problems: running }) : undefined;
  const pageTools = road !== undefined && handles !== undefined ? createPageTools({ road, handles, documents: (name) => drafts.documentFile(name), pictures: (name) => drafts.pagePictures(name) }) : undefined;
  const idle = journal !== undefined ? new IdleCalls(journal) : undefined;
  /** Makes a handle for the draft's page, when a result carries the app. */
  const minter = (name: string) => async (): Promise<string | undefined> => handles?.mint(name);
  // The address of each draft this server started, for the screen's data; only drafts that run are kept.
  const addresses = new Map<string, string>();
  const started = (name: string, url: string): void => {
    for (const known of [...addresses.keys()]) if (!runs.isRunning(known)) addresses.delete(known);
    addresses.set(name, url);
  };
  const runningAt = (name: string): string | undefined => (runs.isRunning(name) ? addresses.get(name) : undefined);
  /**
   * Whether a changed draft's screen may be carried: the changed version runs here now, or the draft does not
   * run and its checks were timed and were quick enough for a start. A version this server would not start is
   * not given to a page to run either.
   */
  const drawable = async (name: string, replaced: Replaced): Promise<boolean> => {
    if (screen?.draws() !== true) return false;
    if (replaced.state === 'replaced') return true;
    // A draft another process runs starts the version on disk by itself, under the same bound, once it sees it; one it held back is not given to a page.
    if (replaced.state !== 'not-running' && replaced.state !== 'elsewhere') return false;
    if (replaced.state === 'elsewhere' && replaced.held !== undefined) return false;
    const looked = await drafts.ensureLooked(name);
    if (!looked.ok) return false;
    const ms = drafts.checkTime(name, looked.digest, looked.key);
    return typeof ms === 'number' && ms <= (options.maxStartCheckMs ?? MAX_START_CHECK_MS);
  };
  /** The result of a tool that carries the screen, with the screen's data, or a marker in its place, and the handle, for a client that draws screens. */
  const withScreen = async (result: CallToolResult, name: string, address: string | undefined, sentence?: string): Promise<CallToolResult> => (screen?.draws() === true ? screen.carry(result, name, address, sentence, (digest, key) => startable(name, digest, key, runs.isRunning(name)), minter(name)) : result);
  /** The result with a marker that says the newest version was not started, and the handle, for a client that draws screens. */
  const notStarted = async (result: CallToolResult, name: string, address: string | undefined): Promise<CallToolResult> => (screen?.draws() === true ? screen.notStarted(result, name, address, minter(name)) : result);
  /**
   * Whether the definition with `digest` and the sample whose key with it is `key` are what this server started
   * (when the draft runs), or were looked at and timed as quick enough to start (when it does not).
   */
  const startable = (name: string, digest: string, key: string, running: boolean): boolean => {
    if (running) return runs.startedWith(name)?.key === key;
    const ms = drafts.checkTime(name, digest, key);
    return drafts.lookedDigest(name) === digest && typeof ms === 'number' && ms <= (options.maxStartCheckMs ?? MAX_START_CHECK_MS);
  };
  /** Whether the client is shown apps in the chat: it draws pages under tool calls, and this server carries the screen. */
  const showsApps = (): boolean => screen?.draws() === true;
  /** Whether a result carries the app for the chat to show. A marker that says why the chat shows none is not the app. */
  const carries = (result: CallToolResult): boolean => result.structuredContent !== undefined && !('omitted' in result.structuredContent);
  /** What a start stopped to make room, in the words for this client. */
  const stoppedLine = (stopped: readonly string[]): string => (showsApps() ? closedWords(stopped, runs.maxRunning) : stoppedWords(stopped, runs.maxRunning));

  const author = (): HistoryAuthor => {
    const name = server.getClientVersion()?.name;
    const id = typeof name === 'string' ? Array.from(terminalText(name.slice(0, 1000), 1000).trim()).slice(0, 64).join('').trim() : '';
    if (id === '') return { kind: 'agent', id: DEFAULT_AUTHOR_ID };
    // A client named as the tools or as an unnamed client is recorded under another id, so that an entry under either is true.
    return { kind: 'agent', id: id === TOOLS_AUTHOR.id || id === DEFAULT_AUTHOR_ID ? `client-${id}` : id };
  };

  // The sizes the descriptions name are those this server enforces.
  const described = toolDescriptions(drafts.sizes, maxActs);
  const shownDescribed = shownDescriptions(drafts.sizes);
  const tools: Tool[] = (Object.keys(INPUT_SCHEMAS) as ToolName[]).map((name) => titled({ name, description: described[name], inputSchema: (name === 'add_asset' ? addAssetSchema(fetching) : name === 'create_app' ? createSchema(drafts.sizes) : name === 'look_at_app' ? lookSchema(maxActs) : INPUT_SCHEMAS[name]) as unknown as Tool['inputSchema'] }));
  // A client that is shown apps in the chat reads of the chat where the others read of an address.
  const shownTools: Tool[] = tools.map((t) => ({ ...t, description: shownDescribed[t.name as ToolName] ?? t.description }));
  server.setRequestHandler(ListToolsRequestSchema, async () => (screen?.draws() === true ? { tools: await screen.tools(shownTools, pageToolList().map(titled)) } : { tools }));

  const nameOf = (tool: string, args: Record<string, unknown>): { ok: true; name: string } | { ok: false; result: CallToolResult } => {
    const problem = draftNameProblem(args['name']);
    return problem === undefined ? { ok: true, name: args['name'] as string } : { ok: false, result: refuse('bad-name', `${tool}: ${problem}`) };
  };

  const guide = (args: Record<string, unknown>): CallToolResult => {
    const topic = textField('guide', 'topic', args['topic'], 64, true);
    if (!topic.ok) return refuse('bad-input', topic.message);
    const example = textField('guide', 'example', args['example'], 64, true);
    if (!example.ok) return refuse('bad-input', example.message);
    if (topic.value !== undefined && example.value !== undefined) return refuse('bad-input', 'guide takes a topic or an example, not both. Ask for one, then the other.');
    const topics = guideTopics();
    const examples = guideExamples();
    if (example.value !== undefined) {
      const found = examples.find((e) => e.name === example.value);
      if (found === undefined) return refuse('unknown-example', `There is no example named "${terminalText(example.value, 64)}". The examples are: ${examples.map((e) => e.name).join(', ')}.`);
      const lines = [`Example "${found.name}": ${found.title}. ${found.summary}`, found.definition.trimEnd()];
      if (found.sample !== undefined) lines.push('', `The sample document of "${found.name}". It is saved as sample-data.json beside the definition; pass it as sample to create_app.`, found.sample.trimEnd());
      return text(lines);
    }
    if (topic.value !== undefined) {
      if (!topics.some((t) => t.id === topic.value)) return refuse('unknown-topic', `There is no guide topic "${terminalText(topic.value, 64)}". The topics are: ${topics.map((t) => t.id).join(', ')}.`);
      return text([readGuide(topic.value)]);
    }
    return text([
      readGuide('start').trimEnd(),
      '',
      'Topics, read one with { "topic": "<id>" }:',
      ...topics.map((t) => `- ${t.id}: ${t.title}. ${t.summary}`),
      '',
      'Examples, each a whole app; read one with { "example": "<name>" }:',
      ...examples.map((e) => `- ${e.name}: ${e.title}. ${e.summary}`),
    ]);
  };

  /** The design system the draft's app names under `uses.design`, as its definition gives it; undefined for none, or when the draft cannot be read. */
  const designRef = async (name: string): Promise<{ id: string; version: string } | undefined> => {
    try {
      const read = await drafts.readDraft(name);
      if (!read.ok) return undefined;
      const uses = read.definition['uses'];
      const ref = typeof uses === 'object' && uses !== null && !Array.isArray(uses) ? (uses as Record<string, unknown>)['design'] : undefined;
      if (typeof ref !== 'object' || ref === null) return undefined;
      const { id, version } = ref as Record<string, unknown>;
      return typeof id === 'string' && typeof version === 'string' ? { id, version } : undefined;
    } catch {
      return undefined;
    }
  };

  /** The design system the draft's app names, when the app as the host runs it does not find it; undefined otherwise, and when the draft cannot be read. */
  const designNotFound = async (name: string): Promise<{ id: string; version: string } | undefined> => {
    try {
      const read = await drafts.readDraft(name);
      if (!read.ok) return undefined;
      const design = await drafts.designNamed(read.definition, name);
      return design !== undefined && !design.found ? design : undefined;
    } catch {
      return undefined;
    }
  };

  /**
   * The lines of a result that created or changed a draft whose look warned that the design system the app names
   * was not found, the look being what the app is drawn by; none otherwise. The id and version are the definition's.
   */
  const designLines = async (name: string, look: LookResult | undefined): Promise<string[]> => {
    const warned = (look?.warnings ?? []).some((d) => d.code === 'uses.designNotFound' && d.pointer === '/uses/design');
    if (!warned) return [];
    const ref = await designRef(name);
    return ref === undefined ? [] : designNotFoundLines(ref.id, ref.version);
  };

  const createApp = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const named = nameOf('create_app', args);
    if (!named.ok) return named.result;
    return made(named.name, { definition: args['definition'], ...(args['sample'] === undefined ? {} : { sample: args['sample'] }), intent: args['intent'] as string });
  };

  /**
   * Makes a draft and answers as `create_app` does, for this client. A draft
   * made from a file (`fromFile`) is recorded as the tools' own, is never put
   * in the place of another, and its result says that its text is data.
   */
  const made = async (name: string, input: { definition: unknown; sample?: unknown; intent: string }, fromFile?: { digest: string; located: readonly string[] }): Promise<CallToolResult> => {
    return drafts.exclusive(name, async () => {
      const created = await drafts.createDraft({ name, ...input, by: author(), ...(fromFile === undefined ? {} : { fromFile: { digest: fromFile.digest } }) });
      if (!created.ok) {
        if (fromFile !== undefined && created.code === 'exists') return refuse('exists', `Something named "${name}" is in the drafts folder already, and import_app never replaces it. Call import_app again with another name.`);
        return fromRefusal(created);
      }
      return createdAnswer(name, created, fromFile);
    });
  };

  /**
   * The result of an app that was made: by create_app or import_app, or by a change_app that mended a definition
   * kept unfinished, which answers exactly as create_app does. Runs inside the draft's `exclusive`.
   */
  const createdAnswer = async (name: string, created: CreateResult, fromFile?: { digest: string; located: readonly string[] }): Promise<CallToolResult> => {
    const look = created.look;
    const design = await designLines(name, look);
    const head = fromFile === undefined ? `Created "${name}": ${created.app.name}, version ${created.app.version}.` : `Created "${name}" from the file: ${created.app.name}, version ${created.app.version}. ${IMPORTED_SENTENCE}`;
    const rest = (shown: boolean): string[] => {
      const lines = [...(created.carried ?? []), ...(created.languages ?? []), ...withoutPictureLine(created.withoutPicture, 'imported'), ...locatedLines(fromFile?.located), '', ...askedLines(look, shown), ''];
      const first = look.screens[0];
      if (first !== undefined) lines.push('First screen:', ...indented(first.text));
      const tail = [...warningLines(look), ...costLines(look), ...design, ...problemLines(look), ...noteLines(look)];
      if (tail.length > 0) lines.push('', ...tail);
      return lines;
    };
    const lines = [head];
    if (showsApps()) {
      // The chat is where the app is: nothing is started here. Its checks are timed first, as for a start, so that a page is never given a version that would not start.
      const ready = await runs.timeForStart(name);
      let shown: CallToolResult;
      if (ready.ok && (await drawable(name, { state: 'not-running' }))) {
        shown = await withScreen(text([head, ...rest(true)]), name, undefined, SCREEN_SENTENCE);
        if (carries(shown)) return shown;
      } else shown = await notStarted(text([]), name, undefined);
      const why = omittedOf(shown);
      // A result that carries a marker in the app's place says why; the page under this call opens the app itself when it can.
      if (why !== undefined) return carried(shown, text([head, notShownSentence('app', why), ...(why === 'not-started' ? whyNotStarted(name, ready) : []), ...rest(true)]));
      // The notice is served in the page's place, so the chat shows nothing: the app is opened in the person's browser.
      lines.push(notShownSentence('app'));
    }
    const opened = await runs.open(name);
    if (opened.ok) started(name, opened.url);
    if (opened.ok) {
      lines.push(`Address for the person: ${opened.url}`, showsApps() ? CREATED_OPEN_SENTENCE : `Give the person this address now, before you check or improve anything: they open it in their browser, and the page updates by itself after each change. ${opened.elsewhere === true ? ELSEWHERE_SENTENCE : 'It works while this server runs.'}`);
      if (opened.stopped.length > 0) lines.push(stoppedLine(opened.stopped));
    } else lines.push(`The app could not be started: ${opened.message}`, opened.measured === true ? 'Its files are kept.' : 'Its files are kept; open_app tries again.');
    lines.push(...rest(false));
    return text(lines);
  };

  /** The line of a result that names the assets that came without their picture, when there are any. */
  const withoutPictureLine = (names: readonly string[] | undefined, how: 'imported' | 'undone'): string[] => {
    if (names === undefined || names.length === 0) return [];
    const list = names.slice(0, 20).map((n) => `"${terminalText(n, 64)}"`).join(', ') + (names.length > 20 ? ` and ${names.length - 20} more` : '');
    return how === 'imported'
      ? [`These assets came without their picture, so they will not show until one is added with add_asset: ${list}.`]
      : [`These assets came back without their picture, which these tools no longer keep, so they will not show until it is added again with add_asset: ${list}.`];
  };

  /**
   * The warnings of a result that names the pictures of an imported file that tell where they were taken. The
   * pictures are the document's own and are kept as they are; the warning is for the person who passes the file on.
   */
  const locatedLines = (names: readonly string[] | undefined): string[] => {
    if (names === undefined || names.length === 0) return [];
    const lines = names.slice(0, 20).map((n) => `Warning: ${assetLocationWarning(`"${terminalText(n, 64)}"`)}.`);
    if (names.length > 20) lines.push(`Warning: ${names.length - 20} more pictures of the app tell where they were taken.`);
    return lines;
  };

  /** Why a created app was not started, from the timing of its checks. */
  const whyNotStarted = (name: string, ready: Awaited<ReturnType<DraftRuns['timeForStart']>>): string[] => {
    if (!ready.ok) return [`It could not be started: ${ready.message}`, 'Its files are kept.'];
    // The reason the timing itself gave: a timing that got no thread was not slow.
    if (ready.timed === 'closed') return ['It was not started, since the tools are closing.', 'Its files are kept.'];
    const ms = ready.timed;
    const max = options.maxStartCheckMs ?? MAX_START_CHECK_MS;
    if (typeof ms === 'number' && ms <= max) return ['Its files are kept.'];
    return [`It was not started, since ${slowWords(ms, max)}.`, 'Its files are kept.'];
  };

  const importApp = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const intent = textField('import_app', 'intent', args['intent'], MAX_INTENT);
    if (!intent.ok) return refuse('bad-input', intent.message);
    if (args['name'] !== undefined) {
      const named = nameOf('import_app', args);
      if (!named.ok) return named.result;
    }
    const read = await readImportFile(args['path'], drafts.sizes.definitionFileBytes);
    if (!read.ok) return refuse(read.code, read.message);
    const name = (args['name'] as string | undefined) ?? nameFromFile(read.stem, MAX_DRAFT_NAME);
    if (name === undefined) return refuse('bad-name', 'import_app: no name could be made from the file\'s name. Give the app a name with name.');
    const problem = draftNameProblem(name);
    if (problem !== undefined) return refuse('bad-name', `import_app: the name made from the file's name cannot be used. Give the app a name with name: ${problem}`);
    return made(name, { definition: read.value, intent: intent.value! }, { digest: read.digest, located: assetsWithLocation(read.value) });
  };

  const afterChange = async (name: string): Promise<Replaced> => runs.replace(name);

  /**
   * The result of a change or of taking one back. For a client that is shown apps: the changed app in the chat,
   * with lines true for what the person sees there wherever the app runs; and when the result cannot carry the
   * app, a marker in its place and a sentence that says why. For any other client: the lines as the version's
   * start went. `body(shown)` gives the lines up to the page's, `shown` when the client is shown apps; `after`
   * gives the lines that follow.
   */
  const changedResult = async (name: string, replaced: Replaced, version: string, body: (shown: boolean) => string[], after: readonly string[]): Promise<CallToolResult> => {
    const build = (how: 'plain' | 'shown' | 'not-shown', why?: 'too-large' | 'not-started'): string[] => {
      const page = pageLines(replaced, version, how);
      return [...body(how !== 'plain'), ...(how === 'not-shown' ? ['', notShownSentence('version', why)] : []), ...(page.length > 0 ? ['', ...page] : []), ...(after.length > 0 ? ['', ...after] : [])];
    };
    if (!showsApps()) return text(build('plain'));
    let shown: CallToolResult;
    if (await drawable(name, replaced)) {
      shown = await withScreen(text(build('shown')), name, runningAt(name), CHANGED_SENTENCE);
      if (carries(shown)) return shown;
    } else shown = await notStarted(text([]), name, runningAt(name));
    // The page under this call then has what it needs to show the app that runs, and says why it shows no newer one.
    return carried(shown, text(build('not-shown', omittedOf(shown))));
  };

  const changeApp = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const named = nameOf('change_app', args);
    if (!named.ok) return named.result;
    const name = named.name;
    return drafts.exclusive(name, async () => {
      const changed = await drafts.changeOrMend({ name, patch: args['patch'], intent: args['intent'] as string, by: author(), ...(args['sample'] === undefined ? {} : { sample: args['sample'] }) });
      if (!changed.ok) return fromRefusal(changed);
      // A patch that mended a definition kept unfinished made the app: the result is the one create_app gives.
      if ('made' in changed) {
        const out = await createdAnswer(name, changed.made);
        unfinishedOutcomes.set(out, 'made');
        return out;
      }
      return changeAnswer(name, changed, []);
    });
  };

  /** The result of a change, after `head`: its version, what happened to its history, and what it does in plain words. */
  const changeAnswer = async (name: string, changed: ChangeResult, head: readonly string[]): Promise<CallToolResult> => {
    const replaced = await afterChange(name);
    const lines: string[] = [...head];
    if (changed.definitionChanged) {
      const v = terminalText(changed.version, 40);
      const from = terminalText(changed.previousVersion, 40);
      if (changed.majorRaised === true) {
        lines.push(`Changed "${name}" to version ${v}, a new major version raised by itself from ${from}: the change removes or renames ${RELIED_ON}, and the standard asks for a new major version when a change does.`);
      } else if (changed.versionRaised) {
        const skipped = raiseVersion(changed.previousVersion) !== changed.version ? ', above every version its history holds,' : '';
        lines.push(`Changed "${name}" to version ${v}, raised by itself from ${from}${skipped} since the patch left the version as it was.`);
      } else lines.push(`Changed "${name}" to version ${v}.`);
      if (changed.breaking === true) {
        const next = raiseMajor(changed.previousVersion);
        lines.push(`The change removes or renames ${RELIED_ON}, and the standard asks for a new major version when a change does, but version ${v} does not raise the major number of ${from}.${next === undefined ? '' : ` Raise it with change_app: { "op": "replace", "path": "/version", "value": "${next}" }.`}`);
      }
      // What the change does could not be worked out, so neither could whether it asks for a new major version; a change that raised the major number itself needs no more.
      if (changed.toldUnknown !== undefined && !majorAbove(changed.version, changed.previousVersion)) {
        const major = raiseMajor(changed.previousVersion);
        lines.push(`If this change removed or renamed an action, an input of an action, an export or a value agents can read, raise the major number of the version yourself, since the tools could not work that out${major === undefined ? '' : `: change_app with { "op": "replace", "path": "/version", "value": "${major}" }`}.`);
      }
    } else lines.push(`Changed the sample document of "${name}"; the definition stays at version ${terminalText(changed.version, 40)}.`);
    if (changed.sample !== 'kept') lines.push(`The sample document was ${changed.sample}.`);
    if (changed.recordedOutside) lines.push('The file differed from the end of its history: it was changed outside these tools, or an earlier change was not finished. The difference is recorded in the history before this change, so that the history is whole.');
    if (changed.historyStarted?.why === 'rolled-over') lines.push('The history had reached its bounds, so it was kept aside and a new one started from the app as it was before this change.');
    if (changed.historyStarted?.why === 'unreadable') lines.push(`The history could not be read (${terminalText(changed.historyStarted.detail ?? '', 200)}); it is kept aside, and a new one started from the app as it was before this change.`);
    if (changed.historyStarted?.why === 'missing') lines.push('The app had no history; one was started from the app as it was before this change.');
    if (changed.languages !== undefined) lines.push(...changed.languages);
    if (changed.explanation !== undefined) lines.push('', 'The change in plain words:', changed.explanation);
    if (changed.leftBehind !== undefined) lines.push('', ...changed.leftBehind);
    if (changed.carried !== undefined) lines.push('', changed.carried);
    const body = (shown: boolean): string[] => (changed.definitionChanged ? [...lines, '', ...toldLines(changed.told, changed.toldUnknown, shown)] : lines);
    return changedResult(name, replaced, changed.version, body, [...warningLines(changed.look), ...costLines(changed.look), ...(await designLines(name, changed.look)), ...problemLines(changed.look)]);
  };

  const addAsset = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const named = nameOf('add_asset', args);
    if (!named.ok) return named.result;
    const name = named.name;
    // The draft is checked before anything is read or fetched for it.
    const at = await drafts.check(name);
    if (!at.ok) return fromRefusal(at);
    const asked = await askedPicture(args, fetching, fitting);
    if (!asked.ok) return refuse(asked.code, asked.message);
    return drafts.exclusive(name, async () => {
      const added = await drafts.addAsset({
        name,
        asset: asked.asset,
        bytes: asked.bytes,
        ...(asked.source === undefined ? {} : { source: asked.source }),
        ...(asked.credit === undefined ? {} : { credit: asked.credit }),
        replace: asked.replace,
        ...(asked.intent === undefined ? {} : { intent: asked.intent }),
        by: author(),
      });
      if (!added.ok) return fromRefusal(added);
      const e = added.entry;
      const what = `a ${pictureTypeName(e.type)} picture of ${e.width} by ${e.height} pixels, ${added.bytes} bytes (${sizeWords(added.bytes)})`;
      const head = [
        ...(asked.fitted === undefined ? [] : [asked.fitted]),
        added.replaced ? `Replaced the asset "${asked.asset}" of "${name}" with ${what}.` : `Added the asset "${asked.asset}" to "${name}": ${what}.`,
        ...(asked.removed === undefined ? [] : [asked.removed]),
        `Show it with "source": "asset:${asked.asset}" in a core:image control, or as the source of an image shape in a core:canvas scene or symbol.`,
        ...(asked.credit === undefined ? [`If the picture's license asks for a credit, give it one: change_app with { "op": "add", "path": "/assets/${asked.asset}/credit", "value": "<author>, <license>" }.`] : []),
        '',
      ];
      return changeAnswer(name, added.change, head);
    });
  };

  const unpackApp = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const named = nameOf('unpack_app', args);
    if (!named.ok) return named.result;
    const name = named.name;
    return drafts.exclusive(name, async () => {
      const done = await drafts.unpackDraft({ name, by: author(), ...(args['keepExisting'] === true ? { keepExisting: true } : {}), ...(args['confirm'] === true ? { confirm: true } : {}) });
      if (!done.ok) return fromRefusal(done);
      await afterChange(name);
      return text(unpackLines(done));
    });
  };

  const undoChange = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const named = nameOf('undo_change', args);
    if (!named.ok) return named.result;
    const name = named.name;
    return drafts.exclusive(name, async () => {
      const undone = await drafts.undoDraft({ name, by: author() });
      if (!undone.ok) return fromRefusal(undone);
      const replaced = await afterChange(name);
      // The difference between the file and its history was recorded by the tools; who made it is not known.
      const recordedByTools = undone.undone.by.kind === TOOLS_AUTHOR.kind && undone.undone.by.id === TOOLS_AUTHOR.id && undone.undone.intent === OUTSIDE_INTENT;
      const by = recordedByTools ? 'recorded by these tools; who made it is not known' : `by ${undone.undone.by.kind} ${undone.undone.by.id}`;
      const lines = [`Took back "${undone.undone.intent}" (version ${undone.undone.version}, ${by}). "${name}" is now at version ${terminalText(undone.version, 40)}.`];
      lines.push(...withoutPictureLine(undone.withoutPicture, 'undone'));
      if (undone.recordedOutside) lines.push('That was the difference between the file and the end of its history (a change made outside these tools, or an earlier change that was not finished), recorded so that the history is whole.');
      if (undone.recordedWhy === 'widens') lines.push('Taking it back widens what the app may do, so it is recorded in the history as a change of its own; taking back again would bring back what was just taken back.');
      else if (undone.recorded) lines.push('Whether taking it back widens what the app may do could not be worked out, so it is recorded in the history as a change of its own; taking back again would bring back what was just taken back. Tell the person to look over the app before they use it.');
      if (undone.languages !== undefined) lines.push(...undone.languages);
      if (undone.explanation !== undefined) lines.push('', 'The change in plain words:', undone.explanation);
      const body = (shown: boolean): string[] => [...lines, '', ...toldLines(undone.told, undone.toldUnknown, shown)];
      return changedResult(name, replaced, undone.version, body, [...warningLines(undone.look), ...costLines(undone.look), ...(await designLines(name, undone.look)), ...problemLines(undone.look)]);
    });
  };

  const lookAtApp = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const named = nameOf('look_at_app', args);
    if (!named.ok) return named.result;
    const options = lookOptionsOf(args, maxActs);
    if (!options.ok) return refuse('bad-input', options.message);
    const result: LookResult | DraftRefusal = await drafts.lookDraft(named.name, { ...options.value, maxActs });
    if ('message' in result) return fromRefusal(result);
    // A copy the file carries that stands in front of another draft with its id is said once, after the look.
    const shadow = await drafts.exclusive(named.name, () => drafts.shadowOf(named.name));
    const out: CallToolResult = { content: [{ type: 'text', text: shadow === undefined ? lookText(result) : `${lookText(result)}\n\n${shadow}` }] };
    if (!result.ok) {
      out.isError = true;
      const failed = result.diagnostics !== undefined && result.diagnostics.length > 0;
      refusals.set(out, failed ? { code: 'checks', diagnostics: result.diagnostics! } : { code: 'not-open' });
    }
    return out;
  };

  const readApp = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const named = nameOf('read_app', args);
    if (!named.ok) return named.result;
    const pointer = textField('read_app', 'pointer', args['pointer'], 2000, true);
    if (!pointer.ok) return refuse('bad-input', pointer.message);
    const languages = languagesField(args['languages']);
    if (!languages.ok) return refuse('bad-input', languages.message);
    const found = await drafts.readDraft(named.name);
    // A definition kept unfinished is read as an app is, after what is still wrong with it.
    let kept: UnfinishedRecord | undefined;
    if (!found.ok && found.code === 'unfinished') {
      const k = await drafts.unfinishedDraft(named.name);
      if (!k.ok) return fromRefusal(k);
      kept = k.record;
    } else if (!found.ok) return fromRefusal(found);
    const read = found.ok ? found : { definition: kept!.definition, version: typeof kept!.definition['version'] === 'string' ? kept!.definition['version'] : '' };
    // The copies the file carries are not printed, as the data of pictures is not: a line after the JSON says what they are.
    let value: unknown = withoutIncluded(read.definition);
    const at = pointer.value;
    const readParts = kept === undefined && hasIncluded(read.definition) ? await drafts.partsOf(read.definition, named.name) : undefined;
    const carriedSaid = readParts === undefined ? [] : await drafts.carriedLines(named.name, read.definition, readParts.ok ? readParts.parts : NO_PARTS);
    if (at !== undefined && at !== '') {
      let tokens: string[] | undefined;
      try {
        tokens = parsePointer(at);
      } catch {
        tokens = undefined;
      }
      if (tokens === undefined) return refuse('bad-input', `read_app: "${terminalText(at, 200)}" is not a JSON pointer; one starts with a slash, such as "/state".`);
      for (const t of tokens) {
        if (Array.isArray(value) && /^(?:0|[1-9][0-9]*)$/.test(t) && Number(t) < value.length) value = value[Number(t)];
        else if (value !== null && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, t)) value = (value as Record<string, unknown>)[t];
        else if (tokens[0] === 'included' && hasIncluded(read.definition)) return refuse('no-value', `read_app: included holds the copies of other apps that came with the file of "${named.name}", and they are not printed. ${carriedSaid.join(' ')}`.trimEnd());
        else return refuse('no-value', `read_app: there is no value at ${terminalText(at, 200)} in "${named.name}". Read the whole definition, or a part above it, to see the paths there are.`);
      }
    }
    const whole = at === undefined || at === '';
    const unfinished = kept === undefined ? '' : ', unfinished';
    const head = whole ? `"${named.name}", version ${terminalText(read.version, 40)}${unfinished}:` : `"${named.name}", version ${terminalText(read.version, 40)}${unfinished}, at ${terminalText(at, 200)}:`;
    // A whole read of an app in several languages shows the default language's texts; the other tables are said after the JSON, and do not count toward its bound.
    let shown: ReturnType<typeof withLanguages> | undefined;
    let languageLines: string[] = [];
    try {
      shown = whole ? withLanguages(value, languages.value) : undefined;
      languageLines = shown === undefined ? [] : leftOutLines(shown, appLanguages(read.definition as never));
    } catch {
      // Only a definition kept unfinished gets here: its tables of texts are not what a definition that passes holds.
      shown = undefined;
      languageLines = ['Its texts in other languages are shown by language once the definition passes its checks; this is the whole definition as it is kept.'];
    }
    const after = [...languageLines, ...carriedSaid];
    if (kept === undefined && (await drafts.isUnfinished(named.name))) after.push(unfinishedBesideLine(named.name));
    const json = cut(safeJson(shown === undefined ? value : shown.value, MAX_READ_CHARS), MAX_READ_CHARS, 'read a part of it with pointer, such as "/surfaces/visual/views"');
    const before = kept === undefined ? '' : `${unfinishedReadLines(named.name, kept).join('\n')}\n`;
    return { content: [{ type: 'text', text: `${before}${head}\n${json}${after.length === 0 ? '' : `\n\n${after.join('\n')}`}` }] };
  };

  const openApp = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const named = nameOf('open_app', args);
    if (!named.ok) return named.result;
    const name = named.name;
    return drafts.exclusive(name, async () => {
      const opened = await runs.open(name);
      if (!opened.ok) return fromRefusal(opened);
      started(name, opened.url);
      const lines = [`"${name}" ${opened.started ? 'was started and runs' : 'runs'} at ${opened.url}`];
      if (!showsApps()) lines.push(`Give the person this address to open in their browser. ${opened.elsewhere === true ? ELSEWHERE_SENTENCE : 'It works while this server runs; after the server starts again, open_app gives a new one.'}`);
      if (opened.note !== undefined) lines.push(opened.note);
      const missing = await designNotFound(name);
      if (missing !== undefined) lines.push(designNotFoundSentence(missing.id, missing.version));
      if (opened.stopped.length > 0) lines.push(stoppedLine(opened.stopped));
      const shadow = await drafts.shadowOf(name);
      if (shadow !== undefined) lines.push(shadow);
      if (!showsApps()) return text(lines);
      // For a client that is shown apps, what to tell the person ends the text.
      lines.push('', OPENED_SENTENCE);
      // An address that still serves the version before carries no definition: the page shows the version that runs, and says the newest was not started.
      if (!opened.current) return notStarted(text(lines), name, opened.url);
      // An app another process runs carries its definition once it was looked at and timed here as a start would be.
      if (opened.elsewhere === true && !(await drawable(name, { state: 'elsewhere' }))) return notStarted(text(lines), name, opened.url);
      return withScreen(text(lines), name, opened.url);
    });
  };

  const listApps = async (): Promise<CallToolResult> => {
    const all = await drafts.listDrafts();
    const unfinished = await drafts.unfinishedDrafts();
    const kept = unfinished.length === 0 ? [] : ['', unfinishedListHead(), ...unfinished.map(unfinishedListLine)];
    if (all.length === 0) return text(['There are no apps yet. create_app makes one.', ...kept]);
    const shows = showsApps();
    const lines: string[] = [];
    for (const d of all.slice(0, 200)) {
      // For a client that is shown apps, the line says nothing of running: the person sees an app in the chat wherever it runs.
      if (shows) {
        lines.push(d.app !== undefined ? `${d.name}: "${d.app.name}", version ${d.app.version}` : `${d.name}: cannot be read (${d.problem ?? 'unknown'})`);
        continue;
      }
      const run = runs.isRunning(d.name) ? runs.startedWith(d.name) : undefined;
      // What runs is what the files hold only when the definition and the sample that run are the files' own: a change of either that was not started leaves it behind.
      const behind = run !== undefined && !(await runs.current(d.name));
      const state = run !== undefined ? (behind ? `running${run.version === '' ? '' : ` version ${run.version}`}, but not the app as its files are now: the newest change of its definition or sample data was not started` : 'running') : (await runs.where(d.name)) === 'elsewhere' ? 'running in another copy of these tools' : 'not running in this server';
      lines.push(d.app !== undefined ? `${d.name}: "${d.app.name}", version ${d.app.version}, ${state}` : `${d.name}: cannot be read (${d.problem ?? 'unknown'}), ${state}`);
    }
    if (all.length > 200) lines.push(`and ${all.length - 200} more`);
    lines.push(...kept);
    return text(lines);
  };

  /** The use report of a draft, from the host's record of its real use; what it shows is recorded as shown. */
  const readUseReport = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const named = nameOf(USE_REPORT_TOOL, args);
    if (!named.ok) return named.result;
    const name = named.name;
    const at = await drafts.check(name);
    if (!at.ok) return fromRefusal(at);
    const use = await useOf(drafts, name);
    if (use === undefined) return refuse('not-a-definition', `The definition of "${name}" cannot be read as an app with an id, so its record of use cannot be found. read_app shows the definition.`);
    const shown = await readShown(drafts.folder, name);
    const out = text([useReportText(name, use.read, use.actions, shown)]);
    if (use.read.state === 'read') await markShown(drafts.folder, name, use.read.summary);
    return out;
  };

  /**
   * The line that ends a result about the draft `name` while the model has not been shown something that went wrong
   * in its real use; undefined when there is none, or when it cannot be worked out.
   */
  const lineFor = async (name: string): Promise<string | undefined> => {
    try {
      if (!(await drafts.check(name)).ok) return undefined;
      const lines: string[] = [];
      const use = await useOf(drafts, name);
      const line = use === undefined ? undefined : useLine(use.read, await readShown(drafts.folder, name));
      if (line !== undefined) lines.push(line);
      lines.push(...(await runningLines(name)));
      return lines.length === 0 ? undefined : lines.join('\n');
    } catch {
      return undefined;
    }
  };

  /** A line for each problem of the draft's app as it ran in the chat that the model was not told yet; each is told once. */
  const runningLines = async (name: string): Promise<string[]> => {
    const { problems, beyond } = await takeProblems(drafts.folder, name);
    if (problems.length === 0 && beyond === 0) return [];
    const read = await drafts.readDraft(name);
    const definition = read.ok ? read.definition : undefined;
    const version = read.ok ? read.version : undefined;
    const lines = problems.map((p) => runningProblemLine(p, definition, version, (t, max) => terminalText(t, max)));
    if (beyond > 0) lines.push(`While the app ran in the chat, ${beyond} more ${beyond === 1 ? 'problem was' : 'problems were'} seen than these tools keep; look_at_app shows what the screens hold.`);
    return lines;
  };

  /** The bound a tool's text keeps today, which the line must not push it past. */
  const boundOf = (tool: ToolName, args: Record<string, unknown>): number => {
    if (tool === 'read_app') return MAX_READ_CHARS;
    if (tool === 'look_at_app') {
      const options = lookOptionsOf(args, maxActs);
      const limits = options.ok ? lookLimits(options.value) : undefined;
      return limits?.ok === true ? limits.maxChars : MAX_RESULT_CHARS;
    }
    return MAX_RESULT_CHARS;
  };

  const handlers: Record<ToolName, (args: Record<string, unknown>) => CallToolResult | Promise<CallToolResult>> = {
    guide,
    create_app: createApp,
    import_app: importApp,
    change_app: changeApp,
    add_asset: addAsset,
    look_at_app: lookAtApp,
    read_app: readApp,
    open_app: openApp,
    list_apps: listApps,
    undo_change: undoChange,
    read_use_report: readUseReport,
    unpack_app: unpackApp,
  };

  const answer = async (request: CallToolRequest): Promise<CallToolResult> => {
    const tool: unknown = request.params.name;
    if (typeof tool !== 'string' || !Object.hasOwn(handlers, tool)) return refuse('unknown-tool', `There is no tool "${terminalText(tool, 64)}". The tools are: ${Object.keys(handlers).join(', ')}.`);
    if (stopping) return refuse('stopping', 'These tools are closing; nothing more is done.');
    if (inFlight >= MAX_CALLS) return refuse('busy', `These tools are working on ${MAX_CALLS} calls already. Try this one again in a moment.`);
    const fields = fieldsOf(tool as ToolName, request.params.arguments);
    if (!fields.ok) return refuse('bad-input', fields.message);
    inFlight++;
    try {
      const result = await handlers[tool as ToolName](fields.value);
      // A result about one draft ends with the line about its real use, while there is something in it the model was not shown.
      const name = fields.value['name'];
      if (tool === USE_REPORT_TOOL || typeof name !== 'string' || draftNameProblem(name) !== undefined) return result;
      const line = await lineFor(name);
      return line === undefined ? result : endWith(result, line, boundOf(tool as ToolName, fields.value));
    } catch {
      return refuse('failed', `${tool} failed in a way the tools did not expect, and nothing more is known. Read the app with read_app or list_apps to see where it stands, and try again.`);
    } finally {
      inFlight--;
    }
  };

  /** A call of a tool of the app's page, for a client that draws screens: recorded as the page's, and a poll that got nothing new only counted. */
  const pageCall = async (tool: Parameters<typeof pageCallRecord>[0]['tool'], args: unknown, arrived: number): Promise<CallToolResult> => {
    const done: PageCall = stopping ? { result: { content: [{ type: 'text', text: 'The app is closing.' }], isError: true, structuredContent: { oadApp: 1, refused: 'stopping', message: 'The app is closing.' } }, idle: false } : await pageTools!.call(tool, args);
    if (journal !== undefined) {
      const ended = clock();
      if (done.idle && done.app !== undefined) idle?.count(done.app, arrived, ended - arrived);
      else journal.add(() => pageCallRecord({ tool, args, arrived, ended, done }));
    }
    return done.result;
  };

  const toolNames = Object.keys(handlers);
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const arrived = clock();
    // A connection that carried a call of a model's tool never answers what the app asks the person, whatever comes after.
    if (Object.hasOwn(handlers, request.params.name)) pageTools?.closeAnswers();
    // The page's tools exist only for a client that draws screens; for any other they are unknown tools.
    if (pageTools !== undefined && isPageTool(request.params.name) && screen?.draws() === true) return pageCall(request.params.name, request.params.arguments, arrived);
    const result = await answer(request);
    if (journal !== undefined) {
      const ended = clock();
      const { name, arguments: args } = request.params;
      const unfinished = unfinishedOutcomes.get(result);
      journal.add(() => callRecord({ tool: name, args, arrived, ended, result, refusal: refusals.get(result), ...(unfinished === undefined ? {} : { unfinished }), tools: toolNames, topics: () => guideTopics().map((t) => t.id), examples: () => guideExamples().map((e) => e.name) }));
    }
    return result;
  });
  if (journal !== undefined) {
    const started = clock();
    journal.add(() => ({ at: new Date(started).toISOString(), pid: process.pid, event: 'start', version: serverVersion }));
  }

  let closing: Promise<void> | undefined;
  let resolveClosed!: () => void;
  const closed = new Promise<void>((r) => (resolveClosed = r));
  const close = (): Promise<void> => {
    closing ??= (async () => {
      stopping = true;
      stopSweeps();
      // Every question a page holds is answered now, with nothing new.
      pageTools?.close();
      await road?.close();
      await running.close();
      await runs.closeAll();
      await server.close().catch(() => {});
      // The polls counted since the last line are written, and the last lines of the record waited for, `RECORD_CLOSE_WAIT_MS` at most.
      idle?.close();
      if (journal !== undefined) await Promise.race([journal.settled(), new Promise<void>((r) => setTimeout(r, RECORD_CLOSE_WAIT_MS).unref())]);
      resolveClosed();
    })();
    return closing;
  };
  const previous = server.onclose;
  server.onclose = () => {
    previous?.();
    void close();
  };
  return { server, drafts, close, closed };
}
