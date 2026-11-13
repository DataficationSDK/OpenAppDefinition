/**
 * `oad run`, `oad serve-mcp` and `oad approve`: thin wrappers over the host
 * package. Options are checked here and passed on exactly; everything the
 * host logs goes to standard error, made safe to print.
 */
import { Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { basename } from 'node:path';
import { UsageError, all, expectPositionals, one, parseArgs } from '../args.ts';
import type { OptionSpecs, Parsed } from '../args.ts';
import { openInBrowser, openableUrl } from '../browser.ts';
import { EXIT_OK, EXIT_PROBLEM } from '../context.ts';
import type { Context } from '../context.ts';
import { isHostError, loadHost } from '../host.ts';
import { block, inline, json } from '../text.ts';
import type { AgentOptions, AgentStdioOptions, AppSource, ApproveOptions, HostModule, RunOptions } from '../types.ts';

const SOURCE: OptionSpecs = {
  help: {},
  sample: { value: true },
  'no-sample': {},
  registry: { value: true, repeat: true },
  data: { value: true },
  as: { value: true },
  without: { value: true, repeat: true },
};

export const RUN_OPTIONS: OptionSpecs = {
  ...SOURCE,
  port: { value: true },
  mode: { value: true },
  agent: {},
  'agent-tools': { value: true },
  'agent-resources': { value: true },
  open: {},
  offline: {},
};

export const SERVE_MCP_OPTIONS: OptionSpecs = {
  ...SOURCE,
  'agent-tools': { value: true },
  'agent-resources': { value: true },
  confirm: { value: true },
  'approve-all': {},
};

export const APPROVE_OPTIONS: OptionSpecs = { ...SOURCE, 'approve-all': {}, json: {} };

const APPROVE_ALL_WARNING = 'warning: --approve-all grants every permission the app asks for without asking anyone. Use it only for testing.\n';

function plainId(value: string, option: string): string {
  if (inline(value) !== value || value.trim() !== value) throw new UsageError(`--${option}: may not contain control characters or surrounding spaces`);
  return value;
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
  const without = all(parsed, 'without');
  if (without.length > 0) {
    for (const name of without) {
      if (!/^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)*$/.test(name)) throw new UsageError('--without takes a capability alias, such as camera, or part.alias for a part');
    }
    source.without = [...new Set(without)];
  }
  return source;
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

export async function runCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, RUN_OPTIONS);
  const options: RunOptions = appSource(ctx, parsed);
  const port = one(parsed, 'port');
  if (port !== undefined) {
    if (!/^[0-9]{1,5}$/.test(port) || Number(port) > 65535) throw new UsageError('--port must be a whole number from 0 to 65535');
    options.port = Number(port);
  }
  const mode = one(parsed, 'mode');
  if (mode !== undefined) options.mode = plainId(mode, 'mode');
  const filter = agentFilter(parsed);
  if (filter !== undefined && !parsed.flags.has('agent')) throw new UsageError('--agent-tools and --agent-resources are used only with --agent');
  if (parsed.flags.has('agent')) options.agent = filter ?? true;
  if (parsed.flags.has('offline')) options.online = false;

  // The token is known only once the app has started; from then on it is
  // removed from anything logged, so it appears only where it is printed.
  let token: string | undefined;
  options.log = (line: string) => {
    let text = String(line);
    if (token !== undefined && token !== '') text = text.split(token).join('[token]');
    ctx.err(`${inline(text, 4000)}\n`);
  };

  const mod = await host(ctx);
  if (mod === undefined) return EXIT_PROBLEM;
  let app;
  try {
    app = await mod.runApp(options);
  } catch (error) {
    return reportError(ctx, mod, error, 'the app could not start');
  }
  token = app.agent?.token;

  ctx.out(`Open ${inline(app.url, 2000)}\n`);
  if (app.agent !== undefined) {
    const config = {
      mcpServers: {
        [serverName(options.definition)]: {
          type: 'http',
          url: app.agent.url,
          headers: { Authorization: `Bearer ${app.agent.token}` },
        },
      },
    };
    ctx.out(`Agent endpoint: ${inline(app.agent.url, 2000)}\n`);
    ctx.out('MCP client configuration (it holds the access token; keep it private):\n');
    ctx.out(json(config));
  }
  if (parsed.flags.has('open')) {
    if (!openableUrl(app.url)) ctx.err(`note: not opening ${inline(app.url, 2000)}: it is not a web address\n`);
    else {
      try {
        await (ctx.io.openUrl ?? ((url: string) => openInBrowser(url)))(app.url);
      } catch (error) {
        ctx.err(`note: could not open the browser: ${inline(error instanceof Error ? error.message : String(error), 500)}; open the address yourself\n`);
      }
    }
  }
  ctx.err('Press Ctrl+C to stop.\n');
  return untilClosed(ctx, mod, app);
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
    return reportError(ctx, mod, error, 'the agent surface could not start');
  }
  return untilClosed(ctx, mod, server);
}

export async function approveCommand(argv: readonly string[], ctx: Context): Promise<number> {
  const parsed = parseArgs(argv, APPROVE_OPTIONS);
  const options: ApproveOptions = appSource(ctx, parsed);
  if (parsed.flags.has('approve-all')) {
    options.approveAll = true;
    ctx.err(APPROVE_ALL_WARNING);
  }
  // The questions go to standard error, so standard output holds only the result.
  options.input = ctx.io.stdin;
  options.output = textStream((text) => ctx.err(block(text)));

  const mod = await host(ctx);
  if (mod === undefined) return EXIT_PROBLEM;
  let result;
  try {
    result = await mod.approveInTerminal(options);
  } catch (error) {
    return reportError(ctx, mod, error, 'the permission requests could not be reviewed');
  }
  if (parsed.flags.has('json')) {
    ctx.out(json(result));
  } else {
    const list = (names: readonly string[]): string => (names.length === 0 ? 'none' : names.map((n) => inline(n, 200)).join(', '));
    ctx.out(`Granted: ${list(result.granted)}\n`);
    ctx.out(`Declined: ${list(result.declined)}\n`);
    if (result.missing.length > 0) ctx.out(`Needed but not granted: ${list(result.missing)}\n`);
  }
  if (!result.ok) {
    ctx.err('oad: the app cannot run without a permission that was declined\n');
    return EXIT_PROBLEM;
  }
  return EXIT_OK;
}
