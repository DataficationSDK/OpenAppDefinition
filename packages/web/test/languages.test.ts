/**
 * An app in the person's language in a page that runs its runtime itself
 * (`mountLocalApp`, the playground's way): the session is given the
 * person's languages, the frame takes the app's name and direction from the
 * app handle before the first view, the painter writes its figures in the
 * locale the surface says, the person's choice of language is kept on the
 * device and turns the app in place (`Shell.setLanguage`), and the
 * permission sheet marks each of the app's texts with the language it is
 * written in. An app without `localization` is drawn as before.
 */
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { check } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { providersFor } from '@openappdefinition/providers';
import { Host, ManualClock, MemoryStorage, SeededRandom } from '@openappdefinition/runtime';
import type { ApprovalContext, ApprovalRequest, Approver } from '@openappdefinition/runtime';
import type { ResolvedSurface, ViewNode } from '@openappdefinition/view';
import { createShell, createShellRouter, mountLocalApp, pageLanguages, requestKey, webControls } from '../src/index.ts';
import type { LocalApp } from '../src/index.ts';
import { settle } from './paint-helpers.ts';
import { alice, registry } from './helpers.ts';
import { FIGURE, LANGUAGES_STRINGS, languagesApp } from './languages-fixture.ts';

const EN = LANGUAGES_STRINGS.en;
const AR = LANGUAGES_STRINGS.ar;
const JA = LANGUAGES_STRINGS.ja;

const windows: Window[] = [];
after(async () => {
  for (const w of windows) await w.happyDOM.close();
});

function nodes(surface: ResolvedSurface): ViewNode[] {
  const out: ViewNode[] = [];
  const visit = (n: ViewNode): void => {
    out.push(n);
    for (const c of n.children) visit(c);
  };
  for (const v of surface.views) if (v.root !== null) visit(v.root);
  return out;
}

function text(local: LocalApp, id: string): string {
  return String(nodes(local.session!.current()).find((n) => n.id === id)?.props['value'] ?? '');
}

/** Allows every request, and keeps what it was asked. */
function allowing(asked: { requests: ApprovalRequest[]; ctx: ApprovalContext }[]): Approver {
  return {
    async decide(requests, ctx) {
      asked.push({ requests, ctx });
      const out: Record<string, Record<string, never>> = {};
      for (const r of requests) out[requestKey(r)] = {};
      return out;
    },
  };
}

interface Opened {
  w: Window;
  local: LocalApp;
  shadow: ShadowRoot;
  asked: { requests: ApprovalRequest[]; ctx: ApprovalContext }[];
}

async function open(definition: unknown, languages: string[] | undefined, w?: Window, approver?: (router: ReturnType<typeof createShellRouter>) => Approver): Promise<Opened> {
  const win = w ?? new Window({ url: 'http://localhost/', width: 1280, height: 900 });
  if (w === undefined) windows.push(win);
  const doc = win.document as unknown as Document;
  const reg = registry();
  const checked = check(definition as Definition, reg);
  assert.ok(checked.linked !== undefined, JSON.stringify(checked.diagnostics.filter((d) => d.severity === 'error')));
  const router = createShellRouter();
  const clock = new ManualClock('2026-12-02T09:00:00Z');
  const set = providersFor(checked.linked!, { clock, interactions: router.interactions });
  const asked: Opened['asked'] = [];
  const host = new Host({ registry: reg, providers: set.providers, approver: approver === undefined ? allowing(asked) : approver(router), clock, random: new SeededRandom(3), storage: new MemoryStorage(), controls: webControls, isHostReference: set.isHostReference, env: { timezone: 'UTC', locale: languages?.[0] ?? 'en-US', ...(languages === undefined ? {} : { languages }) } });
  const container = doc.createElement('div');
  doc.body.append(container);
  const local = await mountLocalApp(container, { host, router, definition, load: { principal: alice, instance: 'trips' }, files: set.files, registry: reg, activationDelayMs: 0, mode: 'light', paint: { locale: languages?.[0] ?? 'en-US', timeZone: 'UTC' } });
  await local.session?.settled();
  await settle();
  return { w: win, local, shadow: local.shell.root.shadow as ShadowRoot, asked };
}

test('a person who reads Arabic: the app in Arabic, right to left, named in Arabic, and the painter’s figures as the app’s own', async () => {
  const { local, shadow, asked } = await open(languagesApp(), ['ar-EG', 'en']);
  const region = local.shell.root.app;
  assert.deepEqual([region.getAttribute('lang'), region.getAttribute('dir')], ['ar', 'rtl']);
  assert.equal(local.shell.identity.name, AR.appName);
  assert.equal(shadow.querySelector('.oad-shell-name')?.textContent, AR.appName, 'the bar');
  assert.equal(text(local, 'welcome'), `مرحبًا بعودتك يا \u2068Ana\u2069`);
  assert.equal(text(local, 'only'), EN.onlyEnglish, 'the key only English has');
  const figure = new Intl.NumberFormat('ar-EG').format(FIGURE);
  assert.equal(text(local, 'figure'), figure, 'the app’s own expression');
  const stat = shadow.querySelector('.oad-c-stat-value')?.textContent ?? '';
  assert.equal(stat, figure, 'the painter writes the stat as the app writes the figure beside it');
  // The sheet as the app opened: the name and the reason in Arabic, with the language each is written in.
  assert.equal(asked.length, 1);
  assert.deepEqual([asked[0]!.ctx.meta?.name, asked[0]!.ctx.meta?.nameLanguage], [AR.appName, 'ar']);
  assert.deepEqual([asked[0]!.requests[0]!.reason, asked[0]!.requests[0]!.language], [AR.reason, 'ar']);
  local.shell.dispose();
  await local.app?.dispose();
});

test('a person who reads German gets English, the default, left to right, with the figures of en-DE', async () => {
  const { local, shadow } = await open(languagesApp(), ['de-DE', 'de']);
  const region = local.shell.root.app;
  assert.deepEqual([region.getAttribute('lang'), region.getAttribute('dir')], ['en', 'ltr']);
  assert.equal(local.shell.identity.name, EN.appName);
  assert.equal(shadow.querySelector('.oad-c-stat-value')?.textContent, new Intl.NumberFormat('en-DE').format(FIGURE));
  assert.equal(text(local, 'figure'), new Intl.NumberFormat('en-DE').format(FIGURE));
  local.shell.dispose();
  await local.app?.dispose();
});

test('the person’s choice turns the app in place, is kept on the device under the app’s id, and opens the app in it the next time; null follows the person again', async () => {
  const first = await open(languagesApp(), ['ja-JP']);
  const { local, w } = first;
  assert.equal(text(local, 'nights'), '3泊');
  const before = (local.app!.snapshot().state as Record<string, unknown>)['nights'];
  local.shell.setLanguage('ar');
  for (let i = 0; i < 50 && local.shell.root.app.getAttribute('dir') !== 'rtl'; i++) await settle(1);
  assert.deepEqual([local.shell.root.app.getAttribute('lang'), local.shell.root.app.getAttribute('dir')], ['ar', 'rtl'], 'the direction turns');
  assert.equal(local.shell.identity.name, AR.appName, 'the name follows');
  assert.match(text(local, 'welcome'), /^مرحبًا/);
  assert.equal((local.app!.snapshot().state as Record<string, unknown>)['nights'], before, 'the app keeps its state');
  const store = (w as unknown as { localStorage: Storage }).localStorage;
  assert.equal(store.getItem('oad.language:com.example.languages'), 'ar');
  assert.equal(local.shell.keptLanguage(), 'ar');
  local.shell.dispose();
  await local.app?.dispose();
  // The next time on this device it opens in the language chosen.
  const again = await open(languagesApp(), ['ja-JP'], w);
  assert.equal(again.local.shell.root.app.getAttribute('lang'), 'ar');
  assert.equal(again.local.shell.identity.name, AR.appName);
  again.local.shell.setLanguage(null);
  for (let i = 0; i < 50 && again.local.shell.root.app.getAttribute('lang') !== 'ja'; i++) await settle(1);
  assert.equal(again.local.shell.root.app.getAttribute('lang'), 'ja');
  assert.equal(again.local.shell.identity.name, JA.appName);
  assert.equal(store.getItem('oad.language:com.example.languages'), null);
  // A value that is not a tag is not kept.
  again.local.shell.setLanguage('<b>' as string);
  assert.equal(store.getItem('oad.language:com.example.languages'), null);
  again.local.shell.dispose();
  await again.local.app?.dispose();
});

test('the sheet marks the app’s name and its reason each with the language it is written in: an Arabic session whose reason exists only in English', async () => {
  const strings = structuredClone(LANGUAGES_STRINGS) as Record<string, Record<string, unknown>>;
  delete strings['ar']!['reason'];
  const definition = { ...languagesApp(), localization: { default: 'en', strings } };
  let opened: Promise<Opened> | undefined;
  const w = new Window({ url: 'http://localhost/', width: 1280, height: 900 });
  windows.push(w);
  opened = open(definition, ['ar-EG'], w, (router) => router.approver);
  const shadowOf = (): ShadowRoot | null => (w.document.querySelector('body > div > *')?.shadowRoot ?? null) as ShadowRoot | null;
  for (let i = 0; i < 200 && shadowOf()?.querySelector('.oad-sheet-title') == null; i++) await settle(1);
  const shadow = shadowOf()!;
  const name = shadow.querySelector('.oad-sheet-title bdi')!;
  assert.deepEqual([name.textContent, name.getAttribute('lang'), name.getAttribute('dir')], [AR.appName, 'ar', 'rtl']);
  const reason = shadow.querySelector('.oad-claim-text bdi')!;
  assert.deepEqual([reason.textContent, reason.getAttribute('lang'), reason.getAttribute('dir')], [EN.reason, 'en', 'ltr']);
  // The sheet itself is the host's: English, left to right.
  const layer = shadow.querySelector('.oad-layer')!;
  assert.equal(layer.getAttribute('dir'), null);
  void opened;
});

test('an app without localization is drawn as before: no language or direction set, the name as written, nothing kept', async () => {
  const { local, w } = await open(languagesApp(false), ['ar-EG']);
  const region = local.shell.root.app;
  assert.deepEqual([region.getAttribute('lang'), region.getAttribute('dir')], [null, null]);
  assert.equal(local.shell.identity.name, EN.appName);
  assert.equal(local.session!.current().locale, undefined);
  assert.deepEqual(Object.keys((w as unknown as { localStorage: Storage }).localStorage), []);
  local.shell.dispose();
  await local.app?.dispose();
});

test('a shell keeps a choice under the app’s key only when the person makes one, and hands it to its host', () => {
  const w = new Window({ url: 'http://localhost/' });
  windows.push(w);
  const container = w.document.createElement('div') as unknown as Element;
  w.document.body.appendChild(container as never);
  const told: (string | null)[] = [];
  const shell = createShell(container, { mode: 'light', app: { name: 'Trips' }, appKey: 'com.example.trips', onLanguage: (l) => told.push(l) });
  const store = (w as unknown as { localStorage: Storage }).localStorage;
  assert.equal(shell.keptLanguage(), null);
  assert.equal(store.length, 0);
  shell.setLanguage('ar');
  shell.setLanguage(null);
  assert.deepEqual(told, ['ar', null]);
  assert.equal(store.length, 0);
  shell.dispose();
});

test('the person’s languages as the browser gives them: canonical, in order, without repeats or tags it cannot read, at most eight', () => {
  const nav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const set = (value: unknown): void => {
    Object.defineProperty(globalThis, 'navigator', { value, configurable: true });
  };
  try {
    set({ languages: ['ar-eg', 'ar', 'AR', 'not a tag', 'en-US', 'fr', 'de', 'it', 'es', 'pt', 'ja', 'zh'], language: 'ar-EG' });
    assert.deepEqual(pageLanguages(), ['ar-EG', 'ar', 'en-US', 'fr', 'de', 'it', 'es', 'pt']);
    set({ language: 'de-DE' });
    assert.deepEqual(pageLanguages(), ['de-DE']);
    set(undefined);
    assert.deepEqual(pageLanguages(), []);
  } finally {
    if (nav === undefined) delete (globalThis as { navigator?: unknown }).navigator;
    else Object.defineProperty(globalThis, 'navigator', nav);
  }
});
