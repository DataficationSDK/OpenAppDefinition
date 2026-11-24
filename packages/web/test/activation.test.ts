/**
 * The activation delay on every approving button: a press sooner than the
 * delay after the button appeared in the page, after it moved, or after the
 * page became visible again is ignored; one press later than that, with
 * nothing moved, is taken. Every clock here is a value the test sets.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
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

// ---------------------------------------------------------------- moves seen when they happen

/**
 * Keeps the scroll and resize listeners added on the window, the document and shadow roots of window `w`
 * (not those on single elements), and counts those added after a mark that are still there.
 */
function watchListeners(w: Window, doc: Document): { mark(): number; since(mark: number): number; restore(): void } {
  const owner = (o: object): { addEventListener: (...a: unknown[]) => void; removeEventListener: (...a: unknown[]) => void } => {
    let p: object | null = o;
    while (p !== null && !Object.prototype.hasOwnProperty.call(p, 'addEventListener')) p = Object.getPrototypeOf(p);
    return p as never;
  };
  const protos = [...new Set([owner(doc), owner(w)])];
  const saved = protos.map((p) => ({ p, add: p.addEventListener, remove: p.removeEventListener }));
  const live: { target: unknown; type: string; fn: unknown; capture: boolean; seq: number }[] = [];
  let seq = 0;
  const capture = (o: unknown): boolean => (typeof o === 'boolean' ? o : typeof o === 'object' && o !== null && (o as { capture?: boolean }).capture === true);
  for (const { p, add, remove } of saved) {
    p.addEventListener = function (this: unknown, type: unknown, fn: unknown, o?: unknown) {
      if ((type === 'scroll' || type === 'resize') && !live.some((l) => l.target === this && l.type === type && l.fn === fn && l.capture === capture(o))) live.push({ target: this, type, fn, capture: capture(o), seq: ++seq });
      return add.call(this, type, fn, o);
    };
    p.removeEventListener = function (this: unknown, type: unknown, fn: unknown, o?: unknown) {
      const i = live.findIndex((l) => l.target === this && l.type === type && l.fn === fn && l.capture === capture(o));
      if (i >= 0) live.splice(i, 1);
      return remove.call(this, type, fn, o);
    };
  }
  return {
    mark: () => seq,
    since: (mark) => live.filter((l) => l.seq > mark && (l.target === w || l.target === doc || (l.target as Node).nodeType === 11)).length,
    restore: () => {
      for (const { p, add, remove } of saved) {
        p.addEventListener = add;
        p.removeEventListener = remove;
      }
    },
  };
}

const scrolled = (t: { w: Window; doc: Document }): void => void t.doc.dispatchEvent(new t.w.Event('scroll') as unknown as Event);

test('a scroll long before the press does not cost it: one press later than the delay after the scroll answers', async () => {
  let clock = 1000;
  const t = shellOn(asking('Remove'), () => clock);
  await settle();
  clock += 5000;
  // The page scrolled: the button is somewhere else in the window.
  box(t.yes(), { x: 10, y: 200, w: 120, h: 44 });
  scrolled(t);
  clock += 500;
  t.yes().click();
  await settle();
  assert.deepEqual(t.session.calls, answered);
  t.shell.dispose();
});

test('a press sooner than the delay after a scroll is ignored, and one at the delay answers', async () => {
  let clock = 1000;
  const t = shellOn(asking('Remove'), () => clock);
  await settle();
  clock += 5000;
  box(t.yes(), { x: 10, y: 200, w: 120, h: 44 });
  scrolled(t);
  clock += 499;
  t.yes().click();
  await settle();
  assert.deepEqual(t.session.calls, [], 'too soon after the scroll');
  clock += 1;
  t.yes().click();
  await settle();
  assert.deepEqual(t.session.calls, answered, 'the delay counts from the scroll');
  t.shell.dispose();
});

test('a part of the app that scrolls, and a window that changes size, start the delay when they happen', async () => {
  for (const how of ['part', 'window'] as const) {
    let clock = 1000;
    const t = shellOn(asking('Remove'), () => clock);
    await settle();
    clock += 5000;
    box(t.yes(), { x: 10, y: how === 'part' ? 260 : 330, w: 120, h: 44 });
    if (how === 'part') t.root.app.dispatchEvent(new t.w.Event('scroll') as unknown as Event);
    else t.w.dispatchEvent(new t.w.Event('resize'));
    clock += 499;
    t.yes().click();
    await settle();
    assert.deepEqual(t.session.calls, [], `too soon after the ${how} moved it`);
    clock += 1;
    t.yes().click();
    await settle();
    assert.deepEqual(t.session.calls, answered, `one press after the delay, counted from when the ${how} moved it`);
    t.shell.dispose();
  }
});

test('a later paint that moves the question starts its delay when it paints: a press sooner is ignored, one after the delay answers', async () => {
  for (const wait of [499, 500]) {
    let clock = 1000;
    const t = shellOn(asking('Remove'), () => clock);
    await settle();
    // Its place follows the page: each button drawn before it puts it one row lower.
    const yes = t.yes();
    (yes as unknown as { getBoundingClientRect(): unknown }).getBoundingClientRect = () => {
      const y = 44 * Array.from(t.root.element.querySelectorAll('button')).indexOf(yes);
      return { left: 10, top: y, x: 10, y, width: 120, height: 44, right: 130, bottom: y + 44 };
    };
    clock += 600;
    yes.click();
    await settle();
    assert.deepEqual(t.session.calls, [], 'a press on a button that was never measured where it is now is ignored');
    clock += 5000;
    // The app adds a line above the control that asked; the question stays at its control, one row lower.
    t.session.push(view(node('stack', {}, { key: '1:/', children: [node('button', { label: 'Added' }, { key: '1:/a', events: ['press'], handled: ['press'] }), node('button', { label: 'Remove' }, { key: '1:/b', events: ['press'], handled: ['press'] })] }), { questions: [question('q1', '1:/b')] }));
    await settle();
    assert.equal(t.yes(), yes, 'the same question, moved');
    clock += wait;
    yes.click();
    await settle();
    assert.deepEqual(t.session.calls, wait < 500 ? [] : answered);
    t.shell.dispose();
  }
});

test('no scroll or resize listener is left once the question is answered, dismissed, or the view is gone', async () => {
  for (const end of ['answered', 'dismissed', 'disposed'] as const) {
    let clock = 1000;
    const { w, doc } = win();
    const spy = watchListeners(w, doc);
    try {
      const container = doc.body.lastElementChild as HTMLElement;
      const shell = createShell(container, { mode: 'light', app: { name: 'Groceries' }, activationDelayMs: 500, now: () => clock });
      const quiet = view(node('stack', {}, { key: '1:/', children: [node('button', { label: 'Remove' }, { key: '1:/b', events: ['press'], handled: ['press'] })] }));
      const session = new ScriptedSession(quiet);
      shell.connect(session, undefined, { inputDelayMs: 0, onRenderError: () => {} });
      await settle();
      // The page's own listeners (the painter's and the shell's) are not counted: only those added once the question is asked.
      const before = spy.mark();
      session.push(asking('Remove'));
      await settle();
      assert.ok(spy.since(before) > 0, 'moves are watched while the question waits');
      clock += 5000;
      if (end === 'disposed') shell.dispose();
      else {
        shell.root.element.querySelector<HTMLButtonElement>(`.oad-ask [data-action="${end === 'answered' ? 'confirm' : 'cancel'}"]`)?.click();
        await settle();
        assert.deepEqual(session.calls, [{ kind: 'answer', question: 'q1', yes: end === 'answered' }]);
        // The runtime takes the question back once it has its answer.
        session.push(quiet);
        await settle();
        assert.equal(shell.root.element.querySelector('.oad-ask'), null);
      }
      assert.equal(spy.since(before), 0, `nothing watches once the question is ${end}`);
      if (end !== 'disposed') shell.dispose();
    } finally {
      spy.restore();
    }
  }
});

test('no scroll or resize listener is left once a host dialog closes, or once a button that is never ended has left the page', async () => {
  let clock = 1000;
  const { w, doc, box: container } = win();
  const spy = watchListeners(w, doc);
  try {
    const root = createHostRoot(container, { mode: 'light', now: () => clock });
    const before = spy.mark();
    const pending = createConfirm(root, { activationDelayMs: 500 })({ action: 'removeItem', description: 'Takes something off the list', input: {} });
    await settle();
    assert.ok(spy.since(before) > 0);
    (root.layer.querySelector('dialog [data-action="decline"]') as HTMLButtonElement | null)?.click();
    assert.equal(await pending, false);
    assert.equal(spy.since(before), 0, 'nothing watches once the dialog is dismissed');
    root.dispose();
    // The button to turn on what an app needs is never ended by its owner: once it has left the page, the next move drops it.
    const shellBox = doc.createElement('div');
    doc.body.appendChild(shellBox);
    const shell = createShell(shellBox, { mode: 'light', app: { name: 'Photos' }, activationDelayMs: 500, now: () => clock });
    const shellBefore = spy.mark();
    shell.showTurnedOff([{ key: 'files.read', title: 'See your files' }], () => {});
    await settle();
    assert.ok(spy.since(shellBefore) > 0);
    shell.showClosed('"Photos" stays closed.');
    doc.dispatchEvent(new w.Event('scroll') as unknown as Event);
    assert.equal(spy.since(shellBefore), 0, 'nothing watches once the button has left the page');
    shell.dispose();
  } finally {
    spy.restore();
  }
});

test('at most 32 activations are watched; one beyond them still finds a move at the press', async () => {
  let clock = 1000;
  const { w, doc, box: container } = win();
  const root = createHostRoot(container, { mode: 'light', now: () => clock });
  const buttons = Array.from({ length: 40 }, () => root.app.appendChild(doc.createElement('button')));
  const shown = buttons.map((b) => root.activation(() => b));
  await settle();
  clock += 5000;
  for (const b of buttons) box(b, { x: 10, y: 300, w: 120, h: 44 });
  doc.dispatchEvent(new w.Event('scroll') as unknown as Event);
  clock += 500;
  const counts = shown.map((a) => a.elapsed());
  assert.deepEqual(counts.slice(0, 32), Array(32).fill(500), 'watched: counted from the scroll');
  assert.deepEqual(counts.slice(32), Array(8).fill(0), 'not watched: the move is found at the press, and the press is ignored');
  root.dispose();
});

test('watching a button for moves does not keep it alive once it left the page and nothing else holds it', async () => {
  setFlagsFromString('--expose_gc');
  const gc = runInNewContext('gc') as () => void;
  const { doc, box: container } = win();
  const root = createHostRoot(container, { mode: 'light' });
  const refs: WeakRef<object>[] = [];
  (() => {
    for (let i = 0; i < 10; i++) {
      const b = doc.createElement('button');
      root.app.appendChild(b);
      root.activation(() => b);
      refs.push(new WeakRef(b));
      b.remove();
    }
  })();
  await settle();
  for (let i = 0; i < 5; i++) {
    gc();
    await settle(1);
  }
  assert.equal(refs.filter((r) => r.deref() !== undefined).length, 0);
  root.dispose();
});
