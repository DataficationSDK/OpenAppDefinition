/**
 * The full playground. A visitor first sees an app running, large, with one
 * sentence saying what this place is, a row of samples to try (and the full
 * list behind "All N examples"), and beside the app one suggested change
 * that the playground makes for them on request. "Show the file" (or the
 * change) opens the working view: the app beside the one document that
 * describes it, where the visitor edits the document and sees the check's
 * findings and the app change as they type. On a narrow window the file
 * opens as a sheet over the app.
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
 * A document of the visitor's own (`?example=own`, "Paste your own", always
 * one press away) starts from an empty editor and an invitation to paste a document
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
 * the sample and is kept in step when the visitor chooses another, and
 * `?file=1` opens its file at once. `?people=2` opens a second person beside
 * the first, for a sample about more than one person. The page may give the
 * tiles of the full list their pictures (the attribute `pictures`) and the
 * frame its look (custom properties `--oadpg-*`, see the README).
 *
 * Remembered in this browser (`localStorage`), for the next visit without an
 * address that says otherwise: the last sample shown (`oad.playground.sample`)
 * and whether its file was open (`oad.playground.file`). Never a document,
 * never anything typed.
 */
import { iconElement } from '../src/controls/icons.ts';
import { Editor } from './editor.ts';
import type { LineMark } from './editor.ts';
import { lineStarts, outlineOf, placeOf, readJson, spanOf } from './json.ts';
import type { Span } from './json.ts';
import { DEFAULT_PEOPLE, FIRST_SAMPLE, OWN, RUNS_ON, RUNS_ON_OWN, SAMPLE_GROUPS, SAMPLE_ROW, offeredSamples } from './samples.ts';
import { SUGGESTIONS, afterWords, applySuggestion, beforeWords, madeWords } from './changes.ts';
import type { Applied, Suggestion } from './changes.ts';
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
import type { ResolvedSurface, ViewNode } from '@openappdefinition/view';
import type { AgentManifest } from '@openappdefinition/inspect';

type Width = 'wide' | 'tablet' | 'phone';
type Layout = 'split' | 'narrow';
type Face = 'document' | 'text' | 'agent';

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
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  sparkle: 'M12 3l1.8 4.7L18.5 9.5 13.8 11.3 12 16l-1.8-4.7L5.5 9.5l4.7-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z',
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

/** The sample the playground opens on: the one the address names, else the one last shown in this browser, else the first. */
const named = params().get('example');
const recalled = named === null ? recall('oad.playground.sample') : null;
const opening = named ?? (recalled !== null && SAMPLES.some((x) => x.name === recalled) ? recalled : FIRST_SAMPLE);

const state = {
  sample: (SAMPLES.find((x) => x.name === opening) ?? SAMPLES.find((x) => x.name === FIRST_SAMPLE) ?? SAMPLES[0]) as SampleEntry | undefined,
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
  /** The file is open: the working view. `?file=1` opens it, and so does a visit without an address after one that left it open. */
  file: params().get('file') === '1' || (named === null && recall('oad.playground.file') === 'open'),
};
{
  if (state.own) state.sample = undefined;
  else if (named !== null && state.sample?.name !== named && SAMPLE_NAME.test(named)) state.unlisted = named;
}
/** The last sample shown, which "Back to" returns to from a document of the visitor's own. */
let lastSample = state.sample?.name ?? FIRST_SAMPLE;

/* ------------------------------------------------------------------ */
/* The frame of the page                                               */
/* ------------------------------------------------------------------ */

const root = h('div', { class: 'oadpg', attrs: { 'data-state': 'loading', 'data-show': 'first' } });
shadow.append(root);

function applyMode(): void {
  applyRootMode(root, pageMode());
}
applyMode();

/** The samples a visitor is offered: in the row, in the full list and in its count. */
const OFFERED = offeredSamples(SAMPLES);

/** A link to a sample: a press chooses it in place, and a press with a modifier opens it in a new tab, as a link does. */
function sampleLink(x: SampleEntry, className: string, onPick: () => void, ...content: (Node | string | null)[]): HTMLElement {
  const url = new URL(location.href);
  url.searchParams.set('example', x.name);
  url.searchParams.delete('file');
  const a = h('a', {
    class: className,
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
  }, ...content);
  // An address of this page's own, with only the sample changed.
  a.setAttribute('href', url.href);
  return a;
}

/** Every link that names a sample, marked as current while it is shown. */
const sampleLinks: HTMLElement[] = [];

/* The opening: what this place is, and what to run. */
const rowLabel = h('span', { class: 'oadpg-try', attrs: { id: 'oadpg-try' } }, 'Try one');
const row = h('div', { class: 'oadpg-row', attrs: { role: 'group', 'aria-labelledby': 'oadpg-try' } });
for (const name of SAMPLE_ROW) {
  const x = OFFERED.find((y) => y.name === name);
  if (x === undefined) continue;
  const link = sampleLink(x, 'oadpg-choice', () => undefined, x.title);
  sampleLinks.push(link);
  row.append(link);
}
const allButton = h('button', { class: 'oadpg-all', attrs: { type: 'button', 'aria-haspopup': 'dialog' }, on: { click: () => openLibrary() } }, icon('grid'), `All ${OFFERED.length} examples`);
const ownButton = h('button', { class: ['oadpg-btn', 'oadpg-own-button'], attrs: { type: 'button', 'aria-pressed': 'false' }, on: { click: () => void (state.own ? choose(lastSample, true) : choose(OWN, true)) } }, icon('upload'), words('Paste your own'));
const intro = h('header', { class: 'oadpg-intro' },
  h('p', { class: 'oadpg-eyebrow' }, 'Playground'),
  h('h1', { class: 'oadpg-title' }, 'A real app, running here from one file. ', h('span', null, 'Use it, change it, or bring your own.')),
  h('div', { class: 'oadpg-picker' }, rowLabel, row, allButton, ownButton),
);

/* The full list: every sample offered, as tiles in groups, in a dialog. */
const libraryBody = h('div', { class: 'oadpg-library-body' });
const libraryClose = h('button', { class: 'oadpg-btn', attrs: { type: 'button' }, on: { click: () => closeLibrary(true) } }, 'Close');
const library = h('dialog', { class: 'oadpg-library', attrs: { 'aria-labelledby': 'oadpg-library-title', 'aria-describedby': 'oadpg-library-text' } },
  h('div', { class: 'oadpg-library-head' },
    h('div', null, h('h2', { class: 'oadpg-library-title', attrs: { id: 'oadpg-library-title' } }, 'All examples'), h('p', { attrs: { id: 'oadpg-library-text' } }, 'Each is one file, run here with sample data. Pick one to open it.')),
    libraryClose,
  ),
  libraryBody,
) as HTMLDialogElement;
/** The pictures the page gives for the tiles: the attribute `pictures`, an address with `{name}` and `{mode}` in it. */
const picturesOf = (name: string): string | undefined => {
  const pattern = host.getAttribute('pictures');
  if (pattern === null || pattern.trim() === '') return undefined;
  try {
    return new URL(pattern.replaceAll('{name}', encodeURIComponent(name)).replaceAll('{mode}', pageMode()), doc.baseURI).href;
  } catch {
    return undefined;
  }
};
const tilePictures: { img: HTMLImageElement; name: string }[] = [];
function tilePicture(x: SampleEntry): HTMLElement {
  const place = h('span', { class: 'oadpg-tile-picture', attrs: { 'aria-hidden': 'true' } });
  const fallback = (): void => {
    place.setAttribute('data-icon', '');
    place.replaceChildren(icon(x.icon ?? 'app'));
  };
  const src = picturesOf(x.name);
  if (src === undefined) {
    fallback();
    return place;
  }
  const img = h('img', { attrs: { alt: '', loading: 'lazy', decoding: 'async' } }) as HTMLImageElement;
  // The page's own address for the picture, which its Content Security Policy governs.
  img.setAttribute('src', src);
  img.addEventListener('error', () => fallback(), { once: true });
  tilePictures.push({ img, name: x.name });
  place.append(img);
  return place;
}
let libraryFrom: HTMLElement | null = null;
for (const g of SAMPLE_GROUPS) {
  const members = OFFERED.filter((x) => x.group === g.group);
  if (members.length === 0) continue;
  libraryBody.append(h('h3', { class: 'oadpg-library-group' }, g.heading), h('ul', { class: 'oadpg-tiles' }, members.map((x) => {
    const link = sampleLink(x, 'oadpg-tile', () => closeLibrary(false),
      tilePicture(x),
      h('span', { class: 'oadpg-tile-words' }, h('strong', null, x.title), h('span', null, x.tile), x.asks === undefined ? null : h('em', null, x.asks)),
    );
    link.addEventListener('click', () => {
      // The focus goes to the sample's own choice in the row, or to the button that opened the list.
      const m = (link as HTMLElement).ownerDocument.defaultView;
      m?.setTimeout(() => (row.querySelector<HTMLElement>(`[data-sample="${x.name}"]`) ?? allButton).focus(), 0);
    });
    sampleLinks.push(link);
    return h('li', null, link);
  })));
}
library.addEventListener('click', (ev) => {
  if (ev.target === library) closeLibrary(true);
});
/** Keeps Tab going round inside an open dialog or sheet, whatever the browser does at its ends. */
function keepFocusIn(box: HTMLElement, ev: KeyboardEvent): void {
  if (ev.key !== 'Tab') return;
  const reachable = [...box.querySelectorAll<HTMLElement>('button, a[href], textarea, input, summary, [tabindex="0"]')].filter((el) => el.getClientRects().length > 0 && !(el as HTMLButtonElement).disabled && el.closest('[hidden]') === null && el.getAttribute('tabindex') !== '-1');
  const first = reachable[0];
  const last = reachable[reachable.length - 1];
  if (first === undefined || last === undefined) return;
  const at = shadow.activeElement;
  if (ev.shiftKey && (at === first || !box.contains(at))) {
    ev.preventDefault();
    last.focus();
  } else if (!ev.shiftKey && (at === last || !box.contains(at))) {
    ev.preventDefault();
    first.focus();
  }
}
library.addEventListener('keydown', (ev) => keepFocusIn(library, ev));
library.addEventListener('close', () => {
  libraryFrom?.focus();
  libraryFrom = null;
});
function openLibrary(): void {
  if (library.open) return;
  libraryFrom = allButton;
  library.showModal();
  (libraryBody.querySelector<HTMLElement>('[aria-current="page"]') ?? libraryBody.querySelector<HTMLElement>('a'))?.focus();
}
/** Closes the list; the focus goes back to the button that opened it, unless a pick sends it elsewhere. */
function closeLibrary(back: boolean): void {
  if (!back) libraryFrom = null;
  if (library.open) library.close();
}

/* The app: its window, what it runs on here, and the quiet controls under it. */
const currentName = h('strong', { class: 'oadpg-current-name' });
const currentFile = h('span', { class: 'oadpg-current-file' });
const runningWord = h('span', { class: 'oadpg-running' }, 'Running');
const strip = h('p', { class: 'oadpg-strip' }, h('span', { class: 'oadpg-dot', attrs: { 'aria-hidden': 'true' } }), runningWord, currentName, currentFile);
const runsOn = h('p', { class: 'oadpg-runs-on' });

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
const sizeChoice = h('div', { class: 'oadpg-size' }, h('span', { class: 'oadpg-app-tools-label', attrs: { 'aria-hidden': 'true' } }, 'Size'), widthGroup.element);
const modeGroup = pressedGroup<Mode>('The app’s colours', [
  { value: 'light', label: 'Light', icon: 'light' },
  { value: 'dark', label: 'Dark', icon: 'dark' },
], (v) => setAppMode(v));
const againButton = h('button', { class: ['oadpg-btn', 'oadpg-btn--quiet'], attrs: { type: 'button', title: 'Start again with fresh sample data' }, on: { click: () => void startAgain() } }, icon('refresh'), words('Start again'));
const togetherButton = h('button', { class: ['oadpg-btn', 'oadpg-btn--quiet'], attrs: { type: 'button', 'aria-pressed': 'false' }, on: { click: () => setTogether(!state.together) } }, icon('users'), words('Two people'));
const stageNote = h('p', { attrs: { role: 'status' } });
const tools = h('div', { class: 'oadpg-app-tools', attrs: { role: 'group', 'aria-label': 'How the app is shown' } }, sizeChoice, modeGroup.element, togetherButton, againButton, h('div', { class: 'oadpg-stage-note' }, stageNote));

/* The stage: the app's windows. */
const frames = h('div', { class: 'oadpg-frames', attrs: { 'data-width': 'wide', 'data-people': '1' } });
/* In place of the app, for a document of the visitor's own that has not passed the check yet: how to bring one in, and what runs here. */
const fileInput = h('input', { class: 'oadpg-file-input', attrs: { type: 'file', accept: '.json,application/json,text/plain' } }) as HTMLInputElement;
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (file !== undefined) void readFile(file);
});
const toDocument = h('button', { class: ['oadpg-btn', 'oadpg-to-document'], attrs: { type: 'button' }, on: { click: () => { setFile(true, { focus: false }); setFace('document', false); editor.textarea.focus(); } } }, icon('document'), words('Paste into the document'));
const backName = h('span', { class: 'oadpg-word' });
const backButton = h('button', { class: ['oadpg-btn', 'oadpg-back'], attrs: { type: 'button' }, on: { click: () => void choose(lastSample, true) } }, icon('undo'), backName);
const inviteLine = h('p', { class: 'oadpg-invite-line' });
const invite = h('div', { class: 'oadpg-invite', attrs: { hidden: true, role: 'group', 'aria-labelledby': 'oadpg-invite-title', 'aria-describedby': 'oadpg-invite-text' } },
  h('p', { class: 'oadpg-eyebrow' }, 'Paste your own'),
  h('h2', { class: 'oadpg-invite-title', attrs: { id: 'oadpg-invite-title' } }, 'Run a document your assistant wrote'),
  h('p', { class: 'oadpg-invite-text', attrs: { id: 'oadpg-invite-text' } }, 'Paste a document into the editor: it is checked, and the app runs here when it passes.'),
  h('div', { class: 'oadpg-invite-actions' }, h('label', { class: ['oadpg-btn', 'oadpg-btn--accent', 'oadpg-file'] }, icon('file'), words('Choose a file'), fileInput), toDocument, backButton),
  inviteLine,
  // Where the file is a sheet, closed until "Paste into the document", the privacy sentence is said here too.
  h('p', { class: ['oadpg-private', 'oadpg-invite-private'] }, icon('lock'), 'This document stays in this tab and is sent nowhere.'),
  h('details', { class: 'oadpg-invite-more' },
    h('summary', null, 'What runs here, and what does not'),
    h('p', null, 'Paste an app definition into the document, or choose a file from this computer, or drop one on the document. It is read in this page and sent nowhere. It is checked as it arrives, and the app starts here once it passes. If it does not pass, “Copy the findings” gives whoever wrote it what to fix.'),
    h('p', { class: 'oadpg-invite-note' }, 'It runs here with no sample data: records and files start empty and last until the app starts again, notifications show inside the app, and timed rules run while it is open. Requests to the web are refused, and a catalog or design system the playground does not hold is reported as missing.'),
  ),
);
const stage = h('div', { class: 'oadpg-stage' }, frames, invite);
const appWindow = h('div', { class: 'oadpg-window' }, strip, stage, runsOn);
const stageColumn = h('section', { class: 'oadpg-stage-column', attrs: { id: 'oadpg-panel-app', 'aria-label': 'The app' } }, appWindow, tools);

/* The card beside the app: one change to try, or what the sample is. */
const card = h('section', { class: 'oadpg-card', attrs: { 'aria-labelledby': 'oadpg-card-title' } });

/* The document. */
const helpId = 'oadpg-editor-help';
// The words said after a press share the line with the privacy sentence when they fit beside it, and go under it otherwise (ui.css).
const privateLine = h('p', { class: 'oadpg-private', attrs: { id: 'oadpg-private' } }, icon('lock'), h('span', { class: 'oadpg-private-words' }, h('span', { class: 'oadpg-private-sentence' }, 'This document stays in this tab and is sent nowhere.'), h('span', { class: 'oadpg-said', attrs: { role: 'status' } })));
const said = privateLine.querySelector('.oadpg-said') as HTMLElement;
/* What the document carries, and what happened to the pictures of a paste: one quiet line, empty when there is nothing to say. */
const carriesWhat = h('span', { class: 'oadpg-carries-what' });
const pastedLine = h('span', { class: 'oadpg-pasted', attrs: { role: 'status' } });
const carriesLine = h('p', { class: 'oadpg-carries', attrs: { hidden: true } }, icon('image'), carriesWhat, pastedLine);
const help = h('p', { class: 'oadpg-help', attrs: { id: helpId } }, 'JSON. Tab and Shift+Tab indent. Press Escape and then Tab to leave the editor. The check runs after a pause in typing.');
const editor = new Editor(e, { label: 'The definition', describedBy: `${helpId} oadpg-private`, onChange: () => edited(), onSave: () => save() });
/** A paste is checked at once, so that the data of a picture in it leaves the text before the page is drawn again. */
let pasting = false;
editor.textarea.addEventListener('paste', () => {
  pasting = true;
});
const shows = h('p', { class: 'oadpg-shows' });
const outline = h('nav', { class: 'oadpg-outline', attrs: { 'aria-label': 'Parts of the document' } });
const status = h('p', { class: 'oadpg-status', attrs: { role: 'status', 'aria-live': 'polite', 'data-state': 'waiting' } }, 'Loading the sample…');
const findings = h('div', { class: 'oadpg-findings', attrs: { hidden: true } });
let findingLines: FindingLine[] = [];
const copyFindingsButton = h('button', { class: ['oadpg-btn', 'oadpg-btn--quiet', 'oadpg-copy-findings'], attrs: { type: 'button', hidden: true, title: 'Copy the findings as text, each with its line and its code, to paste to whoever wrote the document' }, on: { click: () => void copyFindings() } }, icon('copy'), words('Copy the findings'));
const check = h('div', { class: 'oadpg-check' }, h('div', { class: 'oadpg-check-head' }, status, copyFindingsButton), findings);

const undoButton = h('button', { class: ['oadpg-btn', 'oadpg-btn--quiet', 'oadpg-btn--icon'], attrs: { type: 'button', title: 'Undo to the sample: the document as it came', 'aria-label': 'Undo to the sample' }, on: { click: () => undoToSample() } }, icon('undo'));
const copyButton = h('button', { class: ['oadpg-btn', 'oadpg-btn--quiet', 'oadpg-btn--icon'], attrs: { type: 'button', title: 'Copy the document', 'aria-label': 'Copy the document' }, on: { click: () => void copy() } }, icon('copy'));
const saveButton = h('button', { class: ['oadpg-btn', 'oadpg-btn--quiet', 'oadpg-btn--icon'], attrs: { type: 'button', title: 'Save the document as a file', 'aria-label': 'Save the document as a file' }, on: { click: () => save() } }, icon('download'));
const hideButton = h('button', { class: ['oadpg-btn', 'oadpg-hide'], attrs: { type: 'button' }, on: { click: () => setFile(false, { focus: true, remember: true }) } }, icon('close'), words('Hide the file'));
const docActions = h('div', { class: 'oadpg-doc-actions' }, undoButton, copyButton, saveButton, hideButton);

/* Over the document: the change to try, and once it is made, what happened. */
const suggestTitle = h('span');
const suggestButton = h('button', { class: ['oadpg-btn', 'oadpg-btn--accent'], attrs: { type: 'button' }, on: { click: () => void changeForMe() } }, icon('sparkle'), words('Change it for me'));
const suggest = h('div', { class: 'oadpg-suggest', attrs: { hidden: true } }, h('span', null, h('strong', null, 'Try a change: '), suggestTitle), suggestButton);
const happenedText = h('p', { attrs: { role: 'status' } });
const undoChangeButton = h('button', { class: 'oadpg-btn', attrs: { type: 'button', title: 'Undo the change: the document as it came' }, on: { click: () => undoToSample() } }, icon('undo'), words('Undo the change'));
const happened = h('div', { class: 'oadpg-happened', attrs: { hidden: true, tabindex: '-1' } }, happenedText, undoChangeButton);

const documentPanel = h('div', { class: 'oadpg-panel', attrs: { id: 'oadpg-panel-document', role: 'tabpanel', 'aria-labelledby': 'oadpg-tab-document' } }, shows, h('div', { class: 'oadpg-docbar' }, outline), editor.element, check, carriesLine, privateLine, help);
const textScreen = h('pre', { class: 'oadpg-screen', attrs: { 'aria-label': 'The screen as text' } });
const textPanel = h('div', { class: 'oadpg-panel', attrs: { id: 'oadpg-panel-text', role: 'tabpanel', 'aria-labelledby': 'oadpg-tab-text', hidden: true } },
  h('div', { class: 'oadpg-face' },
    h('p', { class: 'oadpg-face-lead' }, 'The screen now shown, as text: the form a host without a window gives it, which ', h('code', null, 'oad look'), ' prints in a terminal and a model reads. It follows the app as you use it.'),
    textScreen,
  ),
);
const agentBody = h('div', { class: 'oadpg-face' });
const agentPanel = h('div', { class: 'oadpg-panel', attrs: { id: 'oadpg-panel-agent', role: 'tabpanel', 'aria-labelledby': 'oadpg-tab-agent', hidden: true } }, agentBody);

/* The tabs: Document, As text and For an agent. */
const tabButtons = new Map<Face, HTMLElement>();
const faceLabels: Record<Face, string> = { document: 'Document', text: 'As text', agent: 'For an agent' };
const tabs = h('div', { class: 'oadpg-tabs', attrs: { role: 'tablist', 'aria-label': 'What is shown' } });
for (const face of ['document', 'text', 'agent'] as Face[]) {
  const b = h('button', { class: 'oadpg-tab', attrs: { type: 'button', role: 'tab', id: `oadpg-tab-${face}`, 'aria-selected': 'false', 'aria-controls': `oadpg-panel-${face}`, tabindex: '-1', 'data-tab': face }, on: { click: () => setFace(face, true) } }, icon(face), faceLabels[face]);
  tabButtons.set(face, b);
  tabs.append(b);
}
tabs.addEventListener('keydown', (ev) => {
  const shown = [...tabButtons.keys()];
  const at = shown.indexOf(state.face);
  let next = -1;
  if (ev.key === 'ArrowRight') next = (at + 1) % shown.length;
  else if (ev.key === 'ArrowLeft') next = (at - 1 + shown.length) % shown.length;
  else if (ev.key === 'Home') next = 0;
  else if (ev.key === 'End') next = shown.length - 1;
  if (next < 0) return;
  ev.preventDefault();
  setFace(shown[next] as Face, true);
});
const docHead = h('div', { class: 'oadpg-doc-head' }, tabs, docActions);
const docSection = h('section', { class: 'oadpg-doc', attrs: { 'aria-label': 'The file' } }, docHead, suggest, happened, documentPanel, textPanel, agentPanel);

const split = h('div', { class: 'oadpg-split', attrs: { role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Width of the file', tabindex: '0', 'aria-valuemin': '320' } });
const side = h('div', { class: 'oadpg-side' }, card, docSection);
const desk = h('div', { class: 'oadpg-desk' }, stageColumn, split, side);
const page = h('div', { class: 'oadpg-page' }, intro, desk);
root.append(page, library);

/* ------------------------------------------------------------------ */
/* Remembered in this browser                                          */
/* ------------------------------------------------------------------ */

/**
 * What the playground remembers in this browser, for the next visit: the
 * last sample shown and whether its file was open. Never a document, never
 * anything typed. Where the browser keeps nothing, nothing is remembered.
 */
const REMEMBERED_SAMPLE = 'oad.playground.sample';
const REMEMBERED_FILE = 'oad.playground.file';
function recall(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not remembered.
  }
}

/* ------------------------------------------------------------------ */
/* Layout                                                              */
/* ------------------------------------------------------------------ */

let docWidth: number | undefined;

/** Side by side from 1000 pixels on; below, the file opens as a sheet over the app. */
function layoutFor(width: number): Layout {
  return width >= 1000 ? 'split' : 'narrow';
}

/** Whether the working view is shown: the file beside the app, or over it as a sheet. A document of the visitor's own always has its file beside the app where there is room. */
function working(): boolean {
  return state.file || (state.own && state.layout === 'split');
}

/** Whether the file is a sheet over the app, which keeps the focus while it is open. */
function sheetOpen(): boolean {
  return state.layout === 'narrow' && working();
}

function applyView(): void {
  root.setAttribute('data-show', working() ? 'work' : 'first');
  root.toggleAttribute('data-own', state.own);
  const sheet = sheetOpen();
  if (sheet) {
    docSection.setAttribute('role', 'dialog');
    docSection.setAttribute('aria-modal', 'true');
  } else {
    docSection.removeAttribute('role');
    docSection.removeAttribute('aria-modal');
    root.style.removeProperty('--pg-sheet');
  }
  // While the sheet is open, the rest of the playground cannot be reached.
  for (const el of [intro, stageColumn, card, split]) el.inert = sheet;
  hideButton.hidden = state.own && state.layout === 'split';
}

function applyLayout(): void {
  const box = root.getBoundingClientRect();
  const width = box.width || innerWidth;
  root.style.setProperty('--pg-root-h', `${Math.round(box.height || innerHeight)}px`);
  const layout = layoutFor(width);
  if (layout !== state.layout || !root.hasAttribute('data-layout')) {
    state.layout = layout;
    root.setAttribute('data-layout', layout);
    applyView();
  }
  sizeWindows();
  if (docWidth !== undefined) root.style.setProperty('--pg-doc', `${Math.round(Math.min(docWidth, width * 0.6))}px`);
  split.setAttribute('aria-valuenow', String(Math.round(docSection.getBoundingClientRect().width)));
}

new ResizeObserver(() => applyLayout()).observe(root);

/* The separator between the app and the file: drag it, or use the arrow keys. */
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

/** The control that opened the file, which takes the focus back when it closes. */
let fileFrom: HTMLElement | null = null;

/**
 * Opens or closes the file: the working view, with the file beside the app
 * (or over it as a sheet on a narrow window). The address says `file=1`
 * while it is open; `remember` keeps the choice for the next visit.
 */
function setFile(open: boolean, o: { focus?: boolean; remember?: boolean } = {}): void {
  const was = working();
  if (open && !state.file) fileFrom = (shadow.activeElement as HTMLElement | null) ?? null;
  state.file = open;
  const url = new URL(location.href);
  if (open && !state.own) url.searchParams.set('file', '1');
  else url.searchParams.delete('file');
  if (url.href !== location.href) history.replaceState(history.state, '', url.href);
  if (o.remember === true && !state.own) remember(REMEMBERED_FILE, open ? 'open' : 'closed');
  applyView();
  drawCard();
  applyLayout();
  if (open && !was) {
    if (state.face === 'text') drawText();
    if (state.face === 'agent') drawAgent();
  }
  if (o.focus === true) {
    if (open) tabButtons.get(state.face)?.focus();
    else (fileFrom !== null && fileFrom.isConnected && !fileFrom.closest('[hidden]') ? fileFrom : (card.querySelector<HTMLElement>('[data-do="file"]') ?? allButton)).focus();
  }
  if (!open) fileFrom = null;
}

/* The sheet keeps the focus while it is open: Tab goes round inside it, and Escape (outside the editor) closes it. */
docSection.addEventListener('keydown', (ev) => {
  if (!sheetOpen()) return;
  if (ev.key === 'Escape' && ev.target !== editor.textarea) {
    ev.preventDefault();
    setFile(false, { focus: true, remember: true });
    return;
  }
  keepFocusIn(docSection, ev);
});

/**
 * The size of the app's windows at tablet and phone width: as wide as such a
 * device in CSS pixels, so the shell takes the form it takes there, as tall
 * as the stage allows up to the device's height, and drawn smaller where the
 * stage is narrower than the device (down to 70 percent; below that the
 * width cannot be chosen).
 */
function sizeWindows(): void {
  // Narrower than a tablet, the app already has a phone's width: there is no width to choose.
  const rootWidth = root.getBoundingClientRect().width;
  const small = rootWidth > 0 && rootWidth < 560;
  sizeChoice.hidden = small;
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
  if (face === 'text') drawText();
  if (face === 'agent') drawAgent();
  if (focus) tabButtons.get(face)?.focus();
}

/* ------------------------------------------------------------------ */
/* The card and the suggested change                                   */
/* ------------------------------------------------------------------ */

/** How many lines a text has, as an editor numbers them. */
function lineCount(text: string): number {
  if (text === '') return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

function showFileButton(): HTMLElement {
  const count = lineCount(editor.text() === '' ? original : editor.text());
  return h('button', { class: 'oadpg-btn', attrs: { type: 'button', 'data-do': 'file', 'aria-expanded': 'false' }, on: { click: () => setFile(true, { focus: true, remember: true }) } },
    icon('document'), words('Show the file'), count > 0 ? h('span', { class: 'oadpg-meta' }, `${count.toLocaleString('en-US')} lines`) : null);
}

/** The suggested change of the sample shown, and what it does to the sample's own text, or undefined. */
function suggested(): { s: Suggestion; applied: Applied } | undefined {
  const s = state.own || state.sample === undefined ? undefined : SUGGESTIONS[state.sample.name];
  if (s === undefined || original === '') return undefined;
  try {
    return { s, applied: applySuggestion(original, s) };
  } catch {
    return undefined;
  }
}

/** The text a change made for the visitor left in the editor, while it is there. */
let changedText: string | undefined;

/** The card while a sample is on its way: its name only, so that nothing of the sample before it can be read or pressed. */
function waitingCard(title: string): void {
  suggest.hidden = true;
  card.hidden = false;
  card.setAttribute('aria-busy', 'true');
  card.replaceChildren(h('p', { class: 'oadpg-eyebrow' }, title));
}

/** Draws the card beside the app, and the line over the file that offers the change. */
function drawCard(): void {
  card.removeAttribute('aria-busy');
  const x = state.sample;
  const offer = suggested();
  const asCame = editor.text() === original;
  suggest.hidden = offer === undefined || !asCame;
  if (offer !== undefined) suggestTitle.textContent = offer.s.title;
  if (state.own || x === undefined) {
    card.replaceChildren();
    card.hidden = true;
    return;
  }
  card.hidden = false;
  if (offer === undefined) {
    card.replaceChildren(...([
      h('p', { class: 'oadpg-eyebrow' }, x.title),
      h('h2', { class: 'oadpg-card-title', attrs: { id: 'oadpg-card-title' } }, x.tile),
      x.asks === undefined ? null : h('p', { class: 'oadpg-flag' }, x.asks),
      x.about === null ? null : h('p', { class: 'oadpg-card-text' }, x.about),
      h('div', { class: 'oadpg-card-actions' }, showFileButton()),
    ] as (HTMLElement | null)[]).filter((n): n is HTMLElement => n !== null));
    return;
  }
  const { s, applied } = offer;
  const made = !asCame && changedText !== undefined && editor.text() === changedText;
  // As the file came: the lines the change rewrites, as they are. With the change made: the lines as it left them, the words it wrote marked. With changes of the visitor's own: no lines, since neither would be true.
  const lines = asCame
    ? h('div', { class: 'oadpg-lines', attrs: { role: 'group', 'aria-label': beforeWords(applied) } },
      h('span', { class: 'oadpg-lines-head', attrs: { 'aria-hidden': 'true' } }, beforeWords(applied)),
      applied.before.map((l) => h('code', null, h('span', { class: 'oadpg-lines-number' }, String(l.line)), h('span', { class: 'oadpg-lines-text' }, l.text.trim()))))
    : made
      ? h('div', { class: 'oadpg-lines', attrs: { role: 'group', 'aria-label': madeWords(applied), 'data-lines': 'made' } },
        h('span', { class: 'oadpg-lines-head', attrs: { 'aria-hidden': 'true' } }, madeWords(applied)),
        applied.after.map((l) => h('code', null, h('span', { class: 'oadpg-lines-number' }, String(l.line)), h('span', { class: 'oadpg-lines-text' }, ...markedText(l.text, applied.words.filter((w) => w.line === l.line))))))
      : null;
  card.replaceChildren(...([
    h('p', { class: 'oadpg-eyebrow' }, 'Try a change'),
    h('h2', { class: 'oadpg-card-title', attrs: { id: 'oadpg-card-title' } }, s.title),
    h('p', { class: 'oadpg-card-text' }, s.why),
    lines,
    h('div', { class: 'oadpg-card-actions' },
      asCame
        ? h('button', { class: ['oadpg-btn', 'oadpg-btn--accent'], attrs: { type: 'button', 'data-do': 'change' }, on: { click: () => void changeForMe() } }, icon('sparkle'), words('Change it for me'))
        : h('button', { class: 'oadpg-btn', attrs: { type: 'button', 'data-do': 'undo' }, on: { click: () => undoToSample() } }, icon('undo'), words(made ? 'Undo the change' : 'Undo to the sample')),
      showFileButton(),
    ),
    h('p', { class: 'oadpg-card-note' }, asCame ? 'Nothing inside the app can do this: it changes what the app is, not what is in it.' : made ? 'The change is made: the file shows it, marked.' : 'The file has changes of your own.'),
  ] as (HTMLElement | null)[]).filter((n): n is HTMLElement => n !== null));
}

/** A line of the file as the card shows it, its indentation taken off, with the columns a change wrote marked. */
function markedText(text: string, words: readonly { from: number; to: number }[]): (string | HTMLElement)[] {
  const indent = text.length - text.trimStart().length;
  const shown = text.trim();
  const out: (string | HTMLElement)[] = [];
  let at = 0;
  for (const w of words) {
    const from = Math.max(at, Math.min(shown.length, w.from - indent));
    const to = Math.max(from, Math.min(shown.length, w.to - indent));
    if (from > at) out.push(shown.slice(at, from));
    if (to > from) out.push(h('mark', null, shown.slice(from, to)));
    at = to;
  }
  if (at < shown.length) out.push(shown.slice(at));
  return out;
}

/** Rings drawn round the parts of the app a change shows in, for a moment. */
function ringChange(s: Suggestion): number {
  const w = windows[0];
  const app = (w?.iframe.contentDocument?.querySelector('.oad-host') as HTMLElement | null)?.shadowRoot;
  // Every view shown (a list and the item opened beside it, say), as the host resolved them.
  const roots = (surface?.views ?? []).map((v) => v.root).filter((r): r is ViewNode => r !== null);
  if (w === undefined || app == null || roots.length === 0) return 0;
  const keys: string[] = [];
  const visit = (n: ViewNode): void => {
    // A node of the app's own drawn from the place a change names, or the root of the part it names, as the host keyed it.
    const hit = s.shows.some((at) => (at.part === undefined ? n.part.length === 0 && at.at === n.pointer : n.part.length === 1 && n.part[0] === at.part));
    if (hit) {
      keys.push(n.key);
      return;
    }
    for (const c of n.children) visit(c);
    for (const instances of Object.values(n.slots)) for (const i of instances) for (const c of i.nodes) visit(c);
  };
  for (const r of roots) visit(r);
  const found = keys.map((k) => app.querySelector<HTMLElement>(`[data-oad-key="${CSS.escape(k)}"]`)).filter((el): el is HTMLElement => el !== null && el.getClientRects().length > 0).slice(0, 8);
  if (found.length === 0) return 0;
  // The first is brought into view inside the app's window only: the page around the playground does not move.
  const first = found[0];
  const view = first?.ownerDocument.defaultView;
  if (first !== undefined && view != null) {
    const r = first.getBoundingClientRect();
    if (r.top < 0 || r.bottom > view.innerHeight) view.scrollBy({ top: r.top - view.innerHeight / 3, behavior: 'instant' });
  }
  for (const old of w.device.querySelectorAll('.oadpg-ring')) old.remove();
  for (const el of found) {
    const r = el.getBoundingClientRect();
    const ring = h('span', { class: 'oadpg-ring', attrs: { 'aria-hidden': 'true' } });
    ring.style.setProperty('left', `${Math.round(r.left - 6)}px`);
    ring.style.setProperty('top', `${Math.round(r.top - 6)}px`);
    ring.style.setProperty('width', `${Math.round(r.width + 12)}px`);
    ring.style.setProperty('height', `${Math.round(r.height + 12)}px`);
    w.device.append(ring);
    setTimeout(() => ring.remove(), 2600);
  }
  return found.length;
}

/**
 * Makes the suggested change for the visitor: a real edit of the document,
 * one they can undo. The working view opens at the lines, which are marked,
 * the check runs, the app starts again, and a note says what happened.
 */
async function changeForMe(): Promise<void> {
  const offer = suggested();
  if (offer === undefined || editor.text() !== original) return;
  const { s, applied } = offer;
  if (state.layout === 'narrow') root.style.setProperty('--pg-sheet', '62%');
  setFile(true, {});
  setFace('document', false);
  changedText = applied.text;
  editor.replaceAll(applied.text);
  if (pause !== undefined) clearTimeout(pause);
  const marked = [...applied.changed, ...applied.fresh].sort((a, b) => a - b);
  editor.setChanged(marked.map((l) => l - 1), applied.words.map((w) => ({ line: w.line - 1, from: w.from, to: w.to })));
  // The view opens at the first words the change wrote, in the middle of their line.
  const starts = lineStarts(applied.text);
  const firstWords = applied.words[0];
  const goal = firstWords === undefined ? (starts[(marked[0] ?? 1) - 1] ?? 0) : (starts[firstWords.line - 1] ?? 0) + firstWords.from;
  editor.goTo(goal);
  status.setAttribute('data-state', 'checking');
  status.textContent = 'Checking…';
  happened.hidden = true;
  drawCard();
  await checkNow();
  await queue;
  if (editor.text() !== applied.text) return;
  const passed = status.getAttribute('data-state') === 'passes' || status.getAttribute('data-state') === 'warnings';
  happenedText.textContent = `${afterWords(applied)}. ${passed ? `The check passed and the app started again: ${s.done}` : 'The check did not pass: what it found is listed under the file.'} The file is yours now: edit any line, pause, and the app follows.`;
  happened.hidden = false;
  // The note takes its place over the file, so the changed lines are put in view again in what is left of it.
  editor.goTo(goal);
  happened.focus({ preventScroll: true });
  const rings = ringChange(s);
  root.setAttribute('data-rings', String(rings));
  if (state.layout === 'narrow' && rings > 0) {
    // The marked part of the app stays in view above the sheet: the playground's foot is brought to the foot of the window (the page around it scrolls, where it is taller than the window), then the playground's own page scrolls the part to the top of what shows of it.
    host.scrollIntoView({ block: 'end', inline: 'nearest', behavior: 'instant' });
    const ring = windows[0]?.device.querySelector('.oadpg-ring');
    if (ring !== null && ring !== undefined) {
      const shownFrom = Math.max(page.getBoundingClientRect().top, 0);
      page.scrollBy({ top: ring.getBoundingClientRect().top - shownFrom - 12, behavior: 'instant' });
    }
  }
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
  // Named for a screen reader with aria-label, not title: a title on the frame is shown by the browser as a tip wherever the pointer rests in the app.
  iframe.setAttribute('aria-label', 'The app');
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
    w.iframe.setAttribute('aria-label', `The app, as ${p.name} sees it`);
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
  // The tiles' pictures follow the page's color mode.
  for (const { img, name } of tilePictures) {
    const src = picturesOf(name);
    if (src !== undefined && img.getAttribute('src') !== src) img.setAttribute('src', src);
  }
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
  runningWord.textContent = { loading: 'Opening', ready: 'Running', failed: 'Not running', invite: 'Waiting' }[name];
}

/** Runs one change of what is shown after the one before it has finished. */
function serial(task: () => Promise<void>): Promise<void> {
  const next = queue.then(task, task);
  queue = next.catch(() => undefined);
  return next;
}

/** Says what is shown: the app's name and file over its window, what it runs on here, the format line over the file, and which choice is current. */
function showSample(x: SampleEntry | undefined, title: string): void {
  const name = state.own ? undefined : (x?.name ?? state.unlisted);
  currentName.textContent = title;
  currentFile.textContent = name === undefined ? '' : `${name}.oad.json`;
  runsOn.textContent = state.own ? RUNS_ON_OWN : (x?.runsOn ?? RUNS_ON);
  shows.replaceChildren(...(x === undefined ? [] : [h('strong', null, 'What this example shows of the format: '), x.line]));
  shows.hidden = x === undefined;
  for (const link of sampleLinks) {
    if (!state.own && link.getAttribute('data-sample') === x?.name) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  ownButton.setAttribute('aria-pressed', state.own ? 'true' : 'false');
  backName.textContent = `Back to ${SAMPLES.find((y) => y.name === lastSample)?.title ?? lastSample}`;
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
    if (state.file && !own) url.searchParams.set('file', '1');
    else url.searchParams.delete('file');
    if (url.href !== location.href) history.pushState({ oadExample: name }, '', url.href);
  }
  if (listed !== undefined) {
    lastSample = listed.name;
    remember(REMEMBERED_SAMPLE, listed.name);
  }
  changedText = undefined;
  happened.hidden = true;
  applyView();
  showSample(listed, own ? 'Your own document' : (listed?.title ?? name));
  if (own) return chooseOwn();
  // The card's words and the change it offers are drawn from the sample's text, which is still on its way.
  waitingCard(listed?.title ?? name);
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
    // The sample's own text, as its file has it; only the data of its pictures leaves it.
    original = (loaded.text === '' ? undefined : withoutDataText(loaded.text, loaded.definition)) ?? `${JSON.stringify(definition, null, 2)}\n`;
    editor.setText(original);
    drawCard();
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

/** Whether the card was last drawn for the document as it came, and for the change made for the visitor: drawn again only when one of them changes. */
let drawnFor = '';
function edited(): void {
  if (pause !== undefined) clearTimeout(pause);
  const text = editor.text();
  // The marks of a change made for the visitor last while its text does; the visitor's first edit takes them away.
  if (changedText !== undefined && text !== changedText) {
    editor.setChanged([]);
    if (text === original) {
      changedText = undefined;
      happened.hidden = true;
    }
  }
  const now = `${text === original}:${text === changedText}`;
  if (now !== drawnFor) {
    drawnFor = now;
    drawCard();
  }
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
  changedText = undefined;
  happened.hidden = true;
  editor.replaceAll(original);
  editor.setChanged([]);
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
 * carries pictures is written as the editor holds it, with each held
 * picture's data back in its entry (matched by digest) as the entry's last
 * member, written the way the entry is; an entry whose picture is not held
 * is written as it stands. Any other text is saved as it is. The text in the
 * editor does not change.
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
  const name = params().get('example') ?? lastSample;
  const file = params().get('file') === '1';
  if (file !== state.file && !state.own) setFile(file);
  if (name === (state.own ? OWN : (state.sample?.name ?? state.unlisted))) return;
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
setFace('document', false);
modeGroup.set(appMode());
applyLayout();
syncWindows();
const first = state.own ? OWN : (state.unlisted ?? state.sample?.name);
if (first === undefined) failed(new Error('there are no samples'));
else void choose(first, false);

/** For a check of the page: the editor, with its own measures of what a keystroke costs, and how many apps are open in the page. */
(host as HTMLElement & { oadPlayground?: unknown }).oadPlayground = { editor, liveApps: async () => (await engine).liveApps() };
