/**
 * What a person did is on disk once the page has its result: `written`
 * writes at once what waits for the delay of writes, and with
 * `writeBeforeResult` a page is sent the result of its message only after
 * that write.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { openAppData, runApp } from '../src/index.ts';
import { HeadlessPage, byId, counterDefinition, tempDir, writeApp } from './helpers.ts';

test('written writes at once what waits for the delay of writes, and writes nothing when nothing changed', async (t) => {
  const data = join(tempDir(t), 'data');
  const appId = 'com.example.written';
  const app = await openAppData(data, appId, { persistDelayMs: 60_000 });
  t.after(() => app.close());
  const state = join(data, 'apps', appId, 'state.json');
  await app.storage.save({ app: appId, instance: app.instance, scope: 'shared', person: '', device: '', entry: 'n' }, 'kept', null);
  assert.ok(!existsSync(state) || !readFileSync(state, 'utf8').includes('"kept"'), 'nothing is written before the delay');
  await app.written();
  assert.ok(readFileSync(state, 'utf8').includes('"kept"'));
  const before = statSync(state).mtimeMs;
  await app.written();
  assert.equal(statSync(state).mtimeMs, before);
});

test('with writeBeforeResult, the result of a press reaches the page only once the press is on disk', async (t) => {
  const dir = tempDir(t);
  const path = writeApp(dir, counterDefinition());
  const running = await runApp({ definition: path, data: join(dir, 'data'), writeBeforeResult: true, timeouts: { closeMs: 2000 } });
  t.after(() => running.close());
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  await page.ready();
  const state = join(dir, 'data', 'apps', 'com.example.hostcounter', 'state.json');
  for (let i = 1; i <= 3; i++) {
    assert.deepEqual(await page.session!.event(byId(page.tree(), 'bump').key, 'press', {}), { ok: true });
    // Read the moment the result arrived: the write that holds the press came first.
    assert.match(readFileSync(state, 'utf8'), new RegExp(`"count"\\],"value":${i},`));
  }
});
