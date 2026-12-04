# @openappdefinition/expr

Part of the reference implementation of [Open App Definition](../../README.md) 0.2, a draft that may change before 1.0. The package is not published to a package registry yet: it runs from a clone of this repository with Node 24.3 or later.

The OAD expression language: parsing, evaluation under a cost budget, the standard functions, paths, the pattern dialect, and the static analysis a validator needs (what an expression reads, and its static type).

An OAD definition computes with expressions: in fields that are always expressions (`when`, `derive`, `allow` and others), in dynamic values (JSON values whose strings that start with `=` are expressions) and in paths (writable locations such as `state.form.amount`). The language is a subset of the Common Expression Language (CEL) plus template strings, defined in `spec/0.2/expressions.md`. It has no side effects and always terminates: every evaluation has a budget of cost units. This package has no dependencies and imports nothing from Node. `@openappdefinition/core` uses it to check definitions, `@openappdefinition/grants` to evaluate grant conditions, `@openappdefinition/runtime` to run apps and `@openappdefinition/inspect` to describe them.

```ts
import { checkExpression, compileValue, evaluate, evaluateValue, mapOf, NUMBER, STRING, parse, references } from '@openappdefinition/expr';

const state = { goal: 500, saved: 120, items: [{ id: 'a', done: false }, { id: 'b', done: true }] };

evaluate('state.goal - state.saved', { state });                              // 380
evaluate('`${state.items.filter(i, !i.done).size()} left`', { state });       // '1 left'
evaluate('state.goal / 0', { state });                                        // throws ExprEvalError, subcode 'divideByZero'

references(parse('state.items.filter(i, i.done).size() > input.min'));       // [ [ 'state', 'items' ], [ 'input', 'min' ] ]

const value = compileValue({ left: '=state.goal - state.saved', note: 'Deposit', eq: '==x' });
evaluateValue(value, { state });                                              // { left: 380, note: 'Deposit', eq: '=x' }

const scope = { state: mapOf({ goal: NUMBER, saved: NUMBER, name: STRING }) };
checkExpression(parse('state.gaol + 1'), scope).problems;
// [ { code: 'expression.unknownMember', pos: 5, member: 'gaol', path: [ 'state' ],
//     message: "state has no member 'gaol' (its members are goal, saved, name)" } ]
```

## Interface

### Parsing

- `parse(source: string): Expr` parses expression source written without the leading `=`. It throws `ExprSyntaxError` for anything outside the grammar, for source longer than `MAX_SOURCE_LENGTH` (10000) code points and for nesting deeper than `MAX_DEPTH` (100), counted as the section "Limits" of `expressions.md` defines it.
- `Expr` is the syntax tree: a union of plain objects tagged by `kind` (`LiteralExpr`, `IdentExpr`, `MemberExpr`, `IndexExpr`, `CallExpr`, `MethodExpr`, `MacroExpr`, `HasExpr`, `DefaultExpr`, `LetExpr`, `UnaryExpr`, `BinaryExpr`, `ConditionalExpr`, `ListExpr`, `MapExpr` with its `MapEntry` items, `TemplateExpr`), with `BinaryOp`, `UnaryOp` and `MacroName` for the operators and macro names. Every node carries `pos`, its offset in the source.
- `RESERVED_WORDS` (`true`, `false`, `null`, `in`), `RESERVED_ROOTS` (the root names hosts provide: `state`, `input`, `env`, `user`, `event`, `flows`, `parts`, `capabilities`, `sources`, `grants`, `view`, `item`, `index`, `error`, `output`), `FUNCTION_NAMES` (the 61 standard functions), `LIST_MACRO_NAMES` (`map`, `filter`, `all`, `exists`, `find`, `count`, `sortBy`, `groupBy`, `indexBy`, `sumBy`, `minBy`, `maxBy`, `distinctBy`) and `GLOBAL_MACRO_NAMES` (`has`, `default`, `let`) are the name lists a validator checks a definition's own names against.

### Evaluating

- `evaluate(expr: Expr | string, scope: Record<string, unknown>, options?: EvalOptions): unknown` evaluates a tree, or source text, against a scope of root names. It never changes the scope.
- `EvalOptions` is `{ budget?, effects?, questions?, texts?, onCost? }`. `budget` is the cost units available (`DEFAULT_BUDGET`, 100000, the budget the specification fixes for expressions in a definition). `effects` (`Effects`: `random(): number`, `uuid(): string`) supplies the two effectful functions; without it they fail with subcode `effect`. `questions` (`Questions`) answers `can(action, input?)` and `canSend(flow, event, key?)`; without it they fail with `effect` too. `texts` (`Texts`) answers `t(key, values?)`; without it `t` fails with `effect`. `onCost(cost, pointer?)` is told what the evaluation cost, in cost units, once it ends, for tools that show an author how close an expression comes to its budget: for an evaluation that gives a value, the least budget with which it gives that value; for one that fails with `budget`, more than the budget (the work done before it stopped). `evaluateValue` tells it once for each expression, with the expression's `pointer` in the value. Telling it changes no result, no error and no cost.
- `Questions` has `can(request: CanRequest, context)` and `canSend(request: CanSendRequest, context)`, each returning a boolean (anything else fails the call with `effect`). `CanRequest` is `{ action, input }`, `input` being `{}` when the call gives none; `CanSendRequest` is `{ flow, event, key? }`. The `QuestionContext` lets the provider evaluate guards at the caller's expense: `scope`, `test(guard, scope)` (true exactly when the guard evaluates to `true`; any error other than `budget` gives false), `evaluate(expr, scope)`, `charge(units)` and `remaining()`. A budget that runs out inside a guard fails the calling evaluation with `budget`.
- `Texts` has `entry(key)`, returning `null` for a key the host does not know (the call fails with `missing`) or a `TextAnswer`: `{ entry, language, locale, direction }`, the entry of the key from the table of the language shown (or the first table of its fallbacks that has it), that table's language tag, the locale that writes the entry's numbers and gives their plural categories, and the direction of the entry, `'ltr'` or `'rtl'`. An answer of another shape fails the call with `effect`.
- `envFieldsRead(name, argCount): readonly string[]` says which `env` fields a standard function reads from the scope (`formatNumber` reads `locale` and `currency`, `relativeTime` reads `now`, `today` and `locale`, `t` is counted as reading `language` and `locale`, and so on), counting a method's receiver as an argument.
- `PATTERN_COMPILE_COST` (40) is the extra cost of `matches` with a pattern that is not a string literal. `MAX_STRING_LENGTH` (1,048,576) is the longest string, in code points, that an operation may build.

### Texts of the app

- `TextEntry` is a text (`string`) or forms (`{ by, forms }`). `parseText(text)` reads a text into a `ParsedText` (`pieces`: literal strings and `{ blank }` pieces, with `{{` and `}}` read as `{` and `}`; `blanks`: the set of blank names) or gives a `TextProblem` (`problem`, `at`). `entryBlanks(entry)` gives `{ blanks, by }`, the blank names of all forms together and the name that chooses the form (`null` for a text), or a `TextProblem` naming the `form` at fault. `isTextProblem(v)` tells the two apart.
- `fillText(entry, values, { locale, direction })` does what `t` does with an entry: chooses the form, fills each blank (a string as it is, a number as `formatNumber` writes it in `locale`, `null` as nothing) and wraps inserted values in U+2068 and U+2069 by the direction. It throws `ExprEvalError`: `missing`, `type`, or `range` for a malformed entry.
- `isRightToLeftCharacter(codePoint)` and `firstStrong(text)` give whether a code point belongs to a right-to-left script and the direction of a text's first strong character (`null` when nothing decides), passing over what isolates enclose.
- `TEXT_KEY` and `BLANK_NAME` are the patterns of a key and of a blank name.

### Errors

- `ExprSyntaxError` has `code: 'expression.syntax'`, `pos` (offset in the source, in UTF-16 code units) and, when raised by `compileValue`, `pointer`.
- `ExprEvalError` has `code: 'expression.error'`, `subcode`, `pos` and, when raised by `evaluateValue`, `pointer`. `EvalSubcode` is one of `EVAL_SUBCODES`: `missing`, `type`, `divideByZero`, `budget`, `unknownFunction`, `unknownIdentifier`, `arity`, `effect`, `range`.

### Dynamic values

- `compileValue(value: unknown): CompiledValue` parses every expression in a dynamic value once and returns an opaque handle. A string starting with `==` is the literal string without its first `=`; any other string starting with `=` is an expression; everything else is literal, and arrays and objects are walked. A syntax error is thrown with `pointer` set to the JSON Pointer of the string, relative to the value.
- `evaluateValue(compiled, scope, options?): unknown` builds a new value of the same shape. Each expression has its own budget. Expressions are evaluated depth first, array elements in order and object members in code point order of their keys, so the first error is the same on every host; it carries the `pointer` of the expression that failed.
- `valueReferences(compiled): string[][]` gives the paths all its expressions read. `valueExpressions(value: unknown): { pointer, source }[]` lists the expressions in a value that has not been compiled, each with its JSON Pointer and its source without the leading `=`.

### Static analysis

- `references(expr): string[][]` gives the static paths an expression reads from its roots, in the order first read, without duplicates. Variables bound by list macros and `let` are not roots. A path stops before the first index that is not a string literal (`state.rows[i].x` reads `['state', 'rows']`). A function that reads `env` adds the fields it reads.
- `freeIdentifiers(expr): string[]` gives the root names read; `functionsUsed(expr): string[]` the functions, methods and macros called; `pathReferences(path): string[][]` what a parsed path reads (the path up to its first selector, then what each selector expression reads).

### Paths

- `parsePath(source, options?: ParsePathOptions): PathSegment[]`. Without `{ selectors: true }` a path is dotted names only and the result is a `string[]`; a selector is then a syntax error. With it, a selector `[field=expression]` becomes a `PathSelector` (`{ field, expr, tree, pos }`). A path is at most `MAX_PATH_LENGTH` (10000) code points. Errors are `ExprSyntaxError`.
- `hasSelectors(path): boolean`. `formatPath(path): string` writes a parsed path back as text.
- `evaluateSelectors(path, scope, options?): ResolvedSegment[]` evaluates each selector expression, left to right and each with its own budget, giving `ResolvedSelector`s (`{ field, value }`).
- `selectIndex(list, selector): number` is the index of the first element whose `field` equals the value, as `==` compares, or -1.
- `getPath(root, resolved): unknown` reads through names and resolved selectors, giving `undefined` when a step is absent or not a map or a selector selects nothing. `locatePath(root, resolved)` gives the concrete keys and indexes of the location, or `undefined` when a selector selects nothing.
- `setPath(root, resolved, value)` and `updatePath(root, resolved, (current) => next)` return a copy of `root` with the location written. Only the maps and lists along the path are copied; the rest is shared. A missing or `null` step reached by a name becomes an empty map. A name applied to anything else throws `ExprEvalError` with subcode `type`; a selector that selects nothing throws `PathNoElementError`, which hosts report as `state.noElement`.

### Patterns

`matches` and a type's `pattern` use a restricted dialect (`expressions.md`, "Patterns") compiled to an automaton, so matching never backtracks.

- `compilePattern(source): Pattern` throws `ExprSyntaxError` for syntax outside the dialect, a pattern longer than `MAX_PATTERN_LENGTH` (1000) code points, a quantifier count above `MAX_QUANTIFIER_COUNT` (1000) or a weight above `MAX_PATTERN_WEIGHT` (10000). Compiled patterns are cached.
- A `Pattern` has `source`, `weight`, `states`, `test(input): boolean` (true when the pattern matches some part of the input) and `testWithin(input, limit): { matched, work }`, which counts its work deterministically and stops with `matched: null` once the work passes `limit`.
- `patternError(source): ExprSyntaxError | undefined` gives the reason a pattern is outside the dialect, or `undefined`.

### Static types

The types of "Static types" in the chapter, used to find expressions that are certain to fail.

- `StaticType` is a `SimpleType` (`kind` `any`, `null`, `boolean`, `number` or `string`; the constants `ANY`, `NULL`, `BOOLEAN`, `NUMBER`, `STRING`), a `ListType` (`{ kind: 'list', element }`) or a `MapType` (`{ kind: 'map', closed, rest, names(), member(name) }`). `KnownKind` names the kinds of a known type.
- Building types: `listOf(element)`, `mapOf(members, rest?)` (closed unless `rest` is given; members may be given lazily, so types can refer to themselves), `mapOfRest(rest)` (`map<T>`), `union(a, b)`, `unionAll(types)`, `jsonType(value)` (arrays as lists of the union of their elements, objects as closed maps).
- From type references: `typeFromRef(ref, resolve?)` and `createTypeContext(resolve?)`, whose `TypeContext` has `fromRef(ref)` and `fieldMap(fields)` and gives the same type object for the same schema or name. A `TypeResolver` maps a type name, `alias:TypeName` or a `$ref` value to its type reference, or `undefined`.
- Comparing: `isKnown(t)` (neither `any` nor `null`), `isCompatible(value, declared)` (true unless certainly incompatible), `sameType(a, b)` (structural equality), `describeType(t, depth?)` for messages (`list<number>`, `{left: number, tags: list<string>}`).
- Checking: `checkExpression(expr, scope?, options?)`, `checkPath(path, scope?, options?)` and `checkValue(value, scope?, options?)` each return a `TypeResult`, `{ type, problems }`. A `TypeScope` gives the types of root and local names, as a map, a record or a function; any other name is `any`. A `TypeProblem` is `{ code, pos, message, member?, path?, segment?, pointer? }` with `TypeProblemCode` one of `expression.unknownMember`, `expression.typeMismatch` and `write.notList`. In `checkValue` a string that does not parse has type `any` (the syntax error is reported elsewhere).
- `TypeCheckOptions.onCall` is called once for each global function call `f(...)` with a `TypedCall` (`{ name, args, types, pos, pointer?, segment? }`), in source order, so a validator can make checks of its own on arguments.
- `TYPED_FUNCTION_NAMES` lists the functions that have a signature, and `functionSignature(name)` gives `{ params, min, variadic }` or `undefined`.

### Time zones

- `isKnownZone(zone): boolean` says whether the host knows a time zone name.

## Behaviour

- **What escapes evaluation.** `evaluate` and `evaluateValue` throw only `ExprEvalError` for anything an expression or its data does. A host resource failure (stack exhaustion on deeply nested data, an allocation the host refuses) is turned into subcode `budget`. Passing source text that does not parse throws `ExprSyntaxError`, and a scope that is not an object or a budget that is not a non-negative number throws `TypeError`.
- **Same answer everywhere.** The cost of each operation is fixed by the specification, so an expression that evaluates on one host within the budget does so on every host. A string that would exceed `MAX_STRING_LENGTH` fails with `budget`, before it is built wherever its length can be computed.
- **Formatting for people.** `formatNumber`, `formatDate`, `relativeTime` and `plural` use the host's `Intl` data for digit shapes, separators and words, and compute rounding and the Gregorian calendar themselves. Their exact text can therefore differ between hosts with different locale data; their numbers do not.
- **Time zones** come from the host's `Intl` data. A function given a zone the host does not know fails with subcode `range` (`"Mars/Base" is not a time zone this host knows`).
- **Caches.** `evaluate` with source text keeps the last 512 parsed sources; `compilePattern` keeps compiled patterns up to a bounded total of automaton states.

## Running the tests

From `packages/expr`:

```sh
npm test
npm run typecheck
```

Besides the unit tests, `test/conformance.test.ts` runs every vector in `conformance/0.2/expressions/`, the conformance suite of the chapter (section "Conformance").
