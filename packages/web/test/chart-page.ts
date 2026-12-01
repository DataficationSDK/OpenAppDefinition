/**
 * The page the browser test of a chart's selection draws: a real definition
 * loaded by the real runtime and drawn by the real shell and painter, as a
 * host draws an app, opened on the section the test names.
 */
import { MemoryRegistry } from '@openappdefinition/core';
import { Host } from '@openappdefinition/runtime';
import type { ApprovalRequest, Approver } from '@openappdefinition/runtime';
import { createShellRouter, mountLocalApp, requestKey, webControls } from '../src/index.ts';
import type { LocalApp } from '../src/index.ts';
import coreCatalog from '../../../catalogs/core/core.oadcatalog.json' with { type: 'json' };
import defaultDesign from '../../../catalogs/core/default.oaddesign.json' with { type: 'json' };

/** What the test opens: a definition, the mode, and the section to show. Every other helper of the page is declared by the page of the move tests, which this one shares. */
interface ChartPageConfig {
  definition: unknown;
  mode: 'light' | 'dark';
  section?: string;
}

const approveAll: Approver = {
  async decide(requests: ApprovalRequest[]) {
    const out: Record<string, Record<string, never>> = {};
    for (const r of requests) out[requestKey(r)] = {};
    return out;
  },
};

let local: LocalApp | undefined;

/** The shadow root the shell draws in. */
const shadow = (): ShadowRoot | Document => (document.querySelector('#stage > *')?.shadowRoot as ShadowRoot | null | undefined) ?? document;

const frames = (n: number): Promise<boolean> => new Promise((r) => {
  const step = (left: number): void => {
    if (left <= 0) r(true);
    else requestAnimationFrame(() => step(left - 1));
  };
  step(n);
});

window.__painted = () => frames(2);

(window as unknown as { __start(cfg: ChartPageConfig): Promise<boolean> }).__start = async (cfg) => {
  document.documentElement.setAttribute('data-mode', cfg.mode);
  const reg = new MemoryRegistry();
  reg.tryAdd(coreCatalog);
  reg.tryAdd(defaultDesign);
  const router = createShellRouter();
  const host = new Host({ registry: reg, providers: [], approver: approveAll, controls: webControls });
  const stage = document.getElementById('stage') as HTMLElement;
  const person = { id: 'alice', kind: 'person' as const, name: 'Alice', roles: [], onBehalfOf: null };
  local = await mountLocalApp(stage, { host, router, definition: cfg.definition, load: { principal: person, instance: 'charts' }, registry: reg, mode: cfg.mode });
  for (let i = 0; i < 100 && local.session === undefined; i++) await frames(1);
  if (cfg.section !== undefined) await local.session?.chooseSection(cfg.section);
  for (let i = 0; i < 200 && shadow().querySelector('.oad-c-chart svg') === null; i++) await frames(1);
  await frames(4);
  // The page around the app takes the shell's ground, as a host's page does.
  const ground = shadow().querySelector('.oad-shell') ?? shadow().querySelector('.oad-root');
  if (ground !== null) document.body.style.background = getComputedStyle(ground).backgroundColor;
  return shadow().querySelector('.oad-c-chart svg') !== null;
};

window.__q = (selector) => shadow().querySelector(selector);
window.__qa = (selector) => Array.from(shadow().querySelectorAll(selector));
window.__box = (el) => {
  if (el === null) return null;
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
};
window.__active = () => {
  let a: Element | null = document.activeElement;
  while (a !== null && a.shadowRoot !== null && a.shadowRoot.activeElement !== null) a = a.shadowRoot.activeElement;
  return a;
};
window.__state = () => (local?.app?.snapshot().state ?? {}) as Record<string, unknown>;
