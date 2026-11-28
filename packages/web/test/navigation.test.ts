/**
 * The app's main navigation as the shell draws it: the sidebar's parts and
 * their order, a row's label and count, groups, the line for sections left
 * out, which form an app gets on a narrow window and the control that opens
 * its panel, the arrow keys, and the strip of icons the sidebar folds to,
 * remembered for the app on the device. What only a real browser can
 * measure is in navigation-browser.test.ts.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import type { NavigationGroupItem, NavigationSectionItem, ResolvedNavigation, Section } from '@openappdefinition/view';
import { NAVIGATION_WORDS, createShell, sectionsOf } from '../src/index.ts';
import type { FrameSection, Shell } from '../src/index.ts';
import { BASE_CSS } from '../src/styles.ts';
import { ScriptedSession, node, settle, view } from './paint-helpers.ts';

const windows: Window[] = [];
after(async () => {
  for (const w of windows) await w.happyDOM.close();
});

function newWindow(): Window {
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  return w;
}

interface Drawn {
  w: Window;
  shell: Shell;
  session: ScriptedSession;
  q<T extends Element = HTMLElement>(sel: string): T;
  qa(sel: string): HTMLElement[];
  active(): Element | null;
}

function draw(sections: Section[], navigation: ResolvedNavigation | null, options: { w?: Window; appKey?: string; frame?: FrameSection[] } = {}): Drawn {
  const w = options.w ?? newWindow();
  const doc = w.document as unknown as Document;
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const shell = createShell(container, { mode: 'light', app: { name: 'Chat', icon: 'chat' }, activationDelayMs: 0, ...(options.appKey === undefined ? {} : { appKey: options.appKey }), ...(options.frame === undefined ? {} : { sections: options.frame }) });
  const session = new ScriptedSession(view(node('text', { value: 'Hi' }, { key: '1:/' }), { sections, navigation }));
  shell.connect(session, undefined, { inputDelayMs: 0, onRenderError: () => {} });
  const el = shell.root.element;
  return {
    w,
    shell,
    session,
    q: <T extends Element = HTMLElement>(sel: string): T => {
      const found = el.querySelector<T>(sel);
      assert.ok(found !== null, `nothing matches ${sel}`);
      return found;
    },
    qa: (sel) => Array.from(el.querySelectorAll<HTMLElement>(sel)),
    active: () => (shell.root.shadow as ShadowRoot).activeElement,
  };
}

const press = (d: Drawn, target: EventTarget, key: string): void => {
  target.dispatchEvent(new d.w.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true }) as unknown as Event);
};

const sec = (key: string, label: string, extra: Partial<Section> = {}): Section => ({ key, view: 'channel', label, icon: null, count: null, current: false, ...extra });
const one = (...at: number[]): NavigationSectionItem => ({ kind: 'section', sections: at, leftOut: 0 });
const group = (heading: string, ...items: NavigationSectionItem[]): NavigationGroupItem => ({ kind: 'group', heading, items });

/** The chat app's navigation: Activity, a group of channels, an empty group, a group of people, and five left out. */
function chat(current = 2): { sections: Section[]; navigation: ResolvedNavigation } {
  const long = 'Design reviews and long discussions about naming things, which go on and on';
  const sections: Section[] = [
    sec('activity', 'Activity', { view: 'activity', icon: 'notification' }),
    sec('@1.0[c1]', 'General', { count: 3 }),
    sec('@1.0[c2]', 'Random'),
    sec('@1.0[c3]', long, { count: 120 }),
    sec('@2.0[p1]', 'Aisha', { count: 2 }),
  ].map((s, i) => ({ ...s, current: i === current }));
  const navigation: ResolvedNavigation = { items: [one(0), group('Channels', one(1, 2, 3)), group('Pinned', { kind: 'section', sections: [], leftOut: 0 }), group('Direct messages', one(4))], leftOut: 5 };
  return { sections, navigation };
}

test('the sidebar: the app’s name with the folding control first, then the sections under their groups’ headings, the line for what was left out, and App info last', async () => {
  const d = draw(chat().sections, chat().navigation);
  await settle();
  const nav = d.q('nav.oad-shell-nav');
  assert.deepEqual(Array.from(nav.children).map((c) => c.className.split(' ')[0]), ['oad-shell-brand', 'oad-shell-menu', 'oad-shell-sections', 'oad-shell-info', 'oad-shell-tip']);
  assert.deepEqual(Array.from(d.q('.oad-shell-brand').children).map((c) => c.className), ['oad-shell-icon', 'oad-shell-name', 'oad-shell-fold'], 'the control comes after the name, which keeps its place');
  // The narrow form's control is not drawn beside the sidebar (see the stylesheet); of the rest, the folding control comes first.
  const buttons = Array.from(nav.querySelectorAll('button')).filter((b) => !b.classList.contains('oad-shell-menu'));
  assert.equal(buttons[0]?.getAttribute('data-action'), 'fold-navigation', 'the folding control is the first thing Tab reaches in the sidebar');
  assert.match(BASE_CSS, /\.oad-root \.oad-shell-fold, \.oad-root \.oad-shell-menu \{ display: none; \}/);
  // The list: a row, a group with its heading and rows, a group with rows, and the line for what was left out.
  const list = d.q('.oad-shell-sections');
  const items = Array.from(list.children);
  assert.deepEqual(items.map((li) => (li.hasAttribute('data-group') ? `group:${li.querySelector('.oad-shell-group')?.textContent}` : li.hasAttribute('data-more') ? 'more' : 'row')), ['row', 'group:Channels', 'group:Direct messages', 'more']);
  const heading = items[1]!.querySelector('.oad-shell-group')!;
  assert.equal(heading.closest('button'), null, 'a heading is text, not a control');
  assert.equal(items[1]!.querySelector('[role="group"]')!.getAttribute('aria-labelledby'), heading.id, 'a group is announced with its heading');
  assert.equal(heading.textContent, 'Channels', 'in the case the app wrote it');
  // What was left out: one muted line in the host's words, not a control.
  const more = items[3]!;
  assert.equal(more.textContent, NAVIGATION_WORDS.more(5));
  assert.equal(more.textContent, '5 more not shown');
  assert.equal(more.querySelector('button, a, [tabindex]'), null);
  assert.equal(more.getAttribute('data-more'), '+5', 'what the folded strip shows');
  d.shell.dispose();
});

test('a row’s label is one line the stylesheet cuts with an ellipsis, and the whole label stays in the row’s name; a count stands at the row’s end and is part of the name', async () => {
  const d = draw(chat().sections, chat().navigation);
  await settle();
  const row = d.qa('.oad-shell-section').find((b) => b.getAttribute('data-key') === '@1.0[c3]')!;
  const label = row.querySelector('.oad-shell-label')!;
  assert.equal(label.textContent, chat().sections[3]!.label, 'the whole label, not cut in the text');
  assert.equal(row.textContent, `${chat().sections[3]!.label}, 120`, 'the label and the count are the row’s name');
  assert.deepEqual(Array.from(row.children).map((c) => c.className), ['oad-shell-label', 'oad-visually-hidden', 'oad-badge'], 'the count comes last');
  assert.match(BASE_CSS, /\.oad-root \.oad-shell-label \{ min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; \}/, 'one line, cut with an ellipsis');
  assert.match(BASE_CSS, /\.oad-root \.oad-shell-section > \.oad-badge \{ margin-inline-start: auto; \}/, 'the count at the row’s end');
  d.shell.dispose();
});

test('which form an app gets on a narrow window: a sideways bar without groups and with at most 12 sections, otherwise one control that opens a panel', async () => {
  const plain = Array.from({ length: 12 }, (_, i) => sec(`s${i}`, `Section ${i}`, { current: i === 0 }));
  const a = draw(plain, { items: [one(...plain.map((_, i) => i))], leftOut: 0 });
  await settle();
  assert.equal(a.q('.oad-shell').getAttribute('data-nav-form'), 'bar', 'twelve sections and no group');
  a.session.push(view(node('text', { value: 'Hi' }, { key: '2:/' }), { visit: 2, sections: [...plain, sec('s12', 'Section 12')], navigation: { items: [one(...plain.map((_, i) => i), 12)], leftOut: 0 } }));
  await settle();
  assert.equal(a.q('.oad-shell').getAttribute('data-nav-form'), 'menu', 'thirteen sections');
  a.shell.dispose();
  const b = draw(chat().sections, chat().navigation);
  await settle();
  assert.equal(b.q('.oad-shell').getAttribute('data-nav-form'), 'menu', 'a group');
  b.shell.dispose();
  // Before the app opens: a definition with a group whose heading is written as text is already drawn in its form, under its heading.
  const frame = sectionsOf({ surfaces: { visual: { navigation: [{ view: 'activity', label: 'Activity' }, { group: 'Channels', sections: [{ each: { in: 'state.channels' }, view: 'channel', label: '=item.name' }, { view: 'newChannel', label: 'New channel', icon: 'add' }] }, { group: '=state.heading', sections: [{ view: 'x', label: 'X' }] }] } } });
  assert.deepEqual(frame, [{ view: 'activity', label: 'Activity', icon: null }, { view: 'newChannel', label: 'New channel', icon: 'add', group: 'Channels' }, { view: 'x', label: 'X', icon: null, group: null }], 'a heading written as an expression is only known once the app runs');
  const w = newWindow();
  const doc = w.document as unknown as Document;
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const first = createShell(container, { mode: 'light', app: { name: 'Chat' }, sections: frame });
  const el = first.root.element;
  assert.equal(el.querySelector('.oad-shell')?.getAttribute('data-nav-form'), 'menu');
  assert.deepEqual(Array.from(el.querySelectorAll('.oad-shell-group')).map((h) => h.textContent), ['Channels']);
  assert.deepEqual(Array.from(el.querySelectorAll('[data-group] .oad-shell-section')).map((b) => b.getAttribute('data-view')), ['newChannel']);
  first.dispose();
});

test('the narrow form’s control shows the chosen section, opens the navigation as a panel with the focus on the chosen row, and closes on a choice, on Escape and on a press outside, the focus back on the control', async () => {
  const d = draw(chat().sections, chat().navigation);
  await settle();
  const control = d.q<HTMLButtonElement>('.oad-shell-menu');
  const list = d.q('.oad-shell-nav > .oad-shell-sections');
  assert.equal(control.getAttribute('aria-controls'), list.id);
  assert.equal(control.getAttribute('aria-expanded'), 'false');
  assert.equal(control.textContent, `${NAVIGATION_WORDS.sections} Random`, 'the chosen section, as its row names it');
  // Opens: the panel is marked open, the control says so, and the focus is on the chosen row.
  control.click();
  assert.equal(d.q('.oad-shell-nav').hasAttribute('data-open'), true);
  assert.equal(control.getAttribute('aria-expanded'), 'true');
  assert.equal(d.active()?.getAttribute('data-key'), '@1.0[c2]');
  // Escape closes it and the focus goes back to the control.
  press(d, d.active()!, 'Escape');
  assert.equal(d.q('.oad-shell-nav').hasAttribute('data-open'), false);
  assert.equal(control.getAttribute('aria-expanded'), 'false');
  assert.equal(d.active()?.className, 'oad-shell-menu');
  // A choice closes it, and is the presenter's request.
  control.click();
  d.qa('.oad-shell-section').find((b) => b.getAttribute('data-key') === '@1.0[c1]')!.click();
  assert.equal(d.q('.oad-shell-nav').hasAttribute('data-open'), false);
  assert.equal(d.active()?.className, 'oad-shell-menu');
  await settle();
  assert.deepEqual(d.session.requests, [{ kind: 'section', key: '@1.0[c1]' }]);
  // A press outside closes it.
  control.click();
  assert.equal(d.q('.oad-shell-nav').hasAttribute('data-open'), true);
  d.q('.oad-shell-main').dispatchEvent(new d.w.PointerEvent('pointerdown', { bubbles: true, composed: true }) as unknown as Event);
  assert.equal(d.q('.oad-shell-nav').hasAttribute('data-open'), false);
  assert.equal(control.getAttribute('aria-expanded'), 'false');
  // With no section chosen, the control shows the app's name.
  d.session.push(view(node('text', { value: 'Hi' }, { key: '2:/' }), { visit: 2, sections: chat(-1).sections, navigation: chat(-1).navigation }));
  await settle();
  assert.equal(control.textContent, `${NAVIGATION_WORDS.sections} Chat`);
  d.shell.dispose();
});

test('the up and down arrow keys move between sections, Home and End go to the first and the last, and the chosen one is the current page', async () => {
  const d = draw(chat().sections, chat().navigation);
  await settle();
  const rows = d.qa('.oad-shell-section');
  assert.deepEqual(rows.map((b) => b.getAttribute('aria-current')), [null, null, 'page', null, null]);
  rows[0]!.focus();
  press(d, rows[0]!, 'ArrowDown');
  assert.equal(d.active()?.getAttribute('data-key'), rows[1]!.getAttribute('data-key'), 'down, into a group');
  press(d, rows[1]!, 'ArrowUp');
  assert.equal(d.active()?.getAttribute('data-key'), rows[0]!.getAttribute('data-key'));
  press(d, rows[0]!, 'ArrowUp');
  assert.equal(d.active()?.getAttribute('data-key'), rows[0]!.getAttribute('data-key'), 'the first stays the first');
  press(d, rows[0]!, 'End');
  assert.equal(d.active()?.getAttribute('data-key'), rows[4]!.getAttribute('data-key'), 'past the group headings to the last');
  press(d, rows[4]!, 'Home');
  assert.equal(d.active()?.getAttribute('data-key'), rows[0]!.getAttribute('data-key'));
  // Every section stays a native button in the tab order.
  assert.ok(rows.every((b) => b.localName === 'button' && b.getAttribute('tabindex') === null));
  // The rows are drawn again when the navigation changes: the focus stays on the section it was on.
  rows[3]!.focus();
  d.session.push(view(node('text', { value: 'Hi' }, { key: '2:/' }), { visit: 2, sections: chat(1).sections, navigation: chat(1).navigation }));
  await settle();
  assert.equal(d.active()?.getAttribute('data-key'), '@1.0[c3]');
  d.shell.dispose();
});

test('the sidebar folds to a strip and opens again: the control names what it will do and says whether the navigation is open', async () => {
  const d = draw(chat().sections, chat().navigation, { appKey: 'com.example.fold-a' });
  await settle();
  const frame = d.q('.oad-shell');
  const fold = d.q<HTMLButtonElement>('.oad-shell-fold');
  assert.equal(frame.hasAttribute('data-folded'), false, 'open until a person folds it');
  assert.equal(fold.getAttribute('aria-label'), NAVIGATION_WORDS.fold);
  assert.equal(fold.getAttribute('aria-label'), 'Fold the navigation to icons');
  assert.equal(fold.getAttribute('aria-expanded'), 'true');
  assert.equal(fold.getAttribute('aria-controls'), d.q('.oad-shell-nav > .oad-shell-sections').id);
  fold.click();
  assert.equal(frame.hasAttribute('data-folded'), true);
  assert.equal(fold.getAttribute('aria-label'), 'Open the navigation');
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  // Nothing of the sections changes: their names, counts and the chosen one are the same.
  assert.deepEqual(d.qa('.oad-shell-section').map((b) => b.textContent), ['Activity', 'General, 3', 'Random', `${chat().sections[3]!.label}, 120`, 'Aisha, 2']);
  fold.click();
  assert.equal(frame.hasAttribute('data-folded'), false);
  assert.equal(fold.getAttribute('aria-label'), 'Fold the navigation to icons');
  d.shell.dispose();
});

test('folded, a section without an icon shows the first character of its label as written, and a count a mark up to 99, then 99+, while the whole count stays in the name', async () => {
  const sections = [sec('a', 'Activity', { icon: 'notification' }), sec('b', 'éclair', { count: 7 }), sec('c', '  zebra', { count: 99 }), sec('d', '👋🏽 hello', { count: 100 }), sec('e', 'Big', { count: 1500 })];
  const d = draw(sections, { items: [one(0, 1, 2, 3, 4)], leftOut: 0 });
  await settle();
  const rows = d.qa('.oad-shell-section');
  assert.deepEqual(rows.map((b) => b.getAttribute('data-initial')), [null, 'é', 'z', '👋🏽', 'B'], 'its first character, in the case the app wrote it; none for a section with an icon');
  assert.deepEqual(rows.map((b) => b.getAttribute('data-mark')), [null, '7', '99', '99+', '99+']);
  assert.deepEqual(rows.map((b) => b.querySelector('.oad-badge')?.textContent ?? null), [null, '7', '99', '100', '1500'], 'the whole count is in the name');
  // The stylesheet draws the letter and the mark as generated content that assistive technology does not read twice, after a plain form for engines that do not know that one.
  assert.match(BASE_CSS, /\[data-initial\]::before \{ content: attr\(data-initial\); content: attr\(data-initial\) \/ "";/);
  assert.match(BASE_CSS, /\[data-mark\]::after \{ content: attr\(data-mark\); content: attr\(data-mark\) \/ "";/);
  d.shell.dispose();
});

test('the folded sidebar is remembered for the app on this device, the first frame is already folded, and another app is not folded', async () => {
  const w = newWindow();
  const first = draw(chat().sections, chat().navigation, { w, appKey: 'com.example.fold-b' });
  await settle();
  first.q<HTMLButtonElement>('.oad-shell-fold').click();
  first.shell.dispose();
  const keys = Object.keys((w as unknown as { localStorage: Storage }).localStorage);
  assert.deepEqual(keys, ['oad.navigation.folded:com.example.fold-b'], 'only the app’s key, and nothing of its data');
  // The page is loaded again: before the app's surface arrives, the frame is folded.
  const doc = w.document as unknown as Document;
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const again = createShell(container, { mode: 'light', app: { name: 'Chat' }, appKey: 'com.example.fold-b', sections: [{ view: 'activity', label: 'Activity' }] });
  assert.equal(again.root.element.querySelector('.oad-shell')?.hasAttribute('data-folded'), true);
  assert.equal(again.root.element.querySelector('.oad-shell-fold')?.getAttribute('aria-label'), 'Open the navigation');
  // Opened again, nothing is kept.
  (again.root.element.querySelector('.oad-shell-fold') as HTMLButtonElement).click();
  assert.deepEqual(Object.keys((w as unknown as { localStorage: Storage }).localStorage), []);
  again.dispose();
  // Another app in the same page is drawn open.
  const other = draw(chat().sections, chat().navigation, { w, appKey: 'com.example.other' });
  assert.equal(other.q('.oad-shell').hasAttribute('data-folded'), false);
  other.shell.dispose();
  // Without a key, the app's name stands in.
  const named = draw(chat().sections, chat().navigation, { w });
  named.q<HTMLButtonElement>('.oad-shell-fold').click();
  assert.deepEqual(Object.keys((w as unknown as { localStorage: Storage }).localStorage), ['oad.navigation.folded:Chat']);
  named.shell.dispose();
});

test('a page that may not store anything still folds and opens, for the visit', async () => {
  const w = newWindow();
  Object.defineProperty(w, 'localStorage', {
    get() {
      throw new Error('SecurityError: storage is not allowed here');
    },
  });
  const d = draw(chat().sections, chat().navigation, { w, appKey: 'com.example.fold-c' });
  await settle();
  const fold = d.q<HTMLButtonElement>('.oad-shell-fold');
  fold.click();
  assert.equal(d.q('.oad-shell').hasAttribute('data-folded'), true);
  fold.click();
  assert.equal(d.q('.oad-shell').hasAttribute('data-folded'), false);
  d.shell.dispose();
});

test('an app that was never folded is drawn as before: open, with no mark of the fold, the same rows', async () => {
  const sections = [sec('tickets', 'Tickets', { view: 'tickets', icon: 'chat', current: true }), sec('overview', 'Overview', { view: 'overview' })];
  const d = draw(sections, { items: [one(0), one(1)], leftOut: 0 }, { appKey: 'com.example.never' });
  await settle();
  const frame = d.q('.oad-shell');
  assert.equal(frame.getAttribute('data-nav'), 'side');
  assert.equal(frame.getAttribute('data-nav-form'), 'bar');
  assert.equal(frame.hasAttribute('data-folded'), false);
  assert.equal(frame.hasAttribute('data-folding'), false);
  assert.deepEqual(d.qa('.oad-shell-section').map((b) => b.textContent), ['Tickets', 'Overview']);
  assert.deepEqual(d.qa('.oad-shell-sections > li').map((li) => li.children.length), [1, 1], 'a row is a list item with its button, as before');
  d.shell.dispose();
});
