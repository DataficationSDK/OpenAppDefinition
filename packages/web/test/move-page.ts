/**
 * The page the browser tests of moving items draw. A real definition is
 * loaded by the real runtime and drawn by the real shell and painter, as a
 * host draws an app; the moves are joined to the lists it draws from here,
 * after every draw, as a list will join them itself: each list is a place,
 * each of its items is movable to the other lists, and a move runs the
 * app's own action when the test says so. Lists the test names take an item
 * at a position (`reorder`), and a move to one of them runs the action that
 * puts the card at that position.
 */
import { MemoryRegistry } from '@openappdefinition/core';
import { Host } from '@openappdefinition/runtime';
import type { ApprovalRequest, Approver } from '@openappdefinition/runtime';
import { createShellRouter, mountLocalApp, requestKey, webControls } from '../src/index.ts';
import type { LocalApp } from '../src/index.ts';
import { movesOf } from '../src/paint/move.ts';
import type { MovableItem, Moves } from '../src/paint/move.ts';
import coreCatalog from '../../../catalogs/core/core.oadcatalog.json' with { type: 'json' };
import defaultDesign from '../../../catalogs/core/default.oaddesign.json' with { type: 'json' };

export interface PageConfig {
  definition: unknown;
  mode: 'light' | 'dark';
  /** The lists of the board: their keys and labels, the label being the list's own. */
  columns: { id: string; label: string }[];
  /** The state entry that holds the cards, and the fields of a card that name it and its list. */
  cards: string;
  idField: string;
  columnField: string;
  /** The action that moves a card, and the names of its inputs. */
  action: string;
  actionId: string;
  actionTo: string;
  /** Moves an item may not make: from one list to another. */
  forbid?: [string, string][];
  /** `auto`: a move runs the action and answers done. `hold`: the test answers each move itself (`__answer`). */
  answer: 'auto' | 'hold';
  /** The key of a list whose items scroll inside its own box. */
  scrollBox?: string;
  /** The lists that take an item at a position. */
  reorder?: string[];
  /** Cards drawn that cannot move: they are told to the moves only as drawn. */
  fixed?: string[];
  /** The key some cards are named by instead of their id, so that lists may share keys. A key repeated in one list names its first card there. */
  keys?: Record<string, string>;
  /** Items are given no name of their own. */
  unnamed?: boolean;
  /** The action that puts a card at a position, and the name of its input for the position. */
  placeAction?: string;
  placeIndex?: string;
}

interface Call {
  item: string;
  to: string;
  /** The card the item stands for. */
  card: string;
  index: number | undefined;
  resolve(ok: boolean): void;
}

declare global {
  interface Window {
    __start(config: PageConfig): Promise<boolean>;
    __dispose(): boolean;
    __hostDialog(): boolean;
    __closeHostDialog(): boolean;
    __calls: { item: string; to: string; from: string; index?: number; card: string; answered: boolean }[];
    __answer(index: number, how: { ok: boolean; apply: 'before' | 'after' | 'none'; delayMs?: number }): Promise<boolean>;
    __run(action: string, input: Record<string, unknown>): Promise<boolean>;
    __painted(): Promise<boolean>;
    __q(selector: string): Element | null;
    __qa(selector: string): Element[];
    __card(id: string): HTMLElement | null;
    __ids(column: string): string[];
    __list(column: string): HTMLElement | null;
    __box(el: Element | null): { left: number; top: number; right: number; bottom: number; width: number; height: number } | null;
    __active(): Element | null;
    __said(): string;
    __state(): Record<string, unknown>;
    __joins: number;
    __watch(title: string): boolean;
    __watched(): { frames: number; twice: number; longestGone: number; where: string[]; spots: number[] };
  }
}

const approveAll: Approver = {
  async decide(requests: ApprovalRequest[]) {
    const out: Record<string, Record<string, never>> = {};
    for (const r of requests) out[requestKey(r)] = {};
    return out;
  },
};

let local: LocalApp | undefined;
let moves: Moves | undefined;
let config: PageConfig | undefined;
const calls: Call[] = [];
/** The card each key of a list stands for, as last drawn. */
const cardsOf = new Map<string, Map<string, string>>();
window.__calls = [];
window.__joins = 0;

/** The shadow root the shell draws in. */
const shadow = (): ShadowRoot | Document => (document.querySelector('#stage > *')?.shadowRoot as ShadowRoot | null | undefined) ?? document;

const frames = (n: number): Promise<boolean> => new Promise((r) => {
  const step = (left: number): void => {
    if (left <= 0) r(true);
    else requestAnimationFrame(() => step(left - 1));
  };
  step(n);
});

/** The card an item of a list stands for: the key of its slot instance, which the list takes from the card's key. */
function cardOf(li: Element): Record<string, unknown> | undefined {
  const c = config as PageConfig;
  const key = /\/slots\/item\["([^"]+)"\]/.exec(li.firstElementChild?.getAttribute('data-oad-key') ?? '')?.[1];
  const all = (local?.app?.snapshot().state[c.cards] ?? []) as Record<string, unknown>[];
  return all.find((x) => String(x[c.idField]) === key);
}

function join(): void {
  const c = config;
  if (c === undefined || moves === undefined || local?.app === undefined) return;
  window.__joins++;
  const m = moves;
  const seen = new Set<string>();
  for (const list of Array.from(shadow().querySelectorAll<HTMLElement>('.oad-c-list'))) {
    const ul = list.querySelector<HTMLElement>(':scope > .oad-c-list-items');
    const label = ul?.getAttribute('aria-label') ?? list.querySelector('.oad-c-head-title')?.textContent ?? '';
    const column = c.columns.find((x) => x.label === label);
    if (ul === null || column === undefined) continue;
    seen.add(column.id);
    const lis = Array.from(ul.children).filter((li): li is HTMLElement => li.matches('li.oad-c-list-item:not(.oad-move-on-way, .oad-move-lift)'));
    const others = c.columns.filter((x) => x.id !== column.id && !(c.forbid ?? []).some(([from, to]) => from === column.id && to === x.id));
    const named = new Map<string, string>();
    const items: MovableItem[] = lis.flatMap((li, i) => {
      const id = String(cardOf(li)?.[c.idField] ?? `#${i}`);
      if ((c.fixed ?? []).includes(id)) return [];
      const key = c.keys?.[id] ?? id;
      if (!named.has(key)) named.set(key, id);
      return [{ key, element: li, name: c.unnamed === true ? '' : String(cardOf(li)?.['title'] ?? ''), to: others.map((o) => ({ place: o.id, label: o.label })) }];
    });
    cardsOf.set(column.id, named);
    const region = (list.closest('[data-oad-control="org.openappdefinition.core:group"]') as HTMLElement | null) ?? list;
    if (c.scrollBox === column.id) ul.setAttribute('data-test-scroll', '');
    m.place(column.id).set({
      element: list,
      container: ul,
      region,
      items,
      drawn: lis,
      reorder: (c.reorder ?? []).includes(column.id),
      take: (from, item, index?: number) => {
        const to = column.id;
        const card = cardsOf.get(from)?.get(item) ?? item;
        return new Promise<boolean>((resolve) => {
          calls.push({ item, to, card, index, resolve });
          window.__calls.push({ item, to, from, card, ...(index === undefined ? {} : { index }), answered: false });
          if (c.answer === 'auto') void window.__answer(calls.length - 1, { ok: true, apply: 'before' });
        });
      },
    });
  }
  for (const col of c.columns) if (!seen.has(col.id)) m.place(col.id).dispose();
}

window.__painted = () => frames(2);

window.__run = async (action, input) => {
  const r = await local?.app?.invoke(action, input, { surface: 'visual' });
  await frames(2);
  return r?.ok === true;
};

window.__answer = async (index, how) => {
  const call = calls[index];
  const c = config as PageConfig;
  if (call === undefined) return false;
  const apply = (): Promise<boolean> =>
    call.index !== undefined && c.placeAction !== undefined
      ? window.__run(c.placeAction, { [c.actionId]: call.card, [c.actionTo]: call.to, [c.placeIndex ?? 'index']: call.index })
      : window.__run(c.action, { [c.actionId]: call.card, [c.actionTo]: call.to });
  if (how.apply === 'before') await apply();
  call.resolve(how.ok);
  (window.__calls[index] as { answered: boolean }).answered = true;
  if (how.apply === 'after') {
    await new Promise((r) => setTimeout(r, how.delayMs ?? 300));
    await apply();
  }
  await frames(2);
  return true;
};

window.__start = async (cfg) => {
  config = cfg;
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
  const overlays = shadow().querySelector<HTMLElement>('.oad-surface-overlays');
  if (overlays === null) return false;
  moves = movesOf(overlays);
  local.session?.subscribe(() => queueMicrotask(join));
  join();
  const style = document.createElement('style');
  style.textContent = '.oad-c-list-items[data-test-scroll] { max-height: 360px !important; overflow-y: auto !important; margin-bottom: 160px !important; }';
  shadow().querySelector('.oad-root')?.prepend(style);
  await frames(2);
  // The page around the app takes the shell's ground, as a host's page does.
  const ground = shadow().querySelector('.oad-shell') ?? shadow().querySelector('.oad-root');
  if (ground !== null) document.body.style.background = getComputedStyle(ground).backgroundColor;
  return true;
};

/** Opens a dialog of the host's own, as a host does to ask the person something; the app's region is inert while it is open. */
let hostDialog: { dismiss(): void } | undefined;
window.__hostDialog = () => {
  const root = local?.shell.root;
  if (root === undefined) return false;
  hostDialog = root.openDialog({
    dismissValue: false,
    build: (c) => {
      const title = document.createElement('h2');
      title.id = 'test-host-question';
      title.textContent = 'A question of the host';
      const close = document.createElement('button');
      close.type = 'button';
      close.textContent = 'Close';
      close.addEventListener('click', () => c.done(true));
      const content = document.createElement('div');
      content.append(title, close);
      return { content, labelledBy: title.id, initialFocus: close };
    },
  });
  return true;
};
window.__closeHostDialog = () => {
  hostDialog?.dismiss();
  hostDialog = undefined;
  return true;
};

/** Lets go of the moves, as a host does when it stops drawing the app. */
window.__dispose = () => {
  moves?.dispose();
  return true;
};
window.__q = (selector) => shadow().querySelector(selector);
window.__qa = (selector) => Array.from(shadow().querySelectorAll(selector));
window.__list = (column) => {
  const c = config as PageConfig;
  const label = c.columns.find((x) => x.id === column)?.label;
  return (Array.from(shadow().querySelectorAll<HTMLElement>('.oad-c-list')).find((l) => l.querySelector(':scope > .oad-c-list-items')?.getAttribute('aria-label') === label) ?? null);
};
window.__card = (id) => (Array.from(shadow().querySelectorAll<HTMLElement>('li.oad-c-list-item:not(.oad-move-on-way, .oad-move-lift)')).find((li) => String(cardOf(li)?.[(config as PageConfig).idField]) === id) ?? null);
/** The cards a list draws, in their order, without the copies of items on their way. */
window.__ids = (column) =>
  Array.from(window.__list(column)?.querySelectorAll<HTMLElement>(':scope > .oad-c-list-items > li.oad-c-list-item:not(.oad-move-on-way, .oad-move-lift)') ?? []).map((li) => String(cardOf(li)?.[(config as PageConfig).idField] ?? '?'));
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
window.__said = () => shadow().querySelector('.oad-move-live')?.textContent ?? '';
window.__state = () => (local?.app?.snapshot().state ?? {}) as Record<string, unknown>;

/**
 * Watches, frame by frame, how many times an item can be seen: its element
 * where it is drawn, the copy that shows it on its way, and the raised copy.
 * An element hidden from sight (moved away, gliding, fully transparent)
 * does not count. Where it stands in the flow of a list, the top of what is
 * seen there is written down each time it changes (`spots`), so that a jump
 * back inside one list shows.
 */
let watching: { title: string; frames: number; twice: number; gone: number; longestGone: number; where: Set<string>; spots: number[]; on: boolean } | undefined;
window.__watch = (title) => {
  if (watching !== undefined) watching.on = false;
  const w = { title, frames: 0, twice: 0, gone: 0, longestGone: 0, where: new Set<string>(), spots: [] as number[], on: true };
  watching = w;
  const look = (): void => {
    if (!w.on) return;
    const seen = new Set<Element>();
    for (const el of Array.from(shadow().querySelectorAll('li.oad-c-list-item, .oad-move-lift, .oad-move-on-way'))) {
      if (!(el.textContent ?? '').includes(w.title) || el.closest('[data-oad-away]') !== null || el.closest('[data-oad-gliding]') !== null) continue;
      if (Number(getComputedStyle(el).opacity) === 0 || el.getBoundingClientRect().width < 2) continue;
      seen.add(el);
      const top = Math.round(el.getBoundingClientRect().top);
      if (!el.classList.contains('oad-move-lift') && w.spots[w.spots.length - 1] !== top) w.spots.push(top);
      w.where.add(el.classList.contains('oad-move-lift') ? 'raised' : el.classList.contains('oad-move-on-way') ? 'on its way' : (el.closest('.oad-c-list')?.querySelector(':scope > .oad-c-list-items')?.getAttribute('aria-label') ?? '?'));
    }
    w.frames++;
    if (seen.size > 1) w.twice++;
    if (seen.size === 0) {
      w.gone++;
      w.longestGone = Math.max(w.longestGone, w.gone);
    } else w.gone = 0;
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
  return true;
};
window.__watched = () => {
  const w = watching;
  if (w === undefined) return { frames: 0, twice: 0, longestGone: 0, where: [], spots: [] };
  w.on = false;
  return { frames: w.frames, twice: w.twice, longestGone: w.longestGone, where: [...w.where], spots: w.spots };
};
