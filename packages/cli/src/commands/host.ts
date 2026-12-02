/**
 * `oad run`, `oad serve-mcp` and `oad approve`: thin wrappers over the host
 * package. Options are checked here and passed on exactly; everything the
 * host logs goes to standard error, made safe to print.
 */
import { Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { basename, dirname, join } from 'node:path';
import { UsageError, all, expectPositionals, one, parseArgs } from '../args.ts';
import type { OptionSpecs, Parsed } from '../args.ts';
import { openInBrowser, openableUrl } from '../browser.ts';
import { EXIT_OK, EXIT_PROBLEM, EXIT_USAGE, shown } from '../context.ts';
import type { Context } from '../context.ts';
import { readJsonFile } from '../files.ts';
import { WatchedRun, fingerprint, readVersion, watchFiles } from '../watch.ts';
import type { AppFiles } from '../watch.ts';
import { isHostError, loadHost } from '../host.ts';
import { block, inline, json } from '../text.ts';
import type { AgentOptions, AgentStdioOptions, AppSource, ApproveOptions, HostModule, LogKind, PersonSpec, RunOptions, RunningApp } from '../types.ts';

const SOURCE: OptionSpecs = {
  help: {},
  sample: { value: true },
  'no-sample': {},
  registry: { value: true, repeat: true },
  data: { value: true },
  as: { value: true },
  roles: { value: true },
  config: { value: true, repeat: true },
  without: { value: true, repeat: true },
};

export const RUN_OPTIONS: OptionSpecs = {
  ...SOURCE,
  person: { value: true, repeat: true },
  people: { value: true },
  port: { value: true },
  agent: {},
  'agent-for': { value: true },
  'agent-tools': { value: true },
  'agent-resources': { value: true },
  dev: {},
  open: {},
  offline: {},
  watch: {},
  language: { value: true },
};

export const SERVE_MCP_OPTIONS: OptionSpecs = {
  ...SOURCE,
  'agent-tools': { value: true },
  'agent-resources': { value: true },
  confirm: { value: true },
  'approve-all': {},
};

export const APPROVE_OPTIONS: OptionSpecs = { ...SOURCE, 'approve-all': {}, json: {}, language: { value: true } };

const APPROVE_ALL_WARNING = 'warning: --approve-all grants every permission the app asks for without asking anyone. Use it only for testing.\n';

function plainId(value: string, option: string): string {
  if (inline(value) !== value || value.trim() !== value) throw new UsageError(`--${option}: may not contain control characters or surrounding spaces`);
  return value;
}

/** Names separated by commas. An empty list item is passed on for the host to refuse. */
function commaList(value: string): string[] {
  return value.split(',');
}

/** The most languages `--language` takes. */
const MAX_LANGUAGES = 8;

/**
 * `--language <tag>[,<tag>...]`: the languages of the person in front of
 * this host, in order of preference, each a BCP 47 tag in its canonical
 * form. Undefined when the flag is not given.
 */
function languagesOf(parsed: ReturnType<typeof parseArgs>): string[] | undefined {
  const value = one(parsed, 'language');
  if (value === undefined) return undefined;
  const tags = commaList(value).map((t) => t.trim());
  const canonical = (t: string): boolean => {
    try {
      return t.length <= 35 && /^[A-Za-z0-9-]+$/.test(t) && Intl.getCanonicalLocales(t)[0] === t;
    } catch {
      return false;
    }
  };
  if (tags.length === 0 || tags.length > MAX_LANGUAGES || !tags.every(canonical)) {
    throw new UsageError(`--language takes 1 to ${MAX_LANGUAGES} language tags in their canonical form, separated by commas, such as ar or ar-EG,en`);
  }
  return [...new Set(tags)];
}

/**
 * `--config alias.field=value`, repeatable: the value is JSON when it parses
 * as JSON and a string otherwise. The host and the runtime check the rest.
 */
function configOf(parsed: Parsed): Record<string, unknown> | undefined {
  const given = all(parsed, 'config');
  if (given.length === 0) return undefined;
  const config = new Map<string, unknown>();
  for (const item of given) {
    const eq = item.indexOf('=');
    if (eq <= 0) throw new UsageError('--config takes alias.field=value, such as --config http.baseUrl=https://example.com');
    const key = item.slice(0, eq);
    const raw = item.slice(eq + 1);
    if (config.has(key)) throw new UsageError(`--config gives ${key} more than once`);
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      value = raw;
    }
    config.set(key, value);
  }
  return Object.fromEntries(config);
}

function appSource(ctx: Context, parsed: Parsed): AppSource {
  expectPositionals(parsed, ['file']);
  const file = parsed.positionals[0]!;
  if (file === '-') throw new UsageError('give the definition as a file path');
  const source: AppSource = { definition: ctx.path(file) };
  const registry = all(parsed, 'registry');
  if (registry.length > 0) source.registry = registry.map((d) => ctx.path(d));
  const sample = one(parsed, 'sample');
  if (sample !== undefined && parsed.flags.has('no-sample')) throw new UsageError('give --sample or --no-sample, not both');
  if (sample !== undefined) source.sample = ctx.path(sample);
  if (parsed.flags.has('no-sample')) source.sample = false;
  const data = one(parsed, 'data');
  if (data !== undefined) source.data = ctx.path(data);
  const as = one(parsed, 'as');
  if (as !== undefined) source.person = { id: plainId(as, 'as') };
  const roles = one(parsed, 'roles');
  if (roles !== undefined) source.roles = commaList(roles);
  const config = configOf(parsed);
  if (config !== undefined) source.config = config;
  const without = all(parsed, 'without');
  if (without.length > 0) {
    for (const name of without) {
      if (!/^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)*$/.test(name)) throw new UsageError('--without takes a capability alias, such as camera, or part.alias for a part');
    }
    source.without = [...new Set(without)];
  }
  return source;
}

/** `--person id[:name[:role,role]]`. A name that holds a colon is given in a --people file. */
function personOf(value: string): PersonSpec {
  const parts = value.split(':');
  if (parts.length > 3) throw new UsageError('--person takes id, id:name or id:name:role,role (a name with a colon goes in a --people file)');
  const [id, name, roles] = parts as [string, string | undefined, string | undefined];
  const person: PersonSpec = { id, name: name === undefined || name === '' ? id : name };
  if (roles !== undefined) person.roles = roles === '' ? [] : commaList(roles);
  return person;
}

/** The people of the instance from --person or --people. --as, --person and --people do not mix. */
async function peopleOf(ctx: Context, parsed: Parsed, source: AppSource): Promise<void> {
  const persons = all(parsed, 'person');
  const file = one(parsed, 'people');
  const given = [source.person !== undefined ? '--as' : undefined, persons.length > 0 ? '--person' : undefined, file !== undefined ? '--people' : undefined].filter((g) => g !== undefined);
  if (given.length > 1) throw new UsageError(`give the people with one of --as, --person or --people, not ${given.join(' and ')}`);
  if (persons.length === 0 && file === undefined) return;
  if (source.roles !== undefined) throw new UsageError("--roles gives the owner's roles with --as; with --person or --people, give each person's roles there");
  // The file is passed on as the host's people list, which the host checks.
  source.people = persons.length > 0 ? persons.map(personOf) : ((await readJsonFile(ctx.path(file!), shown(file!))) as PersonSpec[]);
}

function nameList(parsed: Parsed, option: string): string[] | undefined {
  const value = one(parsed, option);
  if (value === undefined) return undefined;
  const items = value.split(',').map((s) => s.trim());
  if (items.some((s) => s === '')) throw new UsageError(`--${option} takes names separated by commas, with none empty`);
  for (const item of items) plainId(item, option);
  return items;
}

function agentFilter(parsed: Parsed): AgentOptions | undefined {
  const tools = nameList(parsed, 'agent-tools');
  const resources = nameList(parsed, 'agent-resources');
  if (tools === undefined && resources === undefined) return undefined;
  const agent: AgentOptions = {};
  if (tools !== undefined) agent.tools = tools;
  if (resources !== undefined) agent.resources = resources;
  return agent;
}

async function host(ctx: Context): Promise<HostModule | undefined> {
  try {
    return await (ctx.io.host ?? loadHost)();
  } catch (error) {
    ctx.err(`oad: the host package could not be loaded: ${inline(error instanceof Error ? error.message : String(error), 1000)}\n`);
    return undefined;
  }
}

function reportError(ctx: Context, mod: HostModule | undefined, error: unknown, doing: string): number {
  if (isHostError(mod, error)) ctx.err(`oad: ${inline(error.message, 2000)} (${inline(error.code, 200)})\n`);
  else ctx.err(`oad: ${doing}: ${inline(error instanceof Error ? error.message : String(error), 2000)}\n`);
  return EXIT_PROBLEM;
}

/**
 * The codes of what the host refuses at start about what it was given:
 * configuration the app does not declare, people or roles that do not fit,
 * a data directory set up by someone else or with other roles, or data an
 * earlier version wrote. The command was used wrongly for this app and data.
 */
const REFUSED_AT_START: ReadonlySet<string> = new Set(['host.options', 'host.data']);

/** A failure to start: a refusal of what was given is one line in the host's words with a usage error's status. */
function startFailed(ctx: Context, mod: HostModule, error: unknown, doing: string): number {
  if (isHostError(mod, error) && REFUSED_AT_START.has(error.code)) {
    ctx.err(`oad: ${inline(error.message, 2000)} (${inline(error.code, 200)})\n`);
    return EXIT_USAGE;
  }
  return reportError(ctx, mod, error, doing);
}

/** A writable stream that hands decoded text to `write`. */
function textStream(write: (text: string) => void): Writable {
  const decoder = new StringDecoder('utf8');
  return new Writable({
    decodeStrings: false,
    write(chunk: unknown, _encoding, callback) {
      const text = typeof chunk === 'string' ? chunk : decoder.write(chunk as Buffer);
      if (text !== '') write(text);
      callback();
    },
    final(callback) {
      const rest = decoder.end();
      if (rest !== '') write(rest);
      callback();
    },
  });
}

/**
 * Waits until the app closes by itself or is interrupted. On the first
 * interruption the app is closed and the status is 0 once it has; a second
 * interruption gives up waiting (status 130).
 */
function untilClosed(ctx: Context, mod: HostModule, app: { close(): Promise<void>; closed: Promise<void> }): Promise<number> {
  return new Promise((resolve) => {
    let stopping = false;
    let settled = false;
    let unsubscribe: (() => void) | undefined;
    const settle = (code: number): void => {
      if (settled) return;
      settled = true;
      unsubscribe?.();
      resolve(code);
    };
    unsubscribe = ctx.io.onSignal?.((signal) => {
      if (stopping) {
        ctx.err('oad: stopping without waiting for the app to close\n');
        settle(130);
        return;
      }
      stopping = true;
      ctx.err(`Stopping (${inline(signal, 40)}).\n`);
      app
        .close()
        .then(() => app.closed)
        .then(
          () => settle(EXIT_OK),
          (error: unknown) => settle(reportError(ctx, mod, error, 'the app did not close cleanly')),
        );
    });
    app.closed.then(
      () => {
        if (!stopping) {
          ctx.err('The app stopped.\n');
          settle(EXIT_OK);
        }
      },
      (error: unknown) => {
        if (!stopping) settle(reportError(ctx, mod, error, 'the app stopped with an error'));
      },
    );
  });
}

/** A short name for the MCP client configuration, taken from the file name. */
function serverName(definition: string): string {
  const name = basename(definition).replace(/\.oad\.json$|\.json$/, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  return name === '' ? 'oad-app' : name.slice(0, 64);
}

/** The app's name as the host gives it (`RunningApp.name`), cleaned, or the file name when it gives none. */
function appName(app: RunningApp, definition: string): string {
  const name = (app as { name?: unknown }).name;
  if (typeof name === 'string' && name.trim() !== '') return inline(name, 120);
  return inline(basename(definition), 120);
}

/**
 * The kinds of the host's log lines that the first lines already say, with
 * addresses that open nothing (the listening lines carry no token). The host
 * marks them with the `kind` it passes to `log`; no line is known by its
 * wording.
 */
const RESTATED: ReadonlySet<string> = new Set(['listening', 'agent']);
/** The kind of the host's line when the app runs on with no page open, said once in a person's words. */
const BACKGROUND = 'unattended';
const BACKGROUND_SAID = 'No page is open, and the app keeps running because it was allowed to work in the background. Press Ctrl+C to stop it.\n';

/** Every token an address or the agent carries, so that none reaches the log. */
function tokensOf(app: RunningApp): string[] {
  const tokens: string[] = [];
  if (app.agent !== undefined && app.agent.token !== '') tokens.push(app.agent.token);
  const urls = [app.url, ...(app.people ?? []).flatMap((p) => Object.values(p.urls ?? {}))];
  for (const url of urls) {
    try {
      for (const segment of new URL(url).pathname.split('/')) if (segment.length >= 16) tokens.push(segment);
    } catch {
      // Not an address; nothing to keep out.
    }
  }
  return tokens;
}

/** The first lines: the app's name, whose address is which, the agent, and how to stop. */
function printStart(ctx: Context, name: string, app: RunningApp, configName: string): void {
  const out: string[] = [];
  const people = Array.isArray(app.people) && app.people.length > 0 ? app.people : [{ id: '', name: '', owner: true, urls: { browser: app.url } }];
  const addresses = people.flatMap((p) => {
    const devices = Object.entries(p.urls);
    return devices.map(([device, url]) => ({ label: `${inline(p.name, 80)}${p.owner ? ' (owner)' : ''}${devices.length > 1 ? ` on ${inline(device, 64)}` : ''}`, url: inline(url, 2000) }));
  });
  const title = ctx.paintOut('bold', name);
  if (addresses.length === 1) {
    out.push(`Running ${title}.`, `Open ${addresses[0]!.url}`);
  } else {
    out.push(people.length > 1 ? `Running ${title} for ${people.length} people. Each opens their own address:` : `Running ${title}. Open it on each device at its own address:`);
    const width = Math.max(...addresses.map((a) => a.label.length));
    for (const a of addresses) out.push(`  ${a.label.padEnd(width)}  ${a.url}`);
  }
  if (app.agent !== undefined) {
    const forName = people.find((p) => p.id === app.agent!.for)?.name ?? app.agent.for;
    out.push(`Agent acting for ${inline(forName, 80)}: ${inline(app.agent.url, 2000)}`);
    out.push("MCP client configuration (it holds the agent's access token; keep it private):");
    const config = { mcpServers: { [configName]: { type: 'http', url: app.agent.url, headers: { Authorization: `Bearer ${app.agent.token}` } } } };
    out.push(json(config).trimEnd());
  }
  out.push('Press Ctrl+C to stop.');
  ctx.out(`${out.join('\n')}\n`);
}

export async function runCommand(argv: readonly string[], ctx: Context): Promise<number> {
  for (const arg of argv) {
    if (arg === '--') break;
    if (arg === '--mode' || arg.startsWith('--mode=')) throw new UsageError('--mode is no longer taken: the app follows the colour mode of the system');
  }
  const parsed = parseArgs(argv, RUN_OPTIONS);
  const options: RunOptions = appSource(ctx, parsed);
  const languages = languagesOf(parsed);
  if (languages !== undefined) options.languages = languages;
  await peopleOf(ctx, parsed, options);
  const port = one(parsed, 'port');
  if (port !== undefined) {
    if (!/^[0-9]{1,5}$/.test(port) || Number(port) > 65535) throw new UsageError('--port must be a whole number from 0 to 65535');
    options.port = Number(port);
  }
  const filter = agentFilter(parsed);
  const agentFor = one(parsed, 'agent-for');
  const agent = parsed.flags.has('agent') || agentFor !== undefined;
  if (filter !== undefined && !agent) throw new UsageError('--agent-tools and --agent-resources are used only with --agent or --agent-for');
  if (agentFor !== undefined) options.agent = { for: agentFor, ...filter };
  else if (agent) options.agent = filter ?? true;
  if (parsed.flags.has('dev')) options.developer = true;
  if (parsed.flags.has('offline')) options.online = false;
  const watching = parsed.flags.has('watch');

  // What the host logs while it starts is held until the first lines are
  // printed. Once the app has started, its tokens are removed from anything
  // logged, so an address and the agent's token appear only where printed.
  let tokens: string[] = [];
  let backgroundSaid = false;
  const redact = (text: string): string => tokens.reduce((t, token) => t.split(token).join('[token]'), text);
  const logLine = (line: string, kind: LogKind | undefined): void => {
    if (kind !== undefined && RESTATED.has(kind)) return;
    if (kind === BACKGROUND) {
      if (!backgroundSaid) ctx.out(BACKGROUND_SAID);
      backgroundSaid = true;
      return;
    }
    ctx.err(`${inline(redact(String(line)), 4000)}\n`);
  };
  let held: [string, LogKind | undefined][] | undefined = [];
  options.log = (line: string, kind?: LogKind) => {
    if (held !== undefined) held.push([String(line), kind]);
    else logLine(line, kind);
  };
  const release = (): void => {
    const lines = held ?? [];
    held = undefined;
    for (const [line, kind] of lines) logLine(line, kind);
  };

  const mod = await host(ctx);
  if (mod === undefined) return EXIT_PROBLEM;
  // With --watch, the version that starts is read as the files are now, before the host reads them.
  const files = watching ? appFiles(ctx, parsed, options) : undefined;
  const first = files === undefined ? undefined : await readVersion(ctx, files, true);
  const read = files === undefined ? undefined : await fingerprint(files);
  let app: RunningApp;
  try {
    app = await mod.runApp(options);
  } catch (error) {
    release();
    return startFailed(ctx, mod, error, 'the app could not start');
  }
  tokens = tokensOf(app);
  printStart(ctx, appName(app, options.definition), app, serverName(options.definition));
  release();
  if (parsed.flags.has('open')) {
    if (!openableUrl(app.url)) ctx.err('note: not opening the address: it is not a web address\n');
    else {
      try {
        await (ctx.io.openUrl ?? ((url: string) => openInBrowser(url)))(app.url);
      } catch (error) {
        ctx.err(`note: could not open the browser: ${inline(redact(error instanceof Error ? error.message : String(error)), 500)}; open the address yourself\n`);
      }
    }
  }
  if (files === undefined) return untilClosed(ctx, mod, app);
  const configName = serverName(options.definition);
  const watched = new WatchedRun({
    ctx,
    mod,
    files,
    app,
    version: first?.ok === true ? first.version : undefined,
    start: (replaces) => mod.runApp(watchStart(options, replaces)),
    nameOf: (running) => appName(running, options.definition),
    onStarted: (running) => {
      tokens = [...new Set([...tokens, ...tokensOf(running)])];
    },
    announce: (shown) => printStart(ctx, appName(shown, options.definition), shown, configName),
  });
  const reload = (): void =>
    void watched.reload().catch((error: unknown) => ctx.err(`oad: the changed files could not be read: ${inline(error instanceof Error ? error.message : String(error), 2000)}\n`));
  const watcher = watchFiles([files.definition, ...(files.sample === undefined ? [] : [files.sample])], reload, {
    onError: (message) => ctx.err(`oad: the files can no longer be watched: ${inline(message, 500)}\n`),
  });
  ctx.err(`Watching ${files.label}${files.sample === undefined ? '' : ` and ${ctx.display(files.sample)}`}: a change starts the new version at the same addresses.\n`);
  // A change made after the files were first read and before the watching began is not missed.
  if ((await fingerprint(files)) !== read) reload();
  try {
    return await untilClosed(ctx, mod, watched);
  } finally {
    watcher.close();
  }
}

/**
 * The options of a start under `--watch`: in place of `replaces`, on its
 * listener, when an app runs; when none runs (a start in place failed after
 * the app closed), as a first start: on the port asked for with `--port`,
 * or on any free port. A port that was free for a while is not returned to
 * unless the person asked for it, since another program may hold it now.
 */
export function watchStart(options: RunOptions, replaces: RunningApp | undefined): RunOptions {
  if (replaces === undefined) return { ...options };
  return { ...options, port: Number(new URL(replaces.url).port), replaces };
}

/** The files `--watch` watches: the definition and the sample document the host uses, or would use once it is there. */
function appFiles(ctx: Context, parsed: Parsed, options: RunOptions): AppFiles {
  const definition = options.definition;
  const sample = options.sample === false ? undefined : typeof options.sample === 'string' ? options.sample : join(dirname(definition), 'sample-data.json');
  return { definition, label: shown(parsed.positionals[0]!), sample, sampleGiven: typeof options.sample === 'string', registry: options.registry ?? [] };
}

export async function serveMcpCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, SERVE_MCP_OPTIONS);
  const options: AgentStdioOptions = appSource(ctx, parsed);
  const filter = agentFilter(parsed);
  if (filter !== undefined) options.agent = filter;
  const confirm = one(parsed, 'confirm');
  if (confirm !== undefined) {
    if (confirm !== 'refuse' && confirm !== 'elicit') throw new UsageError('--confirm must be refuse or elicit');
    options.confirm = confirm;
  }
  if (parsed.flags.has('approve-all')) {
    options.approveAll = true;
    ctx.err(APPROVE_ALL_WARNING);
  }
  // Standard output belongs to the protocol: only the host writes there.
  options.stdin = ctx.io.stdin;
  options.stdout = textStream((text) => ctx.io.stdout(text));
  options.log = (line: string) => ctx.err(`${inline(String(line), 4000)}\n`);

  const mod = await host(ctx);
  if (mod === undefined) return EXIT_PROBLEM;
  let server;
  try {
    server = await mod.serveAgentStdio(options);
  } catch (error) {
    return startFailed(ctx, mod, error, 'the agent surface could not start');
  }
  return untilClosed(ctx, mod, server);
}

export async function approveCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, APPROVE_OPTIONS);
  const options: ApproveOptions = appSource(ctx, parsed);
  const languages = languagesOf(parsed);
  if (languages !== undefined) options.languages = languages;
  if (parsed.flags.has('approve-all')) {
    options.approveAll = true;
    ctx.err(APPROVE_ALL_WARNING);
  }
  // The host's summary and its one question go to standard error, so
  // standard output holds only the outcome.
  options.input = ctx.io.stdin;
  options.output = textStream((text) => ctx.err(block(text)));

  const mod = await host(ctx);
  if (mod === undefined) return EXIT_PROBLEM;
  let result;
  try {
    result = await mod.approveInTerminal(options);
  } catch (error) {
    return startFailed(ctx, mod, error, 'the permission requests could not be reviewed');
  }
  if (parsed.flags.has('json')) ctx.out(json(result));
  else ctx.out(result.ok ? 'The app can open: everything it needs is allowed.\n' : 'The app cannot open yet: something it needs is not allowed or not available here.\n');
  return result.ok ? EXIT_OK : EXIT_PROBLEM;
}
