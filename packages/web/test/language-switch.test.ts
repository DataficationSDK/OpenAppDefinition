/**
 * The control a person chooses an app's language with: a `Language` button
 * in the bar, just before App info, and a `Language` row in App info, each the
 * browser's own list (`Match my device`, then the app's languages by their
 * own names). Shown only for an app that carries more than one language, in
 * a shell whose host carries the choice (`onLanguage`) and draws no choice
 * of its own (`languageControl`). A choice calls `Shell.setLanguage`.
 *
 * Also the painter's side of a part shown in another language than the app
 * around it: the element of the part's root carries its language and
 * direction.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { check } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { providersFor } from '@openappdefinition/providers';
import { Host, ManualClock, MemoryStorage, SeededRandom } from '@openappdefinition/runtime';
import type { ApprovalRequest, Approver } from '@openappdefinition/runtime';
import type { ResolvedSurface } from '@openappdefinition/view';
import { createShell, createShellRouter, mountLocalApp, requestKey, webControls } from '../src/index.ts';
import type { LocalApp, Shell, ShellOptions } from '../src/index.ts';
import { ScriptedSession, node, paint, settle, view } from './paint-helpers.ts';
import { alice, registry, select } from './helpers.ts';
import { LANGUAGES_STRINGS, languagesApp } from './languages-fixture.ts';

const windows: Window[] = [];
after(async () => {
  for (const w of windows) await w.happyDOM.close();
});

const THREE = { language: 'en', direction: 'ltr' as const, locale: 'en-US', languages: ['en', 'ar', 'ja'] };

function surface(extra: Partial<ResolvedSurface> = {}): ResolvedSurface {
  return view(node('text', { value: 'Hello' }, { key: 'hello', pointer: '/hello' }), extra);
}

interface Framed {
  w: Window;
  shell: Shell;
  session: ScriptedSession;
  told: (string | null)[];
  shadow: ShadowRoot;
}

function framed(first: ResolvedSurface, options: ShellOptions = {}, carry = true): Framed {
  const w = new Window({ url: 'http://localhost/', width: 1280, height: 900 });
  windows.push(w);
  const container = w.document.createElement('div') as unknown as Element;
  w.document.body.appendChild(container as never);
  const told: (string | null)[] = [];
  const shell = createShell(container, { mode: 'light', app: { name: 'Trips' }, appKey: 'com.example.trips', ...(carry ? { onLanguage: (l: string | null) => told.push(l) } : {}), ...options });
  const session = new ScriptedSession(first);
  shell.connect(session);
  return { w, shell, session, told, shadow: shell.root.shadow as ShadowRoot };
}

const globeOf = (shadow: ShadowRoot): HTMLElement | null => shadow.querySelector('.oad-shell-nav > .oad-shell-language');
const listOf = (shadow: ShadowRoot): HTMLSelectElement => shadow.querySelector('.oad-shell-language-list') as HTMLSelectElement;
const optionsOf = (s: HTMLSelectElement): string[][] => Array.from(s.options).map((o) => [o.value, o.textContent ?? '', o.getAttribute('lang') ?? '', o.getAttribute('dir') ?? '']);

async function infoRow(f: Framed): Promise<HTMLElement | null> {
  f.shell.openInfo();
  await settle();
  const what = f.shell.root.layer.querySelector('.oad-info-panel[data-part="what"]');
  assert.ok(what !== null, 'App info is open at its first part');
  return what.querySelector<HTMLElement>('.oad-info-language');
}

test('an app with three languages: a Language button in the bar just before App info, named Language once, listing Match my device and each language by its own name in its own language and direction', () => {
  const f = framed(surface(THREE));
  const globe = globeOf(f.shadow);
  assert.ok(globe !== null, 'the button is in the bar');
  assert.ok(globe.querySelector(':scope > svg[data-icon="globe"]') !== null, 'drawn with the globe of the icon set');
  assert.equal(globe.nextElementSibling?.classList.contains('oad-shell-info'), true, 'just before App info, in reading order too');
  // The globe, then the host's word, made as App info's word is; the list over them is the control and carries the name.
  const word = globe.querySelector(':scope > .oad-shell-language-word');
  assert.ok(word !== null, 'the word is in the button');
  assert.equal(word.textContent, 'Language');
  assert.deepEqual([word.getAttribute('lang'), word.getAttribute('dir')], ['en', 'ltr'], 'the host’s own words');
  assert.equal(word.getAttribute('aria-hidden'), 'true', 'the seen word is not read aloud: the name is said once, by the list');
  assert.deepEqual(Array.from(globe.children).map((c) => c.tagName.toLowerCase()), ['svg', 'span', 'select'], 'the list lies over the icon and the word');
  assert.equal(globe.querySelector('svg')?.getAttribute('aria-hidden'), 'true');
  const list = listOf(f.shadow);
  assert.equal(list.tagName, 'SELECT', 'the browser’s own list');
  assert.equal(list.getAttribute('aria-label'), 'Language');
  assert.deepEqual([list.getAttribute('lang'), list.getAttribute('dir')], ['en', 'ltr'], 'the host’s own words');
  assert.deepEqual(optionsOf(list), [
    ['', 'Match my device', '', ''],
    ['en', 'English', 'en', 'ltr'],
    ['ar', 'العربية', 'ar', 'rtl'],
    ['ja', '日本語', 'ja', 'ltr'],
  ]);
  assert.equal(list.value, '', 'no choice kept: Match my device');
  f.shell.dispose();
});

test('a choice in the bar calls setLanguage: kept on the device, handed to the host, and shown as the choice in force; Match my device clears it', () => {
  const f = framed(surface(THREE));
  const list = listOf(f.shadow);
  select(f.w, list, 'ar');
  assert.deepEqual(f.told, ['ar']);
  assert.equal(f.shell.keptLanguage(), 'ar');
  // The session turns the app; the surface that follows says so, and the list still shows the choice.
  f.session.push(surface({ ...THREE, language: 'ar', direction: 'rtl', locale: 'ar' }));
  assert.equal(listOf(f.shadow).value, 'ar');
  select(f.w, list, '');
  assert.deepEqual(f.told, ['ar', null]);
  assert.equal(f.shell.keptLanguage(), null);
  assert.equal(list.value, '');
  f.shell.dispose();
});

test('a kept choice that is not one of the app’s languages shows Match my device', () => {
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  (w as unknown as { localStorage: Storage }).localStorage.setItem('oad.language:com.example.trips', 'fr');
  const container = w.document.createElement('div') as unknown as Element;
  w.document.body.appendChild(container as never);
  const shell = createShell(container, { mode: 'light', appKey: 'com.example.trips', onLanguage: () => undefined });
  shell.connect(new ScriptedSession(surface(THREE)));
  assert.equal(listOf(shell.root.shadow as ShadowRoot).value, '');
  shell.dispose();
});

test('the Language button comes with a surface that carries languages and goes with one that does not, and nothing else in the bar changes', () => {
  const f = framed(surface({ language: null, direction: 'ltr' }));
  const nav = f.shadow.querySelector('.oad-shell-nav') as HTMLElement;
  const without = Array.from(nav.children).map((c) => c.className);
  assert.equal(globeOf(f.shadow), null);
  assert.equal(nav.hasAttribute('data-language'), false);
  f.session.push(surface(THREE));
  assert.ok(globeOf(f.shadow) !== null);
  assert.equal(nav.hasAttribute('data-language'), true);
  assert.deepEqual(Array.from(nav.children).filter((c) => !c.classList.contains('oad-shell-language')).map((c) => c.className), without);
  f.session.push(surface({ language: 'en', direction: 'ltr', locale: 'en-US' }));
  assert.equal(globeOf(f.shadow), null, 'one language: no choice');
  assert.equal(nav.hasAttribute('data-language'), false);
  assert.deepEqual(Array.from(nav.children).map((c) => c.className), without);
  f.shell.dispose();
});

test('no control without a host that carries the choice, nor with languageControl false; setLanguage still keeps and gives the choice there', async () => {
  const none = framed(surface(THREE), {}, false);
  assert.equal(globeOf(none.shadow), null, 'without onLanguage');
  assert.equal(await infoRow(none), null);
  none.shell.dispose();
  const own = framed(surface(THREE), { languageControl: false });
  assert.equal(globeOf(own.shadow), null, 'with languageControl false');
  assert.equal(own.shadow.querySelector('.oad-shell-language'), null);
  assert.equal(await infoRow(own), null);
  own.shell.setLanguage('ja');
  assert.deepEqual(own.told, ['ja']);
  assert.equal(own.shell.keptLanguage(), 'ja');
  own.shell.dispose();
});

test('App info: the Language row after the summary of the first part, the list as a labelled field, and while it follows the device a quiet line that says which language that gives', async () => {
  const f = framed(surface({ ...THREE, language: 'ja', locale: 'ja-JP' }));
  const row = await infoRow(f);
  assert.ok(row !== null, 'the row is drawn');
  const panel = row.parentElement as HTMLElement;
  assert.equal(panel.firstElementChild?.classList.contains('oad-info-summary'), true);
  assert.equal(row.previousElementSibling?.classList.contains('oad-info-summary'), true, 'right after the summary');
  assert.deepEqual([row.getAttribute('lang'), row.getAttribute('dir')], ['en', 'ltr']);
  const field = row.querySelector('select') as HTMLSelectElement;
  const label = row.querySelector('label') as HTMLLabelElement;
  assert.equal(label.textContent, 'Language');
  assert.equal(label.getAttribute('for'), field.id);
  assert.deepEqual(optionsOf(field).map((o) => o[1]), ['Match my device', 'English', 'العربية', '日本語']);
  assert.equal(field.value, '');
  const now = row.querySelector('[data-language-now]') as HTMLElement;
  assert.equal(now.hidden, false);
  assert.equal(now.textContent, 'Follows this device: 日本語 now.');
  assert.equal(now.querySelector('span')?.getAttribute('lang'), 'ja');
  // A choice in App info: the panel stays open and shows it; the bar's list follows.
  select(f.w, field, 'ar');
  assert.deepEqual(f.told, ['ar']);
  f.session.push(surface({ ...THREE, language: 'ar', direction: 'rtl', locale: 'ar' }));
  assert.ok(f.shell.root.layer.querySelector('.oad-info-language') === row, 'the panel stays open');
  assert.equal(field.value, 'ar');
  assert.equal(now.hidden, true, 'no quiet line under a language chosen');
  assert.equal(listOf(f.shadow).value, 'ar');
  // The host names the app in the language now shown: the open panel's own sentence says the new name.
  const sub = f.shell.root.layer.querySelector('.oad-info-sub') as HTMLElement;
  assert.equal(sub.textContent, '“Trips” runs on this computer. Shown by this computer, not by the app.');
  f.shell.setIdentity({ name: 'رحلات' });
  assert.equal(sub.textContent, '“رحلات” runs on this computer. Shown by this computer, not by the app.');
  // Back to the device: the line says what that gives now.
  select(f.w, field, '');
  f.session.push(surface({ ...THREE, language: 'ja', locale: 'ja-JP' }));
  assert.equal(now.hidden, false);
  assert.equal(now.textContent, 'Follows this device: 日本語 now.');
  f.shell.dispose();
});

test('App info of an app with one language or none has no Language row', async () => {
  for (const s of [surface({ language: 'en', direction: 'ltr', locale: 'en-US' }), surface({ language: null, direction: 'ltr' })]) {
    const f = framed(s);
    assert.equal(await infoRow(f), null);
    assert.equal(globeOf(f.shadow), null);
    f.shell.dispose();
  }
});

test('an app drawn as a card: no Language button on its face and the line under it as before; the choice is in App info', async () => {
  const card = surface({ ...THREE, form: 'card' } as Partial<ResolvedSurface>);
  const f = framed(card);
  const foot = f.shadow.querySelector('.oad-shell-foot') as HTMLElement;
  assert.equal(foot.hidden, false);
  assert.deepEqual(Array.from(foot.children).map((c) => c.className), ['oad-shell-foot-app', 'oad-shell-info oad-hosted']);
  const nav = f.shadow.querySelector('.oad-shell-nav') as HTMLElement;
  assert.equal(nav.hidden, true, 'the bar, and the Language button in it, are not drawn');
  const row = await infoRow(f);
  assert.ok(row !== null, 'the row in App info');
  f.shell.dispose();
});

test('in the bar the Language button stands before App info in every place App info takes, and with no App info at the end of the bar', () => {
  const f = framed(surface(THREE), { appInfo: false });
  const nav = f.shadow.querySelector('.oad-shell-nav') as HTMLElement;
  const globe = globeOf(f.shadow)!;
  assert.ok(globe !== null);
  assert.equal(nav.querySelector('.oad-shell-info'), null);
  assert.equal(globe.nextElementSibling?.classList.contains('oad-shell-tip'), true);
  f.shell.dispose();
  // Card and back: App info returns to the bar just after the Language button.
  const g = framed(surface(THREE));
  g.session.push(surface({ ...THREE, form: 'card' } as Partial<ResolvedSurface>));
  g.session.push(surface(THREE));
  const again = globeOf(g.shadow)!;
  assert.equal(again.nextElementSibling?.classList.contains('oad-shell-info'), true);
  g.shell.dispose();
});

const approveAll: Approver = {
  async decide(requests: ApprovalRequest[]) {
    const out: Record<string, Record<string, never>> = {};
    for (const r of requests) out[requestKey(r)] = {};
    return out;
  },
};

async function local(definition: unknown, languages: string[]): Promise<{ w: Window; local: LocalApp }> {
  const w = new Window({ url: 'http://localhost/', width: 1280, height: 900 });
  windows.push(w);
  const doc = w.document as unknown as Document;
  const reg = registry();
  const checked = check(definition as Definition, reg);
  assert.ok(checked.linked !== undefined);
  const router = createShellRouter();
  const clock = new ManualClock('2026-12-02T09:00:00Z');
  const set = providersFor(checked.linked!, { clock, interactions: router.interactions });
  const host = new Host({ registry: reg, providers: set.providers, approver: approveAll, clock, random: new SeededRandom(3), storage: new MemoryStorage(), controls: webControls, isHostReference: set.isHostReference, env: { timezone: 'UTC', locale: languages[0]!, languages } });
  const container = doc.createElement('div');
  doc.body.append(container);
  const opened = await mountLocalApp(container, { host, router, definition, load: { principal: alice, instance: 'trips' }, files: set.files, registry: reg, activationDelayMs: 0, mode: 'light', paint: { locale: languages[0]!, timeZone: 'UTC' } });
  await opened.session?.settled();
  await settle();
  return { w, local: opened };
}

test('a page that runs the app itself: the Language button chooses Arabic and the app turns in place, and the choice is kept', async () => {
  const { w, local: opened } = await local(languagesApp(), ['ja-JP']);
  const shadow = opened.shell.root.shadow as ShadowRoot;
  const list = listOf(shadow);
  assert.deepEqual(optionsOf(list).map((o) => o[1]), ['Match my device', 'English', 'العربية', '日本語']);
  select(w, list, 'ar');
  for (let i = 0; i < 50 && opened.shell.root.app.getAttribute('dir') !== 'rtl'; i++) await settle(1);
  assert.deepEqual([opened.shell.root.app.getAttribute('lang'), opened.shell.root.app.getAttribute('dir')], ['ar', 'rtl']);
  assert.equal(opened.shell.identity.name, LANGUAGES_STRINGS.ar.appName);
  assert.equal(listOf(shadow).value, 'ar');
  assert.equal((w as unknown as { localStorage: Storage }).localStorage.getItem('oad.language:com.example.languages'), 'ar');
  opened.shell.dispose();
  await opened.app?.dispose();
});

test('an app without localization in a page that runs it: no Language button and no row', async () => {
  const { local: opened } = await local(languagesApp(false), ['ja-JP']);
  const shadow = opened.shell.root.shadow as ShadowRoot;
  assert.equal(shadow.querySelector('.oad-shell-language'), null);
  opened.shell.openInfo();
  await settle();
  assert.equal(opened.shell.root.layer.querySelector('.oad-info-language'), null);
  opened.shell.dispose();
  await opened.app?.dispose();
});

test('the painter marks the root of a part shown in another language with its language and direction, an empty language for a part that declares none, and takes the marks away when the part no longer differs', async () => {
  const tree = (regions: boolean) =>
    view(
      node('stack', {}, {
        key: 'root',
        children: [
          node('text', { value: 'مرحبًا' }, { key: 'own' }),
          node('stack', {}, { key: 'greeter', ...(regions ? { region: { language: 'ja', direction: 'ltr' as const } } : {}), children: [node('text', { value: 'こんにちは' }, { key: 'hi' })] }),
          node('stack', {}, { key: 'plain', ...(regions ? { region: { language: null, direction: 'ltr' as const } } : {}), children: [node('text', { value: 'Hi' }, { key: 'plainHi' })] }),
        ],
      }),
      { language: 'ar', direction: 'rtl', locale: 'ar' },
    );
  const p = paint(tree(true));
  await settle();
  assert.deepEqual([p.root.app.getAttribute('lang'), p.root.app.getAttribute('dir')], ['ar', 'rtl'], 'the app’s own region');
  const greeter = p.el('greeter');
  assert.deepEqual([greeter.getAttribute('lang'), greeter.getAttribute('dir')], ['ja', 'ltr']);
  const plain = p.el('plain');
  assert.deepEqual([plain.getAttribute('lang'), plain.getAttribute('dir')], ['', 'ltr'], 'a part without a language does not take the app’s');
  const own = p.el('own');
  assert.deepEqual([own.getAttribute('lang'), own.getAttribute('dir'), own.hasAttribute('data-oad-region')], [null, null, false], 'a node without region is drawn as before');
  p.session.push(tree(false));
  await settle();
  assert.deepEqual([greeter.getAttribute('lang'), greeter.getAttribute('dir'), greeter.hasAttribute('data-oad-region')], [null, null, false]);
  assert.deepEqual([plain.getAttribute('lang'), plain.getAttribute('dir')], [null, null]);
  await p.close();
});

test('a region whose language is not a tag gets an empty language, and one without a direction is not drawn as a region', async () => {
  const p = paint(
    view(node('stack', {}, { key: 'root', children: [
      node('stack', {}, { key: 'odd', region: { language: '"><b>' as string, direction: 'rtl' } }),
      node('stack', {}, { key: 'nodir', region: { language: 'ja', direction: 'up' as unknown as 'ltr' } }),
    ] }), { language: 'en', direction: 'ltr', locale: 'en-US' }),
  );
  await settle();
  assert.deepEqual([p.el('odd').getAttribute('lang'), p.el('odd').getAttribute('dir')], ['', 'rtl']);
  assert.deepEqual([p.el('nodir').getAttribute('lang'), p.el('nodir').getAttribute('dir')], [null, null]);
  await p.close();
});
