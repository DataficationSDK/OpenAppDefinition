/** Shared setup for the adapter's tests: a host, small definitions, principals and a connected client. */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  CallToolResultSchema,
  ElicitRequestSchema,
  ResourceListChangedNotificationSchema,
  ResourceUpdatedNotificationSchema,
  ToolListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js';
import type { CallToolResult, ElicitRequest, ElicitResult, JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import { MemoryRegistry } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { Host, ManualClock, MemoryStorage, SeededRandom } from '@openappdefinition/runtime';
import type { IssuedGrant } from '@openappdefinition/grants';
import type { App, ApprovalRequest, Approver, CapabilityProvider, Decision, DelegationSpec, HostConfig, Principal, ProviderInstance } from '@openappdefinition/runtime';
import { createAgentServer } from '../src/index.ts';
import type { AgentApp, AgentServer, AgentServerOptions } from '../src/index.ts';

export const here = dirname(fileURLToPath(import.meta.url));
export const repo = resolve(here, '../../..');

export function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

/** A small part with one exported action and one exported entry. */
export const PIGGY: Record<string, unknown> = {
  oad: '0.2',
  id: 'com.example.piggy',
  version: '1.0.0',
  meta: { name: 'Piggy', description: 'Counts coins.' },
  uses: { catalogs: { core: CORE } },
  state: { coins: { type: 'number', initial: 0, description: 'Coins counted.' } },
  actions: {
    addCoin: {
      description: 'Adds a coin.',
      output: 'number',
      steps: [{ set: 'state.coins', to: '=state.coins + 1' }, { emit: 'coinAdded', with: { coins: '=state.coins' } }, { return: '=state.coins' }],
    },
  },
  exports: { state: ['coins'], actions: ['addCoin'], events: ['coinAdded'] },
};

export const SECRET_PIN = 'pin-7319-secret';
export const SECRET_MEMO = 'private memo text 5512';
/** The initial values the definition gives the sensitive `pin` and the excluded `memo`. */
export const INITIAL_PIN = 'initial-pin-4407';
export const INITIAL_MEMO = 'initial-memo-8823';

/**
 * A savings app with an agent surface. `pin` is sensitive and `memo` is
 * excluded from the surface, so an agent may read neither; `tidy` is
 * internal and `archive` and `setPin` are excluded from the tools.
 */
export function savings(agent: Record<string, unknown> | null = {}): Definition {
  const surfaces: Record<string, unknown> = {};
  if (agent !== null) {
    surfaces['agent'] = {
      instructions: 'Use deposit to add money and total to see the amount saved.',
      tools: { exclude: ['archive', 'setPin', 'setMemo'] },
      resources: { exclude: ['memo'] },
      events: { include: ['deposited'] },
      ...agent,
    };
  }
  return {
    oad: '0.2',
    id: 'com.example.savings',
    version: '1.2.0',
    meta: { name: 'Savings', description: 'Tracks money set aside.' },
    uses: { catalogs: { core: CORE }, definitions: { piggyApp: { id: 'com.example.piggy', version: '^1.0.0' } } },
    types: {
      Summary: {
        type: 'object',
        description: 'Where the savings stand.',
        properties: { saved: { type: 'number' }, remaining: { type: 'number' } },
        required: ['saved', 'remaining'],
      },
    },
    capabilities: { notify: { contract: 'core:notify', description: 'Tells you about deposits.', required: false } },
    grants: { tellMe: { capability: 'notify', scopes: ['notify.self'], reason: 'Tell you about each deposit.', required: false } },
    state: {
      goal: { type: 'number', initial: 100, description: 'The savings target.' },
      saved: { type: 'number', initial: 0, description: 'Money set aside so far.' },
      pin: { type: 'string', initial: INITIAL_PIN, sensitive: true, description: 'A secret code.' },
      memo: { type: 'string', initial: INITIAL_MEMO, description: 'A private note.' },
      remaining: { type: 'number', derive: 'state.goal - state.saved', description: 'What is left to save.' },
      reader: { type: 'string', derive: 'user.id', description: 'Who reads this.' },
      pinCopy: { type: 'string', derive: 'state.pin', description: 'The code again, and so sensitive too.' },
    },
    actions: {
      setGoal: {
        description: 'Sets the savings target.',
        input: { amount: { type: 'number', description: 'The new target.' } },
        allow: 'input.amount > 0',
        steps: [{ set: 'state.goal', to: '=input.amount' }],
      },
      deposit: {
        description: 'Adds money to the savings.',
        input: { amount: { type: 'number', description: 'How much.' } },
        output: 'Summary',
        steps: [
          { set: 'state.saved', to: '=state.saved + input.amount' },
          { emit: 'deposited', with: { amount: '=input.amount' } },
          { emit: 'unlisted', with: { pin: '=state.pin' } },
          { return: { saved: '=state.saved', remaining: '=state.goal - state.saved' } },
        ],
      },
      total: { description: 'The amount saved.', output: 'number', steps: [{ return: '=state.saved' }] },
      reset: { description: 'Clears the savings.', confirm: true, steps: [{ set: 'state.saved', to: 0 }] },
      share: {
        description: 'Shares the code with a helper.',
        confirm: true,
        steps: [{ run: 'reveal', with: { value: '=state.pin' } }],
      },
      reveal: {
        description: 'Reveals the code.',
        internal: true,
        confirm: true,
        input: { value: { type: 'string', description: 'The code.' } },
        steps: [],
      },
      checkPin: {
        description: 'Checks a guess of the code.',
        input: { guess: { type: 'string', description: 'A guess.' } },
        steps: [{ if: 'input.guess != state.pin', then: [{ fail: 'pin.wrong', message: '=`wrong guess, the code is ${state.pin}`' }] }],
      },
      failPlain: { description: 'Always fails.', steps: [{ fail: 'demo.failed', message: 'plain failure' }] },
      tidy: { description: 'Tidies up.', internal: true, steps: [] },
      archive: { description: 'Archives the savings.', steps: [] },
      setPin: { description: 'Sets the code.', input: { value: { type: 'string', description: 'The code.' } }, steps: [{ set: 'state.pin', to: '=input.value' }] },
      setMemo: { description: 'Sets the note.', input: { text: { type: 'string', description: 'The note.' } }, steps: [{ set: 'state.memo', to: '=input.text' }] },
      notifyMemo: { description: 'Sends the note as a notification.', steps: [{ call: 'notify.send', with: { title: 'Note', body: '=state.memo' } }] },
    },
    rules: {
      tellDeposit: {
        description: 'Tells you about each deposit, with the note.',
        when: { changes: 'state.saved' },
        do: [{ call: 'notify.send', with: { title: 'Deposit', body: '=`saved ${state.saved}: ${state.memo}`' } }],
      },
    },
    parts: { piggy: { definition: 'piggyApp' } },
    surfaces,
  } as unknown as Definition;
}

/** Every agent tool of `savings()`, in document order. */
export const SAVINGS_TOOLS = ['setGoal', 'deposit', 'total', 'reset', 'share', 'checkPin', 'failPlain', 'notifyMemo'];
export const SAVINGS_RESOURCES = ['goal', 'saved', 'remaining', 'reader'];

export const alice: Principal = { id: 'alice', kind: 'person', name: 'Alice', roles: [], onBehalfOf: null };
export const bob: Principal = { id: 'bob', kind: 'person', name: 'Bob', roles: [], onBehalfOf: null };
export function agentFor(p: Principal | null, id = 'agent-1'): Principal {
  return { id, kind: 'agent', name: 'Helper', roles: [], onBehalfOf: p };
}

export const approveAll: Approver = {
  async decide(requests: ApprovalRequest[]) {
    const out: Record<string, Decision> = {};
    for (const r of requests) out[[...r.part, r.name].join('.')] = {};
    return out;
  },
};

function addDir(reg: MemoryRegistry, dir: string, suffixes: string[]): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir).sort()) if (suffixes.some((s) => name.endsWith(s))) reg.tryAdd(readJson(join(dir, name)));
}

/** The core catalogs, the example catalogs and definitions, and the test part. */
export function registry(): MemoryRegistry {
  const reg = new MemoryRegistry();
  addDir(reg, join(repo, 'catalogs/core'), ['.oadcatalog.json', '.oaddesign.json']);
  addDir(reg, join(repo, 'examples/catalogs'), ['.oadcatalog.json', '.oaddesign.json']);
  reg.tryAdd(PIGGY);
  return reg;
}

export interface TestHost {
  host: Host;
  clock: ManualClock;
}

/** Every notification the scripted notify provider was asked to send. */
export interface Sent {
  title: unknown;
  body: unknown;
}

export function makeHost(config: Partial<HostConfig> = {}): TestHost & { notifications: Sent[] } {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const notifications: Sent[] = [];
  const notify = new FakeProvider('test.notify', 'org.openappdefinition.core:notify', { send: (i) => (notifications.push({ title: i['title'], body: i['body'] }), `n${notifications.length}`), sendTo: () => 'n0' }, '0.2.0');
  const host = new Host({ registry: registry(), approver: approveAll, random: new SeededRandom(7), storage: new MemoryStorage(), providers: [notify], ...config, clock });
  return { host, clock, notifications };
}

export async function loadOk(host: Host, definition: unknown, principal: Principal = alice, instance?: string): Promise<App> {
  const r = await host.load(definition, { principal, ...(instance !== undefined ? { instance } : {}) });
  if (!r.ok) throw new Error(`load failed: ${r.error.message}\n${JSON.stringify(r.report.items.filter((i) => i.status !== 'satisfied'), null, 1)}`);
  await r.app.open('agent');
  await r.app.settled();
  return r.app;
}

/** The person using `owner` gives the agent part of their access (by default all of it). */
export function delegate(owner: App, agent: Principal, spec?: DelegationSpec): IssuedGrant {
  const r = owner.delegate(agent, spec);
  if (!r.ok || r.grant === undefined) throw new Error(`delegation failed: ${JSON.stringify(r)}`);
  return r.grant;
}

/** The agent's own session on the instance `owner` uses. */
export async function loadAgent(host: Host, owner: App, agent: Principal): Promise<App> {
  return loadOk(host, owner.definition, agent, owner.ref.instance);
}

/** Delegates to the agent and loads its session. */
export async function agentSession(host: Host, owner: App, agent: Principal, spec?: DelegationSpec): Promise<App> {
  delegate(owner, agent, spec);
  return loadAgent(host, owner, agent);
}

/** Lets pending promise callbacks run without involving any timer. */
export async function ticks(n = 20): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r));
}

export interface Session {
  agent: AgentServer;
  client: Client;
  /** Every message the server sent, as JSON text. */
  sent: string[];
  updates: string[];
  listChanges: string[];
  elicitations: ElicitRequest['params'][];
  call(name: string, args?: unknown): Promise<CallToolResult>;
  close(): Promise<void>;
}

export interface ConnectOptions {
  /** Declare form elicitation and answer with this. */
  elicit?: (params: ElicitRequest['params']) => Promise<ElicitResult> | ElicitResult;
}

/** Creates an agent server and connects an SDK client to it over the in-memory transport pair. */
export async function connect(options: AgentServerOptions, connectOptions: ConnectOptions = {}): Promise<Session> {
  const agent = createAgentServer(options);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const sent: string[] = [];
  const send = serverSide.send.bind(serverSide);
  serverSide.send = async (message: JSONRPCMessage, opts?: Parameters<InMemoryTransport['send']>[1]) => {
    sent.push(JSON.stringify(message));
    return send(message, opts);
  };
  const client = new Client({ name: 'test-agent', version: '1.0.0' }, { capabilities: connectOptions.elicit !== undefined ? { elicitation: { form: {} } } : {} });
  const updates: string[] = [];
  const listChanges: string[] = [];
  const elicitations: ElicitRequest['params'][] = [];
  client.setNotificationHandler(ResourceUpdatedNotificationSchema, (n) => {
    updates.push(n.params.uri);
  });
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    listChanges.push('tools');
  });
  client.setNotificationHandler(ResourceListChangedNotificationSchema, () => {
    listChanges.push('resources');
  });
  if (connectOptions.elicit !== undefined) {
    const answer = connectOptions.elicit;
    client.setRequestHandler(ElicitRequestSchema, async (request) => {
      elicitations.push(request.params);
      return answer(request.params);
    });
  }
  await Promise.all([client.connect(clientSide), agent.server.connect(serverSide)]);
  return {
    agent,
    client,
    sent,
    updates,
    listChanges,
    elicitations,
    // The raw request, so the client's own output-schema checks do not hide what the server sent.
    call: async (name, args) => (await client.request({ method: 'tools/call', params: { name, arguments: (args ?? {}) as Record<string, unknown> } }, CallToolResultSchema)) as CallToolResult,
    close: async () => {
      await client.close();
      await agent.close();
    },
  };
}

/** The `{ code, message }` of a tool error result. */
export function errorOf(r: CallToolResult): { code: string; message: string } {
  if (r.isError !== true) throw new Error(`expected a tool error, got ${JSON.stringify(r)}`);
  const first = r.content[0];
  if (first === undefined || first.type !== 'text') throw new Error('a tool error carries text');
  return JSON.parse(first.text) as { code: string; message: string };
}

/** The parsed JSON text of a successful tool result. */
export function outputOf(r: CallToolResult): unknown {
  if (r.isError === true) throw new Error(`expected success, got ${JSON.stringify(r)}`);
  const first = r.content[0];
  if (first === undefined || first.type !== 'text') throw new Error('a tool result carries text');
  return JSON.parse(first.text);
}

/** The text of a resource. */
export async function readText(client: Client, uri: string): Promise<string> {
  const r = await client.readResource({ uri });
  const c = r.contents[0];
  if (c === undefined || !('text' in c)) throw new Error('expected text');
  return c.text as string;
}

/** The code of a JSON-RPC error a promise rejects with. */
export async function rpcError(p: Promise<unknown>): Promise<{ code: number; message: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { code?: unknown; message?: unknown };
    return { code: Number(err.code), message: String(err.message) };
  }
  throw new Error('expected the request to fail');
}

/**
 * An app wrapped so that touching any member an agent adapter must not use
 * is recorded and throws. The adapter catches broadly, so the test asserts
 * on the record, not only on the exception.
 */
export const AGENT_MEMBERS = new Set<PropertyKey>(['ref', 'linked', 'report', 'session', 'ended', 'fullAccess', 'invoke', 'read', 'audit', 'currentReport', 'onEnd', 'subscribe', 'onEvent']);

export function guardedApp(app: App, violations: string[]): AgentApp {
  const fail = (what: string): never => {
    violations.push(what);
    throw new Error(`the adapter used ${what}`);
  };
  return new Proxy(app, {
    get(target, prop) {
      if (!AGENT_MEMBERS.has(prop)) return fail(`get ${String(prop)}`);
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
    set: (_t, prop) => fail(`set ${String(prop)}`),
    has: (_t, prop) => fail(`has ${String(prop)}`),
    ownKeys: () => fail('ownKeys'),
    getOwnPropertyDescriptor: (_t, prop) => fail(`getOwnPropertyDescriptor ${String(prop)}`),
    defineProperty: (_t, prop) => fail(`defineProperty ${String(prop)}`),
    deleteProperty: (_t, prop) => fail(`deleteProperty ${String(prop)}`),
    getPrototypeOf: () => fail('getPrototypeOf'),
    setPrototypeOf: () => fail('setPrototypeOf'),
    isExtensible: () => fail('isExtensible'),
    preventExtensions: () => fail('preventExtensions'),
    apply: () => fail('apply'),
    construct: () => fail('construct'),
  }) as unknown as AgentApp;
}

/** A scripted provider: each operation runs a handler. */
export class FakeProvider implements CapabilityProvider {
  readonly id: string;
  readonly contract: string;
  readonly version: string;
  handlers: Record<string, (input: Record<string, unknown>) => unknown>;

  constructor(id: string, contract: string, handlers: Record<string, (input: Record<string, unknown>) => unknown>, version: string) {
    this.id = id;
    this.contract = contract;
    this.version = version;
    this.handlers = handlers;
  }

  connect(): ProviderInstance {
    return {
      call: async (op, input) => {
        const h = this.handlers[op];
        if (h === undefined) throw new Error(`no handler for ${op}`);
        return h(input as Record<string, unknown>);
      },
      subscribe: () => () => {},
    };
  }
}

/** Strings and numbers of length 4 or more inside a value. */
export function needles(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof value === 'string' && value.length >= 4) out.add(value);
  else if (typeof value === 'number' && String(value).length >= 4) out.add(String(value));
  else if (Array.isArray(value)) for (const v of value) needles(v, out);
  else if (value !== null && typeof value === 'object') for (const v of Object.values(value)) needles(v, out);
  return out;
}
