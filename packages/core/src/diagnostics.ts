/**
 * Diagnostics reported by schema validation, linking and the semantic checks.
 * Every code is listed in `DIAGNOSTIC_CODES` with its severity and the rule it
 * enforces; `spec/0.1/validation.md` states the same rules normatively.
 */

export type Severity = 'error' | 'warning';

export interface Diagnostic {
  code: string;
  severity: Severity;
  /** JSON Pointer (RFC 6901) to the offending value in the checked document. */
  pointer: string;
  message: string;
}

export interface CodeInfo {
  severity: Severity;
  /** Where the rule applies: definitions, catalogs, design systems, or any document. */
  applies: 'definition' | 'catalog' | 'design' | 'any';
  rule: string;
  /** True when the JSON Schema also rejects every violation, so no schema-valid document can trigger the code. */
  schemaEnforced?: boolean;
}

export const DIAGNOSTIC_CODES: Readonly<Record<string, CodeInfo>> = Object.freeze({
  // Documents
  'document.invalid': { severity: 'error', applies: 'any', rule: 'The document is JSON data: plain objects, arrays, strings, finite numbers, booleans and null, nested at most 256 levels deep.' },
  'schema.invalid': { severity: 'error', applies: 'any', rule: 'The document validates against the OAD 0.1 JSON Schema for its kind.' },

  // Names
  'name.reserved': { severity: 'error', applies: 'any', rule: 'No name is a reserved word (true, false, null, in), and no view is named back.', schemaEnforced: true },
  'name.collision': { severity: 'error', applies: 'definition', rule: 'Capability aliases and part names are distinct.' },
  'name.shadowsRoot': { severity: 'error', applies: 'definition', rule: 'A local name bound by as is not an expression root name.', schemaEnforced: true },
  'view.duplicateNodeId': { severity: 'error', applies: 'definition', rule: 'Node ids are unique within a view.' },

  // Uses and linking
  'uses.catalogNotFound': { severity: 'error', applies: 'definition', rule: 'Every catalog in uses.catalogs resolves to a catalog with that id and a version in the range.' },
  'uses.definitionNotFound': { severity: 'error', applies: 'definition', rule: 'Every definition in uses.definitions resolves to a definition with that id and a version in the range.' },
  'uses.designNotFound': { severity: 'warning', applies: 'definition', rule: 'uses.design resolves to a design system with that id and a version in the range.' },
  'uses.digestMismatch': { severity: 'error', applies: 'definition', rule: 'A definition reference that pins a digest resolves to a document with exactly that digest.' },
  'part.cycle': { severity: 'error', applies: 'definition', rule: 'The include graph of parts is acyclic.' },
  'part.tooDeep': { severity: 'error', applies: 'definition', rule: 'Parts nest at most 8 levels below the root definition.' },
  'part.invalid': { severity: 'error', applies: 'definition', rule: 'Every included definition is itself a conforming definition.' },

  // Types and values
  'type.unresolved': { severity: 'error', applies: 'any', rule: 'Every type reference resolves to a primitive, a type in types, or a catalog type alias:TypeName.' },
  'type.invalid': { severity: 'error', applies: 'any', rule: 'Type schemas use only the formats date, date-time, duration and uri, and only patterns that compile.' },
  'type.cycle': { severity: 'error', applies: 'any', rule: 'Named types do not form a chain of references that never reaches a schema.' },
  'value.typeMismatch': { severity: 'error', applies: 'any', rule: 'Literal values (state initial values, field defaults, capability config, literal step inputs and control props) conform to their declared types.' },

  // Expressions
  'expression.syntax': { severity: 'error', applies: 'definition', rule: 'Every expression, every expression inside a dynamic value, and every path parses.' },
  'expression.unknownRoot': { severity: 'error', applies: 'definition', rule: 'Every root identifier of an expression is legal at its position, or is a local name in scope there.' },
  'expression.effectNotAllowed': { severity: 'error', applies: 'definition', rule: 'random() and uuid() appear only in expressions inside steps.' },
  'expression.unknownFunction': { severity: 'warning', applies: 'definition', rule: 'Every function an expression calls exists.' },
  'reference.unknownState': { severity: 'error', applies: 'definition', rule: 'state.<name> and state paths name declared state entries.' },
  'reference.notSourced': { severity: 'error', applies: 'definition', rule: 'sources.<name> names a sourced state entry.' },
  'reference.unknownFlow': { severity: 'error', applies: 'definition', rule: 'flows.<name> names a singleton flow.' },
  'reference.unknownCapability': { severity: 'error', applies: 'definition', rule: 'capabilities.<alias> names a declared capability.' },
  'reference.unknownViewInput': { severity: 'error', applies: 'definition', rule: 'view.<name> names an input of the current view.' },
  'reference.unknownInput': { severity: 'error', applies: 'definition', rule: 'input.<name> names a field of the action input, or of an operation input covered by the grant.' },

  // State and writes
  'state.cycle': { severity: 'error', applies: 'definition', rule: 'Derived state entries do not read each other in a cycle.' },
  'state.sourceNotRead': { severity: 'error', applies: 'definition', rule: 'A state source calls an operation whose effect is read and that is not interactive.' },
  'state.readonly': { severity: 'error', applies: 'definition', rule: 'Steps, bindings and exported inputs never target a derived or sourced entry.' },
  'write.invalidTarget': { severity: 'error', applies: 'definition', rule: 'Write targets start with state. and a declared stored entry, or are item inside a collection flow.' },
  'write.notList': { severity: 'error', applies: 'definition', rule: 'append, remove and patch with where target a list where the type is statically known.' },

  // Actions, code and steps
  'action.unknown': { severity: 'error', applies: 'definition', rule: 'run, voice intents and action:name triggers name existing actions; partName.actionName names an action the part exports.' },
  'action.cycle': { severity: 'error', applies: 'definition', rule: 'The static call graph of actions formed by run steps is acyclic.' },
  'action.internal': { severity: 'error', applies: 'definition', rule: 'Internal actions are not listed in exports, agent tools.include or tools.describe, or voice intents.' },
  'code.unknown': { severity: 'error', applies: 'definition', rule: 'Code steps name declared code modules.' },
  'field.unknown': { severity: 'error', applies: 'definition', rule: 'A literal input object names only fields the target declares.' },
  'field.missing': { severity: 'error', applies: 'definition', rule: 'A literal input object, or an absent one, supplies every required field of the target.' },

  // Contracts, capabilities and grants
  'contract.unknown': { severity: 'error', applies: 'definition', rule: 'Every alias:name contract reference names a contract in a resolved catalog.' },
  'contract.wrongKind': { severity: 'error', applies: 'definition', rule: 'Capabilities reference capability contracts and nodes reference control contracts.' },
  'operation.unknown': { severity: 'error', applies: 'definition', rule: 'call steps and state sources name an operation of the capability contract.' },
  'event.unknown': { severity: 'error', applies: 'definition', rule: 'Event names in triggers, refresh lists and node handlers resolve to an emitted app event, a capability event, an action, a flow, a part export or a control event.' },
  'grant.unknownTarget': { severity: 'error', applies: 'definition', rule: 'A grant request names a declared capability or code module.' },
  'grant.unknownScope': { severity: 'error', applies: 'definition', rule: 'Grant request scopes are declared by the capability contract.' },
  'grant.uncovered': { severity: 'error', applies: 'definition', rule: 'Every operation called, and every capability event used in a rule trigger or a refresh.on list, is covered by the scopes of a grant request on that capability.' },
  'grant.eventWithheld': { severity: 'warning', applies: 'definition', rule: 'A capability event used in a rule trigger or a refresh.on list can pass the where of at least one grant request covering its scope: the condition reads only input fields the event payload carries.' },
  'grant.requiresUncovered': { severity: 'error', applies: 'definition', rule: 'The requires list of every contract used is covered by grant requests on capabilities with the required contracts.' },
  'code.noGrant': { severity: 'error', applies: 'definition', rule: 'Every code module has a grant request naming it.' },
  'egress.ungranted': { severity: 'error', applies: 'definition', rule: 'A control prop marked remote is set to a literal http or https address only when a capability with the egress trait has a grant request.' },
  'egress.originMismatch': { severity: 'error', applies: 'definition', rule: 'A literal absolute URL in a remote prop has the origin configured on a granted egress capability.' },
  'trigger.noBackground': { severity: 'warning', applies: 'definition', rule: 'every triggers and flow after timers come with a grant request on a capability with the background trait, or they run only while a surface is active.' },
  'duration.invalid': { severity: 'error', applies: 'definition', rule: 'Intervals of every, refresh.every, flow after and rate.per are durations longer than zero.' },

  // Controls and views
  'prop.unknown': { severity: 'error', applies: 'definition', rule: 'Node props are declared by the control contract or are a common prop (variant, hidden, disabled).' },
  'prop.missing': { severity: 'error', applies: 'definition', rule: 'Every required prop is set in props or bound in bind.' },
  'bind.invalid': { severity: 'error', applies: 'definition', rule: 'bind names a bindable prop or an output of the control contract.' },
  'slot.unknown': { severity: 'error', applies: 'definition', rule: 'slots names slots the control contract declares.' },
  'slot.missing': { severity: 'error', applies: 'definition', rule: 'Every required slot of the control contract is filled.' },
  'node.children': { severity: 'error', applies: 'definition', rule: 'children respects the contract: none allows no children, one allows at most one.' },
  'view.unknown': { severity: 'error', applies: 'definition', rule: 'start and every navigate step name a declared view.' },

  // Flows
  'flow.unknown': { severity: 'error', applies: 'definition', rule: 'send steps name a declared flow.' },
  'flow.unknownState': { severity: 'error', applies: 'definition', rule: 'A flow initial state and every transition target are declared states.' },
  'flow.unknownEvent': { severity: 'error', applies: 'definition', rule: 'send names an event that some state of the flow handles.' },
  'flow.keyMismatch': { severity: 'error', applies: 'definition', rule: 'send carries key exactly when the flow is a collection flow.' },
  'flow.invalidCollection': { severity: 'error', applies: 'definition', rule: 'over.collection is a path to a stored list.' },
  'flow.unreachable': { severity: 'warning', applies: 'definition', rule: 'Every flow state is reachable from the initial state.' },

  // Parts and exports
  'part.unknownDefinition': { severity: 'error', applies: 'definition', rule: 'A part names an alias of uses.definitions.' },
  'part.unknown': { severity: 'error', applies: 'definition', rule: 'References to parts name declared parts.' },
  'part.notExported': { severity: 'error', applies: 'definition', rule: 'A parent uses only what a part exports: inputs, state, actions, events and views.' },
  'part.capabilityUnknown': { severity: 'error', applies: 'definition', rule: 'A part capability mapping names a capability of the part and a capability of the parent.' },
  'part.capabilityMismatch': { severity: 'error', applies: 'definition', rule: 'Mapped part and parent capabilities reference the same contract of the same catalog.' },
  'part.grantUnknown': { severity: 'error', applies: 'definition', rule: 'A part grant adjustment names a grant request of the part.' },
  'part.grantWidens': { severity: 'error', applies: 'definition', rule: 'A part grant adjustment only narrows: a subset of scopes, a lower rate, a shorter duration.' },
  'export.unknown': { severity: 'error', applies: 'definition', rule: 'exports names existing state entries, actions, emitted events and views.' },
  'export.notStored': { severity: 'error', applies: 'definition', rule: 'Every exported input is a path to a stored state entry.' },

  // Surfaces
  'surface.unknownName': { severity: 'error', applies: 'definition', rule: 'Agent surface lists and describe keys name existing actions, state entries and app events.' },
  'voice.unknownSlot': { severity: 'error', applies: 'definition', rule: 'Every {slot} placeholder in a voice example names an input field of the intent action.' },

  // Catalogs
  'scope.undeclared': { severity: 'error', applies: 'catalog', rule: 'Every operation and event scope is declared in the contract scopes.' },
  'contract.unknownReference': { severity: 'error', applies: 'catalog', rule: 'labelProp names a declared prop, and degradeTo and deprecated.replacement name control contracts in the same catalog.' },
  'contract.invalidRequires': { severity: 'error', applies: 'catalog', rule: 'requires entries that name a contract of the same catalog name a capability contract and scopes it declares.' },
  'contract.egressWithoutOrigin': { severity: 'error', applies: 'catalog', rule: 'A capability contract with the egress trait declares a config field named origin.', schemaEnforced: true },
  'contract.outputShadowsProp': { severity: 'error', applies: 'catalog', rule: 'A control output does not share a name with a prop of the same control.' },
  'contract.valueChangeMismatch': { severity: 'warning', applies: 'catalog', rule: 'A bindable prop named value and a change event of the same control carry a payload field value of the same type.' },

  // Design systems
  'design.missingToken': { severity: 'error', applies: 'design', rule: 'A design system defines every required color and space token.', schemaEnforced: true },
  'design.unknownModeToken': { severity: 'error', applies: 'design', rule: 'A mode overrides only tokens the base tokens define.' },
  'design.unknownContract': { severity: 'error', applies: 'design', rule: 'Variant keys name a control contract of a catalog the registry holds.' },
  'design.unknownVariantProp': { severity: 'error', applies: 'design', rule: 'Variant presets set only props the control contract declares.' },
});

/** Accumulates diagnostics, dropping exact duplicates. */
export class Diagnostics {
  readonly list: Diagnostic[] = [];
  private readonly seen = new Set<string>();

  add(code: string, pointer: string, message: string, severity?: Severity): void {
    const sev = severity ?? DIAGNOSTIC_CODES[code]?.severity ?? 'error';
    const key = `${code}\u0000${pointer}\u0000${message}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.list.push({ code, severity: sev, pointer, message });
  }

  addAll(items: readonly Diagnostic[]): void {
    for (const d of items) this.add(d.code, d.pointer, d.message, d.severity);
  }

  get hasErrors(): boolean {
    return this.list.some((d) => d.severity === 'error');
  }
}

/** Orders diagnostics by pointer, then code, for stable output. */
export function sortDiagnostics(list: Diagnostic[]): Diagnostic[] {
  return [...list].sort((a, b) => (a.pointer < b.pointer ? -1 : a.pointer > b.pointer ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}
