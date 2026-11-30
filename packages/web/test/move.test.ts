/**
 * Moving items between places, without a real browser: the Move control of
 * each item and its name, the menu and its keys, the one call back, the
 * copy that shows an item on its way, the item's arrival in its new place,
 * a refusal, and what a place leaves behind when it goes. The browser tests
 * (`move-browser.test.ts`) drag and measure.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHostRoot } from '../src/index.ts';
import { MOVE_WORDS, createMoves } from '../src/paint/move.ts';
import type { MovableItem, Moves, Place } from '../src/paint/move.ts';
import { dom } from './helpers.ts';

interface Board {
  moves: Moves;
  doc: Document;
  layer: HTMLElement;
  lists: Record<string, { box: HTMLElement; ul: HTMLElement; place: Place }>;
  calls: { item: string; to: string }[];
  answers: ((ok: boolean) => void)[];
  /** Draws the lists as given: the item keys in each, by list. */
  draw(content: Record<string, string[]>): void;
  li(key: string): HTMLElement | undefined;
  close(): Promise<void>;
}

const LABELS: Record<string, string> = { a: 'Ideas', b: 'Doing', c: 'Done' };
const NAMES: Record<string, string> = { x: 'Write the notes', y: '', z: 'Fix the load' };

const tick = (ms = 0): Promise<void> => new Promise((r) => setTimeout(r, ms));

function board(): Board {
  const d = dom();
  const root = createHostRoot(d.container, { shadow: false });
  const doc = d.document;
  const layer = doc.createElement('div');
  root.app.append(layer);
  const moves = createMoves(layer, { reducedMotion: () => true });
  const calls: { item: string; to: string }[] = [];
  const answers: ((ok: boolean) => void)[] = [];
  const lists: Board['lists'] = {};
  const elements = new Map<string, HTMLElement>();
  // The places are registered in an order other than the page's.
  for (const id of ['c', 'a', 'b']) {
    const ul = doc.createElement('ul');
    const box = doc.createElement('div');
    box.append(ul);
    lists[id] = { box, ul, place: moves.place(id) };
  }
  for (const id of ['a', 'b', 'c']) root.app.append((lists[id] as { box: HTMLElement }).box);
  const b: Board = {
    moves,
    doc,
    layer,
    lists,
    calls,
    answers,
    draw(content) {
      for (const [id, l] of Object.entries(lists)) {
        const keys = content[id] ?? [];
        // Elements are kept by key, as the painter keeps them.
        const lis = keys.map((k) => {
          let li = elements.get(k);
          if (li === undefined || li.parentElement !== l.ul) {
            li = doc.createElement('li');
            li.textContent = `card ${k}`;
            elements.set(k, li);
          }
          return li;
        });
        for (const child of Array.from(l.ul.children)) if (!lis.includes(child as HTMLElement) && !child.classList.contains('oad-move-on-way')) child.remove();
        for (const li of lis) l.ul.append(li);
        const items: MovableItem[] = keys.map((k, i) => ({ key: k, element: lis[i] as HTMLElement, name: NAMES[k] ?? '', to: Object.keys(LABELS).filter((o) => o !== id && !(id === 'a' && o === 'c' && k === 'z')).map((o) => ({ place: o, label: LABELS[o] as string })) }));
        l.place.set({
          element: l.box,
          container: l.ul,
          items,
          take: (_from, item) => {
            calls.push({ item, to: id });
            return new Promise<boolean>((r) => answers.push(r));
          },
        });
      }
    },
    li: (key) => {
      const el = elements.get(key);
      return el !== undefined && el.isConnected ? el : undefined;
    },
    close: async () => {
      moves.dispose();
      await d.close();
    },
  };
  return b;
}

const control = (b: Board, key: string): HTMLButtonElement => b.li(key)?.querySelector('.oad-move-control') as HTMLButtonElement;
const entries = (b: Board): string[] => Array.from(b.doc.querySelectorAll('.oad-move-menu .oad-move-entry')).map((e) => e.textContent ?? '');
const press = (target: Element, key: string): void => {
  target.dispatchEvent(new (target.ownerDocument.defaultView as unknown as typeof globalThis).KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
};

test('each movable item gets a Move control named for it, by its position when it has no name, and none when it can go nowhere', async () => {
  const b = board();
  b.draw({ a: ['x', 'y'], b: ['z'] });
  await tick();
  assert.equal(control(b, 'x').getAttribute('aria-label'), 'Move Write the notes');
  assert.equal(control(b, 'y').getAttribute('aria-label'), 'Move card y', 'by its first line of text');
  assert.equal(control(b, 'x').getAttribute('aria-haspopup'), 'menu');
  assert.equal(control(b, 'x').getAttribute('type'), 'button');
  assert.equal(b.li('x')?.hasAttribute('data-oad-movable'), true);
  assert.equal(b.lists['a']?.box.hasAttribute('data-oad-place'), true);
  assert.equal(control(b, 'x').hidden, false);
  // An item that may go nowhere keeps no visible control.
  b.lists['b']?.place.set({ element: b.lists['b'].box, items: [{ key: 'z', element: b.li('z') as HTMLElement, name: 'Fix the load', to: [] }], take: async () => true });
  assert.equal(control(b, 'z').hidden, true);
  assert.equal(b.layer.querySelector('.oad-move-live')?.getAttribute('aria-live'), 'polite');
  await b.close();
});

test('the menu names the other places in the order of the page, and its keys move among them', async () => {
  const b = board();
  b.draw({ a: ['x'], b: ['z'] });
  await tick();
  control(b, 'z').click();
  assert.deepEqual(entries(b), ['Move to Ideas', 'Move to Done']);
  assert.equal(control(b, 'z').getAttribute('aria-expanded'), 'true');
  const menu = b.doc.querySelector('.oad-move-menu') as HTMLElement;
  assert.equal(menu.getAttribute('role'), 'menu');
  assert.equal(control(b, 'z').getAttribute('aria-controls'), menu.id);
  const items = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]'));
  assert.equal(b.doc.activeElement, items[0]);
  press(items[0] as HTMLElement, 'ArrowDown');
  assert.equal(b.doc.activeElement, items[1]);
  press(items[1] as HTMLElement, 'ArrowDown');
  assert.equal(b.doc.activeElement, items[0], 'wraps');
  press(items[0] as HTMLElement, 'End');
  assert.equal(b.doc.activeElement, items[1]);
  press(items[1] as HTMLElement, 'Home');
  assert.equal(b.doc.activeElement, items[0]);
  press(items[0] as HTMLElement, 'Escape');
  assert.equal(b.doc.querySelector('.oad-move-menu'), null);
  assert.equal(b.doc.activeElement, control(b, 'z'));
  assert.equal(control(b, 'z').getAttribute('aria-expanded'), 'false');
  press(control(b, 'z'), 'ArrowUp');
  assert.equal(b.doc.activeElement?.textContent, 'Move to Done', 'the up arrow opens it at its last entry');
  // One menu at a time.
  control(b, 'x').click();
  assert.equal(b.doc.querySelectorAll('.oad-move-menu').length, 1);
  assert.equal(control(b, 'z').getAttribute('aria-expanded'), 'false');
  // An item that may not go to a place is not offered it.
  b.draw({ a: ['z'], b: ['x'] });
  await tick();
  control(b, 'z').click();
  assert.deepEqual(entries(b), ['Move to Doing']);
  await b.close();
});

test('choosing a place calls back once; the item is shown on its way there, then drawn there with the focus on its control, and the move is announced', async () => {
  const b = board();
  b.draw({ a: ['x', 'y'], b: ['z'] });
  await tick();
  control(b, 'x').click();
  (b.doc.querySelectorAll('.oad-move-entry')[1] as HTMLElement).click();
  assert.deepEqual(b.calls, [{ item: 'x', to: 'c' }]);
  const copy = b.lists['c']?.ul.querySelector('.oad-move-on-way');
  assert.ok(copy, 'a copy stands in the place it went to');
  assert.equal(copy?.getAttribute('aria-hidden'), 'true');
  assert.equal((copy as HTMLElement & { inert: boolean }).inert, true);
  assert.equal(b.li('x')?.hasAttribute('data-oad-away'), true, 'hidden from sight where it was');
  assert.equal(b.doc.activeElement, control(b, 'x'), 'the focus stays on its control meanwhile');
  assert.equal(control(b, 'x').getAttribute('aria-disabled'), 'true');
  // It cannot be sent again while on its way.
  control(b, 'x').click();
  assert.equal(b.doc.querySelector('.oad-move-menu'), null);
  // The app answers, then draws it where it went.
  b.answers[0]?.(true);
  await tick();
  assert.ok(b.lists['c']?.ul.querySelector('.oad-move-on-way'), 'still shown where it went until it is drawn there');
  b.draw({ a: ['y'], b: ['z'], c: ['x'] });
  await tick();
  assert.equal(b.doc.querySelector('.oad-move-on-way'), null);
  assert.equal(b.lists['c']?.ul.contains(b.li('x') as HTMLElement), true);
  assert.equal(b.doc.activeElement, control(b, 'x'), 'the focus is on its control in its new place');
  assert.equal(b.doc.querySelectorAll('[data-oad-away], [data-oad-moving], [aria-busy]').length, 0);
  await tick(80);
  assert.equal(b.layer.querySelector('.oad-move-live')?.textContent, MOVE_WORDS.moved('Done'));
  assert.deepEqual(b.calls, [{ item: 'x', to: 'c' }]);
  await b.close();
});

test('drawn where it went before the answer, the item waits there as on its way; a refusal brings an item back and says so', async () => {
  const b = board();
  b.draw({ a: ['x'], b: ['z'] });
  await tick();
  control(b, 'x').click();
  (b.doc.querySelectorAll('.oad-move-entry')[0] as HTMLElement).click();
  b.draw({ b: ['z', 'x'] });
  await tick();
  assert.equal(b.doc.querySelector('.oad-move-on-way'), null, 'the copy gave way to the item');
  assert.equal(b.li('x')?.hasAttribute('data-oad-moving'), true, 'shown as on its way until the answer');
  b.answers[0]?.(true);
  await tick();
  assert.equal(b.li('x')?.hasAttribute('data-oad-moving'), false);
  // A refusal.
  control(b, 'z').click();
  (b.doc.querySelectorAll('.oad-move-entry')[1] as HTMLElement).click();
  assert.deepEqual(b.calls[1], { item: 'z', to: 'c' });
  b.answers[1]?.(false);
  await tick(80);
  assert.equal(b.doc.querySelector('.oad-move-on-way'), null);
  assert.equal(b.li('z')?.hasAttribute('data-oad-away'), false, 'back where it was');
  assert.equal(b.doc.activeElement, control(b, 'z'));
  // A refusal is shown and said by the caller, as any refused act is: the moves add no words of their own.
  assert.equal(b.layer.querySelector('.oad-move-live')?.textContent, MOVE_WORDS.moved(LABELS['b'] as string));
  await b.close();
});

test('a menu whose item is gone closes; a place that goes takes its controls and marks with it', async () => {
  const b = board();
  b.draw({ a: ['x'], b: ['z'] });
  await tick();
  control(b, 'x').click();
  b.draw({ a: ['x'], b: ['z'] });
  await tick();
  assert.equal(b.doc.querySelectorAll('.oad-move-menu').length, 1, 'drawn again, it stays');
  // Drawn by a new element: the menu follows it and keeps the focus on its entry.
  const entry = b.doc.querySelectorAll<HTMLElement>('.oad-move-entry')[1] as HTMLElement;
  entry.focus();
  const old = b.li('x') as HTMLElement;
  old.remove();
  b.draw({ a: ['x'], b: ['z'] });
  await tick();
  assert.notEqual(b.li('x'), old);
  assert.equal(b.doc.querySelectorAll('.oad-move-menu').length, 1);
  assert.equal(b.li('x')?.querySelector('.oad-move-menu') !== null, true);
  assert.equal(b.doc.activeElement?.textContent, 'Move to Done');
  assert.equal(control(b, 'x').getAttribute('aria-expanded'), 'true');
  b.draw({ b: ['z'] });
  await tick();
  assert.equal(b.doc.querySelector('.oad-move-menu'), null, 'its item is gone');
  const z = b.li('z') as HTMLElement;
  b.lists['b']?.place.dispose();
  assert.equal(z.querySelector('.oad-move-control'), null);
  assert.equal(z.hasAttribute('data-oad-movable'), false);
  assert.equal(b.lists['b']?.box.hasAttribute('data-oad-place'), false);
  await b.close();
});

/** Two lists drawn by hand: "a" takes an item at a position and holds an item that cannot move, "b" does not. */
function ordered(): { doc: Document; moves: Moves; a: Place; b: Place; abox: HTMLElement; ul: HTMLElement; li: Record<string, HTMLElement>; calls: unknown[][]; set(): void; close(): Promise<void> } {
  const d = dom();
  const root = createHostRoot(d.container, { shadow: false });
  const doc = d.document;
  const layer = doc.createElement('div');
  root.app.append(layer);
  const moves = createMoves(layer, { reducedMotion: () => true });
  const abox = doc.createElement('div');
  const ul = doc.createElement('ul');
  const bbox = doc.createElement('div');
  abox.append(ul);
  root.app.append(abox, bbox);
  const li: Record<string, HTMLElement> = {};
  for (const [k, text] of [['x', 'Book the venue'], ['pin', 'Read the rules'], ['y', ''], ['z', `  ${'A very long line '.repeat(8)}\nand a second line`]] as const) {
    const el = doc.createElement('li');
    el.textContent = text;
    li[k] = el;
    ul.append(el);
  }
  const calls: unknown[][] = [];
  const a = moves.place('a');
  const b = moves.place('b');
  const to = [{ place: 'b', label: 'Later' }];
  const set = (): void => {
    a.set({
      element: abox,
      container: ul,
      items: (['x', 'y', 'z'] as const).map((k) => ({ key: k, element: li[k] as HTMLElement, name: '', to })),
      drawn: Array.from(ul.children) as HTMLElement[],
      reorder: true,
      take: (...args: unknown[]) => {
        calls.push(['a', ...args]);
        return new Promise<boolean>(() => undefined);
      },
    });
    b.set({ element: bbox, items: [], take: (...args: unknown[]) => {
      calls.push(['b', ...args]);
      return new Promise<boolean>(() => undefined);
    } });
  };
  set();
  return { doc, moves, a, b, abox, ul, li, calls, set, close: async () => {
    moves.dispose();
    await d.close();
  } };
}

test('an item without a name of its own is named by its first line of text, at most 80 characters, and by its position, counting every item drawn, when it shows no text', async () => {
  const o = ordered();
  await tick();
  const name = (k: string): string | null => o.li[k]?.querySelector('.oad-move-control')?.getAttribute('aria-label') ?? null;
  assert.equal(name('x'), 'Move Book the venue');
  assert.equal(name('y'), 'Move item 3', 'by its position, the item that cannot move counted');
  const long = name('z') as string;
  assert.equal(long.startsWith('Move A very long line A very long line'), true);
  assert.equal(long.length, 'Move '.length + 80 - 1, 'its first line, cut at 80 characters and trimmed');
  assert.equal(o.li['pin']?.querySelector('.oad-move-control'), null, 'an item that cannot move has no control');
  // The menu is labeled as the control is.
  (o.li['x']?.querySelector('.oad-move-control') as HTMLButtonElement).click();
  assert.equal(o.doc.querySelector('.oad-move-menu')?.getAttribute('aria-label'), 'Move Book the venue');
  await o.close();
});

test('in a place that takes a position the menu orders the item first, with only the entries that move it and none that repeats the one beside it, and the place is called with the position; a place without it is called without one', async () => {
  const o = ordered();
  await tick();
  const entriesOf = (k: string): string[] => {
    (o.li[k]?.querySelector('.oad-move-control') as HTMLButtonElement).click();
    return Array.from(o.doc.querySelectorAll('.oad-move-menu .oad-move-entry')).map((e) => e.textContent ?? '');
  };
  assert.deepEqual(entriesOf('x'), ['Move down', 'Move to bottom', 'Move to Later']);
  // The third of four: "Move to bottom" would do what "Move down" does, so it is left out.
  assert.deepEqual(entriesOf('y'), ['Move up', 'Move down', 'Move to top', 'Move to Later']);
  assert.equal(o.doc.querySelectorAll('.oad-move-menu [role="separator"]').length, 1, 'a rule between the two kinds of entries');
  assert.deepEqual(entriesOf('z'), ['Move up', 'Move to top', 'Move to Later']);
  // Move up from the last place: before the item that cannot move, which counts.
  (o.doc.querySelector('.oad-move-entry') as HTMLElement).click();
  assert.deepEqual(o.calls, [['a', 'a', 'z', 2]]);
  const copy = o.ul.querySelector('.oad-move-on-way');
  assert.equal(copy?.nextElementSibling, o.li['y'], 'the copy on its way stands at the position chosen');
  assert.equal(o.li['z']?.hasAttribute('data-oad-away'), true, 'hidden from sight where it was');
  // To the place without positions: two arguments, as before.
  (o.li['x']?.querySelector('.oad-move-control') as HTMLButtonElement).click();
  (Array.from(o.doc.querySelectorAll('.oad-move-entry')).find((e) => e.textContent === 'Move to Later') as HTMLElement).click();
  assert.deepEqual(o.calls[1], ['b', 'a', 'x']);
  await o.close();
});

test('drawn where it was sent before the answer, an item put elsewhere in its own place shows as on its way there, and its copy gives way', async () => {
  const o = ordered();
  await tick();
  (o.li['x']?.querySelector('.oad-move-control') as HTMLButtonElement).click();
  (Array.from(o.doc.querySelectorAll('.oad-move-entry')).find((e) => e.textContent === 'Move to bottom') as HTMLElement).click();
  assert.deepEqual(o.calls, [['a', 'a', 'x', 3]]);
  assert.equal(o.li['x']?.hasAttribute('data-oad-away'), true);
  // The app draws it at the bottom.
  o.ul.append(o.li['x'] as HTMLElement);
  o.set();
  await tick();
  assert.equal(o.ul.querySelector('.oad-move-on-way'), null, 'the copy gave way to the item');
  assert.equal(o.li['x']?.hasAttribute('data-oad-away'), false);
  assert.equal(o.li['x']?.hasAttribute('data-oad-moving'), true, 'shown as on its way until the answer');
  await o.close();
});

test('the words the host says about moving', () => {
  assert.equal(MOVE_WORDS.control('Write the notes'), 'Move Write the notes');
  assert.equal(MOVE_WORDS.control(MOVE_WORDS.unnamed(3)), 'Move item 3');
  assert.equal(MOVE_WORDS.entry('Done'), 'Move to Done');
  assert.equal(MOVE_WORDS.moved('Done'), 'Moved to Done.');
  assert.deepEqual([MOVE_WORDS.up, MOVE_WORDS.down, MOVE_WORDS.top, MOVE_WORDS.bottom], ['Move up', 'Move down', 'Move to top', 'Move to bottom']);
  assert.equal(MOVE_WORDS.placed(2, 5), 'Moved to position 2 of 5.');
});
