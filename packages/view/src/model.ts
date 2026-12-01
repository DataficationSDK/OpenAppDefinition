/**
 * Control models: the DOM-free logic of one control. Only a control knows
 * what its slot templates repeat over, which of its children are shown,
 * what it derives for drawing, what its events do before the author's
 * handler runs, and which of its values a person may set. The presenter
 * looks models up by fully qualified control name (`<catalog id>:<name>`).
 */
import type { ControlContract, FieldMap } from '@openappdefinition/core';
import type { Json, SessionResult, ViewError, ViewProblem } from './types.ts';

/** What a model sees of one node. */
export interface ModelNode {
  readonly key: string;
  /** The fully qualified control drawn. */
  readonly control: string;
  readonly contract: ControlContract;
  /** The node's evaluated props, after defaults, the variant and bound or local values. */
  readonly props: Readonly<Record<string, Json>>;
  readonly writable: Readonly<Record<string, 'bound' | 'local'>>;
  /** Props the definition gives the node, as a value, an expression or a binding; a prop left to its default is not among them. */
  readonly given?: readonly string[];
  /** Model-private state that lives as long as the node does. Changes made during an event are kept. */
  readonly memory: Record<string, Json>;
}

/** One child of a node, before it is resolved. */
export interface PanelInfo {
  /**
   * The child's caption as a tab: its accessible label (the value of its
   * control's label prop), otherwise an embedded part view's title, and
   * otherwise `Tab` followed by its position counted from 1.
   */
  readonly label: string | null;
}

export interface PrepareContext {
  readonly node: ModelNode;
  /** The node's children after `when` and `each`, in order. */
  readonly panels: readonly PanelInfo[];
  /** Views of the app a link inside this node may open. Empty inside an embedded part view. */
  readonly views: readonly string[];
  /** Names of the slot templates the node defines. */
  readonly slots: readonly string[];
  /** Events of the node that have an author's handler. */
  readonly handled: readonly string[];
  /** `env.currency` of the session, the currency a `currency` format uses when the props name none. */
  readonly currency: string | null;
  /** Reports a diagnostic in words that name no value; `detail` may name values and goes to the host only. */
  diagnose(code: string, message: string, detail?: string): void;
}

/** One slot instance a model asks for. */
export interface SlotRequest {
  slot: string;
  /** Identity of the instance within its slot. */
  id: string;
  /** The slot's scope variables for this instance. */
  locals: Record<string, Json>;
}

export interface Prepared {
  /** Props to replace in the tree; `undefined` removes one. */
  props?: Record<string, Json | undefined>;
  /** Data for the painter. */
  display?: Json;
  slots?: SlotRequest[];
  /**
   * Positions of the children shown. Default: all of them. The others are still resolved, so what is held
   * for them is kept and their inputs count toward the enclosing form, but they are left out of the tree,
   * take no events and load nothing.
   */
  panels?: number[];
  /** Kept with the node for its events; never sent to a painter. */
  data?: unknown;
  degraded?: string[];
  /** One of the contract's `alternateRoles` that the props make the correct role. */
  role?: string;
  /** Declared events the control does not offer in its current state. */
  unavailable?: string[];
}

/** An input inside a form, as the form's model sees it. */
export interface FormInput {
  readonly key: string;
  readonly label: string | null;
  readonly problems: readonly ViewProblem[];
}

export interface FinishContext {
  readonly node: ModelNode;
  /** Inputs inside the node, for a model that `collectsInputs`. Hidden and disabled inputs are left out. */
  readonly inputs: readonly FormInput[];
}

/** A design token named by a prop, so a missing one can be reported and replaced. */
export interface TokenRef {
  group: 'color' | 'space' | 'motion';
  name: string;
  prop: string;
  /** JSON Pointer inside the prop's value; `''` for the prop itself. */
  path: string;
  /** The token used instead when the design system lacks this one. */
  fallback: string;
}

/** Host services a model may use when it checks values. */
export interface ModelServices {
  /** Whether every file reference was issued by this host. */
  acceptFiles(files: Json[], node: ModelNode): boolean;
}

/** A node as a model sees it while one of its events runs. */
export interface EventNode extends ModelNode {
  /** What `prepare` kept for the node during the last resolve. */
  readonly data: unknown;
  readonly display: Json;
}

export interface EventContext {
  readonly node: EventNode;
  readonly services: ModelServices;
  /** Writes a writable prop: through its binding, or into local view state. */
  write(prop: string, value: Json): Promise<SessionResult>;
  /** Opens a view of the app once the event is done. */
  navigate(view: string, input: Json): void;
  /**
   * Another node of the current surface, named by its key, as its model sees
   * it during an event: `undefined` when there is none, or when a person may
   * not act on it now (hidden, disabled, or behind an open dialog).
   */
  peer(key: string): EventNode | undefined;
}

export type EventOutcome = { ok: true; payload: Json; handler?: boolean } | { ok: false; error: ViewError };

export interface EventSpec {
  /**
   * The fields a painter sends. Default: the contract's payload. Contract
   * fields left out here are supplied by `run` and ignored when a painter
   * sends them, so a painter never decides what an `item` is.
   */
  request?: FieldMap;
  /** The control's own behaviour. Returns the payload the author's handler sees, or refuses. `handler: false` skips the handler. */
  run?(ctx: EventContext, request: Record<string, Json>): EventOutcome | Promise<EventOutcome>;
}

export interface ControlModel {
  /** Behaviour of declared events, and events the presenter adds (which need a `request`). */
  events?: Record<string, EventSpec>;
  /** Props whose change by a person is reported as an event. `undefined` means a plain write. */
  inputs?: Record<string, (value: Json, node: ModelNode) => { event: string; payload: Record<string, Json> } | undefined>;
  /**
   * Bindable props only the control's own events change (a table's `selected`, which picking a row
   * changes): a painter cannot write them through `input`, and they are not listed in the node's `writable`.
   */
  eventOnly?: readonly string[];
  /**
   * What an accepted event holds or lets go, by an id of the control's own: a press holds what it pressed until its
   * release. For a hold, `release` is the payload of the event that lets it go, which the session sends itself when
   * the node stops taking events while it holds something. `undefined` for an event that does neither.
   */
  holds?(event: string, payload: Json): { holds: string; release: Json } | { letsGo: string } | undefined;
  /** Refuses a value a painter sent for a prop, with a message, beyond its type. */
  check?(node: EventNode, prop: string, value: Json, services: ModelServices): string | undefined;
  /** Problems with the current value. A model with `problems` makes its control a form input. */
  problems?(node: ModelNode): ViewProblem[];
  /** Whether enclosed inputs report to this node (a form). */
  collectsInputs?: boolean;
  prepare?(ctx: PrepareContext): Prepared;
  /** Runs after the node's children and slots are resolved. */
  finish?(ctx: FinishContext): { outputs?: Record<string, Json>; display?: Json };
  /** JSON Pointers of the remote addresses inside a structured value of a `remote` prop. */
  addresses?(prop: string, value: Json): string[];
  tokens?(node: ModelNode): TokenRef[];
}
