# @openappdefinition/schema

Part of the reference implementation of [Open App Definition](../../README.md) 0.2, a draft that may change before 1.0. The package is not published to a package registry yet: it runs from a clone of this repository with Node 24.3 or later.

Checks the structure of Open App Definition documents against the OAD 0.2 JSON Schemas.

OAD has five kinds of document: a definition (the app itself), a catalog (the contracts of the capabilities and controls an app may use, and the types they share), a design system, a history sidecar (the changes made to a definition) and a signature sidecar. Their schemas are kept in `spec/0.2/schema/` and this package imports them from there as JSON modules, so there is one copy and no file access at run time. It checks shape only: required members, types, patterns, the allowed shapes of steps and nodes. Whether names resolve, types agree, grants cover what is used and so on is the semantic validation of `@openappdefinition/core`, which calls this package first. The package depends only on `ajv` and imports nothing from Node, so it runs in a browser too.

```ts
import { locate, validateDocument } from '@openappdefinition/schema';

const counter = {
  oad: '0.2',
  id: 'com.example.counter',
  version: '1.0.0',
  meta: { name: 'Counter', description: 'Counts presses.' },
  state: { count: { type: 'number', initial: 0 } },
  actions: {
    press: { description: 'Add one.', steps: [{ set: 'state.count', to: '=state.count + 1' }] },
  },
};

validateDocument('definition', counter);
// { valid: true, issues: [] }

validateDocument('definition', { ...counter, actions: { press: { description: 'Add one.', steps: [{ set: 'state.count' }] } } }).issues;
// [ { pointer: '/actions/press/steps/0', message: "must have required property 'to'", keyword: 'required' } ]

validateDocument('definition', { ...counter, oad: '0.1' }).issues;
// [ { pointer: '/oad', keyword: 'const',
//     message: 'must be "0.2": this implementation reads OAD 0.2 documents only, and this document is marked "0.1"' } ]

locate('definition', counter);
// [ { pointer: '/state/count/initial', kind: 'dynamic', value: 0 },
//   { pointer: '/actions/press/steps/0/set', kind: 'path', value: 'state.count' },
//   { pointer: '/actions/press/steps/0/to', kind: 'dynamic', value: '=state.count + 1' } ]
```

## Interface

**Checking a document**

- `validateDocument(kind: DocumentKind, doc: unknown): { valid: boolean; issues: SchemaIssue[] }`. Checks `doc` against the schema of `kind`. `valid` is true exactly when `issues` is empty.
- `SchemaIssue` is `{ pointer, message, keyword }`: the JSON Pointer (RFC 6901) of the offending value in the document, a sentence that says what is wrong, and the JSON Schema keyword that failed (`required`, `const`, `pattern`, `oneOf` and so on).
- `DocumentKind` is `'definition' | 'catalog' | 'design' | 'history' | 'signature'`.

**Finding expressions**

- `locate(kind: DocumentKind, doc: unknown): Located[]`. Walks the document alongside its schema and returns every value the schema marks (with its `x-oad-kind` annotation) as an expression, a path or a dynamic value. A `Located` is `{ pointer, kind: 'expression' | 'path' | 'dynamic', value }`. Expressions and paths are reported only when they are strings; a dynamic value (a JSON value whose strings that start with `=` are expressions) is reported whatever its type, so the caller walks it.

**The schemas and their version**

- `schemas: Record<DocumentKind | 'common', object>`: the six schema documents, the five kinds plus `common`, which the others reference. Each has the `$id` `https://openappdefinition.org/schema/0.2/<kind>.schema.json`.
- `specVersion`: `'0.2'`, the one version this package reads.
- `versionMarkers: Record<DocumentKind, string>`: the top-level member that holds each kind's version (`oad`, `oadCatalog`, `oadDesign`, `oadHistory`, `oadSignature`).

## Behaviour

- **One version.** Every kind accepts exactly `"0.2"` in its version marker. A document whose marker is present but is something else is not checked further: its only issue is the marker, with a message that names the version this package reads and the one the document carries. A document without a marker is checked in full and reports the missing marker among its issues.
- **Every issue, once.** All errors are collected, not only the first. Where a value may take one of several shapes (`oneOf`), the issues reported are those of the shape it was evidently meant to have, chosen from its JSON type, a required key that tells the shapes apart (`set` or `call` for a step, for example) and `const` or `enum` members it carries; when nothing decides, the shape with the fewest errors. When no shape has the value's JSON type, the one issue says which types are allowed. Failures of the other shapes are not listed. Issues are de-duplicated (same pointer and message), and where a string fails both a general and a narrower pattern only the narrower is kept.
- **Order.** Issues are sorted by pointer, so the result for a given document is the same on every run.
- **Messages** are rewritten from the validator's into short sentences that name the member concerned (`unknown property 'extra'`, `must have required property 'oad'`).
- **Patterns are safe.** The tests run every pattern in the schemas against adversarial input under a time bound, so no document makes a pattern backtrack for long.
- `locate` follows `$ref`, `allOf`, `oneOf`, `anyOf`, `if`/`then`/`else`, `dependentSchemas`, `properties`, `patternProperties`, `additionalProperties` and `items`, and stops 256 levels deep. It is meant for valid documents; on an invalid one it reports what it can reach.

## Running the tests

From `packages/schema`:

```sh
npm test
npm run typecheck
```

The tests check that the schemas are the files in `spec/0.2/schema/`, run the conformance fixtures and the JSON examples of the specification, and check that nothing under `src` needs Node.
