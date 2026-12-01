/**
 * What both forms of the playground share: the full playground (the list of
 * samples, the app and its document) and an app on its own (one sample and
 * nothing around it). The list of samples the build writes, the colour mode
 * of the page, the styles every root starts from, the window an app is
 * drawn in, and the words said when an app tries to reach the web.
 */
import { elements } from '../src/dom.ts';
import type { Elements } from '../src/dom.ts';
import { applyTokens, resolveTokens } from '../src/theme.ts';
import { DEFAULT_DESIGN } from '../src/default-design.ts';
import type { SampleEntry } from './samples.ts';
import BASE_STYLES from './base.css';

// Everything the two forms and the engine share travels in one chunk: the reader of documents and the samples' people come with it.
export { DEFAULT_PEOPLE, OWN } from './samples.ts';
export { MAX_DEFINITION, MAX_FILE, MAX_TEXT, findingsText, hasVisual, kindOf, notADefinition, viewOf } from './reading.ts';

export type Mode = 'light' | 'dark';

export const SAMPLES: SampleEntry[] = typeof __OAD_SAMPLES__ === 'undefined' ? [] : __OAD_SAMPLES__;
/** Every registry document the playground holds (the files of `examples/documents/`), as the build lists them. */
export const HELD_DOCUMENTS: string[] = typeof __OAD_DOCUMENTS__ === 'undefined' ? [] : __OAD_DOCUMENTS__;

/** A file beside this module, wherever the page serves the folder from. */
export const here = (path: string): URL => new URL(path, import.meta.url);
export const e: Elements = elements(document);

/** The shape of a sample's name, as `?example=` and the attribute `example` give it. */
export const SAMPLE_NAME = /^[a-z0-9-]{1,64}$/;

const systemDark = matchMedia('(prefers-color-scheme: dark)');

/**
 * The page's colour mode: `data-theme` on its `<html>` when set, then the
 * mode the playground's own page was asked for, then the system's.
 */
export function pageMode(asked?: string | null): Mode {
  const theme = document.documentElement.getAttribute('data-theme');
  if (theme === 'light' || theme === 'dark') return theme;
  if (asked === 'light' || asked === 'dark') return asked;
  return systemDark.matches ? 'dark' : 'light';
}

/** Calls `changed` each time the page's colour mode may have changed. */
export function onPageMode(changed: () => void): void {
  new MutationObserver(() => changed()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  systemDark.addEventListener('change', () => changed());
}

/** Sets a root's tokens for a colour mode: the default design's, as the host draws with them. */
export function applyRootMode(root: HTMLElement, mode: Mode): void {
  root.setAttribute('data-mode', mode);
  applyTokens(root, resolveTokens(DEFAULT_DESIGN, mode === 'dark' ? 'dark' : undefined).tokens);
}

let baseSheet: CSSStyleSheet | undefined;
/** The styles every root starts from, as one sheet shared by every shadow root of the page. */
export function baseStyles(): CSSStyleSheet {
  if (baseSheet === undefined) {
    baseSheet = new CSSStyleSheet();
    baseSheet.replaceSync(BASE_STYLES);
  }
  return baseSheet;
}

/**
 * The contents of a font file, read once for the page: the page and every
 * app's window use them, so each file is asked for once, whatever the
 * server says about keeping it.
 */
const fontFiles = new Map<string, Promise<ArrayBuffer | undefined>>();
export function fontData(url: string): Promise<ArrayBuffer | undefined> {
  let data = fontFiles.get(url);
  if (data === undefined) {
    data = fetch(url).then((r) => (r.ok ? r.arrayBuffer() : undefined)).catch(() => undefined);
    fontFiles.set(url, data);
  }
  return data;
}

let fontsAdded = false;
/** The typefaces of the host's design, under names of the playground's own so the page's fonts are not touched; added once for the page. */
export function addFonts(): void {
  if (fontsAdded) return;
  fontsAdded = true;
  for (const [family, file, weight] of [['OADPG Inter', 'InterVariable.woff2', '100 900'], ['OADPG Space Grotesk', 'SpaceGrotesk-Variable.woff2', '300 700']] as const) {
    void fontData(here(`fonts/${file}`).href).then((data) => {
      if (data === undefined) return;
      try {
        document.fonts.add(new FontFace(family, data, { weight, display: 'swap' }));
      } catch {
        // The system's fonts stand in.
      }
    });
  }
}

/** The styles of a window's own document: the shell fills it. */
export function windowStyles(mode: Mode): string {
  return [
    `:root { color-scheme: ${mode}; }`,
    'html { height: 100%; }',
    'body { margin: 0; min-height: 100%; display: flex; flex-direction: column; }',
    // The window's document scrolls, as a page does; the shell is at least as tall as the window.
    'body > .oad-host { flex: 1 0 auto; display: flex; flex-direction: column; }',
  ].join('\n');
}

/** A frame of the page an app is drawn in, and the sheet of its document. */
export interface WindowFrame {
  iframe: HTMLIFrameElement;
  sheet: CSSStyleSheet | undefined;
}

/** A window's document, ready for a shell: empty, with the window's own styles. */
export async function windowDocument(w: WindowFrame, mode: Mode): Promise<Document> {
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

/** What is said when an app tried to reach the web, follow a link or load a picture, which the playground does not do. */
export function heldWords(what: 'request' | 'link' | 'picture', detail?: string): string {
  if (what === 'request') return `The app asked to reach ${detail ?? 'another web address'}. The playground sends nothing to other addresses, so the request was not made.`;
  if (what === 'link') return 'Links that leave the app are not followed in the playground.';
  return 'Pictures from other web addresses are not loaded in the playground.';
}

/**
 * The root element the full playground draws into. Only one element of a
 * page holds the full playground: the first that enters the page without
 * `show="app"`.
 */
let fullRoot: HTMLElement | undefined;
export function claimFull(element: HTMLElement): boolean {
  if (fullRoot !== undefined && fullRoot !== element) return false;
  fullRoot = element;
  return true;
}
export function fullHost(): HTMLElement {
  if (fullRoot === undefined) throw new Error('no element was given to the playground');
  return fullRoot;
}
