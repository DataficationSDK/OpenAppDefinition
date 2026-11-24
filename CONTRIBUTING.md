# Contributing

## Layout

| Path | Holds |
| --- | --- |
| `spec/0.2/` | The specification: prose chapters and JSON Schemas under `schema/`. |
| `conformance/0.2/` | Language-neutral fixtures and test vectors any host can run. |
| `catalogs/` | Published catalogs, starting with the core catalog. |
| `examples/` | Example app definitions that pressure-test the spec. |
| `packages/` | The TypeScript reference implementation. |

## Code conventions

- Node 22.18 or later. Packages are ES modules written in TypeScript and run directly from source with Node's built-in type stripping. There is no build step during development.
- Because of that, use only erasable TypeScript syntax: no `enum`, no `namespace`, no constructor parameter properties. Import siblings with an explicit `.ts` extension and use `import type` for types.
- Each package exposes `src/index.ts` through `exports` in its `package.json`, and has scripts `test` (`node --test`, with the pattern `test/*.test.ts` where `test/` also holds scripts that are started by tests and are not tests themselves) and `typecheck` (`tsc --noEmit -p .`).
- Tests use `node:test` and `node:assert/strict`, live in `test/` beside `src/`, and are named `*.test.ts`.
- Keep runtime dependencies to a minimum. Add one only when writing it ourselves would be unreasonable.
- Errors that cross a package boundary carry a stable `code`. Codes for failures a running app can observe come from the spec's error list; library errors use their own documented codes.

## Writing conventions

- Spec text uses RFC 2119 key words and stands alone: it never refers to planning notes, internal milestones or private documents.
- Use plain punctuation. Do not use em dashes.
- Every example in the spec must validate against the schema.
