/**
 * What the page shows besides the app that runs (folded, paused, held back)
 * and what the host asks the person: the permission sheet, answered only by
 * the person's own press, the steps the page cannot take, and what was too
 * large to carry.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVATION_DELAY_MS } from '@openappdefinition/web';
import { ANSWER_DELAY_MS } from '../src/screen/bridge.ts';
import { ASLEEP_POLL_MS, FAST_POLL_MS, PAUSE_CHECK_MS, SLOW_POLL_MS } from '../src/screen/live.ts';
import { NOTICE_PRESS_MS } from '../src/screen/frame.ts';
import { ASK_NOT_SHOWN, LIVE_PART_TOO_LARGE, NEWER_SHOWN, NO_LONGER_WAITING, NOT_CURRENT, PAUSED } from '../src/screen/words.ts';
import { TEST_KEY } from './screen-frame-fakes.ts';
import type { Sent } from './screen-frame-fakes.ts';
import { argsOf, asleep, livePage, pass, refused, running, tree, trustedClick } from './screen-live-fakes.ts';
import type { LivePage } from './screen-live-fakes.ts';

type Live = LivePage & { answered: Set<unknown>; open(): Sent[]; reply(extra?: Record<string, unknown>): Promise<void> };

/** The page showing the app that runs, with a way to answer every call still open. */
async function live(t: { after(fn: () => Promise<void>): void }, first: Record<string, unknown> = {}): Promise<Live> {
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
  const c0 = p.calls()[0]!;
  answered.add(c0.id);
  p.answer(c0.id, running({ tree: tree(1), ...first }));
  await pass(p, 20);
  await reply();
  return Object.assign(p, { answered, open, reply });
}

const polls = (p: LivePage): Sent[] => p.callsOf('app_view').filter((c) => argsOf(c).message === undefined);
const notice = (p: LivePage): string => p.screen.chrome.notice.hidden ? '' : (p.screen.chrome.notice.textContent ?? '');

test('a frame told a newer one shows the app folds to one line, stops asking, and Show here makes it live again at the ordinary pace', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ newest: false });
  assert.equal(notice(p), `${NEWER_SHOWN}Show here`);
  assert.equal(p.screen.chrome.region.hidden, true);
  assert.equal(p.screen.live!.shows, 'folded');
  const asked = polls(p).length;
  await pass(p, 60_000);
  assert.equal(polls(p).length, asked, 'a folded frame asks nothing');
  p.button('Show here')!.click();
  await pass(p);
  assert.equal(polls(p).length, asked + 1, 'it asks at once');
  assert.equal(p.screen.chrome.region.hidden, false);
  // Still not the newest, it stays shown now, at the pace of a frame the person uses: once a second.
  await p.reply({ newest: false });
  assert.equal(notice(p), '');
  const after = polls(p).length;
  for (let i = 0; i < 20; i++) {
    await pass(p, 500);
    await p.reply({ newest: false });
  }
  assert.equal(polls(p).length - after, 10_000 / FAST_POLL_MS);
});

/** Answers the one call still open as the tools answer for an app that does not run. */
async function sleeping(p: Live, newest = true): Promise<void> {
  const open = p.open();
  assert.equal(open.length, 1, 'one call is open');
  p.answered.add(open[0]!.id);
  p.answer(open[0]!.id, asleep(newest));
  await pass(p);
}

test('a frame told twice in a row that the app does not run says it is paused; Open asks with start only for the person\'s own press', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await sleeping(p);
  await pass(p, PAUSE_CHECK_MS);
  await sleeping(p);
  assert.equal(notice(p), `${PAUSED}Open`);
  assert.equal(p.screen.live!.shows, 'paused');
  // It looks paused: the app's region is held, inert and dimmed.
  const region = p.screen.chrome.region;
  assert.equal(region.hasAttribute('inert'), true);
  assert.equal(region.hasAttribute('data-held'), true);
  p.button('Open')!.click();
  await pass(p);
  const plain = p.open().at(-1)!;
  assert.equal(argsOf(plain).start, undefined, 'a press the page made itself does not start the app');
  p.answered.add(plain.id);
  p.answer(plain.id, asleep());
  await pass(p);
  trustedClick(p.button('Open')!);
  await pass(p);
  const woke = p.open().at(-1)!;
  assert.equal(argsOf(woke).start, true);
  // The app was started again: a new run, so a new session.
  p.answered.add(woke.id);
  p.answer(woke.id, running({ epoch: 'e2', tree: tree(1, null, 'Again') }));
  await pass(p);
  assert.equal(notice(p), '');
  assert.equal(region.hasAttribute('inert'), false, 'released when the app opens again');
  assert.equal(region.hasAttribute('data-held'), false);
  const hello = p.open().find((x) => String(argsOf(x).message ?? '').includes('"hello"'));
  assert.ok(hello);
  assert.equal(argsOf(hello).since, -1);
  assert.equal(argsOf(hello).start, undefined);
});

test('one answer that says paused, between answers that say the app runs, shows nothing of a pause: no words, no dimming, and the ordinary pace after it', async (t) => {
  const p = await live(t);
  const region = p.screen.chrome.region;
  await pass(p, FAST_POLL_MS);
  await sleeping(p);
  assert.equal(notice(p), '');
  assert.equal(p.screen.live!.shows, 'app');
  assert.equal(region.hasAttribute('inert'), false);
  assert.equal(region.hasAttribute('data-held'), false);
  // Asked again after PAUSE_CHECK_MS.
  const asked = polls(p).length;
  await pass(p, PAUSE_CHECK_MS - 1);
  assert.equal(polls(p).length, asked);
  await pass(p, 1);
  assert.equal(polls(p).length, asked + 1);
  await p.reply();
  assert.equal(notice(p), '');
  assert.equal(p.screen.live!.shows, 'app');
  assert.equal(region.hasAttribute('data-held'), false);
  // The ordinary pace: once a second while it is used.
  for (let i = 0; i < 5; i++) {
    const before = polls(p).length;
    await pass(p, FAST_POLL_MS);
    assert.equal(polls(p).length, before + 1);
    await p.reply();
  }
  // One more answer that says paused, later, is again only asked about.
  await pass(p, FAST_POLL_MS);
  await sleeping(p);
  await pass(p, PAUSE_CHECK_MS);
  await p.reply();
  assert.equal(notice(p), '');
  assert.equal(p.screen.live!.shows, 'app');
});

test('two answers in a row that say paused show the pause, dim the app and take the thirty-second pace; a page that starts on a paused app says so at once', async (t) => {
  const p = await live(t);
  const region = p.screen.chrome.region;
  await pass(p, FAST_POLL_MS);
  await sleeping(p);
  await pass(p, PAUSE_CHECK_MS);
  await sleeping(p);
  assert.equal(notice(p), `${PAUSED}Open`);
  assert.equal(p.screen.live!.shows, 'paused');
  assert.equal(region.hasAttribute('inert'), true);
  assert.equal(region.hasAttribute('data-held'), true);
  const asked = polls(p).length;
  await pass(p, ASLEEP_POLL_MS - 1);
  assert.equal(polls(p).length, asked);
  await pass(p, 1);
  assert.equal(polls(p).length, asked + 1);
  // Started on a paused app: the first answer is enough.
  const q = await livePage(t);
  q.answer(q.calls()[0]!.id, asleep());
  await pass(q, 20);
  assert.equal(notice(q), `${PAUSED}Open`);
  assert.equal(q.screen.live!.shows, 'paused');
  assert.equal(q.screen.chrome.region.hasAttribute('data-held'), true);
  const first = polls(q).length;
  await pass(q, ASLEEP_POLL_MS - 100);
  assert.equal(polls(q).length, first);
  await pass(q, 100);
  assert.equal(polls(q).length, first + 1);
});

test('a frame told its version is not the newest says the newest change could not be started, and stops saying it when it is', async (t) => {
  const p = await live(t, { current: false });
  await pass(p, FAST_POLL_MS);
  await p.reply({ current: false });
  assert.equal(notice(p), NOT_CURRENT);
  await pass(p, FAST_POLL_MS);
  await p.reply({ current: true });
  assert.equal(notice(p), '');
});

test('a refusal as the app is started again begins a new session at once, without start; only a second one is shown with Try again', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  const c = p.open()[0]!;
  p.answered.add(c.id);
  p.answer(c.id, refused('stopping', 'The app is being started again.'));
  await pass(p);
  const hello = p.open().find((x) => String(argsOf(x).message ?? '').includes('"hello"'));
  assert.ok(hello, 'a new session says hello');
  assert.equal(argsOf(hello).since, -1);
  assert.equal(argsOf(hello).start, undefined);
  assert.equal(notice(p), '');
  p.answered.add(hello.id);
  p.answer(hello.id, refused('stopping', 'The app is being started again.'));
  await pass(p);
  assert.equal(notice(p), 'The app is being started again.Try again');
});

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

function sheetButton(p: LivePage, action: string): HTMLElement | null {
  const host = p.screen.chrome.region.querySelector('*') as HTMLElement | null;
  const root = (host?.shadowRoot ?? p.screen.chrome.region) as ParentNode;
  return root.querySelector(`.oad-sheet-dialog [data-action="${action}"]`);
}

test('a pause closes the open sheet and answers nothing; when the app runs again, a question that still waits is shown again, and one withdrawn meanwhile is not', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [approve('q1')] });
  assert.ok(sheetButton(p, 'decline'), 'the sheet is shown');
  // One answer that says paused leaves the sheet as it is.
  await pass(p, FAST_POLL_MS);
  await sleeping(p);
  assert.ok(sheetButton(p, 'decline'), 'the sheet stays for one answer that says paused');
  await pass(p, PAUSE_CHECK_MS);
  await sleeping(p);
  assert.equal(notice(p), `${PAUSED}Open`);
  assert.ok(sheetButton(p, 'decline') === null, 'a paused app shows no sheet');
  assert.equal(p.callsOf('app_answer').length, 0);
  // The person presses Open; the same run answers, and lists the question, which still waits: it is shown again, once.
  trustedClick(p.button('Open')!);
  await pass(p);
  await p.reply({ host: [approve('q1')] });
  assert.equal(notice(p), '');
  assert.ok(sheetButton(p, 'decline'), 'the question that still waits is shown again');
  const host = p.screen.chrome.region.querySelector('*') as HTMLElement;
  assert.equal(host.shadowRoot!.querySelectorAll('.oad-sheet-dialog').length, 1);
  // Paused again; meanwhile the question is withdrawn, so the run lists it no more.
  await pass(p, FAST_POLL_MS);
  await sleeping(p);
  await pass(p, PAUSE_CHECK_MS);
  await sleeping(p);
  assert.ok(sheetButton(p, 'decline') === null);
  await pass(p, ASLEEP_POLL_MS);
  await p.reply({ host: [{ type: 'withdrawn', id: 'q1' }] });
  assert.equal(notice(p), '');
  assert.ok(sheetButton(p, 'decline') === null, 'a withdrawn question is not shown');
  await pass(p, FAST_POLL_MS);
  await p.reply();
  assert.ok(sheetButton(p, 'decline') === null);
  assert.equal(p.callsOf('app_answer').length, 0);
});

test('a frame folded by an answer that says paused shows no sheet of before when it is shown here: what still waits comes with the next answer, and a pause then shows no sheet either', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [approve('q1')] });
  assert.ok(sheetButton(p, 'decline'));
  await pass(p, FAST_POLL_MS);
  await sleeping(p, false);
  assert.equal(notice(p), `${NEWER_SHOWN}Show here`);
  p.button('Show here')!.click();
  await pass(p);
  assert.equal(p.screen.chrome.region.hidden, false);
  assert.ok(sheetButton(p, 'decline') === null, 'no sheet of before');
  assert.equal(notice(p), '', 'nothing of a pause before a second answer says so');
  // Still paused: the pause is shown, with no sheet.
  await sleeping(p);
  assert.equal(notice(p), `${PAUSED}Open`);
  assert.ok(sheetButton(p, 'decline') === null);
  // A second frame like it, whose app runs when it is shown again: the question that still waits is shown again.
  const q = await live(t);
  await pass(q, FAST_POLL_MS);
  await q.reply({ host: [approve('q2')] });
  await pass(q, FAST_POLL_MS);
  await sleeping(q, false);
  q.button('Show here')!.click();
  await pass(q);
  assert.ok(sheetButton(q, 'decline') === null);
  await q.reply({ newest: false, host: [approve('q2')] });
  assert.equal(notice(q), '');
  assert.ok(sheetButton(q, 'decline'), 'the question that still waits is shown again');
  assert.equal(p.callsOf('app_answer').length + q.callsOf('app_answer').length, 0);
});

test('the permission sheet is answered only by the person\'s own press on it, made after it was shown for half a second', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [approve('q1')] });
  const decline = sheetButton(p, 'decline');
  assert.ok(decline, 'the sheet is shown');
  // A press the page makes itself never reaches the sheet, and nothing is sent.
  const fake = new p.host.window.MouseEvent('click', { bubbles: true, cancelable: true, composed: true }) as unknown as Event;
  decline.dispatchEvent(fake);
  decline.click();
  await pass(p);
  assert.equal(fake.defaultPrevented, true);
  assert.ok(sheetButton(p, 'decline'), 'the sheet is still open');
  // The same answer asked for directly is refused by the bridge.
  assert.equal((await p.screen.bridge.answerRequest('q1', { readThings: false })).ok, false);
  assert.equal(p.callsOf('app_answer').length, 0);
  // The person's own press, too soon after the sheet appeared, sends nothing.
  trustedClick(sheetButton(p, 'decline')!);
  await pass(p);
  assert.equal(p.callsOf('app_answer').length, 0);
  // The request still waits: its sheet is shown again at once, and only once however often it is listed.
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [approve('q1')] });
  assert.ok(sheetButton(p, 'decline'));
  await pass(p, 600);
  await p.reply({ host: [approve('q1')] });
  const host = p.screen.chrome.region.querySelector('*') as HTMLElement;
  assert.equal(host.shadowRoot!.querySelectorAll('.oad-sheet-dialog').length, 1);
  // Pressed by the person after half a second, it is answered once.
  trustedClick(sheetButton(p, 'decline')!);
  await pass(p);
  const answers = p.callsOf('app_answer');
  assert.equal(answers.length, 1);
  const sent = argsOf(answers[0]);
  assert.deepEqual(Object.keys(sent).sort(), ['answer', 'handle', 'id', 'key']);
  assert.equal(sent.handle, 'h-1');
  assert.equal(sent.id, 'q1');
  // Whatever the sheet answers for "Not now", nothing in it is a yes.
  assert.ok(Object.values(sent.answer as Record<string, unknown>).every((v) => v === false));
});

test('an answer the tools refuse leaves the sheet shown, with their words and Try again', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [approve('q2')] });
  await pass(p, 600);
  await p.reply();
  trustedClick(sheetButton(p, 'decline')!);
  await pass(p);
  const a = p.callsOf('app_answer')[0]!;
  p.answered.add(a.id);
  p.answer(a.id, refused('not-started', 'The app is not running now.'));
  await pass(p);
  assert.ok(sheetButton(p, 'decline'), 'the sheet is shown again');
  assert.equal(notice(p), 'The app is not running now.Try again');
  // A poll that goes well does not take the words away while the sheet waits.
  await pass(p, FAST_POLL_MS);
  await p.reply();
  assert.equal(notice(p), 'The app is not running now.Try again');
  await pass(p, 600);
  await p.reply();
  trustedClick(sheetButton(p, 'decline')!);
  await pass(p);
  assert.equal(p.callsOf('app_answer').length, 2);
});

/** A permission request as the host lists it, whose reason names it, for one key. */
function asked(id: string, key = 'readThings'): Record<string, unknown> {
  const r = approve(id);
  const [one] = r['requests'] as Record<string, unknown>[];
  return { ...r, requests: [{ ...one, key, name: key, reason: `Asked as ${id}.` }] };
}

/** The ids of the sheets shown, as their reasons name them. */
function sheetsShown(p: LivePage): (string | undefined)[] {
  const host = p.screen.chrome.region.querySelector('*') as HTMLElement | null;
  const root = (host?.shadowRoot ?? p.screen.chrome.region) as ParentNode;
  return [...root.querySelectorAll('.oad-sheet-dialog')].map((d) => (d.textContent ?? '').match(/Asked as (q\d)/)?.[1]);
}

function appHeld(p: LivePage): boolean {
  const host = p.screen.chrome.region.querySelector('*') as HTMLElement | null;
  return (host?.shadowRoot?.querySelector('.oad-root > *:first-child') as HTMLElement | null)?.hasAttribute('inert') === true;
}

/** Waits out the sheet's own delay, on the real clock too, and then the bridge's on the page's. */
async function lateEnough(p: LivePage): Promise<void> {
  await new Promise((r) => setTimeout(r, ACTIVATION_DELAY_MS + 200));
  await pass(p, ANSWER_DELAY_MS + 100);
}

test('a request withdrawn while its sheet is up takes the sheet with it at once: nothing is answered, the app is released, and the next request is shown', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [asked('q1')] });
  assert.deepEqual(sheetsShown(p), ['q1']);
  assert.equal(appHeld(p), true);
  // Answered in the person's browser, or not answered in time.
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [{ type: 'withdrawn', id: 'q1' }] });
  assert.deepEqual(sheetsShown(p), []);
  assert.equal(appHeld(p), false, 'the app is released');
  assert.equal(p.callsOf('app_answer').length, 0);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [asked('q2', 'writeThings')] });
  assert.deepEqual(sheetsShown(p), ['q2']);
  // The page cannot show App info: the sheet says where it is.
  assert.match(sheetText(p), /you can change any answer in App info, in your browser\./);
  await lateEnough(p);
  trustedClick(sheetButton(p, 'confirm')!);
  await pass(p);
  const answers = p.callsOf('app_answer');
  assert.equal(answers.length, 1, 'one press answers the request that waits');
  assert.equal(argsOf(answers[0]).id, 'q2');
  assert.deepEqual(argsOf(answers[0]).answer, { writeThings: {} });
});

test('when the app is started again, the sheet of the run it left closes, what that run asked is forgotten, and the new run\'s request is shown; an answer refused as no longer waiting is not shown again', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [asked('q1'), step('s1')] });
  assert.deepEqual(sheetsShown(p), ['q1']);
  await pass(p, FAST_POLL_MS);
  await p.reply({ epoch: 'e2', tree: tree(1, null, 'Again'), host: [asked('q2', 'writeThings')] });
  await pass(p, FAST_POLL_MS);
  await p.reply({ epoch: 'e2' });
  assert.deepEqual(sheetsShown(p), ['q2'], 'the new run asks its own question');
  assert.equal(notice(p), '', 'the step of the run left is forgotten');
  assert.equal(p.callsOf('app_answer').length, 0);
  await lateEnough(p);
  trustedClick(sheetButton(p, 'confirm')!);
  await pass(p);
  const a = p.callsOf('app_answer');
  assert.equal(a.length, 1);
  assert.equal(argsOf(a[0]).id, 'q2');
  p.answered.add(a[0]!.id);
  p.answer(a[0]!.id, refused('bad-message', 'That question is no longer waiting for an answer.'));
  await pass(p);
  assert.deepEqual(sheetsShown(p), [], 'the sheet goes');
  assert.ok(p.screen.lines.shown.includes(NO_LONGER_WAITING), p.screen.lines.shown.join(' | '));
  assert.ok(!notice(p).includes('Try again'));
  for (let i = 0; i < 3; i++) {
    await pass(p, FAST_POLL_MS);
    await p.reply({ epoch: 'e2', host: [asked('q2', 'writeThings')] });
  }
  assert.deepEqual(sheetsShown(p), [], 'never shown again');
  assert.equal(p.callsOf('app_answer').length, 1);
});

test('the bridge counts its delay from when the sheet is on the screen, not from when it was queued behind another dialog', async (t) => {
  const p = await live(t);
  const root = p.screen.live!.shell!.root;
  // Another dialog of the host is up (an agent's question, say) when the request comes.
  const other = root.openDialog<null>({
    dismissValue: null,
    build: (control) => {
      const h = control.dialog.ownerDocument.createElement('h2');
      h.textContent = 'Something else';
      h.id = 'other-title';
      h.tabIndex = -1;
      return { content: h, labelledBy: 'other-title', initialFocus: h };
    },
  });
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [asked('q1')] });
  assert.deepEqual(sheetsShown(p), [], 'queued behind the other dialog');
  const own = { isTrusted: true };
  assert.equal(p.screen.bridge.allowAnswer('q1', own), false, 'not shown, so no press on it counts');
  await pass(p, 3000);
  other.dismiss();
  await pass(p);
  assert.deepEqual(sheetsShown(p), ['q1']);
  // Seconds after it was queued, but only now on the screen: a press now is too soon for the bridge as for the sheet.
  await pass(p, ANSWER_DELAY_MS - 100);
  assert.equal(p.screen.bridge.allowAnswer('q1', own), false);
  await pass(p, 200);
  assert.equal(p.screen.bridge.allowAnswer('q1', own), true);
});

/** A step of the person's as the host lists it. */
function step(id: string, kind: unknown = 'pickFiles'): Record<string, unknown> {
  return { type: 'request', id, kind: 'interaction', request: { interaction: { kind } } };
}

const CHOOSE_WAITS = 'The app is waiting for you to choose a file. That cannot be done in the chat.';

test('a step the page cannot take waits in the notice with Open in browser and Cancel; the page never answers it by itself; what else was too large is said', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [step('s1'), { type: 'notification', tooLarge: true }, { type: 'notification', title: 'Saved', body: 'Your list is saved.' }] });
  assert.equal(p.callsOf('app_answer').length, 0, 'nothing is answered without a press');
  assert.equal(notice(p), `${CHOOSE_WAITS}Open in browserCancel`);
  const lines = p.screen.lines.shown.concat([]);
  assert.ok(lines.includes(LIVE_PART_TOO_LARGE) || p.screen.lines.waiting > 0);
  // Listed again and again, and minutes pass: still nothing is answered.
  for (let i = 0; i < 5; i++) {
    await pass(p, FAST_POLL_MS);
    await p.reply({ host: [step('s1')] });
  }
  await pass(p, 120_000);
  await p.reply({ host: [step('s1')] });
  assert.equal(p.callsOf('app_answer').length, 0);
  // Open in browser leaves the step waiting: a page of the app opened there is asked it.
  trustedClick(p.button('Open in browser')!);
  await pass(p);
  assert.equal(p.callsOf('app_open_in_browser').length, 1);
  assert.equal(p.callsOf('app_answer').length, 0);
  await p.reply({ host: [step('s1')] });
  assert.equal(notice(p).startsWith(CHOOSE_WAITS), true);
  // A press the page makes itself on Cancel sends nothing.
  p.button('Cancel')!.click();
  await pass(p);
  assert.equal(p.callsOf('app_answer').length, 0);
  // The person's own press on Cancel answers it as not taken, once.
  trustedClick(p.button('Cancel')!);
  await pass(p);
  const answers = p.callsOf('app_answer');
  assert.equal(answers.length, 1);
  assert.deepEqual(argsOf(answers[0]), { handle: 'h-1', key: TEST_KEY, id: 's1', answer: { done: false } });
  await p.reply();
  assert.equal(notice(p), '', 'the notice goes once the step is answered');
  assert.equal(p.callsOf('app_answer').length, 1);
});

test('the notice of a waiting step goes when the step is withdrawn; an unknown step is named as that step; one answer that says paused leaves it, a pause forgets it, and it ranks below a fold', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [step('s2', 'teleport')] });
  assert.equal(notice(p), 'The app is waiting for you to do that step. That cannot be done in the chat.Open in browserCancel');
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [{ type: 'withdrawn', id: 's2' }] });
  assert.equal(notice(p), '');
  assert.equal(p.callsOf('app_answer').length, 0);
  // Above a pause.
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [step('s3', 'capturePhoto')] });
  await pass(p, FAST_POLL_MS);
  await sleeping(p);
  assert.equal(notice(p), 'The app is waiting for you to take a photo. That cannot be done in the chat.Open in browserCancel');
  // A second answer in a row that says paused: nothing can be done while the app is paused, so the step is forgotten.
  await pass(p, PAUSE_CHECK_MS);
  await sleeping(p);
  assert.equal(notice(p), `${PAUSED}Open`);
  // Below a fold, once the app runs again and lists the step that still waits.
  await pass(p, ASLEEP_POLL_MS);
  await p.reply({ newest: false, host: [step('s3', 'capturePhoto')] });
  assert.equal(notice(p), `${NEWER_SHOWN}Show here`);
  assert.equal(p.callsOf('app_answer').length, 0);
});

/** An event of this kind, marked as the person's own, as the browser marks one. */
function own<E extends Event>(e: E): E {
  Object.defineProperty(e, 'isTrusted', { value: true });
  return e;
}

/** The mouse comes into the frame, or presses in it and so gives the frame's window the focus. */
function mouse(p: LivePage, type: 'pointerover' | 'pointerdown' | 'pointerup', at = { x: 40, y: 40 }): void {
  const w = p.host.window;
  const body = w.document.body as unknown as EventTarget;
  body.dispatchEvent(own(new w.PointerEvent(type, { pointerType: 'mouse', clientX: at.x, clientY: at.y, bubbles: true, composed: true }) as unknown as Event));
  if (type === 'pointerdown') (w as unknown as EventTarget).dispatchEvent(own(new w.FocusEvent('focus') as unknown as Event));
}

const PRESS_AGAIN = 'Press again to confirm.';
const sheetText = (p: LivePage): string => (p.screen.chrome.region.querySelector('*') as HTMLElement | null)?.shadowRoot?.querySelector('.oad-sheet-dialog')?.textContent ?? '';
const allowed = (p: LivePage): boolean => p.callsOf('app_answer').some((c) => Object.values((argsOf(c).answer ?? {}) as Record<string, unknown>).some((v) => v !== false));

test('in the chat\'s frame, the first press of a mouse that came in and stayed for the delay allows, though that press gives the frame its focus', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [approve('q1')] });
  assert.ok(sheetButton(p, 'confirm'), 'the sheet is shown');
  // The person was typing in the chat; the mouse comes into the frame, onto the sheet, and rests there.
  mouse(p, 'pointerover');
  await pass(p, 700);
  mouse(p, 'pointerdown');
  mouse(p, 'pointerup');
  trustedClick(sheetButton(p, 'confirm')!);
  await pass(p);
  assert.equal(allowed(p), true, 'one press allows');
  assert.ok(!sheetText(p).includes(PRESS_AGAIN));
});

test('in the chat\'s frame, a press sooner than the delay after the mouse came in is not an answer: the sheet says to press again, and the next press allows', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [approve('q1')] });
  await pass(p, 2000);
  mouse(p, 'pointerover');
  await pass(p, 150);
  mouse(p, 'pointerdown');
  mouse(p, 'pointerup');
  trustedClick(sheetButton(p, 'confirm')!);
  await pass(p);
  assert.equal(p.callsOf('app_answer').length, 0, 'not an answer');
  assert.ok(sheetText(p).includes(PRESS_AGAIN), 'the sheet says to press again');
  await pass(p, 600);
  await p.reply();
  trustedClick(sheetButton(p, 'confirm')!);
  await pass(p);
  assert.equal(allowed(p), true, 'the next press allows');
});

test('the sheet\'s delay and the bridge\'s are read at one moment for a press: time that passes while the press reaches the sheet cannot make the sheet count what the bridge did not', async (t) => {
  // The bridge never waits longer than the sheet: a press the sheet counts, the bridge counts too.
  assert.ok(ANSWER_DELAY_MS <= ACTIVATION_DELAY_MS);
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [approve('q1')] });
  await pass(p, 499);
  // Two milliseconds pass between the bridge's look at the press and the sheet's own.
  const clock = p.clock as unknown as { now: () => number };
  const now = clock.now.bind(clock);
  let late = 0;
  clock.now = () => now() + late;
  const later = (): void => {
    late = 2;
  };
  (p.host.window as unknown as EventTarget).addEventListener('click', later, true);
  trustedClick(sheetButton(p, 'confirm')!);
  (p.host.window as unknown as EventTarget).removeEventListener('click', later, true);
  late = 0;
  clock.now = now;
  await pass(p);
  assert.equal(p.callsOf('app_answer').length, 0);
  assert.ok(sheetText(p).includes(PRESS_AGAIN), 'the same sheet is still open and says to press again');
});

test('a sheet closed by a press the bridge does not count, made too soon after it was shown, is shown again at once and was not answered', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [approve('q1')] });
  trustedClick(sheetButton(p, 'decline')!);
  await pass(p);
  assert.equal(p.callsOf('app_answer').length, 0);
  assert.ok(sheetButton(p, 'decline'), 'shown again at once, before any listing');
  await pass(p, 600);
  await p.reply();
  trustedClick(sheetButton(p, 'decline')!);
  await pass(p);
  assert.equal(p.callsOf('app_answer').length, 1);
});

test('the bridge is told a sheet is shown before the sheet is made, so its delay never counts from later than the sheet\'s own', async (t) => {
  const p = await live(t);
  const bridge = p.screen.bridge as unknown as { sheetShown(id: string): void };
  const told = bridge.sheetShown.bind(bridge);
  const sheetThen: boolean[] = [];
  bridge.sheetShown = (id) => {
    sheetThen.push(sheetButton(p, 'confirm') !== null);
    told(id);
  };
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [approve('q1')] });
  assert.ok(sheetButton(p, 'confirm'), 'the sheet is shown');
  assert.deepEqual(sheetThen, [false]);
});

test('an answer the tools refuse because they know no such app shows their words and what to do, without Try again', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [approve('q3')] });
  await pass(p, 600);
  await p.reply();
  trustedClick(sheetButton(p, 'decline')!);
  await pass(p);
  const a = p.callsOf('app_answer')[0]!;
  p.answered.add(a.id);
  p.answer(a.id, refused('unknown-app', 'There is no app by this name.'));
  await pass(p);
  assert.equal(notice(p), 'There is no app by this name. Ask in the chat to open it.');
});

const ASKING_IN_BROWSER = 'The app is asking for your permission. Answer it in your browser.';

/** The page with its first answer saying where answers are given (`answers`, or no such member for undefined). */
async function answering(t: { after(fn: () => Promise<void>): void }, answers: unknown): Promise<Live> {
  const p = await livePage(t);
  const answered = new Set<unknown>();
  const shaped = (extra: Record<string, unknown> = {}): Record<string, unknown> => {
    const r = running(extra);
    const sc = r['structuredContent'] as Record<string, unknown>;
    if (answers === undefined) delete sc['answers'];
    else sc['answers'] = answers;
    return r;
  };
  const open = (): Sent[] => p.calls().filter((c) => !answered.has(c.id));
  const reply = async (extra: Record<string, unknown> = {}): Promise<void> => {
    for (const c of open()) {
      answered.add(c.id);
      if (c.params?.['name'] !== 'app_view') {
        p.answer(c.id, { content: [], structuredContent: { oadApp: 1 } });
        continue;
      }
      p.answer(c.id, shaped(extra));
    }
    await pass(p);
  };
  const c0 = p.calls()[0]!;
  answered.add(c0.id);
  p.answer(c0.id, shaped({ tree: tree(1) }));
  await pass(p, 20);
  await reply();
  return Object.assign(p, { answered, open, reply });
}

for (const [what, answers] of [['says browser', 'browser'], ['lacks the member', undefined], ['holds something else', 'chat']] as const) {
  test(`a view that ${what}: no sheet and no Cancel; the notice says to answer in the browser, with Open in browser; nothing is answered`, async (t) => {
    const p = await answering(t, answers);
    await pass(p, FAST_POLL_MS);
    await p.reply({ host: [asked('q1')] });
    assert.deepEqual(sheetsShown(p), []);
    assert.equal(notice(p), `${ASKING_IN_BROWSER}Open in browser`);
    assert.equal(appHeld(p), false, 'the notice does not hold the app');
    assert.equal(p.screen.chrome.region.hasAttribute('inert'), false);
    await pass(p, FAST_POLL_MS);
    await p.reply({ host: [asked('q1'), step('s1')] });
    assert.equal(notice(p), `${ASKING_IN_BROWSER}Open in browser`, 'the permission first');
    // Answered in the browser: the request is withdrawn, and the step's words show, with no Cancel.
    await pass(p, FAST_POLL_MS);
    await p.reply({ host: [{ type: 'withdrawn', id: 'q1' }] });
    assert.equal(notice(p), `${CHOOSE_WAITS}Open in browser`);
    assert.equal(p.button('Cancel'), undefined);
    trustedClick(p.button('Open in browser')!);
    await pass(p);
    assert.equal(p.callsOf('app_open_in_browser').length, 1);
    await pass(p, FAST_POLL_MS);
    await p.reply({ host: [{ type: 'withdrawn', id: 's1' }] });
    assert.equal(notice(p), '');
    assert.equal(p.callsOf('app_answer').length, 0);
  });
}

test('an answer refused as not-here after the view said here closes the sheet, shows the notice, and answers are given in the browser from then on', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [asked('q1'), step('s1')] });
  assert.deepEqual(sheetsShown(p), ['q1']);
  await lateEnough(p);
  trustedClick(sheetButton(p, 'confirm')!);
  await pass(p);
  const a = p.callsOf('app_answer');
  assert.equal(a.length, 1);
  p.answered.add(a[0]!.id);
  p.answer(a[0]!.id, refused('not-here', 'Answer this in the app in your browser: press "Open in browser".'));
  await pass(p);
  assert.deepEqual(sheetsShown(p), []);
  assert.equal(notice(p), `${ASKING_IN_BROWSER}Open in browser`);
  assert.ok(!notice(p).includes('Try again'));
  // Later views still say here; the page keeps to the browser.
  for (let i = 0; i < 3; i++) {
    await pass(p, FAST_POLL_MS);
    await p.reply({ host: [asked('q1'), step('s1')] });
  }
  assert.deepEqual(sheetsShown(p), []);
  assert.equal(notice(p), `${ASKING_IN_BROWSER}Open in browser`);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [{ type: 'withdrawn', id: 'q1' }] });
  assert.equal(notice(p), `${CHOOSE_WAITS}Open in browser`, 'the step without Cancel');
  assert.equal(p.callsOf('app_answer').length, 1);
});

test('a Cancel refused as not-here takes Cancel away; the step waits', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [step('s1')] });
  trustedClick(p.button('Cancel')!);
  await pass(p);
  const a = p.callsOf('app_answer');
  assert.equal(a.length, 1);
  p.answered.add(a[0]!.id);
  p.answer(a[0]!.id, refused('not-here', 'Answer this in the app in your browser: press "Open in browser".'));
  await pass(p);
  assert.equal(notice(p), `${CHOOSE_WAITS}Open in browser`);
  assert.equal(p.button('Cancel'), undefined);
});

test('a view that says browser while a sheet is up closes it unanswered, and the notice takes its place', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [asked('q1')] });
  assert.deepEqual(sheetsShown(p), ['q1']);
  await pass(p, FAST_POLL_MS);
  await p.reply({ answers: 'browser', host: [asked('q1')] });
  assert.deepEqual(sheetsShown(p), []);
  assert.equal(appHeld(p), false);
  assert.equal(notice(p), `${ASKING_IN_BROWSER}Open in browser`);
  assert.equal(p.callsOf('app_answer').length, 0);
});

/** The notice's own button with this label, shown or not. */
function noticeButton(p: LivePage, label: string): HTMLButtonElement | undefined {
  return ([...p.screen.chrome.notice.querySelectorAll('button')] as HTMLButtonElement[]).find((b) => b.textContent === label && !b.hidden);
}

const OPENED_AT = 'http://127.0.0.1:4800/tasks/x/';

test('Open in browser in the notice can be pressed again once the opening was declined or failed, and a second press asks again', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [step('s1')] });
  const open = (): HTMLButtonElement => noticeButton(p, 'Open in browser')!;
  // Declined: the chat product asked the person to confirm the link, and they said no.
  trustedClick(open());
  await pass(p);
  assert.equal(open().disabled, true, 'disabled while the opening is under way');
  let c = p.open().find((x) => x.params?.['name'] === 'app_open_in_browser')!;
  p.answered.add(c.id);
  p.answer(c.id, { content: [], structuredContent: { oadApp: 1, address: OPENED_AT } });
  await pass(p);
  assert.equal(p.host.methods().filter((m) => m === 'ui/open-link').length, 1);
  p.host.fail('ui/open-link');
  await pass(p, NOTICE_PRESS_MS);
  assert.equal(open().disabled, false, 'pressable again');
  trustedClick(open());
  await pass(p);
  assert.equal(p.callsOf('app_open_in_browser').length, 2, 'the second press asks again');
  // Failed: the tools gave no address.
  c = p.open().find((x) => x.params?.['name'] === 'app_open_in_browser')!;
  p.answered.add(c.id);
  p.answer(c.id, refused('not-started', 'The app is not running now.'));
  await pass(p, NOTICE_PRESS_MS);
  assert.equal(open().disabled, false);
  trustedClick(open());
  await pass(p);
  assert.equal(p.callsOf('app_open_in_browser').length, 3);
  assert.equal(p.callsOf('app_answer').length, 0);
});

test('two presses of Open in browser while the first is under way ask once, however long the first takes', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [step('s1')] });
  const open = (): HTMLButtonElement => noticeButton(p, 'Open in browser')!;
  trustedClick(open());
  await pass(p);
  trustedClick(open());
  await pass(p, NOTICE_PRESS_MS * 3);
  assert.equal(open().disabled, true, 'still disabled while the tools have not answered');
  trustedClick(open());
  await pass(p);
  assert.equal(p.callsOf('app_open_in_browser').length, 1);
  const c = p.open().find((x) => x.params?.['name'] === 'app_open_in_browser')!;
  p.answered.add(c.id);
  p.answer(c.id, { content: [], structuredContent: { oadApp: 1, address: OPENED_AT } });
  await pass(p, NOTICE_PRESS_MS * 3);
  // The person is still deciding about the link: still one opening under way.
  trustedClick(open());
  await pass(p);
  assert.equal(p.callsOf('app_open_in_browser').length, 1);
  assert.equal(p.host.methods().filter((m) => m === 'ui/open-link').length, 1);
  p.host.answer('ui/open-link', {});
  await pass(p);
  assert.equal(open().disabled, false);
});

test('a Cancel whose answer was refused can be pressed again, and the second press answers again; while the first is under way a press sends nothing', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [step('s1')] });
  trustedClick(noticeButton(p, 'Cancel')!);
  await pass(p);
  assert.equal(noticeButton(p, 'Cancel')!.disabled, true);
  trustedClick(noticeButton(p, 'Cancel')!);
  await pass(p, NOTICE_PRESS_MS * 3);
  const a = p.callsOf('app_answer');
  assert.equal(a.length, 1, 'one answer while the first is under way');
  p.answered.add(a[0]!.id);
  p.answer(a[0]!.id, refused('not-started', 'The app is not running now.'));
  await pass(p);
  assert.equal(notice(p), `${CHOOSE_WAITS}Open in browserCancel`, 'the step still waits');
  assert.equal(noticeButton(p, 'Cancel')!.disabled, false, 'pressable again');
  trustedClick(noticeButton(p, 'Cancel')!);
  await pass(p);
  assert.equal(p.callsOf('app_answer').length, 2);
  assert.deepEqual(argsOf(p.callsOf('app_answer')[1]).answer, { done: false });
});

test('a request too large to be carried here waits in a notice that stays, with Open in browser, until it is withdrawn; nothing is answered', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [{ type: 'request', id: 'big', kind: 'approve', tooLarge: true }] });
  assert.equal(notice(p), `${ASK_NOT_SHOWN}Open in browser`);
  assert.equal(p.screen.lines.shown.includes(ASK_NOT_SHOWN), false, 'no passing line');
  for (let i = 0; i < 3; i++) {
    await pass(p, 60_000);
    await p.reply({ host: [{ type: 'request', id: 'big', kind: 'approve', tooLarge: true }] });
  }
  assert.equal(notice(p), `${ASK_NOT_SHOWN}Open in browser`, 'still said minutes later');
  trustedClick(noticeButton(p, 'Open in browser')!);
  await pass(p);
  assert.equal(p.callsOf('app_open_in_browser').length, 1);
  // Minutes without a press: the slow pace.
  await pass(p, SLOW_POLL_MS);
  await p.reply({ host: [{ type: 'withdrawn', id: 'big' }] });
  assert.equal(notice(p), '');
  assert.equal(p.callsOf('app_answer').length, 0);
});

test('a request the sheet cannot show waits in the same notice, is never answered, and goes when it is withdrawn', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  // A request that names nothing the sheet can show.
  await p.reply({ host: [{ ...approve('q0'), requests: [] }] });
  await pass(p);
  assert.deepEqual(sheetsShown(p), []);
  assert.equal(notice(p), `${ASK_NOT_SHOWN}Open in browser`);
  for (let i = 0; i < 3; i++) {
    await pass(p, 60_000);
    await p.reply({ host: [{ ...approve('q0'), requests: [] }] });
  }
  assert.equal(notice(p), `${ASK_NOT_SHOWN}Open in browser`);
  assert.equal(p.callsOf('app_answer').length, 0);
  await pass(p, SLOW_POLL_MS);
  await p.reply({ host: [{ type: 'withdrawn', id: 'q0' }] });
  assert.equal(notice(p), '');
  assert.equal(p.callsOf('app_answer').length, 0);
});

test('a request this page cannot show is forgotten when the run is left; with a permission answered in the browser, one notice says both', async (t) => {
  const p = await live(t);
  await pass(p, FAST_POLL_MS);
  await p.reply({ host: [{ type: 'request', id: 'big', kind: 'approve', tooLarge: true }, step('s1')] });
  assert.equal(notice(p), `${ASK_NOT_SHOWN}Open in browser`, 'above a step');
  await pass(p, FAST_POLL_MS);
  await p.reply({ epoch: 'e2', tree: tree(1, null, 'Again') });
  await pass(p, FAST_POLL_MS);
  await p.reply({ epoch: 'e2' });
  assert.equal(notice(p), '', 'the run left took it');
  // Answers are given in the browser, and both a permission and a request too large wait.
  await pass(p, FAST_POLL_MS);
  await p.reply({ epoch: 'e2', answers: 'browser', host: [asked('q1'), { type: 'request', id: 'big2', kind: 'approve', tooLarge: true }] });
  assert.equal(notice(p), `${ASKING_IN_BROWSER}Open in browser`);
  await pass(p, FAST_POLL_MS);
  await p.reply({ epoch: 'e2', answers: 'browser', host: [{ type: 'withdrawn', id: 'q1' }] });
  assert.equal(notice(p), `${ASK_NOT_SHOWN}Open in browser`);
  assert.equal(p.callsOf('app_answer').length, 0);
});
