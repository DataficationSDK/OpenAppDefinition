/**
 * The tools over standard input and output, in a process of their own:
 * standard output carries only the protocol, a message too long to read is
 * answered with an error while the server goes on, and once the input ends
 * every app that runs is closed, nothing is left listening and the process
 * exits.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { MAX_MESSAGE_BYTES } from '../src/serve.ts';
import { INSTRUCTIONS } from '../src/server-text.ts';
import { LineBound, idInHead } from '../src/server-lines.ts';
import type { LongLine } from '../src/server-lines.ts';
import { counter, here, tempRoot } from './drafts-fixtures.ts';
import { addressIn, statusAt } from './server-helpers.ts';

interface Child {
  send(message: unknown): void;
  /** Writes text as it is, for a line that is not one message. */
  write(text: string): void;
  /** Waits for the response with this id, at most 30 seconds. */
  response(id: number | null, nth?: number): Promise<Record<string, unknown>>;
  lines: string[];
  exited: Promise<number | null>;
  stderr(): string;
  end(): void;
}

/** The server in a child process, over real pipes, initialized. */
async function served(t: { after(fn: () => void): void }): Promise<Child> {
  const { drafts } = tempRoot(t);
  const child = spawn(process.execPath, [join(here, 'server-stdio-child.ts'), drafts], { stdio: ['pipe', 'pipe', 'pipe'], env: process.env });
  // A process that still held a socket, a timer or a worker would not exit, and is ended after a minute.
  const killer = setTimeout(() => child.kill('SIGKILL'), 600_000);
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
  child.stdin.on('error', () => {});
  const c: Child = {
    send: (message) => void child.stdin.write(`${JSON.stringify(message)}\n`),
    write: (text) => void child.stdin.write(text),
    response: async (id, nth = 1) => {
      const deadline = Date.now() + 30_000;
      for (;;) {
        const found = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((m) => m['id'] === id && ('result' in m || 'error' in m));
        if (found.length >= nth) return found[nth - 1]!;
        if (Date.now() > deadline) throw new Error(`no response ${id}; standard error: ${stderr}`);
        await new Promise<void>((r) => {
          waiters.push(r);
          setTimeout(r, 500);
        });
      }
    },
    lines,
    exited,
    stderr: () => stderr,
    end: () => child.stdin.end(),
  };
  c.send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'stdio-test', version: '1' } } });
  const init = await c.response(1);
  assert.equal((init['result'] as { serverInfo: { name: string } }).serverInfo.name, 'oad-author');
  c.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  return c;
}

function textOf(m: Record<string, unknown>): string {
  return (m['result'] as { content: { text: string }[] }).content[0]!.text;
}

test('served over standard input and output, the server answers, runs an app, and when its input ends closes it and lets the process exit', async (t) => {
  const c = await served(t);
  // The instructions over standard input and output are those of every other client, the sentence to list the apps first among them.
  const instructions = ((await c.response(1))['result'] as { instructions: string }).instructions;
  assert.equal(instructions, INSTRUCTIONS);
  assert.match(instructions, /Before you write a new app, call list_apps: a name already in use is refused/);
  c.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'create_app', arguments: { name: 'counter', definition: counter(), intent: 'Count presses' } } });
  const url = addressIn(textOf(await c.response(2)));
  assert.equal(await statusAt(url), 200);
  // Every line of standard output is a message of the protocol.
  for (const line of c.lines) assert.equal((JSON.parse(line) as { jsonrpc: string }).jsonrpc, '2.0');
  c.end();
  const code = await c.exited;
  assert.equal(code, 0, c.stderr());
  assert.equal(await statusAt(url), 0, 'the app still answers after the server stopped');
  assert.match(c.stderr(), /stopped; every app it ran is closed/);
});

test('a message longer than the server reads is answered with an error, and the server and the apps it runs go on', async (t) => {
  const c = await served(t);
  c.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'create_app', arguments: { name: 'counter', definition: counter(), intent: 'Count presses' } } });
  const url = addressIn(textOf(await c.response(2)));
  assert.equal(await statusAt(url), 200);

  // 8 MiB in one definition: the line passes the bound of 7 MiB.
  c.send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'create_app', arguments: { name: 'big', definition: { ...counter(), pad: 'x'.repeat(8 * 1024 * 1024) }, intent: 'x' } } });
  const big = await c.response(3);
  const error = big['error'] as { code: number; message: string };
  assert.equal(error.code, -32600);
  assert.match(error.message, /^The message is 8\.1 MB, more than the 7 MB this server reads, so it was not read and nothing was done\. A definition is at most 2\.5 MB and a sample at most 1 MB as JSON; make the change in smaller steps with change_app\.$/);

  // The next call is answered, and the app that ran still answers at its address.
  c.send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_apps', arguments: {} } });
  assert.match(textOf(await c.response(4)), /^counter: "Counter", version 1\.0\.0, running$/);
  assert.equal(await statusAt(url), 200);

  // A long line whose head gives no id is answered with a null id; a line of the bound itself is read.
  c.write(`${'y'.repeat(MAX_MESSAGE_BYTES + 1)}\n`);
  assert.match(((await c.response(null))['error'] as { message: string }).message, /^The message is 7\.1 MB, more than the 7 MB this server reads/);
  const exact = JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'list_apps', arguments: {} } });
  c.write(`${exact}${' '.repeat(MAX_MESSAGE_BYTES - exact.length)}\n`);
  assert.match(textOf(await c.response(5)), /^counter: /);
  assert.equal(await statusAt(url), 200);
  assert.doesNotMatch(c.stderr(), /stopped/);
  c.end();
  assert.equal(await c.exited, 0, c.stderr());
});

test('the id of a message too long to read is found in its head, at the top level only', () => {
  assert.equal(idInHead('{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"x":"'), 7);
  assert.equal(idInHead(' { "id" : "a-1" , "method": "x"'), 'a-1');
  assert.equal(idInHead('{"method":"x","params":{"id":9,"name":"'), null);
  assert.equal(idInHead('{"params":{"arguments":{"pad":"xxxxxxxx'), null);
  assert.equal(idInHead('{"jsonrpc":"2.0","method":"x","params":{},"id":12}'), 12);
  assert.equal(idInHead('{"id":null,"method":"x"'), null);
  assert.equal(idInHead('{"id":"a\\"b","x":1'), null);
  assert.equal(idInHead('[{"id":3}'), null);
  assert.equal(idInHead('yyyyyy'), null);
});

test('a head whose top-level object names id twice gives no id, as a parser of the whole message would take the last', () => {
  assert.equal(idInHead('{"jsonrpc":"2.0","id":1,"id":2,"method":"tools/call"}'), null);
  assert.equal(idInHead('{"jsonrpc":"2.0","id":"a","id":"b","method":"x"}'), null);
  assert.equal(idInHead('{"id":1,"method":"x","id":"b","params":{"x":"'), null);
  // A member name written with escapes is the same name.
  assert.equal(idInHead('{"id":1,"\\u0069d":2,"method":"x"}'), null);
  assert.equal(idInHead('{"\\u0069d":5,"method":"x"}'), 5);
  // An id inside a value below the top level is not a second one.
  assert.equal(idInHead('{"id":4,"params":{"id":5},"method":"x"}'), 4);
  assert.equal(idInHead('{"id":4,"params":{"arguments":{"id":"'), 4);
});

test('a line of exactly the bound is taken with a carriage return before its newline as without one, and one byte more is not', async () => {
  const run = (chunks: string[]): Promise<{ out: string[]; refused: LongLine[] }> =>
    new Promise((resolve) => {
      const out: string[] = [];
      const refused: LongLine[] = [];
      const lines = new LineBound(10, (l) => refused.push(l));
      lines.on('data', (c: Buffer) => out.push(c.toString('utf8')));
      lines.on('end', () => resolve({ out, refused }));
      for (const c of chunks) lines.write(c);
      lines.end();
    });
  assert.deepEqual(await run(['0123456789\n']), { out: ['0123456789\n'], refused: [] });
  assert.deepEqual(await run(['0123456789\r\n']), { out: ['0123456789\r\n'], refused: [] });
  assert.deepEqual(await run(['0123456789', '\r', '\n']), { out: ['0123456789\r\n'], refused: [] });
  assert.deepEqual(await run(['{"id":4,"ab\n']), { out: [], refused: [{ bytes: 11, id: 4 }] });
  assert.deepEqual(await run(['{"id":5,"a\r\r\n']), { out: [], refused: [{ bytes: 12, id: 5 }] });
  assert.deepEqual(await run(['{"id":6,"ab']), { out: [], refused: [{ bytes: 11, id: 6 }] });
});

test('an id that is a whole number too large to keep exactly is answered as null, not rounded', () => {
  assert.equal(idInHead('{"id":9007199254740991,"method":"x"'), 9007199254740991);
  assert.equal(idInHead('{"id":9007199254740993,"method":"x"'), null);
  assert.equal(idInHead('{"id":-9007199254740993,"method":"x"'), null);
  assert.equal(idInHead('{"id":1234567890123456789,"method":"x"'), null);
});

test('an id that is an integer too large to keep exactly gives no id, however it is written', () => {
  for (const id of ['9007199254740993.0', '9007199254740993e0', '-9007199254740993.00', '9007199254740.993e3', '1e300', '-1E17']) {
    assert.equal(idInHead(`{"jsonrpc":"2.0","id":${id},"method":"tools/call"`), null, id);
  }
  assert.equal(idInHead('{"id":9007199254740991.0,"method":"x"'), 9007199254740991);
  assert.equal(idInHead('{"id":12e0,"method":"x"'), 12);
  assert.equal(idInHead('{"id":1.5,"method":"x"'), 1.5);
});
