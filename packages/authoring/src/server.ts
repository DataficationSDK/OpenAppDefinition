/**
 * The tool server that lets a model write an app for a person and see it
 * running: a Model Context Protocol server over a drafts folder, with tools
 * to read the guide, create an app, change it, look at it, read it, open it,
 * list the apps and take a change back.
 *
 * What an app may reach outside itself is allowed by the person, in the
 * app's page, and by nobody else: no tool answers a permission, approves one
 * in advance or passes an approval along, and no tool takes a statement that
 * the person agreed. A change that widens what the app may do in other ways
 * is applied, since the model builds the draft at the person's request, and
 * its result names each such change for the model to tell the person.
 */
import { readFileSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { CallToolRequest, CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { parsePointer } from '@openappdefinition/core';
import type { HistoryAuthor } from '@openappdefinition/core';
import { terminalText } from '@openappdefinition/host';
import type { RunOptions } from '@openappdefinition/host';
import { OUTSIDE_INTENT, TOOLS_AUTHOR, draftNameProblem, majorAbove, openDrafts, raiseMajor, raiseVersion } from './drafts.ts';
import type { DraftRefusal, Drafts } from './drafts.ts';
import { guideExamples, guideTopics, readGuide } from './guide.ts';
import { lookText } from './look.ts';
import type { LookResult } from './look.ts';
import { INPUT_SCHEMAS, fieldsOf, lookOptionsOf, textField } from './server-input.ts';
import type { ToolName } from './server-input.ts';
import { CallJournal, callRecord } from './server-journal.ts';
import { DraftRuns, MAX_START_CHECK_MS, stoppedWords } from './server-runs.ts';
import type { Replaced } from './server-runs.ts';
import { DESCRIPTIONS, INSTRUCTIONS, MAX_RESULT_CHARS, SHOWN_DESCRIPTIONS, askedLines, cut, noteLines, pageLines, problemLines, safeJson, toldLines, warningLines } from './server-text.ts';
import { CHANGED_SENTENCE, CREATED_OPEN_SENTENCE, OPENED_SENTENCE, SCREEN_SENTENCE, closedWords, notShownSentence } from './server-text.ts';
import { SCREEN_SERVER_CAPABILITIES } from './screen-server.ts';
import { wireScreen } from './server-screen.ts';
import type { ScreenBuilder } from './server-screen.ts';

export { DESCRIPTIONS, INSTRUCTIONS } from './server-text.ts';

/** What a change may remove only with a new major version, in words for a model. */
const RELIED_ON = 'something other apps or agents may rely on (an action, an input of an action, an export or a value agents can read)';

/** Calls under way at once across the server, at most. */
export const MAX_CALLS = 8;
/** The longest text read_app returns. */
export const MAX_READ_CHARS = 200_000;
/** The author id recorded for a client that gives no name, or a blank one: never the tools' own id. */
export const DEFAULT_AUTHOR_ID = 'unnamed-client';

export interface AuthoringServerOptions {
  /** The drafts folder, an absolute path: the one folder every look and every run of this server reads from. */
  drafts: string;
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
   * pages under tool calls: a preview of the app on its sample data, shown
   * in the chat. A client that does not say it draws them sees no
   * difference. Default true.
   */
  screen?: boolean;
  /** The server's own lines, such as why the screen's page could not be built. Never written to the protocol stream. Default: standard error. */
  log?: (line: string) => void;
  /** Builds the screen's page in place of the package's own; for a test. */
  screenBuilder?: ScreenBuilder;
  /** How long a request waits for the screen's page to be built, in milliseconds; for a test. Default 15000. */
  screenWaitMs?: number;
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

function refuse(message: string, extra: readonly string[] = []): CallToolResult {
  return { content: [{ type: 'text', text: cut([message, ...extra].join('\n'), MAX_RESULT_CHARS, 'the rest was left out') }], isError: true };
}

function fromRefusal(r: DraftRefusal): CallToolResult {
  const extra = r.diagnostics === undefined ? [] : ['Diagnostics:', ...r.diagnostics.map((d) => `- ${d}`)];
  if (r.look !== undefined && r.diagnostics === undefined) extra.push(...noteLines(r.look));
  return refuse(r.message, extra);
}

function indented(screen: string): string[] {
  return screen.split('\n').map((l) => `  ${l}`);
}

/** Creates the authoring tool server over a drafts folder, which is made (readable by its owner only) when it does not exist. */
export async function createAuthoringServer(options: AuthoringServerOptions): Promise<AuthoringServer> {
  const drafts = await openDrafts({
    folder: options.drafts,
    ...(options.lookTimeoutMs === undefined ? {} : { lookTimeoutMs: options.lookTimeoutMs }),
    ...(options.explainTimeoutMs === undefined ? {} : { explainTimeoutMs: options.explainTimeoutMs }),
    ...(options.threadEntry === undefined ? {} : { threadEntry: options.threadEntry }),
  });
  const runs = new DraftRuns({ drafts, ...(options.maxRunning === undefined ? {} : { maxRunning: options.maxRunning }), ...(options.host === undefined ? {} : { host: options.host }), ...(options.maxStartCheckMs === undefined ? {} : { maxStartCheckMs: options.maxStartCheckMs }) });
  const serverVersion = version();
  const screenOn = options.screen !== false;
  const server = new Server({ name: 'oad-author', version: serverVersion }, { capabilities: screenOn ? { tools: {}, resources: {}, ...SCREEN_SERVER_CAPABILITIES } : { tools: {} }, instructions: INSTRUCTIONS });
  const clock = options.clock ?? Date.now;
  const journal = options.recordCalls === true ? new CallJournal(drafts.folder, options.maxCallsFileBytes === undefined ? {} : { maxBytes: options.maxCallsFileBytes }) : undefined;
  let inFlight = 0;
  let stopping = false;
  const log = options.log ?? ((line: string): void => void process.stderr.write(`${line}\n`));
  const screen = screenOn ? wireScreen(server, drafts, { log, ...(options.screenBuilder === undefined ? {} : { builder: options.screenBuilder }), ...(options.screenWaitMs === undefined ? {} : { waitMs: options.screenWaitMs }) }) : undefined;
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
    if (replaced.state !== 'not-running') return false;
    const looked = await drafts.ensureLooked(name);
    if (!looked.ok) return false;
    const ms = drafts.checkTime(name, looked.digest, looked.key);
    return typeof ms === 'number' && ms <= (options.maxStartCheckMs ?? MAX_START_CHECK_MS);
  };
  /** The result of a tool that carries the screen, with the screen's data for a client that draws screens. */
  const withScreen = async (result: CallToolResult, name: string, address: string | undefined, sentence?: string): Promise<CallToolResult> => (screen?.draws() === true ? screen.carry(result, name, address, sentence, (digest) => startable(name, digest, address !== undefined)) : result);
  /** Whether the definition with `digest` is the one this server started (when the draft runs), or looked at and timed as quick enough to start (when it does not). */
  const startable = (name: string, digest: string, running: boolean): boolean => {
    if (running) return runs.startedDigest(name) === digest;
    const ms = drafts.checkTime(name, digest);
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

  const tools: Tool[] = (Object.keys(INPUT_SCHEMAS) as ToolName[]).map((name) => ({ name, description: DESCRIPTIONS[name], inputSchema: INPUT_SCHEMAS[name] as unknown as Tool['inputSchema'] }));
  // A client that is shown apps in the chat reads of the chat where the others read of an address.
  const shownTools: Tool[] = tools.map((t) => ({ ...t, description: SHOWN_DESCRIPTIONS[t.name as ToolName] ?? t.description }));
  server.setRequestHandler(ListToolsRequestSchema, async () => (screen?.draws() === true ? { tools: await screen.tools(shownTools) } : { tools }));

  const nameOf = (tool: string, args: Record<string, unknown>): { ok: true; name: string } | { ok: false; result: CallToolResult } => {
    const problem = draftNameProblem(args['name']);
    return problem === undefined ? { ok: true, name: args['name'] as string } : { ok: false, result: refuse(`${tool}: ${problem}`) };
  };

  const guide = (args: Record<string, unknown>): CallToolResult => {
    const topic = textField('guide', 'topic', args['topic'], 64, true);
    if (!topic.ok) return refuse(topic.message);
    const example = textField('guide', 'example', args['example'], 64, true);
    if (!example.ok) return refuse(example.message);
    if (topic.value !== undefined && example.value !== undefined) return refuse('guide takes a topic or an example, not both. Ask for one, then the other.');
    const topics = guideTopics();
    const examples = guideExamples();
    if (example.value !== undefined) {
      const found = examples.find((e) => e.name === example.value);
      if (found === undefined) return refuse(`There is no example named "${terminalText(example.value, 64)}". The examples are: ${examples.map((e) => e.name).join(', ')}.`);
      const lines = [`Example "${found.name}": ${found.title}. ${found.summary}`, found.definition.trimEnd()];
      if (found.sample !== undefined) lines.push('', `The sample document of "${found.name}". It is saved as sample-data.json beside the definition; pass it as sample to create_app.`, found.sample.trimEnd());
      return text(lines);
    }
    if (topic.value !== undefined) {
      if (!topics.some((t) => t.id === topic.value)) return refuse(`There is no guide topic "${terminalText(topic.value, 64)}". The topics are: ${topics.map((t) => t.id).join(', ')}.`);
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

  const createApp = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const named = nameOf('create_app', args);
    if (!named.ok) return named.result;
    const name = named.name;
    return drafts.exclusive(name, async () => {
      const created = await drafts.createDraft({ name, definition: args['definition'], ...(args['sample'] === undefined ? {} : { sample: args['sample'] }), intent: args['intent'] as string, by: author() });
      if (!created.ok) return fromRefusal(created);
      const look = created.look;
      const head = `Created "${name}": ${created.app.name}, version ${created.app.version}.`;
      const rest = (shown: boolean): string[] => {
        const lines = ['', ...askedLines(look, shown), ''];
        const first = look.screens[0];
        if (first !== undefined) lines.push('First screen:', ...indented(first.text));
        const tail = [...warningLines(look), ...problemLines(look), ...noteLines(look)];
        if (tail.length > 0) lines.push('', ...tail);
        return lines;
      };
      const lines = [head];
      if (showsApps()) {
        // The chat is where the app is: it is started nowhere. Its checks are timed first, as for a start, so that a page is never given a version this server would not start.
        const ready = await runs.timeForStart(name);
        if (ready.ok && (await drawable(name, { state: 'not-running' }))) {
          const shown = await withScreen(text([head, ...rest(true)]), name, undefined, SCREEN_SENTENCE);
          if (carries(shown)) return shown;
        }
        // A result that does not carry the app says so, whatever the reason.
        lines.push(notShownSentence('app'));
      }
      // Any other case: the app is started for the person's browser, and its address given.
      const opened = await runs.open(name);
      if (opened.ok) started(name, opened.url);
      if (opened.ok) {
        lines.push(`Address for the person: ${opened.url}`, showsApps() ? CREATED_OPEN_SENTENCE : 'Give the person this address now, before you check or improve anything: they open it in their browser, and the page updates by itself after each change. It works while this server runs.');
        if (opened.stopped.length > 0) lines.push(stoppedLine(opened.stopped));
      } else lines.push(`The app could not be started: ${opened.message}`, opened.measured === true ? 'Its files are kept.' : 'Its files are kept; open_app tries again.');
      lines.push(...rest(false));
      if (!showsApps() || !opened.ok) return text(lines);
      // The page under this call then says why it shows no app, when that is known, and its button opens the address.
      const marked = await withScreen(text(lines), name, opened.url);
      return carries(marked) ? text(lines) : marked;
    });
  };

  const afterChange = async (name: string): Promise<Replaced> => runs.replace(name);

  /**
   * The result of a change or of taking one back. For a client that is shown apps: the changed app in the chat,
   * with lines true for what the person sees there; and when the result cannot carry the app, a sentence that
   * says so, and no word of where the app runs. For any other client: the lines as the version's start went.
   * `body(unopened)` gives the lines up to the page's, `unopened` when the client is shown apps and this one is
   * open in no browser; `after` gives the lines that follow.
   */
  const changedResult = async (name: string, replaced: Replaced, version: string, body: (unopened: boolean) => string[], after: readonly string[]): Promise<CallToolResult> => {
    const build = (how: 'plain' | 'shown' | 'not-shown'): string[] => {
      const page = pageLines(replaced, version, how);
      return [...body(how !== 'plain' && replaced.state === 'not-running'), ...(how === 'not-shown' ? ['', notShownSentence('version')] : []), ...(page.length > 0 ? ['', ...page] : []), ...(after.length > 0 ? ['', ...after] : [])];
    };
    if (!showsApps()) return text(build('plain'));
    if (await drawable(name, replaced)) {
      const shown = await withScreen(text(build('shown')), name, runningAt(name), CHANGED_SENTENCE);
      if (carries(shown)) return shown;
    }
    // The page under this call then says why it shows no app, when that is known.
    const marked = await withScreen(text(build('not-shown')), name, runningAt(name));
    return carries(marked) ? text(build('not-shown')) : marked;
  };

  const changeApp = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const named = nameOf('change_app', args);
    if (!named.ok) return named.result;
    const name = named.name;
    return drafts.exclusive(name, async () => {
      const changed = await drafts.changeDraft({ name, patch: args['patch'], intent: args['intent'] as string, by: author(), ...(args['sample'] === undefined ? {} : { sample: args['sample'] }) });
      if (!changed.ok) return fromRefusal(changed);
      const replaced = await afterChange(name);
      const lines: string[] = [];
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
      if (changed.explanation !== undefined) lines.push('', 'The change in plain words:', changed.explanation);
      const body = (unopened: boolean): string[] => (changed.definitionChanged ? [...lines, '', ...toldLines(changed.told, changed.toldUnknown, unopened)] : lines);
      return changedResult(name, replaced, changed.version, body, [...warningLines(changed.look), ...problemLines(changed.look)]);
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
      if (undone.recordedOutside) lines.push('That was the difference between the file and the end of its history (a change made outside these tools, or an earlier change that was not finished), recorded so that the history is whole.');
      if (undone.recordedWhy === 'widens') lines.push('Taking it back widens what the app may do, so it is recorded in the history as a change of its own; taking back again would bring back what was just taken back.');
      else if (undone.recorded) lines.push('Whether taking it back widens what the app may do could not be worked out, so it is recorded in the history as a change of its own; taking back again would bring back what was just taken back. Tell the person to look over the app before they use it.');
      if (undone.explanation !== undefined) lines.push('', 'The change in plain words:', undone.explanation);
      const body = (unopened: boolean): string[] => [...lines, '', ...toldLines(undone.told, undone.toldUnknown, unopened)];
      return changedResult(name, replaced, undone.version, body, [...warningLines(undone.look), ...problemLines(undone.look)]);
    });
  };

  const lookAtApp = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const named = nameOf('look_at_app', args);
    if (!named.ok) return named.result;
    const options = lookOptionsOf(args);
    if (!options.ok) return refuse(options.message);
    const result: LookResult | DraftRefusal = await drafts.lookDraft(named.name, options.value);
    if ('message' in result) return fromRefusal(result);
    const out: CallToolResult = { content: [{ type: 'text', text: lookText(result) }] };
    if (!result.ok) out.isError = true;
    return out;
  };

  const readApp = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const named = nameOf('read_app', args);
    if (!named.ok) return named.result;
    const pointer = textField('read_app', 'pointer', args['pointer'], 2000, true);
    if (!pointer.ok) return refuse(pointer.message);
    const read = await drafts.readDraft(named.name);
    if (!read.ok) return fromRefusal(read);
    let value: unknown = read.definition;
    const at = pointer.value;
    if (at !== undefined && at !== '') {
      let tokens: string[] | undefined;
      try {
        tokens = parsePointer(at);
      } catch {
        tokens = undefined;
      }
      if (tokens === undefined) return refuse(`read_app: "${terminalText(at, 200)}" is not a JSON pointer; one starts with a slash, such as "/state".`);
      for (const t of tokens) {
        if (Array.isArray(value) && /^(?:0|[1-9][0-9]*)$/.test(t) && Number(t) < value.length) value = value[Number(t)];
        else if (value !== null && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, t)) value = (value as Record<string, unknown>)[t];
        else return refuse(`read_app: there is no value at ${terminalText(at, 200)} in "${named.name}". Read the whole definition, or a part above it, to see the paths there are.`);
      }
    }
    const head = at === undefined || at === '' ? `"${named.name}", version ${terminalText(read.version, 40)}:` : `"${named.name}", version ${terminalText(read.version, 40)}, at ${terminalText(at, 200)}:`;
    return { content: [{ type: 'text', text: `${head}\n${cut(safeJson(value, MAX_READ_CHARS), MAX_READ_CHARS, 'read a part of it with pointer, such as "/surfaces/visual/views"')}` }] };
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
      if (!showsApps()) lines.push('Give the person this address to open in their browser. It works while this server runs; after the server starts again, open_app gives a new one.');
      if (opened.note !== undefined) lines.push(opened.note);
      if (opened.stopped.length > 0) lines.push(stoppedLine(opened.stopped));
      // For a client that is shown apps, what to tell the person ends the text.
      if (showsApps()) lines.push('', OPENED_SENTENCE);
      // An address that still serves the version before carries no screen: the screen would show the version that does not run.
      return opened.current ? withScreen(text(lines), name, opened.url) : text(lines);
    });
  };

  const listApps = async (): Promise<CallToolResult> => {
    const all = await drafts.listDrafts();
    if (all.length === 0) return text(['There are no apps yet. create_app makes one.']);
    const shows = showsApps();
    const lines = all.slice(0, 200).map((d) => {
      const run = runs.isRunning(d.name) ? runs.startedWith(d.name) : undefined;
      // The version that runs is not the files' when the newest version was not started.
      const behind = run !== undefined && run.version !== '' && d.app !== undefined && run.version !== d.app.version;
      const state = shows ? (run === undefined ? 'not open in a browser' : 'open in a browser') : run === undefined ? 'not running in this server' : behind ? `running version ${run.version}, not the version its files hold` : 'running';
      return d.app !== undefined ? `${d.name}: "${d.app.name}", version ${d.app.version}, ${state}` : `${d.name}: cannot be read (${d.problem ?? 'unknown'}), ${state}`;
    });
    if (all.length > 200) lines.push(`and ${all.length - 200} more`);
    return text(lines);
  };

  const handlers: Record<ToolName, (args: Record<string, unknown>) => CallToolResult | Promise<CallToolResult>> = {
    guide,
    create_app: createApp,
    change_app: changeApp,
    look_at_app: lookAtApp,
    read_app: readApp,
    open_app: openApp,
    list_apps: listApps,
    undo_change: undoChange,
  };

  const answer = async (request: CallToolRequest): Promise<CallToolResult> => {
    const tool: unknown = request.params.name;
    if (typeof tool !== 'string' || !Object.hasOwn(handlers, tool)) return refuse(`There is no tool "${terminalText(tool, 64)}". The tools are: ${Object.keys(handlers).join(', ')}.`);
    if (stopping) return refuse('The server is stopping; nothing more is done.');
    if (inFlight >= MAX_CALLS) return refuse(`The server is working on ${MAX_CALLS} calls already. Try this one again in a moment.`);
    const fields = fieldsOf(tool as ToolName, request.params.arguments);
    if (!fields.ok) return refuse(fields.message);
    inFlight++;
    try {
      return await handlers[tool as ToolName](fields.value);
    } catch {
      return refuse(`${tool} failed in a way the tools did not expect, and nothing more is known. Read the app with read_app or list_apps to see where it stands, and try again.`);
    } finally {
      inFlight--;
    }
  };

  const toolNames = Object.keys(handlers);
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const arrived = clock();
    const result = await answer(request);
    if (journal !== undefined) {
      const ended = clock();
      const { name, arguments: args } = request.params;
      journal.add(() => callRecord({ tool: name, args, arrived, ended, result, tools: toolNames, topics: () => guideTopics().map((t) => t.id), examples: () => guideExamples().map((e) => e.name) }));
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
      await runs.closeAll();
      await server.close().catch(() => {});
      // The last lines of the record are waited for, a short while at most.
      if (journal !== undefined) await Promise.race([journal.settled(), new Promise<void>((r) => setTimeout(r, 2000).unref())]);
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
