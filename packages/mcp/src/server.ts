/**
 * The agent surface (core section 12.1) over the Model Context Protocol, for
 * one loaded app and one authenticated agent.
 *
 * The party on the other side of the protocol is untrusted. Everything it
 * may do goes through `app.invoke` and everything it may read through
 * `app.read`, both of which check the agent's access; the adapter checks the
 * same access first so that it lists only what the agent may use and
 * refuses everything else in one indistinguishable way. Change and event
 * signals from the app are used only to decide when to notify; the values
 * they carry are never forwarded.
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
import type { CallToolResult, Resource, Tool } from '@modelcontextprotocol/sdk/types.js';
import type { AuditInput, EffectiveAccess, IssuedGrant, Principal } from '@openappdefinition/grants';
import { agentManifest, explain, renderExplanation, withHeldGrants } from '@openappdefinition/inspect';
import type { AgentManifest, HeldGrant, ManifestResource, ManifestTool } from '@openappdefinition/inspect';
import type { ActionResult, InvokeContext } from '@openappdefinition/runtime';
import { visibleAudit } from './audit.ts';
import { clip, copyArguments, jsonText, readLimits } from './limits.ts';
import type { AgentServerLimits } from './limits.ts';
import type { AgentApp, AgentFiles, AgentHost, AgentServerOptions, ConfirmationRequest } from './types.ts';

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

const UNKNOWN_TOOL_MESSAGE = 'There is no tool by that name that this agent may call.';
const UNKNOWN_RESOURCE_MESSAGE = 'Resource not found.';
const DEFAULT_CONFIRM_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

/** A running adapter: the SDK server to attach a transport to, and how to stop it. */
export interface AgentServer {
  /** The MCP server. Connect any transport to it. */
  readonly server: Server;
  /**
   * Tells the adapter that grants may have changed (after the host issues or
   * revokes access). It drops subscriptions the agent may no longer read and
   * sends list-changed notifications when what the agent may use changed.
   * The adapter also does this on every change signal from the app.
   */
  refresh(): void;
  /** Stops listening to the app and closes the server. */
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
  /** Holds some valid access to the instance. */
  any: boolean;
  /** Holds access to every action and every resource. */
  full: boolean;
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

/** A clean, frozen copy of the agent principal. Throws `TypeError` when it is not an agent. */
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
  const steps = own(own(own(app.linked.definition, 'actions'), tool.name), 'steps');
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

function toolError(code: string, message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify({ code, message }) }] };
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

function genericMessage(code: string): string {
  return `The action failed (${code}).`;
}

/**
 * Creates the MCP server for one app and one agent. Throws `TypeError` for
 * options that are not usable (a principal that is not an agent, an unknown
 * confirmation policy, a limit that is not a positive integer).
 */
export function createAgentServer(options: AgentServerOptions): AgentServer {
  if (!isObject(options)) throw new TypeError('createAgentServer needs options');
  const host: AgentHost = options.host;
  const app: AgentApp = options.app;
  if (host === undefined || host === null || app === undefined || app === null) throw new TypeError('createAgentServer needs a host and an app');
  const principal = copyPrincipal(options.principal);
  if (principal.kind !== 'agent') throw new TypeError('the principal of an agent server must be an agent');
  const limits: AgentServerLimits = readLimits(options.limits);
  const policy = readPolicy(options.confirmation);
  const files = readFiles(options.files);

  const ref = Object.freeze({ id: app.ref.id, instance: app.ref.instance });
  const auditPrincipal = plainCopy(principal) as unknown as AuditInput['principal'];
  const manifest: AgentManifest = agentManifest(app.linked);
  const surfaceServed = app.report.items.some((i) => i.kind === 'surface' && i.name === 'agent' && i.status === 'satisfied');
  const toolEntries = new Map<string, ToolEntry>();
  const fileTools = new Set(manifest.tools.filter(takesFile).map((t) => t.name));
  for (const t of manifest.tools) {
    const schema = structuredSchema(app, t);
    toolEntries.set(t.name, schema === undefined ? { tool: t } : { tool: t, outputSchema: schema });
  }
  const eventNames = new Set(manifest.events.map((e) => e.name));
  const base = `oad://${enc(ref.id)}/${enc(ref.instance)}`;
  const stateUri = (name: string): string => `${base}/state/${enc(name)}`;
  const fixedUri = (kind: FixedKind): string => `${base}/${kind}`;
  const eventsUri = fixedUri('events');
  let explanation: string | undefined;

  const noAccess: EffectiveAccess = { actions: [], resources: [] };
  const covers = (list: '*' | string[], name: string): boolean => list === '*' || list.includes(name);

  /** What the agent may use now. Computed afresh for every request and signal, never cached. */
  const view = (): View => {
    let access = noAccess;
    try {
      const a = host.grants.effectiveAccess(ref, principal);
      if (isObject(a) && (a.actions === '*' || Array.isArray(a.actions)) && (a.resources === '*' || Array.isArray(a.resources))) access = a;
    } catch {
      access = noAccess;
    }
    const any = access.actions === '*' || access.actions.length > 0 || access.resources === '*' || access.resources.length > 0;
    const full = access.actions === '*' && access.resources === '*';
    const tools = new Map<string, ToolEntry>();
    const resources = new Map<string, Target>();
    const stateUris = new Map<string, string>();
    if (any) {
      // The explanation describes the whole definition, including what the surface hides, so only an agent that may use everything gets it.
      for (const f of FIXED) if (f.kind !== 'explanation' || full) resources.set(fixedUri(f.kind), { kind: f.kind });
      if (surfaceServed) {
        for (const [name, entry] of toolEntries) if (covers(access.actions, name)) tools.set(name, entry);
        for (const r of manifest.resources) {
          if (!covers(access.resources, r.name)) continue;
          const uri = stateUri(r.name);
          resources.set(uri, { kind: 'state', name: r.name, resource: r });
          stateUris.set(r.name, uri);
        }
      }
    }
    const addFile = files?.add !== undefined && [...tools.keys()].some((name) => fileTools.has(name));
    return { access, any, full, tools, resources, stateUris, addFile };
  };

  /** Tells the host of the file references in what the agent receives. */
  const handOver = (value: unknown): void => {
    if (files === undefined) return;
    try {
      scanFileRefs(value, (ref) => {
        try {
          files.given(ref);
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
  const canConfirm = (): boolean => policy.mode === 'ask' || (policy.mode === 'elicit' && canElicit());

  let closed = false;
  let inFlight = 0;
  let refusalsRecorded = 0;
  const subscriptions = new Set<string>();
  const pending = new Set<string>();
  let flushQueued = false;
  const events: RecentEvent[] = [];
  let eventSeq = 0;
  let eventsDropped = 0;

  const fingerprint = (v: View): string => JSON.stringify([[...v.tools.keys()], [...v.resources.keys()], v.addFile]);
  let advertised = fingerprint(initial);

  const notify = (send: () => Promise<void>): void => {
    try {
      send().catch(() => {});
    } catch {
      // A notification that cannot be sent (no transport yet, or closed) is dropped.
    }
  };

  /** Drops subscriptions the agent may no longer read and announces changed lists. */
  const reconcile = (v: View): void => {
    for (const uri of subscriptions) if (!v.resources.has(uri)) subscriptions.delete(uri);
    const f = fingerprint(v);
    if (f === advertised) return;
    advertised = f;
    notify(() => server.sendToolListChanged());
    notify(() => server.sendResourceListChanged());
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
      for (const key of changed) {
        if (typeof key !== 'string' || !key.startsWith('state.')) continue;
        const uri = v.stateUris.get(key.slice(6));
        if (uri !== undefined && subscriptions.has(uri)) queue(uri);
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
      let at = '';
      try {
        at = String(host.clock.now());
      } catch {
        at = '';
      }
      // The payload is not kept: it may carry state the agent cannot read.
      events.push({ seq: ++eventSeq, name, at });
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
        canConfirm()
          ? 'A person must confirm each call before it runs; a call that is not confirmed fails.'
          : 'A person must confirm each call before it runs, and this connection cannot ask for that, so calls fail.',
      );
    }
    return parts.join(' ');
  };

  server.setRequestHandler(ListToolsRequestSchema, (request) =>
    guarded(() => {
      const v = view();
      reconcile(v);
      const tools: Tool[] = [...v.tools.values()].map((e) => ({
        name: e.tool.name,
        description: describeTool(e.tool),
        inputSchema: e.tool.inputSchema as Tool['inputSchema'],
        ...(e.outputSchema !== undefined ? { outputSchema: e.outputSchema as Tool['outputSchema'] } : {}),
      }));
      if (v.addFile) tools.push(addFileTool());
      const p = page(tools, request.params?.cursor);
      return p.nextCursor === undefined ? { tools: p.items } : { tools: p.items, nextCursor: p.nextCursor };
    }),
  );

  const confirmFor = (tool: string, args: Record<string, unknown>, signal: AbortSignal, requestId: string | number): InvokeContext['confirm'] => {
    if (!canConfirm()) return undefined;
    const timeoutMs = Math.min(policy.timeoutMs, MAX_TIMEOUT_MS);
    return async (prompt) => {
      const controller = new AbortController();
      let timer: unknown;
      let onAbort: (() => void) | undefined;
      const refusal = new Promise<boolean>((resolve) => {
        try {
          timer = host.clock.setTimer(() => {
            controller.abort();
            resolve(false);
          }, timeoutMs);
        } catch {
          resolve(false);
        }
        onAbort = () => {
          controller.abort();
          resolve(false);
        };
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      });
      const answer = (async (): Promise<boolean> => {
        try {
          if (policy.mode === 'ask') {
            const request: ConfirmationRequest = {
              agent: plainCopy(principal),
              tool,
              arguments: plainCopy(args),
              action: String(prompt.action),
              description: String(prompt.description),
              input: prompt.input === undefined ? null : plainCopy(prompt.input),
            };
            return (await policy.ask(request, { signal: controller.signal })) === true;
          }
          if (!canElicit()) return false;
          const result = await server.elicitInput(
            {
              mode: 'form',
              message: elicitMessage(tool, args, prompt),
              requestedSchema: {
                type: 'object',
                properties: { confirm: { type: 'boolean', title: 'Allow', description: 'Allow the agent to run this action.' } },
                required: ['confirm'],
              },
            },
            { signal: controller.signal, timeout: timeoutMs, relatedRequestId: requestId },
          );
          return result.action === 'accept' && isObject(result.content) && result.content['confirm'] === true;
        } catch {
          return false;
        }
      })();
      try {
        return await Promise.race([answer, refusal]);
      } finally {
        try {
          host.clock.clearTimer(timer);
        } catch {
          // The timer only ever resolves a refusal that is no longer awaited.
        }
        if (onAbort !== undefined) signal.removeEventListener('abort', onAbort);
      }
    };
  };

  const elicitMessage = (tool: string, args: Record<string, unknown>, prompt: { action: string; description: string }): string => {
    const who = principal.name !== undefined && principal.name !== '' ? `${principal.name} (${principal.id})` : principal.id;
    const lines = [`The agent ${who} asks to run ${String(prompt.action)} in ${appName}.`];
    if (String(prompt.description) !== '') lines.push(String(prompt.description));
    // Only the agent's own arguments are shown: an action run by another one may take input computed from state.
    lines.push(`It called the tool ${tool} with: ${clip(jsonText(args) ?? '{}', 2000)}`);
    lines.push('Allow it?');
    return lines.join('\n\n');
  };

  /** The error message the audit log holds for the result, which the runtime has redacted when the work read sensitive values. */
  const messageOf = (result: Extract<ActionResult, { ok: false }>): string => {
    try {
      const rec = result.record === '' ? undefined : host.audit.get(result.record);
      if (rec !== undefined && !('evicted' in rec) && rec.error !== undefined && rec.error.code === result.error.code) {
        return clip(rec.error.message, limits.maxMessageLength);
      }
    } catch {
      // Fall back to a message that carries nothing from the app.
    }
    return genericMessage(result.error.code);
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
        name: { type: 'string', minLength: 1, maxLength: 255, description: 'The file name, such as receipt.png. A name, not a path.' },
        mediaType: { type: 'string', minLength: 3, maxLength: 255, description: 'The media type, such as image/png or application/pdf.' },
        data: { type: 'string', description: 'The file content in base64.' },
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
    const bytes = strictBase64(data);
    if (bytes === undefined) return refuse('the content is not base64');
    if (bytes.byteLength > maxFileBytes) return refuse(`the file is larger than ${maxFileBytes} bytes`);
    let ref: unknown;
    try {
      ref = await files!.add!({ name, mediaType, bytes });
    } catch (e) {
      return refuse(clip(e instanceof Error ? e.message : 'the file was not taken', limits.maxMessageLength));
    }
    const out = { id: own(ref, 'id'), name: own(ref, 'name'), mediaType: own(ref, 'mediaType'), size: own(ref, 'size'), uri: own(ref, 'uri') };
    if (typeof out.id !== 'string' || typeof out.uri !== 'string' || typeof out.name !== 'string' || typeof out.mediaType !== 'string') return toolError('action.failed', 'The host did not issue a reference for the file.');
    handOver(out);
    return { content: [{ type: 'text', text: JSON.stringify(out) }] };
  };

  server.setRequestHandler(CallToolRequestSchema, (request, extra) =>
    guarded(async () => {
      if (closed) return toolError('action.failed', 'This connection is closed.');
      if (inFlight >= limits.maxConcurrentCalls) {
        return toolError('action.failed', `This connection already has ${limits.maxConcurrentCalls} calls in progress; wait for one to finish.`);
      }
      const name: unknown = request.params.name;
      const v = view();
      if (name === ADD_FILE_TOOL && v.addFile) {
        inFlight++;
        try {
          return await addFile(request.params.arguments);
        } finally {
          inFlight--;
        }
      }
      const entry = typeof name === 'string' && name.length <= limits.maxNameLength ? v.tools.get(name) : undefined;
      if (entry === undefined) {
        // Unknown, internal, excluded from the surface or not covered by the agent's access: one answer for all.
        const error = { code: 'action.forbidden', message: UNKNOWN_TOOL_MESSAGE };
        recordRefusal(typeof name === 'string' ? name : '', error);
        return toolError(error.code, error.message);
      }
      const tool = entry.tool.name;
      const args = copyArguments(request.params.arguments, limits);
      if (!args.ok) {
        const error = { code: 'action.invalidInput', message: `${tool}: ${args.message}` };
        recordRefusal(tool, error);
        return toolError(error.code, error.message);
      }
      inFlight++;
      try {
        const confirm = confirmFor(tool, args.value, extra.signal, extra.requestId);
        const ctx: InvokeContext = { principal, surface: 'agent', ...(confirm !== undefined ? { confirm } : {}) };
        const result = await app.invoke(tool, args.value, ctx);
        if (!result.ok) return toolError(String(result.error.code), messageOf(result));
        const text = jsonText(result.output ?? null);
        if (text === undefined || text.length > limits.maxResultBytes) {
          return toolError('action.failed', 'The action completed and its changes are kept, but its output is larger than this connection returns.');
        }
        handOver(result.output);
        const out: CallToolResult = { content: [{ type: 'text', text }] };
        if (entry.outputSchema !== undefined && isObject(result.output)) out.structuredContent = JSON.parse(text) as Record<string, unknown>;
        return out;
      } catch {
        return toolError('action.failed', 'The action could not be run.');
      } finally {
        inFlight--;
        if (!closed) reconcile(view());
      }
    }),
  );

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

  const textOf = (v: View, target: Target): { text: string; mimeType: string } => {
    switch (target.kind) {
      case 'state': {
        const r = app.read(target.name, { principal });
        if (!isObject(r) || r.ok !== true) throw notFound();
        const text = jsonText(r.value ?? null);
        if (text === undefined) throw notFound();
        if (text.length <= limits.maxResultBytes) handOver(r.value);
        return { text, mimeType: 'application/json' };
      }
      case 'manifest': {
        let held: HeldGrant[] = [];
        try {
          held = host.grants
            .list({ app: { id: ref.id, instance: ref.instance }, valid: true })
            .filter((g) => g.kind === 'capability' || g.kind === 'code')
            .map(heldGrant);
        } catch {
          held = [];
        }
        const visible = {
          ...manifest,
          tools: manifest.tools.filter((t) => v.tools.has(t.name)),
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
      case 'report': {
        // Notes, pointers and details name providers, grants and the definition's structure; only full access sees them.
        if (v.full) return { text: jsonText(app.report) ?? '{}', mimeType: 'application/json' };
        const items = Array.isArray(app.report.items) ? app.report.items : [];
        const brief = { ok: app.report.ok === true, items: items.map((i) => ({ kind: String(i.kind), name: String(i.name), status: String(i.status) })) };
        return { text: JSON.stringify(brief), mimeType: 'application/json' };
      }
      case 'events':
        return { text: JSON.stringify({ events, dropped: eventsDropped }), mimeType: 'application/json' };
      case 'audit': {
        const found = visibleAudit(host.audit, ref, principal, v.full, limits.maxAuditRecords);
        let records = found.records;
        let omitted = found.omitted;
        let text = JSON.stringify({ records, omitted });
        // Keep the newest records that fit.
        while (text.length > limits.maxResultBytes && records.length > 0) {
          const drop = Math.max(1, Math.ceil(records.length / 4));
          records = records.slice(drop);
          omitted += drop;
          text = JSON.stringify({ records, omitted });
        }
        return { text, mimeType: 'application/json' };
      }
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

  const stop = (): void => {
    if (closed) return;
    closed = true;
    subscriptions.clear();
    pending.clear();
    try {
      unsubscribeChanges();
    } catch {
      // The app may already be disposed.
    }
    try {
      unsubscribeEvents();
    } catch {
      // The app may already be disposed.
    }
  };

  // A closed transport ends the adapter; a host that sets its own `onclose` calls `close()` instead.
  server.onclose = () => stop();

  return {
    server,
    refresh: () => {
      if (!closed) reconcile(view());
    },
    close: async () => {
      stop();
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
  timeoutMs: number;
  ask: (request: ConfirmationRequest, ctx: { signal: AbortSignal }) => Promise<boolean>;
}

function readPolicy(p: unknown): Policy {
  const never = async (): Promise<boolean> => false;
  if (p === undefined || p === 'refuse') return { mode: 'refuse', timeoutMs: DEFAULT_CONFIRM_TIMEOUT_MS, ask: never };
  if (p === 'elicit') return { mode: 'elicit', timeoutMs: DEFAULT_CONFIRM_TIMEOUT_MS, ask: never };
  if (!isObject(p)) throw new TypeError('confirmation must be refuse, elicit or a policy object');
  const timeout = own(p, 'timeoutMs');
  if (timeout !== undefined && (typeof timeout !== 'number' || !Number.isSafeInteger(timeout) || timeout < 1)) throw new TypeError('confirmation timeoutMs must be a positive integer');
  const timeoutMs = (timeout as number | undefined) ?? DEFAULT_CONFIRM_TIMEOUT_MS;
  const mode = own(p, 'mode');
  if (mode === 'refuse') return { mode: 'refuse', timeoutMs, ask: never };
  if (mode === 'elicit') return { mode: 'elicit', timeoutMs, ask: never };
  if (mode === 'ask') {
    const ask = own(p, 'ask');
    if (typeof ask !== 'function') throw new TypeError('a confirmation policy of mode ask needs an ask function');
    return { mode: 'ask', timeoutMs, ask: ask as Policy['ask'] };
  }
  throw new TypeError('confirmation mode must be refuse, elicit or ask');
}
