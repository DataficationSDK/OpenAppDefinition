/**
 * The position and the clipboard of the person's own device, asked of a
 * page of theirs that said it can, with pages played by stand-ins: which
 * page is asked, what travels to it, and which answers are refused.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { clipboardProvider, coarsen, locationProvider } from '@openappdefinition/providers';
import { DEVICE_WORDS, HostRequests, pageDevices, runApp } from '../src/index.ts';
import type { RunOptions, RunningApp } from '../src/index.ts';
import { HeadlessPage, addressOf, byId, openAllowing, tempDir, writeApp } from './helpers.ts';
import { COPIED, deviceApp } from './device-app.ts';
import type { HostMessage } from './helpers.ts';

const ALL = { position: true, clipboardWrite: true, clipboardRead: true };

async function start(t: Parameters<typeof tempDir>[0], options: Partial<RunOptions> = {}): Promise<{ running: RunningApp; ana: HeadlessPage; ben: HeadlessPage }> {
  const dir = tempDir(t);
  const running = await runApp({ definition: writeApp(dir, deviceApp()), data: join(dir, 'data'), people: [{ id: 'ana', name: 'Ana' }, { id: 'ben', name: 'Ben' }], ...options });
  t.after(() => running.close());
  const ana = await openAllowing(addressOf(running, 'ana'));
  t.after(() => ana.close());
  const ben = await openAllowing(addressOf(running, 'ben'));
  t.after(() => ben.close());
  return { running, ana, ben };
}

/** The page says what its browser lets it do, as the page's script does once its stream is connected. */
async function say(page: HeadlessPage, can: Record<string, unknown>): Promise<void> {
  const r = await page.post(`device/${page.connection}`, JSON.stringify(can));
  assert.equal(r.status, 204, r.body);
}

/** The questions a page answered, or tried to: a withdrawal may arrive after the answer's response. */
const handled = new Set<unknown>();

/** An answer from a page, over the connection it names, as the page's script sends it. */
async function reply(page: HeadlessPage, id: unknown, answer: unknown, connection = page.connection): Promise<number> {
  handled.add(id);
  return (await page.post('answer', JSON.stringify({ id, answer, connection }))).status;
}

/** The next question to the device a page has not answered yet. */
async function nextQuestion(page: HeadlessPage): Promise<HostMessage> {
  const open = (): HostMessage[] => page.open('device').filter((m) => !handled.has(m['id']));
  await page.waitFor(() => open().length > 0, 10_000, 'a question to the device');
  return open()[0]!;
}

/** How many presses the app ran for this page's person. */
function tries(page: HeadlessPage): number {
  return Number(line(page, 'tries').slice(6));
}

/** Presses a button and waits until the app's tree after the press shows `test`. */
async function pressUntil(page: HeadlessPage, id: string, test: () => boolean): Promise<void> {
  const before = tries(page);
  await press(page, id);
  await page.treeWhere(() => tries(page) > before && test());
}

function line(page: HeadlessPage, id: string): string {
  return String(byId(page.tree(), id).props['value']);
}

function press(page: HeadlessPage, id: string): Promise<unknown> {
  return page.session!.event(byId(page.tree(), id).key, 'press', {});
}

function deviceRequests(page: HeadlessPage): HostMessage[] {
  return page.host.filter((m) => m.type === 'request' && m['kind'] === 'device');
}

test('a page that says it can is asked for the position, only with the accuracy flag, and an approximate answer reaches the app coarse', async (t) => {
  const { ana } = await start(t);
  await say(ana, ALL);
  const pressed = press(ana, 'locate');
  const req = await nextQuestion(ana);
  assert.deepEqual(req['device'], { what: 'position', highAccuracy: false }, 'the page learns nothing of the precision but the flag');
  assert.deepEqual(req['app'], { name: 'Whereabouts' });
  assert.equal(req['agent'], null);
  assert.equal(await reply(ana, req['id'], { latitude: 51.50135, longitude: -0.14189, accuracy: 12, altitude: 30, extra: 'dropped' }), 204);
  assert.deepEqual(await pressed, { ok: true });
  const coarse = coarsen({ latitude: 51.50135, longitude: -0.14189, accuracy: 12 });
  await ana.treeWhere(() => line(ana, 'here') === `here ${coarse.latitude} ${coarse.longitude} ${coarse.accuracy}`);
  assert.notEqual(coarse.latitude, 51.50135, 'the app never sees the measured position');

  const precise = press(ana, 'precise');
  const req2 = await nextQuestion(ana);
  assert.deepEqual(req2['device'], { what: 'position', highAccuracy: true });
  assert.equal(await reply(ana, req2['id'], { latitude: 51.50135, longitude: -0.14189, accuracy: 12 }), 204);
  assert.deepEqual(await precise, { ok: true });
  await ana.treeWhere(() => line(ana, 'here') === 'here 51.50135 -0.14189 12');
});

test('copying and pasting go to the page and back, and the app is told when the person cancels or the browser refuses', async (t) => {
  const { ana } = await start(t);
  await say(ana, ALL);
  const copied = press(ana, 'copy');
  const req = await nextQuestion(ana);
  assert.deepEqual(req['device'], { what: 'copy', text: COPIED });
  assert.equal(await reply(ana, req['id'], { done: true }), 204);
  await copied;
  await ana.treeWhere(() => line(ana, 'copied') === 'copied yes');

  const pasted = press(ana, 'paste');
  const req2 = await nextQuestion(ana);
  assert.deepEqual(req2['device'], { what: 'paste', max: 1024 * 1024 });
  assert.equal(await reply(ana, req2['id'], { done: true, text: 'from the device' }), 204);
  await pasted;
  await ana.treeWhere(() => line(ana, 'pasted') === 'pasted from the device');

  const cancelled = press(ana, 'copy');
  const req3 = await nextQuestion(ana);
  assert.equal(await reply(ana, req3['id'], { failed: 'cancelled' }), 204);
  await cancelled;
  await ana.treeWhere(() => line(ana, 'problem') === `problem capability.failed clipboard.write failed: ${DEVICE_WORDS.copyCancelled}`);

  const refused = press(ana, 'locate');
  const req4 = await nextQuestion(ana);
  assert.equal(await reply(ana, req4['id'], { failed: 'refused' }), 204);
  await refused;
  await ana.treeWhere(() => line(ana, 'problem').startsWith('problem capability.unavailable') && line(ana, 'problem').endsWith(DEVICE_WORDS.positionRefused));

  const none = press(ana, 'locate');
  const req5 = await nextQuestion(ana);
  assert.equal(await reply(ana, req5['id'], { failed: 'none' }), 204);
  await none;
  await ana.treeWhere(() => line(ana, 'problem') === `problem capability.failed location.current failed: ${DEVICE_WORDS.noPosition}`);
});

test("a page that says nothing is never asked, and another person's page is never asked: the call fails at once as unavailable", async (t) => {
  const { ana, ben } = await start(t);
  // Ben's page can do everything; Ana's says nothing.
  await say(ben, ALL);
  for (const [id, what] of [['locate', 'position'], ['copy', 'clipboardWrite'], ['paste', 'clipboardRead']] as const) {
    const began = Date.now();
    await pressUntil(ana, id, () => line(ana, 'problem').startsWith('problem capability.unavailable') && line(ana, 'problem').endsWith(DEVICE_WORDS.noPage[what]));
    assert.ok(Date.now() - began < 5000, 'no page is waited for');
  }
  assert.equal(deviceRequests(ana).length, 0, 'a page that said nothing is never asked');
  assert.equal(deviceRequests(ben).length, 0, "another person's page is never asked");
  // A page that says it can do something else is not asked for this.
  await say(ana, { position: false, clipboardWrite: true, clipboardRead: 'yes' });
  await pressUntil(ana, 'paste', () => line(ana, 'problem').endsWith(DEVICE_WORDS.noPage.clipboardRead));
  assert.equal(deviceRequests(ana).length, 0);
});

test('an answer out of range, of the wrong shape, too long, from another page or late is refused', async (t) => {
  const { ana, ben } = await start(t, { timeouts: { interactionMs: 1500 } });
  await say(ana, ALL);
  await say(ben, ALL);
  const bad = async (id: string, answer: unknown, words: string): Promise<void> => {
    const before = tries(ana);
    const pressed = press(ana, id);
    const req = await nextQuestion(ana);
    assert.equal(await reply(ana, req['id'], answer), 204);
    await pressed;
    await ana.treeWhere(() => tries(ana) > before && line(ana, 'problem').endsWith(words), 10_000);
  };
  await bad('locate', { latitude: 91, longitude: 0, accuracy: 5 }, DEVICE_WORDS.badAnswer);
  await bad('locate', { latitude: 10, longitude: -180.5, accuracy: 5 }, DEVICE_WORDS.badAnswer);
  await bad('locate', { latitude: 10, longitude: 10, accuracy: -1 }, DEVICE_WORDS.badAnswer);
  await bad('locate', { latitude: 10, longitude: 10 }, DEVICE_WORDS.badAnswer);
  await bad('locate', { latitude: '10', longitude: 10, accuracy: 3 }, DEVICE_WORDS.badAnswer);
  await bad('locate', [10, 10, 3], DEVICE_WORDS.badAnswer);
  await bad('copy', { done: 'yes' }, DEVICE_WORDS.badAnswer);
  await bad('paste', { done: true, text: 42 }, DEVICE_WORDS.badAnswer);
  // Longer than the clipboard provider takes: refused, although the body that carries it is let in.
  await bad('paste', { done: true, text: 'x'.repeat(1024 * 1024 + 1) }, DEVICE_WORDS.tooLong);
  await bad('paste', { failed: 'long' }, DEVICE_WORDS.tooLong);
  assert.ok(!line(ana, 'pasted').includes('xxxx'), 'text too long never reached the app');

  // Ben cannot answer what was asked of Ana's page, nor can another connection answer it.
  const pressed = press(ana, 'locate');
  const req = await nextQuestion(ana);
  assert.equal(await reply(ben, req['id'], { latitude: 1, longitude: 1, accuracy: 1 }), 409);
  assert.equal(await reply(ana, req['id'], { latitude: 1, longitude: 1, accuracy: 1 }, 'not-a-connection'), 409);
  assert.equal(await reply(ana, req['id'], { latitude: 1, longitude: 1, accuracy: 1 }, ben.connection), 409);
  // Not answered in time: the call fails, and an answer after it ended is dropped.
  await pressed;
  await ana.treeWhere(() => line(ana, 'problem').endsWith(DEVICE_WORDS.noAnswer), 10_000);
  assert.equal(await reply(ana, req['id'], { latitude: 1, longitude: 1, accuracy: 1 }), 409);
  assert.ok(!line(ana, 'here').startsWith('here 1 '), 'the late answer never reached the app');
});

test('with two pages of one person, the one they acted in last that can is asked, and a page that closes ends its question', async (t) => {
  const { running, ana } = await start(t);
  const second = await HeadlessPage.open(addressOf(running, 'ana'));
  t.after(() => second.close());
  await second.ready();
  await say(ana, ALL);
  await say(second, ALL);
  // Acting in the second page: it is asked.
  const one = press(second, 'locate');
  const req = await nextQuestion(second);
  assert.equal(deviceRequests(ana).length, 0, 'only the one page is asked');
  assert.equal(await reply(second, req['id'], { latitude: 1, longitude: 2, accuracy: 3 }), 204);
  await one;
  // Acting in the first page: it is asked now.
  const two = press(ana, 'copy');
  const req2 = await nextQuestion(ana);
  assert.equal(deviceRequests(second).length, 1);
  assert.equal(await reply(ana, req2['id'], { done: true }), 204);
  await two;
  // A page that cannot do what is asked is passed over, whoever acted last.
  await say(ana, { position: false, clipboardWrite: false, clipboardRead: false });
  const three = press(ana, 'paste');
  const req3 = await nextQuestion(second);
  assert.equal(deviceRequests(ana).length, 1);
  // The page asked goes away: its question ends at once, and no other page answers for it.
  second.close();
  await three;
  await ana.treeWhere(() => line(ana, 'problem').endsWith(DEVICE_WORDS.noAnswer));
  assert.ok(req3['id'] !== undefined);
});

test('an agent acting for a person asks only that person\'s page', async (t) => {
  const dir = tempDir(t);
  const running = await runApp({ definition: writeApp(dir, deviceApp()), data: join(dir, 'data'), agent: { for: 'ben', id: 'bens-helper', name: 'Helper' }, people: [{ id: 'ana', name: 'Ana' }, { id: 'ben', name: 'Ben' }] });
  t.after(() => running.close());
  const ana = await openAllowing(addressOf(running, 'ana'));
  t.after(() => ana.close());
  const ben = await openAllowing(addressOf(running, 'ben'));
  t.after(() => ben.close());
  await say(ana, ALL);
  await say(ben, ALL);
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(running.agent!.url), { requestInit: { headers: { Authorization: `Bearer ${running.agent!.token}` } } }));
  t.after(() => client.close());
  const called = client.callTool({ name: 'locate', arguments: {} });
  const req = await nextQuestion(ben);
  assert.deepEqual(req['agent'], { id: 'bens-helper', name: 'Helper' }, 'the page can say which agent started it');
  assert.equal(deviceRequests(ana).length, 0, "the owner's page is never asked for the member's device");
  assert.equal(await reply(ben, req['id'], { latitude: 1, longitude: 2, accuracy: 3 }), 204);
  assert.notEqual((await called).isError, true);
});

test('the clipboard kept in memory is used only when asked for, and offline the device still answers', async (t) => {
  const { running, ana } = await start(t, { clipboard: 'memory' });
  await say(ana, ALL);
  await press(ana, 'copy');
  await ana.treeWhere(() => line(ana, 'copied') === 'copied yes');
  await press(ana, 'paste');
  await ana.treeWhere(() => line(ana, 'pasted') === `pasted ${COPIED}`);
  assert.equal(deviceRequests(ana).length, 0, 'the page is not asked for the clipboard kept in memory');
  // The position is still the device's, and still answered while offline.
  running.setOnline(false);
  const pressed = press(ana, 'precise');
  const req = await nextQuestion(ana);
  assert.equal(await reply(ana, req['id'], { latitude: 4, longitude: 5, accuracy: 6 }), 204);
  await pressed;
  await ana.treeWhere(() => line(ana, 'here') === 'here 4 5 6');
  await assert.rejects(runApp({ definition: 'x.oad.json', clipboard: 'host' as never }), /clipboard must be "device" or "memory"/);
});

test('by default the clipboard is the device\'s, offline too, and not one kept by the host', async (t) => {
  const { running, ana } = await start(t);
  // Nothing said yet: nothing to copy to, and nothing copied is kept anywhere.
  await press(ana, 'copy');
  await ana.treeWhere(() => line(ana, 'problem').endsWith(DEVICE_WORDS.noPage.clipboardWrite));
  await say(ana, ALL);
  running.setOnline(false);
  const pasted = press(ana, 'paste');
  const req = await nextQuestion(ana);
  assert.equal(await reply(ana, req['id'], { done: true, text: null }), 204);
  await pasted;
  await ana.treeWhere(() => line(ana, 'pasted') === 'pasted nothing');
});

test('the device questions end with the call: an aborted call withdraws its question and a later answer is refused', async () => {
  const sent: { page: string; message: Record<string, unknown> }[] = [];
  const requests = new HostRequests({ maxPending: 4, connected: () => 1, send: () => {}, sendTo: (_person, page, message) => (sent.push({ page, message }), page === 'p1'), log: () => {} });
  const devices = pageDevices({ requests, pageFor: (person) => (person === 'ana' ? 'p1' : undefined), appName: 'Whereabouts', timeoutMs: 60_000, maxText: 10, log: () => {} });
  const provider = locationProvider({ source: devices.source });
  const app = { id: 'com.example.a', instance: 'i' };
  const instance = await provider.connect({}, { app, alias: 'location' });
  const ana = { id: 'ana', kind: 'person' as const, roles: [], onBehalfOf: null };
  const controller = new AbortController();
  const call = instance.call('current', { precision: 'precise' }, { principal: ana, person: { id: 'ana', name: 'Ana' }, signal: controller.signal } as never);
  for (let i = 0; i < 100 && !sent.some((s) => s.message['type'] === 'request'); i++) await new Promise((r) => setTimeout(r, 5));
  const asked = sent.find((s) => s.message['type'] === 'request')!;
  assert.equal(asked.page, 'p1');
  controller.abort();
  await assert.rejects(Promise.resolve(call));
  assert.ok(sent.some((s) => s.message['type'] === 'withdrawn' && s.message['id'] === asked.message['id']), 'the page is told the question ended');
  assert.equal(requests.answer('ana', asked.message['id'], { latitude: 1, longitude: 1, accuracy: 1 }, 'p1'), false, 'a late answer is dropped');

  // A page that is not connected any more refuses at once.
  const gone = pageDevices({ requests, pageFor: () => 'p2', appName: 'Whereabouts', timeoutMs: 60_000, maxText: 10, log: () => {} });
  await assert.rejects(gone.source({ precision: 'approximate', person: { id: 'ana', name: 'Ana' }, app, alias: 'location', principal: ana as never, signal: undefined }), (e: Error) => e.message === DEVICE_WORDS.noAnswer);

  // Text longer than the provider allows never travels.
  const clip = await clipboardProvider({ clipboard: devices.clipboard, maxText: 10 }).connect({}, { app, alias: 'clipboard' });
  const before = sent.length;
  await assert.rejects(Promise.resolve(clip.call('write', { text: 'x'.repeat(11) }, { principal: ana, person: { id: 'ana', name: 'Ana' } } as never)), /longer than 10/);
  await assert.rejects(devices.clipboard.write('x'.repeat(11), { app, person: { id: 'ana', name: 'Ana' }, principal: ana as never, signal: undefined }) as Promise<boolean>);
  assert.equal(sent.length, before, 'nothing was sent to the page');
  requests.close();
});

test('a page that says what it can do in the address of its stream is asked by what the app does as it opens, also when it opens again with nothing left to allow', async (t) => {
  const dir = tempDir(t);
  const running = await runApp({ definition: writeApp(dir, deviceApp({ atOpen: true })), data: join(dir, 'data'), timeouts: { pageGraceMs: 0 } });
  t.after(() => running.close());
  const url = addressOf(running, running.people[0]!.id);
  const answerOpening = async (page: HeadlessPage, latitude: number): Promise<void> => {
    const req = await nextQuestion(page);
    assert.deepEqual(req['device'], { what: 'position', highAccuracy: false });
    assert.equal(await reply(page, req['id'], { latitude, longitude: 10, accuracy: 5 }), 204);
    const coarse = coarsen({ latitude, longitude: 10, accuracy: 5 });
    await page.ready();
    await page.treeWhere(() => line(page, 'here') === `here ${coarse.latitude} ${coarse.longitude} ${coarse.accuracy}`);
  };

  // The first time the sheet is answered before the app opens; the page never says anything after its stream's address.
  const first = await HeadlessPage.open(url, 'position');
  t.after(() => first.close());
  await first.waitFor(() => first.open('approve').length > 0, 20_000, 'the sheet');
  for (const req of first.open('approve')) {
    const answer: Record<string, unknown> = {};
    for (const r of req['requests'] as { key: string }[]) answer[r.key] = {};
    await first.answer(req['id'], answer);
  }
  await answerOpening(first, 20);
  first.close();

  // The second time nothing is left to allow, so the app opens, and asks, the moment the stream is there.
  const second = await HeadlessPage.open(url, 'position+copy');
  t.after(() => second.close());
  await answerOpening(second, 40);

  // What it did not say it is not asked.
  await pressUntil(second, 'paste', () => line(second, 'problem').includes(DEVICE_WORDS.noPage.clipboardRead));
  assert.equal(second.open('device').filter((m) => !handled.has(m['id'])).length, 0);
});

test('a stream whose address says anything but position, copy and paste, each once, is not found', async (t) => {
  const { running } = await start(t);
  const url = addressOf(running, 'ana');
  for (const says of ['everything', 'position+position', 'position+', '+copy', 'constructor', 'position+copy+paste+position', 'Position']) {
    await assert.rejects(HeadlessPage.open(url, says), /answered 404/, says);
  }
  const page = await HeadlessPage.open(url, 'paste+position+copy');
  page.close();
});
