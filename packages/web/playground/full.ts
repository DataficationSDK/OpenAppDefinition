/**
 * The full playground: a visitor chooses a sample, or starts from a
 * document of their own, sees the real app running in the real host beside
 * the one document that describes it, edits the document and sees the
 * check's findings and the app change as they type.
 * Everything runs in the page: the check, the runtime with the sample's
 * data, the shell and the painter (in a frame of the page for each person,
 * the window a person would have), and the code worker. Nothing is sent
 * anywhere, and nothing is asked of another web address.
 *
 * This module draws the frame, the list of samples and the editor as soon as
 * it arrives; the runtime, the shell and the check arrive in another
 * (`engine.ts`), fetched beside it, and the code worker only when an app
 * runs code.
 *
 * A document of the visitor's own (`?example=own`, the first entry of the
 * list) starts from an empty editor and an invitation to paste a document
 * or choose a file; it is read in the page, checked as every change is
 * checked, and run with no sample data. The document is kept in this
 * page's memory only, while the page is open, and never put in the address.
 *
 * The pictures a definition carries never reach the editor: wherever a
 * document comes in (a sample, a file, a paste), their data is taken out of
 * its text and the bytes are kept beside the editor, by digest, for as long
 * as the document is open (`pictures.ts`, `picture-bytes.ts`). The app runs
 * from the text with the pictures kept, and Save puts them back in.
 *
 * How a page embeds it: everything is drawn in the shadow root of the
 * first `oad-playground` element of the page without `show="app"`; every file is addressed from this
 * module's own address; the colour mode follows `data-theme` on the page's
 * `<html>` when it is set, the system's otherwise; `?example=<name>` chooses
 * the sample and is kept in step when the visitor chooses another.
 * `?people=2` opens a second person beside the first, for a sample about
 * more than one person.
 */
import { iconElement } from '../src/controls/icons.ts';
import { Editor } from './editor.ts';
import type { LineMark } from './editor.ts';
import { lineStarts, outlineOf, placeOf, readJson, spanOf } from './json.ts';
import type { Span } from './json.ts';
import { DEFAULT_PEOPLE, OWN } from './samples.ts';
import { SAMPLES, SAMPLE_NAME, applyRootMode, baseStyles, e, fullHost, heldWords, here, onPageMode, pageMode as modeOfPage, windowDocument, windowStyles } from './common.ts';
import { MAX_FILE, MAX_TEXT, counted, findingsText, hasVisual, notADefinition } from './reading.ts';
import { carriesWords, hasPictureData, pastedWords, pictureFindings, pictureKey, withoutDataText } from './pictures.ts';
import type { PictureProblem } from './pictures.ts';
import type { FindingLine } from './reading.ts';
import type { Mode } from './common.ts';
import type { SampleEntry, SamplePerson } from './samples.ts';
import STYLES from './ui.css';
import type * as EngineModule from './engine.ts';
import type { Checked, Memory, Running, Sample } from './engine.ts';
import type { ResolvedSurface } from '@openappdefinition/view';
import type { AgentManifest } from '@openappdefinition/inspect';

type Width = 'wide' | 'tablet' | 'phone';
type Layout = 'wide' | 'split' | 'narrow';
type Face = 'app' | 'document' | 'text' | 'agent';

/** How long after the last keystroke the check runs. */
const PAUSE_MS = 450;
const WIDTHS: Record<Exclude<Width, 'wide'>, number> = { tablet: 768, phone: 390 };

const doc = document;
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
  sidebar: 'M4 4h16v16H4zM9.5 4v16M6 8h1.5M6 11h1.5',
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

const host = fullHost();
const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
const sheet = new CSSStyleSheet();
sheet.replaceSync(STYLES);
shadow.adoptedStyleSheets = [baseStyles(), sheet];

const params = (): URLSearchParams => new URLSearchParams(location.search);
const asked = params().get('mode');
/** The page's colour mode: `data-theme` on its `<html>` when set, `?mode=` on the playground's own page, the system's otherwise. */
const pageMode = (): Mode => modeOfPage(asked);

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

const state = {
  sample: (SAMPLES.find((x) => x.name === params().get('example')) ?? SAMPLES[0]) as SampleEntry | undefined,
  /** A sample named by the address that the list does not hold (this package's own fixtures). */
  unlisted: undefined as string | undefined,
  /** The entry for a document of the visitor's own is chosen. */
  own: params().get('example') === OWN,
  width: 'wide' as Width,
  appMode: undefined as Mode | undefined,
  together: params().get('people') === '2',
  /** `?developer=1`: App info has its developer part (the resolution report and the host's own log). */
  developer: params().get('developer') === '1',
  layout: 'split' as Layout,
  face: 'document' as Face,
  drawer: false,
  /** The docked list of samples is collapsed to a strip of icons; kept for the visit, across samples and restarts. */
  strip: false,
};
{
  const name = params().get('example');
  if (state.own) state.sample = undefined;
  else if (name !== null && state.sample?.name !== name && SAMPLE_NAME.test(name)) state.unlisted = name;
}

/* ------------------------------------------------------------------ */
/* The frame of the page                                               */
/* ------------------------------------------------------------------ */

const root = h('div', { class: 'oadpg', attrs: { 'data-state': 'loading' } });
shadow.append(root);

function applyMode(): void {
  applyRootMode(root, pageMode());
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

/** The entry of the list for a document of the visitor's own: first, as the way in for a person who arrives with a document. */
const OWN_ENTRY: SampleEntry = { name: OWN, title: 'Your own document', icon: 'upload', line: 'Paste a definition, or choose a file: it is checked and run here, and sent nowhere.' };

/** Collapses the docked list to a strip of icons, and opens it again; the button keeps the focus. */
const stripButton = h('button', { class: ['oadpg-btn', 'oadpg-btn--quiet', 'oadpg-btn--icon', 'oadpg-strip-button'], attrs: { type: 'button', 'aria-expanded': 'true', 'aria-label': 'Collapse the list of samples', title: 'Collapse the list of samples' }, on: { click: () => setStrip(!state.strip) } }, icon('sidebar'));

function setStrip(on: boolean): void {
  state.strip = on;
  root.setAttribute('data-rail', on ? 'strip' : 'list');
  const words = on ? 'Show the list of samples' : 'Collapse the list of samples';
  stripButton.setAttribute('aria-expanded', on ? 'false' : 'true');
  stripButton.setAttribute('aria-label', words);
  stripButton.title = words;
  hideHint();
}

/* In the strip a sample is its icon alone: its name is its accessible name, and shows beside it while the pointer or the focus is on it. */
const hint = h('div', { class: 'oadpg-hint', attrs: { 'aria-hidden': 'true', hidden: true } });
function showHint(link: HTMLElement): void {
  if (!state.strip || state.layout !== 'wide' || !rail.contains(link)) return;
  const r = link.getBoundingClientRect();
  const box = root.getBoundingClientRect();
  hint.textContent = link.querySelector('.oadpg-sample-name')?.textContent ?? '';
  hint.style.setProperty('--pg-hint-x', `${Math.round(r.right - box.left + 6)}px`);
  hint.style.setProperty('--pg-hint-y', `${Math.round(r.top - box.top + r.height / 2)}px`);
  hint.hidden = false;
}
function hideHint(): void {
  hint.hidden = true;
}

const sampleLinks: HTMLElement[] = [];
function sampleRail(inDrawer: boolean): HTMLElement {
  const close = inDrawer ? h('button', { class: ['oadpg-btn', 'oadpg-btn--quiet', 'oadpg-btn--icon'], attrs: { type: 'button', 'aria-label': 'Close the list of samples' }, on: { click: () => setDrawer(false) } }, icon('close')) : null;
  // An entry of another kind than the samples: above their list, apart from it.
  const own = sampleLink(OWN_ENTRY, () => setDrawer(false));
  own.classList.replace('oadpg-sample', 'oadpg-own');
  sampleLinks.push(own);
  const list = h('ul', { class: 'oadpg-samples' }, SAMPLES.map((x) => {
    const link = sampleLink(x, () => setDrawer(false));
    sampleLinks.push(link);
    return h('li', null, link);
  }));
  return h('nav', { class: 'oadpg-rail', attrs: { 'aria-label': 'Samples' } },
    h('div', { class: 'oadpg-rail-head' }, h('h2', { class: 'oadpg-rail-title' }, 'Samples'), close ?? h('span', { class: 'oadpg-rail-count' }, `${SAMPLES.length} apps`), inDrawer ? null : stripButton),
    h('div', { class: 'oadpg-own-place' }, own),
    list,
    h('p', { class: 'oadpg-rail-foot' }, 'Each sample is one definition, run here by the reference host with sample data.'),
  );
}

const rail = sampleRail(false);
for (const link of rail.querySelectorAll<HTMLElement>('.oadpg-sample, .oadpg-own')) {
  link.addEventListener('pointerenter', () => showHint(link));
  link.addEventListener('pointerleave', () => hideHint());
  link.addEventListener('focus', () => {
    if (link.matches(':focus-visible')) showHint(link);
  });
  link.addEventListener('blur', () => hideHint());
}
rail.querySelector('.oadpg-samples')?.addEventListener('scroll', () => hideHint());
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
/* In place of the app, for a document of the visitor's own that has not passed the check yet: how to bring one in, and what runs here. */
const fileInput = h('input', { class: 'oadpg-file-input', attrs: { type: 'file', accept: '.json,application/json,text/plain' } }) as HTMLInputElement;
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (file !== undefined) void readFile(file);
});
const toDocument = h('button', { class: ['oadpg-btn', 'oadpg-to-document'], attrs: { type: 'button' }, on: { click: () => { setFace('document', false); editor.textarea.focus(); } } }, icon('document'), words('Paste into the document'));
const inviteLine = h('p', { class: 'oadpg-invite-line' });
const invite = h('div', { class: 'oadpg-invite', attrs: { hidden: true, role: 'group', 'aria-labelledby': 'oadpg-invite-title', 'aria-describedby': 'oadpg-invite-text' } },
  h('h2', { class: 'oadpg-invite-title', attrs: { id: 'oadpg-invite-title' } }, 'Run a document of your own'),
  h('p', { class: 'oadpg-invite-text', attrs: { id: 'oadpg-invite-text' } }, 'Paste an app definition into the document, or choose a file from this computer, or drop one on the document. It is read in this page and sent nowhere. It is checked as it arrives, and the app starts here once it passes.'),
  h('div', { class: 'oadpg-invite-actions' }, h('label', { class: ['oadpg-btn', 'oadpg-btn--accent', 'oadpg-file'] }, icon('file'), words('Choose a file'), fileInput), toDocument),
  inviteLine,
  h('p', { class: 'oadpg-invite-note' }, 'It runs here with no sample data: records and files start empty and last until the app starts again, notifications show inside the app, and timed rules run while it is open. Requests to the web are refused, and a catalog or design system the playground does not hold is reported as missing.'),
);
const stage = h('section', { class: 'oadpg-stage', attrs: { id: 'oadpg-panel-app', role: 'region', 'aria-label': 'The app' } }, frames, invite, h('div', { class: 'oadpg-stage-note' }, stageNote));

/* The document. */
const helpId = 'oadpg-editor-help';
// The words said after a press share the line with the privacy sentence when they fit beside it, and go under it otherwise (ui.css).
const privateLine = h('p', { class: 'oadpg-private', attrs: { id: 'oadpg-private' } }, icon('lock'), h('span', { class: 'oadpg-private-words' }, h('span', { class: 'oadpg-private-sentence' }, 'This document stays in this tab and is sent nowhere.'), h('span', { class: 'oadpg-said', attrs: { role: 'status' } })));
const said = privateLine.querySelector('.oadpg-said') as HTMLElement;
/* What the document carries, and what happened to the pictures of a paste: one quiet line, empty when there is nothing to say. */
const carriesWhat = h('span', { class: 'oadpg-carries-what' });
const pastedLine = h('span', { class: 'oadpg-pasted', attrs: { role: 'status' } });
const carriesLine = h('p', { class: 'oadpg-carries', attrs: { hidden: true } }, icon('image'), carriesWhat, pastedLine);
const help = h('span', { class: 'oadpg-label', attrs: { id: helpId } }, 'JSON. Tab and Shift+Tab indent. Press Escape and then Tab to leave the editor. The check runs after a pause in typing.');
const editor = new Editor(e, { label: 'The definition', describedBy: `${helpId} oadpg-private`, onChange: () => edited(), onSave: () => save() });
/** A paste is checked at once, so that the data of a picture in it leaves the text before the page is drawn again. */
let pasting = false;
editor.textarea.addEventListener('paste', () => {
  pasting = true;
});
const outline = h('nav', { class: 'oadpg-outline', attrs: { 'aria-label': 'Parts of the document' } });
const status = h('p', { class: 'oadpg-status', attrs: { role: 'status', 'aria-live': 'polite', 'data-state': 'waiting' } }, 'Loading the sample…');
const findings = h('div', { class: 'oadpg-findings', attrs: { hidden: true } });
let findingLines: FindingLine[] = [];
const copyFindingsButton = h('button', { class: ['oadpg-btn', 'oadpg-btn--quiet', 'oadpg-copy-findings'], attrs: { type: 'button', hidden: true, title: 'Copy the findings as text, each with its line and its code, to paste to whoever wrote the document' }, on: { click: () => void copyFindings() } }, icon('copy'), words('Copy the findings'));
const check = h('div', { class: 'oadpg-check' }, h('div', { class: 'oadpg-check-head' }, status, copyFindingsButton), findings);

const undoButton = h('button', { class: ['oadpg-btn', 'oadpg-btn--quiet', 'oadpg-btn--icon'], attrs: { type: 'button', title: 'Undo to the sample: the document as it came', 'aria-label': 'Undo to the sample' }, on: { click: () => undoToSample() } }, icon('undo'));
const copyButton = h('button', { class: ['oadpg-btn', 'oadpg-btn--quiet', 'oadpg-btn--icon'], attrs: { type: 'button', title: 'Copy the document', 'aria-label': 'Copy the document' }, on: { click: () => void copy() } }, icon('copy'));
const saveButton = h('button', { class: ['oadpg-btn', 'oadpg-btn--quiet', 'oadpg-btn--icon'], attrs: { type: 'button', title: 'Save the document as a file', 'aria-label': 'Save the document as a file' }, on: { click: () => save() } }, icon('download'));
const docActions = h('div', { class: 'oadpg-doc-actions' }, undoButton, copyButton, saveButton);
const narrowActions = h('div', { class: 'oadpg-narrow-actions' });

const documentPanel = h('div', { class: 'oadpg-panel', attrs: { id: 'oadpg-panel-document', role: 'tabpanel', 'aria-labelledby': 'oadpg-tab-document' } }, h('div', { class: 'oadpg-docbar' }, outline, narrowActions), editor.element, check, carriesLine, privateLine, help);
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
root.append(rail, main, drawer, hint);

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
    hideHint();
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
  // Narrower than a tablet, the app already has a phone's width: there is no width to choose, and the bar keeps to one row without the choice.
  const rootWidth = root.getBoundingClientRect().width;
  const small = rootWidth > 0 && rootWidth < 560;
  widthGroup.element.hidden = small;
  if (small && state.width !== 'wide') {
    setWidth('wide');
    return;
  }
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
onPageMode(() => pageModeChanged());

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
/** The pictures of the document in the editor, by digest: kept beside the editor for as long as the document is open. */
let held = new Map<string, Uint8Array>();
/** The pictures that came in with the document and were not kept, by asset name. */
let refused = new Map<string, PictureProblem>();
/** The engine once it has arrived, for saving at once, within the press that asked for it. */
let engineNow: typeof EngineModule | undefined;
void engine.then((m) => {
  engineNow = m;
}, () => undefined);

function setState(name: 'loading' | 'ready' | 'failed' | 'invite'): void {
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
  // A document of the visitor's own has no sample to go back to.
  undoButton.hidden = state.own;
  if (state.own) editor.textarea.setAttribute('placeholder', 'Paste an app definition here, or drop a file on it');
  else editor.textarea.removeAttribute('placeholder');
}

/** Chooses a sample, or the entry for a document of the visitor's own: loads it, puts its document in the editor and starts it, without reloading the page. */
async function choose(name: string, push: boolean): Promise<void> {
  // What the visitor wrote or pasted as their own document is kept while the page is open, for when they come back to it.
  if (state.own) keepOwn();
  const own = name === OWN;
  const listed = own ? undefined : SAMPLES.find((x) => x.name === name);
  state.own = own;
  state.sample = listed;
  state.unlisted = listed === undefined && !own ? name : undefined;
  if (state.together && !twoPeople()) state.together = false;
  if (push) {
    const url = new URL(location.href);
    url.searchParams.set('example', name);
    if (!state.together) url.searchParams.delete('people');
    if (url.href !== location.href) history.pushState({ oadExample: name }, '', url.href);
  }
  showSample(own ? OWN_ENTRY : listed, own ? OWN_ENTRY.title : (listed?.title ?? name));
  if (own) return chooseOwn();
  ownStage(false);
  const mine = ++generation;
  leaveStart();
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
    // The sample's pictures are taken out of its definition and kept beside the editor, which shows each as its entry.
    const taken = m.takePictures(loaded.definition);
    const definition = taken.definition;
    held = taken.bytes;
    refused = new Map(taken.problems.map((p) => [pictureKey(p), p]));
    original = `${JSON.stringify(definition, null, 2)}\n`;
    editor.setText(original);
    setPasted('');
    const title = m.shownName(definition);
    if (listed === undefined && title !== undefined) showSample(undefined, title);
    memory = m.freshMemory();
    lastGood = undefined;
    const checked = withPictureFindings(m.checkDocument(definition, loaded), definition);
    root.setAttribute('data-check-ms', checked.ms.toFixed(1));
    showOutline(definition);
    showCarries(definition);
    showFindings(checked, original, true);
    if (checked.ok && checked.linked !== undefined) {
      lastGood = { definition, checked };
      manifest = undefined;
      await startRunning(m, mine, undefined);
    }
  }).catch((err: unknown) => failed(err));
}

/** The entry for a document of the visitor's own: the editor holds what they had there before in this visit, empty at first, and the invitation stands in place of the app until a document passes the check. */
async function chooseOwn(): Promise<void> {
  const mine = ++generation;
  leaveStart();
  await serial(async () => {
    if (mine !== generation) return;
    await stop();
    sample = undefined;
    lastGood = undefined;
    manifest = undefined;
    original = '';
    held = ownHeld;
    refused = ownRefused;
    editor.setText(ownText);
    setPasted('');
    showCarries(null);
    showOutline(null);
    ownStage(true);
    setState('loading');
    const m = await engine;
    const own = await m.ownSample();
    if (mine !== generation) return;
    sample = own;
    memory = m.freshMemory();
    setState('invite');
  }).catch((err: unknown) => failed(err));
  if (mine !== generation) return;
  if (pause !== undefined) clearTimeout(pause);
  await checkNow();
}

/** The start still opening (asking its permission sheet, say), which leaving it ends at once. */
let starting: AbortController | undefined;
function leaveStart(): void {
  starting?.abort();
  starting = undefined;
}

async function stop(): Promise<void> {
  const r = running;
  running = undefined;
  surface = undefined;
  if (r !== undefined) await r.dispose();
}

async function startRunning(m: typeof EngineModule, mine: number, start: string | undefined): Promise<void> {
  if (sample === undefined || lastGood === undefined || memory === undefined || lastGood.checked.linked === undefined) return;
  if (state.own) ownStage(false);
  syncWindows();
  const people = peopleOf(state.sample);
  for (const w of windows) w.waiting.hidden = true;
  const docs = await Promise.all(windows.slice(0, windows.length).map((w) => windowDocument(w, appMode())));
  if (mine !== generation) return;
  const directory = state.sample?.people ?? DEFAULT_PEOPLE;
  const leave = new AbortController();
  starting = leave;
  let started: Running;
  try {
    started = await m.run({
      frames: docs.map((d, i) => ({ document: d, person: people[i] as SamplePerson })),
      definition: lastGood.definition,
      pictures: m.pictureSource(held),
      linked: lastGood.checked.linked,
      sample,
      mode: appMode(),
      ...(start === undefined ? {} : { start }),
      memory,
      developer: state.developer,
      people: [...directory],
      onHeld: (what, detail) => note(heldWords(what, detail)),
      onSurface: (s) => {
        surface = s;
        root.setAttribute('data-view', s.views[s.views.length - 1]?.view ?? '');
        if (state.face === 'text') scheduleText();
      },
      onCodeRun: () => {
        codeRuns++;
        root.setAttribute('data-code-runs', String(codeRuns));
      },
      signal: leave.signal,
    });
  } catch (err) {
    // A start the visitor left is ended by the engine, its question unanswered; only another failure is said.
    if (leave.signal.aborted || err instanceof m.Superseded) return;
    throw err;
  } finally {
    if (starting === leave) starting = undefined;
  }
  if (mine !== generation) {
    // Superseded while it opened: disposed, never left running unseen.
    await started.dispose();
    return;
  }
  running = started;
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
  leaveStart();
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
  if (pasting) {
    pasting = false;
    pause = undefined;
    void checkNow();
    return;
  }
  pause = setTimeout(() => void checkNow(), PAUSE_MS);
}

async function checkNow(): Promise<void> {
  pause = undefined;
  const text = editor.text();
  if (sample === undefined) return;
  if (state.own) ownText = text;
  if (state.own && text.trim() === '') {
    setFindings('empty', 'Waiting for a document: paste one into the editor, or choose a file.', []);
    editor.setMarks([]);
    showCarries(null);
    return;
  }
  if (text.length > MAX_FILE) {
    setFindings('too-large', `This text is ${counted(text.length)} characters, longer than the playground reads: ${counted(MAX_FILE)}, a definition of up to ${counted(MAX_TEXT)} characters written with indentation, and the data of its pictures. ${keeps()}`, []);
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
    setFindings('not-json', `Not JSON from line ${at.line + 1}, column ${at.column + 1}. ${keeps()}`, []);
    editor.setMarks([{ line: at.line, tone: 'danger', column: at.column }]);
    root.setAttribute('data-check', 'not-json');
    listStop(error.offset, error.message, at.line, at.column);
    return;
  }
  // A document of the visitor's own may be any JSON at all: one that is not an app definition is said to be so, plainly, before the check.
  const not = state.own ? notADefinition(parsed) : undefined;
  if (not !== undefined) {
    setFindings('not-definition', `${not} ${keeps()}`, []);
    editor.setMarks([]);
    showOutline(null);
    return;
  }
  const m = await engine;
  if (text !== editor.text()) return;
  if (hasPictureData(parsed)) {
    // A paste brought pictures: their data leaves the text, and they are kept beside it.
    const brought = bringIn(m, text, parsed, false);
    editor.setText(brought.text);
    if (state.own) ownText = brought.text;
    setPasted(pastedWords(brought.kept, brought.refused));
    return checkNow();
  }
  showCarries(parsed);
  const over = m.beyondHosts(parsed);
  if (over !== undefined) {
    setFindings('too-large', `This definition is more than every host accepts, so the playground does not check or run it. ${over}. ${keeps()}`, []);
    editor.setMarks([]);
    showOutline(parsed);
    return;
  }
  const checked = withPictureFindings(m.checkDocument(parsed, sample), parsed);
  root.setAttribute('data-check-ms', checked.ms.toFixed(1));
  showOutline(parsed);
  showFindings(checked, text, false);
  if (checked.ok && checked.linked !== undefined) {
    lastGood = { definition: parsed, checked };
    manifest = undefined;
    if (state.face === 'agent') drawAgent();
    if (state.own && !hasVisual(parsed)) {
      // Nothing to draw: the definition passes, and what it offers an agent is still shown.
      await stop();
      ownStage(true, 'This definition passes the check but has no visual surface, so there is no app to draw here. The tab For an agent shows what it offers an agent.');
      return;
    }
    await restart({ fresh: false });
  }
}

/**
 * Takes the pictures out of a text that came in with their data: the bytes
 * that keep the rules are kept beside the editor by digest, the others are
 * remembered by name to be said as findings, and the text is given back
 * without any `data`, written as it was. `fresh` lets go of the pictures of
 * the document before, for a file that takes its place.
 */
function bringIn(m: typeof EngineModule, text: string, parsed: unknown, fresh: boolean): { text: string; kept: number; refused: number } {
  const taken = m.takePictures(parsed);
  if (fresh) {
    held = new Map();
    refused = new Map();
  }
  for (const [digest, bytes] of taken.bytes) held.set(digest, bytes);
  for (const p of taken.problems) refused.set(pictureKey(p), p);
  const out = withoutDataText(text, parsed) ?? `${JSON.stringify(taken.definition, null, 2)}\n`;
  return { text: out, kept: taken.bytes.size, refused: taken.problems.length };
}

/** The check's findings with those of the pictures: a document with a picture that came in and was not kept does not run, as no host would run it; one whose picture tells where it was taken runs, with a warning. */
function withPictureFindings(checked: Checked, doc: unknown): Checked {
  const extra = pictureFindings(doc, held, refused, engineNow?.locatedPictures(held));
  if (extra.length === 0) return checked;
  // A warning leaves the app running; an error does not.
  const ok = checked.ok && extra.every((d) => d.severity !== 'error');
  return { ...checked, ok, diagnostics: [...extra, ...checked.diagnostics] };
}

/** Says what the document carries, under the editor. */
function showCarries(doc: unknown): void {
  carriesWhat.textContent = carriesWords(doc, held);
  carriesLine.hidden = carriesWhat.textContent === '' && pastedLine.textContent === '';
}

/** Says what happened to the pictures of a paste, or nothing. */
function setPasted(text: string): void {
  pastedLine.textContent = text;
  carriesLine.hidden = carriesWhat.textContent === '' && pastedLine.textContent === '';
}

/** What goes on running while a document does not pass: the last good app, or, for a document of the visitor's own that never passed, nothing yet. */
function keeps(): string {
  if (lastGood !== undefined && running !== undefined) return 'The last good app keeps running.';
  return state.own ? 'The app starts once the document passes the check.' : 'The last good app keeps running.';
}

function setFindings(stateName: string, line: string, items: HTMLElement[], listed: FindingLine[] = []): void {
  status.setAttribute('data-state', stateName);
  status.textContent = line;
  findings.replaceChildren(...items);
  findings.hidden = items.length === 0;
  root.setAttribute('data-check', stateName);
  findingLines = listed;
  copyFindingsButton.hidden = listed.length === 0;
  // Where the app would be, the invitation says how the document stands, for a person on the app's tab of a narrow window.
  inviteLine.textContent = line;
}

function listStop(offset: number, message: string, line: number, column: number): void {
  const item = h('button', { class: 'oadpg-finding', attrs: { type: 'button', 'data-severity': 'error', 'data-line': String(line + 1) }, on: { click: () => editor.goTo(offset) } },
    icon('error'),
    h('span', null, h('span', { class: 'oadpg-finding-code' }, 'not JSON'), h('span', { class: 'oadpg-finding-text' }, `Where the text stops being JSON: ${message}.`)),
    h('span', { class: 'oadpg-finding-place' }, `line ${line + 1}`),
  );
  findings.replaceChildren(h('ul', null, h('li', null, item)));
  findings.hidden = false;
  findingLines = [{ line: line + 1, column: column + 1, severity: 'error', code: 'not JSON', message: `Where the text stops being JSON: ${message}.` }];
  copyFindingsButton.hidden = false;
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
  const listed: FindingLine[] = [];
  const item = (d: (typeof checked.diagnostics)[number]): HTMLElement => {
    const span: Span | undefined = reading === undefined ? undefined : spanOf(reading.spans, d.pointer);
    const offset = span === undefined ? 0 : (span.name ?? span.start);
    const line = placeOf(starts, offset).line;
    marks.push({ line, tone: d.severity === 'error' ? 'danger' : 'warning' });
    listed.push({ line: line + 1, severity: d.severity, code: d.code, message: d.message });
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
    line = `Does not pass the check: ${counted}. ${keeps()}`;
  } else if (warnings.length > 0) {
    name = 'warnings';
    line = asCame ? `The sample passes the check, with ${counted}.` : `Passes the check, with ${counted}. ${startedWith()}`;
  } else {
    name = 'passes';
    line = asCame ? 'The sample passes the check. Edit it and pause: the check runs again.' : `Passes the check. ${startedWith()}`;
  }
  setFindings(name, line, items, listed);
  editor.setMarks(marks);
}

/** What a passing change does to the app. */
function startedWith(): string {
  if (!state.own) return 'The app started again with fresh sample data.';
  return lastGood !== undefined && running !== undefined ? 'The app started again, with no sample data.' : 'The app starts, with no sample data.';
}

function showOutline(parsed: unknown): void {
  const text = editor.text();
  const entries = outlineOf(parsed);
  // Spans are read only when there is an outline to place.
  const reading = entries.length === 0 ? undefined : readJson(text);
  const chips = entries.map((o) => {
    const span = reading?.spans.get(o.pointer);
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
/** Says a short line beside the privacy line: done, in the tone of a success, or a caution in the tone of a warning. */
function sayDone(text: string, ms = 2500, tone?: 'warning'): void {
  said.textContent = text;
  if (tone === undefined) said.removeAttribute('data-tone');
  else said.setAttribute('data-tone', tone);
  if (saidTimer !== undefined) clearTimeout(saidTimer);
  saidTimer = setTimeout(() => {
    said.textContent = '';
  }, ms);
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

/** Copies the findings as text, each with its line and its code. Where the page may not write to the clipboard, the text is put where a person can select and copy it. */
async function copyFindings(): Promise<void> {
  const text = findingsText(findingLines);
  root.setAttribute('data-findings-text', String(text.length));
  try {
    await navigator.clipboard.writeText(text);
    sayDone('Copied the findings');
  } catch {
    const area = h('textarea', { class: 'oadpg-copy-area', attrs: { readonly: true, 'aria-label': 'The findings as text' } }) as HTMLTextAreaElement;
    area.value = text;
    findings.prepend(area);
    area.focus();
    area.select();
    const ok = (doc as Document & { execCommand(c: string): boolean }).execCommand('copy');
    sayDone(ok ? 'Copied the findings' : 'Select the findings and copy them with your keyboard');
    if (ok) area.remove();
  }
}

/* ------------------------------------------------------------------ */
/* A document of the visitor's own                                     */
/* ------------------------------------------------------------------ */

/** What the visitor had in the editor as their own document, kept in this page's memory while it is open, with its pictures. */
let ownText = '';
let ownHeld = new Map<string, Uint8Array>();
let ownRefused = new Map<string, PictureProblem>();

/** Keeps the visitor's own document, and its pictures, for when they come back to it. */
function keepOwn(): void {
  ownText = editor.text();
  ownHeld = held;
  ownRefused = refused;
}

/** Shows the invitation in place of the app, with a line of its own when given one, or the app. */
function ownStage(show: boolean, line?: string): void {
  invite.hidden = !show;
  if (show) stage.setAttribute('data-invite', '');
  else stage.removeAttribute('data-invite');
  if (line !== undefined) inviteLine.textContent = line;
}

/** Reads a file of this computer in the page, as the visitor's own document; it is sent nowhere. */
async function readFile(file: File): Promise<void> {
  if (!state.own) await choose(OWN, true);
  const name = file.name.length > 80 ? `${file.name.slice(0, 80)}…` : file.name;
  if (file.size > MAX_FILE) {
    setFindings('too-large', `The file ${name} is ${counted(file.size)} bytes, and the playground reads files up to ${counted(MAX_FILE)} bytes, a definition of up to ${counted(MAX_TEXT)} characters written with indentation and the data of its pictures, so it was not read. ${keeps()}`, []);
    editor.setMarks([]);
    return;
  }
  let text: string;
  try {
    text = await file.text();
  } catch {
    setFindings('failed', `The file ${name} could not be read. ${keeps()}`, []);
    return;
  }
  // A file is a new document: its pictures are taken out before its text reaches the editor, and those of the one before are let go.
  const m = await engine;
  held = new Map();
  refused = new Map();
  setPasted('');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (parsed !== undefined && notADefinition(parsed) === undefined && hasPictureData(parsed)) text = bringIn(m, text, parsed, true).text;
  editor.setText(text);
  if (pause !== undefined) clearTimeout(pause);
  await checkNow();
}

/** A file dropped on the document or on the invitation is read as the visitor's own; one dropped elsewhere in the playground is not opened by the browser in place of the page. */
function takesDrops(target: HTMLElement): void {
  const files = (ev: DragEvent): boolean => ev.dataTransfer?.types.includes('Files') === true;
  target.addEventListener('dragover', (ev) => {
    if (!files(ev)) return;
    ev.preventDefault();
    if (ev.dataTransfer !== null) ev.dataTransfer.dropEffect = 'copy';
    target.setAttribute('data-drop', '');
  });
  target.addEventListener('dragleave', (ev) => {
    if (ev.relatedTarget === null || !target.contains(ev.relatedTarget as Node)) target.removeAttribute('data-drop');
  });
  target.addEventListener('drop', (ev) => {
    target.removeAttribute('data-drop');
    const file = ev.dataTransfer?.files[0];
    if (file === undefined) return;
    ev.preventDefault();
    ev.stopPropagation();
    void readFile(file);
  });
}
takesDrops(editor.element);
takesDrops(invite);
root.addEventListener('dragover', (ev) => {
  if (ev.dataTransfer?.types.includes('Files') === true) ev.preventDefault();
});
root.addEventListener('drop', (ev) => {
  if (ev.dataTransfer?.types.includes('Files') === true) ev.preventDefault();
});

/**
 * Saves the document as a file (`fileToSave` of the engine). A document that
 * includes other apps is written as the one file that opens alone, with
 * copies of them in `included` from the documents the playground checks it
 * against, and the words after Save say what the file holds. A document that
 * carries pictures is written with each picture back in its entry (matched
 * by digest), `assets` last, indented as the playground writes a sample; an
 * entry whose picture is not held is written as it stands. Any other text is
 * saved as it is. The text in the editor does not change.
 */
function save(): void {
  // A sample keeps its own name, also after edits; a document of the visitor's own is named as a host's Download names the same app.
  const listed = state.sample?.name ?? state.unlisted;
  let text = editor.text();
  const name = listed !== undefined ? `${listed}.oad.json` : (engineNow?.ownFileName(text) ?? 'app.oad.json');
  let words = 'Saved';
  let warns = false;
  if (engineNow !== undefined) {
    const file = engineNow.fileToSave(text, sample?.registry, held, sample?.documents);
    text = file.text;
    words = engineNow.savedWords(file);
    warns = engineNow.savedWarns(file);
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = doc.createElement('a');
  a.setAttribute('href', url);
  a.setAttribute('download', name);
  shadow.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  // A longer line stays long enough to be read.
  sayDone(words, Math.max(2500, words.length * 70), warns ? 'warning' : undefined);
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
  if (name === undefined || name === (state.own ? OWN : (state.sample?.name ?? state.unlisted))) return;
  void choose(name, false);
});
addEventListener('pagehide', () => {
  leaveStart();
  void stop();
});

/* ------------------------------------------------------------------ */
/* Start                                                               */
/* ------------------------------------------------------------------ */

setWidth('wide');
setStrip(false);
modeGroup.set(appMode());
applyLayout();
syncWindows();
const first = state.own ? OWN : (state.unlisted ?? state.sample?.name);
if (first === undefined) failed(new Error('there are no samples'));
else void choose(first, false);

/** For a check of the page: the editor, with its own measures of what a keystroke costs, and how many apps are open in the page. */
(host as HTMLElement & { oadPlayground?: unknown }).oadPlayground = { editor, liveApps: async () => (await engine).liveApps() };
