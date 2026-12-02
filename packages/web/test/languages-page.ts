/**
 * The page the browser tests of a person's languages draw, opening the app
 * the way the playground does: a runtime in the page whose host is given
 * the page's own place and the browser's languages (`pagePlace`,
 * `pageLanguages`), and the shell's `mountLocalApp`. Every request is
 * allowed.
 */
import { MemoryRegistry, check } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { providersFor } from '@openappdefinition/providers';
import { Host } from '@openappdefinition/runtime';
import type { ApprovalRequest, Approver } from '@openappdefinition/runtime';
import { createShellRouter, mountLocalApp, pageLanguages, pagePlace, requestKey, webControls } from '../src/index.ts';
import type { LocalApp } from '../src/index.ts';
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

const shadow = (): ShadowRoot | Document => (document.querySelector('#stage > *')?.shadowRoot as ShadowRoot | null | undefined) ?? document;

const frames = (n: number): Promise<boolean> =>
  new Promise((r) => {
    const step = (left: number): void => {
      if (left <= 0) r(true);
      else requestAnimationFrame(() => step(left - 1));
    };
    step(n);
  });

(window as unknown as { __start(cfg: { definition: unknown }): Promise<boolean> }).__start = async (cfg) => {
  const reg = new MemoryRegistry();
  reg.tryAdd(coreCatalog);
  reg.tryAdd(defaultDesign);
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
  local = await mountLocalApp(stage, { host, router, definition: cfg.definition, load: { principal: person, instance: 'trips' }, files: set.files, registry: reg, mode: 'light', paint: { locale: place.locale, timeZone: place.timeZone } });
  for (let i = 0; i < 200 && shadow().querySelector('.oad-c-stat-value') === null; i++) await frames(1);
  await frames(4);
  return shadow().querySelector('.oad-c-stat-value') !== null;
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
    identity: local?.shell.identity.name ?? '',
  };
};
