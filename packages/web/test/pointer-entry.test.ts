/**
 * `countFromPointerEntry`: in a page drawn in a frame of another page, a
 * press of a mouse that was already inside the page gives its window the
 * focus without starting the activation delays again; they count from when
 * the mouse came in. A press of the mouse counts only from when that mouse
 * came in, also in a window that has the focus, and a change of the window's
 * size starts the delays again. Every other way of gaining the focus starts
 * them again, and without the option nothing changes. Every event here is marked as the
 * person's own unless the test says otherwise, and every clock is a value
 * the test sets.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { createApprover, createHostRoot } from '../src/index.ts';
import type { Activation, HostRoot } from '../src/index.ts';
import { settle } from './paint-helpers.ts';
import { alice, app, capRequest } from './helpers.ts';

const windows: Window[] = [];
const roots: HostRoot[] = [];
after(async () => {
  for (const r of roots) r.dispose();
  for (const w of windows) await w.happyDOM.close();
});

interface Page {
  w: Window;
  doc: Document;
  root: HostRoot;
  set(ms: number): void;
  /** A button-like box that never moves, watched by an activation made now. */
  button(): Activation;
  /** A pointer event of this kind at this point, on the page's body. */
  pointer(type: string, at?: { x: number; y: number }, extra?: { pointerType?: string; trusted?: boolean; relatedTarget?: EventTarget | null; screen?: { x: number; y: number } }): void;
  /** The window gains the focus. */
  focus(trusted?: boolean): void;
  blur(): void;
  visibility(state: 'hidden' | 'visible'): void;
}

function page(countFromPointerEntry: boolean | undefined): Page {
  const w = new Window({ url: 'http://localhost/', width: 1280, height: 900 });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  let t = 0;
  const root = createHostRoot(container, { mode: 'light', now: () => t, ...(countFromPointerEntry === undefined ? {} : { countFromPointerEntry }) });
  roots.push(root);
  const mark = <E extends Event>(e: E, trusted: boolean): E => {
    if (trusted) Object.defineProperty(e, 'isTrusted', { value: true });
    return e;
  };
  return {
    w,
    doc,
    root,
    set(ms) {
      t = ms;
    },
    button() {
      const el = doc.createElement('button');
      (el as unknown as { getBoundingClientRect(): unknown }).getBoundingClientRect = () => ({ left: 10, top: 10, x: 10, y: 10, width: 80, height: 30, right: 90, bottom: 40 });
      doc.body.appendChild(el);
      return root.activation(() => el);
    },
    pointer(type, at = { x: 50, y: 25 }, extra = {}) {
      const e = new w.PointerEvent(type, { pointerType: extra.pointerType ?? 'mouse', clientX: at.x, clientY: at.y, screenX: extra.screen?.x ?? at.x, screenY: extra.screen?.y ?? at.y + 100, bubbles: true, composed: true, relatedTarget: (extra.relatedTarget ?? null) as never });
      doc.body.dispatchEvent(mark(e as unknown as Event, extra.trusted !== false));
    },
    focus(trusted = true) {
      w.dispatchEvent(mark(new w.FocusEvent('focus') as unknown as Event, trusted) as never);
    },
    blur() {
      w.dispatchEvent(mark(new w.FocusEvent('blur') as unknown as Event, true) as never);
    },
    visibility(state) {
      Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => state });
      doc.dispatchEvent(new w.Event('visibilitychange') as unknown as Event);
    },
  };
}

/** A press of the mouse that gives the window the focus: down, the focus it gives, up. */
function pressWithFocus(p: Page, at?: { x: number; y: number }, pointerType = 'mouse'): void {
  p.pointer('pointerdown', at, { pointerType });
  p.focus();
  p.pointer('pointerup', at, { pointerType });
}

test('without the option, focus gained by a press of a mouse that was inside starts the delay again, as it always did', async () => {
  for (const option of [undefined, false]) {
    const p = page(option);
    const b = p.button();
    p.pointer('pointerover');
    p.pointer('pointermove');
    p.set(600);
    pressWithFocus(p);
    assert.equal(b.elapsed(), 0, `option ${String(option)}`);
    p.set(1000);
    assert.equal(b.elapsed(), 400);
  }
});

test('focus gained by a press of a mouse that came in for the whole delay counts from when it came in', async () => {
  const p = page(true);
  const b = p.button();
  p.pointer('pointerover');
  p.pointer('pointermove');
  p.set(600);
  pressWithFocus(p);
  assert.equal(b.elapsed(), 600);
});

test('a press sooner than the delay after the mouse came in counts only from when it came in', async () => {
  const p = page(true);
  const b = p.button();
  p.set(400);
  p.pointer('pointerover');
  p.set(600);
  pressWithFocus(p);
  assert.equal(b.elapsed(), 200, 'the mouse came in 200 ms before the press');
  p.set(900);
  assert.equal(b.elapsed(), 500);
});

test('the second press of a double press whose first press was outside the page does not count', async () => {
  const p = page(true);
  const b = p.button();
  // The first press was outside: the page saw nothing of it. The mouse comes in and presses at once.
  p.set(5000);
  p.pointer('pointerover');
  p.pointer('pointermove');
  p.set(5080);
  pressWithFocus(p);
  assert.equal(b.elapsed(), 80, 'it counts from when the mouse came in, 80 ms before: too soon');
  // A press of a mouse first seen at that press, too.
  const q = page(true);
  const c = q.button();
  q.set(5000);
  pressWithFocus(q);
  assert.equal(c.elapsed(), 0);
});

test('focus that comes without a press of the mouse, by the keyboard, starts the delay again even with the mouse inside', async () => {
  const p = page(true);
  const b = p.button();
  p.pointer('pointerover');
  p.set(600);
  p.focus();
  assert.equal(b.elapsed(), 0);
});

test('focus that comes once the press is handled is not taken as that press\'s', async () => {
  const p = page(true);
  const b = p.button();
  p.pointer('pointerover');
  p.set(600);
  p.pointer('pointerdown');
  await new Promise<void>((r) => p.w.setTimeout(r, 5));
  p.focus();
  assert.equal(b.elapsed(), 0);
  // Nor after the press was let go.
  const q = page(true);
  const c = q.button();
  q.pointer('pointerover');
  q.set(600);
  q.pointer('pointerdown');
  q.pointer('pointerup');
  q.focus();
  assert.equal(c.elapsed(), 0);
});

test('a touch or a pen starts the delay again, whatever the mouse did before', async () => {
  for (const kind of ['touch', 'pen']) {
    const p = page(true);
    const b = p.button();
    p.pointer('pointerover', undefined, { pointerType: kind });
    p.pointer('pointermove', undefined, { pointerType: kind });
    p.set(600);
    pressWithFocus(p, undefined, kind);
    assert.equal(b.elapsed(), 0, kind);
    // A mouse inside before a touch press is no longer taken as inside.
    const q = page(true);
    const c = q.button();
    q.pointer('pointerover');
    q.set(600);
    q.pointer('pointerdown', undefined, { pointerType: kind });
    q.focus();
    q.pointer('pointerdown');
    assert.equal(c.elapsed(), 0, `${kind} after a mouse`);
  }
});

test('events not marked as the person\'s own are not read: neither the mouse coming in nor the focus', async () => {
  const p = page(true);
  const b = p.button();
  p.pointer('pointerover', undefined, { trusted: false });
  p.pointer('pointermove', undefined, { trusted: false });
  p.set(600);
  pressWithFocus(p);
  assert.equal(b.elapsed(), 0, 'the mouse came in at the press');
  const q = page(true);
  const c = q.button();
  q.pointer('pointerover');
  q.set(600);
  q.pointer('pointerdown');
  q.focus(false);
  assert.equal(c.elapsed(), 0, 'a focus not marked as the person\'s own starts the delay again');
});

test('the mouse is no longer inside once the window lost the focus, the page was hidden, or the mouse left the page', async () => {
  const cases: [string, (p: Page) => void][] = [
    ['the window lost the focus', (p) => p.blur()],
    ['the page was hidden and shown', (p) => {
      p.visibility('hidden');
      p.visibility('visible');
    }],
    ['the mouse left the page', (p) => p.pointer('pointerout', undefined, { relatedTarget: null })],
    ['the browser took the pointer over', (p) => p.pointer('pointercancel')],
  ];
  for (const [name, gone] of cases) {
    const p = page(true);
    const b = p.button();
    p.pointer('pointerover');
    p.set(100);
    gone(p);
    // Back at the same place without a move the page saw, and pressed.
    p.set(900);
    pressWithFocus(p);
    assert.equal(b.elapsed(), 0, name);
  }
  // Moving between parts of the page is not leaving it.
  const p = page(true);
  const b = p.button();
  p.pointer('pointerover');
  p.pointer('pointerout', undefined, { relatedTarget: p.doc.body });
  p.set(600);
  pressWithFocus(p);
  assert.equal(b.elapsed(), 600);
});

test('a press where the mouse was not last seen counts as the mouse coming in at the press', async () => {
  const p = page(true);
  const b = p.button();
  p.pointer('pointerover', { x: 50, y: 25 });
  p.pointer('pointermove', { x: 50, y: 25 });
  p.set(600);
  // The page moved under a mouse that stood still, or the mouse went out and came back unseen.
  pressWithFocus(p, { x: 50, y: 225 });
  assert.equal(b.elapsed(), 0);
});

test('focus never makes the delay count from earlier than it already did', async () => {
  const p = page(true);
  const b = p.button();
  p.pointer('pointerover');
  p.set(300);
  p.visibility('visible');
  p.pointer('pointermove');
  p.set(700);
  pressWithFocus(p);
  // The mouse came in at 0, but the page became visible at 300: it counts from 300.
  assert.equal(b.elapsed(), 400);
  // And a sheet shown after the mouse came in counts from when it was shown.
  p.set(2000);
  p.blur();
  p.pointer('pointerover');
  p.set(2400);
  const later = p.button();
  p.set(2700);
  pressWithFocus(p);
  assert.equal(later.elapsed(), 300);
});

test('the permission sheet in a frame: one press of the mouse, after it came in and stayed for the delay, allows', async () => {
  for (const option of [true, false]) {
    const p = page(option);
    const approver = createApprover(p.root, { activationDelayMs: 500 });
    let answer: unknown;
    void approver.decide([capRequest()], { app, principal: alice, moment: 'load' }).then((r) => {
      answer = r;
    });
    await settle();
    const allow = p.root.layer.querySelector<HTMLButtonElement>('dialog [data-action="confirm"]')!;
    p.pointer('pointerover');
    p.pointer('pointermove');
    p.set(700);
    pressWithFocus(p);
    const click = new p.w.MouseEvent('click', { bubbles: true, composed: true }) as unknown as Event;
    Object.defineProperty(click, 'isTrusted', { value: true });
    allow.dispatchEvent(click);
    await settle();
    if (option) {
      assert.ok(answer !== undefined && Object.keys(answer as object).length > 0, 'allowed with one press');
    } else {
      assert.equal(answer, undefined, 'without the option the first press is ignored');
      assert.ok((p.root.layer.textContent ?? '').includes('Press again to confirm.'));
    }
    p.root.dispose();
  }
});

test('disposing the root removes what it listens to for the mouse', async () => {
  const p = page(true);
  const added: string[] = [];
  const removed: string[] = [];
  const doc = p.doc as unknown as { addEventListener: (...a: unknown[]) => void; removeEventListener: (...a: unknown[]) => void };
  const add = doc.addEventListener.bind(doc);
  const remove = doc.removeEventListener.bind(doc);
  doc.addEventListener = (...a: unknown[]) => {
    added.push(String(a[0]));
    add(...a);
  };
  doc.removeEventListener = (...a: unknown[]) => {
    removed.push(String(a[0]));
    remove(...a);
  };
  const q = createHostRoot(p.doc.body, { countFromPointerEntry: true });
  q.dispose();
  for (const type of ['pointerover', 'pointermove', 'pointerdown', 'pointerup', 'pointerout', 'pointercancel']) {
    assert.ok(added.includes(type), `listens to ${type}`);
    assert.ok(removed.includes(type), `stops listening to ${type}`);
  }
});

test('a mouse seen somewhere else after being still, as when the page around moved this one, counts as coming in when it is seen again', async () => {
  // The browser told the page of a mouse at one place, then nothing for a second, then of the mouse far from there.
  const p = page(true);
  const b = p.button();
  p.pointer('pointerover', { x: 28, y: 23 });
  p.pointer('pointermove', { x: 28, y: 23 });
  p.set(1000);
  p.pointer('pointermove', { x: 155, y: 2 });
  p.pointer('pointermove', { x: 368, y: 45 });
  p.set(1100);
  pressWithFocus(p, { x: 368, y: 45 });
  assert.equal(b.elapsed(), 100, 'it counts from when the mouse was seen again, 100 ms before the press');
  // A mouse that keeps moving keeps the time since it came in, and so does one that rests and then presses where it rests.
  const q = page(true);
  const c = q.button();
  q.pointer('pointerover', { x: 10, y: 10 });
  for (let i = 1; i <= 20; i++) {
    q.set(i * 16);
    q.pointer('pointermove', { x: 10 + i * 10, y: 10 + i * 2 });
  }
  q.set(900);
  pressWithFocus(q, { x: 210, y: 50 });
  assert.equal(c.elapsed(), 900);
  // A hand that trembles a pixel or two after resting is still resting.
  const r = page(true);
  const d = r.button();
  r.pointer('pointerover', { x: 100, y: 100 });
  r.set(800);
  r.pointer('pointermove', { x: 102, y: 101 });
  r.set(900);
  pressWithFocus(r, { x: 102, y: 101 });
  assert.equal(d.elapsed(), 900);
});

test('a mouse that comes back to the same place in the page after the page itself moved on the screen counts as coming in when it is seen again', async () => {
  // The mouse rests on the button; the page around moves this page down; the person presses elsewhere and follows the button.
  const p = page(true);
  const b = p.button();
  p.pointer('pointerover', { x: 368, y: 45 }, { screen: { x: 400, y: 200 } });
  p.set(1400);
  p.pointer('pointermove', { x: 368, y: 45 }, { screen: { x: 400, y: 500 } });
  p.set(1450);
  p.pointer('pointerdown', { x: 368, y: 45 }, { screen: { x: 400, y: 500 } });
  p.focus();
  assert.equal(b.elapsed(), 50);
  // And a press alone, without a move, where the page moved under a mouse that stood still.
  const q = page(true);
  const c = q.button();
  q.pointer('pointerover', { x: 368, y: 45 }, { screen: { x: 400, y: 200 } });
  q.set(1400);
  q.pointer('pointerdown', { x: 368, y: 45 }, { screen: { x: 400, y: 500 } });
  q.focus();
  assert.equal(c.elapsed(), 0);
});

/** A press of the mouse in a window that has the focus already: down and up, with no focus event between. */
function pressFocused(p: Page, at?: { x: number; y: number }, screen?: { x: number; y: number }): void {
  p.pointer('pointerdown', at, screen === undefined ? {} : { screen });
  p.pointer('pointerup', at, screen === undefined ? {} : { screen });
}

/** The window changes size, as when the page around lays the frame out anew. */
function resize(p: Page): void {
  p.w.dispatchEvent(new p.w.Event('resize') as never);
}

test('in a window that has the focus, a press of a mouse never seen before is not an answer and says to press again; the same press after the delay allows', async () => {
  const p = page(true);
  const approver = createApprover(p.root, { activationDelayMs: 500 });
  let answer: unknown;
  void approver.decide([capRequest()], { app, principal: alice, moment: 'load' }).then((r) => {
    answer = r;
  });
  await settle();
  const allow = p.root.layer.querySelector<HTMLButtonElement>('dialog [data-action="confirm"]')!;
  const click = (): void => {
    const e = new p.w.MouseEvent('click', { bubbles: true, composed: true }) as unknown as Event;
    Object.defineProperty(e, 'isTrusted', { value: true });
    allow.dispatchEvent(e);
  };
  // The sheet has been shown for longer than the delay; the page has seen nothing of the mouse until it presses.
  p.set(700);
  pressFocused(p);
  click();
  await settle();
  assert.equal(answer, undefined, 'the first press is not an answer');
  assert.ok((p.root.layer.textContent ?? '').includes('Press again to confirm.'), 'the person is told to press again');
  // The same press, at the same place, once the mouse has been there for the delay.
  p.set(1300);
  pressFocused(p);
  click();
  await settle();
  assert.ok(answer !== undefined && Object.keys(answer as object).length > 0, 'the second press allows');
  p.root.dispose();
});

test('in a window that has the focus, a press at another place in the page with the mouse at the same place on the screen, as when the frame moved under a resting mouse, does not count', async () => {
  const p = page(true);
  const b = p.button();
  p.pointer('pointerover', { x: 368, y: 45 }, { screen: { x: 400, y: 200 } });
  p.pointer('pointermove', { x: 368, y: 45 }, { screen: { x: 400, y: 200 } });
  p.set(1400);
  pressFocused(p, { x: 368, y: 95 }, { x: 400, y: 200 });
  assert.equal(b.elapsed(), 0);
  // Pressed again there once the delay has passed, it counts.
  p.set(1900);
  pressFocused(p, { x: 368, y: 95 }, { x: 400, y: 200 });
  assert.equal(b.elapsed(), 500);
});

test('in a window that has the focus, a mouse that has been inside for longer than the delay and travels to the button without stopping keeps the time since it came in', async () => {
  const p = page(true);
  const b = p.button();
  // It came in at 0, and rested with a hand that trembles by a pixel, never still for as long as `STILL_MS`.
  p.pointer('pointerover', { x: 300, y: 300 });
  const rest: [number, number, number][] = [[150, 301, 300], [300, 300, 301], [420, 301, 301]];
  for (const [t, x, y] of rest) {
    p.set(t);
    p.pointer('pointermove', { x, y });
  }
  // From 450, less than the delay before the press, it travels to the button in small steps, one every 16 ms.
  let at = { x: 301, y: 301 };
  for (let t = 450; t <= 882; t += 16) {
    p.set(t);
    at = { x: at.x + 8, y: at.y - 4 };
    p.pointer('pointermove', at);
  }
  p.set(900);
  pressFocused(p, at);
  assert.equal(b.elapsed(), 900, 'it counts from when the mouse came in, and from when the button was shown');
});

test('in a window that has the focus, a press of a mouse that came in less than the delay before does not count, and one that came in longer before does', async () => {
  for (const [came, expected] of [[300, 300], [600, 600]] as const) {
    const p = page(true);
    const b = p.button();
    p.set(1000);
    p.pointer('pointerover');
    p.pointer('pointermove');
    p.set(1000 + came);
    pressFocused(p);
    assert.equal(b.elapsed(), expected, `came in ${came} ms before the press`);
    assert.equal(b.elapsed() >= 500, came >= 500);
  }
});

test('a press within 1 pixel of where the mouse was last seen is the same mouse, and 2 pixels away it came in anew; after resting, a move of 3 pixels is the same mouse and of 4 pixels it came in anew; while it moves, a move of 40 pixels is the same mouse', async () => {
  const cases: [string, (p: Page) => void, number][] = [
    ['a press 1 pixel away', (p) => {
      p.set(900);
      pressFocused(p, { x: 101, y: 101 });
    }, 900],
    ['a press 2 pixels away', (p) => {
      p.set(900);
      pressFocused(p, { x: 102, y: 100 });
    }, 0],
    ['a press 2 pixels away on the screen only', (p) => {
      p.set(900);
      pressFocused(p, { x: 100, y: 100 }, { x: 100, y: 202 });
    }, 0],
    ['a move of 3 pixels after resting', (p) => {
      p.set(300);
      p.pointer('pointermove', { x: 103, y: 100 });
      p.set(900);
      pressFocused(p, { x: 103, y: 100 });
    }, 900],
    ['a move of 4 pixels after resting', (p) => {
      p.set(300);
      p.pointer('pointermove', { x: 104, y: 100 });
      p.set(900);
      pressFocused(p, { x: 104, y: 100 });
    }, 600],
    ['a move of 4 pixels on the screen only after resting', (p) => {
      p.set(300);
      p.pointer('pointermove', { x: 100, y: 100 }, { screen: { x: 100, y: 204 } });
      p.set(900);
      pressFocused(p, { x: 100, y: 100 }, { x: 100, y: 204 });
    }, 600],
    ['a move of 40 pixels after resting for less than `STILL_MS`', (p) => {
      p.set(150);
      p.pointer('pointermove', { x: 140, y: 100 });
      p.set(900);
      pressFocused(p, { x: 140, y: 100 });
    }, 900],
  ];
  for (const [name, then, expected] of cases) {
    const p = page(true);
    const b = p.button();
    p.pointer('pointerover', { x: 100, y: 100 });
    then(p);
    assert.equal(b.elapsed(), expected, name);
  }
});

test('with the option, a change of the window\'s size starts the delays again, also for a mouse that has been inside all along; without it, a change of size that does not move the button changes nothing', async () => {
  const p = page(true);
  const b = p.button();
  p.pointer('pointerover');
  p.pointer('pointermove');
  p.set(600);
  resize(p);
  assert.equal(b.elapsed(), 0);
  p.set(800);
  pressFocused(p);
  assert.equal(b.elapsed(), 200, 'the press counts from the change of size');
  for (const option of [undefined, false]) {
    const q = page(option);
    const c = q.button();
    q.set(600);
    resize(q);
    assert.equal(c.elapsed(), 600, `option ${String(option)}`);
  }
});

test('the window\'s size is listened to only with the option, and no longer once the root is disposed', async () => {
  // The root's own listeners for `resize`, told apart from those of the page's own parts (a media query listens to it too) by the difference the option makes.
  const listened = (option: boolean): { added: unknown[]; left: unknown[] } => {
    const p = page(option);
    const win = p.w as unknown as { addEventListener: (...a: unknown[]) => void; removeEventListener: (...a: unknown[]) => void };
    const add = win.addEventListener.bind(win);
    const remove = win.removeEventListener.bind(win);
    const added: unknown[] = [];
    const left = new Set<unknown>();
    win.addEventListener = (...a: unknown[]) => {
      if (a[0] === 'resize') {
        added.push(a[1]);
        left.add(a[1]);
      }
      add(...a);
    };
    win.removeEventListener = (...a: unknown[]) => {
      if (a[0] === 'resize') left.delete(a[1]);
      remove(...a);
    };
    const q = createHostRoot(p.doc.body, { countFromPointerEntry: option });
    q.dispose();
    return { added, left: [...left] };
  };
  const without = listened(false);
  const withIt = listened(true);
  assert.equal(withIt.added.length, without.added.length + 1, 'one listener more with the option');
  assert.equal(withIt.left.length, without.left.length, `the root's own is removed once it is disposed: ${String(withIt.left.length)} left, ${String(without.left.length)} without the option`);
});

test('without the option, a press in a window that has the focus counts from when the button was shown, whatever is known of the mouse', async () => {
  for (const option of [undefined, false]) {
    const cases: [string, (p: Page) => void][] = [
      ['a mouse first seen at its press', (p) => pressFocused(p)],
      ['a mouse that came in just before', (p) => {
        p.set(650);
        p.pointer('pointerover');
        p.set(700);
        pressFocused(p);
      }],
      ['a press somewhere else than the mouse was last seen', (p) => {
        p.pointer('pointerover', { x: 50, y: 25 });
        p.set(700);
        pressFocused(p, { x: 50, y: 225 });
      }],
      ['a move after resting', (p) => {
        p.pointer('pointerover', { x: 50, y: 25 });
        p.set(650);
        p.pointer('pointermove', { x: 150, y: 25 });
        p.set(700);
        pressFocused(p, { x: 150, y: 25 });
      }],
    ];
    for (const [name, then] of cases) {
      const p = page(option);
      const b = p.button();
      p.set(700);
      then(p);
      assert.equal(b.elapsed(), 700, `option ${String(option)}: ${name}`);
    }
  }
});
