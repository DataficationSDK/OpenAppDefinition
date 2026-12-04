/**
 * Public types of the painter: how a session is mounted, and the interface a
 * renderer of one control implements.
 *
 * A renderer draws one node of a resolved view and reports what the person
 * did through its context. It never sees the session, a state path or a
 * definition pointer: it names its own node implicitly, and only events and
 * props the node offers can be sent.
 */
import type { Elements } from '../dom.ts';
import type { DoneMessage, FileRefLike, SessionResult, ViewNode } from '@openappdefinition/view';

export type { FileRefLike } from '@openappdefinition/view';

/** How host-issued file references become something the page can show, and how chosen files become references. */
export interface FileAccess {
  /**
   * An address the page may load for a host-issued reference or an asset reference (`asset:<name>`), or undefined when
   * there is none. `from.part` is the part path of the node that draws the value (`[]` for the app itself): an asset
   * reference names an asset of that part's own definition, so `asset:logo` in an app and in one of its parts are two
   * pictures. The painter passes it for every value it shows; a host that issues only file references may ignore it.
   */
  url(uri: string, from?: { part: readonly string[] }): string | undefined | Promise<string | undefined>;
  /**
   * Stores files a person chose and returns host-issued references for them. Without it a file input can only remove files.
   * When it rejects with an error that carries `words` (a string for the person, such as a host's reason for refusing a file),
   * the file input shows those words as text; otherwise it says only that the files could not be added.
   */
  add?(files: File[]): Promise<FileRefLike[]>;
}

export interface PaintError {
  code: string;
  message: string;
}

export interface MountOptions {
  /** Extra or replacement renderers, by fully qualified control name (`<catalog id>:<name>`). */
  renderers?: Record<string, ControlRenderer>;
  /** How host-issued file references become something the page can show, and how chosen files become references. */
  files?: FileAccess;
  /**
   * The locale the painter writes its own numbers and dates in (a stat, a
   * table cell, a slider's output): the person's. A surface that carries a
   * `locale` (an app with `localization`) decides instead, so the painter's
   * figures agree with the app's expressions and follow a change of
   * language.
   */
  locale?: string;
  /**
   * The language the app is shown in (a BCP 47 tag), or `null` for an app
   * that declares none, until the first surface arrives. The painter sets it
   * as `lang` on the app's region, with `direction` as `dir`; with no
   * language neither is set and the region follows the page around it. A
   * surface always carries `language` and `direction` of its own, which
   * decide from then on. A host does not pass them: the shell passes what
   * the app's session said (`Shell.setIdentity`), and a painter drawn on its
   * own (a test, a static picture) may pass them.
   */
  language?: string | null;
  /** The writing direction of `language`, with `language` and until the first surface arrives. */
  direction?: 'ltr' | 'rtl';
  timeZone?: string;
  /**
   * Called when a request the person made was refused or failed. Default: shown in the view as a dismissible message.
   * A confirmation that ended unconfirmed (`action.declined`) is not a failure and never comes here: when the person
   * answered no on this page nothing is said, and otherwise the painter says so itself, once, in one quiet line.
   */
  onError?: (error: { code: string; message: string }) => void;
  /** Called once per node whose renderer failed; the node is drawn as a placeholder. Default: `console.warn`. */
  onRenderError?: (error: { key: string; control: string | null; message: string }) => void;
  /** The currency used when a control asks for currency formatting without naming one. Default `USD`. */
  currency?: string;
  /** How long a text field waits after the last keystroke before it sends its value. Default 300 ms. */
  inputDelayMs?: number;
  /**
   * Where the host serves this package's assets (the `fonts/` folder the
   * build writes), as an address on the page's own origin, such as `/oad/`.
   * The typefaces of the default design are then declared with
   * `font-display: swap`. An address on another origin, or one that is not
   * http or https, is refused and the text falls back to system fonts.
   * Without it nothing is loaded and the system fonts are used.
   */
  assets?: string;
  /**
   * Called with the parts of the view that are shown in a simpler form, each
   * time that list changes (an empty list when there are none any more).
   * The painter does not describe them inside the app's view; a host shows
   * them in its own interface.
   */
  onSimplified?: (parts: readonly SimplifiedPart[]) => void;
  /**
   * The most views of the navigation stack drawn side by side, 1 or 2.
   * Default 2: a view opened from another is drawn as a panel beside it once
   * the drawing is at least `panelWidth` pixels wide.
   */
  maxShown?: number;
  /** The narrowest drawing, in CSS pixels, that shows a parent and a panel side by side. Default 900. */
  panelWidth?: number;
  /** How long after an in-place confirmation appears its approving button ignores activation. Default 500 ms. */
  activationDelayMs?: number;
  /**
   * How long a canvas that has drawn keeps its last picture while its scene cannot be drawn, from the first frame it
   * cannot; when no scene can be drawn within it, the placeholder is shown. Default 2000 ms, at most 10000.
   */
  keptPictureMs?: number;
  /** Where to draw, inside the root's app region. Default the app region itself. */
  container?: HTMLElement;
  /**
   * The app's name, for the head of an app drawn as a card whose view has no
   * title of its own (`ResolvedSurface.form`).
   */
  appName?: () => string;
  /**
   * An element of the host drawn under the views at their width, such as the
   * line that names the app under an app drawn as a card. The host decides
   * when it is shown.
   */
  foot?: HTMLElement;
  /**
   * Called once when the session has ended, with the presenter's reason
   * (`surface.end.reason`, `null` when it gives none). Nothing is sent after
   * it. With this callback the mounter says so in its own interface (with
   * `endedWords`); without it the painter says so at the top of the drawing.
   */
  onEnded?: (reason: string | null) => void;
  /**
   * For a page that must not leave itself, such as a preview: a link of the
   * app to an address outside it is then drawn so that it cannot be
   * followed. It holds no `href` and no `target`, still shows where it would
   * lead, and pressing it in any way (a pointer, a middle button, a modifier
   * key, the keyboard) calls this function and does nothing else. Links to
   * the app's own views are not changed. Default: such a link is a real
   * link, opened in a new browsing context.
   */
  holdLinks?: () => void;
  /**
   * For a page that must load nothing from the internet, such as a page in a
   * sealed frame: a picture the view names by an http or https address (an
   * image, a picture on a canvas) is then not loaded; the image shows its
   * alternative text, the canvas leaves the picture out, and this function
   * is called. Pictures the host serves (`files`) are not changed. Default:
   * such a picture is loaded.
   */
  holdPictures?: () => void;
  /**
   * Called when the person's own act succeeded and the app says what it did
   * (`SessionResult.done`): the message, and the control that was pressed
   * when it is still drawn. Default: the message is shown for a moment in
   * the host layer of the root, outside the view, at the foot of the
   * drawing (`createSaid`).
   */
  onDone?: (done: DoneMessage, near: Element | null) => void;
}

/** A part of the view shown in a simpler form than its definition asked for. */
export interface SimplifiedPart {
  /** The node's key. */
  readonly key: string;
  /** The part's accessible label, or "A part of this view". */
  readonly label: string;
  /** What is different, as words that follow the label: "is shown with a simpler control." */
  readonly note: string;
}

export interface Mounted {
  /** The parts of the current view shown in a simpler form, as `onSimplified` last received them. */
  readonly simplified: readonly SimplifiedPart[];
  /** Whether the session has ended. */
  readonly ended: boolean;
  dispose(): void;
}

/** Number and date formatting for the person's locale. */
export interface Formats {
  readonly locale: string;
  readonly timeZone: string | undefined;
  /** A number as `plain`, `currency` or `percent` (a fraction: 0.25 reads 25%). */
  number(value: number, format?: unknown, currency?: unknown, options?: { maximumFractionDigits?: number; minimumFractionDigits?: number; compact?: boolean }): string;
  /** An ISO date (`2026-03-01`), UTC timestamp or time of day, as the person reads it. Unparseable text is returned cleaned. */
  date(value: string, mode: 'date' | 'datetime' | 'time'): string;
  /** The same in a compact form for dense places such as table cells: the year only when it is not this year (`Mar 1`, `Nov 12, 9:41 AM`). */
  shortDate(value: string, mode: 'date' | 'datetime' | 'time'): string;
  /** The currency symbol for a currency code, or the code itself. */
  currencySymbol(currency?: unknown): { symbol: string; before: boolean; code: string };
}

/** Sends text input at a sensible pace and knows whether a value is still on its way. */
export interface Pacer {
  /** A new value from the person; sent after a pause in typing, or at once with `flush`. */
  set(value: unknown): void;
  /** Sends a waiting value now. */
  flush(): void;
  /** Forgets a waiting value. */
  cancel(): void;
  /** True while a value waits to be sent or a sent one has not been answered. */
  readonly busy: boolean;
}

export interface RequestOptions {
  /** Whether a refusal is shown to the person. Default true. */
  report?: boolean | ((error: { code: string; message: string }) => boolean);
}

/** What a renderer may use. Every method acts on the renderer's own node. */
export interface RenderContext {
  /** The element helper bound to the painter's document. */
  readonly e: Elements;
  readonly document: Document;
  /** The node as of the latest tree. */
  node(): ViewNode;
  /** Whether the node offers this event now: it is listed, and the node is neither hidden nor disabled. */
  can(event: string): boolean;
  /** Whether the node lets a painter write this prop now. */
  canWrite(prop: string): boolean;
  /** Whether the author handles this event (it is in `handled`). */
  handles(event: string): boolean;
  /**
   * Sends an event of the node, after every waiting text input. Resolves
   * with the session's answer, or `undefined` when the node does not offer
   * the event (nothing is sent then).
   */
  event(name: string, payload?: Record<string, unknown>, options?: RequestOptions): Promise<SessionResult | undefined>;
  /** Writes a prop the node lets a painter write, after every waiting text input. */
  input(prop: string, value: unknown, options?: RequestOptions): Promise<SessionResult | undefined>;
  /** A pacer for a text field. `send` is called with the value to send; `idle` when nothing is waiting any more. */
  pacer(send: (value: unknown) => Promise<SessionResult | undefined>, idle?: () => void): Pacer;
  /** Sends every waiting text input of the view now. */
  flush(): void;
  /** Draws nodes into `container`, keeping the elements of keys already drawn there and moving them only when the order changed. */
  children(container: Element, nodes: readonly ViewNode[]): void;
  /** The nearest enclosing node drawn with this control (fully qualified), if any. */
  ancestor(control: string): ViewNode | undefined;
  /** How many enclosing nodes are drawn with this control. */
  depth(control: string): number;
  /** The enclosing nodes, nearest first. */
  ancestors(): ViewNode[];
  readonly format: Formats;
  readonly files: FileAccess | undefined;
  /** The default currency code. */
  readonly currency: string;
  /** A CSS value for a color token of the view's design, or the fallback alias when the name is not a token name. */
  colorVar(name: unknown, fallback?: string): string;
  /**
   * A concrete `#rrggbb` color for a token, for drawing on a canvas; the fallback token's value when unknown. It is
   * the token's value in the mode the nearest of this view and the views around it keeps (`keepMode`), or else in
   * the mode the page draws the app in, the base value where the design does not offer that mode; a caller that
   * keeps a concrete color draws it again when the mode changes (`onModeChange`).
   */
  colorValue(name: unknown, fallback: string): string;
  /**
   * Keeps the colors `colorValue` gives this view and the views inside it in one mode of the design (`light` for
   * the base tokens), whatever the page's mode; undefined follows the page. Styles drawn with `colorVar` still follow the page.
   */
  keepMode(mode: string | undefined): void;
  /** Calls `listener` after each change of the page's mode while this view is drawn; returns a function that stops it. */
  onModeChange(listener: () => void): () => void;
  /** A font family value for a type token of the view's design, for drawing on a canvas. */
  fontFamily(token?: string): string;
  /** The font weight of a type token of the view's design, for drawing on a canvas: its weight, or 400 for body and 600 for emphasis when the design lacks one. */
  fontWeight(token: 'body' | 'emphasis'): number;
  /** The milliseconds of a motion token of the view's design, or undefined when the design has no such token. */
  motionValue?(name: string): number | undefined;
  /**
   * A level of shadow of the view's design, for drawing on a canvas, in the mode `colorValue` gives colors in: how far
   * down it falls and its blur radius in units of the design, how opaque it is, and its color as `#rrggbb` (the
   * design's ink, or black in a mode whose ink is lighter than its ground). The default design's levels where the
   * design names none; undefined for a level that is not one.
   */
  shadowValue?(level: string): { offset: number; blur: number; opacity: number; color: string } | undefined;
  /** An icon from the fixed set as inline SVG, or null for an unknown name. Hidden from assistive technology unless a label is given. */
  icon(name: unknown, label?: string): SVGSVGElement | null;
  /** A document-unique id for labelling elements. */
  id(prefix: string): string;
  /** The layer inside the app region where overlays such as dialogs are drawn. */
  readonly overlays: HTMLElement;
  /**
   * Makes an overlay modal within the app region: everything else in the
   * view becomes inert and focus stays inside it. Returns the function that
   * ends it and returns focus.
   */
  modal(overlay: HTMLElement): () => void;
  /** Runs once the current paint is done, for focus moves. */
  afterPaint(fn: () => void): void;
  /**
   * Text in an inline element of its own, ordered by its own direction (or
   * by `known`, the direction of its language when the view gives it), so
   * it keeps its order and its place in an app of either direction. Also for
   * a number, an amount or a date the painter formatted.
   */
  ordered(text: string, known?: 'ltr' | 'rtl' | null): HTMLElement;
  /** The host's own English words inside the app, read left to right in an app of either direction. */
  hostWords(...children: (Node | string)[]): HTMLElement;
  /**
   * The title the head of this node shows when the node is the app's card:
   * the app is drawn as a card (`ResolvedSurface.form`), the node is its
   * view's body, and its control draws a card with a head of its own. `null`
   * otherwise. The node's own label stays its accessible name.
   */
  card?(): string | null;
  /** The writing direction of the app region. */
  direction(): 'ltr' | 'rtl';
  /** Shows a message about this node's request in the view, as text. */
  notify(error: { code: string; message: string }): void;
  /** Set when links that leave the app are held (`MountOptions.holdLinks`): what pressing one calls. */
  readonly holdLinks?: () => void;
  /** Set when pictures from the internet are held (`MountOptions.holdPictures`): what showing one calls instead. */
  readonly holdPictures?: () => void;
}

/** The drawing of one node, created once per key. */
export interface ControlView {
  /** The element placed in the parent's container. */
  readonly element: HTMLElement;
  /** Brings the drawing up to date with the node. Called right after creation and for every tree that holds the node. */
  update(node: ViewNode): void;
  /** Called when the node leaves the tree or the painter is disposed. */
  dispose?(): void;
}

/** Draws nodes of one control. */
export type ControlRenderer = (ctx: RenderContext) => ControlView;
