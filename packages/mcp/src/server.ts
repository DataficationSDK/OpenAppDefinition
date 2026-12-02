/**
 * The agent surface (core section 12.1) over the Model Context Protocol, for
 * one agent's session on an app instance.
 *
 * The party on the other side of the protocol is untrusted. Everything it
 * may do goes through the session's `invoke` and everything it may read
 * through its `read`, both of which check the agent's access; the adapter
 * checks the same access first so that it lists only what the agent may use
 * and refuses everything else in one indistinguishable way. Change and event
 * signals from the session are used only to decide when to notify; the
 * values they carry are never forwarded. When the session ends, the adapter
 * serves nothing more.
 */
import { Server } from '@modelcontextprotocol/sdk/server';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListResourceTemplatesRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { CallToolRequest, CallToolResult, Resource, Tool } from '@modelcontextprotocol/sdk/types.js';
import type { Linked } from '@openappdefinition/core';
import type { AuditInput, EffectiveAccess, IssuedGrant, Principal } from '@openappdefinition/grants';
import { agentManifest, explain, renderExplanation, withHeldGrants } from '@openappdefinition/inspect';
import type { AgentManifest, HeldGrant, ManifestResource, ManifestTool } from '@openappdefinition/inspect';
import { ACTION_REFUSAL } from '@openappdefinition/runtime';
import type { ConfirmPrompt } from '@openappdefinition/runtime';
import { narrowRecord } from './audit.ts';
import { CHANGES_TOOL, ChangeLedger, MAX_CHANGES_LISTED, MAX_MARKER_LENGTH } from './changes.ts';
import { clip, copyArguments, jsonText, readLimits } from './limits.ts';
import type { AgentServerLimits } from './limits.ts';
import type { AgentApp, AgentFiles, AgentHost, AgentServerOptions, EndReason, FileRefHolder } from './types.ts';

/** JSON-RPC error code for an unknown resource, as the MCP specification gives it. */
export const RESOURCE_NOT_FOUND = -32002;

/**
 * The tool by which an agent hands a file to the host and gets a file
 * reference back. Its name has an underscore, which no action name can have,
 * so it never hides an action.
 */
export const ADD_FILE_TOOL = 'host_add_file';
const FILE_REF_DEF = 'org.openappdefinition.core:FileRef';
const DEFAULT_MAX_FILE_BYTES = 512 * 1024;
const MAX_SCAN_NODES = 20_000;
const MAX_SCAN_DEPTH = 64;

/**
 * The MCP tool name of an action the agent surface exposes. An action of the
 * app keeps its name; a part's exported action, named `part.action` (or
 * `outer.inner.action`), has each dot replaced by a hyphen, since many
 * clients refuse a dot in a tool name. Names in a definition are letters and
 * digits only, so the mapping is reversible, never makes the name of another
 * action, and never makes the adapter's own `host_add_file`.
 */
export function toolNameOf(action: string): string {
  return action.replace(/\./g, '-');
}

/** The action name of an MCP tool name made by `toolNameOf`. */
export function actionNameOf(tool: string): string {
  return tool.replace(/-/g, '.');
}

/** What the adapter answers for a tool the agent may not call, whatever the reason: the runtime's own refusal. */
const TOOL_REFUSAL = Object.freeze({ code: String(ACTION_REFUSAL.code), message: String(ACTION_REFUSAL.message) });
const UNKNOWN_RESOURCE_MESSAGE = 'Resource not found.';
const DEFAULT_CONFIRM_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 2_147_483_647;
/** Records asked for per page of the runtime's audit log, the most it gives at once. */
const AUDIT_PAGE = 500;
/** Pages of the audit log read for one read of the audit resource at most, so a cursor that never ends cannot hold the adapter. */
const MAX_AUDIT_PAGES = 1000;

/** A running adapter: the SDK server to attach a transport to, and how to stop it. */
export interface AgentServer {
  /** The MCP server. Connect any transport to it. */
  readonly server: Server;
  /**
   * Tells the adapter that grants may have changed (after the host issues or
   * revokes access). It drops subscriptions the agent may no longer read,
   * sends list-changed notifications when what the agent may use changed,
   * and notices a session that ended. The adapter also does this on every
   * request and every signal from the session.
   */
  refresh(): void;
  /**
   * Asks the person at the MCP client to confirm an invocation of this
   * agent, through a form elicitation, under the `elicit` policy. A host
   * passes it to the runtime as a way to ask the agent's person: from a
   * handler registered with `App.onConfirm` on that person's session, or
   * from `HostConfig.confirm`. It asks only about a tool call this adapter
   * passed to the session and is still waiting on: same agent, action, part
   * and input, one question per call at a time, at most
   * `MAX_PENDING_QUESTIONS` at once. Resolves `true` only for an explicit
   * yes; any other prompt (declined at once, nothing shown), another
   * policy, a client that did not declare form elicitation, a session that
   * ended, a call the agent cancelled, an aborted `signal` and no answer
   * within the time limit all resolve `false`.
   */
  confirm(prompt: ConfirmPrompt, signal?: AbortSignal): Promise<boolean>;
  /** Whether the adapter has stopped serving: the session ended, or the adapter was closed. */
  readonly ended: boolean;
  /** Stops listening to the session and closes the server. The host disposes of the session. */
  close(): Promise<void>;
}

type FixedKind = 'manifest' | 'explanation' | 'report' | 'events' | 'audit';

type Target =
  | { kind: 'state'; name: string; resource: ManifestResource }
  | { kind: FixedKind };

interface ToolEntry {
  tool: ManifestTool;
  /** The MCP output schema, when the output is always an object. */
  outputSchema?: Record<string, unknown>;
}

/** What the agent may use at one moment. */
interface View {
  access: EffectiveAccess;
  /** The session goes on and the agent holds some valid access to the instance. */
  any: boolean;
  /** Holds full access (core section 6.1), as the runtime says at this moment: decides only whether the explanation is served. */
  full: boolean;
  /** By MCP tool name. */
  tools: Map<string, ToolEntry>;
  /** By URI: the resources the agent may read, fixed ones first. */
  resources: Map<string, Target>;
  /** Entry name to URI, for the readable state entries. */
  stateUris: Map<string, string>;
  /** Whether the agent may hand over a file: it may call a tool that takes one, and the host keeps them. */
  addFile: boolean;
}

interface RecentEvent {
  seq: number;
  name: string;
  at: string;
}

const FIXED: { kind: FixedKind; title: string; description: string; mimeType: string }[] = [
  { kind: 'manifest', title: 'Agent manifest', description: 'What this app is and what this agent may use: tools, readable state, events, the grants the app asks for and the grants it holds.', mimeType: 'application/json' },
  { kind: 'explanation', title: 'Explanation', description: 'The whole app definition explained in plain language. Listed only for an agent with full access.', mimeType: 'text/markdown' },
  { kind: 'report', title: 'Resolution report', description: 'How this host resolved the app: catalogs, controls, capabilities, parts, surfaces, grants and code, with their status.', mimeType: 'application/json' },
  { kind: 'events', title: 'Recent events', description: 'The most recent app events listed for agents, newest last, with when they happened. Payloads are not included.', mimeType: 'application/json' },
  { kind: 'audit', title: 'Audit records', description: 'The audit records of this app instance that this agent may read, newest last: its own invocations in full, everything else as an outline without values.', mimeType: 'application/json' },
];

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function own(v: unknown, key: string): unknown {
  return isObject(v) && Object.hasOwn(v, key) ? v[key] : undefined;
}

function enc(component: string): string {
  return encodeURIComponent(component);
}

/** A clean, frozen copy of a principal. Throws `TypeError` for one that is malformed. */
function copyPrincipal(p: unknown, depth = 0): Principal {
  if (depth > 16) throw new TypeError('the principal acts on behalf of too many principals');
  if (!isObject(p)) throw new TypeError('the principal must be an object');
  const id = own(p, 'id');
  const kind = own(p, 'kind');
  if (typeof id !== 'string' || id === '') throw new TypeError('the principal needs an id');
  if (kind !== 'person' && kind !== 'agent' && kind !== 'app') throw new TypeError('the principal needs a kind of person, agent or app');
  const roles = own(p, 'roles');
  const out: Principal = { id, kind, roles: Array.isArray(roles) ? roles.filter((r): r is string => typeof r === 'string') : [], onBehalfOf: null };
  const name = own(p, 'name');
  if (typeof name === 'string') out.name = name;
  const behalf = own(p, 'onBehalfOf');
  if (behalf !== null && behalf !== undefined) out.onBehalfOf = copyPrincipal(behalf, depth + 1);
  Object.freeze(out.roles);
  return Object.freeze(out);
}

/** Whether two principals are the same: same id, kind and `onBehalfOf` chain. */
function samePrincipal(a: Principal | null, b: Principal | null, depth = 0): boolean {
  if (a === null || b === null) return a === b;
  if (depth > 16 || a.id !== b.id || a.kind !== b.kind) return false;
  return samePrincipal(a.onBehalfOf, b.onBehalfOf, depth + 1);
}

function plainCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * The MCP output schema of a tool, or undefined when its output is not
 * always an object. MCP requires an object at the root, and a client
 * requires structured content whenever a tool declares one, so a schema is
 * declared only when the action's output type is an object and its last
 * top-level step is a `return` (so every successful call returns a value the
 * runtime has checked against that type).
 */
function structuredSchema(app: AgentApp, tool: ManifestTool): Record<string, unknown> | undefined {
  const schema = tool.outputSchema;
  if (schema === undefined) return undefined;
  const steps = own(actionDefinition(app.linked, tool.name), 'steps');
  if (!Array.isArray(steps) || steps.length === 0) return undefined;
  const last: unknown = steps[steps.length - 1];
  if (!isObject(last) || !Object.hasOwn(last, 'return')) return undefined;
  if (schema['type'] === 'object') return schema;
  const ref = schema['$ref'];
  const defs = schema['$defs'];
  if (typeof ref !== 'string' || !ref.startsWith('#/$defs/') || !isObject(defs)) return undefined;
  if (Object.keys(schema).some((k) => k !== '$schema' && k !== '$ref' && k !== '$defs')) return undefined;
  const key = ref.slice(8).replace(/~1/g, '/').replace(/~0/g, '~');
  const target = own(defs, key);
  if (!isObject(target) || target['type'] !== 'object' || Object.hasOwn(target, '$defs')) return undefined;
  return { ...(schema['$schema'] !== undefined ? { $schema: schema['$schema'] } : {}), ...target, $defs: defs };
}

/** The definition of an action the surface names: the app's own, or a part's exported one as `part.name`, at any depth. */
function actionDefinition(linked: Linked, name: string, depth = 0): unknown {
  const actions = own(linked.definition, 'actions');
  if (isObject(actions) && Object.hasOwn(actions, name)) return actions[name];
  const dot = name.indexOf('.');
  if (dot <= 0 || depth >= 8) return undefined;
  const part = name.slice(0, dot);
  const child = Object.hasOwn(linked.parts, part) ? linked.parts[part] : undefined;
  return child === undefined ? undefined : actionDefinition(child, name.slice(dot + 1), depth + 1);
}

function heldGrant(g: IssuedGrant): HeldGrant {
  const out: HeldGrant = { request: g.request ?? '' };
  if (g.part !== undefined) out.part = [...g.part];
  out['kind'] = g.kind;
  if (g.capability !== undefined) out['capability'] = g.capability;
  if (g.contract !== undefined) out['contract'] = g.contract;
  if (g.origin !== undefined) out['origin'] = g.origin;
  if (g.scopes !== undefined) out['scopes'] = [...g.scopes];
  if (g.code !== undefined) out['code'] = g.code;
  if (g.where.length > 0) out['where'] = [...g.where];
  if (g.rate !== undefined) out['rate'] = { ...g.rate };
  out['issuedAt'] = g.issuedAt;
  if (g.expiresAt !== undefined) out['expiresAt'] = g.expiresAt;
  return out;
}

/**
 * What the app says it did once a call succeeded (the action's `done`
 * message), as the text a model reads after the output: `{"done":
 * {"message"}}`, with `"by": "host"` when the words are the host's.
 */
function doneText(done: unknown, max: number): string | undefined {
  if (!isObject(done) || typeof done['message'] !== 'string' || done['message'] === '') return undefined;
  const message = done['message'].length > max ? done['message'].slice(0, max) : done['message'];
  return JSON.stringify({ done: { message, ...(done['by'] === 'host' ? { by: 'host' } : {}) } });
}

/** The code each tool error was made with, for the record of the agent's failed calls. */
const errorCodes = new WeakMap<CallToolResult, string>();

function toolError(code: string, message: string): CallToolResult {
  const result: CallToolResult = { isError: true, content: [{ type: 'text', text: JSON.stringify({ code, message }) }] };
  errorCodes.set(result, code);
  return result;
}

/**
 * A protocol error the adapter means to send. Anything else thrown while
 * handling a request is replaced by a fixed internal error, so no message
 * from deeper down ever reaches the agent.
 */
class ProtocolError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
  }
}

function notFound(): ProtocolError {
  return new ProtocolError(RESOURCE_NOT_FOUND, UNKNOWN_RESOURCE_MESSAGE);
}

/** Runs a request handler, letting only the adapter's own protocol errors through. */
async function guarded<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof ProtocolError) throw e;
    throw new ProtocolError(ErrorCode.InternalError, 'Internal error.');
  }
}

/** Whether a tool's input schema takes a core file reference anywhere. */
function takesFile(tool: ManifestTool): boolean {
  const defs = own(tool.inputSchema, '$defs');
  return isObject(defs) && Object.hasOwn(defs, FILE_REF_DEF);
}

/** Calls `found` for every object with a string `uri` inside a JSON value, within a budget. */
function scanFileRefs(value: unknown, found: (ref: { uri: string; id?: string }) => void): void {
  let nodes = 0;
  const visit = (v: unknown, depth: number): void => {
    if (++nodes > MAX_SCAN_NODES || depth > MAX_SCAN_DEPTH || v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      for (const x of v) visit(x, depth + 1);
      return;
    }
    const o = v as Record<string, unknown>;
    const uri = Object.hasOwn(o, 'uri') ? o['uri'] : undefined;
    if (typeof uri === 'string' && uri !== '' && uri.length <= 2048) {
      const id = Object.hasOwn(o, 'id') ? o['id'] : undefined;
      found(typeof id === 'string' ? { uri, id } : { uri });
    }
    for (const k of Object.keys(o)) visit(o[k], depth + 1);
  };
  visit(value, 0);
}

/** Bytes of strict base64 text (the standard alphabet, padded), or undefined. */
function strictBase64(text: string): Uint8Array | undefined {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return undefined;
  try {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    // Only the canonical spelling: no stray bits in the last character.
    return btoa(binary) === text ? bytes : undefined;
  } catch {
    return undefined;
  }
}

/** Longest file name `host_add_file` takes, in characters. */
const MAX_FILE_NAME = 255;
/** A media type without parameters: a type and a subtype of the token characters, at most 127 each. */
const MEDIA_TYPE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,127}\/[A-Za-z0-9!#$%&'*+.^_`|~-]{1,127}$/;

/** Why a file name the agent gave is not taken, or undefined when it is. */
function fileNameProblem(name: string): string | undefined {
  if (name === '') return 'the name is empty';
  if ([...name].length > MAX_FILE_NAME) return `the name is longer than ${MAX_FILE_NAME} characters`;
  if (name === '.' || name === '..') return 'the name must be a file name, not . or ..';
  if (/[/\\\p{Cc}]/u.test(name)) return 'the name must be a file name, with no slash, backslash or control character';
  return undefined;
}

/** Whether what the host's `add` returned is a reference the agent can use: an id, a name, a media type, a URI and at most a size. */
function wellFormedRef(ref: { id: unknown; name: unknown; mediaType: unknown; size: unknown; uri: unknown }): boolean {
  const text = (v: unknown): boolean => typeof v === 'string' && v !== '' && v.length <= 2048;
  return text(ref.id) && text(ref.uri) && text(ref.name) && text(ref.mediaType) && (ref.size === undefined || (typeof ref.size === 'number' && Number.isSafeInteger(ref.size) && ref.size >= 0));
}

/** Longest piece of text from the app or the agent shown in one place of a confirmation question, in characters. */
const QUESTION_TEXT = 200;
/** Longest description or app message shown in a confirmation question, in characters. */
const QUESTION_LONG_TEXT = 500;
/** Longest confirmation question put to the person; an invocation whose question would be longer is declined unasked. */
const QUESTION_MAX = 4000;
/** Most confirmation questions waiting for the person at once on one connection; beyond it, a prompt is declined unasked. */
export const MAX_PENDING_QUESTIONS = 4;

/**
 * Text that comes from a definition or from the agent, as a confirmation
 * question shows it: invisible, direction and other format characters
 * removed (direction marks and isolates among them, which a text an app puts
 * together holds around the values it inserts), except the zero width
 * non-joiner and joiner (U+200C, U+200D), which are part of how Persian and
 * other languages are written; control characters and line breaks turned into spaces, so it
 * stays on the line of the label before it; cut to `max` characters; and set
 * in quotation marks it cannot close, followed by a note of the full length
 * when it was cut.
 */
function quoted(text: string, max: number): string {
  const cleaned = text
    .replace(/(?![\u200c\u200d])[\p{Cf}\p{Cs}\p{Co}\p{Cn}]/gu, '')
    .replace(/[\s\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/[\u201c\u201d]/g, '"')
    .trim();
  const chars = [...cleaned];
  if (chars.length <= max) return `\u201c${cleaned}\u201d`;
  return `\u201c${chars.slice(0, max).join('')}...\u201d (cut; the full value is ${[...text].length} characters)`;
}

/** The text of an input value as a confirmation question shows it: a string as it is, anything else as compact JSON. */
function valueText(value: unknown): string {
  if (typeof value === 'string') return value;
  return jsonText(value) ?? 'a value that cannot be shown';
}

/** A JSON value with the keys of every object in sorted order, as JSON text; undefined when it is not plain JSON. */
function canonicalJson(value: unknown): string | undefined {
  const sorted = (v: unknown, depth: number): unknown => {
    if (depth > MAX_SCAN_DEPTH) throw new RangeError('too deep');
    if (Array.isArray(v)) return v.map((x) => sorted(x, depth + 1));
    if (!isObject(v)) return v;
    const out = Object.create(null) as Record<string, unknown>;
    for (const k of Object.keys(v).sort()) out[k] = sorted(v[k], depth + 1);
    return out;
  };
  try {
    return JSON.stringify(sorted(value, 0));
  } catch {
    return undefined;
  }
}

/**
 * A tool call this adapter passed to the session and has not yet answered.
 * Under the `elicit` policy a confirmation prompt is asked only for such a
 * call: same action, same part and same input.
 */
interface CallInFlight {
  /** The action as the agent surface names it: `part.action` for a part's. */
  action: string;
  /** The input the runtime checks, as canonical JSON: the agent's arguments with the default of each absent field. */
  input: string;
  /** Set while a question for this call waits for the person: ends it as a no. */
  withdraw?: (() => void) | undefined;
  /** Counted among the calls in progress; false once the agent cancelled it. */
  counted: boolean;
}

/**
 * Creates the MCP server for one agent's session. Throws `TypeError` for
 * options that are not usable (a session whose principal is not an agent,
 * an unknown confirmation policy, a limit that is not a positive integer).
 */
export function createAgentServer(options: AgentServerOptions): AgentServer {
  if (!isObject(options)) throw new TypeError('createAgentServer needs options');
  const host: AgentHost = options.host;
  const app: AgentApp = options.app;
  if (host === undefined || host === null || app === undefined || app === null) throw new TypeError('createAgentServer needs a host and the agent\'s session');
  const info: unknown = app.session;
  const principal = copyPrincipal(own(info, 'principal'));
  if (principal.kind !== 'agent') throw new TypeError('the session of an agent server must be an agent\'s');
  const personId = own(own(info, 'person'), 'id');
  const limits: AgentServerLimits = readLimits(options.limits);
  const policy = readPolicy(options.confirmation);
  const files = readFiles(options.files);
  const onEnd = options.onEnd;
  if (onEnd !== undefined && typeof onEnd !== 'function') throw new TypeError('onEnd must be a function');

  const ref = Object.freeze({ id: app.ref.id, instance: app.ref.instance });
  const holder: FileRefHolder = Object.freeze({ app: ref, agent: principal });
  const auditPrincipal = plainCopy(principal) as unknown as AuditInput['principal'];
  const manifest: AgentManifest = agentManifest(app.linked);
  const surfaceServed = app.report.items.some((i) => i.kind === 'surface' && i.name === 'agent' && i.status === 'satisfied');
  const toolEntries = new Map<string, ToolEntry>();
  const fileTools = new Set(manifest.tools.filter(takesFile).map((t) => t.name));
  for (const t of manifest.tools) {
    const schema = structuredSchema(app, t);
    toolEntries.set(toolNameOf(t.name), schema === undefined ? { tool: t } : { tool: t, outputSchema: schema });
  }
  const eventNames = new Set(manifest.events.map((e) => e.name));
  const base = `oad://${enc(ref.id)}/${enc(ref.instance)}`;
  const stateUri = (name: string): string => `${base}/state/${enc(name)}`;
  const fixedUri = (kind: FixedKind): string => `${base}/${kind}`;
  const eventsUri = fixedUri('events');
  let explanation: string | undefined;

  const noAccess: EffectiveAccess = { actions: [], resources: [], roles: [] };
  const covers = (list: '*' | string[], name: string): boolean => list === '*' || list.includes(name);

  // Once the session has ended, or the adapter was closed, the adapter serves nothing: it never revives a session.
  let ended = false;
  let closed = false;
  /** Removes the adapter's listener for the end of the session. */
  let unsubscribeEnd: (() => void) | undefined;

  /**
   * Whether the session has ended, as the runtime says: it ends a session
   * the moment its access is taken away or runs out, its person is
   * dismissed, or it is disposed of or replaced. Anything but a plain `false`
   * counts as ended.
   */
  const sessionEnded = (): boolean => {
    try {
      return app.ended !== false;
    } catch {
      return true;
    }
  };

  /**
   * Whether the agent holds full access, as the session says at this
   * moment. Anything but a plain `true` counts as not holding it.
   */
  const holdsFullAccess = (): boolean => {
    try {
      return app.fullAccess === true;
    } catch {
      return false;
    }
  };

  /** What the agent may use now. Computed afresh for every request and signal, never cached. */
  const view = (): View => {
    let access = noAccess;
    if (!closed) {
      try {
        const a = host.grants.effectiveAccess(ref, principal);
        if (isObject(a) && (a.actions === '*' || Array.isArray(a.actions)) && (a.resources === '*' || Array.isArray(a.resources))) access = a;
      } catch {
        access = noAccess;
      }
    }
    if (closed || ended || sessionEnded()) {
      access = noAccess;
      if (!closed) ended = true;
    }
    const any = access.actions === '*' || access.actions.length > 0 || access.resources === '*' || access.resources.length > 0;
    // Full access is the runtime's to say (core section 6.1): the owner, access to every action, or a delegation of all of
    // such an access; a list never is, whatever it names. It decides only whether the explanation is served.
    const full = any && holdsFullAccess();
    const tools = new Map<string, ToolEntry>();
    const resources = new Map<string, Target>();
    const stateUris = new Map<string, string>();
    if (any) {
      // The explanation describes the whole definition, including what the surface hides, so only an agent with full access gets it.
      for (const f of FIXED) if (f.kind !== 'explanation' || full) resources.set(fixedUri(f.kind), { kind: f.kind });
      if (surfaceServed) {
        for (const [name, entry] of toolEntries) if (covers(access.actions, entry.tool.name)) tools.set(name, entry);
        for (const r of manifest.resources) {
          if (!covers(access.resources, r.name)) continue;
          const uri = stateUri(r.name);
          resources.set(uri, { kind: 'state', name: r.name, resource: r });
          stateUris.set(r.name, uri);
        }
      }
    }
    const addFile = files?.add !== undefined && [...tools.values()].some((e) => fileTools.has(e.tool.name));
    return { access, any, full, tools, resources, stateUris, addFile };
  };

  /** Tells the host of the file references in what the agent receives. */
  const handOver = (value: unknown): void => {
    if (files === undefined) return;
    try {
      scanFileRefs(value, (ref) => {
        try {
          files.given(ref, holder);
        } catch {
          // The host's bookkeeping failing only means the reference is not accepted back.
        }
      });
    } catch {
      // As above.
    }
  };

  const initial = view();
  const meta = manifest.meta;
  const appName = typeof meta['name'] === 'string' ? meta['name'] : manifest.id;
  const appDescription = typeof meta['description'] === 'string' ? meta['description'] : '';
  // An agent that holds no access learns nothing about the app, not even its name.
  const serverInfo = initial.any ? { name: manifest.id || 'oad-app', version: manifest.version || '0.0.0' } : { name: 'oad-app', version: '0.0.0' };
  const instructions = initial.any
    ? [appDescription === '' ? appName : `${appName}: ${appDescription}`, manifest.instructions ?? ''].filter((s) => s !== '').join('\n\n')
    : 'This agent holds no access to this app.';

  const server = new Server(serverInfo, {
    capabilities: { tools: { listChanged: true }, resources: { subscribe: true, listChanged: true } },
    instructions,
  });

  const canElicit = (): boolean => {
    try {
      return isObject(server.getClientCapabilities()?.elicitation?.form);
    } catch {
      return false;
    }
  };
  /** Whether a call of a tool that asks for confirmation is passed on, for the runtime to ask the agent's person. */
  const passesConfirm = (): boolean => policy.mode !== 'refuse';

  let inFlight = 0;
  /** Calls the agent cancelled whose work the session has not yet finished; bounded too, so cancelling is no way around `maxConcurrentCalls`. */
  let abandoned = 0;
  /** The calls passed to the session and not yet answered, which a confirmation prompt may be about. */
  const calls = new Set<CallInFlight>();
  /** Confirmation questions waiting for the person at the client. */
  let asking = 0;
  let refusalsRecorded = 0;
  /** Ends each confirmation question still waiting for the person at the client. */
  const stopWaits = new Set<() => void>();
  const subscriptions = new Set<string>();
  const pending = new Set<string>();
  let flushQueued = false;
  const events: RecentEvent[] = [];
  let eventSeq = 0;
  let eventsDropped = 0;

  /** Names, counts, codes and times of what changed on this connection, for `host_changes`; never a value. */
  const ledger = new ChangeLedger(limits.maxEvents);
  const now = (): string => {
    try {
      return String(host.clock.now());
    } catch {
      return '';
    }
  };

  const fingerprint = (v: View): string => JSON.stringify([[...v.tools.keys()], [...v.resources.keys()], v.addFile]);
  let advertised = fingerprint(initial);

  const notify = (send: () => Promise<void>): void => {
    try {
      send().catch(() => {});
    } catch {
      // A notification that cannot be sent (no transport yet, or closed) is dropped.
    }
  };

  /** Drops subscriptions the agent may no longer read, announces changed lists, and stops serving a session that ended. */
  const reconcile = (v: View): void => {
    for (const uri of subscriptions) if (!v.resources.has(uri)) subscriptions.delete(uri);
    const f = fingerprint(v);
    if (f !== advertised) {
      advertised = f;
      notify(() => server.sendToolListChanged());
      notify(() => server.sendResourceListChanged());
    }
    if (ended) finish('ended');
  };

  const flush = (): void => {
    flushQueued = false;
    if (closed) {
      pending.clear();
      return;
    }
    const v = view();
    reconcile(v);
    for (const uri of pending) {
      // Checked again at the moment of sending: even the fact of a change is information.
      if (!subscriptions.has(uri) || !v.resources.has(uri)) continue;
      if (uri === eventsUri && !v.any) continue;
      notify(() => server.sendResourceUpdated({ uri }));
    }
    pending.clear();
  };

  const queue = (uri: string): void => {
    pending.add(uri);
    if (flushQueued) return;
    flushQueued = true;
    queueMicrotask(flush);
  };

  const unsubscribeChanges = app.subscribe((change) => {
    if (closed) return;
    try {
      const changed = isObject(change) && Array.isArray(change.changed) ? change.changed : [];
      const v = view();
      reconcile(v);
      let at: string | undefined;
      for (const key of changed) {
        if (typeof key !== 'string' || !key.startsWith('state.')) continue;
        const uri = v.stateUris.get(key.slice(6));
        if (uri === undefined) continue;
        // Kept by name only, and only for an entry the agent may read at this moment; it is checked again when asked for.
        at ??= now();
        ledger.entryChanged(key.slice(6), at);
        if (subscriptions.has(uri)) queue(uri);
      }
    } catch {
      // A signal the adapter cannot interpret notifies nobody.
    }
  });

  const unsubscribeEvents = app.onEvent((event) => {
    if (closed) return;
    try {
      const name = isObject(event) ? event['name'] : undefined;
      if (typeof name !== 'string' || !eventNames.has(name)) return;
      const v = view();
      reconcile(v);
      if (!v.any) return;
      // The runtime tells an agent's session when an event happened; the clock stands in for a listener that does not.
      let at = isObject(event) && typeof event['at'] === 'string' ? clip(event['at'], 64) : '';
      if (at === '') {
        try {
          at = String(host.clock.now());
        } catch {
          at = '';
        }
      }
      // The payload is never kept: an agent learns an event's name and time only.
      events.push({ seq: ++eventSeq, name, at });
      ledger.event(name, at);
      while (events.length > limits.maxEvents) {
        events.shift();
        eventsDropped++;
      }
      if (subscriptions.has(eventsUri)) queue(eventsUri);
    } catch {
      // An event the adapter cannot interpret is not kept.
    }
  });

  // Audit records of refusals made here, before anything reaches the app.

  const recordRefusal = (action: string, error: { code: string; message: string }): void => {
    if (refusalsRecorded > limits.maxRefusalRecords) return;
    refusalsRecorded++;
    const capped = refusalsRecorded > limits.maxRefusalRecords;
    const input: AuditInput = {
      app: { id: ref.id, instance: ref.instance },
      kind: 'action',
      principal: auditPrincipal,
      surface: 'agent',
      data: capped ? { action: null, part: [], note: 'further refusals on this connection are not recorded' } : { action: clip(action, limits.maxNameLength), part: [] },
      outcome: 'error',
      error,
    };
    try {
      host.audit.append(input);
    } catch {
      // A refusal stands even if it cannot be recorded.
    }
  };

  // Paging

  const page = <T>(items: T[], cursor: unknown): { items: T[]; nextCursor?: string } => {
    let start = 0;
    if (cursor !== undefined) {
      if (typeof cursor !== 'string' || !/^(0|[1-9][0-9]{0,8})$/.test(cursor) || Number(cursor) > items.length) {
        throw new ProtocolError(ErrorCode.InvalidParams, 'Invalid cursor.');
      }
      start = Number(cursor);
    }
    const end = start + limits.pageSize;
    return end < items.length ? { items: items.slice(start, end), nextCursor: String(end) } : { items: items.slice(start) };
  };

  // Tools

  const describeTool = (t: ManifestTool): string => {
    const parts = [t.description === '' ? `Runs the action ${t.name}.` : t.description];
    if (t.conditions !== undefined && t.conditions !== '') parts.push(`It is allowed only when ${t.conditions}.`);
    if (t.confirm) {
      parts.push(
        passesConfirm()
          ? 'The person you act for is asked to confirm each call before it runs; a call that is not confirmed fails.'
          : 'A person must confirm each call before it runs, and this connection does not ask for that, so calls fail.',
      );
    }
    return parts.join(' ');
  };

  server.setRequestHandler(ListToolsRequestSchema, (request) =>
    guarded(() => {
      const v = view();
      reconcile(v);
      const tools: Tool[] = [...v.tools.values()].map((e) => ({
        name: toolNameOf(e.tool.name),
        description: describeTool(e.tool),
        inputSchema: e.tool.inputSchema as Tool['inputSchema'],
        ...(e.outputSchema !== undefined ? { outputSchema: e.outputSchema as Tool['outputSchema'] } : {}),
      }));
      if (v.addFile) tools.push(addFileTool());
      if (v.any && surfaceServed) tools.push(changesTool());
      const p = page(tools, request.params?.cursor);
      return p.nextCursor === undefined ? { tools: p.items } : { tools: p.items, nextCursor: p.nextCursor };
    }),
  );

  /**
   * The input the runtime will check for a call, as canonical JSON: the
   * agent's arguments with the default of each field they leave out, as the
   * runtime fills them in before it asks for confirmation.
   */
  const expectedInput = (action: string, args: Record<string, unknown>): string => {
    const out = Object.create(null) as Record<string, unknown>;
    for (const k of Object.keys(args)) out[k] = args[k];
    const fields = own(actionDefinition(app.linked, action), 'input');
    if (isObject(fields)) {
      for (const name of Object.keys(fields)) {
        const field = fields[name];
        if (!Object.hasOwn(args, name) && isObject(field) && Object.hasOwn(field, 'default')) out[name] = field['default'];
      }
    }
    // An object's canonical text starts with a brace, so a text that cannot be made matches no prompt.
    return canonicalJson(out) ?? '';
  };

  /**
   * The call in flight a prompt is about, not yet being asked about: same
   * action, same part, same input. Undefined for any other prompt.
   */
  const callOf = (prompt: ConfirmPrompt): CallInFlight | undefined => {
    const action = own(prompt, 'action');
    const part = own(prompt, 'part');
    const input = own(prompt, 'input');
    if (typeof action !== 'string' || !Array.isArray(part) || !part.every((p) => typeof p === 'string') || !isObject(input)) return undefined;
    const name = [...(part as string[]), action].join('.');
    const text = canonicalJson(input);
    if (text === undefined) return undefined;
    for (const call of calls) if (call.withdraw === undefined && call.action === name && call.input === text) return call;
    return undefined;
  };

  /**
   * Asks the person at the MCP client, through a form elicitation, to
   * confirm an invocation of this agent. Only under the `elicit` policy,
   * only while the adapter serves, only for a prompt about a call this
   * adapter passed to the session and is waiting on (one question per call
   * at a time), and only while fewer than `MAX_PENDING_QUESTIONS` questions
   * wait; anything else is a no, and nothing is shown. Anything but an
   * explicit yes within the time limit is a no, and so is a question whose
   * call the agent cancelled.
   */
  const elicitConfirm = async (prompt: ConfirmPrompt, signal?: AbortSignal): Promise<boolean> => {
    if (policy.mode !== 'elicit' || closed || !canElicit()) return false;
    if (signal !== undefined && signal.aborted) return false;
    let asker: Principal;
    try {
      asker = copyPrincipal(own(prompt, 'principal'));
    } catch {
      return false;
    }
    if (!samePrincipal(asker, principal)) return false;
    const call = callOf(prompt);
    if (call === undefined || asking >= MAX_PENDING_QUESTIONS) return false;
    const message = elicitMessage(prompt);
    if (message === undefined) return false;
    const timeoutMs = Math.min(policy.timeoutMs, MAX_TIMEOUT_MS);
    const controller = new AbortController();
    let timer: unknown;
    let onAbort: (() => void) | undefined;
    asking++;
    const refusal = new Promise<boolean>((resolve) => {
      onAbort = () => {
        controller.abort();
        resolve(false);
      };
      call.withdraw = onAbort;
      stopWaits.add(onAbort);
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        timer = host.clock.setTimer(onAbort, timeoutMs);
      } catch {
        resolve(false);
      }
    });
    const answer = (async (): Promise<boolean> => {
      try {
        const result = await server.elicitInput(
          {
            mode: 'form',
            message,
            requestedSchema: {
              type: 'object',
              properties: { confirm: { type: 'boolean', title: 'Allow', description: 'Allow the agent to run this action.' } },
              required: ['confirm'],
            },
          },
          { signal: controller.signal, timeout: timeoutMs },
        );
        return result.action === 'accept' && isObject(result.content) && result.content['confirm'] === true;
      } catch {
        return false;
      }
    })();
    try {
      // A yes counts only while the adapter serves and the call is still waiting: not once the agent cancelled it.
      return (await Promise.race([answer, refusal])) === true && !closed && calls.has(call);
    } finally {
      asking--;
      call.withdraw = undefined;
      try {
        host.clock.clearTimer(timer);
      } catch {
        // The timer only ever resolves a refusal that is no longer awaited.
      }
      if (onAbort !== undefined) {
        signal?.removeEventListener('abort', onAbort);
        stopWaits.delete(onAbort);
      }
    }
  };

  /**
   * The question put to the person (core section 8, "Confirmation"): who
   * asks, the app, the action, its description, every field of its input
   * and, for an action that gives one, the app's message, each marked for
   * whose words it is. Every line starts with words of the adapter's own;
   * everything from the definition, the agent or the app follows a label,
   * cleaned, cut and in quotation marks (see `quoted`). Undefined when the
   * question cannot be shown within `QUESTION_MAX` characters, and then
   * nobody is asked.
   */
  const elicitMessage = (prompt: ConfirmPrompt): string | undefined => {
    const lines = ['An agent asks to run an action in an app.'];
    lines.push(
      principal.name !== undefined && principal.name !== ''
        ? `Agent: ${quoted(principal.name, QUESTION_TEXT)}, with the id ${quoted(principal.id, QUESTION_TEXT)}`
        : `Agent: the id ${quoted(principal.id, QUESTION_TEXT)}`,
    );
    lines.push(`App: ${quoted(appName, QUESTION_TEXT)}`);
    lines.push(`Action: ${quoted([...prompt.part.map(String), String(prompt.action)].join('.'), QUESTION_TEXT)}`);
    const description = String(prompt.description ?? '');
    if (description !== '') lines.push(`The app describes the action in its own words: ${quoted(description, QUESTION_LONG_TEXT)}`);
    const input = prompt.input;
    if (!isObject(input)) return undefined;
    const fields = Object.keys(input);
    if (fields.length === 0) lines.push('Input: none');
    for (const field of fields) lines.push(`Input field ${quoted(field, QUESTION_TEXT)}: ${quoted(valueText(input[field]), QUESTION_TEXT)}`);
    const message = own(prompt, 'message');
    const text = own(message, 'text');
    if (typeof text === 'string' && text !== '') {
      lines.push(`${own(message, 'by') === 'app' ? "The app's message, in its own words" : "The host's message"}: ${quoted(text, QUESTION_LONG_TEXT)}`);
    }
    lines.push('Allow it?');
    const out = lines.join('\n');
    return out.length > QUESTION_MAX ? undefined : out;
  };

  const maxFileBytes = files?.maxBytes ?? DEFAULT_MAX_FILE_BYTES;

  const addFileTool = (): Tool => ({
    name: ADD_FILE_TOOL,
    description:
      `Hands a file to this app's host and returns a file reference for it, to pass to a tool that takes a file. ` +
      `Give the file's name, its media type (such as image/png) and its content in base64. Files up to ${maxFileBytes} bytes are taken. ` +
      'Only file references this app gave you, or that this tool returned, are accepted by its tools.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1, maxLength: MAX_FILE_NAME, description: 'The file name, such as receipt.png. A name, not a path: no slash, backslash or control character, and not . or ..' },
        mediaType: { type: 'string', minLength: 3, maxLength: 255, pattern: MEDIA_TYPE.source, description: 'The media type, such as image/png or application/pdf, without parameters.' },
        data: { type: 'string', minLength: 4, description: 'The file content in base64. A file may not be empty.' },
      },
      required: ['name', 'mediaType', 'data'],
      additionalProperties: false,
    },
  });

  /** The `host_add_file` tool: decodes the file, has the host keep it, and returns its reference. */
  const addFile = async (raw: unknown): Promise<CallToolResult> => {
    const refuse = (message: string): CallToolResult => {
      const error = { code: 'action.invalidInput', message: `${ADD_FILE_TOOL}: ${message}` };
      recordRefusal(ADD_FILE_TOOL, error);
      return toolError(error.code, error.message);
    };
    const args = copyArguments(raw, { ...limits, maxArgumentBytes: Math.ceil((maxFileBytes * 4) / 3) + 4096 });
    if (!args.ok) return refuse(args.message);
    const { name, mediaType, data } = args.value;
    if (Object.keys(args.value).some((k) => k !== 'name' && k !== 'mediaType' && k !== 'data')) return refuse('it takes only name, mediaType and data');
    if (typeof name !== 'string' || typeof mediaType !== 'string' || typeof data !== 'string') return refuse('it needs a name, a media type and the content in base64');
    const nameProblem = fileNameProblem(name);
    if (nameProblem !== undefined) return refuse(nameProblem);
    if (!MEDIA_TYPE.test(mediaType)) return refuse('the media type must be a type and a subtype, such as image/png, without parameters');
    const bytes = strictBase64(data);
    if (bytes === undefined) return refuse('the content is not base64');
    if (bytes.byteLength === 0) return refuse('the file is empty');
    if (bytes.byteLength > maxFileBytes) return refuse(`the file is larger than ${maxFileBytes} bytes`);
    let ref: unknown;
    try {
      ref = await files!.add!({ name, mediaType, bytes }, holder);
    } catch (e) {
      return refuse(clip(e instanceof Error ? e.message : 'the file was not taken', limits.maxMessageLength));
    }
    const out = { id: own(ref, 'id'), name: own(ref, 'name'), mediaType: own(ref, 'mediaType'), size: own(ref, 'size'), uri: own(ref, 'uri') };
    if (!wellFormedRef(out)) {
      // The host may have kept the file; removing it is the host's to do. The agent gets no reference, and the log says why.
      const error = { code: 'action.failed', message: 'The host did not issue a reference for the file.' };
      recordRefusal(ADD_FILE_TOOL, error);
      return toolError(error.code, error.message);
    }
    handOver(out);
    return { content: [{ type: 'text', text: JSON.stringify(out) }] };
  };

  server.setRequestHandler(CallToolRequestSchema, (request, extra) =>
    guarded(async () => {
      const called: { tool?: string } = {};
      const result = await callTool(request, extra, called);
      // The agent's own failed calls are kept by the tool's name, only when it is one this connection offers, and the code it was answered with.
      const code = errorCodes.get(result);
      if (code !== undefined) ledger.failed(called.tool, code, now());
      return result;
    }),
  );

  const callTool = async (request: CallToolRequest, extra: { signal?: AbortSignal } | undefined, called: { tool?: string }): Promise<CallToolResult> => {
    {
      if (inFlight >= limits.maxConcurrentCalls || inFlight + abandoned >= 2 * limits.maxConcurrentCalls) {
        return toolError('action.failed', `This connection already has ${limits.maxConcurrentCalls} calls in progress; wait for one to finish.`);
      }
      const name: unknown = request.params.name;
      const v = view();
      reconcile(v);
      // Beside the app's own tools whenever the agent may use the agent surface; an app without one offers no tools at all.
      if (name === CHANGES_TOOL && v.any && surfaceServed) return changes(request.params.arguments);
      if (name === ADD_FILE_TOOL && v.addFile) {
        called.tool = ADD_FILE_TOOL;
        inFlight++;
        try {
          return await addFile(request.params.arguments);
        } finally {
          inFlight--;
        }
      }
      const entry = typeof name === 'string' && name.length <= limits.maxNameLength ? v.tools.get(name) : undefined;
      if (entry === undefined) {
        // Unknown, internal, excluded from the surface, not covered by the agent's access, or a session that ended: one answer for all.
        recordRefusal(typeof name === 'string' ? name : '', TOOL_REFUSAL);
        return toolError(TOOL_REFUSAL.code, TOOL_REFUSAL.message);
      }
      const action = entry.tool.name;
      called.tool = toolNameOf(action);
      const args = copyArguments(request.params.arguments, limits);
      if (!args.ok) {
        const error = { code: 'action.invalidInput', message: `${toolNameOf(action)}: ${args.message}` };
        recordRefusal(action, error);
        return toolError(error.code, error.message);
      }
      if (entry.tool.confirm && !passesConfirm()) {
        const error = { code: 'action.declined', message: `${toolNameOf(action)} needs a person's confirmation, and this connection does not ask for it.` };
        recordRefusal(action, error);
        return toolError(error.code, error.message);
      }
      const signal: AbortSignal | undefined = extra?.signal;
      if (signal?.aborted === true) return toolError('action.failed', 'The call was cancelled.');
      const call: CallInFlight = { action, input: expectedInput(action, args.value), counted: true };
      // The agent cancelled the call: a question waiting for its person is withdrawn as a no, a later yes runs nothing, and its place is freed.
      const cancel = (): void => {
        if (!call.counted) return;
        call.counted = false;
        calls.delete(call);
        call.withdraw?.();
        inFlight--;
        abandoned++;
      };
      inFlight++;
      calls.add(call);
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        // The runtime acts as the session's agent and asks its person to confirm; an agent never confirms for itself.
        const result = await app.invoke(action, args.value, { surface: 'agent' });
        if (!result.ok) {
          // A session that ended while the call ran is refused like any other name the agent may not use.
          const after = view();
          reconcile(after);
          if (!after.any) return toolError(TOOL_REFUSAL.code, TOOL_REFUSAL.message);
          return toolError(clip(String(result.error.code), limits.maxNameLength), clip(String(result.error.message), limits.maxMessageLength));
        }
        const text = jsonText(result.output ?? null);
        if (text === undefined || text.length > limits.maxResultBytes) {
          return toolError('action.failed', 'The action completed and its changes are kept, but its output is larger than this connection returns.');
        }
        handOver(result.output);
        const out: CallToolResult = { content: [{ type: 'text', text }] };
        if (entry.outputSchema !== undefined && isObject(result.output)) out.structuredContent = JSON.parse(text) as Record<string, unknown>;
        // What the app says it did, in a text of its own after the output's, which stays exactly as its schema describes it.
        const done = doneText(result.done, limits.maxMessageLength);
        if (done !== undefined) out.content.push({ type: 'text', text: done });
        return out;
      } catch {
        return toolError('action.failed', 'The action could not be run.');
      } finally {
        signal?.removeEventListener('abort', cancel);
        calls.delete(call);
        if (call.counted) inFlight--;
        else abandoned--;
        reconcile(view());
      }
    }
  };

  // What changed

  const changesTool = (): Tool => ({
    name: CHANGES_TOOL,
    description:
      'Tells what changed since you last asked, for when you are not told of changes as they happen. Give the marker its last answer gave you; leave it out the first time. ' +
      'It answers with the names of the state entries you may read that changed since, the events you may observe since with how many of each, your own calls that failed since with the code of each (null for a code of the app\'s own), the time of each, and a new marker. ' +
      `It gives names, counts, codes and times only, never a value: read the values through the resources and tools you have. Each list holds at most ${MAX_CHANGES_LISTED}, the newest, with a count of the rest. ` +
      'A marker that is unknown, too old or of another connection is answered with reset: true and a new marker: then read again from the start. So is the first question when more has happened on the connection than is kept.',
    inputSchema: {
      type: 'object',
      properties: { since: { type: 'string', maxLength: MAX_MARKER_LENGTH, description: 'The marker the last answer of this tool gave. Leave it out the first time.' } },
      additionalProperties: false,
    },
  });

  /** The answer of `host_changes`, under the access the agent holds at this moment. */
  const changes = (raw: unknown): CallToolResult => {
    const v = view();
    const args = isObject(raw) ? raw : {};
    // Anything but a marker of this connection, the first call aside, gets the fixed answer to read again.
    const since = raw === undefined || raw === null || (isObject(raw) && Object.keys(raw).length === 0) ? undefined : Object.keys(args).length === 1 && Object.hasOwn(args, 'since') ? args['since'] : null;
    const answer = ledger.since(since, (entry) => v.stateUris.has(entry), v.any);
    const text = JSON.stringify(answer);
    return { content: [{ type: 'text', text }], structuredContent: answer as unknown as Record<string, unknown> };
  };

  // Resources

  server.setRequestHandler(ListResourcesRequestSchema, (request) =>
    guarded(() => {
      const v = view();
      reconcile(v);
      const list: Resource[] = [];
      for (const [uri, target] of v.resources) {
        if (target.kind === 'state') {
          const r = target.resource;
          const description = [r.description ?? '', r.kind === 'derived' ? '(Computed from other state.)' : r.kind === 'sourced' ? '(Read from an outside service.)' : ''].filter((s) => s !== '').join(' ');
          list.push({ uri, name: r.name, ...(description !== '' ? { description } : {}), mimeType: 'application/json' });
        } else {
          const f = FIXED.find((x) => x.kind === target.kind)!;
          list.push({ uri, name: f.kind, title: f.title, description: f.description, mimeType: f.mimeType });
        }
      }
      const p = page(list, request.params?.cursor);
      return p.nextCursor === undefined ? { resources: p.items } : { resources: p.items, nextCursor: p.nextCursor };
    }),
  );

  server.setRequestHandler(ListResourceTemplatesRequestSchema, () => guarded(() => ({ resourceTemplates: [] })));

  /** The visible target of a URI, matched by exact string against the URIs this agent may read now. */
  const resolve = (v: View, uri: unknown): Target | undefined => {
    if (typeof uri !== 'string' || uri.length > limits.maxUriLength) return undefined;
    return v.resources.get(uri);
  };

  /**
   * The resolution report as it stands now, as the runtime gives it to this
   * agent (core section 14): in full for an agent with full access, and
   * otherwise only the kind, name and status of each item.
   */
  const reportView = (): string => jsonText(app.currentReport()) ?? '{}';

  /**
   * The audit records this agent may read, as the runtime gives them to it
   * (core section 15, "Who reads the audit log"): its own invocations in
   * full and the rest in outline. Newest last: the most recent
   * `maxAuditRecords` that fit in a result, with how many were left out.
   * The runtime's pages are read in order with its own cursor, which is
   * handed back unread.
   */
  const auditView = (): string => {
    let records: unknown[] = [];
    let omitted = 0;
    let after: string | undefined;
    for (let pages = 0; pages < MAX_AUDIT_PAGES; pages++) {
      const page = app.audit(after === undefined ? { limit: AUDIT_PAGE } : { limit: AUDIT_PAGE, after });
      if (!isObject(page) || !Array.isArray(page.records) || page.error !== undefined) break;
      for (const r of page.records) {
        const passed = narrowRecord(r);
        if (passed !== undefined) records.push(passed);
      }
      if (records.length > limits.maxAuditRecords) {
        const drop = records.length - limits.maxAuditRecords;
        records = records.slice(drop);
        omitted += drop;
      }
      if (typeof page.next !== 'string' || page.next === after) break;
      after = page.next;
    }
    let text = JSON.stringify({ records, omitted });
    while (text.length > limits.maxResultBytes && records.length > 0) {
      const drop = Math.max(1, Math.ceil(records.length / 4));
      records = records.slice(drop);
      omitted += drop;
      text = JSON.stringify({ records, omitted });
    }
    return text;
  };

  const textOf = (v: View, target: Target): { text: string; mimeType: string } => {
    switch (target.kind) {
      case 'state': {
        const r = app.read(target.name);
        if (!isObject(r) || r.ok !== true) throw notFound();
        const text = jsonText(r.value ?? null);
        if (text === undefined) throw notFound();
        if (text.length <= limits.maxResultBytes) handOver(r.value);
        return { text, mimeType: 'application/json' };
      }
      case 'manifest': {
        let held: HeldGrant[] = [];
        try {
          // The instance's grants, and the personal grants of the agent's own person: never another person's.
          held = host.grants
            .list({ app: { id: ref.id, instance: ref.instance }, valid: true })
            .filter((g) => (g.kind === 'capability' || g.kind === 'code') && (g.person === undefined || (typeof personId === 'string' && g.person.id === personId)))
            .map(heldGrant);
        } catch {
          held = [];
        }
        const usable = new Set([...v.tools.values()].map((e) => e.tool.name));
        const visible = {
          ...manifest,
          tools: manifest.tools.filter((t) => usable.has(t.name)),
          resources: manifest.resources.filter((r) => v.stateUris.has(r.name)),
        };
        return { text: jsonText(withHeldGrants(visible, held)) ?? '{}', mimeType: 'application/json' };
      }
      case 'explanation': {
        if (explanation === undefined) {
          try {
            explanation = renderExplanation(explain(app.linked), 'markdown');
          } catch {
            explanation = 'The explanation could not be produced.';
          }
        }
        return { text: explanation, mimeType: 'text/markdown' };
      }
      case 'report':
        return { text: reportView(), mimeType: 'application/json' };
      case 'events':
        return { text: JSON.stringify({ events, dropped: eventsDropped }), mimeType: 'application/json' };
      case 'audit':
        return { text: auditView(), mimeType: 'application/json' };
    }
  };

  server.setRequestHandler(ReadResourceRequestSchema, (request) =>
    guarded(() => {
      const v = view();
      reconcile(v);
      const uri = request.params.uri;
      const target = resolve(v, uri);
      if (target === undefined) throw notFound();
      const { text, mimeType } = textOf(v, target);
      if (text.length > limits.maxResultBytes) throw new ProtocolError(ErrorCode.InternalError, 'The resource is larger than this connection returns.');
      return { contents: [{ uri, mimeType, text }] };
    }),
  );

  server.setRequestHandler(SubscribeRequestSchema, (request) =>
    guarded(() => {
      const v = view();
      reconcile(v);
      const uri = request.params.uri;
      const target = resolve(v, uri);
      if (target === undefined) throw notFound();
      if (target.kind !== 'state' && target.kind !== 'events') throw new ProtocolError(ErrorCode.InvalidParams, 'This resource does not send update notifications.');
      subscriptions.add(uri);
      return {};
    }),
  );

  server.setRequestHandler(UnsubscribeRequestSchema, (request) =>
    guarded(() => {
      const uri = request.params.uri;
      if (typeof uri === 'string') subscriptions.delete(uri);
      return {};
    }),
  );

  /** Stops serving for good: listens to the session no more, forgets subscriptions and events, ends waits, and tells the host once. */
  const finish = (reason: EndReason): void => {
    if (closed) return;
    closed = true;
    subscriptions.clear();
    pending.clear();
    events.length = 0;
    for (const stopWait of [...stopWaits]) stopWait();
    stopWaits.clear();
    try {
      unsubscribeChanges();
    } catch {
      // The session may already be gone.
    }
    try {
      unsubscribeEvents();
    } catch {
      // As above.
    }
    try {
      unsubscribeEnd?.();
    } catch {
      // As above.
    }
    if (onEnd !== undefined) {
      try {
        onEnd(reason);
      } catch {
        // The host's callback failing changes nothing here.
      }
    }
  };

  // A closed transport ends the adapter; a host that sets its own `onclose` calls `close()` instead.
  server.onclose = () => finish('closed');
  // The runtime says when the session ends: the lists are announced as changed once, and nothing more is served.
  try {
    unsubscribeEnd = app.onEnd(() => {
      ended = true;
      queueMicrotask(() => {
        if (!closed) reconcile(view());
      });
    });
  } catch {
    // A session that cannot tell its end is treated as ended.
    ended = true;
  }
  // A session that had already ended is told at once.
  if (ended) queueMicrotask(() => finish('ended'));

  return {
    server,
    refresh: () => {
      if (!closed) reconcile(view());
    },
    confirm: (prompt, signal) => elicitConfirm(prompt, signal),
    get ended() {
      return closed;
    },
    close: async () => {
      finish('closed');
      await server.close();
    },
  };
}

function readFiles(f: unknown): AgentFiles | undefined {
  if (f === undefined) return undefined;
  if (!isObject(f) || typeof f['given'] !== 'function') throw new TypeError('files needs a given function');
  const add = own(f, 'add');
  if (add !== undefined && typeof add !== 'function') throw new TypeError('files add must be a function');
  const max = own(f, 'maxBytes');
  if (max !== undefined && (typeof max !== 'number' || !Number.isSafeInteger(max) || max < 1 || max > 64 * 1024 * 1024)) throw new TypeError('files maxBytes must be a positive integer of at most 64 MiB');
  return f as unknown as AgentFiles;
}

interface Policy {
  mode: 'refuse' | 'elicit' | 'ask';
  /** How long an elicitation waits for the person's answer. */
  timeoutMs: number;
}

function readPolicy(p: unknown): Policy {
  if (p === undefined || p === 'refuse') return { mode: 'refuse', timeoutMs: DEFAULT_CONFIRM_TIMEOUT_MS };
  if (p === 'ask') return { mode: 'ask', timeoutMs: DEFAULT_CONFIRM_TIMEOUT_MS };
  if (p === 'elicit') return { mode: 'elicit', timeoutMs: DEFAULT_CONFIRM_TIMEOUT_MS };
  if (!isObject(p)) throw new TypeError('confirmation must be refuse, ask, elicit or a policy object');
  const mode = own(p, 'mode');
  if (mode !== 'refuse' && mode !== 'ask' && mode !== 'elicit') throw new TypeError('confirmation mode must be refuse, ask or elicit');
  const timeout = own(p, 'timeoutMs');
  if (timeout !== undefined && (mode !== 'elicit' || typeof timeout !== 'number' || !Number.isSafeInteger(timeout) || timeout < 1)) {
    throw new TypeError('confirmation timeoutMs is a positive integer, for the elicit mode only');
  }
  return { mode, timeoutMs: (timeout as number | undefined) ?? DEFAULT_CONFIRM_TIMEOUT_MS };
}
