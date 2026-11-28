# OAD 0.2 conformance fixtures

Part of [Open App Definition](../../README.md) 0.2, a draft that may change before 1.0.

Files any implementation of OAD 0.2 can check itself against, in any language. Every file is JSON, and none depends on the reference implementation in `packages/`.

| Folder | Holds |
| --- | --- |
| `definitions/valid/`, `definitions/invalid/` | Definitions that pass and that fail the JSON Schema in [`spec/0.2/schema/`](../../spec/0.2/schema). |
| `catalogs/valid/`, `catalogs/invalid/` | The same for catalogs. |
| `definitions/registry/` | The catalogs, design systems and included definitions that the valid definitions use. |
| `semantic/valid/`, `semantic/invalid/`, `semantic/registry/` | The semantic checks of [`validation.md`](../../spec/0.2/validation.md): definitions that produce no diagnostic, documents that each break exactly one rule, and what they resolve against. Section 13 of that chapter says how a validator is held to them. |
| `expressions/` | Vectors for the expression language, one file per topic. Section 16 of [`expressions.md`](../../spec/0.2/expressions.md) gives their shapes. |
| `digest/` | Canonical JSON forms and the digests computed from them. |
| `patch/` | JSON Patch: patches applied to documents with the result or error expected, and pairs of documents to compute a patch between. |

Each `invalid/` folder has a `manifest.json` that lists every file with the JSON Pointer of the problem and a sentence that says what it violates; in `semantic/invalid/` each entry also has the diagnostic `code` a validator must report.

The reference implementation runs them in the tests of several packages (among them `schema`, `core`, `expr` and `cli`), so `npm test` at the root of the repository checks them.
