# @openappdefinition/core

Part of the reference implementation of [Open App Definition](../../README.md) 0.2, a draft that may change before 1.0. The package is not published to a package registry yet: it runs from a clone of this repository with Node 24.3 or later.

Everything that can be known about an Open App Definition without running it: linking, the semantic checks, static types, value validation, digests, patches and history.

An OAD definition is a JSON document that describes an app. It uses catalogs (documents that declare the contracts of capabilities and controls), may include other definitions as parts, and names a design system. This package resolves those references against a registry (linking), then checks the definition against every rule of `spec/0.2/validation.md`, reporting each problem as a diagnostic with a stable code and a JSON Pointer. It also gives the definition's types as JSON Schema and as the static types of the expression language, validates values against them, computes canonical digests, and applies, inverts and records the patches that change a definition. It depends on `@openappdefinition/schema` for structure and `@openappdefinition/expr` for expressions. The main entry imports nothing from Node and runs in browsers; `@openappdefinition/core/node` adds loading registries from folders. The runtime, the inspector, the CLI and the hosts are all built on it.

```ts
import { CORE_CATALOG_DIRECTORY, check, digest, loadRegistryFromDirectory } from '@openappdefinition/core/node';

const registry = await loadRegistryFromDirectory(CORE_CATALOG_DIRECTORY);
// holds org.openappdefinition.core@0.2.0 and org.openappdefinition.design.default@0.2.0

const counter = {
  oad: '0.2',
  id: 'com.example.counter',
  version: '1.0.0',
  meta: { name: 'Counter', description: 'Counts presses.' },
  types: { Press: { type: 'object', properties: { at: { type: 'string', format: 'date-time' } }, required: ['at'], additionalProperties: false } },
  state: {
    count: { type: 'number', initial: 0 },
    presses: { type: 'Press[]', initial: [] },
  },
  actions: {
    press: { description: 'Add one.', steps: [{ set: 'state.count', to: '=state.count + 1' }, { append: 'state.presses', value: { at: '=env.now' } }] },
  },
};

const { ok, diagnostics, linked } = check(counter, registry);   // true, [], a Linked

const broken: any = structuredClone(counter);
broken.actions.press.steps[0] = { set: 'state.cuont', to: '=state.count + "1"' };
broken.state.count.initial = 'zero';
check(broken, registry).diagnostics;
// [ { code: 'write.invalidTarget', severity: 'error', pointer: '/actions/press/steps/0/set',
//     message: 'state.cuont is not a state entry' },
//   { code: 'expression.typeMismatch', severity: 'error', pointer: '/actions/press/steps/0/to',
//     message: "'+' cannot combine a number and a string; convert with string() or use a template" },
//   { code: 'value.typeMismatch', severity: 'error', pointer: '/state/count/initial',
//     message: 'initial value of count: expected a number, found string' } ]

await digest(counter);   // 'sha256-f_3GG-uA2QU2OwD-bsTYJWqRGKcQTepazmMrLpGovBw'
```

Patches and history:

```ts
import { appendHistory, applyPatch, createHistory, diff, invertPatch, replayHistory, undoLast } from '@openappdefinition/core';

const next: any = structuredClone(counter);
next.version = '1.1.0';
next.state.count.initial = 10;

const ops = diff(counter, next);
// [ { op: 'replace', path: '/state/count/initial', value: 10 },
//   { op: 'replace', path: '/version', value: '1.1.0' } ]
applyPatch(counter, ops);       // deep-equal to next
invertPatch(counter, ops);
// [ { op: 'replace', path: '/version', value: '1.0.0' },
//   { op: 'replace', path: '/state/count/initial', value: 0 } ]

let history = createHistory(counter.id);
history = await appendHistory(history, {}, counter, { by: { kind: 'person', id: 'ann' }, intent: 'Create the counter.' });
history = await appendHistory(history, counter, next, {
  by: { kind: 'agent', id: 'helper' }, intent: 'Start at ten.', approvedBy: { kind: 'person', id: 'ann' },
});
await replayHistory(history);          // { ok: true, document: (deep-equal to next), errors: [] }
await undoLast(history, next);         // { history: (one entry), document: (deep-equal to counter), inverse: [...] }
await undoLast(history, counter);      // throws HistoryError: history.digestMismatch
```

## Interface

The main entry is `@openappdefinition/core`. `@openappdefinition/core/node` exports everything the main entry does, plus the filesystem helpers.

### Checking documents

- `check(doc: unknown, registry: Registry): { ok, diagnostics, linked? }` checks a definition: the document's shape and version, its schema, linking, then every semantic rule. `ok` is true when no diagnostic is an error (warnings do not fail a definition). `linked` is present when linking produced a result. `CheckResult` is `{ ok, diagnostics }`.
- `checkCatalog(doc, registry?): CheckResult` checks a catalog. The catalogs it uses are resolved in the registry (a use of its own id, in a range its version satisfies, resolves to itself) and references through them are checked. Without a registry the check runs as with an empty one, so a catalog that uses itself is still reported as a cycle; a catalog it uses is then not reported as not found, since nothing was searched, and references through it are not checked.
- `checkDesign(doc, registry?): CheckResult` checks a design system: its schema, the required tokens (`REQUIRED_COLOR_TOKENS`, `REQUIRED_SPACE_TOKENS`) and, with a registry, that variant presets name control contracts and set only props those contracts declare.
- `Diagnostic` is `{ code, severity, pointer, message }`, with `Severity` either `'error'` or `'warning'`. `DIAGNOSTIC_CODES` maps each of the 103 codes to its `CodeInfo`: `{ severity, applies: 'definition' | 'catalog' | 'design' | 'any', rule, schemaEnforced? }`, where `rule` states the rule in one sentence and `schemaEnforced` marks rules the JSON Schema already enforces. `sortDiagnostics(list)` orders diagnostics by pointer, then code.
- `MAX_DOCUMENT_DEPTH` (256): a document nested deeper is refused as `document.invalid` before any other check.
- `staticValue(value): { value } | undefined` gives the literal value of a dynamic value (a JSON value whose strings that start with `=` are expressions), with `==` escapes removed, or `undefined` when it holds an expression.
- `writeTargetType(linked, path, place?, types?): TargetType | undefined` follows a write target (`state.<entry>`, `view.<entry>` of the view in `place`, or `item` of the collection flow in `place`) through declared types. `TargetType` gives the parsed segments, the declared and static types of the root and of the whole path, and `notListAt`, the first selector applied to something known not to be a list. `TargetPlace` is `{ view?, flow? }`.

### Registries and linking

- `Registry` is the interface linking reads: `catalog(id, range)`, `definition(id, range)` and `design(id, range)`, each giving the highest version of that id in the semver range, or `undefined`. A host fills one however it likes.
- `MemoryRegistry` holds documents in memory. `add(doc)` keys a catalog, definition or design system by `id` and `version`, replaces an earlier document with the same pair and throws `TypeError` for anything without a string `id` and a semantic `version`; `tryAdd(doc)` returns false instead. `versions(kind, id)` and `documents(kind?)` list what it holds. `documentKind(doc)` says whether a document is a `'catalog'`, `'definition'` or `'design'` (`RegistryDocumentKind`) from its version marker.
- `link(definition, registry): { linked?, diagnostics }` resolves the catalogs a definition uses by alias, the catalogs those catalogs use, the definitions it includes as parts (recursively) and its design system. A definition or design system is looked up first among the carried copies of the file the referring document came in, then in the registry (see "Carried copies" below). It checks pinned digests, rejects include cycles and nesting more than `MAX_PART_DEPTH` (8) levels of parts. Unresolved references are reported as diagnostics and left out. `linked` is absent only when the definition is not an object.
- `Linked` is `{ definition, catalogs, catalogLinks, parts, design?, carried?, designCarried? }`: the catalogs by alias, what each reached catalog's own uses resolved to (`CatalogLink`, `{ catalogs, missing }`), and the linked parts by name. `carried` is `true` on a part whose definition is a carried copy of the file, and `designCarried` is `true` when the design system is one.
- `verifyDerivedFrom(definition, registry): { status: DerivedFromStatus, actual? }` checks the digest a definition's `meta.derivedFrom` names: `none` (no digest to check), `verified`, `mismatch` (a host fails the load) or `unverified` (the registry does not hold the original).
- Lookups over a linked definition, each giving `undefined` when nothing matches: `contract(linked, 'alias:name')` and `controlContract(...)` (a `ContractMatch`: `{ contract, catalog, alias, name }`); `capabilityContract(linked, capabilityAlias)`; `operation(linked, 'capability.operation')` (`OperationMatch`, adding `capability`, `operationName`, `operation`); `capabilityEvent(linked, 'capability.event')` (`CapabilityEventMatch`); `scopeDeclaration(linked, capability, scope)`; `catalogType(linked, 'alias:TypeName')` (`CatalogTypeMatch`: `{ schema, catalog, alias, name }`); `capabilities(linked)`, every declared capability (`Capability`: `{ alias, use, contract?, catalog?, contractName? }`).
- For catalogs: `resolveCatalogUses(catalog, registry, links, self?)` resolves a catalog's uses into `links`, transitively and ending on cycles; `catalogContract(links, catalog, ref)` gives a `CatalogContractMatch` (`{ catalog, name, contract }`), `'unresolved'` when the alias's catalog did not resolve, or `undefined`; `catalogContext(linked, catalog)` gives the type context of a reached catalog.
- `givenByUse(contract, { scopes, operations? }): boolean` is true exactly when the request names at least one scope and the contract declares every one of them with `consent: "use"`, so a host that trusts the contract's catalog to make that promise may issue the grant without asking anyone. It is false for every request on a contract with the `background` or `egress` trait, whatever the contract's scopes say, since what those traits permit follows from holding a grant. The mark counts only from the core catalog and from catalogs a host was told to trust: a host treats a request under any other catalog as asked, whatever this function answers.
- `splitContractRef('alias:name')` and `splitMemberRef('alias.member')` split references, or give `undefined`.

### Types and values

- Type references are a shorthand string (`number`, `date`, `Press[]?`, `finance:Transaction`) or a JSON Schema object. `PRIMITIVES` lists the primitive names (`PrimitiveName`), `ALLOWED_FORMATS` the `format` values (`date`, `date-time`, `duration`, `uri`). `parseTypeRef(ref): ParsedShorthand | undefined` splits a shorthand into `{ base, alias?, list, nullable }`.
- A `TypeContext` is where type names resolve: `definitionTypeContext(linkedOrDefinition)` for a definition and its catalogs, `catalogTypeContext(catalog, link?, usesOf?)` for a catalog. `resolveTypeRef(source, ref): Resolution` gives `{ type?, error?, unavailable? }`, where `ResolvedType` is `any`, a primitive, a list, a nullable type or a schema in its context, and `unavailable` means the reference goes through a catalog that did not resolve (its type is then `any` and nothing is reported).
- `validateValue(linkedOrContext, typeRef, value, options?): ValueIssue[]` checks a JSON value against a type and gives no issues when it conforms. `validateValueIn(context, ...)`, `validateResolved(resolvedType, value, options?)` and `validatePartial(resolvedType, object, options?)` (each member named is checked, none is required, as a `patch` step's `with` is) do the same from other starting points. A `ValueIssue` is `{ pointer, message, reason? }`; `reason` is `cycle`, `incomplete` or `patterns` when the value could not be checked rather than found wrong, and such a value is still reported as not conforming. They never throw.
- `PatternBudget` is the work value validation may spend matching `pattern` keywords, shared by every check given the same budget (`ValidateOptions.patterns`). `new PatternBudget(units?)` defaults to `PatternBudget.DEFAULT` (150,000,000 units, at most about 3.5 seconds of matching where it was measured); `test(pattern, input)` gives true, false or `null` once the budget is spent. `MAX_VALUE_SIZE` (20,000,000) is the most values one validation looks at.
- `toJsonSchema(linkedOrContext, typeRef)` gives a self-contained JSON Schema 2020-12 with named types under `$defs`; `fieldMapToJsonSchema(linkedOrContext, fields)` gives the object schema of a field map such as an action's input. Unresolved references become `{}`; neither throws. `isRequiredField(field)` is true unless the field says `required: false` or has a default.
- Following types: `isListType(type)` (true, false or `undefined` when it cannot be told), `typeAtPath(type, segments)`, `elementTypeOf(type)`.
- Static types (the types of the expression language): `staticTypes(context): StaticTypes`, with `fromRef(ref, ctx?)` and `fieldMap(fields, ctx?)`, gives them for type references, resolving each name where it was written. `TypeComparer` compares a value's type with a declared type: `compare(value, declared)` gives a `Compatibility`, `'compatible'`, `'incompatible'` or `'incomplete'` when it reached its limit (`MAX_COMPARE_DEPTH` 1000 levels, `MAX_COMPARE_PAIRS` 1,000,000 pairs per comparison, `MAX_COMPARER_PAIRS` 10,000,000 per comparer), and keeps certain results across comparisons. `unionMany(types)` is the union of any number of types. `ENV_TYPE`, `USER_TYPE`, `ERROR_TYPE` and `FLOW_EVENT_TYPE` are the static types of `env`, `user`, `error` and a flow's `event`.

### Expression sites

- `expressionSites(linked): ExpressionSite[]` lists every expression, dynamic value and path in a definition, as `{ pointer, kind, value, position, roots, locals, bindings, scope, effects, questions, pathKind? }`: the `SitePosition` (one of the positions of "Expression scope" in validation.md, such as `allow`, `derive` or `step`), the root names present there, the local names in scope with where each was bound (`LocalBinding`, `BindingKind`), and whether `random()`/`uuid()` and `can()`/`canSend()` may be called. Never throws.
- `walkDefinition(linked, visitor: SiteVisitor)` walks the same positions, calling `site`, `step`, `node` and `local` on the visitor with a `SiteContext` that also says what `item` stands for (`ElementSource`).
- `ROOT_NAMES` lists every root an expression can read; `BASE_ROOTS` (`env`, `state`, `sources`, `capabilities`, `flows`, `parts`, `grants`, `user`) those present wherever `state` is.

### Digests

- `canonicalize(value): string` writes a JSON value in RFC 8785 canonical form. It throws `CanonicalizationError` for anything outside the JSON data model: `undefined`, functions, non-finite numbers, lone surrogates, cycles, array holes, accessors, objects that are not plain, nesting deeper than `MAX_CANONICAL_DEPTH` (1000).
- `digest(value): Promise<string>` is `sha256-` and the unpadded base64url SHA-256 of the canonical form; `digestSync(value)` gives the same synchronously. `verifyDigest(value, expected)` never rejects.
- For resources that are not JSON (a code module, a control's implementation): `digestBytes(resource)`, `digestBytesSync(resource)` and `verifyDigestBytes(resource, expected)`, over raw bytes or text as UTF-8 (`ResourceBytes`, with `resourceBytes` doing the conversion; text with a lone surrogate is refused rather than encoded). `sha256(bytes)`, `sha256Base64url(bytes)` and `base64url(bytes)` are the primitives.

- The digest of a definition leaves out the `data` member of each entry of its `assets` and its top-level `included` (core.md section 16). `digest`, `digestSync` and `verifyDigest` do so for any value `isDefinitionDocument` takes for a definition (an object with an `oad` member and no other document kind's marker); `definitionDigest` and `definitionDigestSync` do so for any value. `canonicalizeDefinition` and `canonicalizeForDigest` give the text those digests are taken of. Pins of parts and of `meta.derivedFrom`, and the digests of a history, are taken this way.

### Assets

The pictures a definition carries in `assets` (core.md section 12.5). Everything here runs in a page as well as in Node.

- `readPictureHeader(bytes): PictureHeader | undefined` reads `{ type, width, height }` from the header of a PNG, JPEG, WebP (lossy, lossless or extended) or GIF picture without decoding it. It reads only within the bytes, never throws, and takes time linear in their length.
- `checkAssetData(entry)` checks the `data` of one entry: canonical base64, its digest, its type, at most `ASSET_MAX_SIDE` pixels on a side, and `width` and `height`. It gives `{ ok: true, asset: { bytes, picture } }`, `{ ok: false, problem: { code, member, message } }`, or undefined for an entry without `data`.
- `makeAssetEntry(bytes, { withData? })` makes an entry, or refuses with `asset.unrecognized`, `asset.tooLarge` or `asset.dataBeyondFloor`.
- `splitAssets(definition)` gives `{ definition, bytes, problems }`: the definition without any `data`, the good bytes by digest, and what was wrong with the rest. `joinAssets(definition, source)` puts `data` back from an `AssetSource` (`{ get(digest) }`, synchronous or not) or a map from digest to bytes, using only bytes whose digest matches, and names the entries it could not fill. `withoutAssetData(definition)` only takes the `data` out.
- `parseAssetRef(value)` gives the name in `asset:<name>`, and is the one grammar of the reference; `isAssetName` and `looksLikeAssetRef` go with it.
- `beyondFloor(definition)` lists the sizes beyond what every host accepts (core.md section 18.1), each with its diagnostic code, pointer, size and floor; `definitionSize` measures a definition as those sizes do. `encodeBase64` and `decodeBase64` write and read the one base64 form `data` takes. The numbers are exported: `ASSET_MAX_SIDE`, `ASSET_NAME_MAX_CHARS`, `ASSET_CREDIT_MAX_CHARS`, `FLOOR_DEFINITION_BYTES`, `FLOOR_ASSET_COUNT`, `FLOOR_ASSET_DATA_CHARS`, `FLOOR_ASSETS_DATA_CHARS` and `FLOOR_ASSET_BYTES`.
- No message any of these gives quotes a value of the document.

### Carried copies

A definition may carry whole copies of the definitions and design systems it refers to in its top-level `included`, so that one file opens alone (core.md section 4). `link` and `check` read them as the specification says; these functions are for the tools that write, measure and show the carried form. All of them are pure, run in a page as well as in Node, and never throw for any document or registry.

- `withIncluded(definition, registry, options?): CarryResult` writes the carried form: the definition with `included` set to exactly what its references reach, every definition once by `id` and `version` and every design system that resolves, the format's own documents (an `id` that begins with `org.openappdefinition.`, such as the default design system) left out, definitions first and each kind by `id` and then by version, each copy fresh and without `included`. References are looked up as a host looks them up, first among the copies the definition already carries, so the carried form writes itself again with a registry that holds only the core catalog, and writing twice gives the same bytes. Every other member is kept as it was, in its order, so the digest does not change; `included` is the last member, and absent when nothing is reached. It gives `{ ok: true, definition, carried, size, missingPictures }` (`carried` lists each copy's kind, `id`, `version` and digest), or `{ ok: false, problems }` with nothing written when a reference of `uses.definitions` does not resolve (`carry.notFound`, naming the document and the pointer of the reference), a pin does not hold (`carry.digestMismatch`), two different documents claim one kind, `id` and `version` (`carry.conflict`, whose `conflict` gives each one's digest and the reference it was reached through; equal digests are one document), or the copies would be beyond a size in force (`carry.beyondLimit`, with `size` and `limit`, and `measure` naming the size as the member of `IncludedSize` that counts it: `definitions`, more than `maxIncluded`, said as "more than" because the count stops there; `designs`, more than `maxIncluded` plus one; `bytes`, more than `maxDefinitionBytes`; `assets`, `largestAssetData` or `assetData`, beyond what every host accepts. A caller tells the sizes apart by `measure`, never by the words of the message). `options` are what the caller has: `pictures`, a map from digest to bytes that fills the `data` of the copies' assets (a caller whose bytes come from an asynchronous source writes once, gathers the digests `missingPictures` names, and writes again); `maxIncluded`, the most definitions one app may include in all (`DEFAULT_MAX_INCLUDED`, 16; at most `MAX_INCLUDED_CEILING`, 1024); and `maxDefinitionBytes`, the most bytes of the copies together (`FLOOR_INCLUDED_BYTES` by default). A host passes its registry and the picture bytes it holds; a page passes a `MemoryRegistry` of the definitions it was given and the bytes it took apart; the command line passes the registry it read from the app's folder.
- `withoutIncluded(definition)` gives the definition without `included`, every other member as it was.
- `includedSize(definition): IncludedSize` counts the copies as every tool reports them: `definitions`, `designs`, `bytes` (each copy as compact JSON without the `data` of its assets, summed), `assets`, `assetData` and `largestAssetData` (characters). `definitionSize` leaves `included` out, so the two add up to the whole file. `includedBeyondFloor(definition)` lists the sizes beyond what every host accepts, as `beyondFloor` does, with the numbers `FLOOR_INCLUDED_DEFINITIONS` (16), `FLOOR_INCLUDED_DESIGNS` (17), `FLOOR_INCLUDED_BYTES`, `FLOOR_INCLUDED_ASSET_COUNT` (64), `FLOOR_INCLUDED_ASSET_DATA_CHARS` and `FLOOR_INCLUDED_ASSETS_DATA_CHARS`.
- `carriedCopies(definition): CarriedCopies` indexes a file's own copies as they are at the call (`copies`, and `definition(id, range)` and `design(id, range)` giving the highest fitting `CarriedCopy`); `findDefinition(scope, registry, id, range, cache?)` and `findDesign(scope, registry, id, range)` look a reference up as linking does and say whether it was carried and which copies the found document's own references are looked up in (`Found`). A `ScopeCache` reads the `included` of each document once within one piece of work. `copyKind(entry)` says whether an entry is a `'definition'` or a `'design'`. A copy whose `id` begins with `org.openappdefinition.` (`FORMAT_ID_PREFIX`; `isFormatId(id)` tells) is never looked up: a reference to the format's own documents goes where the host looks otherwise, and the checks refuse such a copy (`included.reserved`).
- A carried copy serves only the file that carries it: never add one to a registry, where it would answer the references of other apps.

### Patches and history

- `PatchOperation` is an RFC 6902 operation (`add`, `remove`, `replace`, `move`, `copy`, `test`). `applyPatch(doc, ops)` returns a new document and changes neither input, sharing unchanged parts; it throws `PatchError` with `code` (`patch.invalidOperation`, `patch.pathNotFound`, `patch.testFailed` or `patch.invalidTarget`) and `index`, the failing operation. `diff(a, b)` gives a patch that turns `a` into `b`; `invertPatch(doc, ops)` gives the patch that undoes `ops`. `deepEqualJson(a, b)` compares JSON values.
- A `History` (`{ oadHistory: '0.2', id, base?, entries }`) is the sidecar that records how a definition came to be. Each `HistoryEntry` holds the `version`, the time (`at`), the author (`by`, a `HistoryAuthor`: a person or an agent), who agreed to it (`approvedBy`, a `HistoryApprover`, always a person), the `intent`, the `patch` and the `digest` of the document after it.
- `createHistory(id, base?)` starts one. `appendHistory(history, before, after, { by, intent, at?, version?, approvedBy? })` returns a new history with one more entry; `before` must be the document the history ends at (the empty object for a new history without a base). `replayHistory(history, base?)` rebuilds the document and checks every digest, giving a `ReplayResult` (`{ ok, document?, errors }`, each error with its entry index); it never throws. `undoLast(history, current, base?)` gives `{ history, document, inverse }`. Both `appendHistory` and `undoLast` throw `HistoryError`, whose `code` is one of `history.invalid`, `history.empty`, `history.baseMissing`, `history.baseMismatch`, `history.headMismatch`, `history.patchFailed` and `history.digestMismatch`, and whose `index` is the entry concerned.
- `historySidecarName('x.oad.json')` is `x.oad.history.json`; `signatureSidecarName('a.oadcatalog.json')` is `a.oadcatalog.sig.json`.

### Versions, pointers and formats

- `parseVersion(text): SemVer | undefined` (strict semver 2.0.0: `{ major, minor, patch, prerelease, build, raw }`), `compareVersions(a, b)` (-1, 0 or 1; build metadata ignored; throws `TypeError` for an invalid version), `isValidRange(range)`, `satisfies(version, range)` (never throws) and `maxSatisfying(versions, range)`. Ranges accept exact versions, comparators, caret and tilde ranges, `x` and `*` wildcards, hyphen ranges and `||`, read as node-semver reads them.
- JSON Pointers: `escapePointerToken`, `unescapePointerToken`, `formatPointer(tokens)`, `joinPointer(base, ...tokens)`, `parsePointer(pointer)` (`undefined` for text that is not a pointer) and `pointerWithin(pointer, root)`.
- Formats: `isDate`, `isDateTime`, `isDuration`, `isUri`, `parseDuration(text): DurationParts | undefined` (`{ negative, years, months, weeks, days, hours, minutes, seconds }`) and `originOf(url)`, the lowercased `scheme://host[:port]` of an http or https URL.

### The document model

TypeScript types for every member of the three document kinds, for code that reads them: `Definition` and what it holds (`DefinitionMeta`, `Uses`, `DefinitionUse`, `VersionedReference`, `DerivedFrom`, `Role`, `TypeSchema`, `TypeRef`, `Field`, `FieldMap`, `CapabilityUse`, `Grant`, `CapabilityGrant`, `CodeGrant`, `Rate`, `StateEntry`, `StoredState`, `DerivedState`, `SourcedState`, `StateCommon`, `StateSource`, `Refresh`, `Action`, `ActionRequirement`, `Step` and the step types `SetStep`, `AppendStep`, `RemoveStep`, `PatchStep`, `LetStep`, `RefreshStep`, `CallStep`, `RunStep`, `CodeStep`, `SendStep`, `EmitStep`, `IfStep`, `EachStep`, `ReturnStep`, `FailStep` and `NavigateStep`, `Rule`, `Trigger` and the trigger types `BecomesTrigger`, `ChangesTrigger`, `EventTrigger`, `EveryTrigger` and `LifecycleTrigger`, `Flow`, `FlowOver`, `FlowState`, `Transition`, `CodeModule`, `InlineCodeModule`, `ExternalCodeModule`, `CodeModuleCommon`, `CodeLimits`, `Part`, `GrantAttenuation`, `Exports`, `Surfaces`, `AgentSurface`, `IncludeOrExclude`, `VisualSurface`, `View`, `ViewNode`, `ControlNode`, `PartNode`, `NodeEach`, `Handler`, `ViewStateEntry`, `NavigationEntry` (a `NavigationSection` or a `NavigationGroup`), `VoiceSurface`, `VoiceIntent`); `Catalog` and its members (`CatalogMeta`, `Contract`, `ContractCommon`, `ControlContract`, `CapabilityContract`, `ControlInterface`, `CapabilityInterface`, `PropField`, `ControlEvent`, `Slot`, `Operation`, `Paging`, `CapabilityEvent`, `ScopeDeclaration`, `Trait`, `Deprecation`, `Implementation`, `Requirement`, `Distribution`, `ConformanceResult`, `SurfaceSupport`, `Accessibility`); `Design` (`Tokens`, `TypeStyle`); `Signature` (`SignatureEntry`); and the scalars `Json`, `DynamicValue`, `Expression`, `Path`, `IsoDuration`, `JsonTypeName`.

Guards and classifiers that read untyped JSON safely: `stepKind(step)` (one of `STEP_KINDS`, a `StepKind`), `triggerKind(trigger)` (`TriggerKind`), `stateKind(entry)` (`StateKind`: `stored`, `derived` or `sourced`), and the predicates `isSetStep`, `isAppendStep`, `isRemoveStep`, `isPatchStep`, `isLetStep`, `isRefreshStep`, `isCallStep`, `isRunStep`, `isCodeStep`, `isSendStep`, `isEmitStep`, `isIfStep`, `isEachStep`, `isReturnStep`, `isFailStep`, `isNavigateStep`, `isBecomesTrigger`, `isChangesTrigger`, `isEventTrigger`, `isEveryTrigger`, `isLifecycleTrigger`, `isStoredState`, `isDerivedState`, `isSourcedState`, `isControlNode`, `isPartNode`, `isNavigationGroup`, `isCapabilityGrant`, `isCodeGrant`, `isInlineCodeModule`, `isExternalCodeModule`, `isControlContract`, `isCapabilityContract`, `isDefinition`, `isCatalog` and `isDesign`. These look at the keys that identify each form; they do not validate. `declaredSections(navigation)` lists every section and repeated section a `navigation` list declares, inside groups too, in order, each as `{ section, pointer, group }` with its JSON Pointer and that of its group (or `null`).

### Node only (`@openappdefinition/core/node`)

- `loadRegistryFromDirectory(dir, options?): Promise<MemoryRegistry>` loads every `*.oad.json`, `*.oadcatalog.json` and `*.oaddesign.json` below `dir`, recursively, in path order, so a later file with the same id and version replaces an earlier one. It skips `node_modules`, folders whose name starts with a dot, and files larger than `MAX_REGISTRY_FILE_BYTES` (16 MiB). It rejects only when `dir` itself cannot be read. `LoadOptions.onError(file, error)` hears about each file that could not be read, parsed or added; without it they are skipped silently.
- `loadRegistryFromDirectories(dirs, options?)` loads several folders into one registry, later folders replacing earlier ones; a folder that cannot be read is reported through `onError` and skipped.
- `CORE_CATALOG_DIRECTORY` is the folder holding the core catalog and the default design system that ship with this implementation.

## Behaviour

- **Never throws.** `check`, `checkCatalog`, `checkDesign`, `link`, `expressionSites`, `writeTargetType`, the value validators and the JSON Schema builders report problems and do not throw, whatever the input: a value that is not JSON data, prototype-named keys, huge strings, hostile registries.
- **Every problem, in a stable order.** All diagnostics are collected, exact duplicates are dropped, and the list is sorted by pointer, then code, so the same document gives the same list every time. A pointer names the offending value; a missing member is reported at the object that lacks it.
- **What a check covers.** A document that is not JSON data or is nested more than 256 levels is reported once as `document.invalid`; one whose version marker is not `0.2` is reported once as `document.version` and not checked further (for `0.1` the message says to run `oad upgrade`). Otherwise schema problems are reported as `schema.invalid` with the schema package's pointers and messages, and the semantic checks still run on an object that fails the schema, so some problems can be reported twice in different words. Included definitions are checked too, and their errors are summed up in one `part.invalid` at the alias that leads to them (`/uses/definitions/<alias>`), naming each code and pointer; a carried copy is checked with the copies of the file that carries it, and a definition the registry gives as a file of its own. The catalogs and the design system a definition links to are not checked by `check`; use `checkCatalog` and `checkDesign` for them.
- **What a registry holds is trusted.** `MemoryRegistry.add` checks only that a document has a marker, an id and a semantic version. Linking takes the highest version in range, and only a pinned digest proves which document was meant.
- **Bounded work.** Checking time grows in proportion to the document (the tests check this up to about a megabyte). Patterns in types share one `PatternBudget` per check, so a hostile document can neither hang a check nor pass one: a value whose patterns could not be checked is reported as not conforming. Type comparisons stop at their limits and answer `incomplete`.
- **Patches treat documents as immutable values.** Keys such as `__proto__` and `constructor` are ordinary data everywhere: canonical form, digests, patches and histories. The patch functions are iterative, so a deeply nested document cannot overflow the stack.

## Decisions where the specification is silent

- **Schema-invalid documents** are still checked semantically, as the specification allows.
- **Version ranges** follow the node-semver reading of each form.
- **`diff`** compares object members key by key, keeps the common prefix and suffix of arrays and compares the elements between them pairwise, replaces an array wholesale when that is shorter, and replaces a value that differs more than 64 levels down at that depth. It emits object members in code point order of their keys, so a document rebuilt by `applyPatch` or `replayHistory` is deep-equal to the original but may order its members differently; digests are unaffected, since they are taken over the canonical form.
- **A history entry's version** is `meta.version` when given, otherwise the `version` of `after`. Its time is `meta.at` when given, otherwise the current time in UTC.

## Running the tests

From `packages/core`:

```sh
npm test
npm run typecheck
```

The tests include the semantic conformance fixtures under `conformance/0.2/` and check that `spec/0.2/validation.md` lists exactly the codes of `DIAGNOSTIC_CODES`, with the same severities.
