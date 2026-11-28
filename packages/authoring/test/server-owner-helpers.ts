/**
 * Shared setup for the tests of who runs a draft and of the road to it: a
 * server of the tools in a process of its own over real pipes, and, in the
 * test's own process, the drafts store, its runs and a road on the same
 * drafts folder, as a second process would have them.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { rmSync, rmdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { request } from 'node:http';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { createAppRoad } from '../src/app-road.ts';
import type { AppRoad, ViewAnswer, RoadRefusal } from '../src/app-road.ts';
import { openDrafts } from '../src/drafts.ts';
import type { Drafts } from '../src/drafts.ts';
import { DraftRuns } from '../src/server-runs.ts';
import { AGENT, here } from './drafts-fixtures.ts';

export interface ServerProcess {
  child: ChildProcess;
  pid: number;
  /** Calls a tool and gives its text and whether it is an error; waits at most 90 seconds. */
  call(tool: string, args?: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
  /** Ends its input: the clean end a chat product gives. */
  end(): void;
  kill(): void;
  exited: Promise<number | null>;
  stderr(): string;
}

/**
 * Removes a drafts folder, and the folder it is in when nothing else is left
 * there: what a process wrote after the test removed its own folder, which
 * the test removes before the processes and apps it started have ended.
 */
function removeWritten(drafts: string): void {
  rmSync(drafts, { recursive: true, force: true });
  try {
    rmdirSync(dirname(drafts));
  } catch {
    // Not empty, or already gone: the test's own folder is the test's to remove.
  }
}

/**
 * A server of the tools in a child process on `drafts`, initialized. It is killed when the test ends, whatever happened,
 * and once it has exited, whatever it wrote after the test removed its folder is removed too.
 * With `gapMs`, each start in place it makes is held that long between the version before and the next.
 */
export async function serverProcess(t: { after(fn: () => void | Promise<void>): void }, drafts: string, options: { gapMs?: number } = {}): Promise<ServerProcess> {
  const child = spawn(process.execPath, [join(here, 'server-owner-child.ts'), drafts, ...(options.gapMs === undefined ? [] : [String(options.gapMs)])], { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
  // Only a safety net for a test that never ends: the test's own end kills it first.
  const killer = setTimeout(() => child.kill('SIGKILL'), 600_000);
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  t.after(async () => {
    clearTimeout(killer);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await exited;
    }
    removeWritten(drafts);
  });
  let stderr = '';
  child.stderr!.setEncoding('utf8').on('data', (d: string) => (stderr += d));
  let buffer = '';
  const waiting = new Map<number, (m: Record<string, unknown>) => void>();
  child.stdout!.setEncoding('utf8').on('data', (d: string) => {
    buffer += d;
    let i: number;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const m = JSON.parse(buffer.slice(0, i)) as Record<string, unknown>;
      buffer = buffer.slice(i + 1);
      if (typeof m['id'] === 'number') waiting.get(m['id'])?.(m);
    }
  });
  child.stdin!.on('error', () => {});
  let n = 1;
  const send = (method: string, params: unknown): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const id = n++;
      const timer = setTimeout(() => reject(new Error(`no answer to ${method} in time; standard error: ${stderr.slice(-2000)}`)), 90_000);
      waiting.set(id, (m) => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(m);
      });
      child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  await send('initialize', { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'owner-test', version: '1' } });
  child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  return {
    child,
    pid: child.pid!,
    call: async (tool, args = {}) => {
      const m = await send('tools/call', { name: tool, arguments: args });
      const r = m['result'] as { content: { text: string }[]; isError?: boolean };
      return { text: r.content.map((c) => c.text).join('\n'), isError: r.isError === true };
    },
    end: () => child.stdin!.end(),
    kill: () => child.kill('SIGKILL'),
    exited,
    stderr: () => stderr,
  };
}

export interface Here {
  drafts: Drafts;
  runs: DraftRuns;
  road: AppRoad;
}

/** The drafts store, its runs and a road in this process on `folder`; closed when the test ends. */
export async function inThisProcess(t: { after(fn: () => void | Promise<void>): void }, folder: string, options: { maxRunning?: number; callWaitMs?: number } = {}): Promise<Here> {
  const drafts = await openDrafts({ folder });
  const runs = new DraftRuns({ drafts, host: { timeouts: { closeMs: 2000, approvalMs: 60_000 }, writeBeforeResult: true }, ...(options.maxRunning === undefined ? {} : { maxRunning: options.maxRunning }) });
  const road = createAppRoad({ runs, drafts, ...(options.callWaitMs === undefined ? {} : { callWaitMs: options.callWaitMs }) });
  t.after(async () => {
    await road.close();
    await runs.closeAll();
    removeWritten(folder);
  });
  return { drafts, runs, road };
}

/** Creates a draft without starting it. */
export async function createDraft(drafts: Drafts, name: string, definition: Record<string, unknown>): Promise<void> {
  const r = await drafts.createDraft({ name, definition, intent: 'Test', by: AGENT });
  if (!r.ok) throw new Error(r.message);
}

/** Every node of a tree: an object with a string `key`, a `control` and `props`. */
export function nodesOf(tree: unknown): Record<string, any>[] {
  const out: Record<string, any>[] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) for (const x of v) walk(x);
    else if (v !== null && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      if (typeof o['key'] === 'string' && 'control' in o && 'props' in o) out.push(o as Record<string, any>);
      for (const k of Object.keys(o)) if (k !== 'props') walk(o[k]);
    }
  };
  walk(tree);
  return out;
}

/** The text of every text node of a tree, joined. */
export function textsOf(tree: unknown): string {
  return nodesOf(tree)
    .filter((n) => String(n['control']).endsWith(':text'))
    .map((n) => String(n['props']?.['value'] ?? ''))
    .join(' | ');
}

/** The message that presses the button labelled `label` in `tree`. */
export function press(tree: unknown, label: string, id: number): string {
  const node = nodesOf(tree).find((n) => String(n['control']).endsWith(':button') && n['props']?.['label'] === label);
  if (node === undefined) throw new Error(`no button "${label}" in ${JSON.stringify(tree).slice(0, 400)}`);
  return JSON.stringify({ v: 2, type: 'event', id, key: node['key'], name: 'press' });
}

export const HELLO = JSON.stringify({ v: 2, type: 'hello' });

export function running(a: ViewAnswer | RoadRefusal): Extract<ViewAnswer, { state: 'running' }> {
  if (!a.ok) throw new Error(`refused: ${a.code}: ${a.message}`);
  if (a.state !== 'running') throw new Error('asleep');
  return a;
}

/** Waits until `ready` resolves true, checking every 50 ms, at most `ms`. */
export async function eventually(ready: () => Promise<boolean> | boolean, what: string, ms = 60_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await ready())) {
    if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * A browser page's link to an address, as the host's page makes it: its
 * event stream, the newest tree, and its own messages. For a test that
 * plays a second window beside the chat.
 */
export interface PageLink {
  tree(): unknown;
  revision(): number;
  post(message: Record<string, unknown>): Promise<number>;
  close(): void;
}

export async function browserLink(address: string): Promise<PageLink> {
  let connection = '';
  let tree: unknown;
  let revision = -1;
  let buf = '';
  const req = request(`${address}events`, { agent: false, headers: { accept: 'text/event-stream' } });
  const connected = new Promise<void>((resolve, reject) => {
    req.on('response', (res) => {
      if (res.statusCode !== 200) return reject(new Error(`events answered ${res.statusCode}`));
      res.setEncoding('utf8');
      res.on('data', (d: string) => {
        buf += d;
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (data === undefined) continue;
          if (event === 'connection') {
            connection = (JSON.parse(data) as { id: string }).id;
            resolve();
          } else if (event === 'view' && data.startsWith('{"v":2,"type":"tree"')) {
            const m = JSON.parse(data) as { tree: { revision: number } };
            tree = m.tree;
            revision = m.tree.revision;
          }
        }
      });
    });
    req.on('error', reject);
  });
  req.end();
  await connected;
  return {
    tree: () => tree,
    revision: () => revision,
    post: (message) =>
      new Promise((resolve, reject) => {
        const body = JSON.stringify({ v: 2, ...message });
        const r = request(`${address}view/${encodeURIComponent(connection)}`, { method: 'POST', agent: false, headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)) } }, (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        });
        r.on('error', reject);
        r.end(body);
      }),
    close: () => req.destroy(),
  };
}
