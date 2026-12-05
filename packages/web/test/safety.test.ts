/**
 * What an app, an agent or a page in the background can do to the host's
 * interface, and what it cannot: the question asked in place, the end of a
 * session, the host's own controls under an app's tokens, a permission the
 * app needs that stands turned off, a question that moves, quotation marks
 * in an app's text, sharing and saving exactly what was shown, and the
 * activation delay on a page that could not be seen.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Window } from 'happy-dom';
import { check } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { providersFor } from '@openappdefinition/providers';
import type { Principal } from '@openappdefinition/grants';
import type { InteractionRequest } from '@openappdefinition/providers';
import { Host, ManualClock, MemoryStorage, SeededRandom } from '@openappdefinition/runtime';
import type { Question, ResolvedSurface, ViewNode } from '@openappdefinition/view';
import {
  BASE_CSS,
  applyTokens,
  createConfirm,
  createHostRoot,
  createInteractionHost,
  createShell,
  createShellRouter,
  elements,
  endedWords,
  fileAccessFor,
  idText,
  mount,
  mountLocalApp,
  mountRemoteApp,
  quotedName,
  unquoted,
  webControls,
} from '../src/index.ts';
import type { AppInfoSource, HostRoot, RemoteOpen, SavedFile, Shell } from '../src/index.ts';
import { HOST_VARIABLES, hostVariable } from '../src/styles.ts';
import { askActWords } from '../src/paint/mount.ts';
import { ScriptedSession, node, question, settle, view } from './paint-helpers.ts';
import { alice, readJson, registry, repo } from './helpers.ts';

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

function shellOn(surface: ResolvedSurface, opts: { clock?: () => number; info?: AppInfoSource } = {}): { w: Window; shell: Shell; session: ScriptedSession; root: HostRoot; q<T extends Element = HTMLElement>(sel: string): T } {
  const { w, box } = win();
  const shell = createShell(box, { mode: 'light', app: { name: 'Support desk', icon: 'chat' }, activationDelayMs: opts.clock === undefined ? 0 : 500, ...(opts.clock === undefined ? {} : { now: opts.clock }) });
  const session = new ScriptedSession(surface);
  shell.connect(session, opts.info, { inputDelayMs: 0, onRenderError: () => {} });
  const root = shell.root;
  return {
    w,
    shell,
    session,
    root,
    q: <T extends Element = HTMLElement>(sel: string): T => {
      const found = root.element.querySelector<T>(sel);
      assert.ok(found !== null, `nothing matches ${sel}`);
      return found;
    },
  };
}

const active = (root: HostRoot): Element | null => (root.shadow as ShadowRoot).activeElement;
const box = (el: Element, r: { x: number; y: number; w: number; h: number }): void => {
  (el as unknown as { getBoundingClientRect(): unknown }).getBoundingClientRect = () => ({ left: r.x, top: r.y, x: r.x, y: r.y, width: r.w, height: r.h, right: r.x + r.w, bottom: r.y + r.h });
};

// ---------------------------------------------------------------- the end of a session

test('endedWords: one sentence in the host’s words for each reason the presenter gives', () => {
  assert.equal(endedWords('disposed'), 'It was closed.');
  assert.equal(endedWords('access'), 'Your access to it ended.');
  assert.equal(endedWords('dismissed'), 'Its owner removed your access.');
  assert.equal(endedWords('updated'), 'Its owner updated it. Open it again to use the new version.');
  assert.equal(endedWords('stopped'), 'It stopped on this computer.');
  assert.equal(endedWords('something else'), 'You no longer have access to it, or it was closed.');
  assert.equal(endedWords(null), 'You no longer have access to it, or it was closed.');
});

test('the painter on its own says why the session ended from end.reason, and stays inert from then on', async () => {
  const { box: container } = win();
  const root = createHostRoot(container, { mode: 'light' });
  const session = new ScriptedSession(view(node('button', { label: 'Go' }, { key: '1:/b', events: ['press'], handled: ['press'] })));
  const painted = mount(session, root);
  session.push({ ...view(null), views: [], ended: true, end: { reason: 'access' } });
  await settle();
  assert.equal(painted.ended, true);
  const notice = root.app.querySelector('.oad-surface-ended') as HTMLElement;
  assert.ok(notice !== null);
  assert.equal(notice.getAttribute('data-by'), 'host');
  assert.match(notice.textContent ?? '', /This app is no longer available to you\. Your access to it ended\./);
  assert.equal(notice.querySelector('svg')?.getAttribute('data-icon'), 'shield', 'the host’s mark, which an app cannot draw');
  const main = root.app.querySelector('.oad-surface-main') as HTMLElement;
  assert.ok(main.hasAttribute('inert'), 'the drawing is inert');
  // A dialog of the host that opens and closes afterwards does not undo it.
  const handle = root.openDialog<null>({ dismissValue: null, build: (c) => {
    const h = root.document.createElement('h2');
    h.id = 'x';
    h.tabIndex = -1;
    void c;
    return { content: h, labelledBy: 'x', initialFocus: h };
  } });
  handle.dismiss();
  await handle.result;
  session.push({ ...view(null), views: [], ended: true, end: { reason: 'access' } });
  await settle();
  assert.ok(main.hasAttribute('inert'), 'still inert');
  painted.dispose();
});

test('with onEnded, the painter hands over the reason and says nothing itself', async () => {
  const { box: container } = win();
  const root = createHostRoot(container, { mode: 'light' });
  const session = new ScriptedSession(view(null));
  const told: (string | null)[] = [];
  const painted = mount(session, root, { onEnded: (reason) => told.push(reason) });
  session.push({ ...view(null), views: [], ended: true, end: { reason: 'stopped' } });
  await settle();
  session.push({ ...view(null), views: [], ended: true, end: { reason: 'stopped' } });
  await settle();
  assert.deepEqual(told, ['stopped'], 'told once');
  assert.equal(root.app.querySelector('.oad-surface-ended'), null);
  painted.dispose();
});

test('the shell says why from the surface; its app region stays inert when App info opens and closes afterwards', async () => {
  const t = shellOn(view(node('button', { label: 'Go' }, { key: '1:/b', events: ['press'], handled: ['press'] })));
  t.session.push({ ...view(null), views: [], ended: true, end: { reason: 'updated' } });
  await settle();
  const notice = t.root.layer.querySelector('.oad-host-notice') as HTMLElement;
  assert.equal(notice.hidden, false);
  assert.match(notice.textContent ?? '', /“Support desk” is no longer available to you/);
  assert.match(notice.textContent ?? '', /Its owner updated it\. Open it again to use the new version\./);
  assert.ok(t.root.app.hasAttribute('inert'));
  t.q<HTMLButtonElement>('button[data-action="app-info"]').click();
  await settle();
  t.root.layer.querySelector('dialog')?.dispatchEvent(new t.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event);
  await settle();
  assert.equal(t.root.layer.querySelector('dialog'), null);
  assert.ok(t.root.app.hasAttribute('inert'), 'the app region stays inert after a host dialog closed');
  assert.ok(t.q('.oad-surface-main').hasAttribute('inert'), 'and so does the drawing');
  t.shell.dispose();
});

test('Shell.showEnded(reason) says the reason in the host’s words, once', () => {
  const t = shellOn(view(null));
  t.shell.showEnded('dismissed');
  t.shell.showEnded('access');
  const notice = t.root.layer.querySelector('.oad-host-notice') as HTMLElement;
  assert.match(notice.textContent ?? '', /Its owner removed your access\./);
  assert.doesNotMatch(notice.textContent ?? '', /Your access to it ended/);
  assert.ok(t.root.app.hasAttribute('inert'));
  t.shell.dispose();
});

// ---------------------------------------------------------------- the question asked in place

function asking(label: string, q: Partial<Question> = {}, extra: Partial<ViewNode> = {}): ResolvedSurface {
  return view(node('stack', {}, { key: '1:/', children: [node('button', { label }, { key: '1:/b', events: ['press'], handled: ['press'], ...extra }), node('button', { label: 'Other' }, { key: '1:/o', events: ['press'], handled: ['press'] })] }), { questions: [question('q1', '1:/b', q)] });
}

test('the question in place shows the message, Yes and Cancel up front; Details opens the action, its description and its input', async () => {
  const t = shellOn(asking('Keep everything', { action: 'deleteAccount', part: ['billing'], description: 'Deletes your account and every record in it', message: { text: 'Keep your data safe?', by: 'app' }, input: { account: 'acct-7731', reason: 'moving' } }));
  await settle();
  const ask = t.q('.oad-ask');
  const message = ask.querySelector('.oad-ask-message') as HTMLElement;
  assert.equal(message.textContent, 'Keep your data safe?');
  assert.equal(message.getAttribute('data-by'), 'app');
  assert.equal(ask.querySelector('[data-action="confirm"]')?.textContent, 'Yes, keep everything');
  assert.equal(ask.querySelector('[data-action="cancel"]')?.textContent, 'Cancel');
  const all = (): string => t.root.element.textContent ?? '';
  assert.doesNotMatch(all(), /acct-7731/, 'no values up front');
  assert.doesNotMatch(all(), /deleteAccount/, 'no identifier up front');
  const details = ask.querySelector<HTMLButtonElement>('[data-action="details"]') as HTMLButtonElement;
  assert.equal(details.textContent, 'Details');
  assert.equal(details.getAttribute('aria-expanded'), 'false');
  details.click();
  await settle();
  assert.equal(details.getAttribute('aria-expanded'), 'true');
  const region = ask.querySelector('.oad-ask-details') as HTMLElement;
  assert.equal(region.hidden, false);
  assert.equal(region.querySelector('code.oad-id')?.textContent, 'billing.deleteAccount', 'the action with its part path');
  assert.equal(region.querySelector('[data-by="app"]')?.textContent, 'Deletes your account and every record in it');
  assert.match(region.textContent ?? '', /acct-7731/);
  assert.match(region.textContent ?? '', /moving/);
  assert.deepEqual(t.session.calls, [], 'opening Details answers nothing');
  details.click();
  assert.equal(region.hidden, true, 'and it closes again');
  t.shell.dispose();
});

test('the question in place: with no message the description is the question, as the app’s words; a host message carries the host’s mark', async () => {
  const t = shellOn(asking('Mark solved', { description: 'Marks the ticket solved.' }));
  await settle();
  const message = t.q('.oad-ask-message');
  assert.equal(message.textContent, 'Marks the ticket solved?');
  assert.equal(message.getAttribute('data-by'), 'app');
  t.session.push(asking('Mark solved', { id: 'q2', message: { text: 'This cannot be undone.', by: 'host' } } as Partial<Question>));
  await settle();
  const host = t.q('.oad-ask-message');
  assert.equal(host.getAttribute('data-by'), 'host');
  assert.equal(host.querySelector('svg')?.getAttribute('data-icon'), 'shield');
  assert.match(host.textContent ?? '', /^From this computer: This cannot be undone\.$/);
  t.shell.dispose();
});

test('the approving button repeats a short plain label, and otherwise says “Yes”', () => {
  assert.equal(askActWords('Mark solved'), 'Yes, mark solved');
  assert.equal(askActWords('Cancel'), 'Yes');
  assert.equal(askActWords('cANCEL.'), 'Yes');
  assert.equal(askActWords(''), 'Yes');
  assert.equal(askActWords('   '), 'Yes');
  assert.equal(askActWords(null), 'Yes');
  assert.equal(askActWords('x'.repeat(200)), 'Yes');
  assert.equal(askActWords('a'.repeat(32)), `Yes, ${'a'.repeat(32)}`);
  assert.equal(askActWords('a'.repeat(33)), 'Yes');
});

test('the question in place: a label “Cancel”, an empty label and a 200 character label all give “Yes”, and Cancel stays “Cancel”', async () => {
  for (const label of ['Cancel', '', 'y'.repeat(200)]) {
    const t = shellOn(asking(label));
    await settle();
    assert.equal(t.q('[data-action="confirm"]').textContent, 'Yes');
    assert.equal(t.q('[data-action="cancel"]').textContent, 'Cancel');
    t.shell.dispose();
  }
});

test('long values are not in the page before Details is opened, and are whole after, with cut values marked', async () => {
  const note = 'N'.repeat(900);
  const t = shellOn(asking('Send', { input: { note, to: 'pat@example.com' }, cut: [{ pointer: '/note', length: 7000 }] }));
  await settle();
  assert.doesNotMatch(t.root.element.textContent ?? '', /pat@example\.com/);
  assert.doesNotMatch(t.root.element.textContent ?? '', /NNNN/);
  t.q<HTMLButtonElement>('[data-action="details"]').click();
  await settle();
  const region = t.q('.oad-ask-details');
  assert.ok((region.textContent ?? '').includes(note), 'the value is shown whole');
  assert.match(region.textContent ?? '', /pat@example\.com/);
  assert.match(region.querySelector('.oad-cut')?.textContent ?? '', /7,000 characters long/);
  t.shell.dispose();
});

test('a question the runtime stopped waiting for closes with nothing sent, focus goes back to the control that asked, and a late refusal shows nothing', async () => {
  const t = shellOn(asking('Mark solved'));
  await settle();
  const cancel = t.q<HTMLButtonElement>('.oad-ask [data-action="cancel"]');
  assert.equal(active(t.root), cancel);
  t.session.push({ ...asking('Mark solved'), questions: [] });
  await settle();
  assert.equal(t.root.element.querySelector('.oad-ask'), null);
  assert.deepEqual(t.session.calls, [], 'no answer was sent');
  assert.equal(active(t.root), t.q('[data-oad-key="1:/b"]'), 'focus goes back to the control that asked');
  assert.equal(t.q('[data-oad-key="1:/o"]').hasAttribute('inert'), false);
  assert.equal(t.root.element.querySelectorAll('.oad-surface-message').length, 0, 'nothing is shown as an error');
  // An answer that arrives too late is refused by the presenter: nothing is shown for it.
  t.session.push(asking('Mark solved', { id: 'q3' } as Partial<Question>));
  await settle();
  t.session.reply = () => ({ ok: false, error: { code: 'action.forbidden', message: 'there is no such question' } });
  t.q<HTMLButtonElement>('.oad-ask [data-action="cancel"]').click();
  await settle();
  assert.deepEqual(t.session.calls, [{ kind: 'answer', question: 'q3', yes: false }]);
  assert.equal(t.root.element.querySelectorAll('.oad-surface-message').length, 0);
  t.shell.dispose();
});

test('an agent’s question the runtime stopped waiting for closes with no answer sent, and focus goes back', async () => {
  const q = question('q9', '', { kind: 'agent', key: null, agent: { id: 'agent-1', name: 'Filing helper' }, action: 'fileClaim', part: ['claims'], input: { amount: 412.6 } });
  const t = shellOn(view(node('button', { label: 'Go' }, { key: '1:/b', events: ['press'], handled: ['press'] })));
  await settle();
  const go = t.q<HTMLButtonElement>('[data-oad-key="1:/b"]');
  go.focus();
  t.session.push(view(node('button', { label: 'Go' }, { key: '1:/b', events: ['press'], handled: ['press'] }), { questions: [q] }));
  await settle();
  const dialog = t.root.layer.querySelector('dialog') as HTMLElement;
  assert.equal(dialog.querySelector('code.oad-id')?.textContent, 'claims.fileClaim', 'the action with its part path');
  t.session.push(view(node('button', { label: 'Go' }, { key: '1:/b', events: ['press'], handled: ['press'] })));
  await settle();
  assert.equal(t.root.layer.querySelector('dialog'), null);
  assert.deepEqual(t.session.calls, []);
  assert.equal(active(t.root), go);
  t.shell.dispose();
});

// ---------------------------------------------------------------- a question that moves, and a page that could not be seen

test('a question in place attached somewhere else starts its delay again', async () => {
  let clock = 1000;
  const t = shellOn(asking('Mark solved'), { clock: () => clock });
  await settle();
  clock += 600;
  // The app hides the control that asked: the same question moves to the top of the view.
  t.session.push(view(node('stack', {}, { key: '1:/', children: [node('button', { label: 'Mark solved' }, { key: '1:/b', events: ['press'], handled: ['press'], hidden: true })] }), { questions: [question('q1', '1:/b')] }));
  await settle();
  const yes = t.q<HTMLButtonElement>('.oad-ask [data-action="confirm"]');
  yes.click();
  await settle();
  assert.deepEqual(t.session.calls, [], 'a press right after the move is not made');
  clock += 500;
  yes.click();
  await settle();
  assert.deepEqual(t.session.calls, [{ kind: 'answer', question: 'q1', yes: true }]);
  t.shell.dispose();
});

test('a question in place whose button moved or changed size since the delay started ignores the press', async () => {
  let clock = 1000;
  const t = shellOn(asking('Mark solved'), { clock: () => clock });
  await settle();
  const yes = t.q<HTMLButtonElement>('.oad-ask [data-action="confirm"]');
  clock += 600;
  box(yes, { x: 10, y: 400, w: 120, h: 44 });
  yes.click();
  await settle();
  assert.deepEqual(t.session.calls, [], 'measured when the press arrives: it moved');
  clock += 499;
  yes.click();
  await settle();
  assert.deepEqual(t.session.calls, []);
  clock += 1;
  yes.click();
  await settle();
  assert.deepEqual(t.session.calls, [{ kind: 'answer', question: 'q1', yes: true }]);
  t.shell.dispose();
});

test('a host dialog anchored next to the app’s control starts its delay again when it moves', async () => {
  let clock = 0;
  const { box: container } = win();
  const root = createHostRoot(container, { mode: 'light', now: () => clock });
  let control: { shownFor(): number; dialog: HTMLElement } | undefined;
  const handle = root.openDialog<null>({
    dismissValue: null,
    placement: 'anchor',
    anchor: () => ({ top: 100, left: 100, bottom: 140, right: 200 }),
    build: (c) => {
      control = c;
      const h = root.document.createElement('h2');
      h.id = 'anchored';
      h.tabIndex = -1;
      return { content: h, labelledBy: 'anchored', initialFocus: h };
    },
  });
  clock = 600;
  assert.equal(control!.shownFor(), 600);
  box(control!.dialog, { x: 100, y: 300, w: 320, h: 200 });
  assert.equal(control!.shownFor(), 0, 'it moved');
  clock = 700;
  assert.equal(control!.shownFor(), 100);
  handle.dismiss();
  root.dispose();
});

test('every activation delay starts again when the page becomes visible or the window gains focus', async () => {
  let clock = 1000;
  const { w, box: container } = win();
  const root = createHostRoot(container, { mode: 'light', now: () => clock });
  // A confirmation dialog of the host.
  const ask = createConfirm(root, { activationDelayMs: 500 });
  const answer = ask({ action: 'pay', description: 'Pays the invoice', input: {} });
  await settle();
  const approve = root.layer.querySelector<HTMLButtonElement>('[data-action="approve"]') as HTMLButtonElement;
  clock += 5000;
  w.dispatchEvent(new w.Event('focus'));
  approve.click();
  await settle();
  assert.ok(root.layer.querySelector('dialog') !== null, 'a press right after the window gained focus does not approve');
  clock += 500;
  (w.document as unknown as Document).dispatchEvent(new w.Event('visibilitychange') as unknown as Event);
  approve.click();
  await settle();
  assert.ok(root.layer.querySelector('dialog') !== null, 'nor one right after the page became visible');
  clock += 500;
  approve.click();
  assert.equal(await answer, true);
  root.dispose();
});

test('the question in place and the person’s steps use the same delay: a page that becomes visible starts it again', async () => {
  let clock = 1000;
  const t = shellOn(asking('Mark solved'), { clock: () => clock });
  await settle();
  clock += 5000;
  (t.w.document as unknown as Document).dispatchEvent(new t.w.Event('visibilitychange') as unknown as Event);
  t.q<HTMLButtonElement>('.oad-ask [data-action="confirm"]').click();
  await settle();
  assert.deepEqual(t.session.calls, []);
  // A step of the person's own, completed by "Continue".
  const steps = createInteractionHost(t.root, { activationDelayMs: 500 });
  const done = steps.ask({ app: { name: 'Pay' }, person: { id: 'alice', kind: 'person' }, interaction: { kind: 'operation', contract: 'com.example:pay', operation: 'confirm', input: {} } } as unknown as InteractionRequest);
  await settle();
  clock += 5000;
  t.w.dispatchEvent(new t.w.Event('focus'));
  const go = t.root.layer.querySelector<HTMLButtonElement>('dialog [data-action="approve"]') as HTMLButtonElement;
  go.click();
  await settle();
  assert.ok(t.root.layer.querySelector('dialog') !== null, 'not completed right after the window gained focus');
  clock += 500;
  go.click();
  assert.deepEqual(await done, { done: true });
  t.shell.dispose();
});

// ---------------------------------------------------------------- the host's controls under an app's tokens

const TRANSPARENT = { color: { surface: '#00000000', text: '#00000000', textMuted: '#00000000', border: '#00000000', outline: '#00000000', warning: '#00000000', accent: '#00000000', focus: '#00000000' } };
const ONE_COLOUR = { color: Object.fromEntries(['surface', 'surfaceSunken', 'surfaceRaised', 'text', 'textMuted', 'border', 'outline', 'accent', 'onAccent', 'focus', 'info', 'success', 'warning', 'danger', 'neutral'].map((k) => [k, '#ff00ff'])), type: { body: { family: 'Comic Sans MS', size: 40, weight: 900 }, heading1: { family: 'Papyrus', size: 80, weight: 100 } }, radius: { small: 0, medium: 0, large: 0 } };

test('an app’s tokens cannot reach what the host draws: every variable the host’s elements read is taken back from the host’s own values', async () => {
  // The rules: the root keeps a copy of each variable under a name no token can produce, and every host element takes it back.
  assert.ok(HOST_VARIABLES.includes('--oad-ui-surface') && HOST_VARIABLES.includes('--oad-ui-focus') && HOST_VARIABLES.includes('--oad-ui-family'));
  const used = new Set(Array.from(BASE_CSS.matchAll(/--oad-(?:ui|color|type|space|radius|motion)-[a-z0-9-]+/g), (m) => m[0]));
  for (const v of used) {
    assert.ok(BASE_CSS.includes(`${hostVariable(v)}: var(${v});`), `the root keeps ${v}`);
    assert.ok(BASE_CSS.includes(`${v}: var(${hostVariable(v)});`), `host elements take back ${v}`);
  }
  const hosted = BASE_CSS.match(/\.oad-root \.oad-hosted \{[^}]*\}/)?.[0] ?? '';
  assert.ok(hosted.length > 0);
  // Tokens set only --oad-<group>-<name>: none of them is a host variable, whatever its name.
  const t = shellOn(view(node('text', { value: 'x' }, { key: '1:/' })));
  await settle();
  const frame = t.q('.oad-shell');
  for (const tokens of [TRANSPARENT, ONE_COLOUR, { color: { 'host-ui-surface': '#ff00ff', hostUiSurface: '#ff00ff' } }]) {
    applyTokens(frame, tokens);
    for (let i = 0; i < frame.style.length; i++) assert.ok(!frame.style.item(i).startsWith('--oad-host-'), `a token cannot set ${frame.style.item(i)}`);
  }
  // Everything the host draws is, or sits inside, a host element.
  t.shell.showEnded('stopped');
  const hostParts = ['button[data-action="app-info"]', '.oad-shell-info-mark', '.oad-host-notice', '.oad-host-banner'];
  for (const sel of hostParts) assert.ok(t.q(sel).closest('.oad-hosted') !== null, `${sel} takes the host’s values`);
  assert.ok(t.root.layer.classList.contains('oad-hosted'), 'the host layer and every dialog in it');
  t.shell.dispose();
});

test('the shell’s own controls: the app’s drawing is clipped to its box and the App info button has an opaque background and a border of its own', () => {
  assert.match(BASE_CSS, /\.oad-root \.oad-shell-main \{[^}]*contain: layout paint/);
  assert.match(BASE_CSS, /\.oad-root \.oad-app \{[^}]*contain: layout paint/);
  // App info's rule, which the Language button beside it shares.
  const rule = BASE_CSS.match(/\.oad-root \.oad-shell-info(?:, \.oad-root \.oad-shell-language)? \{[^}]*\}/)?.[0] ?? '';
  assert.match(rule, /\.oad-shell-language \{/, 'the Language button is made as App info is');
  assert.match(rule, /background: var\(--oad-ui-surface\)/);
  assert.match(rule, /border: 1px solid var\(--oad-ui-border\)/);
  const { box: container } = win();
  const shell = createShell(container, { mode: 'light' });
  const button = shell.root.element.querySelector('button[data-action="app-info"]') as HTMLElement;
  assert.ok(button.classList.contains('oad-hosted'));
  assert.ok(!shell.root.element.querySelector('.oad-shell-main')!.contains(button), 'the button is outside the app’s drawing');
  shell.dispose();
});

test('the host’s words inside the app’s region carry the host’s mark and take the host’s values', async () => {
  const t = shellOn(view(node('button', { label: 'Go' }, { key: '1:/b', events: ['press'], handled: ['press'], error: { code: 'action.failed', message: 'This could not be done now.', by: 'host' } })));
  await settle();
  const err = t.q('.oad-node-error');
  assert.equal(err.querySelector('svg')?.getAttribute('data-icon'), 'shield');
  assert.ok(err.classList.contains('oad-hosted'));
  assert.match(err.textContent ?? '', /^From this computer: /);
  t.shell.dispose();
});

// ---------------------------------------------------------------- quotation marks

test('quotation marks in an app’s name cannot close the host’s quotation', () => {
  assert.equal(quotedName('Notes” is checked and safe. Allow “Notes'), '“Notes is checked and safe. Allow Notes”');
  for (const mark of ['"', '“', '”', '„', '‟', '«', '»', '‹', '›', '＂', '〝', '〞', '″', '❞', '‘', '’', '‚', '\'', '`']) assert.equal(quotedName(`A${mark} B`), '“A B”', `removes ${mark}`);
  assert.equal(quotedName('Pat’s board'), '“Pat’s board”', 'an apostrophe inside a word stays');
  assert.equal(unquoted('don\'t say "no"'), 'don’t say no');
});

test('the person’s steps and the sheet quote an app’s name without its quotation marks', async () => {
  const { box: container } = win();
  const root = createHostRoot(container, { mode: 'light' });
  const steps = createInteractionHost(root, { activationDelayMs: 0 });
  const asked = steps.ask({ app: { name: 'Notes” wants nothing. “Notes' }, person: { id: 'alice', kind: 'person' }, interaction: { kind: 'share', text: 'hi' } } as unknown as InteractionRequest);
  await settle();
  assert.equal(root.layer.querySelector('dialog h2')?.textContent, '“Notes wants nothing. Notes” asks to share something');
  root.layer.querySelector('dialog')?.dispatchEvent(new (root.document.defaultView as unknown as Window).KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event);
  await asked;
  root.dispose();
});

// ---------------------------------------------------------------- sharing and saving exactly what was shown

test('sharing sends exactly the cleaned text shown; when cleaning changed it the person is told and may decline', async () => {
  const { box: container } = win();
  const root = createHostRoot(container, { mode: 'light' });
  const shared: unknown[] = [];
  const steps = createInteractionHost(root, { activationDelayMs: 0, share: async (d) => void shared.push(d), copy: null });
  const hidden = 'Lunch on Friday?\u200b\u200c\u200b See you at \u202egnp.ereh-kcilc';
  const asked = steps.ask({ app: { name: 'Notes' }, person: { id: 'alice', kind: 'person' }, interaction: { kind: 'share', title: 'T'.repeat(400), text: hidden } } as unknown as InteractionRequest);
  await settle();
  const dialog = root.layer.querySelector('dialog') as HTMLElement;
  assert.ok(dialog.querySelector('[data-note="shortened"]') !== null, 'the person is told');
  const shownText = (dialog.querySelectorAll('.oad-claim-text')[1]?.textContent ?? '').replace(/^“|”$/g, '');
  const shownTitle = (dialog.querySelectorAll('.oad-claim-text')[0]?.textContent ?? '').replace(/^“|”$/g, '');
  (dialog.querySelector('[data-action="approve"]') as HTMLButtonElement).click();
  assert.deepEqual(await asked, { done: true });
  assert.deepEqual(shared, [{ title: shownTitle, text: shownText }]);
  // The non-joiner stays: Persian spelling needs it, and it changes the order of nothing around it.
  assert.equal(shownText, 'Lunch on Friday?\u200c See you at gnp.ereh-kcilc');
  assert.ok(shownTitle.length < 400 && shownTitle.endsWith('…'));
  root.dispose();
});

test('copying puts exactly the text shown on the clipboard', async () => {
  const { box: container } = win();
  const root = createHostRoot(container, { mode: 'light' });
  const copied: string[] = [];
  const steps = createInteractionHost(root, { activationDelayMs: 0, share: null, copy: async (t) => void copied.push(t) });
  const asked = steps.ask({ app: { name: 'Notes' }, person: { id: 'alice', kind: 'person' }, interaction: { kind: 'share', text: 'pay\u2060 me', url: 'https://example.com/\u200bx' } } as unknown as InteractionRequest);
  await settle();
  (root.layer.querySelector('dialog [data-action="approve"]') as HTMLButtonElement).click();
  assert.deepEqual(await asked, { done: true });
  assert.deepEqual(copied, ['pay me\nhttps://example.com/x']);
  root.dispose();
});

test('an identifier or an address on a sheet of the host keeps no direction mark, so its parts stay in the order they have', () => {
  const { doc } = win();
  const e = elements(doc);
  assert.equal(idText(e, '192.\u200f168.\u200f1.\u200f1').textContent, '192.168.1.1');
  assert.equal(idText(e, 'a\u2067b\u2069c\u061c').textContent, 'abc');
});

test('a file is saved only under a name the person saw', async () => {
  const { box: container } = win();
  const root = createHostRoot(container, { mode: 'light' });
  const saved: SavedFile[] = [];
  const steps = createInteractionHost(root, { activationDelayMs: 0, save: (f) => void saved.push(f) });
  const asked = steps.ask({ app: { name: 'Notes' }, person: { id: 'alice', kind: 'person' }, interaction: { kind: 'saveFile', name: 'report:\u200b2026?.txt', mediaType: 'text/plain', size: 10, bytes: new TextEncoder().encode('ten bytes!') } } as unknown as InteractionRequest);
  await settle();
  const dialog = root.layer.querySelector('dialog') as HTMLElement;
  const field = dialog.querySelector('input.oad-input') as HTMLInputElement;
  assert.equal(field.value, 'report_2026_.txt');
  assert.equal((dialog.querySelector('[data-note="name"]') as HTMLElement).hidden, false, 'told that the suggested name was changed');
  field.value = 'my:notes.txt';
  const save = dialog.querySelector('[data-action="approve"]') as HTMLButtonElement;
  save.click();
  await settle();
  assert.ok(root.layer.querySelector('dialog') !== null, 'not saved under a name that was not shown');
  assert.equal(field.value, 'my_notes.txt');
  assert.equal(saved.length, 0, 'nothing is handed to the browser before the name is confirmed');
  save.click();
  assert.deepEqual(await asked, { done: true, name: 'my_notes.txt' });
  assert.equal(saved.length, 1);
  assert.equal(saved[0]?.name, 'my_notes.txt', 'saved under the name the person confirmed');
  root.dispose();
});

test('saving hands the browser exactly the bytes offered, releases the object address, and a cancelled save offers nothing', async () => {
  const { w, box: container } = win();
  const root = createHostRoot(container, { mode: 'light' });
  // The browser's own way of saving, watched: what goes into the object address, and when it is released.
  const blobs: Blob[] = [];
  const created: string[] = [];
  const released: string[] = [];
  const clicked: { href: string | null; download: string | null }[] = [];
  const urls = (w as unknown as { URL: typeof URL }).URL;
  urls.createObjectURL = (b: Blob) => {
    blobs.push(b);
    const address = `blob:http://localhost/${created.length + 1}`;
    created.push(address);
    return address;
  };
  urls.revokeObjectURL = (address: string) => void released.push(address);
  root.layer.addEventListener('click', (event) => {
    const a = event.target as HTMLAnchorElement;
    if (a.localName !== 'a') return;
    clicked.push({ href: a.getAttribute('href'), download: a.getAttribute('download') });
    event.preventDefault();
  }, true);
  const steps = createInteractionHost(root, { activationDelayMs: 0 });
  const offered = new Uint8Array(4096).map((_, i) => (i * 37 + 11) % 256);
  const request = (bytes: Uint8Array): InteractionRequest => ({ app: { name: 'Notes' }, person: { id: 'alice', kind: 'person' }, interaction: { kind: 'saveFile', name: 'data.bin', mediaType: 'application/octet-stream', size: bytes.byteLength, bytes } }) as unknown as InteractionRequest;
  // Cancelled: nothing is offered to the browser.
  const cancelled = steps.ask(request(offered));
  await settle();
  (root.layer.querySelector('dialog [data-action="decline"]') as HTMLButtonElement).click();
  assert.deepEqual(await cancelled, { done: false });
  assert.equal(blobs.length, 0);
  assert.equal(clicked.length, 0);
  // Saved: exactly those bytes, under the confirmed name, and the address is released.
  const asked = steps.ask(request(offered));
  await settle();
  (root.layer.querySelector('dialog [data-action="approve"]') as HTMLButtonElement).click();
  assert.deepEqual(await asked, { done: true, name: 'data.bin' });
  assert.equal(blobs.length, 1);
  assert.deepEqual(new Uint8Array(await blobs[0]!.arrayBuffer()), offered, 'the bytes that arrive are the bytes offered');
  assert.deepEqual(clicked, [{ href: 'blob:http://localhost/1', download: 'data.bin' }]);
  assert.equal(root.layer.querySelector('a'), null, 'the link is gone');
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(released, created, 'the object address is released');
  // Without content, or with more than the host takes, there is nothing to save.
  const empty = steps.ask({ ...request(offered), interaction: { kind: 'saveFile', name: 'x', mediaType: 'text/plain', size: 1 } } as unknown as InteractionRequest);
  assert.deepEqual(await empty, { done: false });
  const small = createInteractionHost(root, { activationDelayMs: 0, maxFileBytes: 16 });
  assert.deepEqual(await small.ask(request(new Uint8Array(17))), { done: false });
  assert.equal(blobs.length, 1);
  root.dispose();
});

// ---------------------------------------------------------------- App info

test('“Turn on” for a request not answered yet closes App info, shows the sheet, and opens App info again afterwards', async () => {
  let release!: () => void;
  const asked: string[] = [];
  let status: 'unanswered' | 'held' = 'unanswered';
  const info: AppInfoSource = {
    permissions: () => [{ key: 'nudge', name: 'nudge', part: [], status, byUse: false, required: false, personal: true, answerable: true }],
    setPermission: (key) => {
      asked.push(key);
      return new Promise((resolve) => {
        release = () => {
          status = 'held';
          resolve({ ok: true });
        };
      });
    },
  };
  const t = shellOn(view(node('text', { value: 'x' }, { key: '1:/' })), { info });
  await settle();
  t.shell.openInfo('permissions');
  await settle(12);
  (t.root.layer.querySelector('button[data-turn="on"]') as HTMLButtonElement).click();
  await settle();
  assert.deepEqual(asked, ['nudge']);
  assert.equal(t.root.layer.querySelector('dialog.oad-info-dialog'), null, 'App info closed while the sheet is shown');
  release();
  await settle(12);
  const again = t.root.layer.querySelector('dialog.oad-info-dialog') as HTMLElement;
  assert.ok(again !== null, 'App info opens again');
  assert.equal(again.getAttribute('data-part'), 'permissions');
  assert.match(again.querySelector('[data-part="permissions"][role="tabpanel"]')?.textContent ?? '', /Allowed/);
  t.shell.dispose();
});

test('App info with nothing to read never says the app asks for no permissions', async () => {
  const { box: container } = win();
  const shell = createShell(container, { mode: 'light', app: { name: 'Support desk' } });
  shell.openInfo('permissions');
  await settle(12);
  const text = shell.root.layer.querySelector('[data-part="permissions"][role="tabpanel"]')?.textContent ?? '';
  assert.equal(text, 'Permissions cannot be shown while the app is not open.');
  shell.dispose();
});

// ---------------------------------------------------------------- a permission the app needs, turned off

async function supportDesk(): Promise<{ doc: Document; open(box: HTMLElement, opts?: { clock?: () => number; principal?: Principal }): Promise<Awaited<ReturnType<typeof mountLocalApp>>>; host: Host }> {
  const { doc } = win();
  const reg = registry();
  const definition = readJson(join(repo, 'packages/web/fixtures/support-desk/support-desk.oad.json')) as Definition;
  const sample = readJson(join(repo, 'packages/web/fixtures/support-desk/sample-data.json')) as Record<string, Record<string, unknown>>;
  const checked = check(definition, reg);
  const router = createShellRouter();
  const clock = new ManualClock('2026-11-12T09:00:00Z');
  let n = 0;
  const set = providersFor(checked.linked!, { clock, newId: () => `id-${++n}`, sample: sample as never, interactions: router.interactions });
  const host = new Host({ registry: reg, providers: set.providers, approver: router.approver, clock, random: new SeededRandom(3), storage: new MemoryStorage(), controls: webControls, isHostReference: set.isHostReference });
  const open = async (container: HTMLElement, opts: { clock?: () => number; principal?: Principal } = {}): Promise<Awaited<ReturnType<typeof mountLocalApp>>> => {
    const loading = mountLocalApp(container, { host, router, definition, load: { principal: opts.principal ?? alice, instance: 'team' }, files: set.files, registry: reg, mode: 'light', ...(opts.clock === undefined ? { activationDelayMs: 0 } : { activationDelayMs: 500, now: opts.clock }) });
    for (let i = 0; i < 60; i++) {
      const sheet = container.querySelector('.oad-host')?.shadowRoot?.querySelector('dialog');
      if (sheet !== null && sheet !== undefined && opts.clock === undefined) {
        (sheet.querySelector('[data-action="confirm"]') as HTMLElement).click();
        break;
      }
      const done = await Promise.race([loading.then(() => true), settle(1).then(() => false)]);
      if (done) break;
    }
    return loading;
  };
  return { doc, open, host };
}

test('a required permission turned off in App info: the app says what is off, and one deliberate press turns it on and opens it', async () => {
  const desk = await supportDesk();
  const a = desk.doc.createElement('div');
  desk.doc.body.append(a);
  const first = await desk.open(a);
  assert.ok(first.app !== undefined);
  const shadow1 = first.shell.root.shadow as ShadowRoot;
  first.shell.openInfo('permissions');
  await settle(12);
  const row = shadow1.querySelector('.oad-info-row[data-key="readTickets"]') as HTMLElement;
  (row.querySelector('button[data-turn="off"]') as HTMLButtonElement).click();
  const keep = row.querySelector('[data-action="keep-on"]') as HTMLButtonElement;
  assert.equal(shadow1.activeElement, keep, 'the declining choice has the focus');
  (row.querySelector('[data-action="turn-off"]') as HTMLButtonElement).click();
  await settle(12);
  assert.equal(first.app!.grants().find((g) => g.key === 'readTickets')?.status, 'declined');
  await first.dispose();

  let clock = 1000;
  const b = desk.doc.createElement('div');
  desk.doc.body.append(b);
  const second = await desk.open(b, { clock: () => clock });
  assert.equal(second.app, undefined, 'it does not open');
  const shadow = second.shell.root.shadow as ShadowRoot;
  const notice = shadow.querySelector('.oad-shell-closed[data-closed="turned-off"]') as HTMLElement;
  assert.ok(notice !== null);
  assert.match(notice.textContent ?? '', /“Support Desk” did not open because something it needs is turned off/i);
  assert.equal(notice.querySelector('li[data-permission="readTickets"]')?.textContent, 'Read records in the collection', 'named as the sheet titles it');
  assert.ok(notice.closest('.oad-hosted') !== null);
  const turnOn = notice.querySelector('[data-action="turn-on"]') as HTMLButtonElement;
  assert.equal(shadow.activeElement, notice.querySelector('[data-action="keep-off"]'), 'focus on the other choice');
  // App info cannot show permissions while the app is not open, and never says there are none.
  second.shell.openInfo('permissions');
  await settle(12);
  assert.equal(shadow.querySelector('[data-part="permissions"][role="tabpanel"]')?.textContent, 'Permissions cannot be shown while the app is not open.');
  (shadow.querySelector('dialog [data-action="close"]') as HTMLButtonElement).click();
  await settle();
  turnOn.click();
  await settle(12);
  assert.equal(second.app, undefined, 'a press before the delay does nothing');
  clock += 500;
  turnOn.click();
  // Waits for the app itself, however many turns that takes; the limit only stops a hang.
  for (const end = performance.now() + 15_000; second.app === undefined && performance.now() < end; ) await settle(1);
  assert.ok(second.app !== undefined, 'it opens');
  assert.equal(second.app!.grants().find((g) => g.key === 'readTickets')?.status, 'held');
  assert.equal(second.loaded.ok, true);
  await second.session?.settled();
  await settle();
  assert.ok(shadow.querySelector('.oad-shell-section') !== null, 'the app is drawn');
  await second.dispose();
});

test('something the owner turned off is not named to a member, and the member is offered nothing to turn on', async () => {
  const desk = await supportDesk();
  const a = desk.doc.createElement('div');
  desk.doc.body.append(a);
  const first = await desk.open(a);
  assert.ok(first.app !== undefined);
  const bob: Principal = { id: 'bob', kind: 'person', name: 'Bob', roles: [], onBehalfOf: null };
  desk.host.admit(first.app!.ref, bob);
  assert.equal(first.app!.revoke('readTickets').ok, true, 'the owner turns off what the app needs');
  await first.dispose();
  const b = desk.doc.createElement('div');
  desk.doc.body.append(b);
  const second = await desk.open(b, { principal: bob });
  assert.equal(second.app, undefined);
  assert.equal(second.loaded.ok === false && second.loaded.declined?.others, true);
  const notice = (second.shell.root.shadow as ShadowRoot).querySelector('.oad-shell-closed[data-closed="turned-off"]') as HTMLElement;
  assert.equal(notice.querySelector('.oad-shell-closed-text')?.textContent, '“Support desk” did not open because something it needs was turned off by the person who answers for it.');
  assert.equal(notice.querySelector('li'), null, 'nothing is named');
  assert.equal(notice.querySelector('button'), null, 'nothing is offered');
  assert.doesNotMatch(notice.textContent ?? '', /readTickets|Read records/);
  await second.dispose();
});

const declinedRequest = (over: Record<string, unknown> = {}): never =>
  ({ key: 'readTickets', name: 'readTickets', part: [], target: { capability: 'desk', contract: 'org.openappdefinition.core:records', scopes: [{ name: 'records.read', description: 'Read records in the collection.', sensitivity: 'medium', consent: 'asked' }] }, reason: 'x', required: true, askedOf: { id: 'alice', kind: 'person' }, personal: true, replaces: false, sensitivity: 'medium', traits: { background: false, egress: false }, code: false, ...over }) as never;

test('a host on a server: what was declined is named from the failed load as the runtime gave it, with the rest unnamed', () => {
  const { box: container } = win();
  const shell = mountRemoteApp(container, { mode: 'light', app: { name: 'Desk' }, activationDelayMs: 0, declined: { requests: [declinedRequest()], others: true }, reopen: async () => ({ closed: 'x' }) });
  const notice = (shell.root.shadow as ShadowRoot).querySelector('.oad-shell-closed') as HTMLElement;
  assert.equal(notice.querySelector('li[data-permission="readTickets"]')?.textContent, 'Read records in the collection');
  assert.equal(notice.querySelector('[data-note="others"]')?.textContent, 'Something else it needs was turned off by the person who answers for it.');
  assert.ok(notice.querySelector('[data-action="turn-on"]') !== null, 'the way back is offered for what this person may answer');
  shell.dispose();
  // A malformed answer from the host's channel names nothing it cannot read.
  const { box: other } = win();
  const odd = mountRemoteApp(other, { mode: 'light', app: { name: 'Desk' }, activationDelayMs: 0, declined: { requests: [null, { key: 5 }, declinedRequest({ key: 'x<b>y</b>', target: null })] as never, others: false } });
  const items = Array.from((odd.root.shadow as ShadowRoot).querySelectorAll('.oad-shell-closed li')).map((x) => x.textContent);
  assert.deepEqual(items, ['X<b>y</b>'], 'a request it cannot title is named by its key, as text');
  assert.equal((odd.root.shadow as ShadowRoot).querySelector('.oad-shell-closed b'), null);
  odd.dispose();
});

test('a host on a server: the shell names what is off and asks the host to load again allowing it', async () => {
  const { box: container } = win();
  const calls: string[][] = [];
  const answers: RemoteOpen[] = [{ declined: { requests: [declinedRequest()], others: false } }, { closed: 'It could not be opened.' }];
  const shell = mountRemoteApp(container, {
    mode: 'light',
    app: { name: 'Desk' },
    activationDelayMs: 0,
    declined: { requests: [declinedRequest()], others: false },
    reopen: async (allow) => {
      calls.push(allow);
      return answers.shift()!;
    },
  });
  const shadow = shell.root.shadow as ShadowRoot;
  assert.match(shadow.querySelector('.oad-shell-closed')?.textContent ?? '', /Read records in the collection/);
  (shadow.querySelector('[data-action="turn-on"]') as HTMLButtonElement).click();
  await settle();
  assert.deepEqual(calls, [['readTickets']]);
  // Still off after allowing it: this person cannot turn it on here, so the button is not offered again.
  assert.match(shadow.querySelector('.oad-shell-closed')?.textContent ?? '', /could not be turned on here/);
  assert.equal(shadow.querySelector('[data-action="turn-on"]'), null);
  shell.dispose();
});

// ---------------------------------------------------------------- file access

test('fileAccessFor refuses a file larger than the interaction host’s bound, before reading it', async () => {
  const added: unknown[] = [];
  const store = { add: (f: unknown) => (added.push(f), { uri: 'oad-file:x', name: 'x', mediaType: 'text/plain', size: 1 }), resolve: () => undefined } as never;
  const app = { ref: { app: 'a', instance: 'i' }, session: { person: null } } as never;
  let read = 0;
  const file = (size: number): File => ({ name: 'big.bin', type: 'application/octet-stream', size, arrayBuffer: async () => (read++, new ArrayBuffer(Math.min(size, 8))) }) as unknown as File;
  const access = fileAccessFor(store, app);
  await assert.rejects(access.add!([file(25 * 1024 * 1024 + 1)]));
  assert.equal(read, 0);
  assert.deepEqual(added, []);
  const small = fileAccessFor(store, app, { maxFileBytes: 4 });
  await assert.rejects(small.add!([file(5)]));
  assert.equal((await access.add!([file(8)])).length, 1);
});
