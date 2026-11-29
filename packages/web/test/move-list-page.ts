/**
 * The page the browser tests of lists that move items draw: a real
 * definition loaded by the real runtime and drawn by the real shell and
 * painter, with nothing joined from outside. The lists take part in moving
 * on their own, from what the presenter says of them. The page can hold the
 * app's answer to a move until the test lets it through, to look at an item
 * on its way.
 */
import { MemoryRegistry } from '@openappdefinition/core';
import { Host } from '@openappdefinition/runtime';
import type { ApprovalRequest, Approver } from '@openappdefinition/runtime';
import { createShellRouter, mountLocalApp, requestKey, webControls } from '../src/index.ts';
import type { LocalApp } from '../src/index.ts';
import coreCatalog from '../../../catalogs/core/core.oadcatalog.json' with { type: 'json' };
import defaultDesign from '../../../catalogs/core/default.oaddesign.json' with { type: 'json' };

export interface ListPageConfig {
  definition: unknown;
  mode: 'light' | 'dark';
}

interface Sent {
  key: string;
  payload: unknown;
}

/** What the page offers the test, on its window. */
interface ListWindow {
  __start(cfg: ListPageConfig): Promise<boolean>;
  __painted(): Promise<boolean>;
  __run(action: string, input: Record<string, unknown>): Promise<boolean>;
  __state(): Record<string, unknown>;
  __q(selector: string): Element | null;
  __qa(selector: string): Element[];
  __list(label: string): HTMLElement | null;
  __listKey(label: string): string | null;
  __card(title: string): HTMLElement | null;
  __titles(label: string): string[];
  __box(el: Element | null): { left: number; top: number; right: number; bottom: number; width: number; height: number } | null;
  __active(): Element | null;
  __said(): string;
  __message(): string;
  __sent: Sent[];
  __hold(on: boolean): boolean;
  __release(): Promise<boolean>;
  __watch(title: string): boolean;
  __watched(): { frames: number; twice: number; longestGone: number; seq: string[] };
  __heights: number[];
  __order: string[];
}

const win = window as unknown as ListWindow;

const approveAll: Approver = {
  async decide(requests: ApprovalRequest[]) {
    const out: Record<string, Record<string, never>> = {};
    for (const r of requests) out[requestKey(r)] = {};
    return out;
  },
};

let local: LocalApp | undefined;
let holding = false;
const held: (() => void)[] = [];
win.__sent = [];

const shadow = (): ShadowRoot | Document => (document.querySelector('#stage > *')?.shadowRoot as ShadowRoot | null | undefined) ?? document;

const frames = (n: number): Promise<boolean> =>
  new Promise((r) => {
    const step = (left: number): void => {
      if (left <= 0) r(true);
      else requestAnimationFrame(() => step(left - 1));
    };
    step(n);
  });

/** The label a list's items are read under, which is the list's own label. */
const labelOf = (list: Element | null): string => list?.querySelector(':scope > .oad-c-list-items')?.getAttribute('aria-label') ?? '?';

win.__start = async (cfg) => {
  document.documentElement.setAttribute('data-mode', cfg.mode);
  const reg = new MemoryRegistry();
  reg.tryAdd(coreCatalog);
  reg.tryAdd(defaultDesign);
  const router = createShellRouter();
  const host = new Host({ registry: reg, providers: [], approver: approveAll, controls: webControls });
  const stage = document.getElementById('stage') as HTMLElement;
  const person = { id: 'alice', kind: 'person' as const, name: 'Alice', roles: [], onBehalfOf: null };
  local = await mountLocalApp(stage, { host, router, definition: cfg.definition, load: { principal: person, instance: 'board' }, registry: reg, mode: cfg.mode });
  for (let i = 0; i < 100 && shadow().querySelector('.oad-c-list') === null; i++) await frames(1);
  const session = local.session as unknown as { event(key: string, name: string, payload?: unknown): Promise<unknown> } | undefined;
  if (session === undefined) return false;
  // Every move that reaches the session is written down, and held while the test asks for it.
  const event = session.event.bind(session);
  const answered = (p: Promise<unknown>): Promise<unknown> =>
    p.then((r) => {
      win.__order.push('answer');
      return r;
    });
  session.event = (key, name, payload) => {
    if (name !== 'move') return event(key, name, payload);
    win.__sent.push({ key, payload });
    win.__order.push('sent');
    if (!holding) return answered(event(key, name, payload));
    return new Promise((resolve) => held.push(() => resolve(answered(event(key, name, payload)))));
  };
  // What reaches the page first after a move: the session's answer, or the tree it publishes.
  win.__order = [];
  (session as unknown as { subscribe(l: () => void): () => void }).subscribe(() => {
    if (win.__order.length > 0) win.__order.push('tree');
  });
  // The height of the page's content, after every frame, to see that nothing jumps.
  win.__heights = [];
  const sample = (): void => {
    const main = shadow().querySelector('.oad-surface-main');
    if (main !== null) win.__heights.push(Math.round(main.getBoundingClientRect().height));
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
  await frames(2);
  const ground = shadow().querySelector('.oad-shell') ?? shadow().querySelector('.oad-root');
  if (ground !== null) document.body.style.background = getComputedStyle(ground).backgroundColor;
  return true;
};

win.__painted = () => frames(2);
win.__run = async (action, input) => {
  const r = await local?.app?.invoke(action, input, { surface: 'visual' });
  await frames(2);
  return r?.ok === true;
};
win.__state = () => (local?.app?.snapshot().state ?? {}) as Record<string, unknown>;
win.__q = (selector) => shadow().querySelector(selector);
win.__qa = (selector) => Array.from(shadow().querySelectorAll(selector));
win.__list = (label) => Array.from(shadow().querySelectorAll<HTMLElement>('.oad-c-list')).find((l) => labelOf(l) === label) ?? null;
win.__listKey = (label) => win.__list(label)?.closest('[data-oad-key]')?.getAttribute('data-oad-key') ?? null;
win.__card = (title) =>
  Array.from(shadow().querySelectorAll<HTMLElement>('li.oad-c-list-item:not(.oad-move-on-way)')).find((li) => li.querySelector('.oad-c-text')?.textContent === title && !li.hasAttribute('data-oad-away')) ?? null;
win.__titles = (label) =>
  Array.from(win.__list(label)?.querySelectorAll<HTMLElement>(':scope > .oad-c-list-items > li.oad-c-list-item:not(.oad-move-on-way):not([data-oad-away])') ?? []).map((li) => li.querySelector('.oad-c-text')?.textContent ?? '');
win.__box = (el) => {
  if (el === null) return null;
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
};
win.__active = () => {
  let a: Element | null = document.activeElement;
  while (a !== null && a.shadowRoot !== null && a.shadowRoot.activeElement !== null) a = a.shadowRoot.activeElement;
  return a;
};
win.__said = () => shadow().querySelector('.oad-move-live')?.textContent ?? '';
win.__message = () => shadow().querySelector('.oad-surface-messages')?.textContent ?? '';
win.__hold = (on) => {
  holding = on;
  return true;
};
win.__release = async () => {
  for (const go of held.splice(0)) go();
  await frames(3);
  return true;
};

/** Watches, frame by frame, where an item can be seen: in which lists, raised, or on its way. */
let watching: { title: string; frames: number; twice: number; gone: number; longestGone: number; seq: string[]; on: boolean } | undefined;
win.__watch = (title) => {
  if (watching !== undefined) watching.on = false;
  const w = { title, frames: 0, twice: 0, gone: 0, longestGone: 0, seq: [] as string[], on: true };
  watching = w;
  const look = (): void => {
    if (!w.on) return;
    const where: string[] = [];
    for (const el of Array.from(shadow().querySelectorAll('li.oad-c-list-item, .oad-move-lift, .oad-move-on-way'))) {
      // The item left dimmed where it was lifted from is the place it holds, not the item seen again.
      if (!(el.textContent ?? '').includes(w.title) || el.closest('[data-oad-away], [data-oad-gliding], [data-oad-lifted]') !== null) continue;
      if (Number(getComputedStyle(el).opacity) === 0 || el.getBoundingClientRect().width < 2) continue;
      where.push(el.classList.contains('oad-move-lift') ? 'raised' : el.classList.contains('oad-move-on-way') ? 'on its way' : labelOf(el.closest('.oad-c-list')));
    }
    w.frames++;
    if (where.length > 1) w.twice++;
    if (where.length === 0) {
      w.gone++;
      w.longestGone = Math.max(w.longestGone, w.gone);
    } else w.gone = 0;
    const now = where.sort().join('+') || 'nowhere';
    if (w.seq[w.seq.length - 1] !== now) w.seq.push(now);
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
  return true;
};
win.__watched = () => {
  const w = watching;
  if (w === undefined) return { frames: 0, twice: 0, longestGone: 0, seq: [] };
  w.on = false;
  return { frames: w.frames, twice: w.twice, longestGone: w.longestGone, seq: w.seq };
};
