/** Shared setup for the tool server's tests: a server over a drafts folder of the test's own, and a client joined to it in memory. */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { request } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createAuthoringServer } from '../src/server.ts';
import type { AuthoringServer, AuthoringServerOptions } from '../src/server.ts';
import { tempRoot } from './drafts-fixtures.ts';

export interface Connected {
  root: string;
  folder: string;
  served: AuthoringServer;
  client: Client;
  /** Calls a tool and gives its text and whether it is an error. */
  call(tool: string, args?: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
}

export async function connected(t: { after(fn: () => void | Promise<void>): void }, options: Partial<AuthoringServerOptions> = {}, clientName = 'test-client'): Promise<Connected> {
  const { root, drafts } = tempRoot(t);
  const served = await createAuthoringServer({ drafts, host: { timeouts: { approvalMs: 20_000, closeMs: 2000 } }, ...options });
  const client = new Client({ name: clientName, version: '1.0.0' });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(clientSide), served.server.connect(serverSide)]);
  t.after(async () => {
    await client.close().catch(() => {});
    await served.close();
  });
  return {
    root,
    folder: served.drafts.folder,
    served,
    client,
    call: async (tool, args = {}) => {
      const r = (await client.callTool({ name: tool, arguments: args })) as { content: { type: string; text: string }[]; isError?: boolean };
      return { text: r.content.map((c) => c.text).join('\n'), isError: r.isError === true };
    },
  };
}

/** The address a result gives for the person. */
export function addressIn(text: string): string {
  const m = /(http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]+\/)/.exec(text);
  if (m === null) throw new Error(`no address in: ${text.slice(0, 400)}`);
  return m[1]!;
}

/** The status of a GET of `url`, or 0 when nothing answers there. */
export function statusAt(url: string): Promise<number> {
  return new Promise((resolve) => {
    const req = request(url, { agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', () => resolve(0));
    req.end();
  });
}

const PROMISE_FNS = ['open', 'readFile', 'lstat', 'stat', 'realpath', 'opendir', 'readdir', 'access', 'mkdir', 'rename', 'writeFile', 'unlink', 'rm', 'copyFile', 'cp'] as const;
const SYNC_FNS = ['openSync', 'readFileSync', 'lstatSync', 'statSync', 'realpathSync', 'opendirSync', 'readdirSync', 'accessSync', 'existsSync', 'mkdirSync', 'renameSync', 'writeFileSync'] as const;

/**
 * Records the path given to every file system call of this thread, the
 * module's named exports included, until `restore`. The look runs in a
 * thread of its own and is held to the drafts folder by `within`, which its
 * own tests prove.
 */
export function spyOnFiles(): { paths: string[]; restore(): void } {
  const paths: string[] = [];
  const saved: [Record<string, unknown>, string, unknown][] = [];
  const wrap = (target: Record<string, unknown>, name: string): void => {
    const original = target[name];
    if (typeof original !== 'function') return;
    saved.push([target, name, original]);
    const wrapped = function (this: unknown, ...args: unknown[]): unknown {
      for (const a of args.slice(0, 2)) {
        if (typeof a === 'string') paths.push(a);
        else if (a instanceof URL) paths.push(a.pathname);
      }
      return (original as (...x: unknown[]) => unknown).apply(this, args);
    };
    Object.assign(wrapped, original);
    target[name] = wrapped;
  };
  for (const name of PROMISE_FNS) wrap(fsp as unknown as Record<string, unknown>, name);
  for (const name of SYNC_FNS) wrap(fs as unknown as Record<string, unknown>, name);
  syncBuiltinESMExports();
  return {
    paths,
    restore: () => {
      for (const [target, name, original] of saved) target[name] = original;
      syncBuiltinESMExports();
    },
  };
}

/** A counter app with a name of its own, for tests that make several. */
export function named(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    oad: '0.2',
    id: `com.example.${id}`,
    version: '1.0.0',
    meta: { name: id, description: 'Counts presses.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    state: { count: { type: 'integer', initial: 0, description: 'Presses so far.' } },
    actions: { add: { description: 'Count one more.', steps: [{ set: 'state.count', to: '=state.count + 1' }] } },
    surfaces: { visual: { start: 'home', views: { home: { title: id, body: { control: 'core:stack', children: [{ control: 'core:text', props: { value: '=`Count ${state.count}`' } }, { control: 'core:button', props: { label: 'Add one' }, on: { press: { run: 'add' } } }] } } } } },
    ...extra,
  };
}

/** What a client declares to say it draws the app's screen under tool calls. */
export const DRAWS_SCREENS = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } };

/**
 * As `connected`, with a client that declares `capabilities`, such as
 * `DRAWS_SCREENS`. `sent` holds every message the server sent, as the JSON
 * it was sent as.
 */
export async function connectedWith(t: { after(fn: () => void | Promise<void>): void }, capabilities: Record<string, unknown>, options: Partial<AuthoringServerOptions> = {}, clientName = 'test-client'): Promise<Connected & { sent: string[] }> {
  const { root, drafts } = tempRoot(t);
  const served = await createAuthoringServer({ drafts, host: { timeouts: { approvalMs: 20_000, closeMs: 2000 } }, ...options });
  const client = new Client({ name: clientName, version: '1.0.0' }, { capabilities });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const sent: string[] = [];
  const send = serverSide.send.bind(serverSide);
  serverSide.send = (message, sendOptions) => {
    sent.push(JSON.stringify(message));
    return send(message, sendOptions);
  };
  await Promise.all([client.connect(clientSide), served.server.connect(serverSide)]);
  t.after(async () => {
    await client.close().catch(() => {});
    await served.close();
  });
  return {
    root,
    folder: served.drafts.folder,
    served,
    client,
    sent,
    call: async (tool, args = {}) => {
      const r = (await client.callTool({ name: tool, arguments: args })) as { content: { type: string; text: string }[]; isError?: boolean };
      return { text: r.content.map((c) => c.text).join('\n'), isError: r.isError === true };
    },
  };
}
