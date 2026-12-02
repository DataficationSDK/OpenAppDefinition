/**
 * Diagnostics reported by schema validation, linking and the semantic checks.
 * Every code is listed in `DIAGNOSTIC_CODES` with its severity and the rule it
 * enforces; `spec/0.2/validation.md` states the same rules normatively.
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
  // Documents and names
  'document.invalid': { severity: 'error', applies: 'any', rule: 'The document is JSON data: plain objects, arrays, strings, finite numbers, booleans and null, nested at most 256 levels deep.' },
  'document.version': { severity: 'error', applies: 'any', rule: 'The version marker (oad, oadCatalog or oadDesign) is 0.2, the only version this implementation reads.' },
  'schema.invalid': { severity: 'error', applies: 'any', rule: 'The document validates against the OAD 0.2 JSON Schema for its kind.' },
  'name.reserved': { severity: 'error', applies: 'any', rule: 'No name is a reserved word (true, false, null, in), no scope segment is one, and no view is named back.', schemaEnforced: true },
  'name.collision': { severity: 'error', applies: 'definition', rule: 'Capability aliases and part names are distinct, a view\'s input fields and state entries have distinct names, and the as and indexAs of one each differ.' },
  'name.shadowsRoot': { severity: 'error', applies: 'definition', rule: 'A local name bound by as, indexAs or a let step is not an expression root name.', schemaEnforced: true },
  'view.duplicateNodeId': { severity: 'error', applies: 'definition', rule: 'Node ids are unique within a view, including nodes in slots and fallbacks.' },

  // Uses and parts
  'uses.catalogNotFound': { severity: 'error', applies: 'any', rule: 'Every catalog in uses.catalogs, of a definition or a catalog, resolves to a catalog with that id and a version in the range.' },
  'uses.catalogCycle': { severity: 'error', applies: 'catalog', rule: 'Catalogs do not use each other in a cycle through uses.catalogs.' },
  'uses.definitionNotFound': { severity: 'error', applies: 'definition', rule: 'Every definition in uses.definitions resolves to a definition with that id and a version in the range.' },
  'uses.designNotFound': { severity: 'warning', applies: 'definition', rule: 'uses.design resolves to a design system with that id and a version in the range; otherwise the host default applies.' },
  'uses.digestMismatch': { severity: 'error', applies: 'definition', rule: 'A definition reference that pins a digest resolves to a document with exactly that digest.' },
  'part.cycle': { severity: 'error', applies: 'definition', rule: 'The include graph of parts is acyclic.' },
  'part.tooDeep': { severity: 'error', applies: 'definition', rule: 'Parts nest at most 8 levels below the root definition.' },
  'part.invalid': { severity: 'error', applies: 'definition', rule: 'Every included definition is itself a conforming definition.' },
  'part.unknownDefinition': { severity: 'error', applies: 'definition', rule: 'A part names an alias of uses.definitions.' },
  'part.unknown': { severity: 'error', applies: 'definition', rule: 'References to parts (part nodes, run and can of part.action, parts.<name>, part.name in agent surface lists) name declared parts.' },
  'part.notExported': { severity: 'error', applies: 'definition', rule: 'A parent uses only what a part exports: inputs, state, actions, events and views.' },
  'part.capabilityUnknown': { severity: 'error', applies: 'definition', rule: 'A part capability mapping names a capability of the part and a capability of the parent.' },
  'part.capabilityMismatch': { severity: 'error', applies: 'definition', rule: 'Mapped part and parent capabilities reference the same contract in catalogs with the same id and major version.' },
  'part.grantUnknown': { severity: 'error', applies: 'definition', rule: 'A part grant adjustment names a grant request of the part.' },
  'part.grantWidens': { severity: 'error', applies: 'definition', rule: 'A part grant adjustment only narrows: a subset of scopes and operations, a rate no higher, a duration no longer.' },
  'included.kind': { severity: 'error', applies: 'definition', rule: 'Every entry of included is a definition or a design system of OAD 0.2 with a string id and a semantic version; a catalog is never carried.', schemaEnforced: true },
  'included.duplicate': { severity: 'error', applies: 'definition', rule: 'No two entries of included are of one kind with the same id and version.' },
  'included.nested': { severity: 'error', applies: 'definition', rule: 'A carried definition has no included of its own.', schemaEnforced: true },
  'included.reserved': { severity: 'error', applies: 'definition', rule: 'No entry of included has an id that begins with org.openappdefinition., which names a document of the format itself that every host provides.', schemaEnforced: true },
  'included.unused': { severity: 'warning', applies: 'definition', rule: 'A reference of the definition, or of a carried copy it uses, resolves to every entry of included.' },

  // Types and values
  'type.unresolved': { severity: 'error', applies: 'any', rule: 'Every type reference resolves to a primitive, a type in types, or alias:TypeName of a catalog in uses.catalogs.' },
  'type.invalid': { severity: 'error', applies: 'any', rule: 'Type schemas use only the formats date, date-time, duration and uri, patterns of the restricted dialect, and minItems not greater than maxItems, and every known value of a catalog type is a value of that type.' },
  'type.cycle': { severity: 'error', applies: 'any', rule: 'Named types do not form a chain of references that never reaches a schema.' },
  'value.typeMismatch': { severity: 'error', applies: 'any', rule: 'Literal values (initial values, defaults, config, inputs, props, once keys and written values) conform to their declared types.' },
  'value.notKnown': { severity: 'warning', applies: 'definition', rule: 'A literal value of a control prop whose type lists known values is one of them, and so is a literal meta.icon or main section icon in a definition that uses the core catalog, which take a name of its IconName; another value is valid, but a host need not know it, and an icon name a host does not know shows no symbol.' },

  // Expressions and references
  'expression.syntax': { severity: 'error', applies: 'definition', rule: 'Every expression, every expression inside a dynamic value, and every path parses, and selectors appear only in paths that allow them.' },
  'expression.unknownRoot': { severity: 'error', applies: 'definition', rule: 'Every free identifier of an expression is a root present at its position, or a local name in scope there.' },
  'expression.effectNotAllowed': { severity: 'error', applies: 'definition', rule: 'random() and uuid() appear only in step expressions, and can() and canSend() only where they are allowed.' },
  'expression.unknownFunction': { severity: 'warning', applies: 'definition', rule: 'Every function an expression calls exists.' },
  'expression.unknownMember': { severity: 'error', applies: 'definition', rule: 'A member access, or an index with a string literal, names a member that the closed map type of its target names.'},
  'expression.typeMismatch': { severity: 'error', applies: 'definition', rule: 'Operators, functions and macros get operands of types they accept, and a computed value has a static type compatible with its place.'},
  'reference.unknownState': { severity: 'error', applies: 'definition', rule: 'state.<name>, the path of a changes trigger and the path of a refresh step name declared state entries.' },
  'reference.notSourced': { severity: 'error', applies: 'definition', rule: 'sources.<name> names a sourced state entry.' },
  'reference.unknownFlow': { severity: 'error', applies: 'definition', rule: 'flows.<name> names a singleton flow.' },
  'reference.unknownCapability': { severity: 'error', applies: 'definition', rule: 'capabilities.<alias> names a declared capability.' },
  'reference.unknownViewInput': { severity: 'error', applies: 'definition', rule: 'view.<name> names an input field or a state entry of the view; in a view state initial, an input field.' },
  'reference.unknownInput': { severity: 'error', applies: 'definition', rule: 'input.<name> names a field of the input in scope: the action input, or in a grant where a field of an operation input or event payload the request covers.' },

  // State, writes and actions
  'state.cycle': { severity: 'error', applies: 'definition', rule: 'Derived state entries do not read each other in a cycle.' },
  'state.sourceNotRead': { severity: 'error', applies: 'definition', rule: 'A state source calls an operation whose effect is read and that is not interactive.' },
  'state.sourceNotPaged': { severity: 'error', applies: 'definition', rule: 'A state source that reads more than one page calls an operation that declares paging.' },
  'state.notSourced': { severity: 'error', applies: 'definition', rule: 'The path of a refresh step is state. followed by the name of a sourced entry, and nothing more.' },
  'state.readonly': { severity: 'error', applies: 'definition', rule: 'Steps, bindings and exported inputs never target a derived or sourced entry.' },
  'state.internal': { severity: 'error', applies: 'definition', rule: 'An internal state entry is not exported and not named in an agent resources.include list.' },
  'state.sensitivityUnstated': { severity: 'warning', applies: 'definition', rule: 'A sourced entry whose operation scope has high sensitivity states sensitive, true or false.' },
  'write.invalidTarget': { severity: 'error', applies: 'definition', rule: 'Write targets are state. and a declared stored entry, item in the steps of a collection flow, or view. and a state entry of the view in its handlers and bindings.' },
  'write.notList': { severity: 'error', applies: 'definition', rule: 'append, remove and patch with where target a list, and every selector follows a list, wherever the type is known.' },
  'write.sharedDirect': { severity: 'error', applies: 'definition', rule: 'Bindings and steps written in visual handlers do not target a shared stored entry.' },
  'view.handlerStep': { severity: 'error', applies: 'definition', rule: 'A visual handler holds only set, append, remove, patch, let, if, each, navigate, refresh and run steps.' },
  'action.unknown': { severity: 'error', applies: 'definition', rule: 'run, can and voice intents name existing actions.' },
  'action.cycle': { severity: 'error', applies: 'definition', rule: 'The static call graph of actions formed by run steps is acyclic.' },
  'action.internal': { severity: 'error', applies: 'definition', rule: 'Internal actions are not listed in exports, agent tools.include or tools.describe, or voice intents.' },
  'action.confirmBypassed': { severity: 'error', applies: 'definition', rule: 'A run step in a rule, a flow, or an action without confirm does not run an action that has confirm.' },
  'action.waitsOnPerson': { severity: 'error', applies: 'definition', rule: 'A call of an interactive operation, and a visual handler\'s run of an action with confirm, come before every step of their work that changes anything, and are never in a rule, a flow\'s steps or an action those run.' },
  'action.doneTooLong': { severity: 'warning', applies: 'definition', rule: 'A literal done message is at most 200 characters once cleaned to one line; a host cuts a longer one.' },
  'call.onceEffect': { severity: 'error', applies: 'definition', rule: 'A call step with once calls an operation whose effect is write or external.' },
  'code.unknown': { severity: 'error', applies: 'definition', rule: 'Code steps name declared code modules.' },
  'field.unknown': { severity: 'error', applies: 'definition', rule: 'A literal input object names only fields the target declares.' },
  'field.missing': { severity: 'error', applies: 'definition', rule: 'A literal input object, or an absent one, supplies every required field of the target; capability config is exempt.' },

  // Capabilities, grants and controls
  'contract.unknown': { severity: 'error', applies: 'definition', rule: 'Every alias:name contract reference uses an alias of uses.catalogs and names a contract of that catalog.' },
  'contract.wrongKind': { severity: 'error', applies: 'definition', rule: 'Capabilities reference capability contracts and nodes reference control contracts.' },
  'operation.unknown': { severity: 'error', applies: 'definition', rule: 'call steps and state sources name a declared capability and an operation of its contract.' },
  'event.unknown': { severity: 'error', applies: 'definition', rule: 'Event names in triggers, refresh lists, node handlers and voice announcements resolve.' },
  'grant.unknownTarget': { severity: 'error', applies: 'definition', rule: 'A grant request names a declared capability or code module.' },
  'grant.unknownScope': { severity: 'error', applies: 'definition', rule: 'Grant request scopes are declared by the capability contract.' },
  'grant.operationUnknown': { severity: 'error', applies: 'definition', rule: 'Every name in a grant request\'s operations is an operation or event of the contract under one of the request\'s scopes.' },
  'grant.uncovered': { severity: 'error', applies: 'definition', rule: 'Every operation called, and every capability event used in a rule trigger or a refresh.on list, is covered by a grant request.' },
  'grant.eventWithheld': { severity: 'warning', applies: 'definition', rule: 'A capability event used in a rule trigger or a refresh.on list can pass the where of at least one grant request covering it.' },
  'grant.requiresUncovered': { severity: 'error', applies: 'definition', rule: 'The requires list of every contract used is covered by grant requests on capabilities with the required contracts.' },
  'code.noGrant': { severity: 'error', applies: 'definition', rule: 'Every code module has a grant request naming it.' },
  'egress.ungranted': { severity: 'error', applies: 'definition', rule: 'A control prop marked remote is set to a literal http or https address only when a capability with the egress trait has a grant request that permits a read.' },
  'egress.originMismatch': { severity: 'error', applies: 'definition', rule: 'A literal absolute URL in a remote prop has the origin configured on a granted egress capability.' },
  'trigger.noBackground': { severity: 'warning', applies: 'definition', rule: 'every triggers without foreground and flow after timers come with a grant request on a capability with the background trait, or they run only while a surface is open.' },
  'duration.invalid': { severity: 'error', applies: 'definition', rule: 'every, refresh.every, flow after keys, grant duration and rate.per are durations longer than zero.' },
  'prop.unknown': { severity: 'error', applies: 'definition', rule: 'Node props are declared by the control contract or are a common prop (variant, hidden, disabled).' },
  'prop.missing': { severity: 'error', applies: 'definition', rule: 'Every required prop is set in props or bound in bind.' },
  'prop.iconOnlyWithoutIcon': { severity: 'warning', applies: 'definition', rule: 'A node that sets iconOnly to true also sets icon, when its control declares both; without an icon the label is shown.' },
  'prop.markdownInPlainText': { severity: 'warning', applies: 'definition', rule: 'A core:text that is plain does not have a literal value plainly written in Markdown, which would be shown with its markup.' },
  'prop.moveGroupUnhandled': { severity: 'warning', applies: 'definition', rule: 'A core:list that names a moveGroup handles move; without a handler its items cannot be moved.' },
  'prop.moveGroupAlone': { severity: 'warning', applies: 'definition', rule: 'A core:list that takes part in moving items shares its moveGroup with another list of its view, is repeated, or is reorderable; otherwise its items have nowhere to go.' },
  'prop.moveListUnnamed': { severity: 'warning', applies: 'definition', rule: 'A core:list that takes part in moving items has a label, by which hosts name it where they offer to move an item to it.' },
  'event.moveWithoutGroup': { severity: 'warning', applies: 'definition', rule: 'A core:list that handles move names a moveGroup or is reorderable; without either no item is moved onto it.' },
  'prop.reorderableUnhandled': { severity: 'warning', applies: 'definition', rule: 'A core:list that is reorderable handles move; without a handler a person cannot put its items in order.' },
  'bind.invalid': { severity: 'error', applies: 'definition', rule: 'bind names a bindable prop or an output of the control contract.' },
  'slot.unknown': { severity: 'error', applies: 'definition', rule: 'slots names slots the control contract declares.' },
  'slot.missing': { severity: 'error', applies: 'definition', rule: 'Every required slot of the control contract is filled.' },
  'node.children': { severity: 'error', applies: 'definition', rule: 'children respects the contract: none allows no children, one allows at most one.' },
  'view.unknown': { severity: 'error', applies: 'definition', rule: 'start, every navigation section and every navigate step name a declared view.' },
  'view.invalidNavigation': { severity: 'error', applies: 'definition', rule: 'A navigation section without with names a view whose input has no required field, and two sections that have neither each nor with name different views.' },
  'view.headingRepeatsTitle': { severity: 'warning', applies: 'definition', rule: 'The first thing a view\'s body draws is not a core:heading that says what the view\'s title says, which the host already draws as the page\'s heading.' },
  'view.tabUnnamed': { severity: 'warning', applies: 'definition', rule: 'Every child of core:tabs names its tab: its control\'s label prop is set, such as a group\'s title, or it is a part view with a title.' },

  // Assets
  'asset.dataInvalid': { severity: 'error', applies: 'definition', rule: 'An asset\'s data is canonical base64: the standard alphabet with padding, no line breaks and no other characters, and zero bits where padding leaves bits unused.', schemaEnforced: true },
  'asset.digestMismatch': { severity: 'error', applies: 'definition', rule: 'The digest of the bytes of an asset\'s data equals its digest.' },
  'asset.unrecognized': { severity: 'error', applies: 'definition', rule: 'The bytes of an asset\'s data are a PNG, JPEG, WebP or GIF picture whose header can be read.' },
  'asset.typeMismatch': { severity: 'error', applies: 'definition', rule: 'The bytes of an asset\'s data are a picture of the type its type gives.' },
  'asset.tooLarge': { severity: 'error', applies: 'definition', rule: 'The picture an asset\'s data holds is at most 4096 pixels wide and at most 4096 pixels high, as its header gives it.' },
  'asset.sizeMismatch': { severity: 'error', applies: 'definition', rule: 'An asset\'s width and height, where given, are those of the picture its data holds.' },
  'asset.unknown': { severity: 'error', applies: 'definition', rule: 'A literal asset: value in a prop marked remote names an entry of the definition\'s assets.' },
  'asset.unused': { severity: 'warning', applies: 'definition', rule: 'Every asset is named by a literal asset: value in a prop marked remote, unless an expression in such a prop could name it.' },
  'document.beyondFloor': { severity: 'warning', applies: 'definition', rule: 'Without the data of its assets, a definition as JSON without insignificant white space is at most 2,621,440 bytes in UTF-8, which every host accepts.' },
  'asset.countBeyondFloor': { severity: 'warning', applies: 'definition', rule: 'A definition has at most 64 assets, which every host accepts.' },
  'asset.dataBeyondFloor': { severity: 'warning', applies: 'definition', rule: 'The data of one asset is at most 1,048,576 characters, which every host accepts.' },
  'asset.totalBeyondFloor': { severity: 'warning', applies: 'definition', rule: 'The data of all assets together is at most 2,621,440 characters, which every host accepts.' },
  'included.countBeyondFloor': { severity: 'warning', applies: 'definition', rule: 'included holds at most 16 definitions and at most 17 design systems, which every host accepts.' },
  'included.sizeBeyondFloor': { severity: 'warning', applies: 'definition', rule: 'Without the data of their assets, the carried copies as JSON without insignificant white space are at most 2,621,440 bytes in UTF-8 together, which every host accepts.' },
  'included.assetCountBeyondFloor': { severity: 'warning', applies: 'definition', rule: 'The carried copies have at most 64 assets together, which every host accepts.' },
  'included.assetDataBeyondFloor': { severity: 'warning', applies: 'definition', rule: 'The data of one asset of a carried copy is at most 1,048,576 characters, which every host accepts.' },
  'included.assetTotalBeyondFloor': { severity: 'warning', applies: 'definition', rule: 'The data of all assets of the carried copies together is at most 2,621,440 characters, which every host accepts.' },

  // Texts in several languages
  'localization.tagInvalid': { severity: 'error', applies: 'definition', rule: 'localization.default and every key of localization.strings is a language tag written language[-Script][-REGION] in its one spelling, whose language is not und and not an old code.' },
  'localization.defaultMissing': { severity: 'error', applies: 'definition', rule: 'When localization.strings is present, it has a table for the default language.' },
  'localization.entryInvalid': { severity: 'error', applies: 'definition', rule: 'Every entry of a language\'s table is a well-formed text, or forms with an other form, a by that is a blank name, form keys that can be chosen and well-formed texts.' },
  'localization.keyUnknown': { severity: 'error', applies: 'definition', rule: 'Every t() call and every fixed-text reference names a key of the default language.' },
  'localization.valuesMismatch': { severity: 'error', applies: 'definition', rule: 'A t() call gives a value for exactly the blanks and the by of its key\'s entry in the default language, and no value certain to be a boolean for a blank that entry shows.' },
  'localization.blankUnknown': { severity: 'error', applies: 'definition', rule: 'A translation\'s entry shows no blank, and chooses its form by no blank, that the entry of the same key in the default language lacks.' },
  'localization.fixedNeedsPlainText': { severity: 'error', applies: 'definition', rule: 'The key of a fixed-text reference is, in every language that has it, a text without blanks that is not empty.' },
  'localization.untranslated': { severity: 'warning', applies: 'definition', rule: 'Every language has a text in its own language for every key of the default language.' },
  'localization.keyNotInDefault': { severity: 'warning', applies: 'definition', rule: 'Every key of a translation and of localization.notes is a key of the default language.' },
  'localization.keyUnused': { severity: 'warning', applies: 'definition', rule: 'Every key of the default language is named by a t() call or a fixed-text reference.' },
  'localization.sameAsDefault': { severity: 'warning', applies: 'definition', rule: 'A translation\'s text of more than 3 characters with a letter differs from the default language\'s text.' },
  'localization.scriptUnclear': { severity: 'warning', applies: 'definition', rule: 'A tag of zh or sr names its script: zh-Hans, zh-Hant, sr-Cyrl or sr-Latn.' },
  'localization.fixedTextForm': { severity: 'warning', applies: 'definition', rule: 'A fixed-text value that begins =t( is exactly a reference =t(\'key\').' },
  'localization.directionUndeclared': { severity: 'warning', applies: 'definition', rule: 'A definition whose literal texts people see mostly begin in a right-to-left script declares its language in localization.default.' },
  'localization.languagesBeyondFloor': { severity: 'warning', applies: 'definition', rule: 'localization.strings has at most 64 languages, which every host accepts.' },
  'localization.keysBeyondFloor': { severity: 'warning', applies: 'definition', rule: 'A language\'s table has at most 2,000 keys, which every host accepts.' },
  'localization.textBeyondFloor': { severity: 'warning', applies: 'definition', rule: 'A text of a language\'s table, each form counted alone, is at most 2,000 characters, and an entry has at most 24 forms, which every host accepts.' },

  // Flows, exports and surfaces
  'flow.unknown': { severity: 'error', applies: 'definition', rule: 'send steps and canSend calls name a declared flow.' },
  'flow.unknownState': { severity: 'error', applies: 'definition', rule: 'A flow initial state and every transition target are declared states.' },
  'flow.unknownEvent': { severity: 'error', applies: 'definition', rule: 'send and canSend name an event that some state of the flow handles.' },
  'flow.keyMismatch': { severity: 'error', applies: 'definition', rule: 'send and canSend carry a key exactly when the flow is a collection flow.' },
  'flow.invalidCollection': { severity: 'error', applies: 'definition', rule: 'over.collection is a path to stored state that is a list wherever its type is known.' },
  'flow.fieldWrite': { severity: 'error', applies: 'definition', rule: 'No step or binding writes the state field of a collection flow.' },
  'flow.unreachable': { severity: 'warning', applies: 'definition', rule: 'Every flow state is reachable from the initial state.' },
  'export.unknown': { severity: 'error', applies: 'definition', rule: 'exports names existing state entries, actions, emitted events and views.' },
  'export.notStored': { severity: 'error', applies: 'definition', rule: 'Every exported input is a path to a stored state entry.' },
  'surface.unknownName': { severity: 'error', applies: 'definition', rule: 'Agent surface lists and describe keys name existing actions, state entries and app events.' },
  'voice.unknownSlot': { severity: 'error', applies: 'definition', rule: 'Every {slot} placeholder in a voice example names an input field of the intent action.' },

  // Catalogs
  'scope.undeclared': { severity: 'error', applies: 'catalog', rule: 'Every operation and event scope is declared in the contract scopes.' },
  'contract.unknownReference': { severity: 'error', applies: 'catalog', rule: 'labelProp names a declared prop, degradeTo names another control contract of this catalog or of a catalog it uses, and deprecated.replacement names another contract of the same kind in this catalog.' },
  'contract.invalidRequires': { severity: 'error', applies: 'catalog', rule: 'requires entries name a capability contract of this catalog or of a catalog it uses, and scopes that contract declares.' },
  'contract.invalidPaging': { severity: 'error', applies: 'catalog', rule: 'An operation that declares paging has a map output naming the next and items members, items is a list, and cursor is an optional string input field.' },
  'contract.invalidConsent': { severity: 'error', applies: 'catalog', rule: 'A capability with the background or egress trait has no scope given by use (consent "use"); such a scope is not the scope of an event, and every operation under it that is not interactive has effect read.' },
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
