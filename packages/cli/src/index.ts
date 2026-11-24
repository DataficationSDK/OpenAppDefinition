/**
 * @openappdefinition/cli: the `oad` command. Everything the executable does
 * is importable: `main(argv, io)` runs a command against the given input and
 * output and resolves with its exit status.
 */
export { main, version } from './main.ts';
export { parseArgs, UsageError } from './args.ts';
export type { OptionSpec, OptionSpecs, Parsed } from './args.ts';
export { inline, block, json } from './text.ts';
export { MAX_FILE_BYTES, historyPath } from './files.ts';
export { registryDirectories } from './registry.ts';
export { loadHost } from './host.ts';
export { processIo } from './process.ts';
export type {
  Io,
  AppSource,
  AgentOptions,
  PersonSpec,
  PersonAddresses,
  RunOptions,
  RunningApp,
  LogKind,
  RunLimits,
  RunTimeouts,
  AgentStdioOptions,
  ServedAgent,
  ApproveOptions,
  ApproveResult,
  HostModule,
} from './types.ts';
