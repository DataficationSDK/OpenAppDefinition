/**
 * A real process of `oad author`, started as a chat product starts it from
 * its configuration (`node packages/cli/bin/oad.js author --drafts <folder>`),
 * and spoken to over its standard input and output only, as a client that
 * draws pages under tool calls. Every process started here is ended when
 * `endAll` runs, and when the test process exits.
 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The command line of the tools, as a chat product's configuration names it: the launcher people are told to configure. */
export const CLI = fileURLToPath(new URL('../../cli/bin/oad.js', import.meta.url));

/** What a client that draws pages under tool calls declares. */
export const DRAWS_PAGES = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } };

export type ToolResult = { content: { type: string; text: string }[]; isError?: boolean; structuredContent?: Record<string, unknown>; _meta?: Record<string, unknown> };

export interface ListedTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  _meta?: { ui?: { resourceUri?: string; visibility?: string[] } } & Record<string, unknown>;
}

export interface Answer {
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

export interface Served {
  /** A short name for what this process does in the test, such as M or U. */
  readonly name: string;
  readonly pid: number;
  /** Sends a request and gives the whole answer, result or error. */
  request(method: string, params: unknown, limitMs?: number): Promise<Answer>;
  call(tool: string, args?: Record<string, unknown>): Promise<ToolResult>;
  list(): Promise<ListedTool[]>;
  /** Every line the process wrote to its standard error. */
  stderr(): string;
  /** Ends the process as a quit does: its input ends. Gives its exit code. */
  end(): Promise<number | null>;
  /** Whether it has exited. */
  exited(): boolean;
}

const alive = new Set<ChildProcess>();
process.on('exit', () => {
  for (const c of alive) c.kill('SIGKILL');
});

/**
 * Ends every process started here that is still running, and removes the home folder they were given. A test removes
 * its drafts folder before this runs, so what a process wrote there before it ended is removed here too, with the
 * folder around it when nothing else is left in it.
 */
export async function endAll(): Promise<void> {
  const waits: Promise<void>[] = [];
  for (const c of alive) {
    waits.push(new Promise<void>((r) => (c.exitCode !== null || c.signalCode !== null ? r() : c.once('exit', () => r()))));
    c.kill('SIGKILL');
  }
  await Promise.all(waits);
  alive.clear();
  if (home !== undefined) rmSync(home, { recursive: true, force: true });
  home = undefined;
  for (const drafts of folders) {
    rmSync(drafts, { recursive: true, force: true });
    try {
      rmdirSync(dirname(drafts));
    } catch {
      // Not empty, or already gone: the test's own folder is the test's to remove.
    }
  }
  folders.clear();
}

let home: string | undefined;
/** The drafts folders the processes started here were given. */
const folders = new Set<string>();

/** Starts the tools on `drafts` and initializes them as a client that draws pages. */
export async function startServer(name: string, drafts: string): Promise<Served> {
  // The process is given a home folder of its own inside the temporary folder: nothing of the person's home is read or written.
  home ??= mkdtempSync(join(tmpdir(), 'oad-real-chat-home-'));
  folders.add(drafts);
  const child = spawn(process.execPath, [CLI, 'author', '--drafts', drafts], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, HOME: home } });
  alive.add(child);
  let stderr = '';
  let done = false;
  child.stderr!.setEncoding('utf8').on('data', (d: string) => (stderr += d));
  let buffer = '';
  const waiting = new Map<number, (m: Answer) => void>();
  const exited = new Promise<number | null>((resolve) =>
    child.on('exit', (code) => {
      done = true;
      alive.delete(child);
      // A request the process never answered gets no answer now, as a chat product sees it.
      for (const answer of [...waiting.values()]) answer({ error: { code: -32000, message: `${name} ended before it answered` } });
      resolve(code);
    }),
  );
  child.stdout!.setEncoding('utf8').on('data', (d: string) => {
    buffer += d;
    let i: number;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      if (line.trim() === '') continue;
      const m = JSON.parse(line) as Record<string, unknown>;
      if (typeof m['id'] === 'number' && m['method'] === undefined) waiting.get(m['id'])?.(m as Answer);
    }
  });
  child.stdin!.on('error', () => {});
  let n = 1;
  const request = (method: string, params: unknown, limitMs = 60_000): Promise<Answer> =>
    new Promise((resolve, reject) => {
      if (done) {
        reject(new Error(`${name} has exited; standard error: ${stderr.slice(-1500)}`));
        return;
      }
      const id = n++;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`${name} gave no answer to ${method} within ${limitMs} ms; standard error: ${stderr.slice(-1500)}`));
      }, limitMs);
      waiting.set(id, (m) => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve(m);
      });
      child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: DRAWS_PAGES, clientInfo: { name: 'chat-product', version: '1.0.0' } });
  if (init.error !== undefined) throw new Error(`${name} refused to start: ${init.error.message}`);
  child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  return {
    name,
    pid: child.pid!,
    request,
    async call(tool, args = {}) {
      const a = await request('tools/call', { name: tool, arguments: args });
      if (a.error !== undefined) throw new Error(`${name}: ${tool} was answered with an error: ${a.error.message}`);
      return a.result as ToolResult;
    },
    async list() {
      const a = await request('tools/list', {});
      if (a.error !== undefined) throw new Error(`${name}: tools/list: ${a.error.message}`);
      return (a.result as { tools: ListedTool[] }).tools;
    },
    stderr: () => stderr,
    end() {
      child.stdin!.end();
      return exited;
    },
    exited: () => done,
  };
}

export function textOf(r: ToolResult): string {
  return r.content.map((c) => c.text).join('\n');
}
