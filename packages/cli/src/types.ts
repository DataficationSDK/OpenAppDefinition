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
  /**
   * Only for tests: a stand-in for the picture tool and the system that `oad
   * asset add` makes a picture fit with (`FitSettings.testOnly` of the
   * authoring package). Nothing else sets it.
   */
  testOnlyFit?: { tool?: string; platform?: string; runMs?: number; tempRoot?: string };
  /** Loads the authoring package. Defaults to importing `@openappdefinition/authoring` when `author`, `guide` or `look` first needs it. */
  authoring?: () => Promise<AuthoringModule>;
}

// The host package interface: the parts of `@openappdefinition/host` this
// package passes or reads, with the host's own names.

/** One person who shares the instance. The first of `people` is the owner. */
export interface PersonSpec {
  id: string;
  name: string;
  /** Roles of the definition the person holds. The owner's default is every declared role; a member's, none. */
  roles?: string[];
  /** The devices the person uses, each with an address of its own. Default one, `browser`. */
  devices?: string[];
}

export interface AppSource {
  /** Path of the definition file. */
  definition: string;
  /** Extra registry directories. */
  registry?: string[];
  /** Sample document for scripted providers; by default `sample-data.json` beside the definition when it exists. */
  sample?: string | false;
  /** Directory for state, grants and the audit log; by default `.oad` in the working directory. */
  data?: string;
  /** Everyone who shares the instance, the owner first. Not together with `person`. */
  people?: PersonSpec[];
  /** The short form for one owner; by default `{ id: 'local-user', name: 'You' }`. */
  person?: { id: string; name?: string };
  /** The owner's roles, with `person`; by default every role the definition declares. */
  roles?: string[];
  /** Values for capability configuration the definition leaves out, by `alias.field` (or `part.alias.field`). */
  config?: Record<string, unknown>;
  /** Capabilities to leave unbound, by alias (or part.alias). */
  without?: string[];
  /** The languages of the person in front of the host, in order of preference; by default this process's locale alone. */
  languages?: string[];
  /** The most definitions the app may include in all, counting the parts of its parts once each, carried in the file or found elsewhere: a whole number from 0 to 1024; by default 16. */
  maxIncluded?: number;
}

export interface AgentOptions {
  /** The id of the person the agent acts for, one of the people. Default: the owner. */
  for?: string;
  id?: string;
  name?: string;
  tools?: string[];
  resources?: string[];
}

/**
 * What a log line of `runApp` is about, when a caller that prints may want
 * to pick it out: where a person's pages are served, where an agent is
 * served, that the app runs on with no page open, or that a part of a
 * screen sent to a page could not be drawn as the app gives it.
 */
export type LogKind = 'listening' | 'agent' | 'unattended' | 'problem';

/** The host's bounds on what the people and an agent may hold open or send. */
export interface RunLimits {
  streams: number;
  pendingRequests: number;
  bodyBytes: number;
  uploadBytes: number;
  agentSessions: number;
  agentBodyBytes: number;
  agentRequests: number;
  connections: number;
  streamsPerAddress: number;
  requestsPerAddress: number;
  requests: number;
  waitingUploads: number;
  waitingUploadBytes: number;
  uploadsPerAddress: number;
  uploads: number;
  definitionBytes: number;
}

export interface RunTimeouts {
  approvalMs?: number;
  interactionMs?: number;
  pageGraceMs?: number;
  /** How long closing waits for work that is running. */
  closeMs?: number;
  /** How long a connection may take to send its request's head. */
  headersMs?: number;
  /** How often connections are checked against `headersMs`. */
  headersCheckMs?: number;
}

export interface RunOptions extends AppSource {
  port?: number;
  agent?: boolean | AgentOptions;
  /** Called with each log line and, for the lines a caller may pick out, its kind. */
  log?: (line: string, kind?: LogKind) => void;
  /** Whether the host starts with a network connection; by default true. */
  online?: boolean;
  /** Offers the developer part of App info; by default false. */
  developer?: boolean;
  timeouts?: RunTimeouts;
  limits?: Partial<RunLimits>;
  /** A running app of this process to start this one in place of, on the same listener and at the same addresses. */
  replaces?: RunningApp;
}

/** One person's addresses, by device. Each address carries that person's token. */
export interface PersonAddresses {
  id: string;
  name: string;
  owner: boolean;
  urls: Record<string, string>;
}

export interface RunningApp {
  /** The app's name as the person in front of the host reads it (in its languages), not cleaned: a caller that prints it cleans it. */
  name: string;
  /** The definition's id and version, which the host gives. */
  readonly id?: string;
  readonly version?: string;
  /** The owner's address on their first device. */
  url: string;
  /** Every person's addresses, the owner first. */
  people: PersonAddresses[];
  /** The agent's endpoint and bearer token, and the id of the person it acts for. */
  agent?: { url: string; token: string; for: string };
  /** Takes a member's access away while the app runs. */
  dismiss(personId: string): void;
  close(): Promise<void>;
  closed: Promise<void>;
  /** Whether the app serves: false once it was closed or an app was started in its place. The host always gives it. */
  readonly serving?: boolean;
}

export interface AgentStdioOptions extends AppSource {
  agent?: AgentOptions;
  confirm?: 'refuse' | 'elicit';
  approveAll?: boolean;
  stdin?: NodeJS.ReadableStream;
  stdout?: NodeJS.WritableStream;
  log?: (line: string) => void;
  timeouts?: { closeMs?: number };
}

export interface ServedAgent {
  close(): Promise<void>;
  closed: Promise<void>;
}

export interface ApproveOptions extends AppSource {
  approveAll?: boolean;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  timeouts?: { closeMs?: number };
}

export interface ApproveResult {
  /** Whether the app can now open: every request it needs is granted. */
  ok: boolean;
  /** Requests that hold a grant now, given in this review or earlier. */
  granted: string[];
  /** Requests that were declined or left unanswered. */
  declined: string[];
  /** Requests that were not asked because what they need is not available here. */
  missing: string[];
}

/** The parts of `@openappdefinition/host` this package uses. */
export interface HostModule {
  runApp(options: RunOptions): Promise<RunningApp>;
  serveAgentStdio(options: AgentStdioOptions): Promise<ServedAgent>;
  approveInTerminal(options: ApproveOptions): Promise<ApproveResult>;
  /** The host's error class, when it exports one. Errors are also recognised by name and code. */
  HostError?: abstract new (...args: never[]) => Error;
}

// The authoring package interface: the parts of `@openappdefinition/authoring`
// that `author`, `guide` and `look` call, with its own names.

/** One act of a look, as the authoring package takes it. */
export type LookAct = Record<string, unknown>;

export interface LookResult {
  ok: boolean;
  screens: { after: string; text: string; problems: string[] }[];
  [key: string]: unknown;
}

export interface AuthoringModule {
  look(source: { definition: string; sample?: string | false; registry?: string[]; maxIncluded?: number }, options?: { people?: { id: string; name?: string; roles?: string[] }[]; as?: string; decline?: string[]; acts?: LookAct[]; maxActs?: number; now?: string; show?: 'all' | 'last'; languages?: string[] }): Promise<LookResult>;
  lookText(result: LookResult): string;
  guideTopics(): { id: string; title: string; summary: string }[];
  readGuide(id: string): string;
  guideExamples(): { name: string; title: string; summary: string; definition: string; sample?: string }[];
  serveAuthoringStdio(options: { drafts: string; stdin?: NodeJS.ReadableStream; stdout?: NodeJS.WritableStream; log?: (line: string) => void; screen?: boolean; maxDefinitionBytes?: number; maxIncluded?: number; maxActs?: number; fetch?: boolean; shrink?: boolean; fetchHosts?: 'any' | readonly string[]; fetchUserAgent?: string }): Promise<{ close(): Promise<void>; closed: Promise<void> }>;
}
