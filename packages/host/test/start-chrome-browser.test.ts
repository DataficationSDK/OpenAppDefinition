/**
 * The shared start in a real browser, over a pipe and over a port: a page
 * in the first tab saves a file, then a page in a tab opened later does,
 * and each file is found in the run's own download folder under the name
 * the page gave it, with nothing in the profile's own download folder.
 * Runs only when OAD_CHROME holds the path of a Chrome binary.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { savedFile, startChrome } from './start-chrome.ts';
import { CHROME, SKIP, until } from './chrome.ts';

type Send = (method: string, params?: Record<string, unknown>, sessionId?: string) => Promise<Record<string, unknown>>;

/** Commands over the pipe of a browser started with `pipe`. */
function overPipe(chrome: ChildProcess): Send {
  const input = chrome.stdio[3] as Writable;
  const output = chrome.stdio[4] as Readable;
  const waiting = new Map<number, { resolve(v: Record<string, unknown>): void; reject(e: Error): void }>();
  let next = 1;
  let buffer = '';
  output.setEncoding('utf8');
  output.on('data', (chunk: string) => {
    buffer += chunk;
    let i: number;
    while ((i = buffer.indexOf('\0')) >= 0) {
      const m = JSON.parse(buffer.slice(0, i)) as { id?: number; result?: Record<string, unknown>; error?: { message: string } };
      buffer = buffer.slice(i + 1);
      if (m.id === undefined) continue;
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error !== undefined) w?.reject(new Error(m.error.message));
      else w?.resolve(m.result ?? {});
    }
  });
  return (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = next++;
      waiting.set(id, { resolve, reject });
      input.write(`${JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) })}\0`);
    });
}

/** Commands over a connection of the test's own to the browser started with `port`. */
async function overPort(address: string): Promise<{ send: Send; close(): void }> {
  const ws = new WebSocket(address);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error('could not reach Chrome'));
  });
  const waiting = new Map<number, { resolve(v: Record<string, unknown>): void; reject(e: Error): void }>();
  let next = 1;
  ws.onmessage = (event) => {
    const m = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown>; error?: { message: string } };
    if (m.id === undefined) return;
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error !== undefined) w?.reject(new Error(m.error.message));
    else w?.resolve(m.result ?? {});
  };
  return {
    send: (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const id = next++;
        waiting.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
      }),
    close: () => ws.close(),
  };
}

/** A page whose button saves a small file under the name in its address. */
async function site(): Promise<{ url: string; close(): Promise<void> }> {
  const server = createServer((req, res) => {
    const name = new URL(req.url ?? '/', 'http://local').searchParams.get('name') ?? 'file.txt';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Save</title></head><body><button id="save" style="width:200px;height:60px">Save</button><script>
document.getElementById('save').addEventListener('click', () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([${JSON.stringify('saved by ')} + ${JSON.stringify(name)}], { type: 'application/json' })); a.download = ${JSON.stringify(name)}; document.body.append(a); a.click(); a.remove(); });
</script></body></html>`);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => new Promise((r) => {
      server.closeAllConnections();
      server.close(() => r());
    }) };
}

/** Opens a new tab at the page, presses its button as a person does, and returns once the page is there. */
async function pressSaveInNewTab(send: Send, url: string, name: string): Promise<void> {
  const { targetId } = (await send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
  const { sessionId } = (await send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
  await send('Page.enable', {}, sessionId);
  await send('Page.navigate', { url: `${url}?name=${encodeURIComponent(name)}` }, sessionId);
  await until('the page', async () => ((await send('Runtime.evaluate', { expression: '!!document.getElementById("save")', returnByValue: true }, sessionId)) as { result: { value?: boolean } }).result.value === true || null);
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: 100, y: 30, button: 'left', clickCount: 1 }, sessionId);
}

async function ended(chrome: ChildProcess, ask: () => unknown): Promise<void> {
  if (chrome.exitCode !== null || chrome.signalCode !== null) return;
  const gone = new Promise<void>((r) => chrome.once('exit', () => r()));
  void Promise.resolve().then(ask).catch(() => undefined);
  const timer = setTimeout(() => chrome.kill('SIGKILL'), 10_000);
  await gone;
  clearTimeout(timer);
}

for (const transport of ['pipe', 'port'] as const) {
  test(`over a ${transport}, a file saved in the first tab and one saved in a tab opened later are both in the run's own download folder`, { skip: SKIP, timeout: 90_000 }, async (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'oad-start-chrome-'));
    t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
    const page = await site();
    t.after(() => page.close());
    const started = await startChrome(CHROME!, { profile: join(folder, 'profile'), transport, removeOnExit: folder, args: ['--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-extensions', '--disable-background-networking', 'about:blank'] });
    const own = transport === 'pipe' ? { send: overPipe(started.process), close: () => {} } : await overPort(started.browserSocket);
    t.after(() => ended(started.process, () => own.send('Browser.close')));
    assert.ok(started.downloads.startsWith(folder), 'the download folder is inside the run\'s own folder');

    await pressSaveInNewTab(own.send, page.url, `first tab over a ${transport}.oad.json`);
    assert.equal(String(await savedFile(started.downloads, `first tab over a ${transport}.oad.json`)), `saved by first tab over a ${transport}.oad.json`);
    await pressSaveInNewTab(own.send, page.url, `later tab over a ${transport}.oad.json`);
    assert.equal(String(await savedFile(started.downloads, `later tab over a ${transport}.oad.json`)), `saved by later tab over a ${transport}.oad.json`);
    assert.deepEqual(readdirSync(started.downloads).sort(), [`first tab over a ${transport}.oad.json`, `later tab over a ${transport}.oad.json`]);
    assert.deepEqual(readdirSync(started.downloadsDefault), [], 'nothing reached the profile\'s own download folder');

    await ended(started.process, () => own.send('Browser.close'));
    own.close();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    assert.equal(existsSync(folder), false);
  });
}

test('a browser that cannot be started is reported, and nothing is left running', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'oad-start-chrome-'));
  try {
    await assert.rejects(startChrome(join(folder, 'no-such-browser'), { profile: join(folder, 'profile'), transport: 'port', args: ['about:blank'], timeoutMs: 5000 }), /Chrome could not be started|Chrome ended before/);
  } finally {
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
