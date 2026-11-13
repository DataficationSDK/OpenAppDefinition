/**
 * Types shared by the commands: the input and output a command is given, and
 * the interface of the host package that `run`, `serve-mcp` and `approve`
 * call. The host interface is declared here rather than imported, so this
 * package type-checks and loads even when the host package is missing or
 * fails to load.
 */

/** What a command may use from its surroundings. Nothing reaches `process` directly. */
export interface Io {
  /** Writes text to standard output. */
  stdout(text: string): void;
  /** Writes text to standard error. */
  stderr(text: string): void;
  /** Standard input, read by `--patch -`, `serve-mcp` and `approve`. */
  stdin: NodeJS.ReadableStream;
  /** The working directory that relative paths are resolved against. */
  cwd: string;
  /** Whether standard output and standard error are terminals. Colour is used only on a terminal. */
  isTTY: { stdout?: boolean; stderr?: boolean };
  /** Environment variables. `NO_COLOR` turns colour off. */
  env: Readonly<Record<string, string | undefined>>;
  /** Loads the host package. Defaults to importing `@openappdefinition/host` when first needed. */
  host?: () => Promise<HostModule>;
  /**
   * Subscribes to interruption (SIGINT, SIGTERM) and returns a function that
   * unsubscribes. Without it, `run` and `serve-mcp` stop only when the app
   * closes by itself.
   */
  onSignal?: (listener: (signal: string) => void) => () => void;
  /** Opens an address in the default browser. Defaults to the platform launcher. */
  openUrl?: (url: string) => Promise<void>;
}

// The host package interface.

export interface AppSource {
  /** Path of the definition file. */
  definition: string;
  /** Extra registry directories. */
  registry?: string[];
  /** Sample document for scripted providers; by default `sample-data.json` beside the definition when it exists. */
  sample?: string | false;
  /** Directory for state, grants and the audit log; by default `.oad` in the working directory. */
  data?: string;
  /** The person using the app; by default `{ id: 'local-user', name: 'You' }`. */
  person?: { id: string; name?: string };
  /** Capabilities to leave unbound, by alias (or part.alias). */
  without?: string[];
}

export interface AgentOptions {
  id?: string;
  name?: string;
  tools?: string[];
  resources?: string[];
}

export interface RunOptions extends AppSource {
  port?: number;
  mode?: string | null;
  agent?: boolean | AgentOptions;
  log?: (line: string) => void;
  /** Whether the host starts with a network connection; by default true. */
  online?: boolean;
}

export interface RunningApp {
  url: string;
  agent?: { url: string; token: string };
  close(): Promise<void>;
  closed: Promise<void>;
}

export interface AgentStdioOptions extends AppSource {
  agent?: AgentOptions;
  confirm?: 'refuse' | 'elicit';
  approveAll?: boolean;
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
  log?: (line: string) => void;
}

export interface AgentStdioServer {
  close(): Promise<void>;
  closed: Promise<void>;
}

export interface ApproveOptions extends AppSource {
  approveAll?: boolean;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

export interface ApproveResult {
  ok: boolean;
  granted: string[];
  declined: string[];
  missing: string[];
}

/** The parts of `@openappdefinition/host` this package uses. */
export interface HostModule {
  runApp(options: RunOptions): Promise<RunningApp>;
  serveAgentStdio(options: AgentStdioOptions): Promise<AgentStdioServer>;
  approveInTerminal(options: ApproveOptions): Promise<ApproveResult>;
  /** The host's error class, when it exports one. Errors are also recognised by name and code. */
  HostError?: abstract new (...args: never[]) => Error;
}
