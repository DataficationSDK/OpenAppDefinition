/**
 * The page the right-to-left browser tests draw: a real definition loaded by
 * the real runtime and drawn by the real shell and painter, in the language
 * the definition declares. With `ask`, the person's sheet is drawn and left
 * open; without it every request is allowed.
 */
import { MemoryRegistry } from '@openappdefinition/core';
import { Host } from '@openappdefinition/runtime';
import type { ApprovalRequest, Approver } from '@openappdefinition/runtime';
import { createShellRouter, mountLocalApp, requestKey, webControls } from '../src/index.ts';
import type { LocalApp } from '../src/index.ts';
import { createFormats } from '../src/paint/format.ts';
import coreCatalog from '../../../catalogs/core/core.oadcatalog.json' with { type: 'json' };
import defaultDesign from '../../../catalogs/core/default.oaddesign.json' with { type: 'json' };

interface RtlPageConfig {
  definition: unknown;
  ask?: boolean;
}

const approveAll: Approver = {
  async decide(requests: ApprovalRequest[]) {
    const out: Record<string, Record<string, never>> = {};
    for (const r of requests) out[requestKey(r)] = {};
    return out;
  },
};

let local: LocalApp | undefined;

const shadow = (): ShadowRoot | Document => (document.querySelector('#stage > *')?.shadowRoot as ShadowRoot | null | undefined) ?? document;

const frames = (n: number): Promise<boolean> => new Promise((r) => {
  const step = (left: number): void => {
    if (left <= 0) r(true);
    else requestAnimationFrame(() => step(left - 1));
  };
  step(n);
});

window.__painted = () => frames(2);

(window as unknown as { __start(cfg: RtlPageConfig): Promise<boolean> }).__start = async (cfg) => {
  const reg = new MemoryRegistry();
  reg.tryAdd(coreCatalog);
  reg.tryAdd(defaultDesign);
  const router = createShellRouter();
  // A store whose answers the person decides, so the app asks for it when it opens.
  const store = { id: 'test.ledger', name: 'Ledger store', contract: 'org.openappdefinition.core:records', version: '0.2.0', async connect() { return { call: async () => ({ items: [] }), dispose() {} }; } };
  const host = new Host({ registry: reg, providers: cfg.ask === true ? [store as never] : [], approver: cfg.ask === true ? router.approver : approveAll, controls: webControls });
  const stage = document.getElementById('stage') as HTMLElement;
  stage.replaceChildren();
  const person = { id: 'alice', kind: 'person' as const, name: 'Alice', roles: [], onBehalfOf: null };
  const loading = mountLocalApp(stage, { host, router, definition: cfg.definition, load: { principal: person, instance: 'rtl' }, registry: reg, mode: 'light' });
  if (cfg.ask === true) {
    for (let i = 0; i < 300 && shadow().querySelector('.oad-sheet-title') === null; i++) await frames(1);
    await frames(4);
    return shadow().querySelector('.oad-sheet-title') !== null;
  }
  local = await loading;
  for (let i = 0; i < 200 && shadow().querySelector('.oad-c-table') === null; i++) await frames(1);
  await frames(4);
  return shadow().querySelector('.oad-c-table') !== null;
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
// A figure as the painter writes it in the locale the session's surface says (the locale of the app's own formats).
(window as unknown as { __figure(value: number, format: string, currency?: string): string }).__figure = (value, format, currency) =>
  createFormats({ locale: local?.session?.current().locale }).number(value, format as never, currency);
(window as unknown as { __locale(): string | undefined }).__locale = () => local?.session?.current().locale;
