/**
 * The activation delay on every approving button: a press sooner than the
 * delay after the button appeared in the page, after it moved, or after the
 * page became visible again is ignored; one press later than that, with
 * nothing moved, is taken. Every clock here is a value the test sets.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import type { InteractionRequest } from '@openappdefinition/providers';
import type { Question, ResolvedSurface, ViewNode } from '@openappdefinition/view';
import { createApprover, createConfirm, createHostRoot, createInteractionHost, createShell } from '../src/index.ts';
import type { HostRoot, Shell } from '../src/index.ts';
import { ScriptedSession, node, question, settle, view } from './paint-helpers.ts';
import { alice, app, capRequest } from './helpers.ts';

const windows: Window[] = [];
after(async () => {
  for (const w of windows) await w.happyDOM.close();
});

function win(): { w: Window; doc: Document; box: HTMLElement } {
  const w = new Window({ url: 'http://localhost/', width: 1280, height: 900 });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const box = doc.createElement('div');
  doc.body.appendChild(box);
  return { w, doc, box };
}

/** Makes the page hidden or visible, as switching tabs does, and tells the page so when it becomes visible. */
function visibility(w: Window, doc: Document, state: 'hidden' | 'visible'): void {
  Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => state });
  doc.dispatchEvent(new w.Event('visibilitychange') as unknown as Event);
}

const box = (el: Element, r: { x: number; y: number; w: number; h: number }): void => {
  (el as unknown as { getBoundingClientRect(): unknown }).getBoundingClientRect = () => ({ left: r.x, top: r.y, x: r.x, y: r.y, width: r.w, height: r.h, right: r.x + r.w, bottom: r.y + r.h });
};

function asking(label: string, q: Partial<Question> = {}, extra: Partial<ViewNode> = {}): ResolvedSurface {
  return view(node('stack', {}, { key: '1:/', children: [node('button', { label }, { key: '1:/b', events: ['press'], handled: ['press'], ...extra })] }), { questions: [question('q1', '1:/b', q)] });
}

function shellOn(surface: ResolvedSurface, clock: () => number): { w: Window; doc: Document; shell: Shell; session: ScriptedSession; root: HostRoot; yes(): HTMLButtonElement } {
  const { w, doc, box: container } = win();
  const shell = createShell(container, { mode: 'light', app: { name: 'Groceries' }, activationDelayMs: 500, now: clock });
  const session = new ScriptedSession(surface);
  shell.connect(session, undefined, { inputDelayMs: 0, onRenderError: () => {} });
  const root = shell.root;
  return {
    w,
    doc,
    shell,
    session,
    root,
    yes: () => {
      const found = root.element.querySelector<HTMLButtonElement>('.oad-ask [data-action="confirm"]');
      assert.ok(found !== null, 'the question shows its approving button');
      return found;
    },
  };
}

const answered = [{ kind: 'answer', question: 'q1', yes: true }];

// ---------------------------------------------------------------- the question asked in place

test('the question in place: one press, well after the delay and with nothing moved, answers it', async () => {
  let clock = 1000;
  const t = shellOn(asking('Remove'), () => clock);
  await settle();
  clock += 5000;
  t.yes().click();
  await settle();
  assert.deepEqual(t.session.calls, answered);
  t.shell.dispose();
});

test('the question in place: a press sooner than the delay after it appeared is ignored, and one press at the delay answers it', async () => {
  let clock = 1000;
  const t = shellOn(asking('Remove'), () => clock);
  await settle();
  clock += 499;
  t.yes().click();
  await settle();
  assert.deepEqual(t.session.calls, [], 'too soon after it appeared');
  clock += 1;
  t.yes().click();
  await settle();
  assert.deepEqual(t.session.calls, answered, 'the ignored press did not start the delay again');
  t.shell.dispose();
});

test('the question in place: after its button moved, a press is ignored until the delay has passed again', async () => {
  let clock = 1000;
  const t = shellOn(asking('Remove'), () => clock);
  await settle();
  clock += 5000;
  box(t.yes(), { x: 10, y: 400, w: 120, h: 44 });
  t.yes().click();
  await settle();
  assert.deepEqual(t.session.calls, [], 'it moved');
  clock += 499;
  t.yes().click();
  await settle();
  assert.deepEqual(t.session.calls, []);
  clock += 1;
  t.yes().click();
  await settle();
  assert.deepEqual(t.session.calls, answered);
  t.shell.dispose();
});

test('the question in place: a press while the page is hidden, or sooner than the delay after it is shown again or its window took focus, is ignored', async () => {
  let clock = 1000;
  const t = shellOn(asking('Remove'), () => clock);
  await settle();
  clock += 5000;
  Object.defineProperty(t.doc, 'visibilityState', { configurable: true, get: () => 'hidden' });
  t.yes().click();
  await settle();
  assert.deepEqual(t.session.calls, [], 'the page is hidden');
  clock += 5000;
  visibility(t.w, t.doc, 'visible');
  t.yes().click();
  await settle();
  assert.deepEqual(t.session.calls, [], 'right after the page became visible');
  clock += 499;
  t.yes().click();
  await settle();
  assert.deepEqual(t.session.calls, []);
  clock += 5000;
  t.w.dispatchEvent(new t.w.Event('focus'));
  clock += 499;
  t.yes().click();
  await settle();
  assert.deepEqual(t.session.calls, [], 'sooner than the delay after the window took focus');
  clock += 1;
  t.yes().click();
  await settle();
  assert.deepEqual(t.session.calls, answered);
  t.shell.dispose();
});

test('the question in place: a button the same paint moves after placing it counts from where it ended up', async () => {
  let clock = 1000;
  const { w, box: container } = win();
  const shell = createShell(container, { mode: 'light', app: { name: 'Groceries' }, activationDelayMs: 500, now: () => clock });
  const session = new ScriptedSession(view(node('stack', {}, { key: '1:/', children: [node('button', { label: 'Remove' }, { key: '1:/b', events: ['press'], handled: ['press'] })] })));
  shell.connect(session, undefined, { inputDelayMs: 0, onRenderError: () => {} });
  await settle();
  // Focus moving to the question scrolls it into view: its box after the paint is not the one measured when it was placed.
  const proto = (w as unknown as { HTMLElement: { prototype: { focus(o?: unknown): void } } }).HTMLElement.prototype;
  const focus = proto.focus;
  proto.focus = function (this: HTMLElement, o?: unknown) {
    const yes = this.closest('.oad-ask')?.querySelector('[data-action="confirm"]');
    if (yes) box(yes, { x: 10, y: 120, w: 120, h: 44 });
    focus.call(this, o);
  };
  try {
    session.push(asking('Remove'));
    await settle();
  } finally {
    proto.focus = focus;
  }
  clock += 500;
  const yes = shell.root.element.querySelector<HTMLButtonElement>('.oad-ask [data-action="confirm"]') as HTMLButtonElement;
  yes.click();
  await settle();
  assert.deepEqual(session.calls, answered);
  shell.dispose();
});

// ---------------------------------------------------------------- the measure itself

test('activation: a button made before it is placed counts from when it was placed, however long it waited outside the page', async () => {
  let clock = 1000;
  const { doc, box: container } = win();
  const root = createHostRoot(container, { mode: 'light', now: () => clock });
  const placedLater = doc.createElement('button');
  const neverPlaced = doc.createElement('button');
  const a = root.activation(() => placedLater);
  const b = root.activation(() => neverPlaced);
  root.app.appendChild(placedLater);
  await settle();
  clock += 500;
  assert.equal(a.elapsed(), 500);
  clock += 5000;
  root.app.appendChild(neverPlaced);
  assert.equal(b.elapsed(), 0, 'placed only now: the time it spent outside the page does not count');
  clock += 499;
  assert.equal(b.elapsed(), 499);
  root.dispose();
});


// ---------------------------------------------------------------- the other approving buttons

interface Opened {
  /** Presses the approving button once. */
  press(): void;
  /** Whether the press was taken. */
  taken(): boolean;
  close(): void;
}

/** One press well after the delay, with no press before it, is taken; a press sooner than the delay is ignored and one at the delay is taken. */
async function holdsTheDelay(open: (clock: () => number) => Promise<Opened>): Promise<void> {
  let clock = 1000;
  const first = await open(() => clock);
  clock += 5000;
  first.press();
  await settle();
  assert.equal(first.taken(), true, 'one press well after the delay is taken');
  first.close();
  const second = await open(() => clock);
  clock += 499;
  second.press();
  await settle();
  assert.equal(second.taken(), false, 'a press sooner than the delay is ignored');
  clock += 1;
  second.press();
  await settle();
  assert.equal(second.taken(), true, 'one press at the delay is taken');
  second.close();
}

test('the confirmation dialog keeps the delay, and one press after it approves', async () => {
  await holdsTheDelay(async (clock) => {
    const { box: container } = win();
    const root = createHostRoot(container, { mode: 'light', now: clock });
    let taken = false;
    void createConfirm(root, { activationDelayMs: 500 })({ action: 'removeItem', description: 'Takes something off the list', input: {} }).then((r) => {
      taken = r === true;
    });
    await settle();
    const approve = root.layer.querySelector<HTMLButtonElement>('dialog [data-action="approve"]') as HTMLButtonElement;
    return { press: () => approve.click(), taken: () => taken, close: () => root.dispose() };
  });
});

for (const moment of ['load', 'call'] as const) {
  test(`the permission ${moment === 'load' ? 'sheet' : 'prompt for a request asked later'} keeps the delay, and one press after it allows`, async () => {
    await holdsTheDelay(async (clock) => {
      const { box: container } = win();
      const root = createHostRoot(container, { mode: 'light', now: clock });
      const approver = createApprover(root, { activationDelayMs: 500 });
      let taken = false;
      void approver.decide([capRequest()], { app, principal: alice, moment }).then((r) => {
        taken = r !== null;
      });
      await settle();
      const allow = root.layer.querySelector<HTMLButtonElement>('dialog [data-action="confirm"]') as HTMLButtonElement;
      return { press: () => allow.click(), taken: () => taken, close: () => root.dispose() };
    });
  });
}

test('a step of the person’s own keeps the delay, and one press after it completes', async () => {
  await holdsTheDelay(async (clock) => {
    const { box: container } = win();
    const root = createHostRoot(container, { mode: 'light', now: clock });
    const steps = createInteractionHost(root, { activationDelayMs: 500 });
    let taken = false;
    void Promise.resolve(steps.ask({ app: { name: 'Pay' }, person: { id: 'alice', kind: 'person' }, interaction: { kind: 'operation', contract: 'com.example:pay', operation: 'confirm', input: {} } } as unknown as InteractionRequest)).then((r) => {
      taken = r.done === true;
    });
    await settle();
    const go = root.layer.querySelector<HTMLButtonElement>('dialog [data-action="approve"]') as HTMLButtonElement;
    return { press: () => go.click(), taken: () => taken, close: () => root.dispose() };
  });
});

test('turning on what an app needs keeps the delay, and one press after it turns it on', async () => {
  await holdsTheDelay(async (clock) => {
    const { box: container } = win();
    const shell = createShell(container, { mode: 'light', app: { name: 'Photos' }, activationDelayMs: 500, now: clock });
    const turned: string[][] = [];
    shell.showTurnedOff([{ key: 'files.read', title: 'See your files' }], (keys) => void turned.push(keys));
    await settle();
    const on = shell.root.element.querySelector<HTMLButtonElement>('[data-action="turn-on"]') as HTMLButtonElement;
    return { press: () => on.click(), taken: () => turned.length > 0, close: () => shell.dispose() };
  });
});
