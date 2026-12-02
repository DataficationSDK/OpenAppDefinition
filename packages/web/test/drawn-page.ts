/**
 * The page the browser tests of drawn controls in either direction open: a
 * real definition loaded by the real runtime and drawn by the real shell and
 * painter, as a host draws an app. Besides the helpers the page of the move
 * tests declares, it sets the direction and language of the app's region,
 * and records every text a canvas context draws with the direction it is
 * drawn in.
 */
import { MemoryRegistry } from '@openappdefinition/core';
import { Host } from '@openappdefinition/runtime';
import type { ApprovalRequest, Approver } from '@openappdefinition/runtime';
import { createShellRouter, mountLocalApp, requestKey, webControls } from '../src/index.ts';
import type { LocalApp } from '../src/index.ts';
import coreCatalog from '../../../catalogs/core/core.oadcatalog.json' with { type: 'json' };
import defaultDesign from '../../../catalogs/core/default.oaddesign.json' with { type: 'json' };

interface DrawnPageConfig {
  definition: unknown;
  mode: 'light' | 'dark';
  section?: string;
  /** What the page waits for before it says it is drawn. */
  ready: string;
}

/** A text a canvas context drew: the text, the direction and alignment it was drawn with, and whether the context was the one of a canvas in the page. */
interface DrawnText {
  text: string;
  direction: string;
  align: string;
  attached: boolean;
}

const approveAll: Approver = {
  async decide(requests: ApprovalRequest[]) {
    const out: Record<string, Record<string, never>> = {};
    for (const r of requests) out[requestKey(r)] = {};
    return out;
  },
};

const drawnTexts: DrawnText[] = [];
const fillText = CanvasRenderingContext2D.prototype.fillText;
CanvasRenderingContext2D.prototype.fillText = function (this: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth?: number): void {
  drawnTexts.push({ text, direction: this.direction, align: this.textAlign, attached: this.canvas.isConnected });
  if (maxWidth === undefined) fillText.call(this, text, x, y);
  else fillText.call(this, text, x, y, maxWidth);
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

const win = window as unknown as Record<string, unknown>;

win['__painted'] = () => frames(2);

win['__start'] = async (cfg: DrawnPageConfig): Promise<boolean> => {
  document.documentElement.setAttribute('data-mode', cfg.mode);
  const reg = new MemoryRegistry();
  reg.tryAdd(coreCatalog);
  reg.tryAdd(defaultDesign);
  const router = createShellRouter();
  const host = new Host({ registry: reg, providers: [], approver: approveAll, controls: webControls });
  const stage = document.getElementById('stage') as HTMLElement;
  const person = { id: 'alice', kind: 'person' as const, name: 'Alice', roles: [], onBehalfOf: null };
  local = await mountLocalApp(stage, { host, router, definition: cfg.definition, load: { principal: person, instance: 'drawn' }, registry: reg, mode: cfg.mode });
  for (let i = 0; i < 100 && local.session === undefined; i++) await frames(1);
  if (cfg.section !== undefined) await local.session?.chooseSection(cfg.section);
  for (let i = 0; i < 200 && shadow().querySelector(cfg.ready) === null; i++) await frames(1);
  await frames(4);
  return shadow().querySelector(cfg.ready) !== null;
};

/** Sets the direction and the language of the app's region, as a host does for an app in that language; null takes them away. */
win['__direction'] = (dir: 'ltr' | 'rtl' | null, lang: string | null): boolean => {
  const app = shadow().querySelector('.oad-app');
  if (app === null) return false;
  if (dir === null) app.removeAttribute('dir');
  else app.setAttribute('dir', dir);
  if (lang === null) app.removeAttribute('lang');
  else app.setAttribute('lang', lang);
  return true;
};

win['__drawnTexts'] = (): DrawnText[] => drawnTexts.splice(0);
win['__q'] = (selector: string) => shadow().querySelector(selector);
win['__qa'] = (selector: string) => Array.from(shadow().querySelectorAll(selector));
win['__box'] = (el: Element | null) => {
  if (el === null) return null;
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
};
win['__active'] = () => {
  let a: Element | null = document.activeElement;
  while (a !== null && a.shadowRoot !== null && a.shadowRoot.activeElement !== null) a = a.shadowRoot.activeElement;
  return a;
};
win['__state'] = () => (local?.app?.snapshot().state ?? {}) as Record<string, unknown>;
