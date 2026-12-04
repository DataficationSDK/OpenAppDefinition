/**
 * The screen's own chrome around the app: the app's region, the page's
 * notice (one line that stays, with at most two buttons), the page's own
 * lines, and a slim caption strip pinned to the bottom edge of the frame.
 * Built from elements and text nodes only.
 *
 * Layout. The page root is a column: the app's region, then the notice,
 * then the lines, then the strip. The region is its own scroll container, stacking context and
 * containing block (`overflow: auto; contain: layout paint; isolation:
 * isolate`), so nothing the app draws, fixed or absolutely placed, can paint
 * outside it; the lines and the strip are its siblings in the flow, below
 * it, so the app can neither cover nor imitate them in place; the notice
 * is such a sibling too. The root's
 * height is capped in the inline display mode, and past the cap the region
 * scrolls while the strip stays in view. In full screen the root is as high
 * as the frame, whatever the cap, and the region takes all the height the
 * strip and the lines leave, so a short app sits at the top with the strip
 * at the bottom, and a tall one scrolls inside the region.
 *
 * The strip gives way last. Each line is one row, cut with an ellipsis, and
 * there are at most three; when the room is short, the region shrinks first
 * (to nothing, if need be), then the lines. Should even the strip not fit,
 * the column is packed against the bottom edge, so what is cut is above it.
 *
 * While the host draws a dialog over the app (`setRoom`), the root is as
 * high as the frame in either mode and the region takes what the strip and
 * the lines leave, with the app's own root filling it, so that the dialog is
 * laid out in the part of the frame the app has.
 */
import type { Clock } from './bridge.ts';
import { cleanText, ADDRESS_LEAD, CAPTION_LABEL, CAPTION_LIVE, CAPTION_LIVE_LABEL, CAPTION_PLAIN, CAPTION_SAMPLED, DOWNLOAD_BUTTON, DOWNLOAD_GATHERING, EXPAND_BUTTON, LANGUAGE_LABEL, MATCH_DEVICE, MAX_LINE, OPEN_BUTTON, SHRINK_BUTTON } from './words.ts';

/** A globe, drawn as the painter's icons are: strokes on a 24 by 24 grid. */
const GLOBE = 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18';
const CARET = 'M6 9l6 6 6-6';

const CSS = `
html,body{margin:0;padding:0}
html{background:Canvas}
.oad-screen{box-sizing:border-box;display:flex;flex-direction:column;justify-content:flex-end;width:100%;overflow:hidden;color-scheme:light dark;
  --oad-screen-muted:#5f6368;--oad-screen-hairline:rgba(0,0,0,.14)}
.oad-screen[data-mode=light]{color-scheme:light}
.oad-screen[data-mode=dark]{color-scheme:dark;--oad-screen-muted:#a3a7ad;--oad-screen-hairline:rgba(255,255,255,.16)}
@media (prefers-color-scheme:dark){.oad-screen:not([data-mode]){--oad-screen-muted:#a3a7ad;--oad-screen-hairline:rgba(255,255,255,.16)}}
.oad-screen[data-display=inline]{max-height:var(--oad-screen-cap,none)}
.oad-screen[data-display=fullscreen]{height:100vh}
.oad-screen-app{flex:0 1 auto;min-height:0;overflow:auto;position:relative;z-index:0;isolation:isolate;contain:layout paint}
.oad-screen[data-display=fullscreen] .oad-screen-app{flex:1 1 auto}
.oad-screen-app[hidden],.oad-screen-notice[hidden]{display:none}
.oad-screen-app[data-held]{opacity:.6}
.oad-screen[data-room][data-display=inline]{height:100vh;max-height:none}
.oad-screen[data-room] .oad-screen-app{flex:1 1 auto}
.oad-screen[data-room] .oad-screen-app>.oad-host{position:absolute;inset:0}
.oad-screen-app[data-cramped]>.oad-host{opacity:.6}
.oad-screen-notice{display:flex;align-items:center;gap:4px 10px;padding:6px 10px}
.oad-screen-notice-text{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.oad-screen-notice button{font:inherit;color:inherit;background:transparent;border:1px solid var(--oad-screen-hairline);border-radius:4px;padding:1px 8px;cursor:pointer;flex:none}
.oad-screen-notice button[hidden]{display:none}
.oad-screen-notice button:disabled{opacity:.6;cursor:default}
.oad-screen-notice button:focus-visible{outline:1px solid var(--oad-screen-muted);outline-offset:1px}
.oad-screen-notice,.oad-screen-lines,.oad-screen-caption,.oad-screen-quiet{position:relative;z-index:1;flex:none;font:12px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--oad-screen-muted)}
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
.oad-screen-said{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
.oad-screen-address-text{user-select:all;-webkit-user-select:all;font-family:ui-monospace,Menlo,monospace}
.oad-screen-quiet{margin:0;padding:8px 12px}
.oad-screen-language{position:relative;display:inline-flex;align-items:center;gap:4px;border:1px solid var(--oad-screen-hairline);border-radius:4px;padding:1px 6px}
.oad-screen-language svg{flex:none;width:12px;height:12px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.oad-screen-language svg.oad-screen-language-caret{width:10px;height:10px}
.oad-screen-language-name{white-space:nowrap}
.oad-screen-language select{position:absolute;inset:0;width:100%;height:100%;margin:0;padding:0;border:0;opacity:0;font:inherit;cursor:pointer}
.oad-screen-language:has(select:focus-visible){outline:1px solid var(--oad-screen-muted);outline-offset:1px}
.oad-screen-language[data-narrow] .oad-screen-language-name{display:none}
`;

export type ColourMode = 'light' | 'dark';

/** How long a button of the notice stays disabled after a press whose `press` gave back no promise. */
export const NOTICE_PRESS_MS = 1000;

/**
 * A button of the notice: its label, and what a press of it does. `press`
 * may give back a promise of what the press started; the button is
 * disabled until it settles, or for `NOTICE_PRESS_MS` when it gave back
 * none. A button with `opens` is also disabled while the `Open in browser`
 * call runs (`setOpening`).
 */
export interface NoticeButton {
  label: string;
  press: (event: Event) => unknown;
  opens?: boolean;
}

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
  /** The page's notice, between the region and the lines. */
  readonly notice: HTMLElement;
  /** Shows the strip with the caption for an app with or without a sample. */
  showCaption(sampled: boolean): void;
  /** Shows the strip with the caption of the app that runs on this computer. */
  showLiveCaption(): void;
  /**
   * Shows one line that stays, with a button when `button` is given and a
   * second one after it when `second` is, or removes it (`text` undefined).
   * Each button calls its `press` with the press's own event, once per
   * press, and is disabled while what the press started is under way (see
   * `NoticeButton`); it can then be pressed again.
   */
  setNotice(text: string | undefined, button?: NoticeButton, second?: NoticeButton): void;
  /** Hides the app's region, or shows it again. */
  setRegionHidden(hidden: boolean): void;
  /** Holds the app's region: inert and dimmed, as the page dims what cannot be pressed; or releases it. */
  setRegionHeld(held: boolean): void;
  /**
   * Lays the page out for a dialog of the host over the app, or as before:
   * the region takes the height the frame leaves it, in either display mode,
   * and the root of the app drawn in it fills it (`frame-room.ts`).
   */
  setRoom(on: boolean): void;
  /** Dims the app's root while a dialog over it has too little room to be read, or brings it back. */
  setCramped(on: boolean): void;
  /** Shows the `Expand` button, or hides it. */
  setExpandable(expandable: boolean): void;
  /** Whether the `Expand` button is shown. */
  readonly expandable: boolean;
  /** Lays the page out for a display mode; the button says `Shrink` in full screen. */
  setDisplayMode(mode: 'inline' | 'fullscreen'): void;
  readonly displayMode: 'inline' | 'fullscreen';
  /** Sets the colour mode, or leaves it to the page's media query. */
  setColourMode(mode: ColourMode | undefined): void;
  /**
   * Paints the page behind the region, the notice, the lines and the strip
   * in `color`, the ground of the app drawn in the region, so that the frame
   * is one ground from edge to edge; `undefined` leaves the page's own.
   */
  setGround(color: string | undefined): void;
  /** Sets the cap of the page's height. It holds in the inline display mode only, and again on each return to it. */
  setCap(px: number): void;
  /** Sets the host's safe area insets as padding. */
  setInsets(insets: { top: number; right: number; bottom: number; left: number } | undefined): void;
  /** Shows the app's address as text the person can select. */
  showAddress(address: string): void;
  /** Disables the `Open in browser` button, and each button of the notice that opens the app in the browser, while its call runs. */
  setOpening(busy: boolean): void;
  /** Disables the `Expand` button while the host answers. */
  setSwitching(busy: boolean): void;
  /** Called on a press of `Open in browser`. */
  onOpen(fn: () => void): void;
  /** Shows the `Download` button, or hides it. */
  setDownloadable(downloadable: boolean): void;
  /** Disables the `Download` button while a save is under way; with `gathering`, it says that the file is being put together. */
  setDownloading(busy: boolean, gathering?: boolean): void;
  /** Called on a press of `Download`, with the press's own event. */
  onDownload(fn: (event: Event) => void): void;
  /** Says `text` in the strip in place of its caption, announced politely, or brings the caption back (`text` undefined). */
  say(text: string | undefined): void;
  /** Called on a press of `Expand` or `Shrink`. */
  onSwitch(fn: () => void): void;
  /**
   * Shows the entry of the app's languages in the strip, before `Download`,
   * or takes it away (`undefined`). Its face is a globe and the name of the
   * language shown; it opens the system's own list of `Match my device` and
   * each of `entry.choices`, with the choice in force marked.
   */
  setLanguages(entry: LanguageEntry | undefined): void;
  /** Called when the person chooses from that list: a tag, or null for `Match my device`. */
  onLanguage(fn: (language: string | null) => void): void;
  /**
   * Lays the language entry out for the room the strip has: where the row of
   * the strip's buttons, which folds below the caption when the frame is
   * narrow, would be wider than the strip with the language's name in it,
   * the globe alone stands for the entry.
   */
  fit(): void;
  /** The root's height as laid out. */
  height(): number;
}

/** What the strip's entry of the app's languages shows. */
export interface LanguageEntry {
  /** The app's languages in its order, each with the name it reads in itself and its direction. */
  choices: readonly { tag: string; name: string; direction: 'ltr' | 'rtl' }[];
  /** The language the app is shown in now. */
  shown: string;
  /** The language the person chose, or null when the app follows their own languages. */
  chosen: string | null;
}

function svg(doc: Document, d: string, className: string): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const s = doc.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('focusable', 'false');
  if (className !== '') s.setAttribute('class', className);
  const p = doc.createElementNS(NS, 'path');
  p.setAttribute('d', d);
  s.appendChild(p);
  return s;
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

/** Builds the chrome and puts it, with its style, into the document's body. `clock` times the notice's buttons; the window's timers do without one. */
export function createChrome(doc: Document, clock?: Pick<Clock, 'setTimeout'>): Chrome {
  const later = (fn: () => void, ms: number): void => {
    if (clock !== undefined) clock.setTimeout(fn, ms);
    else doc.defaultView?.setTimeout(fn, ms);
  };
  const style = doc.createElement('style');
  style.textContent = CSS;
  (doc.head ?? doc.documentElement).appendChild(style);

  const region = el(doc, 'div', 'oad-screen-app');
  const lines = el(doc, 'div', 'oad-screen-lines');
  lines.setAttribute('role', 'status');
  lines.setAttribute('aria-live', 'polite');
  const captionText = el(doc, 'span', 'oad-screen-caption-text');
  const download = button(doc, DOWNLOAD_BUTTON);
  download.hidden = true;
  // What the strip says for a while is also put here, where assistive technology announces it without taking the focus.
  const said = el(doc, 'span', 'oad-screen-said');
  said.setAttribute('role', 'status');
  said.setAttribute('aria-live', 'polite');
  let caption0 = '';
  let saying = false;
  const open = button(doc, OPEN_BUTTON);
  const expand = button(doc, EXPAND_BUTTON);
  expand.hidden = true;
  const addressText = el(doc, 'span', 'oad-screen-address-text');
  const address = el(doc, 'span', 'oad-screen-address', ADDRESS_LEAD, addressText);
  address.hidden = true;
  const buttons = el(doc, 'span', 'oad-screen-buttons', download, open, expand);
  const caption = el(doc, 'div', 'oad-screen-caption', captionText, buttons, address, said);
  // The entry of the app's languages, made the first time an app with more than one is shown: an app with one or none has no trace of it.
  let language: { root: HTMLElement; name: HTMLElement; select: HTMLSelectElement; tags: string } | undefined;
  let onLanguage: (language: string | null) => void = () => {};
  const languageEntry = (): NonNullable<typeof language> => {
    if (language !== undefined) return language;
    const name = el(doc, 'span', 'oad-screen-language-name');
    const face = el(doc, 'span', 'oad-screen-language');
    face.append(svg(doc, GLOBE, ''), name, svg(doc, CARET, 'oad-screen-language-caret'));
    // The face is what is seen; the list is the system's own, from a select laid over the face, so the frame's small height never clips it.
    const select = el(doc, 'select', '');
    select.setAttribute('aria-label', LANGUAGE_LABEL);
    select.title = LANGUAGE_LABEL;
    select.addEventListener('change', () => {
      const v = select.value;
      onLanguage(v === '' ? null : v);
    });
    face.appendChild(select);
    language = { root: face, name, select, tags: '' };
    return language;
  };
  caption.setAttribute('role', 'contentinfo');
  caption.setAttribute('aria-label', CAPTION_LABEL);
  caption.hidden = true;
  const noticeText = el(doc, 'span', 'oad-screen-notice-text');
  const noticeButtons = [button(doc, ''), button(doc, '')] as const;
  // What each button of the notice shows now, and whether a press of it is under way.
  const onNotice: (NoticeButton | undefined)[] = [undefined, undefined];
  const pressing = [false, false];
  let openBusy = false;
  const refresh = (i: number): void => {
    noticeButtons[i]!.disabled = pressing[i]! || (openBusy && onNotice[i]?.opens === true);
  };
  noticeButtons.forEach((b, i) => {
    b.hidden = true;
    b.addEventListener('click', (event) => {
      const given = onNotice[i];
      if (b.disabled || given === undefined) return;
      pressing[i] = true;
      refresh(i);
      // Pressable again once what the press started has ended, while the notice still shows this button.
      const release = (): void => {
        if (onNotice[i] !== given) return;
        pressing[i] = false;
        refresh(i);
      };
      let started: unknown;
      try {
        started = given.press(event);
      } catch {
        started = undefined;
      }
      if (typeof (started as { then?: unknown } | null)?.then === 'function') (started as PromiseLike<unknown>).then(release, release);
      else later(release, NOTICE_PRESS_MS);
    });
  });
  const notice = el(doc, 'div', 'oad-screen-notice', noticeText, ...noticeButtons);
  notice.setAttribute('role', 'status');
  notice.hidden = true;
  const root = el(doc, 'div', 'oad-screen', region, notice, lines, caption);
  root.setAttribute('data-display', 'inline');
  doc.body.appendChild(root);

  let quietNow = false;
  let mode: 'inline' | 'fullscreen' = 'inline';
  let onOpen: () => void = () => {};
  let onSwitch: () => void = () => {};
  let onDownload: (event: Event) => void = () => {};
  download.addEventListener('click', (event) => {
    if (!download.disabled) onDownload(event);
  });
  /** Sets the caption's own words, kept behind anything the strip says for a while. */
  const setCaption = (text: string): void => {
    caption0 = text;
    if (!saying) captionText.textContent = text;
  };
  open.addEventListener('click', () => {
    if (!open.disabled) onOpen();
  });
  expand.addEventListener('click', () => {
    if (!expand.disabled) onSwitch();
  });

  /** The entry's name is hidden where the row of buttons with it would be wider than the strip's room (`Chrome.fit`). */
  const fitLanguage = (): void => {
    const e = language;
    if (e === undefined || e.root.parentNode !== buttons || caption.hidden) return;
    e.root.removeAttribute('data-narrow');
    const style = doc.defaultView?.getComputedStyle(caption);
    const room = caption.clientWidth - (parseFloat(style?.paddingLeft ?? '0') || 0) - (parseFloat(style?.paddingRight ?? '0') || 0);
    if (room > 0 && buttons.getBoundingClientRect().width > room + 0.5) e.root.setAttribute('data-narrow', '');
  };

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
    notice,
    showCaption(sampled) {
      if (quietNow) return;
      setCaption(sampled ? CAPTION_SAMPLED : CAPTION_PLAIN);
      caption.setAttribute('aria-label', CAPTION_LABEL);
      caption.hidden = false;
    },
    showLiveCaption() {
      if (quietNow) return;
      setCaption(CAPTION_LIVE);
      caption.setAttribute('aria-label', CAPTION_LIVE_LABEL);
      caption.hidden = false;
    },
    setNotice(text, first, second) {
      if (quietNow) return;
      const given = text === undefined ? [undefined, undefined] : [first, second];
      noticeButtons.forEach((b, i) => {
        const g = given[i];
        onNotice[i] = g;
        pressing[i] = false;
        b.hidden = g === undefined;
        refresh(i);
        b.textContent = g?.label ?? '';
      });
      if (text === undefined) {
        notice.hidden = true;
        noticeText.textContent = '';
        return;
      }
      noticeText.textContent = cleanText(text, MAX_LINE);
      notice.title = noticeText.textContent;
      notice.hidden = false;
    },
    setRegionHidden(hidden) {
      region.hidden = hidden;
    },
    setRegionHeld(held) {
      if (held) {
        region.setAttribute('inert', '');
        region.setAttribute('data-held', '');
      } else {
        region.removeAttribute('inert');
        region.removeAttribute('data-held');
      }
    },
    setRoom(on) {
      if (on) root.setAttribute('data-room', '');
      else root.removeAttribute('data-room');
    },
    setCramped(on) {
      if (on) region.setAttribute('data-cramped', '');
      else region.removeAttribute('data-cramped');
    },
    setExpandable(expandable) {
      expand.hidden = !expandable;
    },
    get expandable() {
      return !expand.hidden;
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
      // The page itself follows the mode the host gives, not the system's, so that its own ground matches the chat.
      doc.documentElement.style.colorScheme = m ?? '';
    },
    setGround(color) {
      const next = color ?? '';
      if (doc.documentElement.style.backgroundColor !== next) doc.documentElement.style.backgroundColor = next;
    },
    setCap(px) {
      // Held as a property that only the inline display mode's rule reads, so the mode alone decides whether it holds.
      root.style.setProperty('--oad-screen-cap', `${Math.max(0, Math.floor(px))}px`);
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
      openBusy = busy;
      refresh(0);
      refresh(1);
    },
    setSwitching(busy) {
      expand.disabled = busy;
    },
    onOpen(fn) {
      onOpen = fn;
    },
    setDownloadable(downloadable) {
      download.hidden = !downloadable;
    },
    setDownloading(busy, gathering) {
      download.disabled = busy;
      download.textContent = busy && gathering === true ? DOWNLOAD_GATHERING : DOWNLOAD_BUTTON;
      if (busy) download.setAttribute('aria-busy', 'true');
      else download.removeAttribute('aria-busy');
    },
    onDownload(fn) {
      onDownload = fn;
    },
    say(text) {
      if (text === undefined) {
        saying = false;
        captionText.textContent = caption0;
        said.textContent = '';
        return;
      }
      saying = true;
      const words = cleanText(text, MAX_LINE);
      captionText.textContent = words;
      said.textContent = words;
    },
    onSwitch(fn) {
      onSwitch = fn;
    },
    setLanguages(entry) {
      const shown = entry?.choices.find((c) => c.tag === entry.shown);
      if (entry === undefined || entry.choices.length < 2 || shown === undefined) {
        language?.root.remove();
        return;
      }
      const e = languageEntry();
      const tags = JSON.stringify(entry.choices.map((c) => [c.tag, c.name, c.direction]));
      if (tags !== e.tags) {
        e.tags = tags;
        const match = el(doc, 'option', '', MATCH_DEVICE);
        match.value = '';
        e.select.replaceChildren(
          match,
          ...entry.choices.map((c) => {
            const o = el(doc, 'option', '', cleanText(c.name, 64));
            o.value = c.tag;
            o.lang = c.tag;
            o.dir = c.direction;
            return o;
          }),
        );
      }
      const chosen = entry.chosen !== null && entry.choices.some((c) => c.tag === entry.chosen) ? entry.chosen : '';
      if (e.select.value !== chosen) e.select.value = chosen;
      e.name.textContent = cleanText(shown.name, 64);
      e.name.lang = shown.tag;
      e.name.dir = shown.direction;
      if (e.root.parentNode !== buttons) buttons.insertBefore(e.root, download);
      fitLanguage();
    },
    onLanguage(fn) {
      onLanguage = fn;
    },
    fit: fitLanguage,
    height() {
      return root.getBoundingClientRect().height;
    },
  };
}
