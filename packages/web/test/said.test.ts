/**
 * What the app says it did after the person's own act, as the shell shows
 * it: one line in the host layer, the app's words in their quiet frame,
 * one at a time, gone by itself after a while that waits for the pointer, a
 * hidden page and a host dialog, announced politely, cut, and still there
 * after the handler navigated. And the notices: they start below App info
 * where App info would be under them.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { SAID_STAY_MS, createHostRoot, createSaid, createShell } from '../src/index.ts';
import type { HostRoot, SaidOptions } from '../src/index.ts';
import { ScriptedSession, node, settle, view } from './paint-helpers.ts';

const windows: Window[] = [];
after(async () => {
  for (const w of windows) await w.happyDOM.close();
});

function page(): { w: Window; doc: Document; box: HTMLElement } {
  const w = new Window({ url: 'http://localhost/', width: 1280, height: 900 });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const box = doc.createElement('div');
  doc.body.appendChild(box);
  return { w, doc, box };
}

/** A clock moved by hand: timers fire as it moves. */
function handClock(): { setTimer: NonNullable<SaidOptions['setTimer']>; clearTimer: NonNullable<SaidOptions['clearTimer']>; move(ms: number): void } {
  let t = 0;
  let next = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimer: (fn, ms) => {
      const id = next++;
      timers.set(id, { at: t + ms, fn });
      return id;
    },
    clearTimer: (h) => {
      timers.delete(h as number);
    },
    move(ms) {
      const end = t + ms;
      for (;;) {
        let first: [number, { at: number; fn: () => void }] | undefined;
        for (const e of timers) if (e[1].at <= end && (first === undefined || e[1].at < first[1].at)) first = e;
        if (first === undefined) break;
        timers.delete(first[0]);
        t = first[1].at;
        first[1].fn();
      }
      t = end;
    },
  };
}

/** The button of the node `1:/b`, as the painter draws it. */
function pressable(root: HostRoot): HTMLButtonElement {
  const el = root.app.querySelector('[data-oad-key="1:/b"]') as HTMLElement;
  return (el.localName === 'button' ? el : el.querySelector('button')) as HTMLButtonElement;
}

/** A rectangle as `getBoundingClientRect` gives it. */
function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

function setup(options: Partial<SaidOptions> = {}) {
  const { w, doc, box } = page();
  const root = createHostRoot(box, { mode: 'light' });
  const clock = handClock();
  const hidden = { value: false };
  const reduced = { value: false };
  const said = createSaid(root, { setTimer: clock.setTimer, clearTimer: clock.clearTimer, hidden: () => hidden.value, reducedMotion: () => reduced.value, ...options });
  const line = (): HTMLElement => root.layer.querySelector('.oad-said') as HTMLElement;
  const live = (): HTMLElement => root.layer.querySelector('[role="status"][aria-live="polite"]') as HTMLElement;
  return { w, doc, root, clock, hidden, reduced, said, line, live };
}

test('the message is one line in the host layer: the app\'s words in their quiet frame, as text, with a way to dismiss it, and the focus stays where it was', async () => {
  const t = setup();
  const before = t.doc.activeElement;
  t.said.show('<b>Request</b> sent.\n Thank you.');
  const line = t.line();
  assert.ok(t.root.layer.contains(line) && !t.root.app.contains(line), 'drawn in the host layer, outside the view');
  assert.equal(line.hidden, false);
  const words = line.querySelector('[data-source="app"]') as HTMLElement;
  assert.ok(words !== null && words.classList.contains('oad-toast-words'), 'set as a notice sets the app\'s words');
  assert.equal(words.textContent, '<b>Request</b> sent. Thank you.', 'plain text on one line, never markup');
  assert.equal(line.querySelector('b'), null);
  assert.equal(line.querySelectorAll('a').length, 0);
  assert.equal((line.querySelector('[data-action="dismiss-said"]') as HTMLElement).getAttribute('aria-label'), 'Dismiss this message');
  assert.equal(t.doc.activeElement, before, 'it never takes the focus');
  await settle();
  assert.equal(t.live().textContent, '<b>Request</b> sent. Thank you.', 'announced politely');
  (line.querySelector('[data-action="dismiss-said"]') as HTMLButtonElement).click();
  assert.equal(line.hidden, true);
  assert.equal(t.said.shown(), null);
});

test('a newer message takes the older one\'s place, and its time starts in full', () => {
  const t = setup();
  t.said.show('Saved.');
  t.clock.move(SAID_STAY_MS - 500);
  t.said.show('Sent.');
  assert.equal(t.root.layer.querySelectorAll('.oad-said').length, 1);
  assert.equal(t.said.shown(), 'Sent.');
  t.clock.move(SAID_STAY_MS - 1);
  assert.equal(t.said.shown(), 'Sent.', 'the newer one has its whole time');
  t.clock.move(1);
  assert.ok(t.line().hasAttribute('data-leaving'), 'then it fades');
  t.clock.move(300);
  assert.equal(t.said.shown(), null);
  assert.equal(t.line().hidden, true);
});

test('it leaves by itself at once when the person asks for reduced motion', () => {
  const t = setup();
  t.reduced.value = true;
  t.said.show('Saved.');
  t.clock.move(SAID_STAY_MS);
  assert.equal(t.said.shown(), null);
  assert.equal(t.line().hasAttribute('data-leaving'), false);
});

test('its time waits while the pointer rests on it, while the page is hidden and while a host dialog is open, and starts again in full', () => {
  const t = setup();
  t.said.show('Saved.');
  t.clock.move(3000);
  t.line().dispatchEvent(new t.w.Event('pointerenter') as unknown as Event);
  t.clock.move(60_000);
  assert.equal(t.said.shown(), 'Saved.', 'held under the pointer');
  t.line().dispatchEvent(new t.w.Event('pointerleave') as unknown as Event);
  t.clock.move(SAID_STAY_MS - 1);
  assert.equal(t.said.shown(), 'Saved.', 'its time started again in full');
  t.hidden.value = true;
  t.doc.dispatchEvent(new t.w.Event('visibilitychange') as unknown as Event);
  t.clock.move(60_000);
  assert.equal(t.said.shown(), 'Saved.', 'it waits while the page is hidden');
  t.hidden.value = false;
  t.doc.dispatchEvent(new t.w.Event('visibilitychange') as unknown as Event);
  t.root.layer.setAttribute('data-active', '');
  t.said.show('Sent.');
  t.clock.move(60_000);
  assert.equal(t.said.shown(), 'Sent.', 'it waits under a host dialog');
  t.root.layer.removeAttribute('data-active');
  t.said.show('Sent again.');
  t.clock.move(SAID_STAY_MS + 300);
  assert.equal(t.said.shown(), null);
});

test('a long message is cut at 200 characters with an ellipsis, and nothing is shown for blank words', async () => {
  const t = setup();
  t.said.show('');
  t.said.show(' \n ');
  assert.equal(t.line().hidden, true);
  t.said.show('word '.repeat(80));
  const shown = t.said.shown()!;
  assert.equal([...shown].length, 200);
  assert.ok(shown.endsWith('…'));
  await settle();
  assert.equal(t.live().textContent, shown);
});

test('it is centred at the foot of the views, and raised above the pressed control when that control would be under it', () => {
  const { root } = setup();
  const area = root.document.createElement('div');
  root.app.append(area);
  area.getBoundingClientRect = () => rect(220, 0, 1060, 2000);
  const t = createSaid(root, { area: () => area });
  const line = root.layer.querySelectorAll('.oad-said')[1] as HTMLElement;
  line.getBoundingClientRect = () => rect(600, 820, 300, 50);
  const far = root.document.createElement('button');
  area.append(far);
  far.getBoundingClientRect = () => rect(240, 100, 100, 44);
  t.show('Saved.', far);
  assert.equal(line.style.getPropertyValue('left'), '750px', 'the middle of the views, beside the sidebar');
  assert.equal(line.style.getPropertyValue('bottom'), '', 'a control elsewhere changes nothing');
  const under = root.document.createElement('button');
  area.append(under);
  under.getBoundingClientRect = () => rect(700, 830, 120, 44);
  t.show('Sent.', under);
  assert.equal(line.style.getPropertyValue('bottom'), `${900 - 830 + 12}px`, 'raised above the control that was pressed');
  t.show('Sent again.', null);
  assert.equal(line.style.getPropertyValue('bottom'), '', 'and back at the foot for the next');
  t.dispose();
  assert.equal(root.layer.querySelectorAll('.oad-said').length, 1);
});

test('in the shell: the message of the person\'s own press shows in the host layer and is still there after the handler navigated', async () => {
  const { box } = page();
  const shell = createShell(box, { mode: 'light', app: { name: 'Requests', icon: 'chat' }, activationDelayMs: 0 });
  const button = node('button', { label: 'Send' }, { key: '1:/b', events: ['press'], handled: ['press'] });
  const session = new ScriptedSession(view(node('stack', {}, { key: '1:/', children: [button] })));
  session.reply = (c) => (c.kind === 'event' ? { ok: true, done: { message: 'Request sent.', by: 'app' } } : { ok: true });
  shell.connect(session, undefined, { inputDelayMs: 0, onRenderError: () => {} });
  await settle();
  const pressed = pressable(shell.root) as HTMLButtonElement;
  pressed.click();
  await settle();
  // The handler went back to another view: the message stays in the host layer.
  session.push(view(node('text', { value: 'Your requests' }, { key: '2:/' }), { view: 'list', title: 'Requests' }));
  await settle();
  const line = shell.root.layer.querySelector('.oad-said') as HTMLElement;
  assert.ok(line !== null && !line.hidden);
  assert.equal(line.textContent?.includes('Request sent.'), true);
  assert.equal(shell.root.app.querySelector('.oad-said'), null, 'never in the app region');
  // A press whose result carries nothing says nothing new.
  session.reply = () => ({ ok: true });
  shell.dispose();
});

test('a mounter that takes the message itself is told it with the pressed control, and nothing is drawn', async () => {
  const { box } = page();
  const told: unknown[] = [];
  const shell = createShell(box, { mode: 'light', activationDelayMs: 0 });
  const button = node('button', { label: 'Send' }, { key: '1:/b', events: ['press'], handled: ['press'] });
  const session = new ScriptedSession(view(node('stack', {}, { key: '1:/', children: [button] })));
  session.reply = () => ({ ok: true, done: { message: 'Request sent.', by: 'app' } });
  shell.connect(session, undefined, { inputDelayMs: 0, onRenderError: () => {}, onDone: (done, near) => void told.push([done, near?.getAttribute('data-oad-key')]) });
  await settle();
  (pressable(shell.root) as HTMLButtonElement).click();
  await settle();
  assert.deepEqual(told, [[{ message: 'Request sent.', by: 'app' }, '1:/b']]);
  assert.equal(shell.root.layer.querySelector('.oad-said'), null);
  shell.dispose();
});

test('notices start below App info where it would be under them, and stay at the top where it is not', async () => {
  const { box } = page();
  const shell = createShell(box, { mode: 'light', app: { name: 'Requests', icon: 'chat' } });
  const info = shell.root.app.querySelector('[data-action="app-info"]') as HTMLElement;
  const toasts = shell.root.layer.querySelector('.oad-toasts') as HTMLElement;
  toasts.getBoundingClientRect = () => rect(906, 12, 358, 120);
  // A bar at the top: App info at its end, under where the notices would be.
  info.getBoundingClientRect = () => rect(1120, 20, 132, 44);
  shell.notices.add([{ id: 'a', at: new Date().toISOString(), title: 'Pay the rent', opens: false }]);
  assert.equal(toasts.style.getPropertyValue('top'), '72px', 'below App info, which stays in view and can be pressed');
  shell.notices.clear();
  // A sidebar: App info at its foot, beside where the notices are.
  info.getBoundingClientRect = () => rect(12, 840, 196, 44);
  shell.notices.add([{ id: 'b', at: new Date().toISOString(), title: 'Pay the rent', opens: false }]);
  assert.equal(toasts.style.getPropertyValue('top'), '', 'at the top, as before');
  shell.dispose();
});
