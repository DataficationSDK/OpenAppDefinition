import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createNodeCodeRunner, runApp } from '../src/index.ts';
import { HeadlessPage, byId, counterDefinition, countText, tempDir, writeApp } from './helpers.ts';

test('a code module that never returns does not stop the server from answering', async (t) => {
  const dir = tempDir(t);
  const running = await runApp({ definition: writeApp(dir, counterDefinition()), data: join(dir, 'data') });
  t.after(() => running.close());
  const page = await HeadlessPage.open(running.url);
  t.after(() => page.close());
  await page.ready();
  const s = page.session!;
  // The person turns running the module on in App info, which shows the sheet.
  const turnedOn = page.info('setPermission', { key: 'spinning', on: true });
  const req = await page.nextRequest('approve');
  assert.equal(await page.answer(req['id'], { spinning: {} }), 204);
  assert.deepEqual((await turnedOn).value, { ok: true });
  const startedAt = Date.now();
  const spinning = s.event(byId(page.tree(), 'spin').key, 'press', {});
  // While the module spins (its limit is 1500 ms), other requests are answered at once.
  await new Promise((r) => setTimeout(r, 100));
  for (let i = 0; i < 5; i++) {
    const before = Date.now();
    const r = await page.info('permissions');
    assert.equal(r.status, 200);
    assert.ok(Date.now() - before < 500, `answered in ${Date.now() - before} ms while the module runs`);
  }
  assert.ok(Date.now() - startedAt < 1500, 'the requests above were answered while the module was still running');
  assert.deepEqual(await spinning, { ok: true });
  await page.treeWhere((tree) => byId(tree, 'note').props['value'] === 'code.limit', 15_000);
  // The app keeps working afterwards.
  await s.event(byId(page.tree(), 'bump').key, 'press', {});
  await page.treeWhere((tree) => countText(tree) === 'Count 1');
});

test('the code runner runs modules off the main thread and recovers from one that never ends', async () => {
  const runner = createNodeCodeRunner({ graceMs: 200 });
  try {
    assert.equal(await runner.run({ runtime: 'js', source: 'export default function ({ n }) { return n * 2; }' }, { n: 21 }), 42);
    let ticks = 0;
    const timer = setInterval(() => ticks++, 10);
    const err = await runner.run({ runtime: 'js', source: 'export default function () { for (;;) {} }' }, {}, { timeMs: 300 }).catch((e: unknown) => e);
    clearInterval(timer);
    assert.equal((err as { code?: string }).code, 'code.limit');
    assert.ok(ticks >= 10, `the main thread kept running (${ticks} ticks)`);
    assert.equal(await runner.run({ runtime: 'js', source: 'export default function () { return "after"; }' }, {}), 'after');
  } finally {
    runner.dispose();
  }
});
