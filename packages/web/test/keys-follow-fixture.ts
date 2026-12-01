/**
 * Apps and a page for the tests of the keyboard following a game from one
 * canvas to the next: a page that loads an app on a runtime of its own
 * and draws it with the real shell and painter, in the page itself or in a
 * frame of it beside a text field of the page around it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pkg, repo } from './helpers.ts';

const CORE = { id: 'org.openappdefinition.core', version: '^0.2.0' };
const KEYS = ['ArrowLeft', 'ArrowRight', 'a', 'b'];
const text = (value: string, when?: string) => ({ control: 'core:text', props: { value }, ...(when === undefined ? {} : { when }) });
/** A step that writes down what a canvas heard: `one:ArrowRight:down`, with `:repeat` for a repeat of a key held down. */
const hear = (who: string) => ({ set: 'state.heard', to: `=state.heard + ['${who}:' + event.key + ':' + event.phase + (event.repeat ? ':repeat' : '')]` });
const pressOf = (key: string) => `event.key == '${key}' && event.phase == 'down' && !event.repeat`;

/** A canvas that takes the arrow keys, `a` and `b`, shown while `when` holds, that writes down every key it hears and then runs `then`. */
function board(id: string, when: string | undefined, then: unknown[] = []): Record<string, unknown> {
  return {
    control: 'core:canvas',
    id,
    ...(when === undefined ? {} : { when }),
    props: { label: `Board ${id}`, aspect: 3, keys: [...KEYS], scene: "=[{kind: 'rect', x: 0.4, y: 0.25, width: 0.2, height: 0.5, fill: 'accent'}]" },
    on: { key: [hear(id), ...then] },
  };
}

export interface FollowOptions {
  /** Where the first canvas's press of ArrowRight leads: `two` (a canvas that takes keys), `card` (text and a button, then `two` when the app's `go` runs), `still` (a canvas that takes no keys), `button` (a button that leads to `two` when pressed). */
  next: 'two' | 'card' | 'still' | 'button';
  /** The switch is made by a rule every 50 ms, four ticks after the press, instead of by the press itself. */
  timer?: boolean;
  /** The mode the app starts in. Default `one`. */
  start?: 'one' | 'button';
  /** With `next: 'card'`, the card gives way to `two` by a rule after this many ticks of 50 ms. Default never. */
  cardTicks?: number;
}

/**
 * One view: lines of what was heard, the canvas `one`, and in its place, by
 * `when` on `state.mode`, what comes after it. ArrowRight on `one` leads on;
 * `b` on `one` opens the app's dialog `pause`, which a dismiss closes.
 */
export function follow(o: FollowOptions): Record<string, unknown> {
  const lead = o.timer === true ? [{ set: 'state.armed', to: true }] : [{ set: 'state.mode', to: '=state.next' }];
  return {
    oad: '0.2',
    id: 'com.example.follow',
    version: '1.0.0',
    meta: { name: 'Follow', description: 'Two screens of a game, one after the other.', icon: 'play' },
    uses: { catalogs: { core: CORE } },
    state: {
      mode: { type: 'string', initial: o.start ?? 'one' },
      next: { type: 'string', initial: o.next },
      heard: { type: 'string[]', initial: [] },
      armed: { type: 'boolean', initial: false },
      ticks: { type: 'integer', initial: 0 },
      pressed: { type: 'integer', initial: 0 },
      paused: { type: 'boolean', initial: false },
      cardFor: { type: 'integer', initial: o.cardTicks ?? 0 },
      cardTicks: { type: 'integer', initial: 0 },
    },
    actions: {
      go: { description: 'Shows the second screen in place of what is shown.', steps: [{ set: 'state.mode', to: 'two' }] },
      back: { description: 'Shows the first screen again.', steps: [{ set: 'state.mode', to: 'one' }] },
    },
    rules: {
      later: {
        description: 'Leads on four ticks after the press that armed it.',
        when: { every: 'PT0.05S', foreground: true },
        if: 'state.armed',
        do: [{ set: 'state.ticks', to: '=state.ticks + 1' }, { if: 'state.ticks >= 4', then: [{ set: 'state.armed', to: false }, { set: 'state.mode', to: '=state.next' }] }],
      },
      card: {
        description: 'Leaves the card for the second screen after its ticks.',
        when: { every: 'PT0.05S', foreground: true },
        if: "state.mode == 'card' && state.cardFor > 0",
        do: [{ set: 'state.cardTicks', to: '=state.cardTicks + 1' }, { if: 'state.cardTicks >= state.cardFor', then: [{ set: 'state.mode', to: 'two' }] }],
      },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Follow',
            body: {
              control: 'core:stack',
              props: { gap: 'small' },
              children: [
                text("='Mode: ' + state.mode + '.'"),
                text("='Heard: ' + join(state.heard, ' ') + '.'"),
                board('one', "state.mode == 'one'", [{ if: pressOf('ArrowRight'), then: lead }, { if: pressOf('b'), then: [{ set: 'state.paused', to: true }] }]),
                {
                  control: 'core:dialog',
                  id: 'pause',
                  props: { title: 'Paused' },
                  bind: { open: 'state.paused' },
                  on: { dismiss: [{ set: 'state.paused', to: false }] },
                  children: [text('The game waits.')],
                },
                {
                  control: 'core:stack',
                  when: "state.mode == 'card'",
                  children: [text('Between the screens.'), { control: 'core:button', props: { label: 'Ready' }, on: { press: [{ set: 'state.pressed', to: '=state.pressed + 1' }] } }],
                },
                { control: 'core:button', when: "state.mode == 'button'", props: { label: 'Leave' }, on: { press: [{ set: 'state.mode', to: 'two' }] } },
                board('two', "state.mode == 'two'"),
                {
                  control: 'core:canvas',
                  id: 'still',
                  when: "state.mode == 'still'",
                  props: { label: 'Picture', aspect: 3, scene: "=[{kind: 'rect', x: 0.1, y: 0.1, width: 0.2, height: 0.2, fill: 'accent'}]" },
                },
              ],
            },
          },
        },
      },
    },
  };
}

/**
 * A title screen that includes its first stage as a part: the title's canvas
 * and, in its place, the part's view whose body is the stage's canvas. A
 * press of ArrowRight on the title arms a rule that changes the mode four
 * ticks of 50 ms later. The stage writes down what it hears in its own state.
 */
export function titleAndStage(): Record<string, unknown>[] {
  const stage = {
    oad: '0.2',
    id: 'com.example.stage',
    version: '1.0.0',
    meta: { name: 'Stage', description: 'The first stage of a game.', icon: 'play' },
    uses: { catalogs: { core: CORE } },
    state: { heard: { type: 'string[]', initial: [] } },
    exports: { views: ['play'] },
    surfaces: {
      visual: {
        start: 'play',
        views: {
          play: {
            title: 'Stage',
            body: { control: 'core:stack', children: [text("='Stage heard: ' + join(state.heard, ' ') + '.'"), board('stage', undefined)] },
          },
        },
      },
    },
  };
  const title = {
    oad: '0.2',
    id: 'com.example.title',
    version: '1.0.0',
    meta: { name: 'Title', description: 'A title screen that leads to its first stage.', icon: 'play' },
    uses: { catalogs: { core: CORE }, definitions: { stageApp: { id: 'com.example.stage', version: '^1.0.0' } } },
    parts: { stage1: { definition: 'stageApp' } },
    state: {
      mode: { type: 'string', initial: 'title' },
      heard: { type: 'string[]', initial: [] },
      armed: { type: 'boolean', initial: false },
      ticks: { type: 'integer', initial: 0 },
    },
    rules: {
      later: {
        description: 'Starts the stage four ticks after the press that armed it.',
        when: { every: 'PT0.05S', foreground: true },
        if: 'state.armed',
        do: [{ set: 'state.ticks', to: '=state.ticks + 1' }, { if: 'state.ticks >= 4', then: [{ set: 'state.armed', to: false }, { set: 'state.mode', to: 'stage1' }] }],
      },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: 'Title',
            body: {
              control: 'core:stack',
              children: [
                text("='Mode: ' + state.mode + '.'"),
                text("='Heard: ' + join(state.heard, ' ') + '.'"),
                board('title', "state.mode == 'title'", [{ if: pressOf('ArrowRight'), then: [{ set: 'state.armed', to: true }] }]),
                { part: 'stage1', view: 'play', when: "state.mode == 'stage1'" },
              ],
            },
          },
        },
      },
    },
  };
  return [title, stage];
}

/**
 * Three views: `arena1` with a canvas whose ArrowRight opens `arena2` (a
 * canvas that takes keys) on top and whose ArrowLeft opens `plain` (text
 * only) on top.
 */
export function arenas(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.arenas',
    version: '1.0.0',
    meta: { name: 'Arenas', description: 'Two arenas of a game, each a view.', icon: 'play' },
    uses: { catalogs: { core: CORE } },
    state: { heard: { type: 'string[]', initial: [] } },
    surfaces: {
      visual: {
        start: 'arena1',
        views: {
          arena1: {
            title: 'First arena',
            body: {
              control: 'core:stack',
              children: [
                text("='Heard: ' + join(state.heard, ' ') + '.'"),
                board('a1', undefined, [
                  { if: pressOf('ArrowRight'), then: [{ navigate: 'arena2' }] },
                  { if: pressOf('ArrowLeft'), then: [{ navigate: 'plain' }] },
                ]),
              ],
            },
          },
          arena2: { title: 'Second arena', body: { control: 'core:stack', children: [text("='Heard: ' + join(state.heard, ' ') + '.'"), board('a2', undefined)] } },
          plain: { title: 'Plain', body: text('Nothing to play here.') },
        },
      },
    },
  };
}

/**
 * Two views and a slow service: Go asks the service and then opens `other`;
 * the service answers only when the page's `__answer()` is called. Back in
 * `other` goes back to `home`.
 */
export function slowGo(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.slowgo',
    version: '1.0.0',
    meta: { name: 'Slow go', description: 'Opens a view once a slow service answers.', icon: 'play' },
    uses: { catalogs: { core: CORE } },
    capabilities: { web: { contract: 'core:http', description: 'A slow service.', config: { origin: 'https://slow.example.com' } } },
    grants: { readIt: { capability: 'web', scopes: ['http.read'], reason: 'Read the answer.' } },
    actions: { ask: { description: 'Asks the slow service.', steps: [{ call: 'web.get', with: { path: '/answer' }, onError: [] }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: { title: 'Home', body: { control: 'core:stack', children: [text('Heard: home.'), { control: 'core:button', props: { label: 'Go' }, on: { press: [{ run: 'ask' }, { navigate: 'other' }] } }] } },
          other: { title: 'Other', body: { control: 'core:stack', children: [text('Heard: other.'), { control: 'core:button', props: { label: 'Back' }, on: { press: [{ navigate: 'back' }] } }] } },
        },
      },
    },
  };
}

/** The core catalogs, for the page's registry. */
export function coreCatalogs(): unknown[] {
  return ['core.oadcatalog.json', 'default.oaddesign.json'].map((f) => JSON.parse(readFileSync(join(repo, 'catalogs/core', f), 'utf8')) as unknown);
}

/**
 * The page's script: `__open(definitions, where)` loads the first definition
 * (the others are the definitions it includes) on a runtime in the page and
 * draws it with the shell, in the page (`page`) or in the frame (`frame`);
 * `__invoke(action)` runs an action of the app as its own rules would; `__answer()` lets the slow web service answer what it was asked;
 * `__active()` names where the focus is, through frames and shadow roots, and `__appActive()` what the app's own document holds as focused, which a document keeps while the focus is in the page around its frame;
 * `__center(what)` is where to press on a canvas (`board:<id>`, its label ending in the id), the shell's App info button (`info`), a button
 * (`button:<label>`), the app's text (`text`) or the page's field (`field`);
 * `__line(word)` is the line the app shows that starts with that word; `__dialog()` names an open dialog, or is empty; `__messages()` is the messages the painter shows above the view.
 */
export function pageEntry(): string {
  const src = (p: string) => JSON.stringify(join(repo, p));
  return `
import { mountLocalApp } from ${JSON.stringify(join(pkg, 'src/index.ts'))};
import { Host } from ${src('packages/runtime/src/index.ts')};
import { MemoryRegistry } from ${src('packages/core/src/index.ts')};
import { httpProvider } from ${src('packages/providers/src/index.ts')};
const CATALOGS = ${JSON.stringify(coreCatalogs())};
let current;
let where = 'page';
const answers = [];
window.__answer = () => { const n = answers.length; for (const a of answers.splice(0)) a(); return n; };
const docOf = () => where === 'frame' ? document.getElementById('frame').contentDocument : document;
const deep = (d) => { let a = d.activeElement; while (a) { if (a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement; else if (a.tagName === 'IFRAME' && a.contentDocument) { const inner = a.contentDocument.activeElement; if (!inner) break; a = inner; } else break; } return a; };
const all = () => { const out = []; const walk = (n) => { for (const c of n.querySelectorAll('*')) { out.push(c); if (c.shadowRoot) walk(c.shadowRoot); } }; walk(docOf()); return out; };
const keyOf = (el) => el.getAttribute('aria-label') || '';
window.__open = async (definitions, at) => {
  if (current) { await current.dispose(); current = undefined; }
  where = at;
  const registry = new MemoryRegistry();
  for (const c of CATALOGS) registry.tryAdd(c);
  for (const d of definitions.slice(1)) registry.tryAdd(d);
  // Every permission is given; the web service answers when __answer() is called.
  const approver = { async decide(requests) { const out = {}; for (const r of requests) out[[...r.part, r.name].join('.')] = {}; return out; } };
  const fetch = () => new Promise((done) => { answers.push(() => done(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }))); });
  const host = new Host({ registry, minIntervalMs: 16, maxUnattended: 0, approver, providers: [httpProvider({ fetch })] });
  const container = at === 'frame' ? docOf().getElementById('app') : document.getElementById('stage');
  container.replaceChildren();
  current = await mountLocalApp(container, { host, registry, definition: definitions[0], load: { principal: { id: 'pat', kind: 'person', name: 'Pat', roles: [], onBehalfOf: null }, instance: 'follow', device: 'browser-pat' } });
  return current.loaded.ok ? 'open' : JSON.stringify(current.loaded.error ?? current.loaded);
};
window.__invoke = async (action) => { const r = await current.app.invoke(action, {}, { surface: null }); return r.ok; };
const describe = (a) => { if (!a) return 'none'; if (a.matches('canvas')) return 'board:' + keyOf(a); if (a.tagName === 'BUTTON') return 'button:' + a.textContent.trim(); if (a.matches('h1, h2, [data-card-heading]')) return 'heading:' + a.textContent.trim(); if (a.id === 'field') return 'field'; return a.tagName.toLowerCase() + (a.className ? '.' + String(a.className).split(' ')[0] : ''); };
window.__active = () => describe(deep(document));
window.__appActive = () => describe(deep(docOf()));
window.__boards = () => all().filter((c) => c.matches('canvas.oad-c-canvas-board')).map((c) => keyOf(c));
const offset = (el) => { if (el.ownerDocument === document) return { x: 0, y: 0 }; const f = document.getElementById('frame').getBoundingClientRect(); return { x: f.left, y: f.top }; };
window.__center = (what) => {
  let el = null;
  if (what === 'field') el = document.getElementById('field');
  else if (what === 'info') el = all().find((x) => x.matches('[data-action="app-info"]'));
  else if (what === 'text') el = all().find((x) => x.children.length === 0 && (x.textContent || '').startsWith('Mode: '));
  else if (what.startsWith('board:')) el = all().find((x) => x.matches('canvas.oad-c-canvas-board') && keyOf(x).endsWith(what.slice(6)));
  else if (what.startsWith('button:')) el = all().find((x) => x.tagName === 'BUTTON' && x.textContent.trim() === what.slice(7));
  if (!el) return null;
  const r = el.getBoundingClientRect(); const o = offset(el);
  return { x: o.x + r.left + Math.min(r.width / 2, 40), y: o.y + r.top + r.height / 2 };
};
window.__line = (word) => { const e = all().find((x) => x.children.length === 0 && (x.textContent || '').startsWith(word + ': ')); return e ? e.textContent : ''; };
window.__hasFocus = () => docOf().hasFocus();
window.__messages = () => all().filter((x) => x.matches('.oad-surface-message')).map((x) => x.textContent.trim());
window.__dialog = () => { const d = all().find((x) => x.matches('dialog[open], [role="dialog"]:not([hidden])')); return d ? (d.getAttribute('aria-label') || d.textContent.trim().slice(0, 40)) : ''; };
`;
}

/** The page: a text field of the page around the app, the app's place, and a frame whose document holds a place for an app. */
export const PAGE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Follow</title><style>html,body{margin:0;font:16px sans-serif} #field{margin:8px} #stage{width:760px} iframe{width:760px;height:620px;border:0;display:block}</style></head><body><input id="field" aria-label="Page field"><div id="stage"></div><iframe id="frame" title="App" src="/frame/"></iframe><script type="module" src="/page.js"></script></body></html>';
export const FRAME = '<!doctype html><html lang="en"><head><meta charset="utf-8"><style>html,body{margin:0;font:16px sans-serif}</style></head><body><div id="app"></div></body></html>';
