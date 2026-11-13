# Open App Definition (OAD) 0.1: Validation

Status: working draft.

The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are to be read as in RFC 2119.

This chapter lists the semantic checks that a definition, a catalog and a design system pass in addition to their JSON Schemas. Each check has a stable diagnostic code, a severity and a one-line statement. A **conforming definition** validates against the 0.1 definition schema and produces no error from the checks below; the same holds for catalogs and design systems with their own schemas and checks.

## 1. Diagnostics

A validator reports every problem it finds as a **diagnostic**:

| Field | Meaning |
| --- | --- |
| `code` | A stable code from the tables below, written `<area>.<problem>`. |
| `severity` | `error` or `warning`. An error makes the document non-conforming. A warning marks something legal that probably does not do what the author meant. |
| `pointer` | JSON Pointer (RFC 6901) to the offending value: the key, string or object that breaks the rule. A missing member is reported at the object that lacks it. |
| `message` | Human-readable explanation. Informative only. |

- A validator MUST report the code and severity given here, and the pointer given in the conformance fixtures. Messages MAY differ.
- A validator MUST collect all diagnostics rather than stop at the first.
- A validator MUST NOT fail on malformed input. A document that is not JSON data, or that is nested more than 256 levels deep, is reported as `document.invalid`.
- Checks run after schema validation. A validator MAY still run them on a document that fails the schema, and SHOULD then expect some overlap.
- Rules marked *schema* in the tables are also enforced by the JSON Schema, so no schema-valid document can break them. They are listed so that a validator running the checks on a schema-invalid document reports them consistently.

## 2. Terms

- **Resolve.** Catalogs and included definitions are located by `id` and semver range; the highest version that satisfies the range is used. How a host finds them is outside this chapter. A reference into something that did not resolve is not checked further and produces no additional diagnostic.
- **Literal.** A dynamic value with no expression in it. Its value is the JSON value with each leading `==` replaced by `=`. Checks on values apply only to literals.
- **Literal input object.** The `with` of a `call`, `run`, `code`, `navigate` or state `source`, the `config` of a capability, or the `with` of a part, when it is a JSON object (its members may still be expressions). An absent `with` is an empty literal input object.
- **Used.** An operation is used by every `call` step and every state `source` that names it. A capability event is used by every rule trigger and refresh occasion that names it. A contract is used by every capability and node that names it.
- **Covered.** A scope of capability `a` is covered when some grant request with `capability: a` lists it in `scopes`.
- **Statically known type.** A type that can be followed from a state entry's declared type through object properties without passing `any`, an untyped schema, or a mixed `type` list.

## 3. Expression scope

Each expression sees only the root names below. Local names bound by `as` (on `call`, `run`, `code` and `each` steps, and on a node's `each`) are visible to the steps after the binding step in the same list, including steps nested inside them, or to the nodes inside the repeated node. Variables a contract declares in a slot's `scope` are visible inside that slot's template. Variables bound by list macros are local to the macro body.

| Position | Roots |
| --- | --- |
| State `initial`, capability `config` | `env` |
| Grant `where`, part grant `where` | `input`, `env` |
| `derive`, state `source.with`, rule `when.becomes`, part `with`, voice `greeting` and `reply` | `env`, `state`, `sources`, `capabilities`, `flows`, `parts`, `user` |
| Action `allow` | the above and `input` |
| Action steps | the above and `input`; plus `error` in `onError` |
| Rule `if` and `do` | the base roots and `event` |
| Flow transitions (`if`, `allow`, `do`), `enter`, `exit` | the base roots and `event`; plus `item` and `index` in a collection flow |
| View `title`, node `when`, `props`, `each` | the base roots and `view` |
| Visual event handlers | the view roots and `event` |
| `where` of `remove` and `patch` | the enclosing roots and `item`, `index` |
| `each` step body, node inside `each` | the enclosing roots and `index`; and `item` when `as` is not given |

`random()` and `uuid()` may be called only in expressions inside steps: action steps, rule `do`, transition `do`, `enter`, `exit` and visual event handlers.

## 4. Documents and names

| Code | Severity | Rule |
| --- | --- | --- |
| `document.invalid` | error | A document MUST be JSON data (plain objects, arrays, strings, finite numbers, booleans and null) nested at most 256 levels deep. |
| `schema.invalid` | error | A document MUST validate against the OAD 0.1 JSON Schema for its kind. |
| `name.reserved` | error | No name MAY be `true`, `false`, `null` or `in`, no scope segment MAY be one of them, and no view MAY be named `back`. *schema* |
| `name.collision` | error | Capability aliases and part names MUST be distinct. |
| `name.shadowsRoot` | error | A local name bound by `as` MUST NOT be an expression root name. *schema* |
| `view.duplicateNodeId` | error | Node `id`s MUST be unique within a view, including nodes in slots and fallbacks. |

## 5. Uses and parts

| Code | Severity | Rule |
| --- | --- | --- |
| `uses.catalogNotFound` | error | Every entry of `uses.catalogs` MUST resolve to a catalog with that `id` and a version in the range. |
| `uses.definitionNotFound` | error | Every entry of `uses.definitions` MUST resolve to a definition with that `id` and a version in the range. |
| `uses.designNotFound` | warning | `uses.design` SHOULD resolve to a design system; otherwise the host default applies. |
| `uses.digestMismatch` | error | A definition reference with `digest` MUST resolve to a document whose digest is exactly that value. |
| `part.cycle` | error | The include graph of definitions MUST be acyclic. |
| `part.tooDeep` | error | Included definitions MUST NOT nest more than 8 levels below the root definition. |
| `part.invalid` | error | Every included definition MUST itself be a conforming definition. |
| `part.unknownDefinition` | error | A part's `definition` MUST be an alias in `uses.definitions`. |
| `part.unknown` | error | Every reference to a part (part nodes, `run` of `part.action`, `parts.<name>` in expressions) MUST name a declared part. |
| `part.notExported` | error | A parent MUST use only what a part exports: `with` keys are exported inputs, `parts.<p>.state.<name>` names exported state, `run` names exported actions, triggers name exported events, and part nodes name exported views. |
| `part.capabilityUnknown` | error | Each key of a part's `capabilities` MUST be a capability alias of the part, and each value a capability alias of the parent. |
| `part.capabilityMismatch` | error | Mapped capabilities MUST reference the same contract name in catalogs with the same `id` and major version. |
| `part.grantUnknown` | error | Each key of a part's `grants` MUST name a grant request of the part. |
| `part.grantWidens` | error | A part grant adjustment MUST only narrow: `scopes` a subset of those requested, `rate` no higher, `duration` no longer, and `scopes` or `where` only on capability requests. |

## 6. Types and values

| Code | Severity | Rule |
| --- | --- | --- |
| `type.unresolved` | error | Every type reference MUST resolve: a primitive, a name in `types`, or, in a definition, `alias:TypeName` of a resolved catalog; every `$ref` likewise. |
| `type.invalid` | error | A type schema's `format` MUST be `date`, `date-time`, `duration` or `uri`, and its `pattern` MUST be a valid ECMAScript regular expression. |
| `type.cycle` | error | A named type MUST NOT consist only of `$ref`s that lead back to itself. |
| `value.typeMismatch` | error | Literal state `initial` values, field `default`s, literal capability `config` members, literal input members and literal control props MUST conform to their declared types. |

A value conforms to `date` when it is a calendar date `YYYY-MM-DD`, to `datetime` when it is `YYYY-MM-DDTHH:MM:SS` with optional fraction and `Z` or an offset, and to `duration` when it is an ISO 8601 duration as defined in `expressions.md` section 9.

## 7. Expressions and references

| Code | Severity | Rule |
| --- | --- | --- |
| `expression.syntax` | error | Every expression, every expression inside a dynamic value, and every path MUST parse. |
| `expression.unknownRoot` | error | Every free identifier of an expression MUST be a root present at its position (section 3) or a local name in scope there. |
| `expression.effectNotAllowed` | error | `random()` and `uuid()` MUST NOT be called outside step expressions. |
| `expression.unknownFunction` | warning | Every function an expression calls SHOULD exist; a call to an unknown function always fails when evaluated. |
| `reference.unknownState` | error | `state.<name>` in an expression, and the path of a `changes` trigger, MUST name a declared state entry. |
| `reference.notSourced` | error | `sources.<name>` MUST name a sourced state entry. |
| `reference.unknownFlow` | error | `flows.<name>` MUST name a singleton flow. |
| `reference.unknownCapability` | error | `capabilities.<alias>` MUST name a declared capability. |
| `reference.unknownViewInput` | error | `view.<name>` MUST name an input field of the view the expression belongs to. |
| `reference.unknownInput` | error | `input.<name>` MUST name a field of the action input or, in a grant `where`, a field of an operation input whose scope the grant lists. |

## 8. State, writes and actions

| Code | Severity | Rule |
| --- | --- | --- |
| `state.cycle` | error | Derived entries MUST NOT read each other, directly or through other derived entries, in a cycle. |
| `state.sourceNotRead` | error | A state `source` MUST call an operation whose `effect` is `read` and that is not `interactive`. |
| `state.readonly` | error | Steps, bindings and exported inputs MUST NOT target a derived or sourced entry. |
| `write.invalidTarget` | error | The target of `set`, `append`, `remove`, `patch` and `bind` MUST be `state.` followed by a declared stored entry, or `item` inside a collection flow. |
| `write.notList` | error | The target of `append`, `remove`, and `patch` with `where` MUST be a list wherever its type is statically known. |
| `action.unknown` | error | `run`, a voice intent's `action` and an `action:name` trigger MUST name a declared action. |
| `action.cycle` | error | The static call graph that `run` steps form between actions MUST be acyclic. |
| `action.internal` | error | An `internal` action MUST NOT appear in `exports.actions`, in agent `tools.include` or `tools.describe`, or as a voice intent action. Naming one in `tools.exclude` is allowed. |
| `code.unknown` | error | A `code` step MUST name a declared code module. |
| `field.unknown` | error | A literal input object MUST name only fields its target declares. |
| `field.missing` | error | A literal input object MUST supply every required field of its target. |

## 9. Capabilities, grants and controls

| Code | Severity | Rule |
| --- | --- | --- |
| `contract.unknown` | error | Every `alias:name` contract reference MUST use an alias of `uses.catalogs` and name a contract of that catalog. |
| `contract.wrongKind` | error | Capabilities MUST reference capability contracts and nodes MUST reference control contracts. |
| `operation.unknown` | error | `call` steps and state sources MUST name a declared capability and an operation of its contract. |
| `event.unknown` | error | Event names MUST resolve: a bare trigger name to an event some `emit` step raises, `alias.event` to a capability event, `action:name` to an action, `flow:name` to a flow, refresh occasions to capability events, and node `on` keys to control events. |
| `grant.unknownTarget` | error | A grant request's `capability` or `code` MUST name a declared capability or code module. |
| `grant.unknownScope` | error | Every scope of a capability grant request MUST be declared by the contract. |
| `grant.uncovered` | error | The scope of every used operation, and of every capability event used in a rule trigger or a `refresh.on` list, MUST be covered. |
| `grant.eventWithheld` | warning | A capability event used in a rule trigger or a `refresh.on` list SHOULD be able to pass the `where` of at least one grant request covering its scope. It cannot when every such `where` reads an `input` field the event payload does not carry, because a condition that cannot be evaluated withholds the event (core.md section 6). A `where` that uses `has` or `default` is not reported. |
| `grant.requiresUncovered` | error | For every used contract, each `requires` entry MUST be covered: some capability with the required contract has grant requests listing all the required scopes. |
| `code.noGrant` | error | Every code module MUST have a grant request naming it. |
| `egress.ungranted` | error | A control prop the contract marks `remote` MAY be set to a literal absolute `http` or `https` address only when some capability whose contract has the `egress` trait has a grant request. A computed value, or a reference to content the host already holds, is not reported: the host settles it when it loads the content (core.md section 6.3). |
| `egress.originMismatch` | error | When a `remote` prop is a literal absolute http or https URL and every granted egress capability has a literal `origin`, the URL's origin MUST equal one of them. |
| `trigger.noBackground` | warning | An `every` trigger or a flow `after` timer SHOULD come with a grant request on a capability whose contract has the `background` trait; without one it runs only while a surface is active. |
| `duration.invalid` | error | `every`, `refresh.every`, flow `after` keys, grant `duration` and `rate.per` MUST be durations longer than zero. |
| `prop.unknown` | error | Node `props` MUST be declared by the contract or be a common prop: `variant`, `hidden`, `disabled`. |
| `prop.missing` | error | Every required prop MUST be set in `props` or bound in `bind`. |
| `bind.invalid` | error | `bind` MUST name a prop the contract marks `bindable`, or an output. |
| `slot.unknown` | error | `slots` MUST name slots the contract declares. |
| `slot.missing` | error | Every slot the contract marks `required` MUST be filled. |
| `node.children` | error | `children` MUST respect the contract: none for `none`, at most one for `one`. |
| `view.unknown` | error | `start` and every `navigate` target other than `back` MUST name a declared view. |

## 10. Flows, exports and surfaces

| Code | Severity | Rule |
| --- | --- | --- |
| `flow.unknown` | error | A `send` step MUST name a declared flow. |
| `flow.unknownState` | error | A flow's `initial` and every transition `to` MUST name a state of that flow. |
| `flow.unknownEvent` | error | A `send` step MUST name an event that some state of the flow handles. |
| `flow.keyMismatch` | error | A `send` step MUST carry `key` exactly when the flow is a collection flow. |
| `flow.invalidCollection` | error | `over.collection` MUST be a path to stored state that is a list wherever its type is statically known. |
| `flow.unreachable` | warning | Every state of a flow SHOULD be reachable from `initial`. |
| `export.unknown` | error | `exports` MUST name existing state entries, actions and views, events some `emit` step raises, and inputs pointing at declared state entries. |
| `export.notStored` | error | Every exported input MUST be a path into a stored state entry. |
| `surface.unknownName` | error | Agent `tools` lists and `describe` keys MUST name actions (an `exclude` list MAY name internal actions), `resources` lists MUST name state entries (an `exclude` list MAY name entries that are not exposed), and `events.include` MUST name emitted events or `flow:<name>` of a declared flow. |
| `voice.unknownSlot` | error | Every `{slot}` placeholder in a voice example MUST name an input field of the intent's action. |

## 11. Catalogs

| Code | Severity | Rule |
| --- | --- | --- |
| `scope.undeclared` | error | Every operation and event `scope` MUST be declared in the contract's `scopes`. |
| `contract.unknownReference` | error | `labelProp` MUST name a declared prop; `degradeTo` MUST name another control contract of the same catalog; `deprecated.replacement` MUST name another contract of the same kind in the same catalog. |
| `contract.invalidRequires` | error | A `requires` entry naming a contract of the same catalog MUST name a capability contract and only scopes it declares. |
| `contract.egressWithoutOrigin` | error | A capability contract with the `egress` trait MUST declare a config field named `origin`. *schema* |
| `contract.outputShadowsProp` | error | A control output MUST NOT share a name with a prop of the same control. |
| `contract.valueChangeMismatch` | warning | When a control has a bindable prop `value` and a `change` event, the event payload SHOULD have a field `value` of the same type. |

The type, value and name rules of sections 4 and 6 also apply to catalogs: type references resolve within the catalog's own `types`, and defaults conform to their field types.

## 12. Design systems

| Code | Severity | Rule |
| --- | --- | --- |
| `design.missingToken` | error | A design system MUST define the color tokens `surface`, `text`, `textMuted`, `outline`, `accent`, `onAccent`, `neutral`, `info`, `success`, `warning`, `danger` and `category1` to `category8`, and the space tokens `small`, `medium` and `large`. *schema* |
| `design.unknownModeToken` | error | A `modes` entry MUST override only tokens that the base `tokens` define, group by group. |
| `design.unknownContract` | error | When the catalog a `variants` key names can be resolved, the key MUST name a control contract of it. |
| `design.unknownVariantProp` | error | A variant preset MUST set only props the control contract declares; literal values MUST conform to the prop types (`value.typeMismatch`). |

## 13. Conformance fixtures

`conformance/0.1/semantic/` holds fixtures for these checks:

- `valid/` holds definitions that produce no diagnostic at all.
- `invalid/` holds definitions (`*.oad.json`), catalogs (`*.oadcatalog.json`) and design systems (`*.oaddesign.json`) that each validate against their schema and break exactly one rule. `invalid/manifest.json` lists `{ "file", "code", "pointer" }` for each; a conforming validator reports exactly one diagnostic for the file, with that code and pointer.
- `registry/` holds the catalogs, included definitions and design systems the fixtures resolve against.

Every code in this chapter has at least one invalid fixture, except `document.invalid`, `schema.invalid` and the rules marked *schema*, which no schema-valid file can break.
