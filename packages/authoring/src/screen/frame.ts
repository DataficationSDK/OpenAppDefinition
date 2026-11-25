/**
 * The screen's own chrome around the app: the app's region, the page's own
 * lines, and a slim caption strip pinned to the bottom edge of the frame.
 * Built from elements and text nodes only.
 *
 * Layout. The page root is a column: the app's region, then the lines, then
 * the strip. The region is its own scroll container, stacking context and
 * containing block (`overflow: auto; contain: layout paint; isolation:
 * isolate`), so nothing the app draws, fixed or absolutely placed, can paint
 * outside it; the lines and the strip are its siblings in the flow, below
 * it, so the app can neither cover nor imitate them in place. The root's
 * height is capped in the inline display mode, and past the cap the region
 * scrolls while the strip stays in view. In full screen the root fills the
 * frame.
 *
 * The strip gives way last. Each line is one row, cut with an ellipsis, and
 * there are at most three; when the room is short, the region shrinks first
 * (to nothing, if need be), then the lines. Should even the strip not fit,
 * the column is packed against the bottom edge, so what is cut is above it.
 */
import { cleanText, ADDRESS_LEAD, CAPTION_LABEL, CAPTION_PLAIN, CAPTION_SAMPLED, EXPAND_BUTTON, MAX_LINE, OPEN_BUTTON, SHRINK_BUTTON } from './words.ts';

const CSS = `
html,body{margin:0;padding:0}
html{background:Canvas}
.oad-screen{box-sizing:border-box;display:flex;flex-direction:column;justify-content:flex-end;width:100%;overflow:hidden;color-scheme:light dark;
  --oad-screen-muted:#5f6368;--oad-screen-hairline:rgba(0,0,0,.14)}
.oad-screen[data-mode=light]{color-scheme:light}
.oad-screen[data-mode=dark]{color-scheme:dark;--oad-screen-muted:#a3a7ad;--oad-screen-hairline:rgba(255,255,255,.16)}
@media (prefers-color-scheme:dark){.oad-screen:not([data-mode]){--oad-screen-muted:#a3a7ad;--oad-screen-hairline:rgba(255,255,255,.16)}}
.oad-screen[data-display=fullscreen]{height:100vh;max-height:none}
.oad-screen-app{flex:0 1 auto;min-height:0;overflow:auto;position:relative;z-index:0;isolation:isolate;contain:layout paint}
.oad-screen[data-display=fullscreen] .oad-screen-app{flex:1 1 auto}
.oad-screen-lines,.oad-screen-caption,.oad-screen-quiet{position:relative;z-index:1;flex:none;font:12px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--oad-screen-muted)}
.oad-screen-lines:empty{display:none}
.oad-screen-lines{flex:0 0.001 auto;min-height:0;max-height:5.4em;overflow:hidden;padding:4px 10px 0}
.oad-screen-line{margin:0 0 2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.oad-screen-caption{display:flex;flex-wrap:wrap;align-items:center;gap:2px 10px;padding:4px 10px;border-top:1px solid var(--oad-screen-hairline);font-size:11px}
.oad-screen-caption[hidden],.oad-screen-address[hidden],.oad-screen-caption button[hidden]{display:none}
.oad-screen-caption-text{flex:1 1 16em;min-width:0}
.oad-screen-buttons{display:flex;gap:6px;flex:none;margin-left:auto}
.oad-screen-caption button{font:inherit;color:inherit;background:transparent;border:1px solid var(--oad-screen-hairline);border-radius:4px;padding:1px 8px;cursor:pointer}
.oad-screen-caption button:disabled{opacity:.6;cursor:default}
.oad-screen-caption button:focus-visible{outline:1px solid var(--oad-screen-muted);outline-offset:1px}
.oad-screen-address{flex:1 1 100%;min-width:0;overflow-wrap:anywhere}
.oad-screen-address-text{user-select:all;-webkit-user-select:all;font-family:ui-monospace,Menlo,monospace}
.oad-screen-quiet{margin:0;padding:8px 12px}
`;

export type ColourMode = 'light' | 'dark';

export interface Chrome {
  /** The page root. */
  readonly root: HTMLElement;
  /** The element the app is started in. */
  readonly region: HTMLElement;
  /** Where the page's own lines go. */
  readonly lines: HTMLElement;
  /** The caption strip. */
  readonly caption: HTMLElement;
  /** Replaces everything with one quiet muted line. */
  quiet(text: string): void;
  /** Whether the page shows only a quiet line. */
  readonly isQuiet: boolean;
  /** Shows the strip with the caption for an app with or without a sample. */
  showCaption(sampled: boolean): void;
  /** Shows the `Expand` button, or hides it. */
  setExpandable(expandable: boolean): void;
  /** Lays the page out for a display mode; the button says `Shrink` in full screen. */
  setDisplayMode(mode: 'inline' | 'fullscreen'): void;
  readonly displayMode: 'inline' | 'fullscreen';
  /** Sets the colour mode, or leaves it to the page's media query. */
  setColourMode(mode: ColourMode | undefined): void;
  /** Sets the cap of the page's height in the inline display mode. */
  setCap(px: number): void;
  /** Sets the host's safe area insets as padding. */
  setInsets(insets: { top: number; right: number; bottom: number; left: number } | undefined): void;
  /** Shows the app's address as text the person can select. */
  showAddress(address: string): void;
  /** Disables the `Open in browser` button while its call runs. */
  setOpening(busy: boolean): void;
  /** Disables the `Expand` button while the host answers. */
  setSwitching(busy: boolean): void;
  /** Called on a press of `Open in browser`. */
  onOpen(fn: () => void): void;
  /** Called on a press of `Expand` or `Shrink`. */
  onSwitch(fn: () => void): void;
  /** The root's height as laid out. */
  height(): number;
}

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const e = doc.createElement(tag);
  if (className !== '') e.className = className;
  for (const c of children) e.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
  return e;
}

function button(doc: Document, label: string): HTMLButtonElement {
  const b = el(doc, 'button', '', label);
  b.type = 'button';
  return b;
}

/** Builds the chrome and puts it, with its style, into the document's body. */
export function createChrome(doc: Document): Chrome {
  const style = doc.createElement('style');
  style.textContent = CSS;
  (doc.head ?? doc.documentElement).appendChild(style);

  const region = el(doc, 'div', 'oad-screen-app');
  const lines = el(doc, 'div', 'oad-screen-lines');
  lines.setAttribute('role', 'status');
  lines.setAttribute('aria-live', 'polite');
  const captionText = el(doc, 'span', 'oad-screen-caption-text');
  const open = button(doc, OPEN_BUTTON);
  const expand = button(doc, EXPAND_BUTTON);
  expand.hidden = true;
  const addressText = el(doc, 'span', 'oad-screen-address-text');
  const address = el(doc, 'span', 'oad-screen-address', ADDRESS_LEAD, addressText);
  address.hidden = true;
  const caption = el(doc, 'div', 'oad-screen-caption', captionText, el(doc, 'span', 'oad-screen-buttons', open, expand), address);
  caption.setAttribute('role', 'contentinfo');
  caption.setAttribute('aria-label', CAPTION_LABEL);
  caption.hidden = true;
  const root = el(doc, 'div', 'oad-screen', region, lines, caption);
  root.setAttribute('data-display', 'inline');
  doc.body.appendChild(root);

  let quietNow = false;
  let mode: 'inline' | 'fullscreen' = 'inline';
  let onOpen: () => void = () => {};
  let onSwitch: () => void = () => {};
  open.addEventListener('click', () => {
    if (!open.disabled) onOpen();
  });
  expand.addEventListener('click', () => {
    if (!expand.disabled) onSwitch();
  });

  return {
    root,
    region,
    lines,
    caption,
    quiet(text) {
      quietNow = true;
      while (root.firstChild !== null) root.removeChild(root.firstChild);
      root.setAttribute('data-display', 'inline');
      root.appendChild(el(doc, 'p', 'oad-screen-quiet', cleanText(text, MAX_LINE)));
    },
    get isQuiet() {
      return quietNow;
    },
    showCaption(sampled) {
      if (quietNow) return;
      captionText.textContent = sampled ? CAPTION_SAMPLED : CAPTION_PLAIN;
      caption.hidden = false;
    },
    setExpandable(expandable) {
      expand.hidden = !expandable;
    },
    setDisplayMode(m) {
      mode = m;
      if (!quietNow) root.setAttribute('data-display', m);
      expand.textContent = m === 'fullscreen' ? SHRINK_BUTTON : EXPAND_BUTTON;
    },
    get displayMode() {
      return mode;
    },
    setColourMode(m) {
      if (m === undefined) root.removeAttribute('data-mode');
      else root.setAttribute('data-mode', m);
    },
    setCap(px) {
      root.style.maxHeight = `${Math.max(0, Math.floor(px))}px`;
    },
    setInsets(insets) {
      root.style.padding = insets === undefined ? '' : `${insets.top}px ${insets.right}px ${insets.bottom}px ${insets.left}px`;
    },
    showAddress(a) {
      addressText.textContent = cleanText(a, 2048);
      address.hidden = false;
    },
    setOpening(busy) {
      open.disabled = busy;
      if (busy) open.setAttribute('aria-busy', 'true');
      else open.removeAttribute('aria-busy');
    },
    setSwitching(busy) {
      expand.disabled = busy;
    },
    onOpen(fn) {
      onOpen = fn;
    },
    onSwitch(fn) {
      onSwitch = fn;
    },
    height() {
      return root.getBoundingClientRect().height;
    },
  };
}
