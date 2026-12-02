/**
 * Public types of the view presenter: the resolved surface a painter draws,
 * the session a painter drives, and the results it gets back. Everything in
 * a surface, a request and a result is plain JSON, so the same shapes travel
 * over a wire unchanged.
 */
import type { Registry } from '@openappdefinition/core';
import type { InvokeContext } from '@openappdefinition/runtime';
import type { ControlModel } from './model.ts';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** A problem with an input's current value, in plain language. */
export interface ViewProblem {
  /** `required`, `min`, `max`, `step`, `maxLength`, `kind`, `format`, `options`, `accept`, `multiple` or `error`. */
  code: string;
  message: string;
}

/** Why the control drawn is not the one the definition asked for. */
export interface Replacement {
  /** The fully qualified control the node asked for. */
  requested: string;
  /** `fallback`: the node's own fallback; `degradeTo`: the contract's declared degradation; `placeholder`: a host placeholder. */
  by: 'fallback' | 'degradeTo' | 'placeholder';
  note: string;
}

export interface NodeAccessibility {
  /**
   * The WAI-ARIA role to present (`note` for a placeholder). It is the
   * contract's role, or one of its alternate roles where the props decide
   * (an image with an empty `alt` and an icon without a label are `none`, a
   * warning or danger alert is `alert`, a table whose rows can be picked is
   * `grid`).
   */
  role: string;
  /** The contract's other roles, which a painter may use when it picks a different presentation. */
  alternateRoles: string[];
  /** The accessible name, taken from the contract's `labelProp`. */
  label: string | null;
  /** The contract's keyboard, for the contract's role. A painter presenting the control in another role follows that role's conventions. */
  keyboard: { key: string; does: string }[];
}

/** A remote address inside a prop that the presenter refused to pass on. */
export interface BlockedAddress {
  prop: string;
  /** JSON Pointer inside the prop's value; `''` when the prop itself was the address. */
  path: string;
  code: string;
}

/** One instance of a slot template, such as one list item or one table cell. */
export interface SlotInstance {
  /** The instance's identity within its slot, chosen by the control model. */
  id: string;
  /** The nodes the template produced: none when its `when` is not true, several when it repeats with `each`. */
  nodes: ViewNode[];
}

/**
 * The failure of the last handler a node's event ran, for the painter to
 * show at the node (a form shows its `submit` failure in the form). It stays
 * until the node's next event or a change of view.
 */
export interface NodeError {
  code: string;
  message: string;
  /** `app`: the app's own words (a `fail` step, a `require` entry), shown marked as such. `host`: the host's words. */
  by: 'app' | 'host';
}

export interface ViewNode {
  /** Stable across updates and unique across everything shown. The only way a painter names a node. */
  key: string;
  /** JSON Pointer of the definition node that produced this one, relative to the definition named by `part`. */
  pointer: string;
  /** Part path of the definition the node comes from; `[]` for the app itself. */
  part: string[];
  /**
   * The author's `id` for the node, when it has one. Inside an embedded part
   * view it is qualified by the part path (`savings.total`), so it never
   * collides with an id of the app's own view. The root of an embedded part
   * view carries the id of the part node that embeds it, unqualified by that
   * part.
   */
  id: string | null;
  /** The fully qualified control drawn (`<catalog id>:<name>`); `null` for a placeholder. */
  control: string | null;
  replaced: Replacement | null;
  /** Ways the node is drawn with less than full fidelity. */
  degraded: string[];
  accessibility: NodeAccessibility;
  /** The design variant applied, when one was selected and found. */
  variant: string | null;
  /** Evaluated props: contract defaults, then the variant's preset, then the node's own props, then bound values or what the presenter keeps. */
  props: Record<string, Json>;
  hidden: boolean;
  /** True when the node or any enclosing node is disabled, or a binding of the node cannot be read. */
  disabled: boolean;
  /** Events a painter may raise on this node. */
  events: string[];
  /** Events that have an author's handler. */
  handled: string[];
  /** Props a painter may write: `bound` through a binding, or `local` values the presenter keeps. */
  writable: Record<string, 'bound' | 'local'>;
  /** Problems with the current value of an input, for the painter to show. */
  problems: ViewProblem[];
  blocked: BlockedAddress[];
  /** The failure of the last handler this node's event ran, or `null`. */
  error: NodeError | null;
  /** Data the control model derived for drawing, such as a table's shown rows. `null` when there is none. */
  display: Json;
  children: ViewNode[];
  slots: Record<string, SlotInstance[]>;
  /**
   * For each text prop whose language is known, its JSON Pointer within
   * `props` (such as `/label` or `/options/0/label`) and the direction of
   * that language. Absent when no text of the node has a known language,
   * which is always so for a definition without `localization`. A painter
   * orders a text it finds here by this direction, and any other text by its
   * own first strong character.
   */
  texts?: Record<string, 'ltr' | 'rtl'>;
  /**
   * On the root node of an embedded part view whose part is shown in
   * another language or direction than the app around it: the part's
   * language (null for a part that declares none) and its direction, for
   * the painter to set on the part's region. Absent when they are the same.
   */
  region?: { language: string | null; direction: 'ltr' | 'rtl' };
}

export interface TypeStyle {
  family: string;
  size: number;
  weight: number;
  lineHeight?: number;
}

/**
 * A level of shadow: how far down it falls (`offset`) and how soft it is
 * (`blur`, the blur radius), in density-independent units, and how opaque it
 * is at its darkest (`opacity`, from 0 to 1).
 */
export interface ShadowStyle {
  offset: number;
  blur: number;
  opacity: number;
}

/** Design tokens in the specification's own shape (contracts.md section 6). */
export interface DesignTokens {
  color: Record<string, string>;
  space: Record<string, number>;
  type: Record<string, TypeStyle>;
  radius: Record<string, number>;
  motion: Record<string, number>;
  /** The levels of shadow; a design that names none has the default design's. Absent from a surface made without it. */
  shadow?: Record<string, ShadowStyle>;
}

export interface ResolvedDesign {
  id: string;
  version: string;
  /** The active mode, or `null` for the base tokens. */
  mode: string | null;
  tokens: DesignTokens;
  /**
   * Every mode the design system offers, by name, each with the tokens it
   * changes from the base tokens, whatever mode is active: a painter draws
   * in the mode of its own page with `designInMode`, without asking the
   * session, so one page's mode never reaches another page of the same
   * session. Absent from a surface made without it.
   */
  modes?: Record<string, DesignTokens>;
  /** The base tokens, while a mode is active (`mode` is not null); `tokens` are the base tokens otherwise. */
  base?: DesignTokens;
}

/**
 * Something the presenter contained or replaced. The message is in the presenter's own words and
 * never includes a value of the app's state: a painter may show it to anyone.
 */
export interface ViewDiagnostic {
  code: string;
  message: string;
  key?: string;
  pointer?: string;
  part?: string[];
}

/**
 * A diagnostic as the host sees it through `LocalSession.hostDiagnostics()`: with `detail`, the
 * runtime's or a control model's own message, which may name values. It never reaches a painter.
 */
export interface HostDiagnostic extends ViewDiagnostic {
  detail?: string;
}

/**
 * One main section of the app while it is offered: a section the
 * definition's `navigation` lists, or one of those a repeated section offers
 * for the elements of its list.
 */
export interface Section {
  /**
   * What `chooseSection` takes. For a section that has neither `each` nor
   * `with`, the name of its view; otherwise a key of the session's own that
   * stays the same while the section's element keeps its `each` key.
   */
  key: string;
  view: string;
  /** The evaluated label, or the view's name when it cannot be evaluated. */
  label: string;
  /** A semantic icon name, or `null`. */
  icon: string | null;
  /** How many things wait in the section, a whole number not below zero, or `null`. A painter shows it when it is above zero. */
  count: number | null;
  /**
   * Whether this is the section to mark: its view is at the bottom of the
   * navigation stack with an input equal to the one it opens with. At most
   * one section is current, the first such.
   */
  current: boolean;
}

/**
 * What one declared section or repeated section offers, as places in
 * `ResolvedSurface.sections`, in order: one for a section, any number for a
 * repeated section.
 */
export interface NavigationSectionItem {
  kind: 'section';
  sections: number[];
  /**
   * How many of what it would offer were left out because the navigation
   * offers at most 200 sections, or because the cost of resolving the
   * navigation was spent: for a repeated section, the elements of its list
   * not looked at; for a section, 1 when it was left out.
   */
  leftOut: number;
}

/** A group of sections under a heading, offered while its `when` holds, also when none of its sections is offered. */
export interface NavigationGroupItem {
  kind: 'group';
  /** The evaluated heading, or an empty text when it cannot be evaluated. */
  heading: string;
  items: NavigationSectionItem[];
}

/** How the offered sections are arranged: the declared entries that offer something, in order. */
export interface ResolvedNavigation {
  items: (NavigationSectionItem | NavigationGroupItem)[];
  /** How many sections were left out in all, so a painter can say that there are more. */
  leftOut: number;
}

/** One view of the navigation stack that is shown. */
export interface ShownView {
  /** The identity of this visit of the view: every key of its nodes starts with it and a colon. */
  visit: number;
  /** The view's place on the navigation stack, `0` at the bottom. */
  position: number;
  view: string;
  title: string | null;
  /** The direction of the language of `title` when it is known, as `ViewNode.texts` gives it for a prop; absent or `null` when it is not. */
  titleDirection?: 'ltr' | 'rtl' | null;
  root: ViewNode | null;
  /** The key of the open dialog that makes the rest of this view unavailable, or `null`. */
  modal: string | null;
}

/**
 * A confirmation the runtime asked of this person, waiting for an answer.
 * `event`: asked during an event of this session, shown at the control that
 * raised it. `agent`: asked for work an agent of the person does elsewhere.
 * `person`: asked about the person's own invocation in another session of
 * theirs that had no way to ask there. Both of these are shown as a dialog
 * of the host.
 */
export interface Question {
  /** What an answer names. */
  id: string;
  kind: 'event' | 'agent' | 'person';
  /** The node whose event asked (`event`), or `null`. */
  key: string | null;
  action: string;
  /** Part path of the definition whose action it is; `[]` for the root. */
  part: string[];
  description: string;
  /** The direction of the language `description` is written in, when it is known (an app with `localization`). */
  descriptionDirection?: 'ltr' | 'rtl';
  /** The action's `confirm` message: `app` for the app's own words, `host` when it could not be evaluated. */
  message: { text: string; by: 'app' | 'host' } | null;
  /**
   * The action's input after defaults, for both kinds, with every field and element. Text values too
   * long to carry are shortened to their beginning and listed in `cut`; a question whose input cannot
   * be carried even so is never asked.
   */
  input: Json;
  /** Each text value of `input` that was shortened: its JSON Pointer within `input` and its full length. Empty when nothing was cut. */
  cut: { pointer: string; length: number }[];
  /** The agent asking (`agent` only; `null` for the others). */
  agent: { id: string; name: string | null } | null;
}

/**
 * Why a session ended, as the runtime says: `disposed` (the host closed the
 * app's session), `access` (the person's access was taken away or ran out),
 * `dismissed` (the person was dismissed from the app), `updated` (the app was
 * updated and must be opened again) or `stopped` (the app stopped).
 */
export type ViewEndReason = 'disposed' | 'access' | 'dismissed' | 'updated' | 'stopped';

/** The end of a session, for the painter to say why in its own words. */
export interface ViewEnd {
  reason: ViewEndReason;
}

/**
 * How the app is drawn: `card` for an app whose visual surface has exactly
 * one view and no navigation, drawn as one card headed by the view's title;
 * `page` for every other app, drawn as a page in the host's frame.
 */
export type SurfaceForm = 'card' | 'page';

/** The resolved visual surface: everything a painter needs to draw, and nothing it could run. */
export interface ResolvedSurface {
  /** How the app is drawn, decided once from the definition (`surfaceForm`). */
  form: SurfaceForm;
  /** Increases by one each time the surface changes. `0` before the first resolve. */
  revision: number;
  /** True once the session has ended. Nothing more happens after. */
  ended: boolean;
  /** Why the session ended, once it has; `null` while it goes on. */
  end: ViewEnd | null;
  /** The app's main sections that are offered, in order, inside groups too, or `null` when the app declares no `navigation`. */
  sections: Section[] | null;
  /** How `sections` are arranged in groups and what was left out, or `null` when the app declares no `navigation`. */
  navigation: ResolvedNavigation | null;
  /** The views shown, bottom first; the last is the top of the navigation stack. */
  views: ShownView[];
  /** How many views the navigation stack holds. */
  depth: number;
  /** Whether there is a view to go back to. */
  canGoBack: boolean;
  /** How many views the painter asked to be shown (1 to 3). */
  shown: number;
  /** Confirmations waiting for an answer, oldest first. */
  questions: Question[];
  design: ResolvedDesign;
  diagnostics: ViewDiagnostic[];
  /**
   * The language the app is shown in, or `null` for an app that declares no
   * language. When present (`null` included) it decides for the painter;
   * when absent the painter uses what its host told it.
   */
  language?: string | null;
  /** The writing direction of `language`. When present it decides for the painter; when absent the painter uses what its host told it. */
  direction?: 'ltr' | 'rtl';
  /**
   * The session's `env.locale`, for an app with `localization`: a painter
   * writes its own numbers and dates in it, so they agree with the app's
   * expressions and follow a change of language. Absent for an app without
   * `localization`, where the host's own setting stands.
   */
  locale?: string;
  /** The app's own language tags, in the order of its table, when it carries more than one: what a language switch offers. */
  languages?: string[];
}

export interface ViewError {
  code: string;
  message: string;
}

/**
 * What the app says it did once an event's handler succeeded: the `done`
 * message of the last action the handler's own `run` steps ran that has one
 * (core section 12.2). One line of plain text, at most 200 characters, in
 * the app's words (`by: 'app'`) or, rarely, the host's (`by: 'host'`). A
 * painter shows it as text, never as markup.
 */
export interface DoneMessage {
  message: string;
  by: 'app' | 'host';
}

/** What every request of a session returns. `done` is carried only by an event whose handler ran an action that says what it did. */
export type SessionResult = { ok: true; done?: DoneMessage } | { ok: false; error: ViewError };

/**
 * One person on the visual surface. A painter draws `current()` and reports
 * what the person did, naming nodes only by key. The same interface is
 * implemented locally by `createSession` and remotely by `connectSession`.
 */
export interface ViewSession {
  /** The current surface. */
  current(): ResolvedSurface;
  /** Called after the surface changes. Returns a function that stops listening. */
  subscribe(listener: (surface: ResolvedSurface) => void): () => void;
  /** The person triggered an event of a control. */
  event(key: string, name: string, payload?: unknown): Promise<SessionResult>;
  /** The person changed a writable prop. */
  input(key: string, prop: string, value: unknown): Promise<SessionResult>;
  /** The person asked to go back to the previous view. */
  back(): Promise<SessionResult>;
  /**
   * The person chose one of the offered sections, named by its `key`: the
   * navigation stack is replaced by its view, opened with its input. A key
   * that is no longer offered changes nothing and is refused.
   */
  chooseSection(key: string): Promise<SessionResult>;
  /** The person answered a pending question. */
  answer(question: string, yes: boolean): Promise<SessionResult>;
  /** The painter shows this many views of the stack at a time, 1 to 3. */
  setShown(count: number): Promise<SessionResult>;
  /** The host chose another design mode, such as `dark`, or `null` for the base tokens. */
  setMode(mode: string | null): Promise<SessionResult>;
  dispose(): Promise<void>;
}

/** A file reference as the core catalog's `FileRef` type describes it. */
export interface FileRefLike {
  id: string;
  name: string;
  mediaType: string;
  size?: number;
  uri?: string;
}

export interface SessionLimits {
  /** Most nodes resolved at once, across every shown view. Default 10000. */
  maxNodes?: number;
  /** Most instances one `each` or one slot produces. Default 2000. */
  maxInstances?: number;
  /** Most requests waiting or running at once. Default 256. */
  maxPending?: number;
  /** Most views kept on the navigation stack. Default 64. */
  maxStack?: number;
  /** Deepest nesting of nodes. Default 128. */
  maxDepth?: number;
  /**
   * Most work one resolve does, across every shown view, counted in units: one expression evaluated
   * (a `when`, an `each.in`, a `key`, a node's props, a title), one binding read, one element an
   * `each` looks at and one slot instance. Default 50000.
   */
  maxWork?: number;
}

export interface SessionOptions {
  /** The design mode the host starts in. */
  mode?: string | null;
  /** A view to open instead of the surface's `start`. */
  start?: { view: string; input?: Record<string, unknown> };
  /** How many views of the stack are shown at first, 1 to 3. Default 1. */
  shown?: number;
  /** Control models for controls of other catalogs (or replacements for core ones), by fully qualified control name. */
  models?: Record<string, ControlModel>;
  /** Where to find the default design system. A built-in copy is used when absent. */
  registry?: Registry;
  /**
   * What the painter can draw, as the host's `controls` option. When absent
   * the app's resolution report decides for the app's own views, and
   * embedded part views count every control as drawable.
   */
  controls?: (catalogId: string, contract: string) => 'full' | 'degraded' | 'none';
  /**
   * For a host that asks the person in its own way: asks the person to
   * confirm an action marked `confirm` that their own event runs. Without it
   * the question is carried in the surface (`questions`) for the painter to
   * show, and the presenter also registers with `App.onConfirm` to carry
   * questions about work the person's agents do elsewhere.
   */
  confirm?: InvokeContext['confirm'];
  /**
   * Whether file references a painter reports as chosen were issued by this
   * host. Without it a file input accepts only files it already holds, so a
   * painter can remove files but not add ones the host does not know.
   */
  acceptFiles?: (files: FileRefLike[]) => boolean;
  /** Runs a coalesced resolve later. Default: a zero-delay timer. */
  schedule?: (run: () => void) => void;
  limits?: SessionLimits;
}
