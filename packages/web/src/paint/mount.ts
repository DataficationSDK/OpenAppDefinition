/**
 * The painter: draws a session's resolved view into a host root's app
 * region and reports what the person did, by key.
 *
 * It reconciles rather than rebuilds. Every node is drawn once per key and
 * updated in place for each new tree; a container's elements are moved only
 * when their order changed, and focus, the caret and selection of a text
 * field are put back if a move disturbed them. A renderer that throws is
 * contained to its node, which is then drawn as a placeholder.
 *
 * It sends only what the tree offers: an event the node lists, or a prop the
 * node lets a painter write, always for the key of the node drawn. It never
 * evaluates anything from the definition and never touches the runtime.
 *
 * Fields being typed in: a text field sends its value after a pause in
 * typing (and at once on blur, on Enter and before any other request of the
 * view). While a value it sent has not been answered, or a typed value is
 * still waiting, the tree's value for that field is not written into it, so
 * a tree that echoes an earlier value cannot undo typing. Once every value
 * it sent has been answered, the field shows the tree's value again, so an
 * app that clears or rewrites a field is seen.
 */
import { applyAppDesign, applyRegionFamilies, familyValue, tokenProperty } from '../theme.ts';
import { clean, elements, setAttr, uniqueId } from '../dom.ts';
import { ACTIVATION_DELAY_MS } from '../root.ts';
import type { Activation, HostRoot } from '../root.ts';
import { idText } from '../approver.ts';
import { NOT_CONFIRMED_WORDS, endedWords } from '../words.ts';
import type { DoneMessage, Json, Question, ResolvedSurface, SessionResult, ShownView, ViewNode, ViewSession } from '@openappdefinition/view';
import { designInMode, doneOf } from '@openappdefinition/view';
import { createSaid } from '../said.ts';
import type { Said } from '../said.ts';
import { coreRenderers } from '../controls/index.ts';
import { iconElement } from '../controls/icons.ts';
import { takesKeys } from '../controls/canvas.ts';
import { onAnsweredNo, valuesBox } from '../confirm.ts';
import { createFormats } from './format.ts';
import { MAX_DEPTH, isNode, isPlain } from './tree.ts';
import { installFonts } from './fonts.ts';
import { appLanguage, directionOf, hostWords as englishWords, ordered, setAppLanguage, showOrdered } from '../text-order.ts';
import { DEFAULT_DESIGN as DEFAULT_TOKENS } from '../default-design.ts';
import type { ControlRenderer, ControlView, Formats, MountOptions, Mounted, Pacer, RenderContext, RequestOptions, SimplifiedPart } from './types.ts';

const TOKEN_NAME = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const HEX = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;
/** A language tag as an element's `lang` takes it: letters, digits and hyphens, at most 35 characters. */
const LANGUAGE_TAG = /^[A-Za-z0-9]{1,8}(?:-[A-Za-z0-9]{1,8}){0,4}$/;

/** The relative luminance of a color written #rrggbb, from 0 for black to 1 for white. */
function lightness(hex: string): number {
  const channel = (i: number): number => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}
const MAX_MESSAGES = 3;
/** The code the runtime gives a confirmation that ended unconfirmed. */
const DECLINED = 'action.declined';
/** The longest label of the control that asked that the approving button of a question in place repeats. */
const MAX_ACT_LABEL = 32;

/** A question asked in place, as drawn. */
interface AskEntry {
  element: HTMLElement;
  cancel: HTMLButtonElement;
  /** The key of the node that asked, where focus goes back when the question closes. */
  key: string | undefined;
  /** How long the approving button has been there to be seen, unmoved. */
  shown: Activation;
  /** Where it was attached at the last paint: a question attached somewhere else starts its delay again. */
  parent: Element | null;
  before: Element | null;
}

/** The approving button of a question in place: "Yes, " and the label of the control that asked, when that label is short and plain. */
export function askActWords(label: unknown): string {
  const text = typeof label === 'string' ? clean(label, 200).replace(/\s+/g, ' ').trim() : '';
  if (text === '' || Array.from(text).length > MAX_ACT_LABEL || text.replace(/[.!?\u2026]+$/u, '').trim().toLowerCase() === 'cancel') return 'Yes';
  return `Yes, ${/^[A-Z][a-z]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text}`;
}

/** The host's own words inside the app's region: the host's mark, which an app cannot draw, and a lead for assistive technology. */
function hostWords(e: ReturnType<typeof elements>, text: string): Node[] {
  return [iconElement(e, 'shield', undefined, true) ?? e.text(''), englishWords(e, e.h('span', { class: 'oad-visually-hidden' }, 'From this computer: '), text)];
}

interface NodeView {
  key: string;
  kind: string;
  node: ViewNode;
  view: ControlView;
  parent: NodeView | undefined;
  depth: number;
  containers: Set<Element>;
  pacers: Set<PacerImpl>;
  pending: number;
  failed: boolean;
  disposed: boolean;
  /** Drawn right after the node's element in its container: the node's error and a question asked at it. */
  extras: HTMLElement[];
  errorEl: HTMLElement | undefined;
  /** The mode of the design this view keeps its colors and those of the views inside it in (`keepMode`), whatever the page's. */
  keptMode?: string;
  /** The last node a canvas drew from: set once a canvas has drawn a scene, so its picture can be kept. */
  drew?: ViewNode;
  /** Whether a canvas that has drawn shows its last picture while its node is a placeholder (`keepsPicture`). */
  kept?: boolean;
  /** Ends the stretch of kept frames when its time is up (`keptMs`); cleared when the stretch ends or the view goes. */
  keptTimer?: ReturnType<typeof setTimeout>;
  /** The stretch of kept frames outlasted its time: the next paint replaces the canvas with the placeholder. */
  keptOver?: boolean;
}

/** One shown view of the navigation stack: the view itself, or a panel opened from the view beside it. */
interface Column {
  visit: number;
  element: HTMLElement;
  bar: HTMLElement;
  title: HTMLElement;
  level: 1 | 2;
  back: HTMLButtonElement;
  close: HTMLButtonElement;
  asks: HTMLElement;
  content: HTMLElement;
  empty: HTMLElement;
  /** The view's leading figures as last placed, drawn as its summary. */
  summary: HTMLElement | null;
}

/**
 * Where a view's leading figures go: in the band of the view's title when the
 * title and every figure side by side fit the view's width (`band`), and
 * otherwise directly under the title in one row with one column per figure
 * while they fit, the rest in balanced rows, so four figures never wrap as
 * three and one (`row`). Widths in CSS pixels; a width of 0 means the layout
 * is not known and gives a row with one column per figure.
 */
export function summaryLayout(view: { width: number; title: number }, figures: readonly number[], gap = 32): { place: 'band' | 'row'; columns: number } {
  const n = figures.length;
  if (n === 0) return { place: 'row', columns: 1 };
  if (!(view.width > 0)) return { place: 'row', columns: n };
  const total = figures.reduce((a, b) => a + b, 0) + gap * (n - 1);
  if (view.title > 0 && view.title + gap + total <= view.width) return { place: 'band', columns: n };
  const widest = Math.max(...figures, 1);
  const fit = Math.max(1, Math.min(n, Math.floor((view.width + gap) / (widest + gap))));
  const rows = Math.ceil(n / fit);
  return { place: 'row', columns: Math.ceil(n / rows) };
}

/** The core controls that hold a view's figures, and the figure itself. */
/** Controls that draw a card with a head of their own when they have a label (a group: a title). */
const CARD_CONTROLS = new Set(['canvas', 'chart', 'table', 'list', 'diagram'].map((n) => `org.openappdefinition.core:${n}`));
const GROUP = 'org.openappdefinition.core:group';
const CANVAS = 'org.openappdefinition.core:canvas';

/** The aspect a canvas keeps (width over height), as the canvas reads it. */
function canvasAspect(node: ViewNode): number {
  const a = node.props['aspect'];
  return typeof a === 'number' && Number.isFinite(a) && a >= 0.1 && a <= 10 ? a : 1;
}

/**
 * Whether the view drawn for a key keeps its picture for the node given now: a canvas that has drawn a scene, whose
 * node is now the host's placeholder for that same canvas (its scene could not be evaluated or does not fit). The
 * canvas then stays as it is, in the same element and at its size, and draws again from the next node that is a
 * canvas. The picture is kept for a short time only (`keptMs`): a scene that cannot be drawn within it is shown as the
 * placeholder, so a canvas that fails for good does not look like an app that stopped. A canvas that never drew, and
 * every other control, is replaced by the placeholder.
 */
function keepsPicture(v: NodeView, node: ViewNode): boolean {
  return v.kind === CANVAS && !v.failed && !v.disposed && v.keptOver !== true && v.drew !== undefined && node.control === null && isPlain(node.replaced) && node.replaced.by === 'placeholder' && node.replaced.requested === CANVAS;
}

/** How long a stretch of kept frames lasts at most, from its first kept frame, by default (`MountOptions.keptPictureMs`). */
const KEPT_PICTURE_MS = 2000;

/** After a canvas draws again, a stretch of kept frames of the same node that begins within this time is not announced again. */
const KEPT_QUIET_MS = 10_000;

/** Whether a view's body is one control that draws a card with a head of its own, which then is the app's card. */
function ownsCard(node: ViewNode): boolean {
  if (node.hidden) return false;
  if (node.control === GROUP) {
    const t = node.props['title'];
    return typeof t === 'string' && t.trim() !== '';
  }
  const l = node.accessibility?.label;
  return typeof node.control === 'string' && CARD_CONTROLS.has(node.control) && typeof l === 'string' && l.trim() !== '';
}

const FIGURE_HOLDERS = new Set(['org.openappdefinition.core:grid', 'org.openappdefinition.core:stack']);
const FIGURE = 'org.openappdefinition.core:stat';

/** The visible drawn nodes directly inside `el`. */
function shownChildren(el: Element): Element[] {
  return Array.from(el.children).filter((c) => c.hasAttribute('data-oad-key') && !c.hasAttribute('hidden'));
}

/** A grid or row made only of figures (two or more). */
function isFigureGroup(el: Element | undefined): el is HTMLElement {
  if (el === undefined || !FIGURE_HOLDERS.has(el.getAttribute('data-oad-control') ?? '')) return false;
  const kids = shownChildren(el);
  return kids.length >= 2 && kids.every((k) => k.getAttribute('data-oad-control') === FIGURE);
}

/** A view's leading figures: its content when that is only figures, or the first thing in the stack it starts with. */
export function leadingFigures(content: Element): HTMLElement | null {
  const rootEl = shownChildren(content)[0];
  if (rootEl === undefined) return null;
  if (isFigureGroup(rootEl)) return rootEl;
  if (rootEl.getAttribute('data-oad-control') !== 'org.openappdefinition.core:stack' || rootEl.getAttribute('data-direction') === 'horizontal') return null;
  const first = shownChildren(rootEl)[0];
  return isFigureGroup(first) ? first : null;
}

class PacerImpl implements Pacer {
  private waiting: { value: unknown } | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inflight = 0;
  private stopped = false;
  private readonly send: (value: unknown) => Promise<SessionResult | undefined>;
  private readonly idle: (() => void) | undefined;
  private readonly delay: number;

  constructor(send: (value: unknown) => Promise<SessionResult | undefined>, idle: (() => void) | undefined, delay: number) {
    this.send = send;
    this.idle = idle;
    this.delay = delay;
  }

  get busy(): boolean {
    return this.waiting !== undefined || this.inflight > 0;
  }

  set(value: unknown): void {
    if (this.stopped) return;
    this.waiting = { value };
    this.clearTimer();
    // Over a slow link one value at a time is on its way; the newest waits for the answer.
    if (this.inflight === 0) this.timer = setTimeout(() => this.flush(), this.delay);
  }

  flush(): void {
    this.clearTimer();
    const w = this.waiting;
    if (w === undefined || this.stopped) return;
    this.waiting = undefined;
    this.inflight++;
    let p: Promise<unknown>;
    try {
      p = this.send(w.value);
    } catch {
      p = Promise.resolve();
    }
    void p.then(
      () => this.answered(),
      () => this.answered(),
    );
  }

  cancel(): void {
    this.clearTimer();
    this.waiting = undefined;
  }

  stop(): void {
    this.cancel();
    this.stopped = true;
  }

  private answered(): void {
    this.inflight--;
    if (this.stopped) return;
    if (this.waiting !== undefined) {
      if (this.inflight === 0) {
        this.clearTimer();
        this.timer = setTimeout(() => this.flush(), this.delay);
      }
      return;
    }
    if (this.inflight === 0) {
      try {
        this.idle?.();
      } catch {
        // Bringing the field up to date is best effort.
      }
    }
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }
}

function normalizeResult(r: unknown): SessionResult {
  if (isPlain(r) && r['ok'] === true) {
    // What the app says it did, checked as anything from the session is.
    const done = doneOf(r);
    return done === undefined ? { ok: true } : { ok: true, done };
  }
  const error = isPlain(r) ? r['error'] : undefined;
  const code = isPlain(error) && typeof error['code'] === 'string' ? clean(error['code'], 64) : 'view.failed';
  const message = isPlain(error) && typeof error['message'] === 'string' ? clean(error['message'], 500) : 'The request could not be completed.';
  return { ok: false, error: { code, message } };
}

function isElement(x: unknown): x is HTMLElement {
  return x !== null && typeof x === 'object' && (x as Node).nodeType === 1 && typeof (x as Element).setAttribute === 'function';
}

function deepActive(root: HostRoot): Element | null {
  let a: Element | null = root.activeElement();
  while (a !== null && a.shadowRoot !== null && a.shadowRoot.activeElement !== null) a = a.shadowRoot.activeElement;
  return a;
}

const FOCUSABLE = 'a[href], [role="link"][tabindex], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

function focusables(container: Element): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.closest('[hidden], [inert]') === null);
}

/** Draws a session into a host root's app region. */
export function mount(session: ViewSession, root: HostRoot, options: MountOptions = {}): Mounted {
  const doc = root.document;
  const e = elements(doc);
  const { h } = e;
  const renderers: Record<string, ControlRenderer> = { ...coreRenderers() };
  for (const [name, r] of Object.entries(options.renderers ?? {})) if (typeof r === 'function') renderers[name] = r;
  // The painter's own figures (a stat, a table cell, a slider's output) are written in the locale of the session's surface
  // when it says one (an app with `localization`: the locale its texts are formatted in), so they agree with the app's
  // expressions and follow a change of language; otherwise in the locale the host gives.
  let formatsLocale = options.locale;
  let formats = createFormats({ locale: options.locale, timeZone: options.timeZone, currency: options.currency });
  const formatIn = (s: ResolvedSurface): void => {
    const locale = typeof s.locale === 'string' && s.locale !== '' ? s.locale : options.locale;
    if (locale === formatsLocale) return;
    formatsLocale = locale;
    formats = createFormats({ locale, timeZone: options.timeZone, currency: options.currency });
  };
  const delay = typeof options.inputDelayMs === 'number' && Number.isFinite(options.inputDelayMs) && options.inputDelayMs >= 0 ? Math.min(options.inputDelayMs, 5000) : 300;

  // The typefaces of the design, from the host's own origin when it says where the package's assets are served.
  if (options.assets !== undefined) installFonts(doc, options.assets);

  const maxShown = options.maxShown === 1 ? 1 : 2;
  const appName = (): string => {
    try {
      const n = options.appName?.();
      return typeof n === 'string' ? n : '';
    } catch {
      return '';
    }
  };
  const panelWidth = typeof options.panelWidth === 'number' && Number.isFinite(options.panelWidth) && options.panelWidth > 0 ? options.panelWidth : 900;
  const keptMs = typeof options.keptPictureMs === 'number' && Number.isFinite(options.keptPictureMs) && options.keptPictureMs >= 0 ? Math.min(options.keptPictureMs, 10_000) : KEPT_PICTURE_MS;
  const askDelay = typeof options.activationDelayMs === 'number' && Number.isFinite(options.activationDelayMs) && options.activationDelayMs >= 0 ? options.activationDelayMs : ACTIVATION_DELAY_MS;

  // The surface: messages, the shown views side by side (each with its title and its way back), a live region
  // that announces node errors once, and the overlay layer for the app's own dialogs.
  const messages = h('div', { class: 'oad-surface-messages', attrs: { 'aria-live': 'assertive' } });
  const views = h('div', { class: 'oad-surface-views' });
  const live = h('div', { class: 'oad-visually-hidden oad-surface-live', attrs: { role: 'status', 'aria-live': 'polite' } });
  const overlays = h('div', { class: 'oad-surface-overlays' });
  const main = h('div', { class: 'oad-surface-main' }, messages, views);
  // The host's line under the views, at their width, when it gives one.
  if (options.foot !== undefined && options.foot !== null && typeof options.foot === 'object') main.append(options.foot);
  const surface = h('div', { class: 'oad-surface', attrs: { 'data-oad-surface': true } }, main, live, overlays);
  // The app's language and direction, as the host told them, until a surface that carries its own arrives.
  setAppLanguage(root.app, appLanguage(undefined, options));
  const into = options.container !== undefined && options.container !== null && root.app.contains(options.container) ? options.container : root.app;
  into.appendChild(surface);

  let disposed = false;
  let ended = false;
  let current: ResolvedSurface | undefined;
  let designText = '';
  // The color tokens of the current design in each mode asked for, made once for each design: a canvas asks for them shape by shape.
  let colorsFor: { design: unknown; modes: Map<string, Record<string, unknown>>; shadows?: Map<string, Record<string, unknown>> } | undefined;
  const colorsIn = (mode: string): Record<string, unknown> => {
    const design = current?.design;
    let made = colorsFor;
    if (made === undefined || made.design !== design) colorsFor = made = { design, modes: new Map() };
    let colors = made.modes.get(mode);
    if (colors === undefined) {
      const tokens = isPlain(design) ? designInMode(design, mode === 'light' ? null : mode).tokens : undefined;
      colors = isPlain(tokens) && isPlain(tokens.color) ? (tokens.color as Record<string, unknown>) : {};
      made.modes.set(mode, colors);
    }
    return colors;
  };
  /** The levels of shadow of the design in a mode, kept with the colors of that mode; the default design's for a surface that carries none. */
  const shadowsIn = (mode: string): Record<string, unknown> => {
    colorsIn(mode);
    const made = colorsFor!;
    let shadows = made.shadows?.get(mode);
    if (shadows === undefined) {
      const design = current?.design;
      const tokens = isPlain(design) ? designInMode(design, mode === 'light' ? null : mode).tokens : undefined;
      if (isPlain(tokens) && isPlain(tokens.shadow) && Object.keys(tokens.shadow).length > 0) shadows = tokens.shadow as Record<string, unknown>;
      else {
        const inMode = mode === 'light' ? undefined : DEFAULT_TOKENS.modes?.[mode]?.shadow;
        shadows = { ...DEFAULT_TOKENS.tokens?.shadow, ...inMode };
      }
      (made.shadows ??= new Map()).set(mode, shadows);
    }
    return shadows;
  };
  /** The mode a view's colors are drawn in, as asked: the mode the nearest of it and the views around it keeps, or the page's. */
  const colorModeOf = (v: NodeView): string => {
    for (let p: NodeView | undefined = v; p !== undefined; p = p.parent) if (p.keptMode !== undefined) return p.keptMode;
    return root.mode;
  };
  // Views told when the page's mode changes, and the mode they last heard of.
  const modeListeners = new Map<() => void, NodeView>();
  let modeHeard = root.mode;
  let lastTop: number | undefined;
  const columns = new Map<number, Column>();
  const openers = new Map<number, Element>();
  // Questions asked at a node during this person's own event, drawn in place.
  const askEls = new Map<string, AskEntry>();
  let questionsAt = new Map<string, Question>();
  const askOwner = new WeakMap<HTMLElement, NodeView>();
  let placed = new Set<string>();
  let inerted: Element[] = [];
  const announced = new Set<string>();
  // The canvases whose stretch of kept frames is timed, and, by node key, the stretches announced and when each ended.
  const keptTimed = new Set<NodeView>();
  const keptSaid = new Map<string, { ended?: number }>();
  let shownAsked: number | undefined;
  const maps = new WeakMap<Element, Map<string, NodeView>>();
  const pacers = new Set<PacerImpl>();
  const reported = new Set<string>();
  let seen = new Set<string>();
  let afterPaint: (() => void)[] = [];
  /** The node that is the app's card and the title its head shows, while the app is drawn as a card whose body draws a card of its own. */
  let cardRoot: { key: string; title: string } | null = null;
  let noteItems: SimplifiedPart[] = [];
  let simplified: readonly SimplifiedPart[] = Object.freeze([]);
  let notesShown = '[]';

  const reportRender = (v: { key: string; node: ViewNode }, message: string): void => {
    if (reported.has(v.key)) return;
    reported.add(v.key);
    const detail = { key: v.key, control: v.node.control, message: clean(message, 300) };
    if (options.onRenderError !== undefined) {
      try {
        options.onRenderError(detail);
      } catch {
        // A failing callback changes nothing here.
      }
    } else {
      (globalThis as { console?: { warn(...a: unknown[]): void } }).console?.warn('A control could not be drawn and is shown as a placeholder.', detail);
    }
  };

  const showMessage = (error: { code: string; message: string }): void => {
    if (disposed) return;
    if (options.onError !== undefined) {
      try {
        options.onError({ code: error.code, message: error.message });
      } catch {
        // A failing callback changes nothing here.
      }
      return;
    }
    const text = clean(error.message, 500);
    for (const m of Array.from(messages.children)) if (m.getAttribute('data-message') === text) m.remove();
    const item = h(
      'div',
      { class: 'oad-notice oad-notice--danger oad-surface-message', attrs: { 'data-message': text, 'data-code': clean(error.code, 64) } },
      h('span', { class: 'oad-notice-mark', attrs: { 'aria-hidden': 'true' } }, '!'),
      h('p', { class: 'oad-grow' }, englishWords(e, h('span', { class: 'oad-strong' }, 'That did not work. '), text)),
    );
    const dismiss = h('button', { class: 'oad-btn oad-btn--quiet oad-btn--small oad-icon-btn', attrs: { type: 'button', 'aria-label': 'Dismiss this message' }, on: { click: () => item.remove() } }, iconElement(e, 'close'));
    item.append(dismiss);
    messages.prepend(item);
    while (messages.children.length > MAX_MESSAGES) messages.lastElementChild?.remove();
  };

  /**
   * Says once, quietly and in the host's words, that something the person did
   * needed their confirmation and ended unconfirmed without their answering no
   * here. It is not a failure: no "That did not work", and not passed to `onError`.
   */
  // What the app says it did after the person's own act: told to the mounter, or said for a moment in the host layer.
  let said: Said | undefined;
  const showDone = (done: DoneMessage, near: Element | null): void => {
    const pressed = near !== null && near.isConnected ? near : null;
    if (options.onDone !== undefined) {
      try {
        options.onDone({ ...done }, pressed);
      } catch {
        // A failing callback changes nothing here.
      }
      return;
    }
    said ??= createSaid(root, { area: () => into, language: () => appLanguage(current, options).language });
    said.show(done.message, pressed);
  };

  const showNotConfirmed = (): void => {
    if (disposed) return;
    for (const m of Array.from(messages.children)) if (m.getAttribute('data-message') === NOT_CONFIRMED_WORDS) m.remove();
    const item = h('div', { class: 'oad-notice oad-notice--neutral oad-surface-message oad-surface-unconfirmed oad-hosted', attrs: { role: 'status', 'data-by': 'host', 'data-message': NOT_CONFIRMED_WORDS } }, ...hostWords(e, NOT_CONFIRMED_WORDS));
    const dismiss = h('button', { class: 'oad-btn oad-btn--quiet oad-btn--small oad-icon-btn', attrs: { type: 'button', 'aria-label': 'Dismiss this message' }, on: { click: () => item.remove() } }, iconElement(e, 'close'));
    item.append(dismiss);
    messages.prepend(item);
    while (messages.children.length > MAX_MESSAGES) messages.lastElementChild?.remove();
  };

  const flushAll = (): void => {
    for (const p of [...pacers]) p.flush();
  };

  // The events this page sent that have no result yet, oldest first. A question one of them asked that the
  // person answered no to on this page (in place or in a dialog of this page) marks it: its declined result is
  // what the person chose, and nothing is said about it.
  const eventsOnTheWay: { key: string; answeredNo: boolean }[] = [];
  const markAnsweredNo = (key: string | undefined): void => {
    const sent = eventsOnTheWay.find((s) => !s.answeredNo && (key === undefined || s.key === key));
    if (sent !== undefined) sent.answeredNo = true;
  };
  // A dialog of this page carries no node: the oldest event still waiting is the one that asked, since the session runs them in turn.
  const stopAnsweredNo = onAnsweredNo(root, () => markAnsweredNo(undefined));

  const track = (v: NodeView | undefined, run: () => Promise<SessionResult>, opts: RequestOptions | undefined, event = false): Promise<SessionResult> => {
    // Nothing is sent once the session has ended.
    if (ended) return Promise.resolve({ ok: false, error: { code: 'action.failed', message: 'This app is no longer available to you.' } });
    const sent = event && v !== undefined ? { key: v.node.key, answeredNo: false } : undefined;
    if (sent !== undefined) eventsOnTheWay.push(sent);
    if (v !== undefined) {
      v.pending++;
      v.view.element.setAttribute('data-oad-pending', '');
    }
    let p: Promise<SessionResult>;
    try {
      p = Promise.resolve(run());
    } catch (err) {
      p = Promise.reject(err);
    }
    return p.then(normalizeResult, (): SessionResult => ({ ok: false, error: { code: 'view.failed', message: 'The request could not be sent.' } })).then((r) => {
      if (v !== undefined) {
        v.pending--;
        if (v.pending <= 0 && !v.disposed) v.view.element.removeAttribute('data-oad-pending');
      }
      if (sent !== undefined) eventsOnTheWay.splice(eventsOnTheWay.indexOf(sent), 1);
      if (r.ok && r.done !== undefined && sent !== undefined && !disposed) showDone(r.done, v?.view.element ?? null);
      if (!r.ok && !disposed) {
        const report = opts?.report;
        const show = report === undefined ? true : typeof report === 'function' ? report(r.error) : report;
        // A confirmation the person declined is not a failure: their own no here says nothing, any other says one quiet line.
        if (r.error.code === DECLINED) {
          if (show && sent?.answeredNo !== true) showNotConfirmed();
        } else if (show) showMessage(r.error);
      }
      return r;
    });
  };

  // Dialogs drawn inside the app region.
  const modals: HTMLElement[] = [];
  const modalReturn = new Map<HTMLElement, Element | null>();
  const applyInert = (): void => {
    const top = modals[modals.length - 1];
    // A session that ended stays inert from then on, whatever opens and closes afterwards.
    setAttr(main, 'inert', top !== undefined || ended);
    for (const o of Array.from(overlays.children)) {
      const active = modals.includes(o as HTMLElement);
      setAttr(o, 'inert', active && o !== top);
    }
    surface.toggleAttribute('data-oad-modal', top !== undefined);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    const top = modals[modals.length - 1];
    if (top === undefined || event.key !== 'Tab') return;
    const list = focusables(top);
    if (list.length === 0) {
      event.preventDefault();
      return;
    }
    const active = deepActive(root);
    const first = list[0] as HTMLElement;
    const last = list[list.length - 1] as HTMLElement;
    const inside = active !== null && top.contains(active);
    if (event.shiftKey && (!inside || active === first)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (!inside || active === last)) {
      event.preventDefault();
      first.focus();
    }
  };
  const onFocusIn = (event: FocusEvent): void => {
    const top = modals[modals.length - 1];
    const target = event.target as Element | null;
    if (top === undefined || target === null || top.contains(target)) return;
    (focusables(top)[0] ?? top).focus();
  };
  surface.addEventListener('keydown', onKeyDown);
  surface.addEventListener('focusin', onFocusIn);

  // The keyboard of a game: owed to the next canvas that takes keys to arrive, after the surface that had it left the
  // drawing with none to take it. The focus landing anywhere, or a pointer's press anywhere in the document, settles it.
  let keysOwed = false;
  let drawnOnce = false;
  // What a change of view would have focused while this document did not have the focus, given when the window gets it back.
  let viewOwed: HTMLElement | null = null;
  const settleKeys = (): void => {
    keysOwed = false;
    viewOwed = null;
  };
  doc.addEventListener('focusin', settleKeys, true);
  doc.addEventListener('pointerdown', settleKeys, true);
  /** The surfaces of canvases that take keys in `within`, in document order. */
  const keyBoards = (within: Element): HTMLElement[] => Array.from(within.querySelectorAll<HTMLElement>('canvas')).filter((b) => takesKeys(b) && b.closest('[hidden], [inert]') === null);
  /**
   * Whether the painter may hand the keyboard to a canvas now: never at the first draw, never while this document
   * does not have the focus (a frame in a page whose focus is elsewhere, a tab in the background), and never while
   * a dialog, a host's sheet or a question is open over the app.
   */
  const mayTakeKeys = (): boolean => keysAllowed() && hasFocus();
  /** The gates of `mayTakeKeys` but the document's own focus. */
  const keysAllowed = (): boolean => drawnOnce && !disposed && !ended && modals.length === 0 && askEls.size === 0 && questionsAt.size === 0 && !root.layer.hasAttribute('data-active') && root.app.closest('[inert]') === null;
  const hasFocus = (): boolean => {
    try {
      return doc.hasFocus();
    } catch {
      return false;
    }
  };
  /** Whether nothing has the focus but the document's body or the app's own root, or the surface that just left (`gone`). */
  const focusFree = (gone: Element | null): boolean => {
    const free = (el: Element | null): boolean => el === null || el === gone || el === doc.body || el === doc.documentElement || el === root.element || el === root.app;
    const outer = doc.activeElement;
    return free(deepActive(root)) && (free(outer) || outer === root.host);
  };
  // Owed while this document did not have the focus (a tab in the background): when the window gets the focus back,
  // the first canvas that takes keys in the top view takes the keyboard, if nothing else has the focus.
  const onWindowFocus = (): void => {
    const owed = viewOwed;
    viewOwed = null;
    if (!focusFree(null)) return;
    const top = lastTop === undefined ? undefined : columns.get(lastTop);
    const to = keysOwed && mayTakeKeys() && top !== undefined ? keyBoards(top.element)[0] : undefined;
    if (to !== undefined) {
      keysOwed = false;
      to.focus({ preventScroll: true });
    } else if (owed !== null && owed.isConnected && !disposed) owed.focus({ preventScroll: false });
  };
  doc.defaultView?.addEventListener('focus', onWindowFocus);

  /** The name a placeholder shows for its node: the node's accessible label, or words for any part. */
  const placeholderLabel = (node: ViewNode): string => (typeof node.accessibility?.label === 'string' && node.accessibility.label.trim() !== '' ? clean(node.accessibility.label, 200) : 'A part of this app');
  const placeholderView = (v: NodeView, reason: 'placeholder' | 'missing' | 'failed' | 'malformed'): ControlView => {
    const label = h('span', { class: 'oad-strong' });
    const why = h('span', { class: 'oad-small oad-muted' });
    const element = h('div', { class: 'oad-placeholder', attrs: { role: 'note' } }, iconElement(e, 'info'), h('span', { class: 'oad-placeholder-text' }, label, why));
    return {
      element,
      update(node) {
        const l = placeholderLabel(node);
        showOrdered(e, label, l);
        why.replaceChildren(englishWords(e, reason === 'failed' || reason === 'malformed' ? 'could not be drawn here.' : 'cannot be shown by this host.'));
        setAttr(element, 'data-oad-placeholder', reason);
      },
    };
  };

  const kindOf = (node: ViewNode): string => {
    if (node.control === null) return '#placeholder';
    return Object.hasOwn(renderers, node.control) ? node.control : `#missing:${node.control}`;
  };

  /*
   * An embedded part shown in another language or direction than the app
   * around it: the element of its view's root carries the part's language
   * and direction, so everything inside reads as the part's region as the
   * app's own reads as the app's. A part that declares no language gets an
   * empty `lang`, so it does not take the app's. Only what was set here is
   * taken away again; a node without `region` is drawn as before.
   */
  const regions = new WeakSet<Element>();
  const markRegion = (el: HTMLElement, node: ViewNode): void => {
    const region = isPlain(node.region) ? node.region : undefined;
    const direction = region?.direction === 'rtl' || region?.direction === 'ltr' ? region.direction : undefined;
    if (region === undefined || direction === undefined) {
      if (regions.has(el)) {
        regions.delete(el);
        el.removeAttribute('lang');
        el.removeAttribute('dir');
        el.removeAttribute('data-oad-region');
        applyRegionFamilies(el, undefined, root.mode, undefined);
      }
      return;
    }
    const language = typeof region.language === 'string' && LANGUAGE_TAG.test(region.language) ? region.language : '';
    regions.add(el);
    if (el.getAttribute('lang') !== language) el.setAttribute('lang', language);
    if (el.getAttribute('dir') !== direction) el.setAttribute('dir', direction);
    if (!el.hasAttribute('data-oad-region')) el.setAttribute('data-oad-region', '');
    applyRegionFamilies(el, current?.design, root.mode, direction);
  };
  /** The families of every region drawn, again: after the app's design or this page's mode changed. */
  const redrawRegionFamilies = (): void => {
    for (const el of Array.from(surface.querySelectorAll('[data-oad-region]'))) {
      const dir = el.getAttribute('dir');
      if (regions.has(el) && (dir === 'ltr' || dir === 'rtl')) applyRegionFamilies(el as HTMLElement, current?.design, root.mode, dir);
    }
  };
  /** The direction the app's own families are written for: the direction its region reads in, left to right where it has no language. */
  const familiesDirection = (s: ResolvedSurface): 'ltr' | 'rtl' => {
    const shown = appLanguage(s, options);
    return shown.language !== null && shown.direction === 'rtl' ? 'rtl' : 'ltr';
  };

  /**
   * The attributes every drawn node carries, and what is drawn right after it. A canvas that keeps its picture
   * (`kept`) keeps the control and the language it was drawn with, is marked `data-oad-kept`, and adds nothing to the
   * notes of parts shown in a simpler form: it is shown, from its last picture, and a note that came and went with
   * each frame would only flicker.
   */
  const markCommon = (v: NodeView, kept = false): void => {
    const el = v.view.element;
    const node = v.node;
    el.setAttribute('data-oad-key', node.key);
    if (node.control !== null) el.setAttribute('data-oad-control', node.control);
    else if (!kept) el.removeAttribute('data-oad-control');
    setAttr(el, 'hidden', node.hidden || el.hasAttribute('data-oad-self-hidden'));
    if (!kept) markRegion(el, node);
    setAttr(el, 'data-oad-kept', kept);
    const degraded = node.replaced !== null || node.degraded.length > 0;
    setAttr(el, 'data-oad-degraded', degraded);
    setAttr(el, 'data-oad-replaced', node.replaced === null ? null : clean(node.replaced.by, 32));
    if (degraded && !node.hidden && !kept) {
      const label = node.accessibility.label !== null && node.accessibility.label.trim() !== '' ? clean(node.accessibility.label, 120) : 'A part of this view';
      const key = node.key;
      if (node.replaced !== null && node.replaced.by !== 'placeholder') noteItems.push({ key, label, note: node.replaced.by === 'fallback' ? 'is shown with the app’s simpler alternative.' : 'is shown with a simpler control.' });
      else if (node.replaced !== null) noteItems.push({ key, label, note: 'cannot be shown by this host.' });
      if (node.degraded.length > 0) noteItems.push({ key, label, note: `is shown with less detail: ${node.degraded.map((d) => clean(d, 200)).join('; ')}` });
    }
    // What is drawn right after the node: the failure of its last handler, and a question asked at it.
    const extras: HTMLElement[] = [];
    // A declined confirmation is never shown at the control as a failure: the person's own no here needs no word,
    // and any other decline is said once, quietly, at the top when its result arrives.
    const error = isPlain(node.error) && typeof node.error.message === 'string' && node.error.code !== DECLINED ? node.error : null;
    if (error !== null && !node.hidden) {
      const by = error.by === 'app' ? 'app' : 'host';
      const text = clean(error.message, 500);
      let el = v.errorEl;
      if (el === undefined || el.getAttribute('data-by') !== by) {
        el?.remove();
        el = h('div', { class: by === 'host' ? 'oad-node-error oad-hosted' : 'oad-node-error', attrs: { 'data-by': by } });
        v.errorEl = el;
      }
      if (el.getAttribute('data-text') !== text) {
        el.setAttribute('data-text', text);
        if (by === 'app') el.replaceChildren(iconElement(e, 'warning') ?? '', h('span', null, ordered(e, text)));
        else el.replaceChildren(...hostWords(e, text));
      }
      extras.push(el);
      // Announced to assistive technology once per node and message.
      const said = `${node.key}\u0000${text}`;
      if (!announced.has(said)) {
        announced.add(said);
        afterPaint.push(() => {
          live.textContent = '';
          live.textContent = text;
        });
      }
    } else if (v.errorEl !== undefined) {
      v.errorEl.remove();
      v.errorEl = undefined;
    }
    const q = questionsAt.get(node.key);
    if (q !== undefined && !node.hidden) {
      const ask = askElement(q, node);
      askOwner.set(ask, v);
      extras.push(ask);
      placed.add(q.id);
    }
    v.extras = extras;
  };

  /**
   * A question asked during this person's own event, drawn at the control that raised it. Up front: the
   * message (or the action's description put as the question), "Yes" and "Cancel". "Details" opens, in place,
   * the action with its part path, its description and the input whole; it answers nothing.
   */
  const askElement = (q: Question, target: ViewNode | undefined): HTMLElement => {
    const known = askEls.get(q.id);
    if (known !== undefined) return known.element;
    const msgId = uniqueId('oad-ask');
    const detailsId = uniqueId('oad-ask-details');
    const message = q.message !== null && isPlain(q.message) && typeof q.message.text === 'string' ? q.message : null;
    const description = clean(typeof q.description === 'string' ? q.description : '', 300).trim();
    // The direction of the language the description is written in, when the runtime says it.
    const descriptionDirection = q.descriptionDirection === 'ltr' || q.descriptionDirection === 'rtl' ? q.descriptionDirection : undefined;
    const act = askActWords(target?.accessibility?.label);
    let entry: AskEntry;
    const answer = (yes: boolean): void => {
      if (yes && entry.shown.elapsed() < askDelay) return;
      if (!yes && typeof q.key === 'string') markAnsweredNo(q.key);
      // An answer that arrives after the runtime stopped waiting is refused: the question has already gone, and that is no error.
      void track(undefined, () => session.answer(q.id, yes), { report: (err) => err.code !== 'action.forbidden' });
    };
    // The act keeps the tone of the control that asked: a destructive control asks with a destructive button.
    const destructive = target !== undefined && target.props['destructive'] === true;
    const yes = h('button', { class: ['oad-btn', destructive ? 'oad-btn--danger' : 'oad-btn--primary'], attrs: { type: 'button', 'data-action': 'confirm' }, on: { click: () => answer(true) } }, act === 'Yes' ? englishWords(e, act) : englishWords(e, 'Yes, ', ordered(e, act.slice('Yes, '.length)))) as HTMLButtonElement;
    const cancel = h('button', { class: 'oad-btn', attrs: { type: 'button', 'data-action': 'cancel' }, on: { click: () => answer(false) } }, englishWords(e, 'Cancel')) as HTMLButtonElement;
    const text =
      message !== null
        ? message.by === 'app'
          ? h('p', { class: 'oad-ask-message', attrs: { id: msgId, 'data-by': 'app' } }, ordered(e, clean(message.text, 500)))
          : h('p', { class: 'oad-ask-message oad-hosted', attrs: { id: msgId, 'data-by': 'host' } }, ...hostWords(e, clean(message.text, 500)))
        : description !== ''
          ? h('p', { class: 'oad-ask-message', attrs: { id: msgId, 'data-by': 'app' } }, ordered(e, description.replace(/[.?!]+$/, ''), descriptionDirection), '?')
          : h('p', { class: 'oad-ask-message oad-hosted', attrs: { id: msgId, 'data-by': 'host' } }, ...hostWords(e, 'Run this action?'));
    // The details, drawn only when the person opens them: the values are not repeated to them unasked.
    const region = h('div', { class: 'oad-ask-details', attrs: { id: detailsId, hidden: true } });
    const toggle = h('button', { class: 'oad-btn oad-btn--quiet oad-btn--small oad-ask-toggle', attrs: { type: 'button', 'data-action': 'details', 'aria-expanded': 'false', 'aria-controls': detailsId } }, englishWords(e, 'Details')) as HTMLButtonElement;
    toggle.addEventListener('click', () => {
      const open = region.hidden;
      if (open && region.firstChild === null) {
        const part = Array.isArray(q.part) ? q.part.filter((p): p is string => typeof p === 'string') : [];
        const name = [...part, typeof q.action === 'string' ? q.action : ''].filter((p) => p !== '').join('.');
        const cut = Array.isArray((q as { cut?: unknown }).cut) ? ((q as { cut?: unknown }).cut as { pointer: string; length: number }[]) : undefined;
        const hasInput = !(q.input === null || q.input === undefined || (isPlain(q.input) && Object.keys(q.input).length === 0));
        region.append(
          description === '' ? h('p', { class: 'oad-muted' }, 'The app does not say what this action does.') : h('div', { class: 'oad-ask-fact' }, h('span', { class: 'oad-ask-label' }, 'What it does, in the app’s words'), h('p', { class: 'oad-ask-app', attrs: { 'data-by': 'app' } }, ordered(e, description, descriptionDirection))),
          h('p', { class: 'oad-ask-id' }, 'Action ', idText(e, name, 160)),
          h('div', { class: 'oad-ask-input' }, h('span', { class: 'oad-ask-label' }, hasInput ? 'With these values' : 'With no values'), hasInput ? valuesBox(e, q.input, cut) : null),
        );
      }
      region.hidden = !open;
      toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    const element = h('div', { class: 'oad-ask', attrs: { role: 'group', 'aria-labelledby': msgId, 'data-question': clean(q.id, 64) } }, text, h('div', { class: 'oad-ask-actions' }, yes, cancel, toggle), region);
    element.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'Escape' || event.key === 'Esc') {
        event.preventDefault();
        event.stopPropagation();
        answer(false);
      }
    });
    entry = { element, cancel, key: typeof q.key === 'string' ? q.key : undefined, shown: root.activation(() => yes), parent: null, before: null };
    askEls.set(q.id, entry);
    // Focus starts on the declining button, as in every confirmation.
    afterPaint.push(() => cancel.focus({ preventScroll: false }));
    return element;
  };

  const disposeView = (v: NodeView): void => {
    if (v.disposed) return;
    v.disposed = true;
    stopKept(v);
    for (const c of v.containers) {
      const m = maps.get(c);
      if (m !== undefined) for (const child of m.values()) disposeView(child);
      maps.delete(c);
    }
    for (const p of v.pacers) {
      p.stop();
      pacers.delete(p);
    }
    try {
      v.view.dispose?.();
    } catch {
      // Disposal is best effort.
    }
    v.view.element.remove();
    // A question's element moves to the node drawn for its key next; it is removed only by the view that holds it now.
    for (const x of v.extras) if (askOwner.get(x) === v) x.remove();
    v.errorEl?.remove();
  };

  /**
   * Whether the view, or one it is drawn inside, is a canvas that keeps its picture: nothing in it raises an event or
   * writes a value then (the tree holds no canvas, and the controls drawn inside it are from its last good node).
   */
  const inKept = (v: NodeView): boolean => {
    for (let p: NodeView | undefined = v; p !== undefined; p = p.parent) if (p.kept === true) return true;
    return false;
  };

  const contextFor = (v: NodeView): RenderContext => {
    // The computed direction of the control's own element: the app's region's, or the region of the part it is in.
    const ownDirection = (): 'ltr' | 'rtl' => {
      try {
        const own = v.view?.element;
        return directionOf(own !== undefined && isElement(own) && own.isConnected ? own : surface);
      } catch {
        return 'ltr';
      }
    };
    const ctx: RenderContext = {
      e,
      document: doc,
      node: () => v.node,
      can: (name) => !ended && !v.disposed && !v.node.hidden && !v.node.disabled && !inKept(v) && v.node.events.includes(name),
      canWrite: (prop) => !ended && !v.disposed && !v.node.hidden && !v.node.disabled && !inKept(v) && Object.hasOwn(v.node.writable, prop),
      handles: (name) => v.node.handled.includes(name),
      event(name, payload, opts) {
        if (disposed || !ctx.can(name)) return Promise.resolve(undefined);
        flushAll();
        const body = isPlain(payload) ? payload : {};
        return track(v, () => session.event(v.node.key, name, body), opts, true);
      },
      input(prop, value, opts) {
        if (disposed || !ctx.canWrite(prop)) return Promise.resolve(undefined);
        flushAll();
        return track(v, () => session.input(v.node.key, prop, value), opts);
      },
      pacer(send, idle) {
        const p = new PacerImpl(send, idle, delay);
        v.pacers.add(p);
        pacers.add(p);
        return p;
      },
      flush: flushAll,
      children: (container, nodes) => reconcile(container, nodes, v),
      ancestor(control) {
        for (let p = v.parent; p !== undefined; p = p.parent) if (p.node.control === control) return p.node;
        return undefined;
      },
      depth(control) {
        let n = 0;
        for (let p = v.parent; p !== undefined; p = p.parent) if (p.node.control === control) n++;
        return n;
      },
      ancestors() {
        const out: ViewNode[] = [];
        for (let p = v.parent; p !== undefined; p = p.parent) out.push(p.node);
        return out;
      },
      // Read when used, never kept: the formats follow the surface's locale, and a control drawn before a change of
      // language writes its next figure in the new one.
      get format() {
        return formats as Formats;
      },
      files: options.files,
      ...(typeof options.holdLinks === 'function' ? { holdLinks: options.holdLinks } : {}),
      ...(typeof options.holdPictures === 'function' ? { holdPictures: options.holdPictures } : {}),
      get currency() {
        return formats.defaultCurrency;
      },
      colorVar(name, fallback = '--oad-ui-text') {
        const fb = /^--oad-[a-z0-9-]{1,64}$/.test(fallback) ? fallback : '--oad-ui-text';
        if (typeof name !== 'string' || !TOKEN_NAME.test(name)) return `var(${fb})`;
        return `var(${tokenProperty('color', name)}, var(${fb}))`;
      },
      colorValue(name, fallback) {
        const colors = colorsIn(colorModeOf(v));
        const pick = (n: unknown): string | undefined => {
          if (typeof n !== 'string' || !Object.hasOwn(colors, n)) return undefined;
          const c = colors[n];
          return typeof c === 'string' && HEX.test(c) ? c : undefined;
        };
        return pick(name) ?? pick(fallback) ?? '#808080';
      },
      shadowValue(level) {
        const mode = colorModeOf(v);
        const found = shadowsIn(mode)[level];
        if (!isPlain(found)) return undefined;
        const { offset, blur, opacity } = found;
        const size = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1000;
        if (!size(offset) || !size(blur) || typeof opacity !== 'number' || !(opacity >= 0 && opacity <= 1)) return undefined;
        const colors = colorsIn(mode);
        const hex = (n: string): string | undefined => {
          const c = colors[n];
          return typeof c === 'string' && HEX.test(c) ? c.slice(0, 7) : undefined;
        };
        const ink = hex('text') ?? '#000000';
        const ground = hex('surface') ?? '#ffffff';
        // In a mode whose ink is lighter than its ground a shadow in the ink would read as a glow: it is black there.
        return { offset, blur, opacity, color: lightness(ink) > lightness(ground) ? '#000000' : ink };
      },
      keepMode(mode) {
        v.keptMode = typeof mode === 'string' && /^[a-z][a-zA-Z0-9]{0,63}$/.test(mode) ? mode : undefined;
      },
      onModeChange(listener) {
        if (typeof listener !== 'function' || v.disposed) return () => undefined;
        const once = (): void => listener();
        modeListeners.set(once, v);
        return () => {
          modeListeners.delete(once);
        };
      },
      fontFamily(token = 'body') {
        const types = isPlain(current?.design?.tokens?.type) ? (current!.design.tokens.type as Record<string, unknown>) : {};
        const t = Object.hasOwn(types, token) ? types[token] : undefined;
        return familyValue(isPlain(t) ? t['family'] : undefined, ownDirection()) ?? 'system-ui, sans-serif';
      },
      fontWeight(token) {
        const types = isPlain(current?.design?.tokens?.type) ? (current!.design.tokens.type as Record<string, unknown>) : {};
        const t = Object.hasOwn(types, token) ? types[token] : undefined;
        const w = isPlain(t) ? t['weight'] : undefined;
        return typeof w === 'number' && Number.isInteger(w) && w >= 1 && w <= 1000 ? w : token === 'emphasis' ? 600 : 400;
      },
      motionValue(name) {
        const motion = isPlain(current?.design?.tokens?.motion) ? (current!.design.tokens.motion as Record<string, unknown>) : {};
        const ms = Object.hasOwn(motion, name) ? motion[name] : undefined;
        return typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : undefined;
      },
      icon: (name, label) => iconElement(e, name, label),
      id: (prefix) => uniqueId(prefix.replace(/[^a-z0-9-]/gi, '').slice(0, 24) || 'n'),
      overlays,
      modal(overlay) {
        if (!modals.includes(overlay)) {
          modalReturn.set(overlay, deepActive(root));
          modals.push(overlay);
          applyInert();
        }
        return () => {
          const i = modals.indexOf(overlay);
          if (i < 0) return;
          modals.splice(i, 1);
          applyInert();
          const back = modalReturn.get(overlay) ?? null;
          modalReturn.delete(overlay);
          if (!disposed && back !== null && back.isConnected && typeof (back as HTMLElement).focus === 'function') {
            try {
              (back as HTMLElement).focus();
            } catch {
              // The element can no longer take focus.
            }
          }
        };
      },
      card: () => (v.parent === undefined && cardRoot !== null && cardRoot.key === v.node.key ? cardRoot.title : null),
      afterPaint: (fn) => {
        afterPaint.push(fn);
      },
      ordered: (text, known) => ordered(e, text, known),
      hostWords: (...children) => englishWords(e, ...children),
      direction: ownDirection,
      notify: (error) => showMessage(error),
    };
    return ctx;
  };

  const createView = (node: ViewNode, parent: NodeView | undefined): NodeView => {
    const v: NodeView = { key: node.key, kind: kindOf(node), node, view: undefined as unknown as ControlView, parent, depth: (parent?.depth ?? 0) + 1, containers: new Set(), pacers: new Set(), pending: 0, failed: false, disposed: false, extras: [], errorEl: undefined };
    const kind = v.kind;
    if (kind === '#placeholder') v.view = placeholderView(v, 'placeholder');
    else if (kind.startsWith('#missing:')) v.view = placeholderView(v, 'missing');
    else {
      try {
        v.view = (renderers[kind] as ControlRenderer)(contextFor(v));
        if (v.view === null || typeof v.view !== 'object' || typeof v.view.update !== 'function' || !isElement(v.view.element)) throw new Error('the renderer returned no drawing');
        v.view.update(node);
        if (kind === CANVAS) drewFrom(v, node);
      } catch (err) {
        failView(v, err);
        return v;
      }
    }
    try {
      if (!v.failed && (kind === '#placeholder' || kind.startsWith('#missing:'))) v.view.update(node);
    } catch (err) {
      failView(v, err);
      return v;
    }
    markCommon(v);
    return v;
  };

  const failView = (v: NodeView, err: unknown): void => {
    reportRender(v, err instanceof Error ? err.message : String(err));
    const old = v.view as ControlView | undefined;
    // Whatever the failed drawing created inside is let go.
    for (const c of v.containers) {
      const m = maps.get(c);
      if (m !== undefined) for (const child of m.values()) disposeView(child);
      maps.delete(c);
    }
    v.containers.clear();
    for (const p of v.pacers) {
      p.stop();
      pacers.delete(p);
    }
    v.pacers.clear();
    try {
      old?.dispose?.();
    } catch {
      // Disposal is best effort.
    }
    v.failed = true;
    v.kind = '#failed';
    v.view = placeholderView(v, 'failed');
    v.view.update(v.node);
    if (old !== undefined && isElement(old.element) && old.element.parentNode !== null) old.element.replaceWith(v.view.element);
    markCommon(v);
  };

  const updateView = (v: NodeView, node: ViewNode): void => {
    v.node = node;
    // A stretch of kept frames ends with the next node that is a canvas; its return is not announced.
    if (v.kept === true) {
      v.kept = false;
      stopKept(v);
    }
    try {
      v.view.update(node);
    } catch (err) {
      failView(v, err);
      return;
    }
    if (v.kind === CANVAS) drewFrom(v, node);
    markCommon(v);
  };

  /** The node drawn for `node` in `container`: the node a kept canvas last drew from, otherwise `node` itself. */
  const drawnFor = (container: Element, node: ViewNode): ViewNode => {
    const v = maps.get(container)?.get(node.key);
    return v !== undefined && v.drew !== undefined && keepsPicture(v, node) ? v.drew : node;
  };

  /** A canvas drew from `node`: its picture can be kept from now on, and a stretch of its key that was announced has ended. */
  const drewFrom = (v: NodeView, node: ViewNode): void => {
    v.drew = node;
    const said = keptSaid.get(node.key);
    if (said !== undefined && said.ended === undefined) said.ended = performance.now();
  };

  /** Stops the time of a stretch of kept frames. */
  const stopKept = (v: NodeView): void => {
    if (v.keptTimer !== undefined) clearTimeout(v.keptTimer);
    v.keptTimer = undefined;
    keptTimed.delete(v);
  };

  /**
   * The time of a stretch of kept frames is up while the node is still a placeholder: the surface already drawn is
   * painted once more, and this time the canvas is replaced by the placeholder (`keptOver`), its note handed on with
   * the others. Nothing happens once the stretch has ended, the view is gone, the session ended or the painter was
   * disposed.
   */
  const keptTimeUp = (v: NodeView): void => {
    v.keptTimer = undefined;
    keptTimed.delete(v);
    if (disposed || ended || v.disposed || v.kept !== true) return;
    v.keptOver = true;
    // A paint already on its way draws the newest surface, and this canvas with it.
    if (!scheduled && current !== undefined) schedule(current);
  };

  /**
   * A canvas that has drawn keeps its picture while its node is the host's placeholder (`keepsPicture`), for at most
   * `keptMs` from the first kept frame of the stretch: the view is not drawn again, so its element, its size, its
   * focus and its picture stay, and it raises nothing (`inKept`). The first kept frame of a stretch tells assistive
   * technology, in the placeholder's words, that the part cannot be shown; a stretch of the same node that begins
   * within `KEPT_QUIET_MS` of the canvas drawing again is not announced, whether or not the canvas was replaced by
   * the placeholder in between.
   */
  const keepView = (v: NodeView, node: ViewNode): void => {
    const began = v.kept !== true;
    v.node = node;
    v.kept = true;
    markCommon(v, true);
    if (!began) return;
    stopKept(v);
    v.keptTimer = setTimeout(() => keptTimeUp(v), keptMs);
    keptTimed.add(v);
    if (node.hidden) return;
    const now = performance.now();
    const last = keptSaid.get(node.key);
    if (last !== undefined && (last.ended === undefined || now - last.ended < KEPT_QUIET_MS)) return;
    for (const [k, s] of keptSaid) if (s.ended !== undefined && now - s.ended >= KEPT_QUIET_MS) keptSaid.delete(k);
    keptSaid.set(node.key, {});
    const text = `${placeholderLabel(node)} cannot be shown by this host.`;
    afterPaint.push(() => {
      live.textContent = '';
      live.textContent = text;
    });
  };

  const malformed = (key: string, parent: NodeView | undefined): NodeView => {
    const node: ViewNode = {
      key, pointer: '', part: [], id: null, control: null, replaced: null, degraded: [], accessibility: { role: 'note', alternateRoles: [], label: null, keyboard: [] },
      variant: null, props: {}, hidden: false, disabled: false, events: [], handled: [], writable: {}, problems: [], blocked: [], error: null, display: null, children: [], slots: {},
    };
    const v: NodeView = { key, kind: '#malformed', node, view: undefined as unknown as ControlView, parent, depth: (parent?.depth ?? 0) + 1, containers: new Set(), pacers: new Set(), pending: 0, failed: true, disposed: false, extras: [], errorEl: undefined };
    v.view = placeholderView(v, 'malformed');
    v.view.update(node);
    markCommon(v);
    return v;
  };

  function reconcile(container: Element, nodes: readonly ViewNode[], parent: NodeView | undefined): void {
    if (disposed || parent?.disposed === true) return;
    const before = maps.get(container) ?? new Map<string, NodeView>();
    if (parent !== undefined) parent.containers.add(container);
    const next = new Map<string, NodeView>();
    const order: NodeView[] = [];
    const list = Array.isArray(nodes) ? nodes : [];
    const depth = (parent?.depth ?? 0) + 1;
    for (const raw of list) {
      if (!isNode(raw) || depth > MAX_DEPTH) {
        const key = `#malformed:${order.length}`;
        if (parent !== undefined) reportRender({ key: `${parent.key}/${key}`, node: parent.node }, depth > MAX_DEPTH ? 'the view is nested too deeply' : 'a node of the tree is malformed');
        const old = before.get(key);
        const v = old !== undefined && old.kind === '#malformed' ? old : malformed(key, parent);
        next.set(key, v);
        order.push(v);
        continue;
      }
      if (seen.has(raw.key) || next.has(raw.key)) {
        reportRender({ key: `#duplicate:${raw.key}`, node: raw }, 'two nodes of the tree have the same key; the second is not drawn');
        continue;
      }
      seen.add(raw.key);
      let v = before.get(raw.key);
      if (v !== undefined && keepsPicture(v, raw)) {
        keepView(v, raw);
        next.set(raw.key, v);
        order.push(v);
        continue;
      }
      if (v !== undefined && v.kind !== kindOf(raw) && !(v.failed && v.kind === '#failed' && v.node.control === raw.control)) {
        disposeView(v);
        v = undefined;
      }
      if (v === undefined) v = createView(raw, parent);
      else updateView(v, raw);
      next.set(raw.key, v);
      order.push(v);
    }
    for (const [k, v] of before) if (!next.has(k) || next.get(k) !== v) disposeView(v);
    maps.set(container, next);
    let cursor = container.firstChild;
    for (const v of order) {
      for (const el of [v.view.element, ...v.extras]) {
        if (el === cursor) cursor = cursor.nextSibling;
        else container.insertBefore(el, cursor);
      }
    }
  }

  /** A shown view's frame: its title (the page's `h1` for the first shown view, `h2` for a panel), its way back and its content. */
  const makeColumn = (visit: number): Column => {
    const titleId = uniqueId('oad-view-title');
    const title = h('h1', { class: 'oad-surface-title', attrs: { tabindex: -1, id: titleId } });
    const back = h('button', { class: 'oad-btn oad-btn--quiet oad-surface-back', attrs: { type: 'button', hidden: true, 'data-action': 'back' } }, iconElement(e, 'back'), englishWords(e, 'Back')) as HTMLButtonElement;
    const close = h('button', { class: 'oad-btn oad-btn--quiet oad-icon-btn oad-surface-close', attrs: { type: 'button', hidden: true, 'data-action': 'close', 'aria-label': 'Close this panel' } }, iconElement(e, 'close')) as HTMLButtonElement;
    const goBack = (): void => {
      if (disposed) return;
      flushAll();
      void track(undefined, () => session.back(), undefined);
    };
    back.addEventListener('click', goBack);
    close.addEventListener('click', goBack);
    const bar = h('div', { class: 'oad-surface-bar' }, back, title, close);
    const asks = h('div', { class: 'oad-surface-asks' });
    const content = h('div', { class: 'oad-surface-content' });
    const empty = h('p', { class: 'oad-muted oad-surface-empty', attrs: { hidden: true } }, 'There is nothing to show here.');
    const element = h('section', { class: 'oad-view', attrs: { 'data-visit': String(visit), 'aria-labelledby': titleId } }, bar, asks, content, empty);
    return { visit, element, bar, title, level: 1, back, close, asks, content, empty, summary: null };
  };

  const disposeColumn = (col: Column): void => {
    const m = maps.get(col.content);
    if (m !== undefined) for (const v of m.values()) disposeView(v);
    maps.delete(col.content);
    col.element.remove();
  };

  /** Undoes what `inertAround` did. */
  const clearInert = (): void => {
    for (const el of inerted) el.removeAttribute('inert');
    inerted = [];
    applyInert();
  };

  /** Makes everything in the surface but `target` inert: while a question waits, the presenter refuses every other request of the view. */
  const inertAround = (target: Element): void => {
    let node: Element = target;
    while (node !== surface) {
      const parent = node.parentElement;
      if (parent === null) return;
      for (const sibling of Array.from(parent.children)) {
        if (sibling === node || sibling === live || sibling.hasAttribute('inert')) continue;
        sibling.setAttribute('inert', '');
        inerted.push(sibling);
      }
      node = parent;
    }
  };

  /**
   * A view's leading figures are its summary: drawn in the band of its title
   * where there is room, otherwise in one row directly under the title
   * (`summaryLayout`). Measured after each paint and on resize.
   */
  const placeSummary = (col: Column): void => {
    const el = leadingFigures(col.content);
    if (col.summary !== null && col.summary !== el) {
      col.summary.removeAttribute('data-oad-summary');
      col.summary.style.removeProperty('--oad-summary-cols');
    }
    // A caption tucked under the title last time is measured afresh.
    for (const t of Array.from(col.content.querySelectorAll('[data-oad-tucked]')) as HTMLElement[]) {
      t.removeAttribute('data-oad-tucked');
      t.style.removeProperty('--oad-tuck');
    }
    col.summary = el;
    const view = col.element;
    if (el === null || col.bar.hidden) {
      if (el !== null) el.removeAttribute('data-oad-summary');
      view.removeAttribute('data-summary');
      return;
    }
    const figures = shownChildren(el) as HTMLElement[];
    // Measured as a band the figures leave the flow, and the content would be shorter while they are measured: the
    // browser would then scroll a page that was at its end back by their height. The content keeps its height meanwhile.
    try {
      col.content.style.setProperty('min-height', `${col.content.getBoundingClientRect().height}px`);
    } catch {
      // Measured without it.
    }
    // Measured as a band: each figure at its own width, side by side.
    el.setAttribute('data-oad-summary', 'band');
    view.setAttribute('data-summary', 'band');
    let width = 0;
    let title = 0;
    let widths: number[] = [];
    let height = 0;
    try {
      // A view drawn as a card places its figures inside its padding: the room is the content's width.
      width = (view.getAttribute('data-card') === 'view' ? col.content : view).getBoundingClientRect().width;
      // The title at its own width, not as narrow as figures placed beside it before left it; and room for the longest word of a caption under it.
      view.style.removeProperty('--oad-summary-w');
      const range = doc.createRange();
      range.selectNodeContents(col.title);
      title = range.getBoundingClientRect().width + (col.back.hidden ? 0 : col.back.getBoundingClientRect().width + 8);
      const under = el.nextElementSibling as HTMLElement | null;
      if (under !== null && under.getAttribute('data-style') === 'caption' && !under.hidden) {
        under.style.setProperty('width', 'min-content');
        under.style.setProperty('overflow-wrap', 'normal');
        title = Math.max(title, under.getBoundingClientRect().width);
        under.style.removeProperty('width');
        under.style.removeProperty('overflow-wrap');
      }
      widths = figures.map((f) => f.getBoundingClientRect().width);
      height = el.getBoundingClientRect().height;
    } catch {
      width = 0;
    }
    col.content.style.removeProperty('min-height');
    // Whole pixels, as the band's width is set: a title a fraction wider than its box would wrap.
    const layout = summaryLayout({ width, title: Math.ceil(title) + 1 }, widths);
    el.setAttribute('data-oad-summary', layout.place);
    view.setAttribute('data-summary', layout.place);
    el.style.setProperty('--oad-summary-cols', String(layout.columns));
    if (layout.place === 'band') {
      view.style.setProperty('--oad-summary-h', `${Math.ceil(height)}px`);
      view.style.setProperty('--oad-summary-w', `${Math.ceil(widths.reduce((a, b) => a + b, 0) + 32 * (widths.length - 1))}px`);
      // A caption right after the figures (such as when the view was updated) sits under the title, beside them, as long as what follows stays clear of them.
      const caption = el.nextElementSibling as HTMLElement | null;
      if (caption !== null && caption.getAttribute('data-oad-control') === 'org.openappdefinition.core:text' && caption.getAttribute('data-style') === 'caption' && !caption.hidden) {
        try {
          const titleBottom = col.title.getBoundingClientRect().bottom;
          const top = caption.getBoundingClientRect().top;
          const after = caption.nextElementSibling;
          const summaryBottom = el.getBoundingClientRect().bottom;
          let tuck = titleBottom + 4 - top;
          if (after !== null) tuck = Math.max(tuck, summaryBottom + 12 - after.getBoundingClientRect().top);
          if (tuck < 0) {
            caption.setAttribute('data-oad-tucked', '');
            caption.style.setProperty('--oad-tuck', `${Math.floor(tuck)}px`);
          }
        } catch {
          // Left where the tree put it.
        }
      }
    }
  };
  /** Any other row of figures: one column per figure while they fit, the rest in balanced rows, never three and one. */
  const placeFigureRows = (col: Column): void => {
    for (const el of Array.from(col.content.querySelectorAll<HTMLElement>('[data-oad-control]'))) {
      if (el === col.summary || !isFigureGroup(el)) {
        if (el.hasAttribute('data-oad-figures')) {
          el.removeAttribute('data-oad-figures');
          el.style.removeProperty('--oad-summary-cols');
        }
        continue;
      }
      const n = shownChildren(el).length;
      let width = 0;
      try {
        width = el.getBoundingClientRect().width;
      } catch {
        width = 0;
      }
      // Each figure has at least 9rem; the layout rule is the summary's, with every figure that wide.
      const layout = summaryLayout({ width, title: 0 }, new Array<number>(n).fill(144), 24);
      el.setAttribute('data-oad-figures', 'row');
      el.style.setProperty('--oad-summary-cols', String(layout.columns));
    }
  };
  /**
   * A canvas that is the app's card fits the window with the line under it: the height of everything on the page
   * that is not the canvas's surface (what is above the card, the card's head and edges, the line under it and the
   * room below) is measured, and the styles give the surface the rest of the window's height at its aspect. Only an
   * app that is the page itself has the window's height to fit: its frame starts at the top of the page and is as
   * wide as the window. Drawn inside another page, the card keeps its own width.
   */
  const fitCard = (col: Column): void => {
    if (!col.element.hasAttribute('data-fit')) return;
    const win = doc.defaultView;
    const box = (surface.closest('.oad-shell') ?? surface).getBoundingClientRect();
    const fills = win !== null && box.top + win.scrollY <= 1 && box.left + win.scrollX <= 1 && Math.abs(box.width - doc.documentElement.clientWidth) <= 1;
    setAttr(surface, 'data-window', fills);
    if (!fills) return;
    const frame = col.content.querySelector('.oad-c-canvas-frame');
    if (frame === null) return;
    const bottom = main.getBoundingClientRect().bottom + (doc.defaultView?.scrollY ?? 0);
    const height = frame.getBoundingClientRect().height;
    if (!(bottom > 0) || !(height > 0)) return;
    col.element.style.setProperty('--oad-card-rest', `${Math.ceil(bottom - height)}px`);
  };
  const placeSummaries = (): void => {
    if (disposed) return;
    for (const col of columns.values()) {
      try {
        placeSummary(col);
        placeFigureRows(col);
        fitCard(col);
      } catch {
        // Placement is best effort: the figures stay where the tree put them.
      }
    }
  };

  /** Asks the session for as many views as the drawing has room for. */
  const fitShown = (): void => {
    if (disposed || ended) return;
    let width = 0;
    try {
      width = surface.getBoundingClientRect().width;
    } catch {
      width = 0;
    }
    // An app drawn as one card shows one view at a time: a view it opens on top takes the card's place, with its way back.
    const want = maxShown >= 2 && width >= panelWidth && current?.form !== 'card' ? 2 : 1;
    const have = typeof current?.shown === 'number' ? current.shown : 1;
    if (want === have || want === shownAsked) return;
    shownAsked = want;
    void track(undefined, () => session.setShown(want), { report: false });
  };

  const paint = (s: ResolvedSurface): void => {
    if (disposed) return;
    if (!isPlain(s)) return;
    current = s;
    setAppLanguage(root.app, appLanguage(s, options));
    formatIn(s);
    seen = new Set();
    noteItems = [];
    placed = new Set();
    const active = deepActive(root);
    const selection = active !== null && 'selectionStart' in active ? { start: (active as HTMLInputElement).selectionStart, end: (active as HTMLInputElement).selectionEnd, dir: (active as HTMLInputElement).selectionDirection } : undefined;
    // The surface of a canvas that takes keys that has the focus now, and the surfaces that take keys drawn before this paint.
    const hadKeys = active !== null && surface.contains(active) && takesKeys(active) ? (active as HTMLElement) : null;
    const keyBoardsBefore = hadKeys !== null || keysOwed ? new Set(keyBoards(surface)) : undefined;

    // Design tokens of the app's own design system, in this page's mode, applied to the surface only.
    const designBefore = designText;
    designText = applyAppDesign(surface, s.design, root.mode, designText, familiesDirection(s));
    if (designText !== designBefore) redrawRegionFamilies();

    // A session that ended draws nothing more and sends nothing more.
    if (s.ended === true && !ended) {
      ended = true;
      surface.setAttribute('data-ended', '');
      applyInert();
      for (const p of pacers) p.stop();
      for (const v of [...keptTimed]) stopKept(v);
      const end = isPlain(s.end) && typeof s.end.reason === 'string' ? s.end.reason : null;
      if (options.onEnded !== undefined) {
        try {
          options.onEnded(end);
        } catch {
          // A failing callback changes nothing here.
        }
      } else {
        // Nobody else says it: the painter says, in the host's words, that the app is no longer available and why.
        messages.replaceChildren(h('div', { class: 'oad-notice oad-surface-message oad-surface-ended oad-hosted', attrs: { role: 'status', 'data-by': 'host' } }, ...hostWords(e, `This app is no longer available to you. ${endedWords(end)}`)));
      }
    }

    // Questions of this person's own events, by the node that asked.
    questionsAt = new Map();
    const questions = Array.isArray(s.questions) ? s.questions.filter((q) => isPlain(q) && q.kind === 'event' && typeof q.id === 'string') : [];
    for (const q of questions) if (typeof q.key === 'string' && !questionsAt.has(q.key)) questionsAt.set(q.key, q);
    clearInert();

    // The shown views, bottom first; the first is the page and the ones after it are panels opened from it.
    const shown: ShownView[] = Array.isArray(s.views) ? s.views.filter((v) => isPlain(v) && typeof v.visit === 'number').slice(-3) : [];
    const keep = new Set(shown.map((v) => v.visit));
    const wasColumns = new Set(columns.keys());
    for (const [visit, col] of columns) {
      if (!keep.has(visit)) {
        disposeColumn(col);
        columns.delete(visit);
      }
    }
    const form = s.form === 'card' ? 'card' : 'page';
    setAttr(surface, 'data-form', form === 'card' ? 'card' : null);
    cardRoot = null;
    let cursor = views.firstChild;
    shown.forEach((sv, i) => {
      let col = columns.get(sv.visit);
      if (col === undefined) {
        col = makeColumn(sv.visit);
        columns.set(sv.visit, col);
      }
      const level: 1 | 2 = i === 0 ? 1 : 2;
      if (col.level !== level) {
        const next = h(level === 1 ? 'h1' : 'h2', { class: 'oad-surface-title', attrs: { tabindex: -1, id: col.title.id } });
        col.title.replaceWith(next);
        col.title = next;
        col.level = level;
      }
      col.element.setAttribute('data-position', String(sv.position));
      setAttr(col.element, 'data-panel', i > 0);
      const rootNode = isPlain(sv.root) ? sv.root : null;
      // A canvas that keeps its picture frames the card as the node it last drew from did.
      const drawnRoot = rootNode === null ? null : drawnFor(col.content, rootNode);
      // An app of one view and no navigation is one card: its body's own card when the body draws one with a head,
      // otherwise the view itself framed as a card. The view's title, or the app's name, heads it either way, and no
      // page heading is drawn.
      const asCard = form === 'card' && i === 0;
      const own = asCard && drawnRoot !== null && ownsCard(drawnRoot);
      const viewTitle = typeof sv.title === 'string' ? clean(sv.title, 200) : '';
      const title = asCard && viewTitle === '' ? clean(appName(), 200) : viewTitle;
      if (own && rootNode !== null) cardRoot = { key: rootNode.key, title };
      setAttr(col.element, 'data-card', asCard ? (own ? 'body' : 'view') : null);
      // A page's view is named by its title; in a card the title is the card's heading, and nothing repeats it.
      setAttr(col.element, 'aria-labelledby', asCard ? null : col.title.id);
      // A canvas that is the card keeps its aspect as the styles fit the card to the window (`fitCard`).
      const fit = own && drawnRoot !== null && drawnRoot.control === CANVAS;
      setAttr(col.element, 'data-fit', fit);
      if (fit) col.element.style.setProperty('--oad-card-aspect', String(Number(canvasAspect(drawnRoot).toFixed(4))));
      else {
        col.element.style.removeProperty('--oad-card-aspect');
        col.element.style.removeProperty('--oad-card-rest');
      }
      showOrdered(e, col.title, title, title === viewTitle ? sv.titleDirection : undefined);
      setAttr(col.title, 'hidden', title === '' || own);
      const isTop = i === shown.length - 1;
      // One view shown: its way back is a back button. A panel beside its parent: a close button, which goes back too.
      const canBack = s.canGoBack === true;
      setAttr(col.back, 'hidden', !(shown.length === 1 && canBack));
      setAttr(col.close, 'hidden', !(i > 0 && isTop && canBack));
      setAttr(col.bar, 'hidden', (title === '' || own) && col.back.hidden && col.close.hidden);
      reconcile(col.content, rootNode === null ? [] : [rootNode], undefined);
      setAttr(col.empty, 'hidden', rootNode !== null);
      if (col.element === cursor) cursor = cursor.nextSibling;
      else views.insertBefore(col.element, cursor);
    });
    surface.setAttribute('data-shown', String(shown.length));

    // Questions whose node is not drawn are asked at the top of the top view.
    const top = shown.length > 0 ? columns.get((shown[shown.length - 1] as ShownView).visit) : undefined;
    const unplaced = questions.filter((q) => !placed.has(q.id));
    if (top !== undefined) {
      const els = unplaced.map((q) => askElement(q, undefined));
      if (els.length !== top.asks.children.length || els.some((el, i) => top.asks.children[i] !== el)) top.asks.replaceChildren(...els);
    }
    for (const col of columns.values()) if (col !== top && col.asks.firstChild !== null) col.asks.replaceChildren();
    const waiting = new Set(questions.map((q) => q.id));
    for (const [id, entry] of askEls) {
      if (!waiting.has(id)) {
        // Answered, or withdrawn by the runtime: it closes, and focus that was in it goes back to the control that asked.
        const hadFocus = active !== null && entry.element.contains(active);
        entry.element.remove();
        entry.shown.dispose();
        askEls.delete(id);
        if (hadFocus) {
          const asker = entry.key === undefined ? undefined : Array.from(surface.querySelectorAll<HTMLElement>('[data-oad-key]')).find((el) => el.getAttribute('data-oad-key') === entry.key);
          const to = asker !== undefined && asker.isConnected && !asker.hidden ? asker : top?.title;
          if (to !== undefined) afterPaint.push(() => to.focus({ preventScroll: false }));
        }
      } else if (entry.element.parentElement !== entry.parent || entry.element.previousElementSibling !== entry.before) {
        // Placed in the page, or attached at another place: the delay before its approving button works starts from now.
        entry.shown.restart();
        entry.parent = entry.element.parentElement;
        entry.before = entry.element.previousElementSibling;
      }
    }
    // While a question waits, nothing else in the view can be used: the presenter would refuse it.
    for (const entry of askEls.values()) if (entry.element.isConnected) inertAround(entry.element);

    // Parts drawn in a simpler form are not described inside the app's view: they are handed to whoever mounted
    // the painter, so the host can say so in its own interface. The callback runs only when the list changes.
    const noteText = JSON.stringify(noteItems.slice(0, 50));
    if (noteText !== notesShown) {
      notesShown = noteText;
      simplified = Object.freeze(noteItems.slice(0, 50).map((x) => Object.freeze({ ...x })));
      if (options.onSimplified !== undefined) {
        try {
          options.onSimplified(simplified);
        } catch {
          // A failing callback changes nothing here.
        }
      }
    }

    // Focus survives moves.
    if (active !== null && active.isConnected && surface.contains(active) && deepActive(root) !== active && typeof (active as HTMLElement).focus === 'function') {
      try {
        (active as HTMLElement).focus({ preventScroll: true });
        if (selection !== undefined && selection.start !== null && selection.end !== null) (active as HTMLInputElement).setSelectionRange(selection.start, selection.end, selection.dir ?? 'none');
      } catch {
        // Not every field has a selection.
      }
    }
    // A view opened on top takes focus at its title, and the control that opened it gets focus back when it closes.
    const topVisit = top?.visit;
    if (lastTop !== undefined && topVisit !== lastTop && top !== undefined) {
      const focusWasHere = active === null || !active.isConnected || surface.contains(active) || active === root.element || active.tagName === 'BODY';
      const opened = !wasColumns.has(top.visit);
      if (opened && active !== null && surface.contains(active)) openers.set(top.visit, active);
      const opener = opened ? undefined : openers.get(lastTop);
      viewOwed = null;
      if (focusWasHere) {
        // A game goes on in the new view: where the keyboard was with a canvas that takes keys, a canvas that takes keys in the new view takes it.
        const back = opener !== undefined && opener.isConnected && typeof (opener as HTMLElement).focus === 'function' ? (opener as HTMLElement) : undefined;
        // The view's title, or the heading of the control that is the app's card.
        const title = top.title.hidden ? top.element.querySelector<HTMLElement>('[data-card-heading]') : top.title;
        const heading = title !== null && title.textContent !== '' ? title : undefined;
        if (!hasFocus()) {
          // A document without the focus takes nothing: what would take it is owed until the window gets the focus back.
          if (hadKeys !== null || keysOwed) keysOwed = true;
          viewOwed = back ?? heading ?? null;
        } else {
          const game = back === undefined && (hadKeys !== null || keysOwed) && mayTakeKeys() ? keyBoards(top.element)[0] : undefined;
          if (back !== undefined) afterPaint.push(() => back.focus({ preventScroll: false }));
          else if (game !== undefined) {
            keysOwed = false;
            afterPaint.push(() => game.focus({ preventScroll: true }));
          } else if (heading !== undefined) afterPaint.push(() => heading.focus({ preventScroll: false }));
        }
      }
    } else if (keyBoardsBefore !== undefined && keysAllowed() && focusFree(hadKeys)) {
      // The keyboard follows a game from one canvas to the next: when the surface that had it left the drawing and
      // nothing else took the focus, the first surface that takes keys to arrive takes it, or else the first one in
      // the top view. Where none is drawn, the next one to arrive takes it. While this document does not have the
      // focus, nothing is taken: the keyboard stays owed until the window gets the focus back.
      const left = hadKeys !== null && (!hadKeys.isConnected || hadKeys.closest('[hidden]') !== null);
      if ((left || keysOwed) && !hasFocus()) keysOwed = true;
      else if (left || keysOwed) {
        const arrived = keyBoards(surface).find((b) => !keyBoardsBefore.has(b));
        const to = arrived ?? (left && top !== undefined ? keyBoards(top.element)[0] : undefined);
        if (to !== undefined) {
          keysOwed = false;
          afterPaint.push(() => to.focus({ preventScroll: true }));
        } else if (left) keysOwed = true;
      }
    }
    for (const visit of [...openers.keys()]) if (!columns.has(visit)) openers.delete(visit);
    lastTop = topVisit;
    drawnOnce = true;
    const jobs = afterPaint;
    afterPaint = [];
    for (const fn of jobs) {
      try {
        fn();
      } catch {
        // Focus moves are best effort.
      }
    }
    placeSummaries();
    fitShown();
    // Measured once this paint is done: a question it moved (a line added above, a column that got narrower)
    // counts its delay from now, not from the next press.
    for (const entry of askEls.values()) entry.shown.measure();
  };

  let scheduled = false;
  let latest: ResolvedSurface | undefined;
  const schedule = (s: ResolvedSurface): void => {
    latest = s;
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      if (latest !== undefined) paint(latest);
    });
  };

  // The room decides how many views are shown side by side.
  const win = doc.defaultView;
  const onResize = (): void => {
    fitShown();
    placeSummaries();
  };
  win?.addEventListener('resize', onResize);
  const Resize = (win as unknown as { ResizeObserver?: new (cb: () => void) => { observe(el: Element): void; disconnect(): void } } | null)?.ResizeObserver;
  const resizer = Resize === undefined ? undefined : new Resize(() => onResize());
  // Typefaces that arrive later change how wide the title and the figures are.
  const fonts = (doc as Document & { fonts?: { ready?: Promise<unknown> } }).fonts;
  void fonts?.ready?.then(() => placeSummaries(), () => undefined);
  resizer?.observe(surface);

  // The host's mode decides the app's mode. A surface that carries every mode of its design (`design.modes`) is
  // drawn in this page's mode at once, without asking the session, so what one page of a session asks never
  // reaches another page of it. A session whose surface carries no modes is asked for this page's mode.
  const drawsOwnMode = (): boolean => current !== undefined && isPlain(current.design) && isPlain(current.design.modes);
  let modeAsked: string | null | undefined;
  const syncMode = (): void => {
    if (disposed || drawsOwnMode()) return;
    const m = root.mode === 'light' ? null : root.mode;
    if (m === modeAsked) return;
    modeAsked = m;
    void track(undefined, () => session.setMode(m), { report: false });
  };
  const Observer = doc.defaultView?.MutationObserver;
  const observer =
    Observer === undefined
      ? undefined
      : new Observer(() => {
          if (!disposed && current !== undefined) {
            const designBefore = designText;
            designText = applyAppDesign(surface, current.design, root.mode, designText, familiesDirection(current));
            if (designText !== designBefore) redrawRegionFamilies();
          }
          syncMode();
          if (disposed || root.mode === modeHeard) return;
          modeHeard = root.mode;
          for (const [listener, v] of [...modeListeners]) {
            if (v.disposed) {
              modeListeners.delete(listener);
              continue;
            }
            try {
              listener();
            } catch {
              // A view that fails to follow the mode is drawn again with the next surface.
            }
          }
        });
  observer?.observe(root.element, { attributes: true, attributeFilter: ['data-mode'] });

  let initial: ResolvedSurface | undefined;
  try {
    initial = session.current();
  } catch {
    initial = undefined;
  }
  if (initial !== undefined) {
    paint(initial);
    const d = isPlain(initial.design) ? initial.design : undefined;
    modeAsked = typeof d?.mode === 'string' ? d.mode : null;
  }
  // Listening starts before the mode is asked for, so a surface published at once is not missed.
  const unsubscribe = session.subscribe((next) => schedule(next));
  syncMode();
  try {
    const now = session.current();
    if (now !== initial && now !== undefined) schedule(now);
  } catch {
    // The next change brings the surface.
  }

  return {
    get simplified() {
      return simplified;
    },
    get ended() {
      return ended;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      stopAnsweredNo();
      try {
        unsubscribe();
      } catch {
        // Nothing more to stop.
      }
      observer?.disconnect();
      modeListeners.clear();
      surface.removeEventListener('keydown', onKeyDown);
      surface.removeEventListener('focusin', onFocusIn);
      doc.removeEventListener('focusin', settleKeys, true);
      doc.removeEventListener('pointerdown', settleKeys, true);
      doc.defaultView?.removeEventListener('focus', onWindowFocus);
      viewOwed = null;
      keysOwed = false;
      win?.removeEventListener('resize', onResize);
      resizer?.disconnect();
      for (const col of columns.values()) disposeColumn(col);
      columns.clear();
      for (const v of [...keptTimed]) stopKept(v);
      keptSaid.clear();
      for (const p of pacers) p.stop();
      pacers.clear();
      for (const entry of askEls.values()) entry.shown.dispose();
      askEls.clear();
      said?.dispose();
      modals.splice(0);
      surface.remove();
    },
  };
}

/** For tests and renderers: the tree value as JSON. */
export type { Json };
