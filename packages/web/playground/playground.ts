/**
 * The playground: a visitor chooses a sample, sees the real app running in
 * the real host beside the one document that describes it, edits the
 * document and sees the check's findings and the app change as they type.
 * Everything runs in the page: the check, the runtime with the sample's
 * data, the shell and the painter (in a frame of the page for each person,
 * the window a person would have), and the code worker. Nothing is sent
 * anywhere, and nothing is asked of another web address.
 *
 * The page draws its frame and the list of samples at once; the runtime,
 * the shell and the check arrive in a second module (`engine.ts`), fetched
 * straight away, and the code worker only when an app runs code.
 *
 * How a page embeds it: everything is drawn in the shadow root of the one
 * `oad-playground` element of the page; every file is addressed from this
 * module's own address; the colour mode follows `data-theme` on the page's
 * `<html>` when it is set, the system's otherwise; `?example=<name>` chooses
 * the sample and is kept in step when the visitor chooses another.
 * `?people=2` opens a second person beside the first, for a sample about
 * more than one person.
 */
import { elements } from '../src/dom.ts';
import type { Elements } from '../src/dom.ts';
import { applyTokens, resolveTokens } from '../src/theme.ts';
import { DEFAULT_DESIGN } from '../src/default-design.ts';
import { iconElement } from '../src/controls/icons.ts';
import { Editor } from './editor.ts';
import type { LineMark } from './editor.ts';
import { lineStarts, outlineOf, placeOf, readJson, spanOf } from './json.ts';
import type { Span } from './json.ts';
import { DEFAULT_PEOPLE } from './samples.ts';
import type { SampleEntry, SamplePerson } from './samples.ts';
import STYLES from './ui.css';
import type * as EngineModule from './engine.ts';
import type { Checked, Memory, Running, Sample } from './engine.ts';
import type { ResolvedSurface } from '@openappdefinition/view';
import type { AgentManifest } from '@openappdefinition/inspect';

type Mode = 'light' | 'dark';
type Width = 'wide' | 'tablet' | 'phone';
type Layout = 'wide' | 'split' | 'narrow';
type Face = 'app' | 'document' | 'text' | 'agent';

const SAMPLES: SampleEntry[] = typeof __OAD_SAMPLES__ === 'undefined' ? [] : __OAD_SAMPLES__;
/** How long after the last keystroke the check runs. */
const PAUSE_MS = 450;
/** The longest document the page checks and runs; a longer one is said to be too long, and is still kept and editable. */
const MAX_DOCUMENT = 2_000_000;
const WIDTHS: Record<Exclude<Width, 'wide'>, number> = { tablet: 768, phone: 390 };

const here = (path: string): URL => new URL(path, import.meta.url);
const doc = document;
const e: Elements = elements(doc);
const { h, s } = e;

/** Icons the playground's own controls use, beside the host's set: strokes on a 24 by 24 grid. */
const OWN_ICONS: Record<string, string> = {
  wide: 'M3 5h18v11H3zM8 20h8M12 16v4',
  tablet: 'M6 3h12v18H6zM11 18h2',
  phone: 'M8 3h8v18H8zM11 18h2',
  light: 'M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  dark: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z',
  undo: 'M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  document: 'M8 4H7a2 2 0 0 0-2 2v4l-2 2 2 2v4a2 2 0 0 0 2 2h1M16 4h1a2 2 0 0 1 2 2v4l2 2-2 2v4a2 2 0 0 1-2 2h-1',
  text: 'M4 6h16M4 10h16M4 14h10M4 18h12',
  agent: 'M12 3v3M7 8h10a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-5a3 3 0 0 1 3-3zM9 13h.01M15 13h.01',
  app: 'M4 4h16v16H4zM4 9h16',
};

function icon(name: string): SVGSVGElement {
  const own = OWN_ICONS[name];
  if (own !== undefined) {
    return s('svg', { class: 'oadpg-icon', attrs: { viewBox: '0 0 24 24', width: 24, height: 24, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', focusable: 'false', 'aria-hidden': 'true' } }, s('path', { attrs: { d: own } }));
  }
  const found = iconElement(e, name) ?? iconElement(e, 'app', undefined, true);
  found?.classList.remove('oad-icon', 'oad-icon--directional');
  found?.classList.add('oadpg-icon');
  return found as SVGSVGElement;
}

const words = (text: string): HTMLElement => h('span', { class: 'oadpg-word' }, text);

/* ------------------------------------------------------------------ */
/* The root, its shadow and the colour mode                            */
/* ------------------------------------------------------------------ */

const host = doc.querySelector('oad-playground') ?? doc.body.appendChild(doc.createElement('oad-playground'));
const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
const sheet = new CSSStyleSheet();
sheet.replaceSync(STYLES);
shadow.adoptedStyleSheets = [sheet];

// The typefaces of the host's design, under names of the playground's own so the page's fonts are not touched.
for (const [family, file, weight] of [['OADPG Inter', 'InterVariable.woff2', '100 900'], ['OADPG Space Grotesk', 'SpaceGrotesk-Variable.woff2', '300 700']] as const) {
  try {
    const face = new FontFace(family, `url("${here(`fonts/${file}`).href}") format("woff2")`, { weight, display: 'swap' });
    doc.fonts.add(face);
    void face.load().catch(() => undefined);
  } catch {
    // The system's fonts stand in.
  }
}

const params = (): URLSearchParams => new URLSearchParams(location.search);
const asked = params().get('mode');
const systemDark = matchMedia('(prefers-color-scheme: dark)');
/** The page's colour mode: `data-theme` on its `<html>` when set, `?mode=` on the playground's own page, the system's otherwise. */
function pageMode(): Mode {
  const theme = doc.documentElement.getAttribute('data-theme');
  if (theme === 'light' || theme === 'dark') return theme;
  if (asked === 'light' || asked === 'dark') return asked;
  return systemDark.matches ? 'dark' : 'light';
}

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

const state = {
  sample: (SAMPLES.find((x) => x.name === params().get('example')) ?? SAMPLES[0]) as SampleEntry | undefined,
  /** A sample named by the address that the list does not hold (this package's own fixtures). */
  unlisted: undefined as string | undefined,
  width: 'wide' as Width,
  appMode: undefined as Mode | undefined,
  together: params().get('people') === '2',
  /** `?developer=1`: App info has its developer part (the resolution report and the host's own log). */
  developer: params().get('developer') === '1',
  layout: 'split' as Layout,
  face: 'document' as Face,
  drawer: false,
};
{
  const name = params().get('example');
  if (name !== null && state.sample?.name !== name && /^[a-z0-9-]{1,64}$/.test(name)) state.unlisted = name;
}

/* ------------------------------------------------------------------ */
/* The frame of the page                                               */
/* ------------------------------------------------------------------ */

const root = h('div', { class: 'oadpg', attrs: { 'data-state': 'loading' } });
shadow.append(root);

function applyMode(): void {
  const mode = pageMode();
  root.setAttribute('data-mode', mode);
  applyTokens(root, resolveTokens(DEFAULT_DESIGN, mode === 'dark' ? 'dark' : undefined).tokens);
}
applyMode();

function sampleLink(x: SampleEntry, onPick: () => void): HTMLElement {
  const url = new URL(location.href);
  url.searchParams.set('example', x.name);
  const a = h('a', {
    class: 'oadpg-sample',
    attrs: { 'data-sample': x.name },
    on: {
      click: (ev) => {
        const m = ev as MouseEvent;
        if (m.button !== 0 || m.metaKey || m.ctrlKey || m.shiftKey || m.altKey) return;
        ev.preventDefault();
        onPick();
        void choose(x.name, true);
      },
    },
  },
    h('span', { class: 'oadpg-sample-icon' }, icon(x.icon ?? 'app')),
    h('span', { class: 'oadpg-sample-name' }, x.title),
    h('span', { class: 'oadpg-sample-line' }, x.line),
  );
  // An address of this page's own, with only the sample changed; it is followed only with a modifier, as a new tab.
  a.setAttribute('href', url.href);
  return a;
}

const sampleLinks: HTMLElement[] = [];
function sampleRail(inDrawer: boolean): HTMLElement {
  const close = inDrawer ? h('button', { class: ['oadpg-btn', 'oadpg-btn--quiet', 'oadpg-btn--icon'], attrs: { type: 'button', 'aria-label': 'Close the list of samples' }, on: { click: () => setDrawer(false) } }, icon('close')) : null;
  const list = h('ul', { class: 'oadpg-samples' }, SAMPLES.map((x) => {
    const link = sampleLink(x, () => setDrawer(false));
    sampleLinks.push(link);
    return h('li', null, link);
  }));
  return h('nav', { class: 'oadpg-rail', attrs: { 'aria-label': 'Samples' } },
    h('div', { class: 'oadpg-rail-head' }, h('h2', { class: 'oadpg-rail-title' }, 'Samples'), close ?? h('span', { class: 'oadpg-rail-count' }, `${SAMPLES.length} apps`)),
    list,
    h('p', { class: 'oadpg-rail-foot' }, 'Each sample is one definition, run here by the reference host with sample data.'),
  );
}

const rail = sampleRail(false);
const drawerRail = sampleRail(true);
const drawer = h('div', { class: 'oadpg-drawer', attrs: { hidden: true }, on: { click: (ev) => { if (ev.target === drawer) setDrawer(false); } } }, drawerRail);
drawer.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape') {
    ev.stopPropagation();
    setDrawer(false);
  }
});

const samplesButton = h('button', { class: ['oadpg-btn', 'oadpg-btn--quiet', 'oadpg-btn--icon'], attrs: { type: 'button', 'aria-label': 'Samples', 'aria-expanded': 'false', title: 'Samples' }, on: { click: () => setDrawer(!state.drawer) } }, icon('menu'));

function setDrawer(open: boolean): void {
  if (state.drawer === open) return;
  state.drawer = open;
  drawer.hidden = !open;
  samplesButton.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open) (drawerRail.querySelector('[aria-current="page"]') as HTMLElement | null ?? drawerRail.querySelector('a') as HTMLElement | null)?.focus();
  else samplesButton.focus();
}

const currentIcon = h('span', { class: 'oadpg-sample-icon', attrs: { 'aria-hidden': 'true' } });
const currentName = h('h1', { class: 'oadpg-current-name' });
const currentLine = h('p', { class: 'oadpg-current-line' });

function pressedGroup<T extends string>(label: string, options: { value: T; label: string; icon: string }[], onPick: (v: T) => void): { element: HTMLElement; set(v: T): void; enable(v: T, on: boolean, why?: string): void } {
  const buttons = options.map((o) => h('button', { attrs: { type: 'button', 'aria-pressed': 'false', 'data-value': o.value, title: o.label }, on: { click: () => onPick(o.value) } }, icon(o.icon), words(o.label)));
  return {
    element: h('div', { class: 'oadpg-seg', attrs: { role: 'group', 'aria-label': label } }, buttons),
    set(v) {
      for (const b of buttons) b.setAttribute('aria-pressed', b.getAttribute('data-value') === v ? 'true' : 'false');
    },
    enable(v, on, why) {
      const b = buttons.find((x) => x.getAttribute('data-value') === v);
      if (b === undefined) return;
      b.disabled = !on;
      b.title = on ? (options.find((o) => o.value === v)?.label ?? '') : (why ?? '');
    },
  };
}

const widthGroup = pressedGroup<Width>('Window width', [
  { value: 'wide', label: 'Wide', icon: 'wide' },
  { value: 'tablet', label: 'Tablet', icon: 'tablet' },
  { value: 'phone', label: 'Phone', icon: 'phone' },
], (v) => setWidth(v));
const modeGroup = pressedGroup<Mode>('The app’s colours', [
  { value: 'light', label: 'Light', icon: 'light' },
  { value: 'dark', label: 'Dark', icon: 'dark' },
], (v) => setAppMode(v));
const againButton = h('button', { class: 'oadpg-btn', attrs: { type: 'button', title: 'Start again with fresh sample data' }, on: { click: () => void startAgain() } }, icon('refresh'), words('Start again'));
const togetherButton = h('button', { class: 'oadpg-btn', attrs: { type: 'button', 'aria-pressed': 'false' }, on: { click: () => setTogether(!state.together) } }, icon('users'), words('Two people'));

const bar = h('header', { class: 'oadpg-bar' },
  samplesButton,
  h('div', { class: 'oadpg-current' }, currentIcon, h('div', { class: 'oadpg-current-text' }, currentName, currentLine)),
  h('div', { class: 'oadpg-controls' }, widthGroup.element, modeGroup.element, togetherButton, againButton),
);

/* The tabs: Document, As text and For an agent beside the app; on a narrow window the app is a tab too. */
const tabButtons = new Map<Face, HTMLElement>();
const faceLabels: Record<Face, string> = { app: 'App', document: 'Document', text: 'As text', agent: 'For an agent' };
const tabs = h('div', { class: 'oadpg-tabs', attrs: { role: 'tablist', 'aria-label': 'What is shown' } });
for (const face of ['app', 'document', 'text', 'agent'] as Face[]) {
  const b = h('button', { class: 'oadpg-tab', attrs: { type: 'button', role: 'tab', id: `oadpg-tab-${face}`, 'aria-selected': 'false', 'aria-controls': `oadpg-panel-${face}`, tabindex: '-1', 'data-tab': face }, on: { click: () => setFace(face, true) } }, icon(face === 'app' ? 'app' : face), faceLabels[face]);
  tabButtons.set(face, b);
  tabs.append(b);
}
tabs.addEventListener('keydown', (ev) => {
  const shown = [...tabButtons.entries()].filter(([f]) => f !== 'app' || state.layout === 'narrow').map(([f]) => f);
  const at = shown.indexOf(state.face === 'app' && state.layout !== 'narrow' ? 'document' : state.face);
  let next = -1;
  if (ev.key === 'ArrowRight') next = (at + 1) % shown.length;
  else if (ev.key === 'ArrowLeft') next = (at - 1 + shown.length) % shown.length;
  else if (ev.key === 'Home') next = 0;
  else if (ev.key === 'End') next = shown.length - 1;
  if (next < 0) return;
  ev.preventDefault();
  setFace(shown[next] as Face, true);
});

/* The stage: the app's windows. */
const frames = h('div', { class: 'oadpg-frames', attrs: { 'data-width': 'wide', 'data-people': '1' } });
const stageNote = h('p', { attrs: { role: 'status' } });
const stage = h('section', { class: 'oadpg-stage', attrs: { id: 'oadpg-panel-app', role: 'region', 'aria-label': 'The app' } }, frames, h('div', { class: 'oadpg-stage-note' }, stageNote));

/* The document. */
const helpId = 'oadpg-editor-help';
const privateLine = h('p', { class: 'oadpg-private', attrs: { id: 'oadpg-private' } }, icon('lock'), h('span', null, 'This document stays in this tab and is sent nowhere.'), h('span', { class: 'oadpg-said', attrs: { role: 'status' } }));
const said = privateLine.querySelector('.oadpg-said') as HTMLElement;
const help = h('span', { class: 'oadpg-label', attrs: { id: helpId } }, 'JSON. Tab and Shift+Tab indent. Press Escape and then Tab to leave the editor. The check runs after a pause in typing.');
const editor = new Editor(e, { label: 'The definition', describedBy: `${helpId} oadpg-private`, onChange: () => edited(), onSave: () => save() });
const outline = h('nav', { class: 'oadpg-outline', attrs: { 'aria-label': 'Parts of the document' } });
const status = h('p', { class: 'oadpg-status', attrs: { role: 'status', 'aria-live': 'polite', 'data-state': 'waiting' } }, 'Loading the sample…');
const findings = h('div', { class: 'oadpg-findings', attrs: { hidden: true } });
const check = h('div', { class: 'oadpg-check' }, status, findings);

const undoButton = h('button', { class: ['oadpg-btn', 'oadpg-btn--quiet', 'oadpg-btn--icon'], attrs: { type: 'button', title: 'Undo to the sample: the document as it came', 'aria-label': 'Undo to the sample' }, on: { click: () => undoToSample() } }, icon('undo'));
const copyButton = h('button', { class: ['oadpg-btn', 'oadpg-btn--quiet', 'oadpg-btn--icon'], attrs: { type: 'button', title: 'Copy the document', 'aria-label': 'Copy the document' }, on: { click: () => void copy() } }, icon('copy'));
const saveButton = h('button', { class: ['oadpg-btn', 'oadpg-btn--quiet', 'oadpg-btn--icon'], attrs: { type: 'button', title: 'Save the document as a file', 'aria-label': 'Save the document as a file' }, on: { click: () => save() } }, icon('download'));
const docActions = h('div', { class: 'oadpg-doc-actions' }, undoButton, copyButton, saveButton);
const narrowActions = h('div', { class: 'oadpg-narrow-actions' });

const documentPanel = h('div', { class: 'oadpg-panel', attrs: { id: 'oadpg-panel-document', role: 'tabpanel', 'aria-labelledby': 'oadpg-tab-document' } }, h('div', { class: 'oadpg-docbar' }, outline, narrowActions), editor.element, check, privateLine, help);
const textScreen = h('pre', { class: 'oadpg-screen', attrs: { 'aria-label': 'The screen as text' } });
const textPanel = h('div', { class: 'oadpg-panel', attrs: { id: 'oadpg-panel-text', role: 'tabpanel', 'aria-labelledby': 'oadpg-tab-text', hidden: true } },
  h('div', { class: 'oadpg-face' },
    h('p', { class: 'oadpg-face-lead' }, 'The screen now shown, as text: the form a host without a window gives it, which ', h('code', null, 'oad look'), ' prints in a terminal and a model reads. It follows the app as you use it.'),
    textScreen,
  ),
);
const agentBody = h('div', { class: 'oadpg-face' });
const agentPanel = h('div', { class: 'oadpg-panel', attrs: { id: 'oadpg-panel-agent', role: 'tabpanel', 'aria-labelledby': 'oadpg-tab-agent', hidden: true } }, agentBody);
const docHead = h('div', { class: 'oadpg-doc-head' }, tabs, docActions);
const docSection = h('section', { class: 'oadpg-doc', attrs: { 'aria-label': 'The definition' } }, docHead, documentPanel, textPanel, agentPanel);

const split = h('div', { class: 'oadpg-split', attrs: { role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Width of the document', tabindex: '0' } });
const body = h('div', { class: 'oadpg-body' }, stage, split, docSection);
const main = h('div', { class: 'oadpg-main' }, bar, body);
root.append(rail, main, drawer);

/* ------------------------------------------------------------------ */
/* Layout                                                              */
/* ------------------------------------------------------------------ */

let docWidth: number | undefined;

function layoutFor(width: number): Layout {
  if (width >= 1360) return 'wide';
  if (width >= 1000) return 'split';
  return 'narrow';
}

function applyLayout(): void {
  const width = root.getBoundingClientRect().width || innerWidth;
  const layout = layoutFor(width);
  if (layout !== state.layout || !root.hasAttribute('data-layout')) {
    // A narrow window opens on the app; the document is the next tab.
    if (layout === 'narrow' && !root.hasAttribute('data-layout')) state.face = 'app';
    state.layout = layout;
    root.setAttribute('data-layout', layout);
    rail.hidden = layout !== 'wide';
    samplesButton.hidden = layout === 'wide';
    if (layout === 'wide') setDrawer(false);
    // The tabs sit over the document beside the app, and over everything on a narrow window.
    if (layout === 'narrow') {
      main.insertBefore(tabs, body);
      narrowActions.append(undoButton, copyButton, saveButton);
    } else {
      docHead.insertBefore(tabs, docActions);
      docActions.append(undoButton, copyButton, saveButton);
      if (state.face === 'app') setFace('document', false);
    }
    setFace(state.face, false);
  }
  sizeWindows();
  if (docWidth !== undefined) root.style.setProperty('--pg-doc', `${Math.round(Math.min(docWidth, width * 0.6))}px`);
  split.setAttribute('aria-valuenow', String(Math.round(docSection.getBoundingClientRect().width)));
}

new ResizeObserver(() => applyLayout()).observe(root);

/* The separator between the app and the document: drag it, or use the arrow keys. */
split.addEventListener('pointerdown', (ev) => {
  const startX = ev.clientX;
  const startWidth = docSection.getBoundingClientRect().width;
  split.setPointerCapture(ev.pointerId);
  const move = (m: PointerEvent): void => {
    docWidth = Math.max(320, startWidth - (m.clientX - startX));
    applyLayout();
  };
  const up = (): void => {
    split.removeEventListener('pointermove', move);
    split.removeEventListener('pointerup', up);
  };
  split.addEventListener('pointermove', move);
  split.addEventListener('pointerup', up);
});
split.addEventListener('keydown', (ev) => {
  const step = ev.shiftKey ? 80 : 24;
  const now = docSection.getBoundingClientRect().width;
  if (ev.key === 'ArrowLeft') docWidth = now + step;
  else if (ev.key === 'ArrowRight') docWidth = Math.max(320, now - step);
  else return;
  ev.preventDefault();
  applyLayout();
});

/**
 * The size of the app's windows at tablet and phone width: as wide as such a
 * device in CSS pixels, so the shell takes the form it takes there, as tall
 * as the stage allows up to the device's height, and drawn smaller where the
 * stage is narrower than the device (down to 70 percent; below that the
 * width cannot be chosen).
 */
function sizeWindows(): void {
  const box = stage.getBoundingClientRect();
  const people = windows.length;
  const pad = root.getBoundingClientRect().width <= 520 ? 20 : 40;
  const label = people > 1 ? 28 : 0;
  for (const w of ['tablet', 'phone'] as const) {
    const scale = (box.width - pad - 16 * (people - 1)) / (WIDTHS[w] * people);
    widthGroup.enable(w, box.width === 0 || scale >= 0.7, `${w === 'tablet' ? 'Tablet' : 'Phone'}: the window here is too narrow`);
  }
  if (state.width === 'wide') return;
  if (box.width > 0 && (box.width - pad - 16 * (people - 1)) / (WIDTHS[state.width] * people) < 0.7) {
    setWidth('wide');
    return;
  }
  const scale = box.width === 0 ? 1 : Math.min(1, (box.width - pad - 16 * (people - 1)) / (WIDTHS[state.width] * people));
  const tallest = state.width === 'tablet' ? 1024 : 844;
  const height = Math.max(320, Math.min(tallest, (box.height - pad) / scale - label));
  frames.style.setProperty('--pg-w', `${WIDTHS[state.width]}px`);
  frames.style.setProperty('--pg-h', `${Math.round(height + label)}px`);
  frames.style.setProperty('--pg-s', String(Math.round(scale * 1000) / 1000));
}

function setFace(face: Face, focus: boolean): void {
  if (face === 'app' && state.layout !== 'narrow') face = 'document';
  state.face = face;
  root.setAttribute('data-tab', face);
  for (const [f, b] of tabButtons) {
    const on = f === face;
    b.setAttribute('aria-selected', on ? 'true' : 'false');
    b.setAttribute('tabindex', on ? '0' : '-1');
  }
  documentPanel.hidden = face !== 'document';
  textPanel.hidden = face !== 'text';
  agentPanel.hidden = face !== 'agent';
  if (state.layout === 'narrow') {
    stage.setAttribute('role', 'tabpanel');
    stage.setAttribute('aria-labelledby', 'oadpg-tab-app');
  } else {
    stage.setAttribute('role', 'region');
    stage.removeAttribute('aria-labelledby');
  }
  if (face === 'text') drawText();
  if (face === 'agent') drawAgent();
  if (focus) tabButtons.get(face)?.focus();
}

/* ------------------------------------------------------------------ */
/* The app's windows                                                   */
/* ------------------------------------------------------------------ */

interface AppWindow {
  /** The window's place on the stage, as large as the window looks. */
  slot: HTMLElement;
  person: HTMLElement;
  label: HTMLElement;
  device: HTMLElement;
  iframe: HTMLIFrameElement;
  waiting: HTMLElement;
  sheet: CSSStyleSheet | undefined;
}

const windows: AppWindow[] = [];

/** The styles of a window's own document: the shell fills it. */
function windowStyles(mode: Mode): string {
  return [
    `:root { color-scheme: ${mode}; }`,
    'html { height: 100%; }',
    'body { margin: 0; min-height: 100%; display: flex; flex-direction: column; }',
    // The window's document scrolls, as a page does; the shell is at least as tall as the window.
    'body > .oad-host { flex: 1 0 auto; display: flex; flex-direction: column; }',
  ].join('\n');
}

function makeWindow(): AppWindow {
  const iframe = doc.createElement('iframe');
  iframe.setAttribute('title', 'The app');
  iframe.setAttribute('referrerpolicy', 'no-referrer');
  const waiting = h('div', { class: 'oadpg-waiting', attrs: { 'aria-hidden': 'true' } }, h('span'), h('span'), h('span'));
  const device = h('div', { class: 'oadpg-device' }, waiting);
  device.prepend(iframe);
  const label = h('p', { class: 'oadpg-person-label', attrs: { hidden: true } });
  const person = h('div', { class: 'oadpg-person' }, label, device);
  return { slot: h('div', { class: 'oadpg-slot' }, person), person, label, device, iframe, waiting, sheet: undefined };
}

/** A window's document, ready for a shell: empty, with the window's own styles. */
async function windowDocument(w: AppWindow, mode: Mode): Promise<Document> {
  let d = w.iframe.contentDocument;
  if (d === null || d.readyState !== 'complete') {
    await new Promise<void>((resolve) => {
      w.iframe.addEventListener('load', () => resolve(), { once: true });
      setTimeout(resolve, 1000);
    });
    d = w.iframe.contentDocument;
  }
  if (d === null) throw new Error('the app’s window could not be made');
  d.documentElement.setAttribute('lang', 'en');
  d.body.replaceChildren();
  const view = d.defaultView as (Window & typeof globalThis) | null;
  if (view !== null) {
    w.sheet ??= new view.CSSStyleSheet();
    w.sheet.replaceSync(windowStyles(mode));
    d.adoptedStyleSheets = [w.sheet];
  }
  return d;
}

/** Whether the sample shown is about more than one person; a sample the list does not hold may be opened for two by its address. */
function twoPeople(): boolean {
  return state.sample?.together !== undefined || (state.sample === undefined && state.unlisted !== undefined);
}

function peopleOf(x: SampleEntry | undefined): readonly [SamplePerson, SamplePerson] {
  return x?.people ?? DEFAULT_PEOPLE;
}

function syncWindows(): void {
  const count = state.together && twoPeople() ? 2 : 1;
  while (windows.length < count) {
    const w = makeWindow();
    windows.push(w);
    frames.append(w.slot);
  }
  while (windows.length > count) windows.pop()?.slot.remove();
  frames.setAttribute('data-people', String(count));
  const people = peopleOf(state.sample);
  windows.forEach((w, i) => {
    const p = people[i] as SamplePerson;
    w.label.hidden = count === 1;
    w.label.replaceChildren(h('strong', null, p.name), i === 0 ? ' · opened the app' : ' · on the same app');
    w.iframe.setAttribute('title', `The app, as ${p.name} sees it`);
  });
  sizeWindows();
}

function setWidth(w: Width): void {
  state.width = w;
  frames.setAttribute('data-width', w);
  widthGroup.set(w);
  sizeWindows();
}

function appMode(): Mode {
  return state.appMode ?? pageMode();
}

function setAppMode(mode: Mode): void {
  state.appMode = mode === pageMode() ? undefined : mode;
  modeGroup.set(appMode());
  running?.setMode(appMode());
  for (const w of windows) w.sheet?.replaceSync(windowStyles(appMode()));
}

function pageModeChanged(): void {
  applyMode();
  // A change of the page's mode is followed by the app too.
  state.appMode = undefined;
  setAppMode(pageMode());
}
new MutationObserver(() => pageModeChanged()).observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
systemDark.addEventListener('change', () => pageModeChanged());

function setTogether(on: boolean): void {
  if (!twoPeople()) on = false;
  if (on === state.together && windows.length === (on ? 2 : 1)) return;
  state.together = on;
  togetherButton.setAttribute('aria-pressed', on ? 'true' : 'false');
  const url = new URL(location.href);
  if (on) url.searchParams.set('people', '2');
  else url.searchParams.delete('people');
  history.replaceState(history.state, '', url.href);
  syncWindows();
  applyLayout();
  void restart({ fresh: true });
}

let noteTimer: ReturnType<typeof setTimeout> | undefined;
function note(text: string): void {
  stageNote.textContent = text;
  if (noteTimer !== undefined) clearTimeout(noteTimer);
  noteTimer = setTimeout(() => {
    stageNote.textContent = '';
  }, 6000);
}

/* ------------------------------------------------------------------ */
/* Running a sample                                                    */
/* ------------------------------------------------------------------ */

const engine: Promise<typeof EngineModule> = import('./engine.ts');
// host.js is fetched beside the engine, not after it.
void import('../src/index.ts').catch(() => undefined);

let sample: Sample | undefined;
let original = '';
let lastGood: { definition: unknown; checked: Checked } | undefined;
let running: Running | undefined;
let memory: Memory | undefined;
let surface: ResolvedSurface | undefined;
let manifest: AgentManifest | undefined;
let generation = 0;
let queue: Promise<void> = Promise.resolve();
let codeRuns = 0;
/** How many times an app was started in this page, for a check of the page. */
let runs = 0;

function setState(name: 'loading' | 'ready' | 'failed'): void {
  root.setAttribute('data-state', name);
}

/** Runs one change of what is shown after the one before it has finished. */
function serial(task: () => Promise<void>): Promise<void> {
  const next = queue.then(task, task);
  queue = next.catch(() => undefined);
  return next;
}

function showSample(x: SampleEntry | undefined, title: string): void {
  currentIcon.replaceChildren(icon(x?.icon ?? 'app'));
  currentName.textContent = title;
  currentLine.textContent = x?.line ?? '';
  for (const link of sampleLinks) {
    if (link.getAttribute('data-sample') === x?.name) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  togetherButton.hidden = x?.together === undefined;
  togetherButton.title = x?.together ?? '';
  togetherButton.setAttribute('aria-pressed', state.together && x?.together !== undefined ? 'true' : 'false');
}

/** Chooses a sample: loads it, puts its document in the editor and starts it, without reloading the page. */
async function choose(name: string, push: boolean): Promise<void> {
  const listed = SAMPLES.find((x) => x.name === name);
  state.sample = listed;
  state.unlisted = listed === undefined ? name : undefined;
  if (state.together && !twoPeople()) state.together = false;
  if (push) {
    const url = new URL(location.href);
    url.searchParams.set('example', name);
    if (!state.together) url.searchParams.delete('people');
    if (url.href !== location.href) history.pushState({ oadExample: name }, '', url.href);
  }
  showSample(listed, listed?.title ?? name);
  const mine = ++generation;
  await serial(async () => {
    if (mine !== generation) return;
    setState('loading');
    status.setAttribute('data-state', 'waiting');
    status.textContent = 'Loading the sample…';
    findings.hidden = true;
    await stop();
    // The sample's file is asked for beside the engine, not after it.
    const early = fetch(here(`examples/${encodeURIComponent(name)}.json`), { credentials: 'same-origin' }).then((r) => {
      if (!r.ok) throw new Error(`the sample could not be loaded (${r.status})`);
      return r.json() as Promise<unknown>;
    });
    early.catch(() => undefined);
    const m = await engine;
    const loaded = await m.loadSample(name, early);
    if (mine !== generation) return;
    sample = loaded;
    original = `${JSON.stringify(loaded.definition, null, 2)}\n`;
    editor.setText(original);
    const title = (loaded.definition as { meta?: { name?: unknown } }).meta?.name;
    if (listed === undefined && typeof title === 'string') showSample(undefined, title);
    memory = m.freshMemory();
    lastGood = undefined;
    const checked = m.checkDocument(loaded.definition, loaded);
    root.setAttribute('data-check-ms', checked.ms.toFixed(1));
    showOutline(loaded.definition);
    showFindings(checked, original, true);
    if (checked.ok && checked.linked !== undefined) {
      lastGood = { definition: loaded.definition, checked };
      manifest = undefined;
      await startRunning(m, mine, undefined);
    }
  }).catch((err: unknown) => failed(err));
}

async function stop(): Promise<void> {
  const r = running;
  running = undefined;
  surface = undefined;
  if (r !== undefined) await r.dispose();
}

async function startRunning(m: typeof EngineModule, mine: number, start: string | undefined): Promise<void> {
  if (sample === undefined || lastGood === undefined || memory === undefined || lastGood.checked.linked === undefined) return;
  syncWindows();
  const people = peopleOf(state.sample);
  for (const w of windows) w.waiting.hidden = true;
  const docs = await Promise.all(windows.slice(0, windows.length).map((w) => windowDocument(w, appMode())));
  if (mine !== generation) return;
  const directory = state.sample?.people ?? DEFAULT_PEOPLE;
  running = await m.run({
    frames: docs.map((d, i) => ({ document: d, person: people[i] as SamplePerson })),
    definition: lastGood.definition,
    linked: lastGood.checked.linked,
    sample,
    mode: appMode(),
    ...(start === undefined ? {} : { start }),
    memory,
    developer: state.developer,
    people: [...directory],
    onHeld: (what, detail) => {
      if (what === 'request') note(`The app asked to reach ${detail ?? 'another web address'}. The playground sends nothing to other addresses, so the request was not made.`);
      else if (what === 'link') note('Links that leave the app are not followed in the playground.');
      else note('Pictures from other web addresses are not loaded in the playground.');
    },
    onSurface: (s) => {
      surface = s;
      root.setAttribute('data-view', s.views[s.views.length - 1]?.view ?? '');
      if (state.face === 'text') scheduleText();
    },
    onCodeRun: () => {
      codeRuns++;
      root.setAttribute('data-code-runs', String(codeRuns));
    },
  });
  if (mine !== generation) return;
  runs++;
  root.setAttribute('data-runs', String(runs));
  const first = running.opened[0];
  setState(first?.app === undefined ? 'failed' : 'ready');
  root.setAttribute('data-ready', first?.app === undefined ? 'failed' : 'yes');
  if (state.face === 'text') drawText();
  if (state.face === 'agent') drawAgent();
}

/** Starts the last good document again: fresh sample data, and, unless `fresh`, the view the visitor was on and the permissions they answered. */
function restart(o: { fresh: boolean }): Promise<void> {
  const mine = ++generation;
  return serial(async () => {
    if (mine !== generation || sample === undefined || lastGood === undefined) return;
    const m = await engine;
    const views = o.fresh ? [] : (running?.views() ?? []);
    await stop();
    if (o.fresh) memory = m.freshMemory();
    setState('loading');
    await startRunning(m, mine, m.keptView(lastGood.definition, views));
  }).catch((err: unknown) => failed(err));
}

function startAgain(): Promise<void> {
  return restart({ fresh: true });
}

function failed(err: unknown): void {
  setState('failed');
  root.setAttribute('data-ready', 'failed');
  status.setAttribute('data-state', 'failed');
  const message = err instanceof Error ? err.message : String(err);
  status.textContent = `The playground could not run this: ${message.slice(0, 300)}`;
}

/* ------------------------------------------------------------------ */
/* The check, after a pause in typing                                  */
/* ------------------------------------------------------------------ */

let pause: ReturnType<typeof setTimeout> | undefined;

function edited(): void {
  if (pause !== undefined) clearTimeout(pause);
  pause = setTimeout(() => void checkNow(), PAUSE_MS);
}

async function checkNow(): Promise<void> {
  pause = undefined;
  const text = editor.text();
  if (sample === undefined) return;
  if (text.length > MAX_DOCUMENT) {
    setFindings('too-large', `This document is ${Math.round(text.length / 1000)} KB, longer than the playground checks and runs (${MAX_DOCUMENT / 1_000_000} MB). The last good app keeps running.`, []);
    editor.setMarks([]);
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    const reading = readJson(text, false);
    const starts = lineStarts(text);
    const error = reading.error ?? { offset: 0, message: err instanceof Error ? err.message : 'this is not JSON' };
    const at = placeOf(starts, error.offset);
    setFindings('not-json', `Not JSON from line ${at.line + 1}, column ${at.column + 1}. The last good app keeps running.`, []);
    editor.setMarks([{ line: at.line, tone: 'danger', column: at.column }]);
    root.setAttribute('data-check', 'not-json');
    listStop(error.offset, error.message, at.line);
    return;
  }
  const m = await engine;
  if (text !== editor.text()) return;
  const checked = m.checkDocument(parsed, sample);
  root.setAttribute('data-check-ms', checked.ms.toFixed(1));
  showOutline(parsed);
  showFindings(checked, text, false);
  if (checked.ok && checked.linked !== undefined) {
    lastGood = { definition: parsed, checked };
    manifest = undefined;
    if (state.face === 'agent') drawAgent();
    await restart({ fresh: false });
  }
}

function setFindings(stateName: string, line: string, items: HTMLElement[]): void {
  status.setAttribute('data-state', stateName);
  status.textContent = line;
  findings.replaceChildren(...items);
  findings.hidden = items.length === 0;
  root.setAttribute('data-check', stateName);
}

function listStop(offset: number, message: string, line: number): void {
  const item = h('button', { class: 'oadpg-finding', attrs: { type: 'button', 'data-severity': 'error', 'data-line': String(line + 1) }, on: { click: () => editor.goTo(offset) } },
    icon('error'),
    h('span', null, h('span', { class: 'oadpg-finding-code' }, 'not JSON'), h('span', { class: 'oadpg-finding-text' }, `Where the text stops being JSON: ${message}.`)),
    h('span', { class: 'oadpg-finding-place' }, `line ${line + 1}`),
  );
  findings.replaceChildren(h('ul', null, h('li', null, item)));
  findings.hidden = false;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Says what the check found: one line, and each finding with its code, its words and its place, errors apart from warnings. */
function showFindings(checked: Checked, text: string, asCame: boolean): void {
  const errors = checked.diagnostics.filter((d) => d.severity === 'error');
  const warnings = checked.diagnostics.filter((d) => d.severity !== 'error');
  const reading = checked.diagnostics.length > 0 ? readJson(text) : undefined;
  const starts = lineStarts(text);
  const marks: LineMark[] = [];
  const item = (d: (typeof checked.diagnostics)[number]): HTMLElement => {
    const span: Span | undefined = reading === undefined ? undefined : spanOf(reading.spans, d.pointer);
    const offset = span === undefined ? 0 : (span.name ?? span.start);
    const line = placeOf(starts, offset).line;
    marks.push({ line, tone: d.severity === 'error' ? 'danger' : 'warning' });
    return h('li', null, h('button', {
      class: 'oadpg-finding',
      attrs: { type: 'button', 'data-severity': d.severity, 'data-code': d.code, 'data-line': String(line + 1), title: d.pointer === '' ? 'The whole document' : d.pointer },
      on: { click: () => editor.goTo(offset) },
    },
      icon(d.severity === 'error' ? 'error' : 'warning'),
      h('span', null, h('span', { class: 'oadpg-finding-code' }, d.code), h('span', { class: 'oadpg-finding-text' }, d.message)),
      h('span', { class: 'oadpg-finding-place' }, `line ${line + 1}`),
    ));
  };
  const items: HTMLElement[] = [];
  if (errors.length > 0) items.push(h('h3', { class: 'oadpg-findings-head' }, plural(errors.length, 'Error', 'Errors')), h('ul', null, errors.slice(0, 200).map(item)));
  if (warnings.length > 0) items.push(h('h3', { class: 'oadpg-findings-head' }, plural(warnings.length, 'Warning', 'Warnings')), h('ul', null, warnings.slice(0, 200).map(item)));
  const counted = [errors.length > 0 ? plural(errors.length, 'error', 'errors') : '', warnings.length > 0 ? plural(warnings.length, 'warning', 'warnings') : ''].filter((x) => x !== '').join(' and ');
  let line: string;
  let name: string;
  if (!checked.ok) {
    name = 'fails';
    line = `Does not pass the check: ${counted}. The last good app keeps running.`;
  } else if (warnings.length > 0) {
    name = 'warnings';
    line = asCame ? `The sample passes the check, with ${counted}.` : `Passes the check, with ${counted}. The app started again with fresh sample data.`;
  } else {
    name = 'passes';
    line = asCame ? 'The sample passes the check. Edit it and pause: the check runs again.' : 'Passes the check. The app started again with fresh sample data.';
  }
  setFindings(name, line, items);
  editor.setMarks(marks);
}

function showOutline(parsed: unknown): void {
  const text = editor.text();
  const entries = outlineOf(parsed);
  const reading = readJson(text);
  const chips = entries.map((o) => {
    const span = reading.spans.get(o.pointer);
    return h('button', { class: 'oadpg-chip', attrs: { type: 'button', 'data-part': o.label, title: `Go to ${o.label}` }, on: { click: () => editor.goTo(span?.name ?? span?.start ?? 0) } }, o.label, o.count === null ? null : h('span', { class: 'oadpg-count' }, String(o.count)));
  });
  outline.replaceChildren(h('span', { class: 'oadpg-outline-label' }, 'Go to'), ...chips);
}

function undoToSample(): void {
  if (original === '' || editor.text() === original) return;
  editor.replaceAll(original);
  if (pause !== undefined) clearTimeout(pause);
  void checkNow();
}

let saidTimer: ReturnType<typeof setTimeout> | undefined;
function sayDone(text: string): void {
  said.textContent = text;
  if (saidTimer !== undefined) clearTimeout(saidTimer);
  saidTimer = setTimeout(() => {
    said.textContent = '';
  }, 2500);
}

async function copy(): Promise<void> {
  const text = editor.text();
  try {
    await navigator.clipboard.writeText(text);
    sayDone('Copied');
  } catch {
    editor.textarea.focus();
    editor.textarea.select();
    const ok = (doc as Document & { execCommand(c: string): boolean }).execCommand('copy');
    sayDone(ok ? 'Copied' : 'Select the text and copy it with your keyboard');
  }
}

function save(): void {
  const name = state.sample?.name ?? state.unlisted ?? 'app';
  const url = URL.createObjectURL(new Blob([editor.text()], { type: 'application/json' }));
  const a = doc.createElement('a');
  a.setAttribute('href', url);
  a.setAttribute('download', `${name}.oad.json`);
  shadow.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  sayDone('Saved');
}

/* ------------------------------------------------------------------ */
/* The other faces                                                     */
/* ------------------------------------------------------------------ */

let textFrame = 0;
function scheduleText(): void {
  if (textFrame !== 0) return;
  textFrame = requestAnimationFrame(() => {
    textFrame = 0;
    drawText();
  });
}

function drawText(): void {
  if (surface === undefined) {
    textScreen.textContent = 'The app is not running.';
    return;
  }
  void engine.then((m) => {
    if (surface !== undefined) textScreen.textContent = m.textFace(surface);
  });
}

/** A JSON Schema type in words. */
function typeWords(schema: Record<string, unknown>): string {
  const t = schema['type'];
  const kinds = Array.isArray(t) ? t : typeof t === 'string' ? [t] : [];
  const any = Array.isArray(schema['anyOf']) ? (schema['anyOf'] as Record<string, unknown>[]).map(typeWords) : [];
  const words: Record<string, string> = { string: 'text', number: 'number', integer: 'whole number', boolean: 'yes or no', array: 'list', object: 'record', null: 'nothing' };
  const all = [...kinds.map((k) => words[String(k)] ?? String(k)), ...any];
  if (Array.isArray(schema['enum'])) return `one of ${(schema['enum'] as unknown[]).map((v) => JSON.stringify(v)).join(', ')}`;
  return all.length === 0 ? 'any value' : [...new Set(all)].join(' or ');
}

function drawAgent(): void {
  const linked = lastGood?.checked.linked;
  if (linked === undefined) {
    agentBody.replaceChildren(h('p', { class: 'oadpg-empty' }, 'The document does not pass the check yet.'));
    return;
  }
  void engine.then((m) => {
    manifest ??= m.agentFace(linked);
    const tools = manifest.tools;
    const hasAgent = (lastGood?.definition as { surfaces?: { agent?: unknown } } | undefined)?.surfaces?.agent !== undefined;
    const items = tools.map((t) => {
      const props = (t.inputSchema['properties'] ?? {}) as Record<string, Record<string, unknown>>;
      const required = new Set(Array.isArray(t.inputSchema['required']) ? (t.inputSchema['required'] as string[]) : []);
      const rows = Object.entries(props).flatMap(([name, p]) => [
        h('dt', null, name, h('span', null, `${typeWords(p)}${required.has(name) ? ', needed' : ''}`)),
        h('dd', null, typeof p['description'] === 'string' ? p['description'] : '', p['default'] !== undefined ? ` Without it: ${JSON.stringify(p['default'])}.` : ''),
      ]);
      return h('li', { class: 'oadpg-tool', attrs: { 'data-tool': t.name } },
        h('div', { class: 'oadpg-tool-head' }, h('h3', { class: 'oadpg-tool-name' }, t.name), t.confirm ? h('span', { class: 'oadpg-pill' }, 'A person confirms it') : null),
        h('p', { class: 'oadpg-tool-text' }, t.description),
        t.conditions === undefined ? null : h('p', { class: 'oadpg-tool-when' }, `Only when ${t.conditions}`),
        rows.length === 0 ? h('p', { class: 'oadpg-none' }, 'It takes no input.') : h('dl', { class: 'oadpg-inputs' }, rows),
      );
    });
    agentBody.replaceChildren(h('div', { class: 'oadpg-face-parts' },
      h('p', { class: 'oadpg-face-lead' }, hasAgent
        ? 'What an agent is offered, from the same definition: each action of the agent surface as a tool, with its description and its input. A host gives these to a model as they are.'
        : 'This app has no agent surface, so an agent is offered nothing. A definition that declares one offers its actions here as tools.'),
      manifest.instructions === undefined ? null : h('p', { class: 'oadpg-said-by' }, h('span', null, 'The app’s instructions to agents'), manifest.instructions),
      tools.length === 0 ? null : h('ul', { class: 'oadpg-tools' }, items),
    ));
  });
}

/* ------------------------------------------------------------------ */
/* The address                                                         */
/* ------------------------------------------------------------------ */

addEventListener('popstate', () => {
  const name = params().get('example') ?? SAMPLES[0]?.name;
  if (name === undefined || name === (state.sample?.name ?? state.unlisted)) return;
  void choose(name, false);
});
addEventListener('pagehide', () => void stop());

/* ------------------------------------------------------------------ */
/* Start                                                               */
/* ------------------------------------------------------------------ */

setWidth('wide');
modeGroup.set(appMode());
applyLayout();
syncWindows();
const first = state.unlisted ?? state.sample?.name;
if (first === undefined) failed(new Error('there are no samples'));
else void choose(first, false);

/** For a check of the page: the editor, with its own measures of what a keystroke costs. */
(host as HTMLElement & { oadPlayground?: unknown }).oadPlayground = { editor };
