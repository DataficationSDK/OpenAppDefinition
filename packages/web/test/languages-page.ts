/**
 * The page the browser tests of a person's languages draw, opening the app
 * the way the playground does: a runtime in the page whose host is given
 * the page's own place and the browser's languages (`pagePlace`,
 * `pageLanguages`), and the shell's `mountLocalApp`. Every request is
 * allowed. A configuration may add the definitions of the parts the app
 * includes, draw the frame in dark mode, pass `languageControl`, or open
 * the app in a shell whose host carries no choice of language (`carry`
 * false: `createShell` without `onLanguage`, the session made here).
 */
import { MemoryRegistry, check } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { providersFor } from '@openappdefinition/providers';
import { Host } from '@openappdefinition/runtime';
import type { ApprovalRequest, Approver } from '@openappdefinition/runtime';
import { createSession } from '@openappdefinition/view';
import { createShell, createShellRouter, mountLocalApp, pageLanguages, pagePlace, requestKey, webControls } from '../src/index.ts';
import type { LocalApp, Shell } from '../src/index.ts';
import coreCatalog from '../../../catalogs/core/core.oadcatalog.json' with { type: 'json' };
import defaultDesign from '../../../catalogs/core/default.oaddesign.json' with { type: 'json' };

const approveAll: Approver = {
  async decide(requests: ApprovalRequest[]) {
    const out: Record<string, Record<string, never>> = {};
    for (const r of requests) out[requestKey(r)] = {};
    return out;
  },
};

let local: LocalApp | undefined;
let shell: Shell | undefined;

const shadow = (): ShadowRoot | Document => (document.querySelector('#stage > *')?.shadowRoot as ShadowRoot | null | undefined) ?? document;

const frames = (n: number): Promise<boolean> =>
  new Promise((r) => {
    const step = (left: number): void => {
      if (left <= 0) r(true);
      else requestAnimationFrame(() => step(left - 1));
    };
    step(n);
  });

interface Config {
  definition: unknown;
  parts?: unknown[];
  mode?: 'light' | 'dark';
  languageControl?: boolean;
  carry?: boolean;
}

(window as unknown as { __start(cfg: Config): Promise<boolean> }).__start = async (cfg) => {
  const reg = new MemoryRegistry();
  reg.tryAdd(coreCatalog);
  reg.tryAdd(defaultDesign);
  for (const part of cfg.parts ?? []) reg.tryAdd(part);
  const checked = check(cfg.definition as Definition, reg);
  if (checked.linked === undefined) return false;
  const router = createShellRouter();
  const set = providersFor(checked.linked, { interactions: router.interactions });
  // As the playground's engine: the place read once, and the browser's languages.
  const place = pagePlace();
  const env = { timezone: place.timeZone, locale: place.locale, languages: pageLanguages() };
  const host = new Host({ registry: reg, providers: set.providers, approver: approveAll, controls: webControls, isHostReference: set.isHostReference, env });
  const stage = document.getElementById('stage') as HTMLElement;
  stage.replaceChildren();
  const person = { id: 'pat', kind: 'person' as const, name: 'Pat', roles: [], onBehalfOf: null };
  const mode = cfg.mode ?? 'light';
  if (cfg.carry === false) {
    shell = createShell(stage, { mode, appKey: 'com.example.languages', paint: { locale: place.locale, timeZone: place.timeZone } });
    const loaded = await host.load(cfg.definition, { principal: person, instance: 'trips' });
    if (!loaded.ok) return false;
    await loaded.app.open('visual');
    shell.connect(createSession(loaded.app));
  } else {
    local = await mountLocalApp(stage, { host, router, definition: cfg.definition, load: { principal: person, instance: 'trips' }, files: set.files, registry: reg, mode, paint: { locale: place.locale, timeZone: place.timeZone }, ...(cfg.languageControl === undefined ? {} : { languageControl: cfg.languageControl }) });
    shell = local.shell;
  }
  // Drawn once its first view shows a figure: the stat of the first view, or the slider of the view of figures.
  const READY = '.oad-c-stat-value, .oad-c-range-value';
  for (let i = 0; i < 200 && shadow().querySelector(READY) === null; i++) await frames(1);
  await frames(4);
  return shadow().querySelector(READY) !== null;
};

(window as unknown as { __seen(): Record<string, unknown> }).__seen = () => {
  const s = shadow();
  const app = s.querySelector('.oad-app');
  const texts = Array.from(s.querySelectorAll('.oad-c-text')).map((e) => (e.textContent ?? '').trim());
  return {
    lang: app?.getAttribute('lang') ?? null,
    dir: app?.getAttribute('dir') ?? null,
    bar: (s.querySelector('.oad-shell-name')?.textContent ?? '').trim(),
    stat: (s.querySelector('.oad-c-stat-value')?.textContent ?? '').trim(),
    welcome: texts[0] ?? '',
    figure: texts[2] ?? '',
    only: texts[4] ?? '',
    said: texts[5] ?? '',
    identity: shell?.identity.name ?? '',
  };
};

/** The figures the painter writes itself, the language controls, and the regions of the parts. */
(window as unknown as { __figures(): Record<string, unknown> }).__figures = () => {
  const s = shadow();
  const text = (el: Element | null | undefined): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
  const layer = shell?.root.layer;
  const input = s.querySelector<HTMLInputElement>('.oad-c-input-box > input');
  // The root of a part's view: the outermost element whose key is of the part (`…|<part>/…`).
  const part = (name: string): (string | null)[] | null => {
    const mark = `[data-oad-key*="|${name}/"]`;
    const el = Array.from(s.querySelectorAll(mark)).find((e) => e.parentElement?.closest(mark) === null);
    return el === undefined ? null : [el.getAttribute('lang'), el.getAttribute('dir'), getComputedStyle(el).direction];
  };
  return {
    ticks: Array.from(s.querySelectorAll('.oad-c-chart-tick')).map(text),
    chartTable: Array.from(s.querySelectorAll('.oad-c-chart-data td, .oad-c-chart-data th')).map(text),
    slider: text(s.querySelector('.oad-c-range-value')),
    progress: text(s.querySelector('.oad-c-progress-amount')),
    input: input?.value ?? null,
    before: text(input?.previousElementSibling),
    after: text(input?.nextElementSibling),
    locale: local?.session?.current().locale ?? null,
    greeter: part('g'),
    plain: part('p'),
    languageButton: s.querySelector('.oad-shell-language') !== null,
    row: layer?.querySelector('.oad-info-language') !== null && layer?.querySelector('.oad-info-language') !== undefined,
  };
};

/** The middle of the first element `selector` finds that is shown, through the shadow root, in the page's coordinates. */
(window as unknown as { __box(selector: string): { x: number; y: number } | null }).__box = (selector) => {
  const scopes: (ShadowRoot | Document | Element)[] = [shadow(), ...(shell?.root.layer === undefined ? [] : [shell.root.layer])];
  for (const scope of scopes) {
    const el = Array.from(scope.querySelectorAll(selector)).find((e) => e.getClientRects().length > 0);
    if (el === undefined) continue;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }
  return null;
};

/** How the Language button and App info are drawn in the bar: their boxes and looks, the word and icon of the first, and the tip. */
(window as unknown as { __controls(): Record<string, unknown> }).__controls = () => {
  const s = shadow();
  const rect = (el: Element | null | undefined): { x: number; y: number; w: number; h: number } | null => {
    if (el === null || el === undefined) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const look = (el: Element | null): Record<string, unknown> | null => {
    if (el === null) return null;
    const c = getComputedStyle(el);
    return {
      box: rect(el),
      border: `${c.borderTopWidth} ${c.borderTopStyle} ${c.borderTopColor} ${c.borderBottomWidth} ${c.borderLeftWidth} ${c.borderRightWidth}`,
      radius: c.borderTopLeftRadius,
      background: c.backgroundColor,
      color: c.color,
      weight: c.fontWeight,
      size: c.fontSize,
      outline: `${c.outlineStyle} ${c.outlineWidth} ${c.outlineColor} ${c.outlineOffset}`,
    };
  };
  const language = s.querySelector('.oad-shell-nav > .oad-shell-language');
  const info = s.querySelector('.oad-shell-nav > .oad-shell-info');
  const word = language?.querySelector('.oad-shell-language-word') ?? null;
  const wordBox = rect(word);
  const icon = language?.querySelector('svg') ?? null;
  const tip = s.querySelector('.oad-shell-tip') as HTMLElement | null;
  return {
    language: look(language ?? null),
    info: look(info),
    word: wordBox,
    wordSeen: wordBox !== null && wordBox.w > 1 && wordBox.h > 1,
    wordColor: word === null ? null : getComputedStyle(word).color,
    icon: rect(icon),
    iconStroke: icon === null ? null : getComputedStyle(icon).stroke,
    list: rect(language?.querySelector('select')),
    tip: tip === null || tip.hidden ? null : (tip.textContent ?? ''),
    dir: language === null || language === undefined ? null : getComputedStyle(language).direction,
  };
};

/** Whether the element that has the keyboard focus is one `selector` finds. */
(window as unknown as { __focused(selector: string): boolean }).__focused = (selector) => {
  let a: Element | null = document.activeElement;
  while (a !== null && a.shadowRoot !== null && a.shadowRoot.activeElement !== null) a = a.shadowRoot.activeElement;
  return a !== null && a.matches(selector);
};

/** The host's own call, for a host that draws the choice of language itself. */
(window as unknown as { __setLanguage(tag: string | null): void }).__setLanguage = (tag) => shell?.setLanguage(tag);

/** The font family each place is drawn in, as the browser computed it (quotes left out): the app's text outside any part, its title, a stat's figure, the bar, a section's label, the parts, and App info. */
(window as unknown as { __families(): Record<string, string | null> }).__families = () => {
  const s = shadow();
  const family = (el: Element | null | undefined): string | null => (el === null || el === undefined ? null : getComputedStyle(el).fontFamily.replace(/"/g, ''));
  const part = (name: string): Element | undefined => {
    const mark = `[data-oad-key*="|${name}/"]`;
    return Array.from(s.querySelectorAll(mark)).find((e) => e.parentElement?.closest(mark) === null);
  };
  const greeter = part('g');
  return {
    text: family(Array.from(s.querySelectorAll('.oad-c-text')).find((e) => e.closest('[data-oad-region]') === null)),
    title: family(s.querySelector('.oad-surface-title')),
    figure: family(s.querySelector('.oad-c-stat-value')),
    name: family(s.querySelector('.oad-shell-name')),
    section: family(s.querySelector('.oad-shell-section')),
    greeter: family(greeter?.querySelector('.oad-c-text') ?? greeter),
    plain: family(part('p')),
    info: family(shell?.root.layer.querySelector('.oad-info-panel')),
  };
};
