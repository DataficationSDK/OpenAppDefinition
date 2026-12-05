/**
 * `oad author`, `oad guide` and `oad look`: the authoring package from the
 * command line. `author` serves the tools a model uses to write and run apps
 * over standard input and output, for an MCP client that starts it; `guide`
 * prints the guide for writing an app; `look` prints an app's screens as
 * text. The authoring package is imported only when one of these runs.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { UsageError, all, expectPositionals, languagesOf, one, parseArgs } from '../args.ts';
import type { OptionSpecs, Parsed } from '../args.ts';
import { EXIT_OK, EXIT_PROBLEM, EXIT_USAGE } from '../context.ts';
import type { Context } from '../context.ts';
import { maxIncludedOf } from '../carried.ts';
import { parseJson, readCapped, readStreamCapped } from '../files.ts';
import { block, inline, json } from '../text.ts';
import type { AuthoringModule, LookAct } from '../types.ts';

// A specifier held in a variable keeps the type checker from following the
// import into the authoring package; its interface is declared in types.ts.
const AUTHORING_PACKAGE: string = '@openappdefinition/authoring';

async function loadAuthoring(): Promise<AuthoringModule> {
  const mod = (await import(AUTHORING_PACKAGE)) as Partial<AuthoringModule>;
  for (const name of ['look', 'lookText', 'guideTopics', 'readGuide', 'guideExamples', 'serveAuthoringStdio'] as const) {
    if (typeof mod[name] !== 'function') throw new Error(`the authoring package does not export ${name}`);
  }
  return mod as AuthoringModule;
}

async function authoring(ctx: Context): Promise<AuthoringModule | undefined> {
  try {
    return await (ctx.io.authoring ?? loadAuthoring)();
  } catch (error) {
    ctx.err(`oad: the authoring package could not be loaded: ${inline(error instanceof Error ? error.message : String(error), 1000)}\n`);
    return undefined;
  }
}

export const AUTHOR_OPTIONS: OptionSpecs = {
  help: {},
  drafts: { value: true },
  'max-definition-bytes': { value: true },
  'max-included': { value: true },
  'max-acts': { value: true },
  'print-config': {},
  'no-screen': {},
  'no-fetch': {},
  'no-shrink': {},
  'fetch-hosts': { value: true },
  'fetch-user-agent': { value: true },
};

/** A host name as `--fetch-hosts` takes it: letters, digits, hyphens and dots, or a name that starts with a dot for every host under it, or an IP address. */
const FETCH_HOST = /^(?:\.?[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?|\[?[0-9A-Fa-f:.]+\]?)$/;
/** The most hosts `--fetch-hosts` takes. */
const MAX_FETCH_HOSTS = 1000;

/** The hosts `--fetch-hosts` names: `any`, or a list separated by commas. */
function fetchHostsOf(value: string): 'any' | string[] {
  if (value === 'any') return 'any';
  const hosts = value.split(',').map((h) => h.trim());
  if (hosts.length > MAX_FETCH_HOSTS || hosts.some((h) => h === '' || h.length > 253 || !FETCH_HOST.test(h))) {
    throw new UsageError(`--fetch-hosts must be any, or host names separated by commas, such as upload.wikimedia.org,images.example.org (a name that starts with a dot takes every host under it), at most ${MAX_FETCH_HOSTS}`);
  }
  return hosts;
}

/**
 * The largest `--max-acts` takes: the ceiling of the authoring package's
 * setting `maxActs` (`MAX_ACTS_CEILING`), which a test holds equal. The
 * package is imported only when a command needs it, so the number is kept here.
 */
export const MAX_ACTS_CEILING = 1000;

/** `--max-acts <n>`: the most acts one look does. Undefined when the flag is not given, so the setting's default applies. */
function maxActsOf(parsed: Parsed): number | undefined {
  const value = one(parsed, 'max-acts');
  if (value === undefined) return undefined;
  if (!/^[0-9]{1,4}$/.test(value) || Number(value) < 1 || Number(value) > MAX_ACTS_CEILING) throw new UsageError(`--max-acts must be a whole number from 1 to ${MAX_ACTS_CEILING}`);
  return Number(value);
}

/** The range `--max-definition-bytes` takes, in bytes: 1 KB to 1024 MB. */
const MIN_DEFINITION_BYTES = 1024;
const MAX_DEFINITION_BYTES = 1024 * 1024 * 1024;
export const GUIDE_OPTIONS: OptionSpecs = { help: {}, example: { value: true }, sample: {} };
export const LOOK_OPTIONS: OptionSpecs = {
  help: {},
  sample: { value: true },
  'no-sample': {},
  registry: { value: true, repeat: true },
  'max-included': { value: true },
  'max-acts': { value: true },
  as: { value: true },
  person: { value: true, repeat: true },
  decline: { value: true, repeat: true },
  acts: { value: true },
  press: { value: true, repeat: true },
  section: { value: true, repeat: true },
  now: { value: true },
  show: { value: true },
  language: { value: true },
  json: {},
};

/** The file the `oad` command starts from, which an MCP client runs with node: the launcher that checks the Node version first. */
export function entryFile(): string {
  return fileURLToPath(new URL('../../bin/oad.js', import.meta.url));
}

/** Where the Claude desktop app keeps its MCP configuration on this platform. */
export function desktopConfigPath(platform: string, home: string, appData: string | undefined): string {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  if (platform === 'win32') return `${appData ?? join(home, 'AppData', 'Roaming')}\\Claude\\claude_desktop_config.json`;
  return join(home, '.config', 'Claude', 'claude_desktop_config.json');
}

function homeOf(ctx: Context): string {
  const home = ctx.io.env['HOME'] ?? ctx.io.env['USERPROFILE'];
  return home !== undefined && home !== '' ? home : homedir();
}

/** Text written to a stream, passed on as it arrives. */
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

/** Waits until the server stops by itself (its input ended) or is interrupted; a second interruption gives up waiting (status 130). */
function untilClosed(ctx: Context, served: { close(): Promise<void>; closed: Promise<void> }): Promise<number> {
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
        ctx.err('oad: stopping without waiting for the apps to close\n');
        settle(130);
        return;
      }
      stopping = true;
      ctx.err(`Stopping (${inline(signal, 40)}).\n`);
      served.close().then(
        () => settle(EXIT_OK),
        () => settle(EXIT_PROBLEM),
      );
    });
    served.closed.then(
      () => settle(EXIT_OK),
      () => settle(EXIT_PROBLEM),
    );
  });
}

export async function authorCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, AUTHOR_OPTIONS);
  expectPositionals(parsed, []);
  const given = one(parsed, 'drafts');
  const drafts = given === undefined ? join(homeOf(ctx), 'oad-drafts') : ctx.path(given);
  const noScreen = parsed.flags.has('no-screen');
  const limit = one(parsed, 'max-definition-bytes');
  if (limit !== undefined && (!/^[0-9]{1,10}$/.test(limit) || Number(limit) < MIN_DEFINITION_BYTES || Number(limit) > MAX_DEFINITION_BYTES)) {
    throw new UsageError(`--max-definition-bytes must be a whole number of bytes from ${MIN_DEFINITION_BYTES} to ${MAX_DEFINITION_BYTES}`);
  }
  const most = maxIncludedOf(parsed);
  const acts = maxActsOf(parsed);
  const noFetch = parsed.flags.has('no-fetch');
  const noShrink = parsed.flags.has('no-shrink');
  const hostsGiven = one(parsed, 'fetch-hosts');
  const hosts = hostsGiven === undefined ? undefined : fetchHostsOf(hostsGiven);
  const userAgent = one(parsed, 'fetch-user-agent');
  if (userAgent !== undefined && !/^[\x20-\x7e]{1,200}$/.test(userAgent)) throw new UsageError('--fetch-user-agent must be 1 to 200 characters from space to tilde');
  if (parsed.flags.has('print-config')) {
    const args = [
      entryFile(),
      'author',
      ...(given === undefined ? [] : ['--drafts', drafts]),
      ...(limit === undefined ? [] : ['--max-definition-bytes', limit]),
      ...(most === undefined ? [] : ['--max-included', String(most)]),
      ...(acts === undefined ? [] : ['--max-acts', String(acts)]),
      ...(noScreen ? ['--no-screen'] : []),
      ...(noFetch ? ['--no-fetch'] : []),
      ...(noShrink ? ['--no-shrink'] : []),
      ...(hosts === undefined ? [] : ['--fetch-hosts', hosts === 'any' ? 'any' : hosts.join(',')]),
      ...(userAgent === undefined ? [] : ['--fetch-user-agent', userAgent]),
    ];
    ctx.out(json({ mcpServers: { 'oad-author': { command: process.execPath, args } } }));
    ctx.err(`The Claude desktop app keeps this in ${desktopConfigPath(process.platform, homeOf(ctx), ctx.io.env['APPDATA'])}: add the "oad-author" entry to its "mcpServers", then restart the app.\n`);
    return EXIT_OK;
  }
  const mod = await authoring(ctx);
  if (mod === undefined) return EXIT_PROBLEM;
  let served;
  try {
    // Standard output belongs to the protocol: only the server writes there.
    served = await mod.serveAuthoringStdio({
      drafts,
      stdin: ctx.io.stdin,
      stdout: textStream((text) => ctx.io.stdout(text)),
      log: (line) => ctx.err(`${inline(String(line), 4000)}\n`),
      ...(noScreen ? { screen: false } : {}),
      ...(limit === undefined ? {} : { maxDefinitionBytes: Number(limit) }),
      ...(most === undefined ? {} : { maxIncluded: most }),
      ...(acts === undefined ? {} : { maxActs: acts }),
      ...(noFetch ? { fetch: false } : {}),
      ...(noShrink ? { shrink: false } : {}),
      ...(hosts === undefined ? {} : { fetchHosts: hosts }),
      ...(userAgent === undefined ? {} : { fetchUserAgent: userAgent }),
    });
  } catch (error) {
    ctx.err(`oad: the authoring tools could not start: ${inline(error instanceof Error ? error.message : String(error), 2000)}\n`);
    return EXIT_PROBLEM;
  }
  return untilClosed(ctx, served);
}

export async function guideCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, GUIDE_OPTIONS);
  expectPositionals(parsed, [], true);
  if (parsed.positionals.length > 1) throw new UsageError(`unexpected argument ${JSON.stringify(parsed.positionals[1])}`);
  const topic = parsed.positionals[0];
  const example = one(parsed, 'example');
  if (topic !== undefined && example !== undefined) throw new UsageError('give a topic or --example, not both');
  if (parsed.flags.has('sample') && example === undefined) throw new UsageError('--sample prints the sample document of an example; give --example <name> with it');
  const mod = await authoring(ctx);
  if (mod === undefined) return EXIT_PROBLEM;
  const topics = mod.guideTopics();
  const examples = mod.guideExamples();
  const topicList = topics.map((t) => `  ${t.id.padEnd(14)} ${t.summary}\n`).join('');
  const exampleList = examples.map((e) => `  ${e.name.padEnd(14)} ${e.title}: ${e.summary}\n`).join('');
  if (example !== undefined) {
    const found = examples.find((e) => e.name === example);
    if (found === undefined) {
      ctx.err(`oad: there is no guide example ${JSON.stringify(inline(example, 64))}. The examples:\n${exampleList}`);
      return EXIT_USAGE;
    }
    if (parsed.flags.has('sample')) {
      if (found.sample === undefined) {
        ctx.err(`oad: the example ${found.name} has no sample document; it uses no service.\n`);
        return EXIT_PROBLEM;
      }
      ctx.out(`${found.sample.trimEnd()}\n`);
    } else ctx.out(`${found.definition.trimEnd()}\n`);
    return EXIT_OK;
  }
  if (topic === undefined) {
    ctx.out(`Topics (oad guide <topic>):\n${topicList}\nExamples, each a whole app (oad guide --example <name>):\n${exampleList}`);
    return EXIT_OK;
  }
  if (!topics.some((t) => t.id === topic)) {
    ctx.err(`oad: there is no guide topic ${JSON.stringify(inline(topic, 64))}. The topics:\n${topicList}`);
    return EXIT_USAGE;
  }
  ctx.out(`${mod.readGuide(topic).trimEnd()}\n`);
  return EXIT_OK;
}

/** `--person id[:name[:role,role]]`, as `oad run` takes it. */
function personOf(value: string): { id: string; name: string; roles?: string[] } {
  const parts = value.split(':');
  if (parts.length > 3) throw new UsageError('--person takes id, id:name or id:name:role,role');
  const [id, name, roles] = parts as [string, string | undefined, string | undefined];
  if (id === '') throw new UsageError('--person needs an id');
  const person: { id: string; name: string; roles?: string[] } = { id, name: name === undefined || name === '' ? id : name };
  if (roles !== undefined) person.roles = roles === '' ? [] : roles.split(',');
  return person;
}

/** The `--press` and `--section` shorthands as acts, in the order they were given. */
function shorthands(argv: readonly string[]): LookAct[] {
  const acts: LookAct[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') break;
    for (const kind of ['press', 'section'] as const) {
      if (arg === `--${kind}`) acts.push({ [kind]: argv[++i]! });
      else if (arg.startsWith(`--${kind}=`)) acts.push({ [kind]: arg.slice(kind.length + 3) });
    }
  }
  return acts;
}

export async function lookCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, LOOK_OPTIONS);
  expectPositionals(parsed, ['file']);
  const file = parsed.positionals[0]!;
  if (file === '-') throw new UsageError('give the definition as a file path');
  const source: { definition: string; sample?: string | false; registry?: string[]; maxIncluded?: number } = { definition: ctx.path(file) };
  const sample = one(parsed, 'sample');
  if (sample !== undefined && parsed.flags.has('no-sample')) throw new UsageError('give --sample or --no-sample, not both');
  if (sample !== undefined) source.sample = ctx.path(sample);
  if (parsed.flags.has('no-sample')) source.sample = false;
  const registry = all(parsed, 'registry');
  if (registry.length > 0) source.registry = registry.map((d) => ctx.path(d));
  const most = maxIncludedOf(parsed);
  if (most !== undefined) source.maxIncluded = most;

  const options: NonNullable<Parameters<AuthoringModule['look']>[1]> = {};
  const maxActs = maxActsOf(parsed);
  if (maxActs !== undefined) options.maxActs = maxActs;
  const as = one(parsed, 'as');
  if (as !== undefined) options.as = as;
  const people = all(parsed, 'person');
  if (people.length > 0) options.people = people.map(personOf);
  const decline = all(parsed, 'decline');
  if (decline.length > 0) options.decline = decline;
  const now = one(parsed, 'now');
  if (now !== undefined) options.now = now;
  const languages = languagesOf(parsed);
  if (languages !== undefined) options.languages = languages;
  const show = one(parsed, 'show');
  if (show !== undefined) {
    if (show !== 'all' && show !== 'last') throw new UsageError('--show takes all or last');
    options.show = show;
  }
  const acts: LookAct[] = [];
  const actsFile = one(parsed, 'acts');
  if (actsFile !== undefined) {
    const label = actsFile === '-' ? 'standard input' : actsFile;
    const bytes = actsFile === '-' ? await readStreamCapped(ctx.io.stdin, label) : await readCapped(ctx.path(actsFile), label);
    const value = parseJson(bytes, label);
    if (!Array.isArray(value)) throw new UsageError(`--acts: ${inline(label, 200)} must hold a JSON list of acts, such as [{ "press": "Add" }]`);
    acts.push(...(value as LookAct[]));
  }
  acts.push(...shorthands(argv));
  if (acts.length > 0) options.acts = acts;

  const mod = await authoring(ctx);
  if (mod === undefined) return EXIT_PROBLEM;
  const result = await mod.look(source, options);
  if (parsed.flags.has('json')) ctx.out(json(result));
  else ctx.out(block(mod.lookText(result)));
  const problems = result.screens.some((s) => s.problems.length > 0);
  return result.ok && !problems ? EXIT_OK : EXIT_PROBLEM;
}
