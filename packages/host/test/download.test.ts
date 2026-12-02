/**
 * Saving the app's definition from the browser page: offered in App info to
 * the owner alone, and answered to the owner alone as an ordinary download
 * from the host, under the same check of the address as every request of
 * the page. Everyone else is offered nothing and given the host's ordinary
 * refusal.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runApp } from '../src/index.ts';
import { HeadlessPage, addressOf, counterDefinition, logger, raw, shape, tempDir, writeApp } from './helpers.ts';

const ANA = { id: 'ana', name: 'Ana' };
const BEN = { id: 'ben', name: 'Ben', roles: [] as string[] };

test('the owner is offered the definition under the app id\'s name and saves it as a file; a member is offered nothing and refused as at an unknown address', async (t) => {
  const dir = tempDir(t);
  const definition = counterDefinition();
  const path = writeApp(dir, definition);
  const { log } = logger();
  const running = await runApp({ definition: path, data: join(dir, 'data'), log, people: [ANA, BEN] });
  t.after(() => running.close());
  const ana = await HeadlessPage.open(addressOf(running, 'ana'));
  t.after(() => ana.close());
  await ana.answer((await ana.nextRequest('approve'))['id'], { tellMe: {} });
  await ana.ready();
  const ben = await HeadlessPage.open(addressOf(running, 'ben'));
  t.after(() => ben.close());
  await ben.ready();

  const offered = await ana.info('download');
  assert.equal(offered.status, 200);
  assert.deepEqual(offered.value, { name: 'com.example.hostcounter.oad.json', included: 0 });
  const port = Number(new URL(running.url).port);
  const anaPath = new URL(addressOf(running, 'ana')).pathname;
  const file = await raw(port, { path: `${anaPath}download` });
  assert.equal(file.status, 200);
  assert.equal(file.headers['content-type'], 'application/json; charset=utf-8');
  assert.match(String(file.headers['content-disposition']), /^attachment; filename="com\.example\.hostcounter\.oad\.json"/);
  assert.equal(file.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(file.body), definition);

  // A member: no part to read, and the download answered as anything unknown is.
  const notOffered = await ben.info('download');
  const unknownPart = await ben.info('no-such-part');
  assert.equal(notOffered.status, 400);
  assert.deepEqual(notOffered, unknownPart);
  const benPath = new URL(addressOf(running, 'ben')).pathname;
  const refused = await raw(port, { path: `${benPath}download` });
  const unknown = await raw(port, { path: `/${'x'.repeat(43)}/download` });
  assert.equal(refused.status, 404);
  assert.deepEqual(shape(refused), shape(unknown));
  assert.equal(refused.body.includes('counter'), false);
  // Another method, or more after the name, is no download either.
  assert.equal((await raw(port, { method: 'POST', path: `${anaPath}download`, headers: { 'content-type': 'application/json' }, body: '{}' })).status, 404);
  assert.equal((await raw(port, { path: `${anaPath}download/x` })).status, 404);
});
