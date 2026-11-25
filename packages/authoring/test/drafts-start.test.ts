/**
 * What a start runs is what was timed: the draft's definition and sample
 * document are copied once, as they are when the start reads them, and that
 * copy is looked at, timed and started, whatever happens to the draft's own
 * files meanwhile. The record of the run holds what was started.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '@openappdefinition/core';
import { openDrafts } from '../src/drafts.ts';
import type { Drafts } from '../src/drafts.ts';
import { DraftRuns } from '../src/server-runs.ts';
import { AGENT, counter, tempRoot } from './drafts-fixtures.ts';
import { REPORTS_SAMPLE } from './drafts-thread-entry.ts';

const STAND_IN = new URL('./drafts-thread-entry.ts', import.meta.url);

/** Two definitions of one app: version 1 is timed as quick, version 2 as too slow, since it is described so and the app has a sample. */
const V1 = counter({ meta: { name: 'X', description: 'Plain.' } });
const V2 = counter({ meta: { name: 'X two', description: REPORTS_SAMPLE }, version: '1.0.1' });

/** Puts `value` in place as the app's definition, as another server's change lands: written beside it, then renamed over it. */
function land(folder: string, value: unknown): void {
  const tmp = join(folder, 'x', '.other-server.tmp');
  writeFileSync(tmp, JSON.stringify(value, null, 2));
  renameSync(tmp, join(folder, 'x', 'app.oad.json'));
}

for (const point of ['copied', 'timed', 'about to start'] as const) {
  test(`what is started is what was timed, when another version lands as the start's files are ${point}`, async (t) => {
    const { drafts: folder } = tempRoot(t);
    const d = await openDrafts({ folder, threadEntry: STAND_IN });
    const runs = new DraftRuns({ drafts: d, maxRunning: 1, maxStartCheckMs: 5000, host: { timeouts: { approvalMs: 20_000, closeMs: 2000 } } });
    t.after(() => runs.closeAll());
    assert.ok((await d.createDraft({ name: 'x', definition: V1, sample: {}, intent: 'make x', by: AGENT })).ok);
    assert.ok((await d.createDraft({ name: 'y', definition: counter({ id: 'com.example.y' }), intent: 'make y', by: AGENT })).ok);
    // y runs, so that starting x first stops y: the start waits for that before it calls the host.
    assert.ok((await d.exclusive('y', () => runs.open('y'))).ok);
    const hooked = d as unknown as Record<string, (...args: unknown[]) => unknown>;
    let landed = false;
    let timed = false;
    const once = (): void => {
      if (!landed) land(d.folder, V2);
      landed = true;
    };
    for (const [method, at] of [['copyForStart', 'copied'], ['timeStart', 'timed']] as const) {
      const real = hooked[method]!.bind(d);
      hooked[method] = async (...args: unknown[]) => {
        const r = await real(...args);
        if (args[0] === 'x') {
          if (method === 'timeStart') timed = true;
          if (point === at) once();
        }
        return r;
      };
    }
    const files = d.files.bind(d);
    // The last time a start reads the draft's paths is right before it calls the host, after the stop of y.
    (d as { files: Drafts['files'] }).files = (n) => {
      if (n === 'x' && point === 'about to start' && timed) once();
      return files(n);
    };
    const opened = await d.exclusive('x', () => runs.open('x'));
    assert.ok(opened.ok, JSON.stringify(opened).slice(0, 400));
    assert.ok(landed, 'version 2 landed during the start');
    assert.equal(opened.started, true);
    // The host loaded version 1, which was timed, and the record of the run says so.
    assert.deepEqual(runs.startedWith('x'), { digest: await digest(V1), key: runs.startedWith('x')!.key, version: '1.0.0' });
    // Version 2 is on disk now: the next open_app times it and finds it too slow, and the address truly serves version 1.
    const next = await d.exclusive('x', () => runs.open('x'));
    assert.ok(next.ok);
    assert.equal(next.current, false);
    assert.ok(next.note?.includes('This address serves the version that ran before') && next.note.includes('checking it took 7777 ms'), next.note);
    assert.equal(runs.startedWith('x')!.version, '1.0.0');
  });
}
