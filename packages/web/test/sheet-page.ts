/**
 * The page the browser tests of the permission sheet draw: a sample loaded
 * by the real runtime with the providers a host gives it, and drawn by the
 * shell, whose sheet is left open for the test to answer. Every request is
 * put to the person, as on a host whose services are real. The test gives
 * the definition, its sample data, the catalogs it uses, the person's
 * languages, the color mode, how dialogs are drawn and how long the approving
 * button ignores a press.
 */
import { MemoryRegistry, check } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { providersFor } from '@openappdefinition/providers';
import { Host } from '@openappdefinition/runtime';
import type { CapabilityProvider, ProviderInstance } from '@openappdefinition/runtime';
import { createShellRouter, mountLocalApp, webControls } from '../src/index.ts';
import coreCatalog from '../../../catalogs/core/core.oadcatalog.json' with { type: 'json' };
import defaultDesign from '../../../catalogs/core/default.oaddesign.json' with { type: 'json' };

interface SheetPageConfig {
  definition: unknown;
  sample?: Record<string, unknown>;
  catalogs?: unknown[];
  languages?: string[];
  mode?: 'light' | 'dark';
  dialogs?: 'modal' | 'contained';
  /** How long the approving button ignores a press after the sheet appears; the shell's own when absent. */
  activationDelayMs?: number;
}

/** The providers as a host whose services are real binds them: nothing is given by use, so every request is asked. */
function asked(providers: readonly CapabilityProvider[]): CapabilityProvider[] {
  return providers.map((p) => ({
    id: p.id,
    ...(p.name === undefined ? {} : { name: p.name }),
    contract: p.contract,
    version: p.version,
    ...(p.pricing === undefined ? {} : { pricing: p.pricing }),
    async connect(config, ctx) {
      const inner = await p.connect(config, ctx);
      const out: ProviderInstance = { call: (operation, input, c) => inner.call(operation, input, c), dispose: () => inner.dispose?.() };
      if (typeof inner.subscribe === 'function') out.subscribe = (event, listener) => inner.subscribe!(event, listener);
      return out;
    },
  }));
}

const shadow = (): ShadowRoot | Document => (document.querySelector('#stage > *')?.shadowRoot as ShadowRoot | null | undefined) ?? document;

const frames = (n: number): Promise<boolean> =>
  new Promise((r) => {
    const step = (left: number): void => {
      if (left <= 0) r(true);
      else requestAnimationFrame(() => step(left - 1));
    };
    step(n);
  });

window.__painted = () => frames(2);

(window as unknown as { __start(cfg: SheetPageConfig): Promise<boolean> }).__start = async (cfg) => {
  const reg = new MemoryRegistry();
  reg.tryAdd(coreCatalog);
  reg.tryAdd(defaultDesign);
  for (const c of cfg.catalogs ?? []) reg.tryAdd(c);
  const checked = check(cfg.definition as Definition, reg);
  if (checked.linked === undefined) return false;
  const router = createShellRouter();
  let n = 0;
  const set = providersFor(checked.linked, { sample: (cfg.sample ?? {}) as never, interactions: router.interactions, newId: () => `id-${++n}` });
  const env = { timezone: 'UTC', locale: 'en-US', languages: cfg.languages ?? ['en-US'] };
  const host = new Host({ registry: reg, providers: asked(set.providers), approver: router.approver, controls: webControls, isHostReference: set.isHostReference, env });
  const stage = document.getElementById('stage') as HTMLElement;
  stage.replaceChildren();
  const person = { id: 'pat', kind: 'person' as const, name: 'Pat', roles: [], onBehalfOf: null };
  // Left waiting: the sheet stays open until the test answers it.
  void mountLocalApp(stage, { host, router, definition: cfg.definition, load: { principal: person, instance: 'sheet', env }, registry: reg, mode: cfg.mode ?? 'light', ...(cfg.dialogs === undefined ? {} : { dialogs: cfg.dialogs }), ...(cfg.activationDelayMs === undefined ? {} : { activationDelayMs: cfg.activationDelayMs }) }).catch(() => undefined);
  for (let i = 0; i < 300 && shadow().querySelector('.oad-sheet-title') === null; i++) await frames(1);
  await frames(4);
  return shadow().querySelector('.oad-sheet-title') !== null;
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
