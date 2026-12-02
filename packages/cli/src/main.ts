/** The `oad` command: dispatch to a command and turn failures into exit statuses. */
import { readFileSync } from 'node:fs';
import { UsageError } from './args.ts';
import { approveCommand, runCommand, serveMcpCommand } from './commands/host.ts';
import { assetCommand } from './commands/asset.ts';
import { authorCommand, guideCommand, lookCommand } from './commands/author.ts';
import { diffCommand, digestCommand, explainCommand, manifestCommand } from './commands/inspect.ts';
import { catalogCommand } from './commands/catalog.ts';
import { packCommand, unpackCommand } from './commands/pack.ts';
import { patchCommand, undoCommand } from './commands/patch.ts';
import { upgradeCommand } from './commands/upgrade.ts';
import { validateCommand } from './commands/validate.ts';
import { EXIT_PROBLEM, EXIT_USAGE, makeContext } from './context.ts';
import type { Context } from './context.ts';
import { InputError } from './files.ts';
import { COMMAND_HELP, MAIN_HELP } from './help.ts';
import { inline } from './text.ts';
import type { Io } from './types.ts';

type Command = (argv: readonly string[], ctx: Context) => Promise<number>;

const COMMANDS: Readonly<Record<string, Command>> = {
  validate: validateCommand,
  explain: explainCommand,
  diff: diffCommand,
  manifest: manifestCommand,
  digest: digestCommand,
  patch: patchCommand,
  undo: undoCommand,
  upgrade: upgradeCommand,
  pack: packCommand,
  unpack: unpackCommand,
  catalog: catalogCommand,
  asset: assetCommand,
  run: runCommand,
  'serve-mcp': serveMcpCommand,
  approve: approveCommand,
  author: authorCommand,
  guide: guideCommand,
  look: lookCommand,
};

/** The version of this package, from its manifest. */
export function version(): string {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: unknown };
  return typeof manifest.version === 'string' ? manifest.version : 'unknown';
}

/** True when the arguments ask for help before `--` ends the options. */
function wantsHelp(argv: readonly string[]): boolean {
  for (const arg of argv) {
    if (arg === '--') return false;
    if (arg === '--help' || arg === '-h') return true;
  }
  return false;
}

/**
 * Runs `oad` with the arguments after the program name and resolves with
 * the exit status: 0 success, 1 the input has problems, 2 the command was
 * used wrongly, 3 a change needs consent that was not given.
 */
export async function main(argv: readonly string[], io: Io): Promise<number> {
  const ctx = makeContext(io);
  const [name, ...rest] = argv;
  if (name === undefined) {
    ctx.err(MAIN_HELP);
    return EXIT_USAGE;
  }
  if (name === '--help' || name === '-h') {
    if (rest.length > 0) return usage(ctx, undefined, `unexpected argument ${JSON.stringify(rest[0])}`);
    ctx.out(MAIN_HELP);
    return 0;
  }
  if (name === '--version') {
    if (rest.length > 0) return usage(ctx, undefined, `unexpected argument ${JSON.stringify(rest[0])}`);
    ctx.out(`${version()}\n`);
    return 0;
  }
  if (name === 'help') {
    if (rest.length === 0) {
      ctx.out(MAIN_HELP);
      return 0;
    }
    const topic = rest[0]!;
    if (rest.length > 1) return usage(ctx, undefined, `unexpected argument ${JSON.stringify(rest[1])}`);
    if (!Object.hasOwn(COMMAND_HELP, topic)) return usage(ctx, undefined, `unknown command ${JSON.stringify(topic)}`);
    ctx.out(COMMAND_HELP[topic]!);
    return 0;
  }
  if (!Object.hasOwn(COMMANDS, name)) {
    return usage(ctx, undefined, name.startsWith('-') ? `unknown option ${JSON.stringify(name)}; options follow the command` : `unknown command ${JSON.stringify(name)}`);
  }
  if (wantsHelp(rest)) {
    ctx.out(COMMAND_HELP[name]!);
    return 0;
  }
  try {
    return await COMMANDS[name]!(rest, ctx);
  } catch (error) {
    if (error instanceof UsageError) return usage(ctx, name, error.message);
    if (error instanceof InputError) {
      ctx.err(`oad: ${inline(error.message)}\n`);
      return EXIT_PROBLEM;
    }
    const message = error instanceof Error ? error.message : String(error);
    ctx.err(`oad: ${name} failed unexpectedly: ${inline(message, 2000)}\n`);
    return EXIT_PROBLEM;
  }
}

function usage(ctx: Context, command: string | undefined, message: string): number {
  const hint = command === undefined ? "Run 'oad --help' for the list of commands." : `Run 'oad ${command} --help' for its options.`;
  ctx.err(`oad: ${inline(message, 2000)}\n${hint}\n`);
  return EXIT_USAGE;
}
