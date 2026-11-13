import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createCodeRunner } from '@openappdefinition/sandbox';
import { WorkerCodeError, createWorkerCodeRunner } from '../src/index.ts';
import type { WorkerPort, WorkerRequest } from '../src/index.ts';
import { serve } from '../src/worker.ts';
import { repo } from './helpers.ts';

type Behaviour = (msg: WorkerRequest, w: StandIn) => void;

/** A stand-in worker: records what it is sent and answers through a scripted behaviour. */
class StandIn implements WorkerPort {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessageerror: ((event: unknown) => void) | null = null;
  readonly sent: unknown[] = [];
  terminated = false;
  private readonly behaviour: Behaviour;
  private readonly ready: boolean;
  constructor(behaviour: Behaviour, ready = true) {
    this.behaviour = behaviour;
    this.ready = ready;
  }
  postMessage(message: unknown): void {
    if (message !== null && typeof message === 'object' && 'input' in message && typeof (message as { input: unknown }).input === 'function') throw new Error('DataCloneError');
    this.sent.push(message);
    const m = message as { type: string };
    queueMicrotask(() => {
      if (this.terminated) return;
      if (m.type === 'init') {
        if (this.ready) this.reply({ type: 'ready' });
      } else this.behaviour(message as WorkerRequest, this);
    });
  }
  terminate(): void {
    this.terminated = true;
  }
  reply(data: unknown): void {
    if (!this.terminated) this.onmessage?.({ data });
  }
  crash(): void {
    if (!this.terminated) this.onerror?.({ message: 'boom' });
  }
}

function factory(behaviours: Behaviour[], ready = true): { create: () => WorkerPort; made: StandIn[] } {
  const made: StandIn[] = [];
  return {
    made,
    create: () => {
      const b = behaviours[Math.min(made.length, behaviours.length - 1)] as Behaviour;
      const w = new StandIn(b, ready);
      made.push(w);
      return w;
    },
  };
}

const echo: Behaviour = (msg, w) => {
  if (msg.type === 'run') w.reply({ type: 'result', id: msg.id, ok: true, value: { echo: msg.input } });
  else w.reply({ type: 'result', id: msg.id, ok: true, value: null });
};
const silent: Behaviour = () => {};
const mod = { runtime: 'js' as const, source: 'export default (x) => x' };

async function rejection(p: Promise<unknown>): Promise<WorkerCodeError> {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof WorkerCodeError);
    return e;
  }
  assert.fail('expected a rejection');
}

test('a run is sent to the worker and its answer returned', async () => {
  const f = factory([echo]);
  const runner = createWorkerCodeRunner({ createWorker: f.create, wasmUrl: 'engine.wasm' });
  assert.deepEqual(await runner.run(mod, { a: 1 }), { echo: { a: 1 } });
  await runner.validate(mod);
  assert.equal(f.made.length, 1);
  assert.deepEqual(f.made[0]?.sent[0], { type: 'init', wasmUrl: 'engine.wasm' });
  assert.equal((f.made[0]?.sent[1] as { type: string }).type, 'run');
  runner.dispose();
  assert.equal(f.made[0]?.terminated, true);
});

test('sandbox errors keep their code and detail; unknown codes become code.failed', async () => {
  const f = factory([
    (msg, w) => {
      const input = (msg as { input?: { kind?: string } }).input;
      const error =
        input?.kind === 'limit'
          ? { code: 'code.limit', message: 'The code module exceeded its memory limit', detail: 'Used more than 8 MB' }
          : input?.kind === 'unsupported'
            ? { code: 'code.unsupported', message: 'not js' }
            : { code: 'evil.code', message: 42 };
      w.reply({ type: 'result', id: msg.id, ok: false, error });
    },
  ]);
  const runner = createWorkerCodeRunner({ createWorker: f.create });
  const limit = await rejection(runner.run(mod, { kind: 'limit' }));
  assert.equal(limit.code, 'code.limit');
  assert.equal(limit.detail, 'Used more than 8 MB');
  assert.equal(limit.name, 'CodeError');
  assert.equal((await rejection(runner.run(mod, { kind: 'unsupported' }))).code, 'code.unsupported');
  const other = await rejection(runner.run(mod, { kind: 'other' }));
  assert.equal(other.code, 'code.failed');
  assert.equal(other.message, 'The code module failed');
  assert.equal(f.made.length, 1, 'errors from the sandbox do not replace the worker');
  runner.dispose();
});

test('a worker that does not answer in time is replaced and the run fails with code.limit', async () => {
  const f = factory([silent, echo]);
  const runner = createWorkerCodeRunner({ createWorker: f.create, graceMs: 20 });
  const started = Date.now();
  const e = await rejection(runner.run(mod, 1, { timeMs: 10 }));
  assert.equal(e.code, 'code.limit');
  assert.ok(Date.now() - started >= 25);
  assert.equal(f.made[0]?.terminated, true);
  assert.deepEqual(await runner.run(mod, 2), { echo: 2 });
  assert.equal(f.made.length, 2);
  runner.dispose();
});

test('runs waiting behind a run that times out move to the fresh worker', async () => {
  const f = factory([silent, echo]);
  const runner = createWorkerCodeRunner({ createWorker: f.create, graceMs: 20 });
  const stuck = runner.run(mod, 'stuck', { timeMs: 10 });
  const next = runner.run(mod, 'next', { timeMs: 10 });
  assert.equal((await rejection(stuck)).code, 'code.limit');
  assert.deepEqual(await next, { echo: 'next' });
  // The waiting run was never sent to the first worker.
  assert.equal(f.made[0]?.sent.filter((m) => (m as { type: string }).type === 'run').length, 1);
  runner.dispose();
});

test('a time limit above the ceiling is capped when waiting for the worker', async () => {
  const f = factory([silent, echo]);
  const runner = createWorkerCodeRunner({ createWorker: f.create, graceMs: 10, maxLimits: { timeMs: 20 } });
  const started = Date.now();
  assert.equal((await rejection(runner.run(mod, 1, { timeMs: 60_000 }))).code, 'code.limit');
  assert.ok(Date.now() - started < 2000);
  runner.dispose();
});

test('a worker crash fails the run in flight with code.failed and the next run gets a fresh worker', async () => {
  const f = factory([(msg, w) => (msg.type === 'run' && msg.input === 'crash' ? w.crash() : echo(msg, w)), echo]);
  const runner = createWorkerCodeRunner({ createWorker: f.create });
  const crashed = runner.run(mod, 'crash');
  const queued = runner.run(mod, 'after');
  const e = await rejection(crashed);
  assert.equal(e.code, 'code.failed');
  assert.match(e.detail ?? '', /stopped unexpectedly/);
  assert.deepEqual(await queued, { echo: 'after' });
  assert.equal(f.made.length, 2);
  assert.equal(f.made[0]?.terminated, true);
  runner.dispose();
});

test('a worker that cannot start fails every waiting run, and a later run tries again', async () => {
  const notReady = factory([silent], false);
  const crashing = createWorkerCodeRunner({ createWorker: notReady.create, startTimeoutMs: 30 });
  const a = crashing.run(mod, 1);
  const b = crashing.run(mod, 2);
  assert.equal((await rejection(a)).code, 'code.failed');
  assert.match((await rejection(b)).detail ?? '', /did not start/);
  crashing.dispose();

  const unavailable = createWorkerCodeRunner({
    createWorker: () => {
      const w = new StandIn(silent, false);
      queueMicrotask(() => w.reply({ type: 'unavailable', detail: 'the engine binary could not be loaded (404)' }));
      return w;
    },
  });
  const u = await rejection(unavailable.run(mod, 1));
  assert.equal(u.code, 'code.failed');
  assert.match(u.detail ?? '', /404/);
  unavailable.dispose();

  let attempts = 0;
  const throwing = createWorkerCodeRunner({
    createWorker: () => {
      attempts++;
      throw new Error('no workers');
    },
  });
  assert.equal((await rejection(throwing.run(mod, 1))).code, 'code.failed');
  assert.equal((await rejection(throwing.run(mod, 1))).code, 'code.failed');
  assert.equal(attempts, 2);
  throwing.dispose();
});

test('interleaved runs are answered by id, one at a time, and stray answers are ignored', async () => {
  let inFlight = 0;
  let most = 0;
  const pending: (() => void)[] = [];
  const f = factory([
    (msg, w) => {
      inFlight++;
      most = Math.max(most, inFlight);
      // Answer a wrong id first, then the right one later and out of turn.
      w.reply({ type: 'result', id: msg.id + 1000, ok: true, value: 'stray' });
      w.reply({ type: 'something else' });
      pending.push(() => {
        inFlight--;
        w.reply({ type: 'result', id: msg.id, ok: true, value: (msg as { input: unknown }).input });
      });
      setTimeout(() => pending.shift()?.(), 5);
    },
  ]);
  const runner = createWorkerCodeRunner({ createWorker: f.create });
  const results = await Promise.all([1, 2, 3, 4, 5].map((n) => runner.run(mod, n)));
  assert.deepEqual(results, [1, 2, 3, 4, 5]);
  assert.equal(most, 1);
  const ids = f.made[0]?.sent.filter((m) => (m as { type: string }).type === 'run').map((m) => (m as { id: number }).id);
  assert.equal(new Set(ids).size, 5);
  runner.dispose();
});

test('input that cannot be passed to the worker fails with code.failed; disposing fails what is waiting', async () => {
  const f = factory([silent]);
  const runner = createWorkerCodeRunner({ createWorker: f.create });
  await new Promise((r) => setTimeout(r, 1));
  assert.equal((await rejection(runner.run(mod, () => 1))).code, 'code.failed');
  const waiting = runner.run(mod, 1);
  runner.dispose();
  const e = await rejection(waiting);
  assert.equal(e.code, 'code.failed');
  assert.match(e.detail ?? '', /disposed/);
  assert.equal((await rejection(runner.run(mod, 1))).code, 'code.failed');
});

/** Connects the runner to the real worker entry module, with structured cloning between the two sides. */
function bridged(): { create: () => WorkerPort } {
  return {
    create: () => {
      const scopeListeners: ((event: { data: unknown }) => void)[] = [];
      const port: WorkerPort = {
        onmessage: null,
        postMessage(message) {
          const copy = structuredClone(message);
          setImmediate(() => {
            for (const l of scopeListeners) l({ data: copy });
          });
        },
        terminate() {
          scopeListeners.length = 0;
        },
      };
      serve(
        {
          postMessage: (answer) => {
            const copy = structuredClone(answer);
            setImmediate(() => port.onmessage?.({ data: copy }));
          },
          addEventListener: (_type, listener) => scopeListeners.push(listener),
        },
        () => createCodeRunner(),
      );
      return port;
    },
  };
}

test('the worker entry module runs the real sandbox: results, errors and limits', async () => {
  const runner = createWorkerCodeRunner({ createWorker: bridged().create });
  const game = JSON.parse(readFileSync(join(repo, 'examples/word-game/word-game.oad.json'), 'utf8')) as { code: { findWords: { source: string; limits: { timeMs: number; memoryMb: number } } } };
  const words = (await runner.run({ runtime: 'js', source: game.code.findWords.source }, { letters: 'planet' }, { timeMs: 2000, memoryMb: 16 })) as string[];
  assert.ok(words.includes('planet') && words.includes('plane'));
  const thrown = await rejection(runner.run({ runtime: 'js', source: 'export default () => { throw new TypeError("nope") }' }, null));
  assert.equal(thrown.code, 'code.failed');
  assert.equal(thrown.detail, 'TypeError: nope');
  const loop = await rejection(runner.run({ runtime: 'js', source: 'export default () => { for (;;) {} }' }, null, { timeMs: 30 }));
  assert.equal(loop.code, 'code.limit');
  const unsupported = await rejection(runner.run({ runtime: 'wasm' as 'js', source: '' }, null));
  assert.equal(unsupported.code, 'code.unsupported');
  await assert.rejects(runner.validate({ runtime: 'js', source: 'export default 1' }), (e: unknown) => (e as WorkerCodeError).code === 'code.failed');
  await runner.validate({ runtime: 'js', source: 'export default () => 1' });
  runner.dispose();
});

test('the worker entry module is exported as @openappdefinition/web/worker and gives serve', async () => {
  const mod = (await import('@openappdefinition/web/worker')) as { serve?: unknown };
  assert.equal(typeof mod.serve, 'function');
  assert.equal(mod.serve, serve);
});
