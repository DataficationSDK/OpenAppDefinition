/**
 * The tools over standard input and output, in a process of their own:
 * standard output carries only the protocol, and once the input ends every
 * app that runs is closed, nothing is left listening and the process exits.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { counter, here, tempRoot } from './drafts-fixtures.ts';
import { addressIn, statusAt } from './server-helpers.ts';

test('served over standard input and output, the server answers, runs an app, and when its input ends closes it and lets the process exit', async (t) => {
  const { drafts } = tempRoot(t);
  const child = spawn(process.execPath, [join(here, 'server-stdio-child.ts'), drafts], { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
  // A process that still held a socket, a timer or a worker would not exit, and is ended after a minute.
  const killer = setTimeout(() => child.kill('SIGKILL'), 60_000);
  t.after(() => {
    clearTimeout(killer);
    child.kill('SIGKILL');
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  let buffer = '';
  const lines: string[] = [];
  const waiters: (() => void)[] = [];
  child.stdout.setEncoding('utf8').on('data', (d: string) => {
    buffer += d;
    let i: number;
    while ((i = buffer.indexOf('\n')) >= 0) {
      lines.push(buffer.slice(0, i));
      buffer = buffer.slice(i + 1);
    }
    for (const w of waiters.splice(0)) w();
  });
  const send = (message: unknown): void => void child.stdin.write(`${JSON.stringify(message)}\n`);
  /** Waits for the response with this id, at most 30 seconds. */
  const response = async (id: number): Promise<Record<string, unknown>> => {
    const deadline = Date.now() + 30_000;
    for (;;) {
      for (const line of lines) {
        const m = JSON.parse(line) as Record<string, unknown>;
        if (m['id'] === id) return m;
      }
      if (Date.now() > deadline) throw new Error(`no response ${id}; standard error: ${stderr}`);
      await new Promise<void>((r) => {
        waiters.push(r);
        setTimeout(r, 500);
      });
    }
  };
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'stdio-test', version: '1' } } });
  const init = await response(1);
  assert.equal((init['result'] as { serverInfo: { name: string } }).serverInfo.name, 'oad-author');
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'create_app', arguments: { name: 'counter', definition: counter(), intent: 'Count presses' } } });
  const created = await response(2);
  const text = (created['result'] as { content: { text: string }[] }).content[0]!.text;
  const url = addressIn(text);
  assert.equal(await statusAt(url), 200);
  // Every line of standard output is a message of the protocol.
  for (const line of lines) assert.equal((JSON.parse(line) as { jsonrpc: string }).jsonrpc, '2.0');
  child.stdin.end();
  const code = await exited;
  assert.equal(code, 0, stderr);
  assert.equal(await statusAt(url), 0, 'the app still answers after the server stopped');
  assert.match(stderr, /stopped; every app it ran is closed/);
});
