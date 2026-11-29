/**
 * The shell: the app's own sections, views opened beside their parent, a
 * node's error, a confirmation asked in place and one an agent asks for,
 * an ended session, App info, the person's own steps, and a runtime in the
 * page with two people on one instance. Every piece is used by keyboard
 * alone as well as by pointer.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Window } from 'happy-dom';
import { check } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import type { Principal } from '@openappdefinition/grants';
import { providersFor } from '@openappdefinition/providers';
import { Host, ManualClock, MemoryStorage, SeededRandom } from '@openappdefinition/runtime';
import type { NodeError, Question, ResolvedSurface, Section, ShownView, ViewNode } from '@openappdefinition/view';
import { createInteractionHost, createShell, createShellRouter, fileAccessFor, leadingFigures, mountLocalApp, sectionsOf, summaryLayout, webControls } from '../src/index.ts';
import { BASE_CSS } from '../src/styles.ts';
import type { AppInfoSource, HostRoot, Shell } from '../src/index.ts';
import { ScriptedSession, node, question, settle, view } from './paint-helpers.ts';
import { alice, readJson, registry, repo } from './helpers.ts';

const windows: Window[] = [];
after(async () => {
  for (const w of windows) await w.happyDOM.close();
});

function setup(surface: ResolvedSurface, info?: AppInfoSource, clock?: () => number): { w: Window; shell: Shell; session: ScriptedSession; root: HostRoot; q<T extends Element = HTMLElement>(sel: string): T; qa(sel: string): HTMLElement[] } {
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const shell = createShell(container, { mode: 'light', app: { name: 'Support desk', icon: 'chat' }, activationDelayMs: clock === undefined ? 0 : 500, ...(clock === undefined ? {} : { now: clock }), developer: true });
  const session = new ScriptedSession(surface);
  shell.connect(session, info, { inputDelayMs: 0, onRenderError: () => {} });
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
    qa: (sel) => Array.from(root.element.querySelectorAll<HTMLElement>(sel)),
  };
}

const press = (w: Window, target: EventTarget, key: string): void => {
  target.dispatchEvent(new w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }) as unknown as Event);
};
const active = (root: HostRoot): Element | null => (root.shadow as ShadowRoot).activeElement;

const SECTIONS: Section[] = [
  { key: 'tickets', view: 'tickets', label: 'Tickets', icon: 'chat', count: null, current: true },
  { key: 'overview', view: 'overview', label: 'Overview', icon: null, count: null, current: false },
];

test('the app owns the window: its icon and name, and no host bar', async () => {
  const t = setup(view(node('text', { value: 'Hi' }, { key: '1:/' })));
  assert.equal(t.q('.oad-shell-name').textContent, 'Support desk');
  assert.ok(t.q('.oad-shell-icon svg') !== null, 'the app’s icon is drawn');
  assert.equal(t.q('.oad-shell').getAttribute('data-nav'), 'top', 'without sections there is only a slim top area');
  assert.equal(t.qa('.oad-shell-section').length, 0);
  assert.equal(t.qa('button[data-action="app-info"]').length, 1, 'one host button');
  assert.deepEqual(t.shell.identity, { name: 'Support desk', icon: 'chat' });
  t.shell.dispose();
});

test('sections come from the surface; the current one is marked and choosing one is the presenter’s request', async () => {
  const t = setup(view(node('text', { value: 'Hi' }, { key: '1:/' }), { sections: SECTIONS }));
  await settle();
  assert.equal(t.q('.oad-shell').getAttribute('data-nav'), 'side');
  const buttons = t.qa('.oad-shell-section');
  assert.deepEqual(buttons.map((b) => b.textContent), ['Tickets', 'Overview']);
  assert.equal(buttons[0]?.getAttribute('aria-current'), 'page');
  assert.equal(buttons[1]?.hasAttribute('aria-current'), false);
  assert.equal(t.q('nav.oad-shell-nav').getAttribute('aria-label'), 'Support desk');
  // By keyboard: a section is a native button, in the tab order, activated by Enter.
  assert.equal(buttons[1]?.localName, 'button');
  assert.notEqual(buttons[1]?.getAttribute('tabindex'), '-1');
  buttons[1]?.click();
  await settle();
  assert.deepEqual(t.session.requests, [{ kind: 'section', key: 'overview' }]);
  t.session.push(view(node('text', { value: 'Overview' }, { key: '2:/' }), { sections: [{ ...SECTIONS[0]!, current: false }, { ...SECTIONS[1]!, current: true }], visit: 2 }));
  await settle();
  assert.equal(t.qa('.oad-shell-section')[1]?.getAttribute('aria-current'), 'page');
  t.shell.dispose();
});

test('sections from the app\'s data: rows in order, a group\'s heading names the group of its sections, a count after the label is part of the name, a section is chosen by its key, a group that offers none is left out, and a last row says how many more are not shown', async () => {
  const sections: Section[] = [
    { key: 'activity', view: 'activity', label: 'Activity', icon: 'bell', count: null, current: false },
    { key: '@1.0["c1"]', view: 'channel', label: 'General', icon: null, count: 3, current: false },
    { key: '@1.0["c2"]', view: 'channel', label: 'Random', icon: null, count: 0, current: true },
    { key: 'newChannel', view: 'newChannel', label: 'New channel', icon: 'add', count: null, current: false },
  ];
  const navigation = {
    items: [
      { kind: 'section' as const, sections: [0], leftOut: 0 },
      { kind: 'group' as const, heading: 'Channels', items: [{ kind: 'section' as const, sections: [1, 2], leftOut: 4 }, { kind: 'section' as const, sections: [3], leftOut: 0 }] },
      { kind: 'group' as const, heading: 'Archive', items: [] },
    ],
    leftOut: 4,
  };
  const t = setup(view(node('text', { value: 'Random' }, { key: '1:/' }), { sections, navigation }));
  await settle();
  assert.equal(t.q('.oad-shell').getAttribute('data-nav'), 'side');
  const buttons = t.qa('.oad-shell-section');
  assert.deepEqual(buttons.map((b) => b.getAttribute('data-key')), ['activity', '@1.0["c1"]', '@1.0["c2"]', 'newChannel'], 'the rows, in order');
  assert.deepEqual(buttons.map((b) => b.textContent), ['Activity', 'General, 3', 'Random', 'New channel'], 'a count above zero follows the label and is part of the name');
  assert.equal(buttons[1]?.querySelector('.oad-badge')?.textContent, '3', 'drawn with the badge style the package has');
  assert.equal(buttons[2]?.querySelector('.oad-badge'), null, 'a count of zero is not drawn');
  assert.deepEqual(buttons.map((b) => b.getAttribute('aria-current')), [null, null, 'page', null], 'the section the presenter marks');
  // A group: its heading is text, not a control, and names the group its sections are in.
  const groups = t.qa('.oad-shell-sections [role="group"]');
  assert.equal(groups.length, 1, 'a group that offers no section is left out, heading and all');
  const heading = t.root.element.querySelector(`#${groups[0]!.getAttribute('aria-labelledby')}`);
  assert.equal(heading?.textContent, 'Channels');
  assert.equal(heading?.closest('button'), null);
  assert.deepEqual(Array.from(groups[0]!.querySelectorAll('.oad-shell-section')).map((b) => b.getAttribute('data-key')), ['@1.0["c1"]', '@1.0["c2"]', 'newChannel']);
  assert.ok(!(t.q('.oad-shell-sections').textContent ?? '').includes('Archive'), 'the empty group\'s heading is not drawn');
  // The last row says how many more there are, and cannot be chosen.
  const rows = Array.from(t.q('.oad-shell-sections').children);
  assert.equal(rows.at(-1)?.textContent, '4 more not shown');
  assert.equal(rows.at(-1)?.querySelector('button'), null);
  // A section is chosen by its key.
  buttons[1]?.click();
  await settle();
  assert.deepEqual(t.session.requests, [{ kind: 'section', key: '@1.0["c1"]' }]);
  // The list changes: the rows follow, and the mark moves with the presenter's.
  t.session.push(view(node('text', { value: 'General' }, { key: '2:/' }), { visit: 2, sections: [sections[0]!, { ...sections[1]!, current: true, count: 0 }, sections[3]!], navigation: { items: [navigation.items[0]!, { kind: 'group', heading: 'Channels', items: [{ kind: 'section', sections: [1], leftOut: 0 }, { kind: 'section', sections: [2], leftOut: 0 }] }], leftOut: 0 } }));
  await settle();
  const after = t.qa('.oad-shell-section');
  assert.deepEqual(after.map((b) => b.textContent), ['Activity', 'General', 'New channel']);
  assert.equal(after[1]?.getAttribute('aria-current'), 'page');
  assert.equal(t.qa('[data-more]').length, 0, 'nothing left out, no last row');
  t.shell.dispose();
});

function two(parentRoot = node('button', { label: 'Open ticket' }, { key: '1:/b', events: ['press'], handled: ['press'] }), extra: Partial<ResolvedSurface> = {}): ResolvedSurface {
  const views: ShownView[] = [
    { visit: 1, position: 0, view: 'tickets', title: 'Tickets', root: parentRoot, modal: null },
    { visit: 2, position: 1, view: 'ticket', title: 'Refund not received', root: node('text', { value: 'Body' }, { key: '2:/' }), modal: null },
  ];
  return view(null, { views, depth: 2, canGoBack: true, shown: 2, ...extra });
}

test('a view opened from another is a panel beside it, with a close button that goes back; focus moves in and back', async () => {
  const t = setup(view(node('button', { label: 'Open ticket' }, { key: '1:/b', events: ['press'], handled: ['press'] }), { title: 'Tickets' }));
  const opener = t.q<HTMLButtonElement>('[data-oad-key="1:/b"]');
  opener.focus();
  t.session.push(two());
  await settle();
  const columns = t.qa('section.oad-view');
  assert.equal(columns.length, 2);
  assert.equal(columns[0]?.querySelector('.oad-surface-title')?.localName, 'h1');
  const panelTitle = columns[1]?.querySelector('.oad-surface-title') as HTMLElement;
  assert.equal(panelTitle.localName, 'h2');
  assert.ok(columns[1]?.hasAttribute('data-panel'));
  assert.equal(columns[1]?.getAttribute('aria-labelledby'), panelTitle.id);
  assert.equal(active(t.root), panelTitle, 'focus moves into the opened panel');
  assert.equal(t.q<HTMLButtonElement>('[data-oad-key="1:/b"]').disabled, false, 'the parent stays usable');
  const close = columns[1]?.querySelector<HTMLButtonElement>('.oad-surface-close') as HTMLButtonElement;
  assert.equal(close.hidden, false);
  assert.equal(close.getAttribute('aria-label'), 'Close this panel');
  assert.equal((columns[0]?.querySelector('.oad-surface-back') as HTMLButtonElement).hidden, true, 'the page has no back button while its panel is beside it');
  close.click();
  await settle();
  assert.deepEqual(t.session.requests, [{ kind: 'back' }]);
  t.session.push(view(node('button', { label: 'Open ticket' }, { key: '1:/b', events: ['press'], handled: ['press'] }), { title: 'Tickets' }));
  await settle();
  assert.equal(t.qa('section.oad-view').length, 1);
  assert.equal(active(t.root), t.q('[data-oad-key="1:/b"]'), 'focus returns to the control that opened it');
  t.shell.dispose();
});

test('on a narrow window one view is shown, with a back button', async () => {
  const s = two();
  const narrow = view(null, { views: [s.views[1] as ShownView], depth: 2, canGoBack: true, shown: 1 });
  const t = setup(narrow);
  const back = t.q<HTMLButtonElement>('.oad-surface-back');
  assert.equal(back.hidden, false);
  assert.equal(t.q('.oad-surface-title').localName, 'h1');
  back.click();
  await settle();
  assert.deepEqual(t.session.requests, [{ kind: 'back' }]);
  t.shell.dispose();
});

test('a node’s error is drawn at the node: the app’s words, or the host’s in its quiet style with a mark, announced once', async () => {
  const button = (error: NodeError | null): ViewNode => node('button', { label: 'Mark solved' }, { key: '1:/b', events: ['press'], handled: ['press'], error });
  const t = setup(view(button({ code: 'action.refused', message: 'Only a lead can solve tickets.', by: 'app' })));
  await settle();
  const el = t.q('[data-oad-key="1:/b"]');
  const err = el.nextElementSibling as HTMLElement;
  assert.ok(err.classList.contains('oad-node-error'));
  assert.equal(err.getAttribute('data-by'), 'app');
  assert.equal(err.textContent, 'Only a lead can solve tickets.');
  const live = t.q('.oad-surface-live');
  assert.equal(live.textContent, 'Only a lead can solve tickets.');
  live.textContent = '';
  t.session.push(view(button({ code: 'action.refused', message: 'Only a lead can solve tickets.', by: 'app' })));
  await settle();
  assert.equal(live.textContent, '', 'the same error is announced only once');
  t.session.push(view(button({ code: 'action.failed', message: 'This could not be done now.', by: 'host' })));
  await settle();
  const host = t.q('[data-oad-key="1:/b"]').nextElementSibling as HTMLElement;
  assert.equal(host.getAttribute('data-by'), 'host');
  assert.match(host.textContent ?? '', /^From this computer: This could not be done now\.$/);
  assert.ok(host.querySelector('svg') !== null, 'the host’s words carry a small mark');
  t.session.push(view(button(null)));
  await settle();
  assert.equal(t.qa('.oad-node-error').length, 0);
  t.shell.dispose();
});

test('a question of the person’s own event is asked in place: the message, a button that names the act, Cancel, and Details', async () => {
  let clock = 100;
  const tree = (questions: Question[]): ResolvedSurface =>
    view(node('stack', {}, { key: '1:/', children: [node('button', { label: 'Mark solved' }, { key: '1:/b', events: ['press'], handled: ['press'] }), node('button', { label: 'Reopen' }, { key: '1:/r', events: ['press'], handled: ['press'] })] }), { questions });
  const t = setup(tree([question('q1', '1:/b', { message: { text: 'Mark this ticket solved? The requester is told by email.', by: 'app' }, input: { ticket: 'T-1', note: 'Customer wrote a very long' }, cut: [{ pointer: '/note', length: 5200 }] })]), undefined, () => clock);
  await settle();
  const ask = t.q('[data-oad-key="1:/b"]').nextElementSibling as HTMLElement;
  assert.ok(ask.classList.contains('oad-ask'));
  assert.equal(ask.getAttribute('role'), 'group');
  assert.equal(ask.querySelector('.oad-ask-message')?.getAttribute('data-by'), 'app');
  assert.match(ask.textContent ?? '', /Mark this ticket solved\?/);
  assert.doesNotMatch(ask.textContent ?? '', /T-1/, 'the values are not repeated unasked');
  (ask.querySelector('[data-action="details"]') as HTMLButtonElement).click();
  assert.match(ask.textContent ?? '', /T-1/, 'Details shows the input');
  assert.match(ask.querySelector('.oad-cut')?.textContent ?? '', /Cut short: the whole text is 5,200 characters long/, 'a cut value says so and how long the whole text is');
  const yes = ask.querySelector<HTMLButtonElement>('[data-action="confirm"]') as HTMLButtonElement;
  const cancel = ask.querySelector<HTMLButtonElement>('[data-action="cancel"]') as HTMLButtonElement;
  assert.equal(yes.textContent, 'Yes, mark solved');
  assert.equal(active(t.root), cancel, 'focus starts on the declining button');
  assert.ok(t.q('[data-oad-key="1:/r"]').hasAttribute('inert'), 'the rest of the view does not take events while the question waits');
  assert.ok(t.q('.oad-shell-sections').hasAttribute('inert') || t.q('.oad-shell-sections').hidden);
  yes.click();
  await settle();
  assert.deepEqual(t.session.requests, [], 'a press in the first half second is ignored');
  clock += 500;
  yes.click();
  await settle();
  assert.deepEqual(t.session.requests, [{ kind: 'answer', question: 'q1', yes: true }]);
  press(t.w, cancel, 'Escape');
  await settle();
  assert.deepEqual(t.session.requests.at(-1), { kind: 'answer', question: 'q1', yes: false });
  t.session.push(tree([]));
  await settle();
  assert.equal(t.qa('.oad-ask').length, 0);
  assert.equal(t.q('[data-oad-key="1:/r"]').hasAttribute('inert'), false);
  t.shell.dispose();
});

test('a question an agent asks is a host dialog that names the agent; closing it declines', async () => {
  const q = question('q9', '', { kind: 'agent', key: null, agent: { id: 'agent-1', name: 'Filing helper' }, input: { amount: 412.6 }, message: { text: 'Files the claim.', by: 'app' } });
  const t = setup(view(node('text', { value: 'x' }, { key: '1:/' }), { questions: [q] }));
  await settle();
  const dialog = t.root.layer.querySelector('dialog') as HTMLElement;
  assert.ok(dialog !== null);
  assert.match(dialog.textContent ?? '', /Filing helper, an agent working for you/);
  assert.match(dialog.textContent ?? '', /412\.6/);
  assert.ok(Array.from(dialog.querySelectorAll('.oad-claim')).some((c) => (c.textContent ?? '').includes('Files the claim.')));
  assert.ok(t.root.app.hasAttribute('inert'));
  press(t.w, dialog, 'Escape');
  await settle();
  assert.deepEqual(t.session.requests, [{ kind: 'answer', question: 'q9', yes: false }]);
  t.shell.dispose();
});

test('a question about the person’s own work in another session is a host dialog that says so and names no agent', async () => {
  const q = question('q10', '', { kind: 'person', key: null, agent: null, action: 'markSolved', description: 'Marks the ticket solved.', input: { ticket: 'T-1042' } });
  const t = setup(view(node('text', { value: 'x' }, { key: '1:/' }), { questions: [q] }));
  await settle();
  const dialog = t.root.layer.querySelector('dialog') as HTMLElement;
  assert.ok(dialog !== null, 'asked in a dialog of the host');
  assert.equal(dialog.querySelector('h2')?.textContent, 'Run what you started elsewhere?');
  assert.match(dialog.textContent ?? '', /You started this in another session of “Support desk”, which could not ask you there/);
  assert.doesNotMatch(dialog.textContent ?? '', /agent/i, 'no agent is named');
  assert.equal(dialog.querySelector('.oad-host-mark svg')?.getAttribute('data-icon'), 'shield', 'the same mark of the host as the sheet');
  assert.equal(dialog.querySelector('.oad-values dd')?.textContent, 'T-1042');
  (dialog.querySelector('[data-action="decline"]') as HTMLButtonElement).click();
  await settle();
  assert.deepEqual(t.session.requests, [{ kind: 'answer', question: 'q10', yes: false }]);
  t.shell.dispose();
});

test('an ended session is shown as ended by the host, and nothing is sent after it', async () => {
  const t = setup(view(node('button', { label: 'Go' }, { key: '1:/b', events: ['press'], handled: ['press'] })));
  const b = t.q<HTMLButtonElement>('[data-oad-key="1:/b"]');
  t.session.push({ ...view(null), views: [], ended: true });
  await settle();
  const notice = t.root.layer.querySelector('.oad-host-notice') as HTMLElement;
  assert.equal(notice.hidden, false);
  assert.match(notice.textContent ?? '', /no longer available to you/);
  assert.ok(t.root.app.hasAttribute('inert'));
  b.click();
  await settle();
  assert.deepEqual(t.session.requests, []);
  t.shell.dispose();
});

test('the connection banner shows only while the connection is lost', () => {
  const t = setup(view(null));
  const banner = t.root.layer.querySelector('.oad-host-banner') as HTMLElement;
  assert.equal(banner.hidden, true);
  t.shell.setConnection(false);
  assert.equal(banner.hidden, false);
  t.shell.setConnection(true);
  assert.equal(banner.hidden, true);
  t.shell.dispose();
});

function pictures(): { shell: Shell; root: HostRoot; asked: string[]; surface: ResolvedSurface; q(sel: string): HTMLElement | null } {
  const w = new Window({ url: 'http://127.0.0.1:4000/person/' });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const asked: string[] = [];
  const files = { url: (uri: string) => (asked.push(uri), `http://127.0.0.1:4000/person/files/${encodeURIComponent(uri)}`) };
  const shell = createShell(container, { mode: 'light', app: { name: 'Photos', icon: null }, activationDelayMs: 0, paint: { files } });
  const surface = view(
    node('stack', {}, {
      key: '/',
      children: [
        node('image', { source: 'oad-file:1', alt: 'A kept photo' }, { key: '/pic' }),
        node('link', { label: 'Here', url: 'http://127.0.0.1:4000/elsewhere' }, { key: '/here' }),
        node('link', { label: 'Away', url: 'https://example.com/away' }, { key: '/away' }),
        node('button', { label: 'Go' }, { key: '/go', events: ['press'], handled: ['press'] }),
      ],
    }),
  );
  return { shell, root: shell.root, asked, surface, q: (sel) => shell.root.element.querySelector<HTMLElement>(sel) };
}

/** An image the browser has not loaded yet, as one below the fold that loads when scrolled near. */
const notLoaded = (img: Element | null): HTMLImageElement => {
  assert.ok(img !== null, 'the image is drawn');
  Object.defineProperty(img, 'complete', { value: false, configurable: true });
  return img as HTMLImageElement;
};

test('once the connection is lost, the view that stays is inert and loads nothing more; a view drawn after it returns loads its pictures and can be used', async () => {
  const t = pictures();
  const first = new ScriptedSession(t.surface);
  t.shell.connect(first, undefined, { inputDelayMs: 0, onRenderError: () => {} });
  await settle();
  const img = notLoaded(t.q('[data-oad-key="/pic"] img'));
  assert.equal(img.getAttribute('src'), 'http://127.0.0.1:4000/person/files/oad-file%3A1');
  img.setAttribute('srcset', 'http://127.0.0.1:4000/person/files/oad-file%3A1 2x');
  assert.equal(t.q('[data-oad-key="/here"] a')?.getAttribute('href'), 'http://127.0.0.1:4000/elsewhere');

  t.shell.setConnection(false);
  assert.ok(t.root.app.hasAttribute('inert'), 'nothing in the view can be pressed, followed or focused');
  assert.equal(img.hasAttribute('src'), false, 'the picture not loaded yet has no address left to fetch');
  assert.equal(img.hasAttribute('srcset'), false);
  assert.equal(t.q('[data-oad-key="/pic"] img'), null);
  const alt = t.q('[data-oad-key="/pic"] [role="img"]');
  assert.equal(alt?.hidden, false, 'its alternative is shown');
  assert.equal(alt?.textContent, 'A kept photo');
  assert.equal(t.q('[data-oad-key="/here"] a')?.hasAttribute('href'), false, 'a link to the page\'s own origin cannot be followed');
  assert.equal(t.q('[data-oad-key="/away"] a')?.getAttribute('href'), 'https://example.com/away');
  assert.equal(t.root.element.querySelector('.oad-shell')?.getAttribute('data-state'), 'open', 'the look does not change');

  // The connection is up again, but the old view stays held until a view is drawn over it.
  t.shell.setConnection(true);
  assert.ok(t.root.app.hasAttribute('inert'));
  const next = new ScriptedSession(t.surface);
  t.shell.connect(next, undefined, { inputDelayMs: 0, onRenderError: () => {} });
  await settle();
  assert.equal(t.root.app.hasAttribute('inert'), false);
  assert.equal(t.q('[data-oad-key="/pic"] img')?.getAttribute('src'), 'http://127.0.0.1:4000/person/files/oad-file%3A1', 'the new view draws its picture again');
  assert.deepEqual(t.asked, ['oad-file:1', 'oad-file:1']);
  assert.equal(t.q('[data-oad-key="/here"] a')?.getAttribute('href'), 'http://127.0.0.1:4000/elsewhere');
  const go = t.q('[data-oad-key="/go"]');
  (go?.matches('button') === true ? go : go?.querySelector('button'))?.click();
  await settle();
  assert.deepEqual(first.calls, []);
  assert.equal(next.calls.length, 1, 'a press works again');
  t.shell.dispose();
});

test('a notice drawn while the connection is lost stays inert; one drawn after it returns can be used', async () => {
  const t = pictures();
  t.shell.connect(new ScriptedSession(t.surface), undefined, { inputDelayMs: 0, onRenderError: () => {} });
  await settle();
  t.shell.setConnection(false);
  t.shell.showClosed('"Photos" did not open.');
  assert.ok(t.root.app.hasAttribute('inert'));
  t.shell.setConnection(true);
  t.shell.showTurnedOff([{ key: 'files.read', title: 'See your files' }], () => {});
  assert.equal(t.root.app.hasAttribute('inert'), false);
  t.shell.dispose();
});

test('a page whose app returns, or that stopped looking for it, loads nothing more from the view it keeps', async () => {
  for (const stop of ['returning', 'stopped', 'ended'] as const) {
    const t = pictures();
    t.shell.connect(new ScriptedSession(t.surface), undefined, { inputDelayMs: 0, onRenderError: () => {} });
    await settle();
    const img = notLoaded(t.q('[data-oad-key="/pic"] img'));
    if (stop === 'returning') t.shell.showReturning();
    else if (stop === 'stopped') t.shell.showStoppedLooking();
    else t.shell.showEnded('stopped');
    assert.equal(img.hasAttribute('src'), false, stop);
    assert.equal(t.q('[data-oad-key="/here"] a')?.hasAttribute('href'), false, stop);
    assert.ok(t.root.app.hasAttribute('inert'), stop);
    t.shell.dispose();
  }
});

test('a host that stops in order to start again is said in one quiet line, which the connection banner does not replace', () => {
  const t = setup(view(null));
  const banner = t.root.layer.querySelector('.oad-host-banner') as HTMLElement;
  t.shell.showReturning();
  assert.equal(banner.hidden, false);
  assert.equal(banner.textContent, 'Updating. This page opens again by itself.');
  assert.ok(t.root.app.hasAttribute('inert'), 'nothing is sent meanwhile');
  const notice = t.root.layer.querySelector('.oad-host-notice') as HTMLElement;
  assert.equal(notice.hidden, true, 'no closed notice');
  t.shell.setConnection(false);
  assert.equal(banner.textContent, 'Updating. This page opens again by itself.');
  t.shell.dispose();
});

test('a page that stopped looking for its app says so in the same one line, without inviting a reload, and the app stays inert', () => {
  const words = 'The app did not come back at this address. Open it again from where you started it.';
  const t = setup(view(null));
  const banner = t.root.layer.querySelector('.oad-host-banner') as HTMLElement;
  t.shell.showReturning();
  t.shell.showStoppedLooking();
  assert.equal(banner.hidden, false);
  assert.equal(banner.textContent, words);
  assert.ok(!/reload/i.test(banner.textContent ?? ''), 'not an invitation to reload');
  assert.ok(t.root.app.hasAttribute('inert'));
  t.shell.setConnection(true);
  t.shell.setConnection(false);
  assert.equal(banner.textContent, words, 'the connection banner does not replace it');
  t.shell.dispose();
  // After the connection was lost for good, without the host having said it returns.
  const lost = setup(view(null));
  const line = lost.root.layer.querySelector('.oad-host-banner') as HTMLElement;
  lost.shell.setConnection(false);
  lost.shell.showStoppedLooking();
  assert.equal(line.textContent, words, 'in place of the connection-lost line');
  assert.ok(lost.root.app.hasAttribute('inert'));
  lost.shell.setConnection(true);
  assert.equal(line.textContent, words);
  lost.shell.dispose();
});

test('a page whose address answered as nobody\'s shows that access ended, and no longer that the app returns', () => {
  const t = setup(view(null));
  const banner = t.root.layer.querySelector('.oad-host-banner') as HTMLElement;
  t.shell.showReturning();
  t.shell.showEnded('access');
  assert.equal(banner.hidden, true, 'the line about returning is gone');
  const notice = t.root.layer.querySelector('.oad-host-notice') as HTMLElement;
  assert.equal(notice.hidden, false);
  assert.match(notice.textContent ?? '', /Your access to it ended\./);
  t.shell.dispose();
});

const INFO: AppInfoSource & { you: string; turned: [string, boolean][] } = {
  you: 'alice',
  turned: [],
  explanation: () => ({
    id: 'x',
    version: '1',
    name: [{ type: 'text', text: 'Support desk' }],
    summary: [
      { topic: 'identity', text: [{ type: 'author', text: 'Support desk', pointer: '/meta/name' }, { type: 'text', text: ' is an app with the id ' }, { type: 'literal', text: 'com.example.desk' }, { type: 'text', text: ', version ' }, { type: 'literal', text: '1.0.0' }, { type: 'text', text: '.' }] },
      { topic: 'description', text: [{ type: 'text', text: 'Its author describes it as: ' }, { type: 'author', text: 'Shows open support tickets.', pointer: '/meta/description' }, { type: 'text', text: '.' }] },
      { text: [{ type: 'text', text: 'It holds 21 values and offers 6 actions.' }] },
      { topic: 'onItsOwn', text: [{ type: 'text', text: 'On its own: it fetches ' }, { type: 'name', text: 'tickets' }, { type: 'text', text: ' from outside services again on a schedule.' }] },
      { topic: 'reach', text: [{ type: 'text', text: 'Outside services: ' }, { type: 'name', text: 'desk' }, { type: 'text', text: ' (required).' }] },
      { topic: 'use', text: [{ type: 'text', text: 'AI agents can call 6 actions and read 12 values.' }] },
      { topic: 'network', text: [{ type: 'text', text: 'It names no web origin to contact or load content from.' }] },
    ],
    sections: [],
  }),
  permissions: () => [
    { key: 'readTickets', name: 'readTickets', part: [], status: 'held', byUse: false, required: true, personal: false, answerable: true, allowedBy: { name: 'Alice', you: true }, allowedAt: '2026-11-22T10:42:00Z', request: { key: 'readTickets', name: 'readTickets', part: [], target: { capability: 'desk', contract: 'org.openappdefinition.core:http', scopes: [{ name: 'http.read', description: 'Read tickets from helpdesk.example.com', sensitivity: 'medium', consent: 'asked' }] }, reason: 'x', required: true, askedOf: { id: 'alice', kind: 'person' }, personal: false, replaces: false, sensitivity: 'medium', traits: { background: false, egress: true }, code: false } },
    { key: 'saveChart', name: 'saveChart', part: [], status: 'held', byUse: true, required: false, personal: true, answerable: true },
    { key: 'nudge', name: 'nudge', part: [], status: 'declined', byUse: false, required: false, personal: true, answerable: true },
  ],
  async setPermission(key, on) {
    INFO.turned.push([key, on]);
    return { ok: true };
  },
  people: () => ({
    people: [
      { id: 'alice', name: 'Alice', owner: true },
      { id: 'bob', name: 'Bob', owner: false },
    ],
    next: null,
  }),
  activity: () => ({
    records: [
      // Newest first, as App.audit({ order: 'newest' }) gives them.
      { id: 'a2', at: '2026-11-22T10:42:00Z', app: null, kind: 'operation', data: { capability: 'desk', operation: 'list', phase: 'result' }, outcome: 'ok' },
      { id: 'a1', at: '2026-11-22T10:40:00Z', app: null, kind: 'action', principal: { id: 'alice', kind: 'person' }, data: { action: 'assignToMe', phase: 'result' }, outcome: 'ok' },
    ],
    next: null,
  }),
  report: () => ({ ok: true, items: [{ kind: 'capability', name: 'chartExport', status: 'missing' }] }),
  records: () => [],
};

test('App info: one host button opens a panel of the host with What it does, Permissions, People, Activity and Developer', async () => {
  const t = setup(view(node('text', { value: 'x' }, { key: '1:/' })), INFO);
  await settle();
  const button = t.q<HTMLButtonElement>('button[data-action="app-info"]');
  assert.equal(button.getAttribute('data-notes'), '1', 'a missing capability puts a small mark on the button');
  button.click();
  await settle(12);
  const dialog = t.root.layer.querySelector('dialog') as HTMLElement;
  assert.equal(dialog.getAttribute('data-placement'), 'anchor');
  assert.match(dialog.textContent ?? '', /Shown by this computer, not by the app/);
  assert.equal(active(t.root)?.textContent, 'App info');
  const tabs = Array.from(dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  assert.deepEqual(tabs.map((x) => x.textContent), ['What it does', 'Permissions', 'People', 'Activity', 'Developer']);
  const what = dialog.querySelector('[role="tabpanel"][data-part="what"]') as HTMLElement;
  assert.equal(what.hidden, false);
  // A summary read in ten seconds: the author's words marked as theirs, what it does on its own, what it reaches.
  const brief = what.querySelector('.oad-info-summary') as HTMLElement;
  assert.match(brief.querySelector('.oad-claim[data-source="app"]')?.textContent ?? '', /In its author’s words“Shows open support tickets\.”/);
  assert.deepEqual(Array.from(brief.querySelectorAll('.oad-info-line-label')).map((x) => x.textContent), ['On its own', 'Outside services']);
  assert.match(brief.textContent ?? '', /It fetches tickets from outside services again on a schedule/);
  assert.doesNotMatch(brief.textContent ?? '', /com\.example\.desk|1\.0\.0|21 values|AI agents|web origin/, 'identifiers, counts and what agents can call are in the full explanation');
  assert.equal(what.querySelector('details.oad-info-more > summary')?.textContent, 'The full explanation');
  assert.match(what.textContent ?? '', /Chart Export is not available on this computer/);
  // Keyboard: arrows move between the parts.
  tabs[0]?.focus();
  press(t.w, tabs[0] as HTMLElement, 'ArrowRight');
  assert.equal(tabs[1]?.getAttribute('aria-selected'), 'true');
  assert.equal(active(t.root), tabs[1]);
  const perms = dialog.querySelector('[role="tabpanel"][data-part="permissions"]') as HTMLElement;
  assert.equal(perms.hidden, false);
  const rows = Array.from(perms.querySelectorAll('.oad-info-row'));
  assert.match(rows[0]?.textContent ?? '', /Read tickets from helpdesk\.example\.com/);
  assert.match(rows[0]?.textContent ?? '', /Allowed by you/);
  assert.match(rows[1]?.textContent ?? '', /You choose each time/);
  assert.equal(rows[1]?.querySelector('button'), null, 'a permission given by use has nothing to turn off');
  assert.match(rows[2]?.textContent ?? '', /Off\./);
  (rows[0]?.querySelector('button[data-turn="off"]') as HTMLButtonElement).click();
  // A permission the app needs is turned off only after one question in the panel, with focus on keeping it.
  const ask = rows[0]?.querySelector('.oad-info-row-ask') as HTMLElement;
  assert.match(ask.textContent ?? '', /“Support desk” will not open without this permission/);
  assert.equal(active(t.root), ask.querySelector('[data-action="keep-on"]'));
  assert.deepEqual(INFO.turned, []);
  (ask.querySelector('[data-action="turn-off"]') as HTMLButtonElement).click();
  (rows[2]?.querySelector('button[data-turn="on"]') as HTMLButtonElement).click();
  await settle();
  assert.deepEqual(INFO.turned, [['readTickets', false], ['nudge', true]]);
  press(t.w, tabs[1] as HTMLElement, 'ArrowRight');
  assert.match((dialog.querySelector('[role="tabpanel"][data-part="people"]') as HTMLElement).textContent ?? '', /Alice \(you\).*Owner.*Bob.*Member/);
  press(t.w, tabs[2] as HTMLElement, 'ArrowRight');
  const events = Array.from(dialog.querySelectorAll('[data-part="activity"] .oad-info-event')).map((x) => x.textContent ?? '');
  assert.equal(events.length, 2);
  assert.match(events[0] ?? '', /The app used desk\.list/, 'newest first');
  assert.match(events[1] ?? '', /You ran assignToMe/);
  press(t.w, dialog, 'Escape');
  await settle();
  assert.equal(t.root.layer.querySelector('dialog'), null);
  t.shell.dispose();
});

test('App info: a permission nobody is asked for says why, keeps its limits and its switch, and its giving reads as given without asking', async () => {
  const turned: [string, boolean][] = [];
  const code = { key: 'wordList', name: 'wordList', part: [], target: { code: 'findWords' }, reason: 'Find the words.', rate: { count: 120, per: 'PT1H' }, required: true, askedOf: { id: 'alice', kind: 'person' }, personal: false, replaces: false, sensitivity: 'high', traits: { background: false, egress: false }, code: true } as const;
  const source: AppInfoSource = {
    ...INFO,
    permissions: () => [
      { key: 'wordList', name: 'wordList', part: [], status: 'held', byUse: false, contained: true, notAsked: 'it runs in a sandbox, with no network and no access to your files', required: true, personal: false, answerable: true, allowedBy: { name: 'Alice', you: true }, allowedAt: '2026-11-22T10:42:00Z', request: code as never },
      { key: 'readTickets', name: 'readTickets', part: [], status: 'held', byUse: false, contained: true, notAsked: 'sample data, not a real service.', required: false, personal: false, answerable: true },
      { key: 'nudge', name: 'nudge', part: [], status: 'declined', byUse: false, contained: true, notAsked: 'notices are shown inside this app', required: false, personal: true, answerable: true },
    ],
    activity: () => ({
      records: [{ id: 'a1', at: '2026-11-22T10:40:00Z', app: null, kind: 'grant.issue', principal: { id: 'alice', kind: 'person' }, data: { check: 'issue', request: 'wordList', contained: true }, outcome: 'ok' }],
      next: null,
    }),
    async setPermission(key, on) {
      turned.push([key, on]);
      return { ok: true };
    },
  };
  const t = setup(view(node('text', { value: 'x' }, { key: '1:/' })), source);
  await settle();
  t.q<HTMLButtonElement>('button[data-action="app-info"]').click();
  await settle(12);
  const dialog = t.root.layer.querySelector('dialog') as HTMLElement;
  const tabs = Array.from(dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  tabs[1]?.click();
  await settle();
  const rows = Array.from(dialog.querySelectorAll('[role="tabpanel"][data-part="permissions"] .oad-info-row'));
  assert.equal(rows.length, 3);
  const notes = (row: Element | undefined): string[] => Array.from(row?.querySelectorAll('.oad-info-row-note') ?? []).map((x) => x.textContent ?? '');
  assert.equal(rows[0]?.querySelector('.oad-info-row-title')?.textContent, 'Run its own code');
  assert.deepEqual(notes(rows[0]), ['Not asked: it runs in a sandbox, with no network and no access to your files.', 'At most 120 times an hour.']);
  assert.equal(rows[0]?.getAttribute('data-status'), 'held');
  assert.ok(rows[0]?.querySelector('button[data-turn="off"]') !== null, 'it can be turned off');
  assert.deepEqual(notes(rows[1]), ['Not asked: sample data, not a real service.'], 'the host’s phrase, with one closing stop');
  assert.deepEqual(notes(rows[2]), ['Off. You can turn it on again.']);
  (rows[1]?.querySelector('button[data-turn="off"]') as HTMLButtonElement).click();
  (rows[2]?.querySelector('button[data-turn="on"]') as HTMLButtonElement).click();
  await settle();
  assert.deepEqual(turned, [['readTickets', false], ['nudge', true]]);
  tabs[3]?.click();
  await settle();
  const events = Array.from(dialog.querySelectorAll('[data-part="activity"] .oad-info-event')).map((x) => x.textContent ?? '');
  assert.match(events[0] ?? '', /Given without asking: wordList/);
  t.shell.dispose();
});

test('the person’s own steps: each says which app asked, never completes by itself, and cancelling declines', async () => {
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  let clock = 0;
  const shell = createShell(container, { now: () => clock });
  const shared: unknown[] = [];
  const host = createInteractionHost(shell.root, { share: async (d) => void shared.push(d), copy: null });
  const base = { app: { id: 'a', instance: 'i', name: 'Site inspection' }, alias: 'photos', part: [], person: { id: 'alice', name: 'Alice' }, agent: null, principal: alice as Principal, signal: undefined };
  const picking = host.ask({ ...base, interaction: { kind: 'pickFiles', accept: ['image'], multiple: false } });
  let dialog = shell.root.layer.querySelector('dialog') as HTMLElement;
  assert.match(dialog.querySelector('h2')?.textContent ?? '', /“Site inspection” asks you to choose a file/);
  assert.match(dialog.textContent ?? '', /Only images\./);
  assert.equal(dialog.querySelector('input[type="file"]')?.getAttribute('accept'), 'image/*');
  (dialog.querySelector('[data-action="decline"]') as HTMLButtonElement).click();
  assert.deepEqual(await picking, { done: false });
  const sharing = host.ask({ ...base, agent: { id: 'agent-1', name: 'Helper' }, interaction: { kind: 'share', text: 'All checks passed.', url: 'https://example.com/r/1' } });
  dialog = shell.root.layer.querySelector('dialog') as HTMLElement;
  assert.match(dialog.textContent ?? '', /An agent acting for you started this: Helper/);
  const act = dialog.querySelector('[data-action="approve"]') as HTMLButtonElement;
  act.click();
  await settle();
  assert.equal(shared.length, 0, 'the completing button ignores its first half second');
  clock = 600;
  act.click();
  assert.deepEqual(await sharing, { done: true });
  assert.deepEqual(shared, [{ text: 'All checks passed.', url: 'https://example.com/r/1' }]);
  const controller = new AbortController();
  const saving = host.ask({ ...base, signal: controller.signal, interaction: { kind: 'saveFile', name: 'report.csv', mediaType: 'text/csv', size: 2048, bytes: new Uint8Array(2048) } });
  assert.match(shell.root.layer.querySelector('dialog')?.textContent ?? '', /2 KB/);
  controller.abort();
  assert.deepEqual(await saving, { done: false });
  const op = host.ask({ ...base, interaction: { kind: 'operation', contract: 'com.example:pay', operation: 'confirm', input: { amount: 5 } } });
  press(w, shell.root.layer.querySelector('dialog') as HTMLElement, 'Escape');
  assert.deepEqual(await op, { done: false });
  shell.dispose();
});

test('a runtime in the page: sections from the app\'s data are drawn as rows under their group\'s heading, chosen by key and marked', async () => {
  const w = new Window({ url: 'http://localhost/', width: 1280, height: 900 });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const reg = registry();
  const definition = readJson(join(repo, 'conformance/0.2/definitions/valid/navigation-from-data.oad.json')) as Definition & { state: Record<string, { initial: unknown }> };
  definition.state['channels']!.initial = [{ id: 'c1', name: 'General' }, { id: 'c2', name: 'Random' }];
  definition.state['messages']!.initial = [{ id: 'm1', channelId: 'c1', text: 'Hi', read: false }, { id: 'm2', channelId: 'c1', text: 'There', read: false }, { id: 'm3', channelId: 'c2', text: 'Old', read: true }];
  const checked = check(definition, reg);
  assert.ok(checked.linked !== undefined, 'the definition links');
  const router = createShellRouter();
  const clock = new ManualClock('2026-11-12T09:00:00Z');
  const set = providersFor(checked.linked!, { clock, interactions: router.interactions });
  const host = new Host({ registry: reg, providers: set.providers, approver: router.approver, clock, random: new SeededRandom(3), storage: new MemoryStorage(), controls: webControls, isHostReference: set.isHostReference });
  const container = doc.createElement('div');
  doc.body.append(container);
  const mounted = await mountLocalApp(container, { host, router, definition, load: { principal: alice, instance: 'chat' }, files: set.files, registry: reg, activationDelayMs: 0, mode: 'light' });
  assert.ok(mounted.app !== undefined, 'the app opened');
  await mounted.session?.settled();
  await settle();
  const shadow = mounted.shell.root.shadow as ShadowRoot;
  const rows = (): HTMLElement[] => Array.from(shadow.querySelectorAll<HTMLElement>('.oad-shell-section'));
  assert.deepEqual(rows().map((x) => x.textContent), ['Activity', 'General, 2', 'Random', 'New channel']);
  assert.deepEqual(rows().map((x) => x.getAttribute('aria-current')), ['page', null, null, null]);
  const group = shadow.querySelector('[role="group"]') as HTMLElement;
  assert.equal(shadow.querySelector(`#${group.getAttribute('aria-labelledby')}`)?.textContent, 'Channels');
  rows()[2]!.click();
  for (let i = 0; i < 50 && rows()[2]?.getAttribute('aria-current') !== 'page'; i++) await settle(1);
  assert.deepEqual(rows().map((x) => x.getAttribute('aria-current')), [null, null, 'page', null], 'the chosen channel is marked');
  assert.equal(mounted.session?.current().views[0]?.title, 'Random', 'its view opened with its input');
  mounted.shell.dispose();
  await mounted.app!.dispose?.();
});

test('a runtime in the page: the support desk fixture with its sections, and a second person on the same instance', async () => {
  const w = new Window({ url: 'http://localhost/', width: 1280, height: 900 });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const reg = registry();
  const definition = readJson(join(repo, 'packages/web/fixtures/support-desk/support-desk.oad.json')) as Definition;
  const sample = readJson(join(repo, 'packages/web/fixtures/support-desk/sample-data.json')) as Record<string, Record<string, unknown>>;
  const checked = check(definition, reg);
  assert.ok(checked.linked !== undefined, 'the fixture links');
  const router = createShellRouter();
  const clock = new ManualClock('2026-11-12T09:00:00Z');
  let n = 0;
  const set = providersFor(checked.linked!, { clock, newId: () => `id-${++n}`, sample: sample as never, interactions: router.interactions });
  const host = new Host({ registry: reg, providers: set.providers, approver: router.approver, clock, random: new SeededRandom(3), storage: new MemoryStorage(), controls: webControls, isHostReference: set.isHostReference });
  const bob: Principal = { id: 'bob', kind: 'person', name: 'Bob', roles: [], onBehalfOf: null };
  const a = doc.createElement('div');
  const b = doc.createElement('div');
  doc.body.append(a, b);
  const loadingA = mountLocalApp(a, { host, router, definition, load: { principal: alice, instance: 'team' }, files: set.files, registry: reg, activationDelayMs: 0, mode: 'light' });
  const first = await loadingA;
  assert.ok(first.app !== undefined, 'the app opened');
  // Its tickets are sample data, kept inside the app, so nothing was asked before it opened.
  assert.equal(a.querySelector('.oad-host')?.shadowRoot?.querySelector('dialog[open]') ?? null, null, 'no sheet is drawn');
  await first.session?.settled();
  await settle();
  const shadowA = first.shell.root.shadow as ShadowRoot;
  assert.deepEqual(Array.from(shadowA.querySelectorAll('.oad-shell-section')).map((x) => x.textContent), ['Tickets', 'Overview']);
  host.admit(first.app!.ref, bob);
  const second = await mountLocalApp(b, { host, router, definition, load: { principal: bob, instance: 'team' }, files: set.files, registry: reg, activationDelayMs: 0, mode: 'light' });
  assert.ok(second.app !== undefined, 'the second person opens the same instance');
  assert.equal(second.app!.ref.instance, first.app!.ref.instance);
  await second.session?.settled();
  await settle();
  // App info reads nothing of the host's around the session: its grant store and its log are out of reach.
  const sealed = new Proxy(host, {
    get(target, key) {
      if (key === 'grants' || key === 'audit') throw new Error(`App info read host.${String(key)}`);
      return Reflect.get(target, key) as unknown;
    },
  });
  const info = (await import('../src/index.ts')).appInfoFromApp(second.app!, sealed, { nameOf: (id) => (id === 'bob' ? 'Bob Example' : undefined) });
  // Permissions, people and the log come from the person's own session, as it reads them, and nothing around it.
  const perms = await info.permissions!();
  const views = second.app!.grants();
  assert.deepEqual(
    perms.map((p) => [p.key, p.status, p.allowedBy, p.allowedAt]),
    views.map((r) => [r.key, r.status, r.allowedBy === undefined ? null : { ...r.allowedBy, name: r.allowedBy.id === 'bob' ? 'Bob Example' : r.allowedBy.name }, r.allowedAt ?? null]),
  );
  const held = perms.filter((p) => p.status === 'held' && !p.byUse);
  assert.ok(held.length > 0);
  assert.ok(held.every((p) => typeof p.allowedAt === 'string'), 'each held permission says when');
  assert.ok(held.some((p) => !p.personal && p.allowedBy?.id === 'alice' && p.allowedBy.you === false), 'a member is told the owner allowed the instance’s permission');
  const list = await info.people!();
  assert.deepEqual(list, second.app!.people());
  assert.deepEqual(list.people.map((p) => `${p.id}${p.owner ? ' owner' : ''}${p.id === info.you ? ' you' : ''}`).sort(), ['alice owner', 'bob you']);
  // The log newest first: the same records the session reads oldest first, reversed.
  const newest = await info.activity!();
  assert.deepEqual(newest, second.app!.audit({ order: 'newest' }));
  assert.ok(newest.records.length > 1);
  assert.deepEqual(newest.records, [...second.app!.audit({ limit: newest.records.length + 1 }).records].reverse().slice(0, newest.records.length));
  assert.deepEqual(await info.report!(), second.app!.currentReport());
  assert.equal(info.records, undefined, 'the host’s own view of the log is only there with the developer option');
  assert.equal(typeof (await import('../src/index.ts')).appInfoFromApp(second.app!, host, { developer: true }).records, 'function');
  await second.dispose();
  await first.dispose();
});

test('a surface the session publishes at once when the painter asks for the mode is drawn', async () => {
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const shell = createShell(container, { mode: 'dark' });
  const session = new ScriptedSession(view(node('text', { value: 'x' }, { key: '1:/' })));
  const dark = view(node('text', { value: 'x' }, { key: '1:/' }), { design: { ...view(null).design, mode: 'dark', tokens: { ...view(null).design.tokens, color: { surface: '#1b1e24', text: '#eceef1' } } } });
  // This session answers a mode change by publishing the new surface before the request returns.
  session.setMode = (mode) => {
    session.push(dark);
    return Promise.resolve({ ok: true as const, mode } as never);
  };
  shell.connect(session);
  await settle();
  const surface = (shell.root.shadow as ShadowRoot).querySelector('.oad-surface') as HTMLElement;
  assert.equal(surface.getAttribute('data-mode'), 'dark');
  assert.equal(surface.style.getPropertyValue('--oad-color-surface'), '#1b1e24');
  shell.dispose();
});

test('a question stays at its control when the control is drawn anew inside a new parent', async () => {
  const tree = (parent: string): ResolvedSurface => view(node('stack', {}, { key: parent, children: [node('button', { label: 'Mark solved' }, { key: '1:/b', events: ['press'], handled: ['press'] })] }), { questions: [question('q1', '1:/b')] });
  const t = setup(tree('1:/a'));
  await settle();
  assert.equal(t.qa('.oad-ask').length, 1);
  t.session.push(tree('1:/c'));
  await settle();
  assert.equal(t.qa('.oad-ask').length, 1, 'the question is still asked');
  assert.ok(t.q('[data-oad-key="1:/b"]').nextElementSibling?.classList.contains('oad-ask'));
  t.shell.dispose();
});

test('before the app is drawn the frame is already the app’s: its sections, and a quiet placeholder while it loads', async () => {
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const shell = createShell(container, { mode: 'light', app: { name: 'Support desk', icon: 'chat' }, sections: [{ view: 'tickets', label: 'Tickets', icon: 'chat' }, { view: 'overview', label: null }] });
  const frame = shell.root.app.querySelector('.oad-shell') as HTMLElement;
  assert.equal(frame.getAttribute('data-nav'), 'side', 'the sidebar, not a top bar that jumps later');
  assert.equal(frame.getAttribute('data-state'), 'loading');
  assert.deepEqual(Array.from(frame.querySelectorAll('.oad-shell-section')).map((b) => b.textContent), ['Tickets', 'Overview']);
  const placeholder = frame.querySelector('.oad-shell-loading') as HTMLElement;
  assert.equal(placeholder.getAttribute('role'), 'status');
  assert.equal(placeholder.getAttribute('aria-busy'), 'true');
  assert.match(placeholder.textContent ?? '', /Opening the app/);
  shell.connect(new ScriptedSession(view(node('text', { value: 'x' }, { key: '1:/' }), { sections: [{ view: 'tickets', label: 'Tickets', icon: 'chat', current: true }] as Section[] })));
  await settle();
  assert.equal(frame.querySelector('.oad-shell-loading'), null, 'the placeholder gives way to the app');
  assert.deepEqual(Array.from(frame.querySelectorAll('.oad-shell-section')).map((b) => b.textContent), ['Tickets'], 'the surface’s own sections replace them');
  shell.dispose();
});

test('sectionsOf reads the main sections a definition lists, leaving labels written as expressions to the app', () => {
  const fixture = readJson(join(repo, 'packages/web/fixtures/support-desk/support-desk.oad.json'));
  assert.deepEqual(sectionsOf(fixture).map((x) => x.view), ['tickets', 'overview']);
  assert.deepEqual(sectionsOf({ surfaces: { visual: { navigation: [{ view: 'a', label: '=state.name' }, { nope: 1 }, { view: 'b', label: 'B', icon: 'star' }] } } }), [{ view: 'a', label: null, icon: null }, { view: 'b', label: 'B', icon: 'star' }]);
  assert.deepEqual(sectionsOf(null), []);
  assert.deepEqual(sectionsOf({ surfaces: { visual: { navigation: [
    { view: 'a', label: 'A' },
    { group: 'Channels', sections: [{ each: { in: 'state.channels' }, view: 'c', label: '=item.name' }, { view: 'n', label: 'New', icon: 'add' }] },
    { group: 'Leads', when: "'lead' in user.roles", sections: [{ view: 'l', label: 'L' }] },
    { view: 'c', label: 'General', with: { id: 'general' } },
  ] } } }).map((x) => x.view), ['a', 'n', 'c'], 'a repeated section and a group under a condition are known only once the app runs');
  assert.deepEqual(sectionsOf({ surfaces: { visual: { navigation: [{ view: 'a', label: 'A' }, { view: 'b', label: 'Finance', when: "='finance' in user.roles" }, { view: 'c', label: 'C', when: true }] } } }).map((x) => x.view), ['a'], 'a section with a when is left out of the first frame');
});

test('a view’s leading figures are its summary: in the title’s band when there is room, otherwise one row, never three and one', async () => {
  assert.deepEqual(summaryLayout({ width: 1100, title: 120 }, [90, 60, 100, 90]), { place: 'band', columns: 4 });
  assert.deepEqual(summaryLayout({ width: 520, title: 120 }, [90, 60, 100, 90]), { place: 'row', columns: 4 }, 'one column per figure while they fit');
  assert.deepEqual(summaryLayout({ width: 358, title: 120 }, [90, 60, 100, 90]), { place: 'row', columns: 2 }, 'four figures that do not fit in one row are two and two');
  assert.deepEqual(summaryLayout({ width: 420, title: 120 }, [90, 60, 100, 90, 80]), { place: 'row', columns: 3 }, 'five are three and two');
  assert.deepEqual(summaryLayout({ width: 0, title: 0 }, [0, 0, 0]), { place: 'row', columns: 3 }, 'with no layout known, one row');
  const stat = (k: string): ViewNode => node('stat', { label: k, value: 1 }, { key: `1:/s${k}` });
  const figures = node('grid', {}, { key: '1:/f', children: [stat('a'), stat('b'), stat('c'), stat('d')] });
  const t = setup(view(node('stack', {}, { key: '1:/', children: [figures, node('text', { value: 'Updated just now' }, { key: '1:/t' })] }), { title: 'Tickets' }));
  await settle();
  const grid = t.q('[data-oad-key="1:/f"]');
  assert.equal(leadingFigures(t.q('.oad-surface-content')), grid);
  assert.equal(grid.getAttribute('data-oad-summary'), 'row', 'happy-dom has no layout, so it is drawn as a row');
  assert.equal(grid.style.getPropertyValue('--oad-summary-cols'), '4');
  t.shell.dispose();
  const u = setup(view(node('stack', {}, { key: '1:/', children: [node('text', { value: 'First' }, { key: '1:/t' }), figures] })));
  await settle();
  assert.equal(leadingFigures(u.q('.oad-surface-content')), null, 'figures that are not the first thing are left where they are');
  assert.equal(u.q('[data-oad-key="1:/f"]').hasAttribute('data-oad-summary'), false);
  assert.equal(u.q('[data-oad-key="1:/f"]').getAttribute('data-oad-figures'), 'row', 'they still keep one row, never three and one');
  assert.equal(u.q('[data-oad-key="1:/f"]').style.getPropertyValue('--oad-summary-cols'), '4');
  u.shell.dispose();
});

// ---------------------------------------------------------------- a small frame

function small(options: { appInfo?: boolean; bar?: 'always' | 'sections' }, surface: ResolvedSurface): { shell: Shell; session: ScriptedSession; q(sel: string): HTMLElement | null } {
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const shell = createShell(container, { mode: 'light', app: { name: 'Water', icon: 'drop' }, activationDelayMs: 0, ...options });
  const session = new ScriptedSession(surface);
  shell.connect(session, undefined, { inputDelayMs: 0, onRenderError: () => {} });
  return { shell, session, q: (sel) => shell.root.element.querySelector<HTMLElement>(sel) };
}

test('without App info the frame has no host button, and the bar still names the app', async () => {
  const t = small({ appInfo: false }, view(node('text', { value: 'Hi' }, { key: '1:/' })));
  assert.equal(t.q('button[data-action="app-info"]'), null);
  assert.equal(t.q('.oad-shell-name')?.textContent, 'Water');
  assert.equal(t.q('.oad-shell-nav')?.hasAttribute('hidden'), false, 'the bar is drawn by default');
  t.shell.dispose();
  const d = small({}, view(node('text', { value: 'Hi' }, { key: '1:/' })));
  assert.ok(d.q('button[data-action="app-info"]') !== null, 'App info is there by default');
  d.shell.dispose();
});

test('a bar drawn only for sections: none without main sections, the usual frame with them, and it follows the surface', async () => {
  const t = small({ appInfo: false, bar: 'sections' }, view(node('text', { value: 'Hi' }, { key: '1:/' })));
  const nav = t.q('.oad-shell-nav')!;
  assert.equal(nav.hasAttribute('hidden'), true, 'no frame bar: the view names the app');
  assert.equal(t.q('.oad-shell')?.getAttribute('data-bar'), 'sections');
  t.session.push(view(node('text', { value: 'Hi' }, { key: '1:/' }), { sections: SECTIONS }));
  await settle();
  assert.equal(nav.hasAttribute('hidden'), false, 'with sections the frame is as usual');
  assert.equal(t.q('.oad-shell')?.getAttribute('data-nav'), 'side');
  assert.equal(t.shell.root.element.querySelectorAll('.oad-shell-section').length, 2);
  assert.equal(t.q('.oad-shell-name')?.textContent, 'Water');
  assert.equal(t.q('button[data-action="app-info"]'), null);
  t.session.push(view(node('text', { value: 'Hi' }, { key: '2:/' }), { visit: 2 }));
  await settle();
  assert.equal(nav.hasAttribute('hidden'), true);
  t.shell.dispose();
  // Sections known before the surface arrives draw the bar at once.
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  const container = (w.document as unknown as Document).createElement('div');
  const early = createShell(container, { mode: 'light', bar: 'sections', sections: [{ view: 'today', label: 'Today' }] });
  assert.equal(early.root.element.querySelector('.oad-shell-nav')?.hasAttribute('hidden'), false);
  early.dispose();
});

test('the styles hide a bar that is hidden, and let a sidebar drawn only for sections be as tall as its content', () => {
  assert.match(BASE_CSS, /\.oad-root \.oad-shell-nav\[hidden\] \{ display: none; \}/);
  assert.match(BASE_CSS, /\.oad-shell\[data-bar="sections"\]\[data-nav="side"\] \.oad-shell-nav \{ height: auto; \}/);
  // The browser version keeps its sidebar as tall as the window.
  assert.match(BASE_CSS, /\.oad-shell\[data-nav="side"\] \.oad-shell-nav \{[^}]*height: 100vh;/);
});

test('fileAccessFor gives data: addresses when asked, for the same files it would show as images', () => {
  const bytes = new Uint8Array([137, 80, 78, 71, 0, 255, 10]);
  const files: Record<string, { mediaType: string; bytes: Uint8Array }> = { 'oad-file:p': { mediaType: 'image/png', bytes }, 'oad-file:t': { mediaType: 'text/html', bytes } };
  let asked = 0;
  const store = { resolve: (uri: string) => (asked++, files[uri]) } as never;
  const app = { ref: { app: 'a', instance: 'i' }, session: { person: null } } as never;
  const access = fileAccessFor(store, app, { addresses: 'data' });
  assert.equal(access.url!('oad-file:p'), `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`);
  assert.equal(access.url!('oad-file:p'), `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`);
  assert.equal(asked, 1, 'an address is worked out once');
  assert.equal(access.url!('oad-file:t'), undefined, 'a file that is not an image has no address');
  assert.equal(access.url!('oad-file:none'), undefined);
  // A large image is encoded in pieces.
  const big = new Uint8Array(200_000).map((_, i) => i % 251);
  files['oad-file:big'] = { mediaType: 'image/jpeg', bytes: big };
  assert.equal(access.url!('oad-file:big'), `data:image/jpeg;base64,${Buffer.from(big).toString('base64')}`);
  access.dispose();
});

test('disposing the shell disconnects every ResizeObserver it started, the navigation\'s among them', async () => {
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  // Counts what each observer watches until it is disconnected.
  const watching = new Set<{ watched: Element[] }>();
  class CountingObserver {
    watched: Element[] = [];
    observe(el: Element): void {
      this.watched.push(el);
      watching.add(this);
    }
    unobserve(el: Element): void {
      this.watched = this.watched.filter((x) => x !== el);
      if (this.watched.length === 0) watching.delete(this);
    }
    disconnect(): void {
      this.watched = [];
      watching.delete(this);
    }
  }
  Object.defineProperty(w, 'ResizeObserver', { configurable: true, value: CountingObserver });
  const doc = w.document as unknown as Document;
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const shell = createShell(container, { mode: 'light', app: { name: 'Support desk', icon: 'chat' }, activationDelayMs: 0 });
  const sections = [{ view: 'inbox', title: 'Inbox', icon: null, current: true }, { view: 'reports', title: 'Reports', icon: null, current: false }] as unknown as Section[];
  shell.connect(new ScriptedSession(view(node('text', { value: 'x' }, { key: '1:/' }), { sections })), undefined, { onRenderError: () => {} });
  await settle();
  const nav = (shell.root.shadow as ShadowRoot).querySelector('.oad-shell-nav');
  assert.ok(nav, 'the shell has its navigation');
  assert.ok([...watching].some((o) => o.watched.includes(nav)), 'the navigation is watched while the shell is open');
  shell.dispose();
  assert.deepEqual([...watching].flatMap((o) => o.watched.map((el) => el.className)), [], 'nothing is watched once the shell is gone');
});
