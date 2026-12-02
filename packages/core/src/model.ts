/**
 * Model types for every OAD 0.2 document kind. They describe documents that
 * have passed schema validation; code that accepts unvalidated input takes
 * `unknown` and narrows it.
 */
import type { TextEntry } from '@openappdefinition/expr';

/** A JSON value. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** A dynamic value: any JSON value in which strings starting with `=` are expressions. */
export type DynamicValue = unknown;

/** An expression, written without a leading `=`. */
export type Expression = string;

/**
 * A path: dotted names naming a writable location, such as `state.form.amount`.
 * Where the position allows it, a name may be followed by a selector
 * `[field=expression]`, as in `state.answers[id=item.id].note`.
 */
export type Path = string;

/** An ISO 8601 duration. */
export type IsoDuration = string;

// Types

export type JsonTypeName = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'null';

/** A restricted JSON Schema object (see "Types" in core.md). `pattern` is in the restricted pattern dialect of expressions.md. */
export interface TypeSchema {
  type?: JsonTypeName | JsonTypeName[];
  properties?: Record<string, TypeSchema>;
  required?: string[];
  additionalProperties?: boolean | TypeSchema;
  items?: TypeSchema;
  minItems?: number;
  maxItems?: number;
  uniqueItems?: boolean;
  enum?: unknown[];
  const?: unknown;
  oneOf?: TypeSchema[];
  format?: 'date' | 'date-time' | 'duration' | 'uri' | string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  default?: unknown;
  description?: string;
  title?: string;
  $ref?: string;
  /** On a string type in a catalog's `types` only: the values every implementation should know. Other values conform too. */
  known?: string[];
}

/** A type reference: a shorthand string or a restricted JSON Schema object. */
export type TypeRef = string | TypeSchema;

export interface Field {
  type: TypeRef;
  description?: string;
  required?: boolean;
  default?: unknown;
}

export type FieldMap = Record<string, Field>;

// Definition

export interface VersionedReference {
  id: string;
  version: string;
}

export interface DefinitionUse extends VersionedReference {
  digest?: string;
  source?: string;
}

export interface Uses {
  catalogs?: Record<string, VersionedReference>;
  definitions?: Record<string, DefinitionUse>;
  design?: VersionedReference | null;
}

export interface DerivedFrom {
  id: string;
  version: string;
  digest?: string;
}

export interface DefinitionMeta {
  name: string;
  description: string;
  authors?: string[];
  license?: string;
  tags?: string[];
  icon?: string;
  homepage?: string;
  derivedFrom?: DerivedFrom;
}

export interface Role {
  description?: string;
}

export interface CapabilityUse {
  contract: string;
  description: string;
  config?: DynamicValue;
  required?: boolean;
  prefer?: string[];
}

export interface Rate {
  count: number;
  per: IsoDuration;
}

export interface CapabilityGrant {
  capability: string;
  scopes: string[];
  /** When present, the grant covers only these operations and events, within its scopes. */
  operations?: string[];
  reason: string;
  where?: Expression;
  rate?: Rate;
  duration?: IsoDuration;
  required?: boolean;
}

export interface CodeGrant {
  code: string;
  reason: string;
  rate?: Rate;
  duration?: IsoDuration;
  required?: boolean;
}

export type Grant = CapabilityGrant | CodeGrant;

export interface StateCommon {
  type: TypeRef;
  description?: string;
  sensitive?: boolean;
  /** Never an agent resource and never an export. */
  internal?: boolean;
}

export interface StoredState extends StateCommon {
  initial?: DynamicValue;
  scope?: 'session' | 'device' | 'user' | 'shared';
  conflict?: 'lastWrite' | 'merge' | 'reject';
  key?: string;
}

export interface DerivedState extends StateCommon {
  derive: Expression;
}

export interface Refresh {
  every?: IsoDuration;
  on?: string[];
}

export interface StateSource {
  call: string;
  with?: DynamicValue;
  /** The entry is read only while this is true. */
  when?: Expression;
  /** How many pages to read and join, 1 to 50. Above 1 the operation declares `paging`. */
  pages?: number;
  refresh?: Refresh;
}

export interface SourcedState extends StateCommon {
  source: StateSource;
}

export type StateEntry = StoredState | DerivedState | SourcedState;

// Steps

export interface SetStep { set: Path; to: DynamicValue }
export interface AppendStep { append: Path; value: DynamicValue }
export interface RemoveStep { remove: Path; where: Expression }
export interface PatchStep { patch: Path; where?: Expression; with: DynamicValue }
export interface LetStep { let: string; to: DynamicValue }
export interface CallStep { call: string; with?: DynamicValue; as?: string; once?: DynamicValue; onError?: Step[]; orElse?: DynamicValue }
export interface RunStep { run: string; with?: DynamicValue; as?: string; onError?: Step[]; orElse?: DynamicValue }
export interface CodeStep { code: string; with?: DynamicValue; as?: string; onError?: Step[]; orElse?: DynamicValue }
/** Asks for a sourced entry to be read again; `refresh` is `state.<name>`. */
export interface RefreshStep { refresh: Path }
export interface SendStep { send: string; to: string; key?: DynamicValue; with?: DynamicValue }
export interface EmitStep { emit: string; with?: DynamicValue }
export interface IfStep { if: Expression; then: Step[]; else?: Step[] }
export interface EachStep { each: Expression; as?: string; indexAs?: string; do: Step[] }
export interface ReturnStep { return: DynamicValue }
export interface FailStep { fail: string; message: DynamicValue }
/** Only in visual event handlers. */
export interface NavigateStep { navigate: string; with?: DynamicValue }

export type Step =
  | SetStep
  | AppendStep
  | RemoveStep
  | PatchStep
  | LetStep
  | CallStep
  | RunStep
  | CodeStep
  | RefreshStep
  | SendStep
  | EmitStep
  | IfStep
  | EachStep
  | ReturnStep
  | FailStep
  | NavigateStep;

export type StepKind =
  | 'set'
  | 'append'
  | 'remove'
  | 'patch'
  | 'let'
  | 'call'
  | 'run'
  | 'code'
  | 'refresh'
  | 'send'
  | 'emit'
  | 'if'
  | 'each'
  | 'return'
  | 'fail'
  | 'navigate';

export const STEP_KINDS: readonly StepKind[] = [
  'set',
  'append',
  'remove',
  'patch',
  'let',
  'call',
  'run',
  'code',
  'refresh',
  'send',
  'emit',
  'if',
  'each',
  'return',
  'fail',
  'navigate',
];

/** A `require` entry of an action: a condition and the message given when it does not hold. */
export interface ActionRequirement {
  that: Expression;
  message: DynamicValue;
}

export interface Action {
  description: string;
  input?: FieldMap;
  output?: TypeRef;
  allow?: Expression;
  require?: ActionRequirement[];
  confirm?: boolean | { message: DynamicValue };
  /** What is said to whoever invoked the action from outside, once it has been done. */
  done?: { message: DynamicValue };
  internal?: boolean;
  steps: Step[];
}

// Rules

export interface BecomesTrigger { becomes: Expression; initial?: boolean }
export interface ChangesTrigger { changes: Path }
export interface EventTrigger { event: string }
export interface EveryTrigger { every: IsoDuration; foreground?: boolean }
export interface LifecycleTrigger { lifecycle: 'install' | 'open' | 'close' }
export type Trigger = BecomesTrigger | ChangesTrigger | EventTrigger | EveryTrigger | LifecycleTrigger;
export type TriggerKind = 'becomes' | 'changes' | 'event' | 'every' | 'lifecycle';

export interface Rule {
  description: string;
  when: Trigger;
  if?: Expression;
  do: Step[];
}

// Flows

export interface FlowOver {
  collection: Path;
  key: string;
  field: string;
}

export interface Transition {
  to: string;
  if?: Expression;
  allow?: Expression;
  do?: Step[];
}

export interface FlowState {
  description?: string;
  on?: Record<string, Transition | Transition[]>;
  after?: Record<IsoDuration, Transition>;
  enter?: Step[];
  exit?: Step[];
  final?: boolean;
}

export interface Flow {
  description: string;
  over?: FlowOver;
  initial: string;
  states: Record<string, FlowState>;
}

// Code

export interface CodeLimits {
  timeMs?: number;
  memoryMb?: number;
}

export interface CodeModuleCommon {
  description: string;
  runtime: 'js';
  input?: FieldMap;
  output?: TypeRef;
  limits?: CodeLimits;
}

export interface InlineCodeModule extends CodeModuleCommon {
  source: string;
}

export interface ExternalCodeModule extends CodeModuleCommon {
  module: { uri: string; digest: string };
}

export type CodeModule = InlineCodeModule | ExternalCodeModule;

// Parts and exports

export interface GrantAttenuation {
  where?: Expression;
  rate?: Rate;
  duration?: IsoDuration;
  scopes?: string[];
  operations?: string[];
}

export interface Part {
  definition: string;
  with?: Record<string, DynamicValue>;
  capabilities?: Record<string, string>;
  grants?: Record<string, false | GrantAttenuation>;
}

export interface Exports {
  inputs?: Record<string, Path>;
  state?: string[];
  actions?: string[];
  events?: string[];
  views?: string[];
}

// Surfaces

export interface IncludeOrExclude {
  include?: string[];
  exclude?: string[];
}

export interface AgentSurface {
  instructions?: string;
  tools?: IncludeOrExclude & { describe?: Record<string, string> };
  resources?: IncludeOrExclude;
  events?: { include?: string[] };
}

export interface NodeEach {
  in: Expression;
  as?: string;
  indexAs?: string;
  key?: Expression;
}

export type Handler = Step | Step[];

export interface ControlNode {
  control: string;
  id?: string;
  props?: Record<string, DynamicValue>;
  bind?: Record<string, Path>;
  on?: Record<string, Handler>;
  children?: ViewNode[];
  slots?: Record<string, ViewNode>;
  when?: Expression;
  each?: NodeEach;
  /** A complete node drawn instead when the host cannot provide the control. */
  fallback?: ViewNode;
}

export interface PartNode {
  part: string;
  view: string;
  id?: string;
  when?: Expression;
}

export type ViewNode = ControlNode | PartNode;

/** A value that belongs to one visit of a view, read and written as `view.<name>`. */
export interface ViewStateEntry {
  type: TypeRef;
  initial?: DynamicValue;
  description?: string;
}

export interface View {
  title?: DynamicValue;
  input?: FieldMap;
  state?: Record<string, ViewStateEntry>;
  body: ViewNode;
}

/**
 * One of the app's main sections: a view, the input it opens with, the name
 * it is shown under, and when it is offered. With `each`, a repeated
 * section: one section for each element of a list.
 */
export interface NavigationSection {
  /** A declared view. Two sections that have neither `each` nor `with` name different views. */
  view: string;
  /** The section's name, evaluated with the base roots and the names of `each`. */
  label: DynamicValue;
  /** A semantic icon name, as `meta.icon` takes. */
  icon?: string;
  /** The section is offered only while this is `true`. It decides what is offered, never what is allowed. */
  when?: Expression;
  /** The input the view opens with, as the `with` of a `navigate` step. Without it the view takes no required input. */
  with?: DynamicValue;
  /** A whole number not below zero, or null: how many things wait in the section. */
  count?: DynamicValue;
  /** Offers the section once for each element of a list, as a node's `each` repeats the node. */
  each?: NodeEach;
}

/** Main sections under a heading. A group holds no group. */
export interface NavigationGroup {
  /** The heading, evaluated with the base roots. */
  group: DynamicValue;
  /** The group and its sections are offered only while this is `true`. */
  when?: Expression;
  /** 1 to 12 sections or repeated sections. */
  sections: NavigationSection[];
}

/** One entry of the main navigation: a section, a repeated section or a group. */
export type NavigationEntry = NavigationSection | NavigationGroup;

export interface VisualSurface {
  start: string;
  views: Record<string, View>;
  /** The app's main sections, in order: 1 to 12 entries. */
  navigation?: NavigationEntry[];
}

export interface VoiceIntent {
  /** The action the intent runs. Without it the intent only replies. */
  action?: string;
  examples: string[];
  reply?: DynamicValue;
}

export interface VoiceSurface {
  greeting?: DynamicValue;
  intents?: Record<string, VoiceIntent>;
  /** App event name (an `emit` name or `flow:<name>`) to the words spoken when it is raised. */
  announce?: Record<string, DynamicValue>;
}

export interface Surfaces {
  agent?: AgentSurface;
  visual?: VisualSurface;
  voice?: VoiceSurface;
}

export interface Definition {
  $schema?: string;
  oad: string;
  id: string;
  version: string;
  meta: DefinitionMeta;
  uses?: Uses;
  types?: Record<string, TypeSchema>;
  roles?: Record<string, Role>;
  capabilities?: Record<string, CapabilityUse>;
  grants?: Record<string, Grant>;
  state?: Record<string, StateEntry>;
  actions?: Record<string, Action>;
  rules?: Record<string, Rule>;
  flows?: Record<string, Flow>;
  code?: Record<string, CodeModule>;
  parts?: Record<string, Part>;
  exports?: Exports;
  surfaces?: Surfaces;
  assets?: Record<string, AssetEntry>;
  localization?: Localization;
  extensions?: Record<string, Record<string, unknown>>;
  /**
   * Carried copies: whole definitions and design systems the file brings
   * along so that it opens alone. A reference of `uses.definitions` or
   * `uses.design` is looked up among them first. Never part of the digest.
   */
  included?: (Definition | Design)[];
}

/** The app's own texts in several languages, and the language of its plain texts. */
export interface Localization {
  /** The language tag of every plain text of the document, and the last table a text is looked for in. */
  default: string;
  /** Language tag to that language's table: key to entry (a text, or forms chosen by the value of one blank). */
  strings?: Record<string, Record<string, TextEntry>>;
  /** Key to a note for whoever translates the key's text. Never shown to a person using the app. */
  notes?: Record<string, string>;
}

/** The media types an asset may have. */
export type AssetType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

/**
 * A picture that is part of the app, named in `assets`. `digest` says which
 * bytes the asset is; `data`, when present, carries those bytes as canonical
 * base64. A remote prop refers to it as `asset:<name>`.
 */
export interface AssetEntry {
  type: AssetType;
  digest: string;
  data?: string;
  width?: number;
  height?: number;
  /** The absolute http or https address the bytes came from, for people. A host never loads it. */
  source?: string;
  /** One line that credits the author and the license. */
  credit?: string;
}

// Catalogs and contracts

export interface CatalogMeta {
  name: string;
  description: string;
  publisher?: string;
  license?: string;
  homepage?: string;
}

export interface Deprecation {
  version: string;
  replacement?: string;
  note?: string;
}

export interface Implementation {
  adapter: string;
  module: string;
  digest: string;
}

export interface Requirement {
  /** A capability contract of the same catalog, or `alias:contractName` of a catalog this catalog uses. */
  contract: string;
  scopes: string[];
}

export interface Distribution {
  license: string;
  pricing?: { model: 'free' | 'paid' | 'metered'; terms?: string };
  provenance?: { source: string; build?: string };
}

export interface ConformanceResult {
  suite: string;
  version: string;
  result: 'pass' | 'partial';
  report?: string;
}

export interface SurfaceSupport {
  support: 'full' | 'degraded' | 'none';
  note?: string;
  /** A control contract of the same catalog, or `alias:contractName` of a catalog this catalog uses. */
  degradeTo?: string;
}

export interface Accessibility {
  role: string;
  alternateRoles?: string[];
  labelProp?: string;
  keyboard?: { key: string; does: string }[];
}

export interface PropField extends Field {
  bindable?: boolean;
  remote?: boolean;
}

export interface ControlEvent {
  description: string;
  payload?: FieldMap;
}

export interface Slot {
  description: string;
  scope?: Record<string, TypeRef>;
  required?: boolean;
}

export interface ControlInterface {
  props?: Record<string, PropField>;
  outputs?: FieldMap;
  events?: Record<string, ControlEvent>;
  slots?: Record<string, Slot>;
  children?: 'none' | 'one' | 'many';
}

/** How an operation pages: an input field for the cursor, and the output fields of the next cursor and of the page's items. */
export interface Paging {
  cursor: string;
  next: string;
  items: string;
}

export interface Operation {
  description: string;
  input?: FieldMap;
  output?: TypeRef;
  scope: string;
  effect: 'read' | 'write' | 'external';
  interactive?: boolean;
  paging?: Paging;
}

export interface CapabilityEvent {
  description: string;
  payload?: FieldMap;
  scope: string;
}

export interface ScopeDeclaration {
  description: string;
  sensitivity: 'low' | 'medium' | 'high';
  /**
   * `asked` (the default) or `use`. A scope given by use promises that
   * nothing happens under it unless a person does it themselves at that
   * moment in the host's own interface, or has already handed the app the
   * thing acted on; a request whose scopes are all given by use is not asked.
   */
  consent?: 'asked' | 'use';
}

export type Trait = 'background' | 'offline' | 'multiUser' | 'egress' | 'personal';

export interface CapabilityInterface {
  config?: FieldMap;
  operations?: Record<string, Operation>;
  events?: Record<string, CapabilityEvent>;
  scopes?: Record<string, ScopeDeclaration>;
  traits?: Trait[];
}

export interface ContractCommon {
  intent: string;
  since?: string;
  deprecated?: Deprecation;
  implementations?: Implementation[];
  requires?: Requirement[];
  distribution?: Distribution;
  conformance?: ConformanceResult[];
}

export interface ControlContract extends ContractCommon {
  kind: 'control';
  interface: ControlInterface;
  surfaces: { visual: SurfaceSupport; voice: SurfaceSupport };
  accessibility: Accessibility;
}

export interface CapabilityContract extends ContractCommon {
  kind: 'capability';
  interface: CapabilityInterface;
}

export type Contract = ControlContract | CapabilityContract;

export interface Catalog {
  $schema?: string;
  oadCatalog: string;
  id: string;
  version: string;
  meta: CatalogMeta;
  /** Other catalogs this catalog uses, by alias. */
  uses?: { catalogs?: Record<string, VersionedReference> };
  types?: Record<string, TypeSchema>;
  contracts: Record<string, Contract>;
}

// Design systems

export interface TypeStyle {
  family: string;
  size: number;
  weight: number;
  lineHeight?: number;
}

export interface Tokens {
  color?: Record<string, string>;
  space?: Record<string, number>;
  type?: Record<string, TypeStyle>;
  radius?: Record<string, number>;
  motion?: Record<string, number>;
  shadow?: Record<string, { offset: number; blur: number; opacity: number }>;
}

export interface Design {
  $schema?: string;
  oadDesign: string;
  id: string;
  version: string;
  meta: { name: string; description: string; publisher?: string; license?: string };
  tokens?: Tokens;
  modes?: Record<string, Tokens>;
  variants?: Record<string, Record<string, Record<string, unknown>>>;
  catalogs?: VersionedReference[];
  agent?: { toolNaming?: string; errorStyle?: string };
}

// Signatures

export interface SignatureEntry {
  keyId: string;
  algorithm: 'ed25519';
  value: string;
  signedAt: string;
  signer: string;
}

export interface Signature {
  oadSignature: string;
  digest: string;
  signatures: SignatureEntry[];
}

// Type guards

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function has(value: unknown, key: string): boolean {
  return isObject(value) && Object.hasOwn(value, key);
}

export function isDerivedState(entry: unknown): entry is DerivedState {
  return has(entry, 'derive');
}

export function isSourcedState(entry: unknown): entry is SourcedState {
  return has(entry, 'source');
}

export function isStoredState(entry: unknown): entry is StoredState {
  return isObject(entry) && !has(entry, 'derive') && !has(entry, 'source');
}

export type StateKind = 'stored' | 'derived' | 'sourced';

export function stateKind(entry: unknown): StateKind {
  if (isDerivedState(entry)) return 'derived';
  if (isSourcedState(entry)) return 'sourced';
  return 'stored';
}

/** The kind key of a step, or undefined when the value has none. */
export function stepKind(step: unknown): StepKind | undefined {
  if (!isObject(step)) return undefined;
  for (const kind of STEP_KINDS) if (Object.hasOwn(step, kind)) return kind;
  return undefined;
}

export function isSetStep(step: unknown): step is SetStep { return stepKind(step) === 'set'; }
export function isAppendStep(step: unknown): step is AppendStep { return stepKind(step) === 'append'; }
export function isRemoveStep(step: unknown): step is RemoveStep { return stepKind(step) === 'remove'; }
export function isPatchStep(step: unknown): step is PatchStep { return stepKind(step) === 'patch'; }
export function isLetStep(step: unknown): step is LetStep { return stepKind(step) === 'let'; }
export function isRefreshStep(step: unknown): step is RefreshStep { return stepKind(step) === 'refresh'; }
export function isCallStep(step: unknown): step is CallStep { return stepKind(step) === 'call'; }
export function isRunStep(step: unknown): step is RunStep { return stepKind(step) === 'run'; }
export function isCodeStep(step: unknown): step is CodeStep { return stepKind(step) === 'code'; }
export function isSendStep(step: unknown): step is SendStep { return stepKind(step) === 'send'; }
export function isEmitStep(step: unknown): step is EmitStep { return stepKind(step) === 'emit'; }
export function isIfStep(step: unknown): step is IfStep { return stepKind(step) === 'if'; }
export function isEachStep(step: unknown): step is EachStep { return stepKind(step) === 'each'; }
export function isReturnStep(step: unknown): step is ReturnStep { return stepKind(step) === 'return'; }
export function isFailStep(step: unknown): step is FailStep { return stepKind(step) === 'fail'; }
export function isNavigateStep(step: unknown): step is NavigateStep { return stepKind(step) === 'navigate'; }

const TRIGGER_KINDS: readonly TriggerKind[] = ['becomes', 'changes', 'event', 'every', 'lifecycle'];

export function triggerKind(trigger: unknown): TriggerKind | undefined {
  if (!isObject(trigger)) return undefined;
  for (const kind of TRIGGER_KINDS) if (Object.hasOwn(trigger, kind)) return kind;
  return undefined;
}

export function isBecomesTrigger(t: unknown): t is BecomesTrigger { return triggerKind(t) === 'becomes'; }
export function isChangesTrigger(t: unknown): t is ChangesTrigger { return triggerKind(t) === 'changes'; }
export function isEventTrigger(t: unknown): t is EventTrigger { return triggerKind(t) === 'event'; }
export function isEveryTrigger(t: unknown): t is EveryTrigger { return triggerKind(t) === 'every'; }
export function isLifecycleTrigger(t: unknown): t is LifecycleTrigger { return triggerKind(t) === 'lifecycle'; }

export function isControlNode(node: unknown): node is ControlNode { return has(node, 'control'); }
export function isPartNode(node: unknown): node is PartNode { return has(node, 'part') && !has(node, 'control'); }

/** Whether a navigation entry is a group of sections (it has `group`). */
export function isNavigationGroup(entry: unknown): entry is NavigationGroup { return has(entry, 'group'); }

/** A section a `navigation` list declares, where it is, and the group it is in. */
export interface DeclaredSection {
  section: Record<string, unknown>;
  /** JSON Pointer of the section in the definition. */
  pointer: string;
  /** JSON Pointer of the group it is in, or null for an entry of the list itself. */
  group: string | null;
}

/**
 * Every section and repeated section a visual surface's `navigation` list
 * declares, in order, inside groups too. Reads defensively: a value that is
 * not an object is skipped, and so is a group inside a group.
 */
export function declaredSections(navigation: unknown): DeclaredSection[] {
  const out: DeclaredSection[] = [];
  if (!Array.isArray(navigation)) return out;
  navigation.forEach((entry, i) => {
    const p = `/surfaces/visual/navigation/${i}`;
    if (!isObject(entry)) return;
    if (!isNavigationGroup(entry)) {
      out.push({ section: entry, pointer: p, group: null });
      return;
    }
    const sections = entry['sections'];
    if (!Array.isArray(sections)) return;
    sections.forEach((s, j) => {
      if (isObject(s) && !isNavigationGroup(s)) out.push({ section: s, pointer: `${p}/sections/${j}`, group: p });
    });
  });
  return out;
}

export function isCapabilityGrant(grant: unknown): grant is CapabilityGrant { return has(grant, 'capability'); }
export function isCodeGrant(grant: unknown): grant is CodeGrant { return has(grant, 'code') && !has(grant, 'capability'); }

export function isInlineCodeModule(m: unknown): m is InlineCodeModule { return has(m, 'source'); }
export function isExternalCodeModule(m: unknown): m is ExternalCodeModule { return has(m, 'module'); }

export function isControlContract(c: unknown): c is ControlContract { return isObject(c) && c['kind'] === 'control'; }
export function isCapabilityContract(c: unknown): c is CapabilityContract { return isObject(c) && c['kind'] === 'capability'; }

export function isDefinition(doc: unknown): doc is Definition { return has(doc, 'oad'); }
export function isCatalog(doc: unknown): doc is Catalog { return has(doc, 'oadCatalog'); }
export function isDesign(doc: unknown): doc is Design { return has(doc, 'oadDesign'); }
