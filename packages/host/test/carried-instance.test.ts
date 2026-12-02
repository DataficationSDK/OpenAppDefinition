/**
 * The same app with another part inside. The digest of an app leaves its
 * carried copies out, so a file can hand someone the same app with a
 * different copy of a part. What stands for "the same app as before" is the
 * app's digest together with the digest of every part it resolved, which an
 * instance records: a changed copy is an update of the instance, the new
 * request is asked while kept grants whose request did not change stay, and
 * nobody but the owner may make the update. A part that came with the file
 * is said to have come with it wherever its requests are shown.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { digestSync } from '@openappdefinition/core';
import type { Principal } from '@openappdefinition/runtime';
import { approveInTerminal, assembleHost, loadInstance, loadSource, openAppData, runApp } from '../src/index.ts';
import { HeadlessPage, addressOf, logger, tempDir } from './helpers.ts';
import { cardAskingMore, carriedTrip, tripApps } from './carried-fixture.ts';
import type { TripApps } from './carried-fixture.ts';

type T = { after(fn: () => void | Promise<void>): void };
const PEOPLE = [{ id: 'ana', name: 'Ana' }, { id: 'ben', name: 'Ben', roles: [] as string[] }];

/** The trip with a request of its own (telling others), so that a kept grant can be seen to stay. */
function tripWithGrant(card?: Record<string, unknown>): TripApps {
  const apps = tripApps();
  apps.trip['capabilities'] = { notify: { contract: 'core:notify', description: 'Tells people about the trip.', required: false } };
  apps.trip['grants'] = { tellMe: { capability: 'notify', scopes: ['notify.self', 'notify.others'], reason: 'Tells the others when the trip changes.', required: false } };
  if (card !== undefined) apps.card = card;
  return apps;
}

/** Writes a carried file alone into a new empty folder. */
async function carriedFile(t: T, apps: TripApps): Promise<string> {
  const path = join(tempDir(t), 'trip.oad.json');
  writeFileSync(path, JSON.stringify(await carriedTrip(apps), null, 2));
  return path;
}

function keyOf(r: { name: string; part: string[] }): string {
  return [...r.part, r.name].join('.');
}

test('a changed carried copy of a part is an update: the new request is asked, a kept grant stays, and a person who is not the owner is refused', async (t) => {
  const data = join(tempDir(t), 'data');
  const before = tripWithGrant();
  const first = await carriedFile(t, before);
  const after = tripWithGrant(cardAskingMore(before.card));
  const second = await carriedFile(t, after);
  // The same app by its digest; the part is another.
  assert.equal(digestSync(after.trip), digestSync(before.trip));
  assert.notEqual(digestSync(after.card), digestSync(before.card));

  // Ana sets the app up from the first file and allows its own request; Ben is a member.
  {
    const { log } = logger();
    const running = await runApp({ definition: first, data, sample: false, log, people: PEOPLE });
    const ana = await HeadlessPage.open(addressOf(running, 'ana'));
    const ask = await ana.nextRequest('approve');
    assert.deepEqual((ask['requests'] as { name: string; part: string[] }[]).map(keyOf), ['tellMe']);
    await ana.answer(ask['id'], { tellMe: {} });
    await ana.ready();
    const ben = await HeadlessPage.open(addressOf(running, 'ben'));
    await ben.ready();
    ben.close();
    ana.close();
    await running.close();
  }

  // Ben loads the second file: the instance would change what it runs, which only its owner may do.
  {
    const source = await loadSource({ definition: second, data, sample: false, people: PEOPLE });
    const store = await openAppData(source.dataDir, source.linked.definition.id);
    try {
      const assembled = assembleHost(source, store, { approver: { decide: async () => ({}) }, askOptional: 'load' });
      try {
        const ben = await loadInstance(assembled, source, store, { principal: source.people[1]!.principal as Principal });
        assert.equal(ben.ok, false);
        assert.equal(ben.ok ? '' : ben.error.code, 'instance.forbidden');
        assert.match(ben.ok ? '' : ben.error.message, /only the owner of this app instance may change the definition it runs/);
      } finally {
        assembled.dispose();
      }
    } finally {
      await store.close();
    }
  }

  // Ana runs the second file: an update, which asks the new request of the carried part, and only that.
  const { log } = logger();
  const running = await runApp({ definition: second, data, sample: false, log, people: PEOPLE });
  t.after(() => running.close());
  const ana = await HeadlessPage.open(addressOf(running, 'ana'));
  t.after(() => ana.close());
  const ask = await ana.nextRequest('approve');
  const requests = ask['requests'] as { name: string; part: string[]; partCarried?: boolean }[];
  assert.deepEqual(requests.map(keyOf), ['card.tellOthers'], 'only the new request; the kept grant of the app is not asked again');
  assert.equal(requests[0]!.partCarried, true, 'the page is told the part came with the file');
  assert.equal(ask['moment'], 'update');
  await ana.answer(ask['id'], { 'card.tellOthers': {} });
  assert.deepEqual(await running.ready, { ok: true });
});

test('the terminal says that a part that asks came with the file', async (t) => {
  const path = await carriedFile(t, tripWithGrant(cardAskingMore(tripApps().card)));
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on('data', (c: Buffer) => chunks.push(c));
  input.end('allow\n');
  const result = await approveInTerminal({ definition: path, data: join(tempDir(t), 'data'), sample: false, input, output });
  assert.equal(result.ok, true);
  const printed = Buffer.concat(chunks).toString('utf8');
  assert.match(printed, /Asked by the included app "card", which comes with this file, on its own behalf\./);
  // The app's own request names no part.
  assert.equal(printed.match(/which comes with this file/g)?.length, 1);
});
