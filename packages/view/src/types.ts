/**
 * Public types of the view presenter: the resolved tree a painter draws, the
 * session a painter drives, and the results it gets back. Everything in a
 * tree, a request and a result is plain JSON, so the same shapes travel over
 * a wire unchanged.
 */
import type { Registry } from '@openappdefinition/core';
import type { InvokeContext, Principal } from '@openappdefinition/runtime';
import type { ControlModel } from './model.ts';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** A problem with an input's current value, in plain language. */
export interface ViewProblem {
  /** `required`, `min`, `max`, `maxLength`, `kind`, `format`, `options`, `accept`, `multiple` or `error`. */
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
  /** The WAI-ARIA role from the contract (`note` for a placeholder). */
  role: string;
  /** The accessible name, taken from the contract's `labelProp`. */
  label: string | null;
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

export interface ViewNode {
  /** Stable across updates and unique in the tree. The only way a painter names a node. */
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
  /** Evaluated props: contract defaults, then the variant's preset, then the node's own props, then bound or local values. */
  props: Record<string, Json>;
  hidden: boolean;
  /** True when the node or any enclosing node is disabled. */
  disabled: boolean;
  /** Events a painter may raise on this node. */
  events: string[];
  /** Events that have an author's handler. */
  handled: string[];
  /** Props a painter may write: `bound` to app state, or `local` view state the presenter keeps. */
  writable: Record<string, 'bound' | 'local'>;
  /** Problems with the current value of an input, for the painter to show. */
  problems: ViewProblem[];
  blocked: BlockedAddress[];
  /** Data the control model derived for drawing, such as a table's shown rows. `null` when there is none. */
  display: Json;
  children: ViewNode[];
  slots: Record<string, SlotInstance[]>;
}

export interface TypeStyle {
  family: string;
  size: number;
  weight: number;
  lineHeight?: number;
}

/** Design tokens in the specification's own shape (contracts.md section 6). */
export interface DesignTokens {
  color: Record<string, string>;
  space: Record<string, number>;
  type: Record<string, TypeStyle>;
  radius: Record<string, number>;
  motion: Record<string, number>;
}

export interface ResolvedDesign {
  id: string;
  version: string;
  /** The active mode, or `null` for the base tokens. */
  mode: string | null;
  tokens: DesignTokens;
}

export interface ViewDiagnostic {
  code: string;
  message: string;
  key?: string;
  pointer?: string;
  part?: string[];
}

/** One resolved view: everything a painter needs to draw it, and nothing it could run. */
export interface ResolvedView {
  /** Increases by one each time the tree changes. `0` before the first resolve. */
  revision: number;
  /** The view's name, or `null` when there is no view to show. */
  view: string | null;
  title: string | null;
  /** Whether there is a view to go back to. */
  canGoBack: boolean;
  root: ViewNode | null;
  design: ResolvedDesign;
  diagnostics: ViewDiagnostic[];
}

export interface ViewError {
  code: string;
  message: string;
}

/** What every request of a session returns. */
export type SessionResult = { ok: true } | { ok: false; error: ViewError };

/**
 * One person on the visual surface. A painter draws `current()` and reports
 * what the person did, naming nodes only by key. The same interface is
 * implemented locally by `createSession` and remotely by `connectSession`.
 */
export interface ViewSession {
  /** The current tree. */
  current(): ResolvedView;
  /** Called after the tree changes. Returns a function that stops listening. */
  subscribe(listener: (view: ResolvedView) => void): () => void;
  /** The person triggered an event of a control. */
  event(key: string, name: string, payload?: unknown): Promise<SessionResult>;
  /** The person changed a writable prop. */
  input(key: string, prop: string, value: unknown): Promise<SessionResult>;
  /** The person asked to go back to the previous view. */
  back(): Promise<SessionResult>;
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
  /** Most nodes in one tree. Default 10000. */
  maxNodes?: number;
  /** Most instances one `each` or one slot produces. Default 2000. */
  maxInstances?: number;
  /** Most requests waiting or running at once. Default 256. */
  maxPending?: number;
  /** Most views kept on the navigation stack. Default 64. */
  maxStack?: number;
  /** Deepest nesting of nodes. Default 128. */
  maxDepth?: number;
}

export interface SessionOptions {
  /** The person using the surface. */
  principal: Principal;
  /** The design mode the host starts in. */
  mode?: string | null;
  /** A view to open instead of the surface's `start`. */
  start?: { view: string; input?: Record<string, unknown> };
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
  /** Asks the person to confirm an action marked `confirm`. Without it such actions are refused. */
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
