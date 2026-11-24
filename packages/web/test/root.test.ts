import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHostRoot, elements } from '../src/index.ts';
import type { HostRoot } from '../src/index.ts';
import { dom, key, ticks } from './helpers.ts';

const d = dom();
after(() => d.close());

function simpleDialog(root: HostRoot, label: string): { result: Promise<string>; dismiss(): void } {
  const { h } = elements(root.document);
  return root.openDialog<string>({
    dismissValue: 'dismissed',
    build(control) {
      const title = h('h2', { attrs: { id: `t-${label}`, tabindex: -1 } }, label);
      const first = h('button', { attrs: { type: 'button', 'data-action': 'first' }, on: { click: () => control.done(`${label}:first`) } }, 'First');
      const last = h('button', { attrs: { type: 'button', 'data-action': 'last' }, on: { click: () => control.done(`${label}:last`) } }, 'Last');
      return { content: h('div', null, title, first, last), labelledBy: `t-${label}`, initialFocus: title };
    },
  });
}

test('the root has a shadow root, base styles, tokens, an app region and a dialog layer', () => {
  const root = createHostRoot(d.container);
  assert.ok(root.shadow !== null);
  assert.equal(root.host.parentElement, d.container);
  assert.equal(root.element.parentNode, root.shadow);
  assert.ok(root.element.contains(root.app) && root.element.contains(root.layer));
  assert.equal(root.app.nextElementSibling, root.layer);
  assert.equal((root.shadow as unknown as { adoptedStyleSheets: unknown[] }).adoptedStyleSheets.length, 1);
  assert.equal(root.element.style.getPropertyValue('--oad-color-accent'), '#0f6e6e');
  assert.equal(root.mode, 'light');
  // Styles of the embedding page do not reach inside.
  assert.equal(d.document.querySelector('.oad-root'), null);
  root.dispose();
  assert.equal(root.host.isConnected, false);
});

test('without a shadow root the base styles go to the document and stay scoped', () => {
  const root = createHostRoot(d.container, { shadow: false });
  assert.equal(root.shadow, null);
  assert.ok(d.container.querySelector('.oad-root') === root.element);
  root.dispose();
});

test('modes switch tokens; a design system with hostile tokens is reported and skipped', () => {
  const root = createHostRoot(d.container, { mode: 'dark' });
  assert.equal(root.mode, 'dark');
  assert.equal(root.element.getAttribute('data-mode'), 'dark');
  assert.equal(root.element.style.getPropertyValue('--oad-color-surface'), '#1b1e24');
  root.setMode('light');
  assert.equal(root.element.style.getPropertyValue('--oad-color-surface'), '#ffffff');
  const problems = root.setDesign({ tokens: { color: { surface: '#fff; } * { color: red', text: '#111111' } } });
  assert.equal(problems.length, 1);
  assert.equal(root.element.style.getPropertyValue('--oad-color-surface'), '');
  assert.equal(root.element.style.getPropertyValue('--oad-color-text'), '#111111');
  root.dispose();
});

test('auto mode follows the colour scheme preference', () => {
  const settings = (d.window as unknown as { happyDOM: { settings: { device: { prefersColorScheme: string } } } }).happyDOM.settings;
  settings.device.prefersColorScheme = 'dark';
  try {
    const root = createHostRoot(d.container);
    assert.equal(root.mode, 'dark');
    root.dispose();
  } finally {
    settings.device.prefersColorScheme = 'light';
  }
});

test('dialogs open one at a time, make the app region inert, trap focus and restore it', async () => {
  const outside = d.document.createElement('button');
  d.container.appendChild(outside);
  outside.focus();
  const root = createHostRoot(d.container);
  const appButton = d.document.createElement('button');
  root.app.appendChild(appButton);
  const a = simpleDialog(root, 'A');
  const b = simpleDialog(root, 'B');
  const shadow = root.shadow as ShadowRoot;
  assert.equal(root.layer.querySelectorAll('dialog').length, 1);
  assert.ok(root.app.hasAttribute('inert'));
  const dialog = root.layer.querySelector('dialog') as HTMLElement;
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.equal(dialog.getAttribute('aria-labelledby'), 't-A');
  assert.equal(shadow.activeElement?.textContent, 'A');
  // Tab from the last control wraps to the first; Shift+Tab from the first wraps to the last.
  const last = dialog.querySelector('[data-action="last"]') as HTMLElement;
  const first = dialog.querySelector('[data-action="first"]') as HTMLElement;
  last.focus();
  assert.equal(key(d.window, last, 'Tab').defaultPrevented, true);
  assert.equal(shadow.activeElement, first);
  key(d.window, first, 'Tab', { shiftKey: true });
  assert.equal(shadow.activeElement, last);
  // Escape dismisses A; B opens next.
  key(d.window, dialog, 'Escape');
  assert.equal(await a.result, 'dismissed');
  assert.equal(root.layer.querySelectorAll('dialog').length, 1);
  assert.equal(root.layer.querySelector('h2')?.textContent, 'B');
  (root.layer.querySelector('[data-action="first"]') as HTMLElement).click();
  assert.equal(await b.result, 'B:first');
  assert.equal(root.layer.querySelectorAll('dialog').length, 0);
  assert.equal(root.app.hasAttribute('inert'), false);
  assert.equal(d.document.activeElement, outside);
  root.dispose();
});

test('a dialog closed by the browser counts as dismissed, and disposing dismisses everything', async () => {
  const root = createHostRoot(d.container);
  const a = simpleDialog(root, 'A');
  const dialog = root.layer.querySelector('dialog') as HTMLElement;
  dialog.dispatchEvent(new d.window.Event('cancel', { cancelable: true }) as unknown as Event);
  assert.equal(await a.result, 'dismissed');
  const b = simpleDialog(root, 'B');
  (root.layer.querySelector('dialog') as HTMLElement).dispatchEvent(new d.window.Event('close') as unknown as Event);
  assert.equal(await b.result, 'dismissed');
  const c = simpleDialog(root, 'C');
  const e = simpleDialog(root, 'E');
  const f = simpleDialog(root, 'F');
  f.dismiss();
  assert.equal(await f.result, 'dismissed');
  root.dispose();
  assert.equal(await c.result, 'dismissed');
  assert.equal(await e.result, 'dismissed');
  const late = simpleDialog(root, 'late');
  assert.equal(await late.result, 'dismissed');
  await ticks();
});

test('a dialog placed next to something is placed again when its size or the window changes, and stays inside the window', async () => {
  const w = d.window as unknown as { ResizeObserver?: unknown; innerHeight: number; innerWidth: number; HTMLElement: { prototype: { getBoundingClientRect(): unknown } }; dispatchEvent(e: unknown): void; Event: new (type: string) => unknown };
  const proto = w.HTMLElement.prototype;
  const before = { observer: w.ResizeObserver, box: proto.getBoundingClientRect, height: w.innerHeight, width: w.innerWidth };
  let height = 200;
  const observers: { cb: () => void; watched: unknown[]; connected: boolean }[] = [];
  w.ResizeObserver = class {
    private readonly entry: { cb: () => void; watched: unknown[]; connected: boolean };
    constructor(cb: () => void) {
      this.entry = { cb, watched: [], connected: true };
      observers.push(this.entry);
    }
    observe(el: unknown): void {
      this.entry.watched.push(el);
    }
    disconnect(): void {
      this.entry.connected = false;
    }
  };
  proto.getBoundingClientRect = function (this: { tagName?: string }) {
    return this.tagName === 'DIALOG' ? { top: 0, left: 0, width: 420, height, bottom: height, right: 420 } : { top: 0, left: 0, width: 0, height: 0, bottom: 0, right: 0 };
  };
  w.innerHeight = 600;
  w.innerWidth = 1280;
  try {
    const root = createHostRoot(d.container);
    const { h } = elements(root.document);
    // Something near the foot of the window, as a button at the end of a side bar is.
    const handle = root.openDialog<string>({
      dismissValue: 'dismissed',
      placement: 'anchor',
      anchor: () => ({ top: 540, left: 12, bottom: 584, right: 200 }),
      build() {
        const title = h('h2', { attrs: { id: 't-placed', tabindex: -1 } }, 'Placed');
        return { content: h('div', null, title), labelledBy: 't-placed', initialFocus: title };
      },
    });
    const dialog = root.layer.querySelector('dialog') as HTMLElement;
    const top = (): number => Number.parseFloat(dialog.style.getPropertyValue('top'));
    assert.equal(top(), 332, 'while it is short it sits just above what it belongs to');
    assert.equal(observers.length, 1);
    assert.deepEqual(observers[0]?.watched, [dialog]);

    // Its content arrives and it grows: it moves up by as much, so that its foot stays where it was.
    height = 460;
    observers[0]?.cb();
    assert.equal(top(), 72);
    assert.ok(top() + height <= 600 - 16, 'its foot is inside the window');

    // Taller than the window allows: it starts at the top margin.
    height = 900;
    observers[0]?.cb();
    assert.equal(top(), 16);

    // The window becomes shorter: it is placed again.
    height = 460;
    w.innerHeight = 500;
    w.dispatchEvent(new w.Event('resize'));
    assert.equal(top(), 24);
    assert.ok(top() + height <= 500 - 16);

    // Once it is closed nothing watches it any more.
    handle.dismiss();
    assert.equal(await handle.result, 'dismissed');
    assert.equal(observers[0]?.connected, false);
    w.innerHeight = 900;
    w.dispatchEvent(new w.Event('resize'));
    assert.equal(top(), 24, 'a closed dialog is not moved');
    root.dispose();
  } finally {
    w.ResizeObserver = before.observer;
    proto.getBoundingClientRect = before.box;
    w.innerHeight = before.height;
    w.innerWidth = before.width;
  }
  await ticks();
});
