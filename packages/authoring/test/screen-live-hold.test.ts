/**
 * While a step of the person's waits, the app does no other work, so the
 * page holds the app as it holds a paused one: its region is inert and
 * dimmed, and the notice with its buttons stays usable. The hold ends as
 * soon as no step waits, and a pause, an open sheet and a waiting step each
 * hold the app for their own reason: ending one never releases the app while
 * another still holds it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FAST_POLL_MS, PAUSE_CHECK_MS } from '../src/screen/live.ts';
import { PAUSED } from '../src/screen/words.ts';
import type { Sent } from './screen-frame-fakes.ts';
import { argsOf, asleep, livePage, pass, running, tree, trustedClick } from './screen-live-fakes.ts';
import type { LivePage } from './screen-live-fakes.ts';

type Live = LivePage & { answered: Set<unknown>; open(): Sent[]; reply(extra?: Record<string, unknown>): Promise<void>; sleeping(newest?: boolean): Promise<void> };

/** The page showing the app that runs, with a way to answer every call still open. */
async function live(t: { after(fn: () => Promise<void>): void }): Promise<Live> {
  const p = await livePage(t);
  const answered = new Set<unknown>();
  const open = (): Sent[] => p.calls().filter((c) => !answered.has(c.id));
  const reply = async (extra: Record<string, unknown> = {}): Promise<void> => {
    for (const c of open()) {
      answered.add(c.id);
      if (c.params?.['name'] !== 'app_view') {
        p.answer(c.id, { content: [], structuredContent: { oadApp: 1 } });
        continue;
      }
      const id = JSON.parse(String(argsOf(c).message ?? '{}')).id;
      p.answer(c.id, running({ ...(typeof id === 'number' ? { id, result: { ok: true } } : {}), ...extra }));
    }
    await pass(p);
  };
  const sleeping = async (newest = true): Promise<void> => {
    for (const c of open()) {
      answered.add(c.id);
      p.answer(c.id, asleep(newest));
    }
    await pass(p);
  };
  const c0 = p.calls()[0]!;
  answered.add(c0.id);
  p.answer(c0.id, running({ tree: tree(1) }));
  await pass(p, 20);
  await reply();
  return Object.assign(p, { answered, open, reply, sleeping });
}

function step(id: string, kind: unknown = 'pickFiles'): Record<string, unknown> {
  return { type: 'request', id, kind: 'interaction', request: { interaction: { kind } } };
}

/** A permission request as the host lists it. */
function approve(id: string): Record<string, unknown> {
  return {
    type: 'request',
    id,
    kind: 'approve',
    requests: [{ key: 'readThings', name: 'readThings', part: [], target: { capability: 'store', contract: 'org.openappdefinition.core:records', scopes: [{ name: 'records.read', description: 'Read records.', sensitivity: 'medium', consent: 'asked' }] }, reason: 'Read the records.', required: true, provider: { id: 'test.records' }, askedOf: { id: 'local-user', kind: 'person', name: 'You' }, personal: false, replaces: false, sensitivity: 'medium', traits: { background: false, egress: false }, code: false }],
    meta: { name: 'Tasks', description: '' },
    moment: 'load',
  };
}

const CHOOSE_WAITS = 'The app is waiting for you to choose a file. That cannot be done in the chat.';
const notice = (p: LivePage): string => (p.screen.chrome.notice.hidden ? '' : (p.screen.chrome.notice.textContent ?? ''));

/** The shell's own region for the app, inside its shadow root. */
function shellApp(p: LivePage): HTMLElement | null {
  const host = p.screen.chrome.region.querySelector('*') as HTMLElement | null;
  return (host?.shadowRoot?.querySelector('.oad-root > *:first-child') as HTMLElement | null) ?? null;
}

/** How the app is held: the page's region (inert, dimmed) and the shell's app (inert). */
function holds(p: LivePage): { region: boolean; dimmed: boolean; app: boolean } {
  const region = p.screen.chrome.region;
  return { region: region.hasAttribute('inert'), dimmed: region.hasAttribute('data-held'), app: shellApp(p)?.hasAttribute('inert') === true };
}

const HELD = { region: true, dimmed: true, app: true };
const FREE = { region: false, dimmed: false, app: false };
/** Under an open sheet: the app is inert, the region is not, so that the sheet in it can be answered. */
const UNDER_SHEET = { region: false, dimmed: false, app: true };

function sheetButton(p: LivePage, action: string): HTMLElement | null {
  const host = p.screen.chrome.region.querySelector('*') as HTMLElement | null;
  return (host?.shadowRoot ?? p.screen.chrome.region).querySelector(`.oad-sheet-dialog [data-action="${action}"]`);
}

const messages = (p: LivePage): Sent[] => p.callsOf('app_view').filter((c) => typeof argsOf(c).message === 'string');

test('while a step waits the app is held, listed again it stays held, and once the step is withdrawn it is free at once; the press that asked for the step is answered and nothing is sent again', async (t) => {
  const p = await live(t);
  assert.deepEqual(holds(p), FREE);
  const session = p.screen.live!.session!;
  let ended: { ok: boolean } | undefined;
  void session.event('/choose', 'press').then((r) => (ended = r));
  await pass(p);
  const press = p.open().find((c) => typeof argsOf(c).message === 'string')!;
  const id = JSON.parse(String(argsOf(press).message)).id as number;
  p.answered.add(press.id);
  p.answer(press.id, running({ id, waitsOnStep: true, host: [step('s1')] }));
  await pass(p);
  assert.deepEqual(ended, { ok: true }, 'the press that asked for the step is answered');
  assert.equal(notice(p), `${CHOOSE_WAITS}Open in browserCancel`);
  assert.deepEqual(holds(p), HELD, 'held while the step waits');
  const sent = messages(p).length;
  for (let i = 0; i < 3; i++) {
    await pass(p, FAST_POLL_MS);
    await p.reply({ host: [step('s1')] });
    assert.deepEqual(holds(p), HELD, 'an answer that lists the step again keeps the hold');
  }
  assert.equal(messages(p).length, sent, 'nothing is sent again');
  // Taken in the browser: the app withdraws it.
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [{ type: 'withdrawn', id: 's1' }] });
  assert.equal(notice(p), '');
  assert.deepEqual(holds(p), FREE, 'free once no step waits');
  assert.equal(messages(p).length, sent);
});

test('a step cancelled here frees the app as soon as the answer is taken, before any further answer of the tools', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [step('s1')] });
  assert.deepEqual(holds(p), HELD);
  trustedClick(p.button('Cancel')!);
  await pass(p);
  const a = p.callsOf('app_answer');
  assert.equal(a.length, 1);
  assert.deepEqual(holds(p), HELD, 'held while the answer is under way');
  p.answered.add(a[0]!.id);
  p.answer(a[0]!.id, { content: [], structuredContent: { oadApp: 1 } });
  await pass(p);
  assert.equal(notice(p), '');
  assert.deepEqual(holds(p), FREE, 'free at once');
});

test('a pause and a step together: the app is free only when both ended, whichever ends first', async (t) => {
  // The step ends first: a pause forgets it, and the pause still holds the app until the app runs again.
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [step('s1')] });
  assert.deepEqual(holds(p), HELD);
  await pass(p, FAST_POLL_MS);
  await p.sleeping();
  assert.deepEqual(holds(p), HELD, 'one answer that says paused leaves the step holding the app');
  await pass(p, PAUSE_CHECK_MS);
  await p.sleeping();
  assert.equal(notice(p), `${PAUSED}Open`);
  assert.deepEqual(holds(p), HELD, 'the pause holds it, the step forgotten');
  trustedClick(p.button('Open')!);
  await pass(p);
  await p.reply();
  assert.equal(notice(p), '');
  assert.deepEqual(holds(p), FREE, 'free once the pause ended too');

  // The pause ends first: the app runs again with the step still waiting, which keeps holding it.
  const q = await live(t);
  await pass(q, FAST_POLL_MS);
  await q.reply({ host: [step('s2')] });
  await pass(q, FAST_POLL_MS);
  await q.sleeping();
  await pass(q, PAUSE_CHECK_MS);
  await q.sleeping();
  assert.equal(notice(q), `${PAUSED}Open`);
  trustedClick(q.button('Open')!);
  await pass(q);
  await q.reply({ host: [step('s2')] });
  assert.equal(notice(q), `${CHOOSE_WAITS}Open in browserCancel`);
  assert.deepEqual(holds(q), HELD, 'the end of the pause does not release the app while the step waits');
  await pass(q, FAST_POLL_MS);
  await q.reply({ host: [{ type: 'withdrawn', id: 's2' }] });
  assert.deepEqual(holds(q), FREE);

  // The step ends while one answer said paused, and the app then runs: free.
  const r = await live(t);
  await pass(r, FAST_POLL_MS);
  await r.reply({ host: [step('s3')] });
  await pass(r, FAST_POLL_MS);
  await r.sleeping();
  assert.deepEqual(holds(r), HELD);
  await pass(r, PAUSE_CHECK_MS);
  await r.reply({ host: [{ type: 'withdrawn', id: 's3' }] });
  assert.deepEqual(holds(r), FREE);
});

test('a sheet and a step together: the app is free only when both ended, whichever ends first, and the sheet can be answered over the step', async (t) => {
  // The step first, then a sheet over it; the sheet ends first.
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [step('s1')] });
  assert.deepEqual(holds(p), HELD);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [step('s1'), approve('q1')] });
  assert.ok(sheetButton(p, 'decline'), 'the sheet is shown');
  assert.deepEqual(holds(p), UNDER_SHEET, 'the app is inert under the sheet, and the sheet is not');
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [step('s1'), { type: 'withdrawn', id: 'q1' }] });
  assert.equal(sheetButton(p, 'decline'), null);
  assert.deepEqual(holds(p), HELD, 'the end of the sheet does not release the app while the step waits');
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [{ type: 'withdrawn', id: 's1' }] });
  assert.deepEqual(holds(p), FREE);

  // The sheet first, then the step; the step ends first.
  const q = await live(t);
  await pass(q, FAST_POLL_MS);
  await q.reply({ host: [approve('q2')] });
  assert.ok(sheetButton(q, 'decline'));
  assert.deepEqual(holds(q), UNDER_SHEET);
  await pass(q, FAST_POLL_MS);
  await q.reply({ host: [approve('q2'), step('s2')] });
  assert.deepEqual(holds(q), UNDER_SHEET, 'the sheet stays answerable while the step waits');
  await pass(q, FAST_POLL_MS);
  await q.reply({ host: [approve('q2'), { type: 'withdrawn', id: 's2' }] });
  assert.ok(sheetButton(q, 'decline'), 'the sheet is still shown');
  assert.deepEqual(holds(q), UNDER_SHEET, 'the end of the step does not release the app under the sheet');
  await pass(q, FAST_POLL_MS);
  await q.reply({ host: [{ type: 'withdrawn', id: 'q2' }] });
  assert.deepEqual(holds(q), FREE);
});

test('a run left while a step waits leaves the app free for the next run, and a step of the next run holds it again', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [step('s1')] });
  assert.deepEqual(holds(p), HELD);
  // The app was started again: a new run, with a session of its own.
  await pass(p, FAST_POLL_MS);
  await p.reply({ epoch: 'e2', tree: tree(1, null, 'Again') });
  await pass(p, FAST_POLL_MS);
  await p.reply({ epoch: 'e2' });
  assert.equal(notice(p), '');
  assert.deepEqual(holds(p), FREE, 'free for the next run');
  await pass(p, FAST_POLL_MS);
  await p.reply({ epoch: 'e2', host: [step('s2')] });
  assert.deepEqual(holds(p), HELD);
  // A new session begun for the same run (a call refused as the app was being started again) keeps the hold.
  await pass(p, FAST_POLL_MS);
  const c = p.open()[0]!;
  p.answered.add(c.id);
  p.answer(c.id, { isError: true, content: [], structuredContent: { oadApp: 1, refused: 'stopping', message: 'The app is being started again.' } });
  await pass(p);
  assert.deepEqual(holds(p), HELD, 'a new session does not release the app while the step waits');
});

test('a frame folded by a newer one while a step waits holds nothing; shown here again, it is held only while the next answer still lists the step', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [step('s1')] });
  assert.deepEqual(holds(p), HELD);
  await pass(p, FAST_POLL_MS);
  await p.reply({ newest: false, host: [step('s1')] });
  assert.equal(p.screen.live!.shows, 'folded');
  assert.equal(holds(p).region, false);
  assert.equal(holds(p).app, false);
  // The step was taken in the browser while this frame was folded, and the newer frame was told of it.
  p.button('Show here')!.click();
  await pass(p);
  await p.reply({ newest: false });
  assert.equal(notice(p), '');
  assert.deepEqual(holds(p), FREE, 'a step no answer lists any more does not hold the app');
  // A second frame like it, whose step still waits when it is shown again.
  const q = await live(t);
  await pass(q, FAST_POLL_MS);
  await q.reply({ host: [step('s2')] });
  await pass(q, FAST_POLL_MS);
  await q.reply({ newest: false, host: [step('s2')] });
  q.button('Show here')!.click();
  await pass(q);
  await q.reply({ newest: false, host: [step('s2')] });
  assert.equal(notice(q), `${CHOOSE_WAITS}Open in browserCancel`);
  assert.deepEqual(holds(q), HELD);
});
