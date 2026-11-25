/**
 * `oad run --watch`. One reload is driven directly (`WatchedRun.reload`)
 * against files in a temporary folder and a stand-in host, so nothing waits
 * on time; one test runs the command on the real host and edits, through a
 * symbolic link, the definition on disk.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, lutimesSync, mkdirSync, readFileSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { makeContext } from '../src/context.ts';
import { KEEPS_RUNNING, START_AGAIN_AFTER_MS, STAYS_STOPPED, WatchedRun, newAddresses, readVersion, watchFiles, watchedFolders } from '../src/watch.ts';
import { watchStart } from '../src/commands/host.ts';
import type { AppFiles, WatchClock } from '../src/watch.ts';
import type { HostModule, Io, RunOptions, RunningApp } from '../src/index.ts';
import type * as Real from '@openappdefinition/host';

/** Whether two types are the same, member for member. */
type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

// What this package passes and reads for a start in place of a running app is the host's own: this does not type-check otherwise.
const declaredAsTheHost: [Same<Parameters<RunningApp['close']>, Parameters<Real.RunningApp['close']>>, Real.RunningApp extends RunningApp ? true : false, Same<RunningApp['id'], Real.RunningApp['id'] | undefined>] = [true, true, true];

import { copyExample, readJson, repo, run, tempDir, writeJson } from './helpers.ts';

class HostError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'HostError';
    this.code = code;
  }
}

/** A running app of the stand-in host: counts how often it was closed, and says whether it serves. */
interface StandInApp extends RunningApp {
  closes: number;
  serving: boolean;
  stop(): void;
}

const ADDRESS = 'http://127.0.0.1:4321/pg_5d1c0e9a7b3f4e2100/';

function standInApp(name = 'Word builder', url = ADDRESS): StandInApp {
  let done!: () => void;
  const closed = new Promise<void>((resolve) => (done = resolve));
  const app: StandInApp = {
    name,
    id: 'com.example.word-game',
    version: '1.0.0',
    url,
    people: [{ id: 'local-user', name: 'You', owner: true, urls: { browser: url } }],
    dismiss: () => {},
    closes: 0,
    serving: true,
    close: async () => {
      app.closes++;
      app.serving = false;
      setImmediate(done);
    },
    closed,
    stop: () => {
      app.serving = false;
      done();
    },
  };
  return app;
}

function context(): { ctx: ReturnType<typeof makeContext>; out: () => string; err: () => string; clear: () => void } {
  let out = '';
  let err = '';
  const io: Io = { stdout: (t) => (out += t), stderr: (t) => (err += t), stdin: process.stdin, cwd: '/', isTTY: {}, env: {} };
  return { ctx: makeContext(io), out: () => out, err: () => err, clear: () => ((out = ''), (err = '')) };
}

const mod: HostModule = {
  HostError: HostError as never,
  runApp: async () => standInApp(),
  serveAgentStdio: async () => ({ close: async () => {}, closed: Promise.resolve() }),
  approveInTerminal: async () => ({ ok: true, granted: [], declined: [], missing: [] }),
};

/** A copy of the word game in a temporary folder, its files, and a watched run of a stand-in app over it. */
/** A clock that jumps to each timer as soon as it is set, so a wait takes no real time. */
function jumpingClock(): WatchClock {
  let now = 0;
  return {
    now: () => now,
    setTimer: (fn, ms) => {
      const at = now + ms;
      return setImmediate(() => {
        now = Math.max(now, at);
        fn();
      });
    },
    clearTimer: (handle) => clearImmediate(handle as ReturnType<typeof setImmediate>),
  };
}

/** A clock moved by hand: its timers fire, in order, only as the test moves it. */
class HandClock implements WatchClock {
  t = 0;
  private next = 1;
  readonly timers = new Map<number, { at: number; fn: () => void }>();
  now = (): number => this.t;
  setTimer = (fn: () => void, ms: number): unknown => {
    const id = this.next++;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  };
  clearTimer = (handle: unknown): void => {
    this.timers.delete(handle as number);
  };
  /** Moves the clock on by `ms`, firing every timer that falls due meanwhile. */
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      let first: [number, { at: number; fn: () => void }] | undefined;
      for (const entry of this.timers) if (entry[1].at <= end && (first === undefined || entry[1].at < first[1].at)) first = entry;
      if (first === undefined) break;
      this.t = first[1].at;
      this.timers.delete(first[0]);
      first[1].fn();
    }
    this.t = end;
  }
}

/** Lets promises and file reads under way run until `test` holds, a turn of the event loop at a time, with no time involved. */
async function until(test: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 100_000 && !test(); i++) await new Promise((r) => setImmediate(r));
  assert.ok(test(), what);
}

async function watched(t: { after(fn: () => void): void }, start?: (replaces: RunningApp | undefined) => Promise<RunningApp>, quiet = true, clock: WatchClock = jumpingClock()) {
  const tmp = tempDir();
  t.after(tmp.done);
  const definition = copyExample(tmp.dir, 'word-game');
  const sample = join(dirname(definition), 'sample-data.json');
  copyFileSync(join(repo, 'examples', 'word-game', 'sample-data.json'), sample);
  const files: AppFiles = { definition, label: 'word-game.oad.json', sample, sampleGiven: false, registry: [] };
  const c = context();
  const first = await readVersion(c.ctx, files, true);
  assert.equal(first.ok, true, c.err());
  const app = standInApp();
  const starts: (RunningApp | undefined)[] = [];
  const started: StandInApp[] = [];
  const announced: RunningApp[] = [];
  const w = new WatchedRun({
    ctx: c.ctx,
    mod,
    files,
    app,
    version: quiet && first.ok ? first.version : undefined,
    start:
      start ??
      (async (replaces) => {
        starts.push(replaces);
        const next = standInApp();
        started.push(next);
        return next;
      }),
    nameOf: (a) => a.name,
    announce: (a) => announced.push(a),
    clock,
  });
  const doc = readJson(definition) as Record<string, unknown>;
  const write = (value: unknown, path = definition): void => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
  return { ...c, files, definition, sample, app, w, starts, started, announced, doc, write };
}


test('a change that fails its checks prints the diagnostics as validate does and leaves the app running', async (t) => {
  const s = await watched(t);
  s.write({ ...s.doc, actions: { ...(s.doc['actions'] as object), broken: { steps: [{ set: 'state.nothing', to: 1 }] } } });
  assert.equal(await s.w.reload(), 'invalid');
  assert.match(s.err(), /^ {2}error schema.invalid at \/actions\/broken: /m, 'a diagnostic line as validate prints it');
  assert.match(s.err(), /^word-game\.oad\.json: definition fails \([0-9]+ errors?, [0-9]+ warnings?\)$/m);
  assert.ok(s.err().endsWith(`${KEEPS_RUNNING}\n`), s.err());
  assert.equal(s.app.closes, 0, 'nothing is stopped');
  assert.equal(s.starts.length, 0);
  assert.equal(s.w.current, s.app);
  // A file that is not even JSON, as an editor may leave it for a moment.
  s.clear();
  writeFileSync(s.definition, '{ "oad": ');
  assert.equal(await s.w.reload(), 'invalid');
  assert.match(s.err(), /^oad: .*word-game\.oad\.json/m);
  assert.ok(s.err().endsWith(`${KEEPS_RUNNING}\n`));
  assert.equal(s.app.closes, 0);
});

test('a definition of another app is not run: one line says to start the command again', async (t) => {
  const s = await watched(t);
  s.write({ ...s.doc, id: 'com.example.another-game' });
  assert.equal(await s.w.reload(), 'other-app');
  assert.equal(s.err(), `word-game.oad.json now describes another app, com.example.another-game, not com.example.word-game: start the command again to run it. ${KEEPS_RUNNING}\n`);
  assert.equal(s.app.closes, 0);
  assert.equal(s.starts.length, 0);
});

test('the app\'s id is the one the host runs, even when the first reading of the files failed the command\'s own check', async (t) => {
  const s = await watched(t, undefined, false);
  s.write({ ...s.doc, id: 'com.example.another-game' });
  assert.equal(await s.w.reload(), 'other-app');
  assert.match(s.err(), /not com\.example\.word-game: start the command again/);
  assert.equal(s.starts.length, 0);
  // The same app, changed: with no version read before, it is started in place with one line.
  s.clear();
  s.write({ ...s.doc, version: '1.0.1' });
  assert.equal(await s.w.reload(), 'replaced');
  assert.equal(s.err(), 'word-game.oad.json changed.\nNow running Word builder 1.0.1 at the same addresses.\n');
});

test('a change that changes nothing that matters does nothing', async (t) => {
  const s = await watched(t);
  // The same document written again with other spacing, and the sample saved again as it was.
  writeFileSync(s.definition, JSON.stringify(s.doc));
  writeFileSync(s.sample, JSON.stringify(readJson(s.sample)));
  assert.equal(await s.w.reload(), 'unchanged');
  assert.equal(s.err(), '');
  assert.equal(s.app.closes, 0);
  assert.equal(s.starts.length, 0);
});

test('a change that matters prints the summary as diff does, starts the new version in place of the running one and says which version runs', async (t) => {
  const s = await watched(t);
  s.write({ ...s.doc, version: '1.1.0', meta: { ...(s.doc['meta'] as object), description: 'Build words from the letters you are given, now with more of them.' } });
  assert.equal(await s.w.reload(), 'replaced');
  assert.deepEqual(s.starts, [s.app], 'started in place of the running app');
  assert.equal(s.app.closes, 0, 'the command does not close it: the host does, on the same listener');
  assert.equal(s.w.current, s.started[0]);
  const lines = s.err().split('\n');
  assert.equal(lines[0], 'word-game.oad.json changed:');
  assert.ok(lines.length > 3, 'the summary of the change follows');
  assert.ok(s.err().endsWith('Now running Word builder 1.1.0 at the same addresses.\n'), s.err());
  assert.deepEqual(s.announced, [], 'no address is new');
  // The sample alone.
  s.clear();
  const sample = readJson(s.sample) as Record<string, unknown>;
  writeJson(s.sample, { ...sample, extra: 1 });
  assert.equal(await s.w.reload(), 'replaced');
  assert.equal(s.err(), 'sample-data.json changed.\nNow running Word builder 1.1.0 at the same addresses.\n'.replace('sample-data.json', s.ctx.display(s.sample)));
  assert.deepEqual(s.starts, [s.app, s.started[0]]);
});

test('an address that is new after the change is printed as at a first start, and only that one', async (t) => {
  const s = await watched(t, async () => {
    const next = standInApp();
    next.people = [...next.people, { id: 'fin', name: 'Fin', owner: false, urls: { browser: 'http://127.0.0.1:4321/pg_aaaaaaaaaaaaaaaaaaaaaaaa/' } }];
    return next;
  });
  s.write({ ...s.doc, version: '1.1.0' });
  assert.equal(await s.w.reload(), 'replaced');
  assert.ok(s.err().endsWith('Now running Word builder 1.1.0 at the same addresses.\nThese addresses are new:\n'), s.err());
  assert.equal(s.announced.length, 1);
  assert.deepEqual(s.announced[0]!.people, [{ id: 'fin', name: 'Fin', owner: false, urls: { browser: 'http://127.0.0.1:4321/pg_aaaaaaaaaaaaaaaaaaaaaaaa/' } }]);
  assert.equal(s.announced[0]!.agent, undefined);
  const withAgent = { ...standInApp(), agent: { url: 'http://127.0.0.1:4321/mcp', token: 'new-token', for: 'local-user' } };
  assert.deepEqual(newAddresses(withAgent, { ...standInApp(), agent: { url: 'http://127.0.0.1:4321/mcp', token: 'new-token', for: 'local-user' } }), undefined, 'the same agent token is not new');
  assert.equal(newAddresses(withAgent, standInApp())?.agent?.token, 'new-token');
});

test('a new version the host refuses is said in its words, and the app keeps running', async (t) => {
  const s = await watched(t, async () => {
    throw new HostError('host.options', 'Bob is given the role editor, which this app does not declare. It declares: writer.');
  });
  s.write({ ...s.doc, version: '1.1.0' });
  assert.equal(await s.w.reload(), 'refused');
  assert.ok(s.err().endsWith(`oad: the host refused the new version: Bob is given the role editor, which this app does not declare. It declares: writer. (host.options)\n${KEEPS_RUNNING}\n`), s.err());
  assert.equal(s.w.current, s.app);
  assert.equal(s.app.closes, 0);
});

test('a start that fails after the app closed is said, and the next change starts it anew and prints its new addresses', async (t) => {
  let fail = true;
  const calls: (RunningApp | undefined)[] = [];
  let started: StandInApp | undefined;
  const s = await watched(t, async (replaces) => {
    calls.push(replaces);
    if (fail) {
      (replaces as StandInApp).stop();
      await new Promise((r) => setImmediate(r));
      throw new HostError('host.data', 'The data directory could not be read.');
    }
    return (started = standInApp('Word builder', 'http://127.0.0.1:4321/pg_bbbbbbbbbbbbbbbbbbbbbbbb/'));
  });
  let ended = false;
  void s.w.closed.then(() => (ended = true));
  s.write({ ...s.doc, version: '1.2.0' });
  assert.equal(await s.w.reload(), 'failed');
  assert.ok(s.err().endsWith(`oad: the new version could not start after the app closed: The data directory could not be read. (host.data)\n${STAYS_STOPPED}\n`), s.err());
  assert.equal(s.w.current, undefined);
  await new Promise((r) => setImmediate(r));
  assert.equal(ended, false, 'the command keeps watching');
  // A file that fails its checks while nothing runs says so in the same words.
  s.clear();
  writeFileSync(s.definition, '{');
  assert.equal(await s.w.reload(), 'invalid');
  assert.ok(s.err().endsWith(`${STAYS_STOPPED}\n`));
  // Saved again as it was before the failure: with nothing running, that is a change worth starting, anew.
  fail = false;
  s.clear();
  s.write({ ...s.doc, version: '1.2.0' });
  assert.equal(await s.w.reload(), 'started');
  assert.deepEqual(calls, [s.app, undefined], 'in place of the running app, then anew');
  assert.equal(s.w.current, started);
  assert.ok(s.err().endsWith('Now running Word builder 1.2.0. Its addresses are new, since the earlier ones stopped working:\n'), s.err());
  assert.deepEqual(s.announced, [started], 'every address is printed');
});

test('whether a failed start left the app running is read from serving, not from when its closed settles', async (t) => {
  let refuse = false;
  const s = await watched(t, async (replaces) => {
    const old = replaces as StandInApp;
    // The host's answer arrives before the old app's closed has settled.
    if (!refuse) old.serving = false;
    throw new HostError(refuse ? 'host.options' : 'host.data', refuse ? 'Refused.' : 'The data directory could not be read.');
  });
  refuse = true;
  s.write({ ...s.doc, version: '1.6.0' });
  assert.equal(await s.w.reload(), 'refused', 'it still serves');
  assert.equal(s.w.current, s.app);
  refuse = false;
  s.clear();
  s.write({ ...s.doc, version: '1.7.0' });
  assert.equal(await s.w.reload(), 'failed', 'it no longer serves, although its closed has not settled');
  assert.equal(s.w.current, undefined);
  assert.ok(s.err().endsWith(`${STAYS_STOPPED}\n`));
});

test('changes that come while a reload waits count once, and closing waits for the reload under way', async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let starts = 0;
  const s = await watched(t, async () => {
    starts++;
    await gate;
    return standInApp();
  });
  s.write({ ...s.doc, version: '1.3.0' });
  const first = s.w.reload();
  await new Promise((r) => setImmediate(r));
  const second = s.w.reload();
  const third = s.w.reload();
  assert.equal(second, third, 'they share one reload');
  release();
  assert.equal(await first, 'replaced');
  assert.equal(await second, 'unchanged');
  assert.equal(starts, 1);
  const current = s.w.current as StandInApp;
  await s.w.close();
  assert.equal(current.closes, 1);
  await s.w.closed;
  assert.equal(await s.w.reload(), 'stopped');
});

test('a stop that arrives during a replacement lets the old app close and starts no new one', async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const made: StandInApp[] = [];
  const s = await watched(t, async (replaces) => {
    await gate;
    // As the host does: once the app to replace was closed, nothing starts in its place.
    if (replaces !== undefined && (replaces as StandInApp).closes > 0) throw new HostError('host.options', 'The app was stopped while another was starting in its place, so nothing started in its place.');
    const next = standInApp();
    made.push(next);
    return next;
  });
  s.write({ ...s.doc, version: '1.5.0' });
  const reloading = s.w.reload();
  await new Promise((r) => setImmediate(r));
  const closing = s.w.close();
  release();
  assert.equal(await reloading, 'stopped');
  await closing;
  await s.w.closed;
  assert.equal(made.length, 0, 'nothing was started');
  assert.equal(s.app.closes, 1, 'the old app was closed at once');
  assert.ok(!s.err().includes('could not start'), s.err());
});

test('the app stopping by itself ends the watched run; a replacement does not', async (t) => {
  const s = await watched(t);
  let ended = false;
  void s.w.closed.then(() => (ended = true));
  s.write({ ...s.doc, version: '1.4.0' });
  assert.equal(await s.w.reload(), 'replaced');
  // The host ends the replaced app's `closed`.
  s.app.stop();
  await new Promise((r) => setImmediate(r));
  assert.equal(ended, false);
  s.started[0]!.stop();
  await s.w.closed;
  assert.equal(ended, true);
});

test('a file given through a symbolic link is watched in the folder it really is in', (t) => {
  const tmp = tempDir();
  t.after(tmp.done);
  const real = join(tmp.dir, 'real');
  const links = join(tmp.dir, 'links');
  mkdirSync(real);
  mkdirSync(links);
  writeFileSync(join(real, 'app.oad.json'), '{}');
  symlinkSync(join(real, 'app.oad.json'), join(links, 'app.oad.json'));
  const folders = watchedFolders([join(links, 'app.oad.json'), join(links, 'sample-data.json')]);
  assert.deepEqual(
    [...folders].map(([dir, names]) => [dir, [...names]]),
    [
      [realpathSync(real), ['app.oad.json']],
      // The link's own folder too, so that the link pointed at another file is seen.
      [realpathSync(links), ['app.oad.json', 'sample-data.json']],
    ],
  );
});

/** A signal source the test fires by hand. */
function signals(): { onSignal: (listener: (signal: string) => void) => () => void; fire: (signal: string) => void; subscribed: () => boolean } {
  let listener: ((signal: string) => void) | undefined;
  return {
    onSignal: (l) => {
      listener = l;
      return () => {};
    },
    fire: (signal) => listener?.(signal),
    subscribed: () => listener !== undefined,
  };
}

test('--watch starts in place of the running app, and a change made before the watching began is not missed', async (t) => {
  assert.ok(declaredAsTheHost.every((same) => same));
  const tmp = tempDir();
  t.after(tmp.done);
  const definition = copyExample(tmp.dir, 'word-game');
  const calls: RunOptions[] = [];
  const apps: StandInApp[] = [];
  const sig = signals();
  const host = async (): Promise<HostModule> => ({
    ...mod,
    runApp: async (options) => {
      calls.push(options);
      // Saved while the first start is under way: after the command read the files, before it watches them.
      if (calls.length === 1) writeJson(definition, { ...(readJson(definition) as object), version: '9.9.9' });
      const app = standInApp();
      apps.push(app);
      return app;
    },
  });
  const pending = run(['run', definition, '--watch', '--port', '4321'], { host, onSignal: sig.onSignal });
  for (let i = 0; i < 3000 && (calls.length < 2 || !sig.subscribed()); i++) await new Promise((r) => setTimeout(r, 1));
  sig.fire('SIGINT');
  const r = await pending;
  assert.equal(r.code, 0, r.stderr);
  assert.equal(calls.length, 2, r.stderr);
  assert.equal(calls[0]!.replaces, undefined);
  assert.equal(calls[1]!.replaces, apps[0], 'the change is started in place of the running app');
  assert.equal(calls[1]!.port, 4321);
  assert.match(r.stderr, /^Watching .*word-game\.oad\.json and .*sample-data\.json: a change starts the new version at the same addresses\.$/m);
  assert.match(r.stderr, /^Now running Word builder 9\.9\.9 at the same addresses\.$/m);
  assert.equal(apps[1]!.closes, 1);
  // The option that kept addresses on disk is gone.
  const refused = await run(['run', definition, '--keep-addresses'], { host });
  assert.notEqual(refused.code, 0);
});

test('oad run --watch on the real host: a definition given through a symbolic link, saved by renaming over its target, runs as the new version at the same address', async () => {
  const tmp = tempDir();
  try {
    const target = copyExample(tmp.dir, 'word-game');
    const links = join(tmp.dir, 'links');
    mkdirSync(links);
    const definition = join(links, 'word-game.oad.json');
    symlinkSync(target, definition);
    copyFileSync(join(repo, 'examples', 'word-game', 'sample-data.json'), join(links, 'sample-data.json'));
    const sig = signals();
    let seen = { code: -1, stdout: '', stderr: '' };
    const pending = run(['run', definition, '--watch', '--data', join(tmp.dir, 'data')], { onSignal: sig.onSignal, onWrite: (r) => (seen = r) });
    const until = async (condition: () => boolean, what: string): Promise<void> => {
      // The limit only stops a hang.
      for (let i = 0; i < 3000 && !condition(); i++) await new Promise((r) => setTimeout(r, 10));
      assert.ok(condition(), `timed out waiting for ${what}: ${seen.stderr}`);
    };
    await until(() => seen.stderr.includes('Watching '), 'the watching to start');
    const address = /^Open (http:\S+)$/m.exec(seen.stdout)![1]!;
    // An editor that writes a new file and renames it over the old one, where the file really is.
    const doc = readJson(target) as Record<string, unknown>;
    const temp = `${target}.saving`;
    writeFileSync(temp, `${JSON.stringify({ ...doc, version: '2.0.0', meta: { ...(doc['meta'] as object), name: 'Word builder two' } }, null, 2)}\n`);
    renameSync(temp, target);
    await until(() => seen.stderr.includes('Now running Word builder two 2.0.0 at the same addresses.'), 'the new version');
    const page = await fetch(address);
    assert.equal(page.status, 200, 'the same address opens the new version');
    assert.match(await page.text(), /<title>Word builder two<\/title>/);
    assert.ok(!seen.stderr.includes('The app stopped.'), 'the command goes on watching across the replacement');
    sig.fire('SIGINT');
    const r = await pending;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout.split('Open ').length - 1, 1, 'the address is printed once');
    assert.ok(!r.stderr.includes(new URL(address).pathname.split('/')[1]!), 'no token reaches standard error');
    assert.ok(readFileSync(target, 'utf8').includes('2.0.0'));
  } finally {
    tmp.done();
  }
});

test('a symbolic link pointed at another file is seen, on a real disk', async (t) => {
  const tmp = tempDir();
  t.after(tmp.done);
  const real = join(tmp.dir, 'real');
  const links = join(tmp.dir, 'links');
  mkdirSync(real);
  mkdirSync(links);
  writeFileSync(join(real, 'v1.oad.json'), '{"version":"1"}');
  writeFileSync(join(real, 'v2.oad.json'), '{"version":"2"}');
  const link = join(links, 'app.oad.json');
  symlinkSync(join(real, 'v1.oad.json'), link);
  let changes = 0;
  const watch = watchFiles([link], () => changes++, { quietMs: 20 });
  t.after(() => watch.close());
  const settle = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // The system starts watching a folder a moment after it is asked to, and a change made before that is never
  // reported; on a busy machine the moment is long. So the link's own times are touched, which changes neither
  // where it points nor either file, until a touch is seen: the folder of the link is watched from then on.
  for (let i = 0; i < 300 && changes === 0; i++) {
    const now = new Date();
    lutimesSync(link, now, now);
    for (let j = 0; j < 20 && changes === 0; j++) await settle(5);
  }
  assert.ok(changes > 0, 'the watch began');
  // Every report of the touches is in before the link is pointed elsewhere.
  for (let seen = changes, quiet = 0; quiet < 10; ) {
    await settle(20);
    quiet = changes === seen ? quiet + 1 : 0;
    seen = changes;
  }
  const before = changes;
  // As `ln -sf` does: the link is made again, pointing at the other file, in its own folder; neither target changes.
  unlinkSync(link);
  symlinkSync(join(real, 'v2.oad.json'), link);
  // The limit only stops a hang.
  for (let i = 0; i < 3000 && changes === before; i++) await settle(5);
  assert.ok(changes > before, 'the change of the link was seen');
});

test('under --watch, a start after one that failed goes on the port asked for with --port, and otherwise on any free port', async () => {
  const running = { url: 'http://127.0.0.1:52144/pg_5d1c0e9a7b3f4e2100/' } as RunningApp;
  assert.deepEqual(watchStart({ definition: 'a.json', port: 4321 }, undefined), { definition: 'a.json', port: 4321 });
  assert.equal(watchStart({ definition: 'a.json' }, undefined).port, undefined, 'any free port, as a first start');
  assert.equal(watchStart({ definition: 'a.json', port: 0 }, undefined).port, 0);
  const inPlace = watchStart({ definition: 'a.json', port: 0 }, running);
  assert.equal(inPlace.replaces, running);
  assert.equal(inPlace.port, 52144, 'in place of a running app, on its own port');
  for (const portArgs of [['--port', '4321'], []]) {
    const tmp = tempDir();
    try {
      const definition = copyExample(tmp.dir, 'word-game');
      const calls: RunOptions[] = [];
      const apps: StandInApp[] = [];
      const sig = signals();
      const host = async (): Promise<HostModule> => ({
        ...mod,
        runApp: async (options) => {
          calls.push(options);
          // Saved while the first start is under way, so the command starts the change once it watches.
          if (calls.length === 1) writeJson(definition, { ...(readJson(definition) as object), version: '9.9.8' });
          if (calls.length === 2) {
            // The start in place fails once the running app has closed.
            (options.replaces as StandInApp).stop();
            throw new HostError('host.data', 'The data directory could not be read.');
          }
          const app = standInApp('Word builder', calls.length === 1 ? ADDRESS : 'http://127.0.0.1:4999/pg_cccccccccccccccccccccccc/');
          apps.push(app);
          return app;
        },
      });
      let seen = { code: -1, stdout: '', stderr: '' };
      const pending = run(['run', definition, '--watch', ...portArgs], { host, onSignal: sig.onSignal, onWrite: (r) => (seen = r) });
      for (let i = 0; i < 3000 && !seen.stderr.includes(STAYS_STOPPED); i++) await new Promise((r) => setTimeout(r, 2));
      assert.ok(seen.stderr.includes(`oad: the new version could not start after the app closed: The data directory could not be read. (host.data)\n${STAYS_STOPPED}\n`), seen.stderr);
      // A change on disk, which the watcher sees.
      writeJson(definition, { ...(readJson(definition) as object), version: '9.9.9' });
      for (let i = 0; i < 3000 && calls.length < 3; i++) await new Promise((r) => setTimeout(r, 2));
      for (let i = 0; i < 3000 && !seen.stderr.includes('Now running Word builder 9.9.9'); i++) await new Promise((r) => setTimeout(r, 2));
      sig.fire('SIGINT');
      const r = await pending;
      assert.equal(r.code, 0, r.stderr);
      assert.equal(calls.length, 3, r.stderr);
      assert.equal(calls[1]!.replaces, apps[0]);
      assert.equal(calls[2]!.replaces, undefined, 'started anew');
      assert.equal(calls[2]!.port, portArgs.length === 0 ? undefined : 4321, portArgs.length === 0 ? 'on any free port' : 'on the port asked for');
      assert.match(r.stderr, /^Now running Word builder 9\.9\.9\. Its addresses are new, since the earlier ones stopped working:$/m);
      assert.match(r.stdout, /pg_cccccccccccccccccccccccc/, 'the new addresses are printed');
    } finally {
      tmp.done();
    }
  }
});

test('after a start in place, the next waits 1500 ms on the clock; changes meanwhile count once, and the newest content is what starts', async (t) => {
  const clock = new HandClock();
  const s = await watched(t, undefined, true, clock);
  assert.equal(START_AGAIN_AFTER_MS, 1500);
  s.write({ ...s.doc, version: '2.0.0' });
  assert.equal(await s.w.reload(), 'replaced', 'the first start in place does not wait');
  assert.equal(clock.timers.size, 0);
  clock.advance(400);
  s.clear();
  s.write({ ...s.doc, version: '2.1.0' });
  const waiting = s.w.reload();
  await until(() => clock.timers.size === 1, 'the reload to wait');
  assert.equal([...clock.timers.values()][0]!.at, 1500, 'it waits until 1500 ms after the start in place');
  assert.equal(s.starts.length, 1, 'nothing starts meanwhile');
  assert.equal(s.err(), '', 'nothing is printed meanwhile');
  // Two more changes while it waits, as the watcher reports them.
  s.write({ ...s.doc, version: '2.2.0' });
  const second = s.w.reload();
  s.write({ ...s.doc, version: '2.3.0' });
  const third = s.w.reload();
  assert.equal(second, third, 'changes that come while it waits share one reload');
  clock.advance(1099);
  for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
  assert.equal(s.starts.length, 1, 'still nothing started at 1499 ms');
  clock.advance(1);
  assert.equal(await waiting, 'replaced');
  assert.equal(await second, 'unchanged', 'the newest content started already');
  assert.equal(s.starts.length, 2, 'one start for the three changes');
  assert.ok(s.err().endsWith('Now running Word builder 2.3.0 at the same addresses.\n'), s.err());
  assert.ok(!s.err().includes('2.1.0') && !s.err().includes('2.2.0'), s.err());
  assert.equal(clock.timers.size, 0);
});

test('a system clock set back after a start in place does not stretch the wait: the next start does not wait', async (t) => {
  const clock = new HandClock();
  const s = await watched(t, undefined, true, clock);
  clock.advance(10_000);
  s.write({ ...s.doc, version: '2.0.0' });
  assert.equal(await s.w.reload(), 'replaced');
  // An hour back, as when the system clock is corrected.
  clock.t -= 3_600_000;
  s.write({ ...s.doc, version: '2.1.0' });
  const next = s.w.reload();
  await until(() => s.starts.length === 2 || clock.timers.size > 0, 'the reload to start or wait');
  const longest = Math.max(0, ...[...clock.timers.values()].map((x) => x.at - clock.t));
  if (longest > 0) await s.w.close();
  assert.equal(longest, 0, `it waited ${longest} ms`);
  assert.equal(await next, 'replaced');
  assert.equal(s.starts.length, 2);
  assert.ok(s.err().endsWith('Now running Word builder 2.1.0 at the same addresses.\n'), s.err());
});

test('a clock set back during the wait brings no second wait: the change starts when the first wait is over', async (t) => {
  // The time the clock tells can be moved apart from the time its timers run on, as a system clock that is corrected.
  class SetBackClock extends HandClock {
    back = 0;
    override now = (): number => this.t - this.back;
  }
  const clock = new SetBackClock();
  const s = await watched(t, undefined, true, clock);
  clock.advance(10_000);
  s.write({ ...s.doc, version: '2.0.0' });
  assert.equal(await s.w.reload(), 'replaced');
  s.write({ ...s.doc, version: '2.1.0' });
  const next = s.w.reload();
  await until(() => clock.timers.size > 0, 'the reload to wait');
  // Set back during the wait, by nearly the whole of it.
  clock.back = START_AGAIN_AFTER_MS - 100;
  clock.advance(START_AGAIN_AFTER_MS);
  await until(() => s.starts.length === 2 || clock.timers.size > 0, 'the reload to start or wait again');
  const again = clock.timers.size;
  if (again > 0) await s.w.close();
  assert.equal(again, 0, 'it waited a second time');
  assert.equal(await next, 'replaced');
  assert.equal(s.starts.length, 2);
  assert.ok(s.err().endsWith('Now running Word builder 2.1.0 at the same addresses.\n'), s.err());
});

test('nothing waits but a start in place soon after another: not a change that matters nothing, a file that fails its checks, a start after a failure or a stop', async (t) => {
  let fail = false;
  const clock = new HandClock();
  const s = await watched(
    t,
    async (replaces) => {
      if (fail) {
        (replaces as StandInApp).stop();
        throw new HostError('host.data', 'The data directory could not be read.');
      }
      return standInApp();
    },
    true,
    clock,
  );
  s.write({ ...s.doc, version: '3.0.0' });
  assert.equal(await s.w.reload(), 'replaced');
  assert.equal(await s.w.reload(), 'unchanged', 'the same content is looked at without waiting');
  writeFileSync(s.definition, '{');
  assert.equal(await s.w.reload(), 'invalid', 'a file that fails its checks is said without waiting');
  assert.equal(clock.timers.size, 0);
  // Once the wait is over, a start that fails after the close; the start after it does not wait.
  clock.advance(START_AGAIN_AFTER_MS);
  fail = true;
  s.write({ ...s.doc, version: '3.1.0' });
  assert.equal(await s.w.reload(), 'failed');
  fail = false;
  s.write({ ...s.doc, version: '3.2.0' });
  assert.equal(await s.w.reload(), 'started', 'a start after a failure does not wait');
  assert.equal(clock.timers.size, 0);
  // A start that is not in place sets no wait either; a start in place does.
  s.write({ ...s.doc, version: '3.3.0' });
  assert.equal(await s.w.reload(), 'replaced');
  // A stop while a start in place waits is not delayed, and nothing starts.
  const current = s.w.current as StandInApp;
  s.write({ ...s.doc, version: '3.4.0' });
  const waiting = s.w.reload();
  await until(() => clock.timers.size === 1, 'the reload to wait');
  await s.w.close();
  assert.equal(await waiting, 'stopped');
  assert.equal(clock.timers.size, 0, 'the wait was given up');
  assert.equal(current.closes, 1);
  assert.equal(s.w.current, undefined);
  assert.ok(!s.err().includes('3.4.0'), s.err());
});
