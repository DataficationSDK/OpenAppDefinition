/**
 * The page's answers to a host's questions to its device, with the
 * browser's position and clipboard played by stand-ins: what the page can
 * say it does, what it sends back, and the dialog that asks for a press
 * where the browser copies or pastes only from one.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import type { InteractionRequest } from '@openappdefinition/providers';
import { COPY_STEP_WORDS, PASTE_STEP_WORDS, createDeviceHost, createHostRoot, createInteractionHost, createShell } from '../src/index.ts';
import type { DeviceOptions, HostRoot } from '../src/index.ts';
import { settle } from './paint-helpers.ts';

const windows: Window[] = [];
after(async () => {
  for (const w of windows) await w.happyDOM.close();
});

function setup(options: DeviceOptions = {}): { root: HostRoot; clock: { t: number }; device: ReturnType<typeof createDeviceHost>; dialog(): HTMLElement | null } {
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const box = doc.createElement('div');
  doc.body.appendChild(box);
  const clock = { t: 0 };
  const root = createHostRoot(box, { mode: 'light', now: () => clock.t });
  const device = createDeviceHost(root, { appName: 'Whereabouts', activationDelayMs: 500, secure: true, permission: null, ...options });
  return { root, clock, device, dialog: () => root.layer.querySelector('dialog') };
}

/** A clipboard whose first `refusals` writes and reads fail as a browser refuses one that did not come from a press. */
function standInClipboard(refusals = 0): { board: NonNullable<DeviceOptions['clipboard']>; text: string; writes: number; reads: number; pressing: boolean; inPress: boolean[] } {
  const state = {
    text: '',
    writes: 0,
    reads: 0,
    pressing: false,
    inPress: [] as boolean[],
    board: {} as NonNullable<DeviceOptions['clipboard']>,
  };
  let left = refusals;
  const refuse = (): boolean => {
    if (left <= 0) return false;
    left--;
    return true;
  };
  state.board = {
    writeText: async (text: string) => {
      state.writes++;
      state.inPress.push(state.pressing);
      if (refuse()) throw Object.assign(new Error('Document is not focused.'), { name: 'NotAllowedError' });
      state.text = text;
    },
    readText: async () => {
      state.reads++;
      state.inPress.push(state.pressing);
      if (refuse()) throw Object.assign(new Error('Read permission denied.'), { name: 'NotAllowedError' });
      return state.text;
    },
  };
  return state;
}

/** Presses a dialog button as a person does: the stand-in clipboard learns that the call came during the press. */
function pressIn(dialog: HTMLElement, action: string, clip?: { pressing: boolean }): void {
  const button = dialog.querySelector(`[data-action="${action}"]`) as HTMLButtonElement;
  if (clip !== undefined) clip.pressing = true;
  button.click();
  if (clip !== undefined) clip.pressing = false;
}

test('a page says it can reach the position and the clipboard only over a secure connection and with the browser interfaces', () => {
  const geolocation = { getCurrentPosition: () => {} };
  const clip = standInClipboard();
  assert.deepEqual(setup({ geolocation, clipboard: clip.board }).device.can(), { position: true, clipboardWrite: true, clipboardRead: true });
  assert.deepEqual(setup({ geolocation, clipboard: clip.board, secure: false }).device.can(), { position: false, clipboardWrite: false, clipboardRead: false });
  assert.deepEqual(setup({ geolocation: null, clipboard: { writeText: clip.board.writeText! } }).device.can(), { position: false, clipboardWrite: true, clipboardRead: false });
  // The page's own window: happy-dom's page is not secure, so it says it can do none of them.
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  const shell = createShell((w.document as unknown as Document).body, { mode: 'light' });
  assert.equal(typeof shell.device.can, 'function');
  assert.equal(typeof shell.device.answer, 'function');
  shell.dispose();
});

test('the position is measured once, with high accuracy only when asked, and only latitude, longitude and accuracy are sent', async () => {
  const asked: PositionOptions[] = [];
  let next: (ok: (p: GeolocationPosition) => void, no: (e: GeolocationPositionError) => void) => void = () => {};
  const geolocation = {
    getCurrentPosition: (ok: PositionCallback, no?: PositionErrorCallback | null, options?: PositionOptions) => {
      asked.push(options ?? {});
      next(ok, (e) => no?.(e));
    },
  };
  const { device } = setup({ geolocation });
  next = (ok) => ok({ coords: { latitude: 51.5, longitude: -0.14, accuracy: 9, altitude: 12, speed: 3, heading: 1, altitudeAccuracy: 4 }, timestamp: 5 } as unknown as GeolocationPosition);
  assert.deepEqual(await device.answer({ what: 'position', highAccuracy: true }), { latitude: 51.5, longitude: -0.14, accuracy: 9 });
  assert.equal(asked[0]!.enableHighAccuracy, true);
  assert.equal(asked[0]!.maximumAge, 0, 'never a position the browser kept from before');
  assert.deepEqual(await device.answer({ what: 'position' }), { latitude: 51.5, longitude: -0.14, accuracy: 9 });
  assert.equal(asked[1]!.enableHighAccuracy, false);
  next = (_ok, no) => no({ code: 1, message: 'User denied Geolocation' } as GeolocationPositionError);
  assert.deepEqual(await device.answer({ what: 'position' }), { failed: 'refused' });
  next = (_ok, no) => no({ code: 2, message: 'Position unavailable' } as GeolocationPositionError);
  assert.deepEqual(await device.answer({ what: 'position' }), { failed: 'none' });
  // A question the host withdrew ends at once, whatever the browser does later.
  next = () => {};
  const controller = new AbortController();
  const waiting = device.answer({ what: 'position' }, { signal: controller.signal });
  controller.abort();
  assert.deepEqual(await waiting, { failed: 'none' });
});

test('text is copied at once when the browser allows it, with no dialog', async () => {
  const clip = standInClipboard();
  const { device, dialog } = setup({ clipboard: clip.board });
  assert.deepEqual(await device.answer({ what: 'copy', text: 'hello' }), { done: true });
  assert.equal(clip.text, 'hello');
  assert.equal(dialog(), null);
  clip.text = 'on the clipboard';
  assert.deepEqual(await device.answer({ what: 'paste', max: 100 }), { done: true, text: 'on the clipboard' });
  clip.text = '';
  assert.deepEqual(await device.answer({ what: 'paste', max: 100 }), { done: true, text: null }, 'a clipboard with no text');
  clip.text = 'x'.repeat(101);
  assert.deepEqual(await device.answer({ what: 'paste', max: 100 }), { failed: 'long' }, 'text longer than the app takes is refused here');
});

test('where the browser copies only from a press, a host dialog shows the beginning of the text and copies from its Copy press', async () => {
  const clip = standInClipboard(1);
  const { root, clock, device, dialog } = setup({ clipboard: clip.board });
  const long = `The meeting is at ten.\u202e Then ${'more text '.repeat(40)}`;
  const answered = device.answer({ what: 'copy', text: long }, { app: { name: 'Notes' }, agent: { id: 'helper', name: 'Helper' } });
  await settle();
  const d = dialog()!;
  assert.ok(d !== null, 'the dialog is shown after the browser refused');
  assert.equal(d.querySelector('h2')?.textContent, COPY_STEP_WORDS.heading('“Notes”'));
  assert.match(d.textContent ?? '', /This browser copies only when you press something on the page/);
  assert.match(d.textContent ?? '', /An agent acting for you started this: Helper\./);
  const shown = d.querySelector('.oad-claim-text')?.textContent ?? '';
  assert.ok(shown.startsWith('“The meeting is at ten. Then'), 'the beginning of the text, as plain text, without the direction mark');
  assert.ok(shown.length <= 124, `cut to a line or two (${shown.length})`);
  assert.equal(d.querySelector('.oad-claim-note')?.textContent, 'Shortened here because it is very long.');
  assert.equal(d.querySelector('[data-action="approve"]')?.textContent, 'Copy');
  pressIn(d, 'approve', clip);
  await settle();
  assert.equal(clip.writes, 1, 'the press right after the dialog appeared is ignored');
  clock.t = 600;
  pressIn(d, 'approve', clip);
  assert.deepEqual(await answered, { done: true });
  assert.equal(clip.text, long, 'the whole text is copied');
  assert.deepEqual(clip.inPress, [false, true], 'the copy that worked came from within the press');
  assert.equal(root.layer.querySelector('dialog'), null);
});

test('Cancel, Escape and a withdrawn question end the dialog as the person not taking the step', async () => {
  const clip = standInClipboard(10);
  const { root, device, dialog } = setup({ clipboard: clip.board });
  const cancelled = device.answer({ what: 'copy', text: 'hi' });
  await settle();
  pressIn(dialog()!, 'decline');
  assert.deepEqual(await cancelled, { failed: 'cancelled' });
  const escaped = device.answer({ what: 'paste', max: 10 });
  await settle();
  dialog()!.dispatchEvent(new (root.document.defaultView as unknown as Window).KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event);
  assert.deepEqual(await escaped, { failed: 'cancelled' });
  const controller = new AbortController();
  const withdrawn = device.answer({ what: 'copy', text: 'hi' }, { signal: controller.signal });
  await settle();
  assert.ok(dialog() !== null);
  controller.abort();
  assert.deepEqual(await withdrawn, { failed: 'cancelled' });
  await settle();
  assert.equal(dialog(), null);
  assert.equal(clip.text, '', 'nothing was copied');
});

test('pasting: the dialog reads from its Paste press, and a browser that still refuses, or refuses outright, is answered as refusing', async () => {
  const clip = standInClipboard(1);
  clip.text = 'from another app';
  const { clock, device, dialog } = setup({ clipboard: clip.board });
  const pasted = device.answer({ what: 'paste', max: 100 });
  await settle();
  const d = dialog()!;
  assert.equal(d.querySelector('h2')?.textContent, PASTE_STEP_WORDS.heading('“Whereabouts”'));
  assert.equal(d.querySelector('.oad-claim'), null, 'nothing of the clipboard is shown before the press');
  clock.t = 600;
  pressIn(d, 'approve', clip);
  assert.deepEqual(await pasted, { done: true, text: 'from another app' });
  assert.deepEqual(clip.inPress, [false, true]);

  const stubborn = standInClipboard(5);
  const second = setup({ clipboard: stubborn.board });
  const refused = second.device.answer({ what: 'copy', text: 'hi' });
  await settle();
  second.clock.t = 600;
  pressIn(second.dialog()!, 'approve', stubborn);
  assert.deepEqual(await refused, { failed: 'refused' });

  const blocked = standInClipboard();
  const third = setup({ clipboard: blocked.board, permission: async (name) => (name === 'clipboard-read' ? 'denied' : 'granted') });
  assert.deepEqual(await third.device.answer({ what: 'paste', max: 10 }), { failed: 'refused' });
  assert.equal(blocked.reads, 0, 'a browser that refuses outright is not asked');
  assert.equal(third.dialog(), null);
  assert.deepEqual(await third.device.answer({ what: 'copy', text: 'ok' }), { done: true });
  assert.deepEqual(await setup({ clipboard: blocked.board, secure: false }).device.answer({ what: 'copy', text: 'ok' }), { failed: 'refused' });
});

test('the dialog is the dialog of a step of the person’s own, with nothing of its own look', async () => {
  const clip = standInClipboard(1);
  const { root, device, dialog } = setup({ clipboard: clip.board });
  const steps = createInteractionHost(root, { activationDelayMs: 500 });
  const photo = steps.ask({ app: { name: 'Notes' }, person: { id: 'alice', kind: 'person' }, interaction: { kind: 'capturePhoto', facing: 'back' } } as unknown as InteractionRequest);
  await settle();
  const shape = (el: Element): string[] => Array.from(el.querySelectorAll('*'), (x) => `${x.tagName}.${x.getAttribute('class') ?? ''}`).filter((s) => !s.startsWith('INPUT') && !s.includes('oad-claim') && !s.startsWith('P.oad-small') && !s.startsWith('FIGURE') && !s.startsWith('BLOCKQUOTE') && !s.startsWith('FIGCAPTION') && !s.startsWith('BDI'));
  const photoShape = shape(dialog()!);
  const photoClass = dialog()!.className;
  assert.match(dialog()!.textContent ?? '', /Take a photo…/);
  pressIn(dialog()!, 'decline');
  await photo;
  const copying = device.answer({ what: 'copy', text: 'hi' });
  await settle();
  assert.deepEqual(shape(dialog()!), photoShape);
  assert.equal(dialog()!.className, photoClass);
  pressIn(dialog()!, 'decline');
  await copying;
});
