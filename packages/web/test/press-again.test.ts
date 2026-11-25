/**
 * A press of the person's own on an approving button that comes too soon to
 * count is not silent: the sheet, the prompt and the confirmation say, in one
 * line announced politely, to press again. A press the page makes itself is
 * ignored as before, without the line. Every clock here is a value the test
 * sets.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { PRESS_AGAIN } from '../src/approver.ts';
import { createApprover, createConfirm, createHostRoot } from '../src/index.ts';
import type { HostRoot } from '../src/index.ts';
import { settle } from './paint-helpers.ts';
import { alice, app, capRequest } from './helpers.ts';

const windows: Window[] = [];
const roots: HostRoot[] = [];
after(async () => {
  for (const r of roots) r.dispose();
  for (const w of windows) await w.happyDOM.close();
});

interface Asked {
  w: Window;
  root: HostRoot;
  set(ms: number): void;
  button(): HTMLButtonElement;
  answered(): boolean;
  /** The line that says to press again, if the dialog has one showing. */
  line(): HTMLElement | null;
}

type Kind = 'sheet' | 'prompt' | 'confirmation';

async function asked(kind: Kind): Promise<Asked> {
  const w = new Window({ url: 'http://localhost/', width: 1280, height: 900 });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  let t = 0;
  const root = createHostRoot(container, { mode: 'light', now: () => t });
  roots.push(root);
  let answered = false;
  if (kind === 'confirmation') {
    void createConfirm(root, { activationDelayMs: 500 })({ action: 'removeItem', description: 'Takes something off the list', input: {} }).then((r) => {
      answered = r === true;
    });
  } else {
    void createApprover(root, { activationDelayMs: 500 })
      .decide([capRequest()], { app, principal: alice, moment: kind === 'sheet' ? 'load' : 'call' })
      .then((r) => {
        answered = Object.keys(r).length > 0;
      });
  }
  await settle();
  const selector = kind === 'confirmation' ? 'dialog [data-action="approve"]' : 'dialog [data-action="confirm"]';
  return {
    w,
    root,
    set(ms) {
      t = ms;
    },
    button: () => root.layer.querySelector<HTMLButtonElement>(selector)!,
    answered: () => answered,
    line() {
      const dialog = root.layer.querySelector('dialog');
      if (dialog === null) return null;
      for (const el of Array.from(dialog.querySelectorAll<HTMLElement>('[role="status"]'))) {
        if (!el.hidden && (el.textContent ?? '').includes(PRESS_AGAIN)) return el;
      }
      return null;
    },
  };
}

function trustedClick(a: Asked, el: Element): void {
  const e = new a.w.MouseEvent('click', { bubbles: true, cancelable: true, composed: true }) as unknown as Event;
  Object.defineProperty(e, 'isTrusted', { value: true });
  el.dispatchEvent(e);
}

const LINE_CLASS: Record<Kind, string> = { sheet: 'oad-sheet-status', prompt: 'oad-small oad-muted', confirmation: 'oad-dialog-status' };

for (const kind of ['sheet', 'prompt', 'confirmation'] as const) {
  test(`the ${kind}: a press of the person's own too soon says "${PRESS_AGAIN}", and the next press after the delay answers`, async () => {
    const a = await asked(kind);
    const button = a.button();
    const look = button.getAttribute('class');
    assert.ok(a.line() === null, 'no line before any press');
    // A press the page makes itself, too soon: ignored, and nothing is said.
    a.set(100);
    button.click();
    await settle();
    assert.equal(a.answered(), false);
    assert.ok(a.line() === null, 'a press not marked as the person\'s own is not told');
    // The person's own press, too soon.
    a.set(200);
    trustedClick(a, button);
    await settle();
    assert.equal(a.answered(), false, 'too soon: not an answer');
    const line = a.line();
    assert.ok(line, 'the line is shown');
    assert.equal(line.getAttribute('role'), 'status');
    assert.equal(line.getAttribute('aria-live'), 'polite');
    assert.equal(line.getAttribute('class'), LINE_CLASS[kind], 'a class the dialog already has for a secondary line');
    assert.equal(button.getAttribute('class'), look, 'the button looks as before');
    // Pressed too soon again: still one line, said once.
    a.set(300);
    trustedClick(a, button);
    await settle();
    assert.equal(a.answered(), false);
    assert.equal(((a.line()?.textContent ?? '').match(/Press again/g) ?? []).length, 1);
    // After the delay, one press answers, and the line goes with the dialog.
    a.set(800);
    trustedClick(a, button);
    await settle();
    assert.equal(a.answered(), true, 'the next press after the delay answers');
    assert.ok(a.root.layer.querySelector('dialog') === null, 'the dialog closed');
    assert.ok(a.line() === null, 'no line');
    a.root.dispose();
  });
}

test('the sheet: a press after the delay is never told to press again', async () => {
  const a = await asked('sheet');
  a.set(600);
  trustedClick(a, a.button());
  await settle();
  assert.equal(a.answered(), true);
  a.root.dispose();
});

test('a line that moves the approving button starts its delay when it appears, so the next press after the delay still answers', async () => {
  for (const kind of ['sheet', 'confirmation'] as const) {
    const a = await asked(kind);
    const button = a.button();
    const dialog = a.root.layer.querySelector('dialog')!;
    // The sheet watches its button, the confirmation the whole dialog. Both move down a line once the line shows.
    const watched: Element = kind === 'sheet' ? button : dialog;
    (watched as unknown as { getBoundingClientRect(): unknown }).getBoundingClientRect = () => {
      const y = a.line() === null ? 300 : 320;
      return { left: 100, top: y, x: 100, y, width: 200, height: 48, right: 300, bottom: y + 48 };
    };
    a.set(50);
    a.root.document.dispatchEvent(new a.w.Event('scroll') as unknown as Event);
    a.set(100);
    trustedClick(a, button);
    await settle();
    assert.ok(a.line(), kind);
    a.set(550);
    trustedClick(a, button);
    await settle();
    assert.equal(a.answered(), false, `${kind}: 450 ms after it moved is too soon`);
    a.set(650);
    trustedClick(a, button);
    await settle();
    assert.equal(a.answered(), true, `${kind}: 550 ms after it moved answers`);
    a.root.dispose();
  }
});

test('closing the dialog takes the line with it: "Not now" and Escape', async () => {
  const a = await asked('sheet');
  a.set(100);
  trustedClick(a, a.button());
  await settle();
  assert.ok(a.line());
  trustedClick(a, a.root.layer.querySelector('dialog [data-action="decline"]')!);
  await settle();
  assert.ok(a.root.layer.querySelector('dialog') === null, 'the dialog closed');
  a.root.dispose();
  const c = await asked('confirmation');
  c.set(100);
  trustedClick(c, c.button());
  await settle();
  assert.ok(c.line());
  c.root.layer.querySelector('dialog')!.dispatchEvent(new c.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }) as unknown as Event);
  await settle();
  assert.ok(c.root.layer.querySelector('dialog') === null, 'the dialog closed');
  c.root.dispose();
});
