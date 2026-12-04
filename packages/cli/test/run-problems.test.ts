/**
 * `oad run` on the real host: a part of a screen sent to a page that could
 * not be drawn is said on standard error once, when it is first seen, then
 * counted once a minute while it lasts, and given its last count when the
 * app is stopped. A page is opened over the host's own channel; the app's
 * clock is moved by hand, so no test waits for a minute.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { join } from 'node:path';
import { loadHost } from '../src/index.ts';
import type { HostModule, RunningApp } from '../src/index.ts';
import { run, tempDir, writeJson } from './helpers.ts';
import type { RunResult } from './helpers.ts';

const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };

/** A text that reads past the end of a list on every screen, and a button that changes the screen. */
const BROKEN = {
  oad: '0.2',
  id: 'com.example.broken-word',
  version: '1.0.0',
  meta: { name: 'Broken word', description: 'A text that cannot be shown.' },
  uses: { catalogs: { core: CORE } },
  state: { count: { type: 'integer', initial: 0, description: 'How many presses.' } },
  actions: { bump: { description: 'Add one.', steps: [{ set: 'state.count', to: '=state.count + 1' }] } },
  surfaces: {
    visual: {
      start: 'home',
      views: {
        home: {
          title: 'Broken word',
          body: {
            control: 'core:stack',
            children: [
              { control: 'core:text', props: { value: "=['a', 'b'][state.count + 2]" } },
              { control: 'core:text', id: 'count', props: { value: '=`Pressed ${state.count}`' } },
              { control: 'core:button', id: 'bump', props: { label: 'Bump' }, on: { press: { run: 'bump' } } },
            ],
          },
        },
      },
    },
  },
};

/** A clock moved by hand, for the app the host runs. */
class HandClock {
  ms = Date.parse('2031-05-06T07:00:00Z');
  private next = 1;
  private readonly timers = new Map<number, { at: number; fn: () => void }>();
  now = (): string => new Date(this.ms).toISOString();
  setTimer = (fn: () => void, delayMs: number): unknown => {
    const id = this.next++;
    this.timers.set(id, { at: this.ms + Math.max(0, delayMs), fn });
    return id;
  };
  clearTimer = (handle: unknown): void => {
    this.timers.delete(handle as number);
  };
  advance(ms: number): void {
    const end = this.ms + ms;
    for (;;) {
      let first: [number, { at: number; fn: () => void }] | undefined;
      for (const entry of this.timers) if (entry[1].at <= end && (first === undefined || entry[1].at < first[1].at)) first = entry;
      if (first === undefined) break;
      this.timers.delete(first[0]);
      this.ms = first[1].at;
      first[1].fn();
    }
    this.ms = end;
  }
}

/** A page on the host's own channel: its event stream, and the messages it posts to its view session. */
class Page {
  private readonly url: URL;
  private connection: string | undefined;
  readonly trees: string[] = [];
  ready = false;
  private req: ReturnType<typeof request> | undefined;

  constructor(url: string) {
    this.url = new URL(url);
  }

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: Number(this.url.port), method: 'GET', path: `${this.url.pathname}events`, headers: { host: this.url.host, accept: 'text/event-stream' }, agent: false, setHost: false }, (res) => {
        if (res.statusCode !== 200) return reject(new Error(`the event stream answered ${res.statusCode}`));
        let buffer = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          buffer += chunk;
          let i: number;
          while ((i = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, i);
            buffer = buffer.slice(i + 2);
            const event = /^event: (.*)$/m.exec(block)?.[1];
            const data = block.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
            if (event === 'connection') this.connection = (JSON.parse(data) as { id: string }).id;
            if (event === 'host' && /"type":"status"/.test(data) && /"state":"ready"/.test(data)) this.ready = true;
            if (event === 'view' && data.startsWith('{"v":2,"type":"tree"')) this.trees.push(data);
            if (this.connection !== undefined) resolve();
          }
        });
        res.on('error', () => {});
      });
      req.on('error', () => {});
      req.end();
      this.req = req;
    });
  }

  post(message: Record<string, unknown>): Promise<number> {
    const body = JSON.stringify({ v: 2, ...message });
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port: Number(this.url.port), method: 'POST', path: `${this.url.pathname}view/${this.connection}`, headers: { host: this.url.host, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }, agent: false, setHost: false }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end(body);
    });
  }

  /** The key of the node with `id` on the last screen. */
  key(id: string): string {
    const tree = JSON.parse(this.trees.at(-1)!) as unknown;
    let found: string | undefined;
    const walk = (v: unknown): void => {
      if (found !== undefined || v === null || typeof v !== 'object') return;
      const o = v as Record<string, unknown>;
      if (o['id'] === id && typeof o['key'] === 'string') found = o['key'];
      for (const x of Object.values(o)) walk(x);
    };
    walk(tree);
    assert.ok(found !== undefined, `no node ${id}`);
    return found;
  }

  close(): void {
    this.req?.destroy();
  }
}

async function waitFor(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 2000 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(condition(), `timed out waiting for ${what}`);
}

test('run: a part that could not be drawn is said once on standard error, counted once a minute while it lasts, and given its last count when the app is stopped', async () => {
  const t = tempDir();
  const clock = new HandClock();
  let running: RunningApp | undefined;
  const host = async (): Promise<HostModule> => {
    const real = await loadHost();
    return { ...real, runApp: async (options) => (running = await real.runApp({ ...options, clock } as typeof options)) };
  };
  let page: Page | undefined;
  try {
    const definition = join(t.dir, 'broken-word.oad.json');
    writeJson(definition, BROKEN);
    let listener: ((signal: string) => void) | undefined;
    let seen: RunResult = { code: -1, stdout: '', stderr: '' };
    const pending = run(['run', definition, '--data', join(t.dir, 'data'), '--port', '0'], {
      host,
      onSignal: (l) => {
        listener = l;
        return () => {};
      },
      onWrite: (r) => {
        seen = r;
      },
    });
    await waitFor(() => seen.stdout.includes('Press Ctrl+C to stop.\n'), 'the app to start');
    const problems = (): string[] => seen.stderr.split('\n').filter((l) => l.startsWith('problem: '));
    page = new Page(running!.url);
    await page.open();
    await waitFor(() => page!.ready, 'the app to open on the page');
    await page.post({ type: 'hello' });
    await waitFor(() => problems().length === 1, 'the first line');
    const first = 'problem: the node at /surfaces/visual/views/home/body/children/0: the prop "value" could not be evaluated (missing); it is left out (view.expression); while it lasts, it is counted once a minute';
    assert.deepEqual(problems(), [first]);
    // Three more screens, each with the problem: no line for any of them.
    for (let n = 1; n <= 3; n++) {
      const before = page.trees.length;
      assert.equal(await page.post({ type: 'event', id: n, key: page.key('bump'), name: 'press', payload: {} }), 204);
      await waitFor(() => page!.trees.slice(before).some((tree) => tree.includes(`Pressed ${n}`)), `the screen after press ${n}`);
    }
    assert.deepEqual(problems(), [first]);
    const screens = page.trees.length - 1;
    clock.advance(60_000);
    await waitFor(() => problems().length === 2, 'the count');
    assert.equal(problems()[1], `problem: the node at /surfaces/visual/views/home/body/children/0: the same again on ${screens} of the ${screens} screens sent in the minute after its first line`);
    // One more screen, then the app is stopped: its last count.
    const before = page.trees.length;
    await page.post({ type: 'event', id: 9, key: page.key('bump'), name: 'press', payload: {} });
    await waitFor(() => page!.trees.slice(before).some((tree) => tree.includes('Pressed 4')), 'the screen after press 4');
    const last = page.trees.length - before;
    listener!('SIGINT');
    const r = await pending;
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(problems().slice(2), [`problem: the node at /surfaces/visual/views/home/body/children/0: the same again on ${last} of the ${last === 1 ? '1 screen' : `${last} screens`} sent since its last count, until the app stopped`]);
    // The problem lines go to standard error with the host's other lines, before the line that says it stopped.
    assert.ok(!r.stdout.includes('problem: '));
    assert.ok(r.stderr.indexOf('problem: the node') < r.stderr.indexOf('\nstopped\n'));
  } finally {
    page?.close();
    t.done();
  }
});
