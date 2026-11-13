# Open App Definition (OAD) 0.1: Expressions

Status: working draft.

The key words MUST, MUST NOT, REQUIRED, SHOULD, SHOULD NOT and MAY are to be read as in RFC 2119.

This chapter defines the expression language used throughout an app definition: in fields marked *expression*, in dynamic values (strings that start with `=`), and in paths (`core.md` section 3.2). Its syntax is a subset of the Common Expression Language (CEL) plus template strings. Its values are the JSON data model. Section 15 lists every place where it differs from CEL.

Expressions are side-effect free, have no user-defined functions, assignment, loops or recursion, and every evaluation runs under a cost budget, so every evaluation terminates.

## 1. Values

Every value is one of six kinds:

| Kind | Description |
| --- | --- |
| `null` | The null value. |
| `boolean` | `true` or `false`. |
| `number` | An IEEE 754 binary64 (double) value that is finite. There is a single number kind: an integer is a number with no fractional part. |
| `string` | A sequence of Unicode code points. |
| `list` | An ordered sequence of values (a JSON array). |
| `map` | A set of string keys, each with a value (a JSON object). |

- **Numbers.** No expression ever produces NaN or an infinity. An operation whose mathematical result is not finite fails with subcode `range`. Negative zero is never produced: wherever a result would be negative zero, it is zero. Where this chapter says *integer*, it means a number with no fractional part.
- **Strings.** Lengths, indexes and positions within strings count Unicode code points, not bytes or UTF-16 code units. Strings are compared by code point. Strings are never normalized: `'é'` and `'é'` are different strings.
- **String length limit.** A string built by `+`, a template, `join`, `replace`, `padStart`, `padEnd`, `upper`, `lower`, or `string()` of a list or map MUST NOT exceed 1,048,576 code points. An operation that would build a longer string fails with subcode `budget`. Where the length of the result can be computed from the operands (`+`, templates, `join`, `padStart`, `padEnd`, and an upper bound for `replace`), an implementation MUST detect this before building the string. Every other operation returns either a string of small fixed length (such as a formatted number or date) or one no longer than one of its string operands. Strings in the scope are not limited.
- **Maps.** Keys are strings, and maps are unordered. Every operation that exposes an order of a map's keys (`keys`, `values`, `entries`, conversion of a map to a string by `string()` or a template, and any other place where an order of iteration is observable) MUST use ascending code point order of the keys. For example `keys({'b': 1, '10': 2, '9': 3})` is `['10', '9', 'b']`. The order of members in a map an evaluation returns to its host is not significant.
- **Dates and times** are strings in ISO 8601 form (section 9). There is no separate date kind.

A host supplies data to an expression through the scope (section 4). Scope data MUST be made of the six kinds above. Where a host language has an undefined or absent marker distinct from `null`, a map member holding it MUST be treated as absent. Any other value outside the data model (for example a host object or a function) MUST fail with subcode `type` when it is used as an operand.

## 2. Lexical structure

Expression source is a sequence of Unicode code points.

- **Whitespace** is space, tab, line feed and carriage return. It separates tokens and is otherwise ignored. There are no comments.
- **Identifiers** match `[A-Za-z_][A-Za-z0-9_]*`. The reserved words `true`, `false`, `null` and `in` are not identifiers, except directly after a `.`, where any identifier-shaped word is a member name (so `state.in` reads the key `in`).
- **Numbers** match `(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?`. A number literal MUST NOT be immediately followed by an identifier character. A literal whose value rounds to a non-finite double is a syntax error. Leading zeros, a leading or trailing `.`, hexadecimal forms and suffixes are syntax errors. A negative number is the unary `-` operator applied to a literal.
- **Strings** are enclosed in `'` or `"`. A string MUST NOT contain a raw line feed or carriage return. The escapes are:

| Escape | Meaning |
| --- | --- |
| `\\` `\'` `\"` `` \` `` | The character itself. |
| `\n` `\r` `\t` `\b` `\f` `\v` | Line feed, carriage return, tab, backspace, form feed, vertical tab. |
| `\uXXXX` | The code point with exactly four hexadecimal digits. |
| `\UXXXXXXXX` | The code point with exactly eight hexadecimal digits. |

  A `\u` or `\U` escape that names a surrogate (U+D800 to U+DFFF) or a value above U+10FFFF is a syntax error, as is any other escape.
- **Template strings** are enclosed in backticks. They may contain raw line breaks, the escapes above, and `\$`, which is a literal `$`. A `${` begins an interpolation, which contains one expression and ends at the matching `}`. A `$` not followed by `{` is a literal `$`. An empty interpolation is a syntax error. Templates may nest inside interpolations.
- **Punctuators** are `== != <= >= && || < > ! ? : + - * / % . , ( ) [ ] { }`. A lone `=`, `&` or `|` is a syntax error.

## 3. Grammar

```
expr        = cond
cond        = or [ "?" expr ":" cond ]
or          = and { "||" and }
and         = rel { "&&" rel }
rel         = add { ( "==" | "!=" | "<" | "<=" | ">" | ">=" | "in" ) add }
add         = mul { ( "+" | "-" ) mul }
mul         = unary { ( "*" | "/" | "%" ) unary }
unary       = ( "!" | "-" ) unary | postfix
postfix     = primary { "." NAME [ args ] | "[" expr "]" }
primary     = NUMBER | STRING | TEMPLATE | "true" | "false" | "null"
            | IDENT [ args ] | "(" expr ")" | list | map
args        = "(" [ expr { "," expr } ] ")"
list        = "[" [ expr { "," expr } [ "," ] ] "]"
map         = "{" [ entry { "," entry } [ "," ] ] "}"
entry       = ( STRING | IDENT ) ":" expr
```

Operators by precedence, lowest first:

| Level | Operators | Associativity |
| --- | --- | --- |
| 1 | `? :` | right |
| 2 | `\|\|` | left |
| 3 | `&&` | left |
| 4 | `==` `!=` `<` `<=` `>` `>=` `in` | left |
| 5 | `+` `-` | left |
| 6 | `*` `/` `%` | left |
| 7 | unary `!` `-` | right (prefix) |
| 8 | `.name`, `[index]`, `f(args)`, `x.f(args)` | left (postfix) |

Further rules that are part of the syntax:

- `IDENT [ args ]` is a function call. `x.NAME(args)` is a method call: it calls the function `NAME` with `x` as its first argument, followed by `args`. `has` and `default` are only global calls; the list macros (section 7.3) are only method calls.
- A map key written as a bare identifier is the literal key name; it is not a variable. Reserved words are not allowed as bare keys. Duplicate keys in one map literal are a syntax error.
- `has(e)` requires exactly one argument, which is a member access or an index expression. `default(a, b)` requires exactly two arguments. A list macro call `x.m(v, e)` requires exactly two arguments, and `v` is an identifier. Anything else with those names in those positions is a syntax error.
- Chained relations parse left to right (`1 < 2 < 3` is `(1 < 2) < 3`, which then fails with `type`).

### 3.1 Limits

To keep hostile definitions from exhausting a host:

- Source longer than 10000 code points is a syntax error.
- An expression whose nesting depth exceeds 100 is a syntax error. The nesting depth is the height of the syntax tree: a literal, an identifier, an empty list or map, and a template with no interpolations have height 1; every other construct has height one more than its tallest operand, and a parenthesized expression has height one more than its contents. The operands are: the target of a member access; the target and index of an index; the arguments of a call; the receiver and arguments of a method call; the receiver and body of a list macro; the argument of `has`; both arguments of `default`; the elements of a list; the values of a map; the interpolations of a template; and the operands of unary, binary and conditional operators. For example `((1))` has depth 3. Chains of binary operators are not flattened: each operator is one level, so `1 + 1 + ... + 1` with 101 terms has depth 101 and is rejected.

Implementations MUST reject exactly the expressions these rules reject, so that a definition that parses on one host parses on every host.

## 4. Scope and identifiers

An expression is evaluated against a **scope**: a map from root identifier to value, supplied by the host.

- An identifier that is not bound by an enclosing list macro resolves to the scope member of that name. If the scope has no such member, evaluation fails with subcode `unknownIdentifier`. Only the scope's own members count; names inherited from an implementation's object model never resolve.
- These root names are reserved for hosts and have the meanings given in `core.md`: `state`, `input`, `env`, `user`, `event`, `flows`, `parts`, `capabilities`, `sources`, `view`, `item`, `index`, `error`. A host supplies only the roots that apply where the expression is evaluated.
- A list macro variable is bound only inside the macro body. Inside the body it shadows any outer name, including reserved roots such as `item` and outer macro variables: `state.items.map(item, item.price)` is valid, and `item` there is the element.

## 5. Evaluation

Evaluation is deterministic and has no side effects. The only exceptions are `random()` and `uuid()` (section 8.7).

- **Order.** Operands and arguments are evaluated left to right, and all of them are evaluated before the operator or function applies, except where this chapter says otherwise: `&&`, `||`, `? :`, `default`, `has` and the list macros.
- **Errors.** An evaluation either produces a value or fails with an error whose `code` is `expression.error` and whose `subcode` is one of those in section 11. The first error raised ends the evaluation unless a construct defined here catches it: only `has` and `default` do, and only for `missing` (section 7). What a host does with a failed expression is defined in `core.md` section 17.
- **Results** are values in the data model. Evaluation MUST NOT modify any value in the scope. Lists and maps an expression constructs are new values; values read from the scope may be returned as they are.
- **Resources.** If an evaluation exhausts a resource of the implementation that this chapter does not otherwise meter (for example stack depth while comparing deeply nested scope data), it MUST fail with subcode `budget` rather than with any other kind of failure.

### 5.1 Member access and indexing

- `x.name` on a map yields the value of key `name`. If the map has no such key, it fails with `missing`. If `x` is `null`, it fails with `missing`. On any other kind, it fails with `type`.
- `x[k]` on a map requires a string `k` (else `type`) and behaves like `x.k`. On a list it requires a number `k` (else `type`) that is an integer (else `range`). An index out of range (below zero, or not less than the list's size) fails with `missing`, not `range`, so `has` and `default` treat an absent element like an absent key. On `null` it fails with `missing`. Strings cannot be indexed: use `substring`. On any other kind it fails with `type`.
- Only a map's own keys are members. In particular `constructor`, `toString` and `__proto__` are ordinary keys: absent unless the data contains them.

### 5.2 Logical and conditional operators

- `a && b` evaluates `a`, which MUST be a boolean (else `type`). If `a` is `false`, the result is `false` and `b` is not evaluated. Otherwise `b` is evaluated and MUST be a boolean (else `type`), and is the result.
- `a || b` is the same with the roles of `true` and `false` exchanged.
- `!a` requires a boolean.
- `c ? a : b` evaluates `c`, which MUST be a boolean (else `type`), then evaluates and returns only the chosen branch.

There is no truthiness: `null`, `0`, `''` and empty collections are never treated as booleans.

### 5.3 Equality

`a == b` is deep structural equality and never fails. Values of different kinds are unequal. Numbers are equal when numerically equal (`1 == 1.0`, `0 == -0`). Strings are equal when they have the same code points. Lists are equal when they have the same size and pairwise equal elements. Maps are equal when they have the same set of keys and equal values for each key. `a != b` is `!(a == b)`.

### 5.4 Ordering

`<`, `<=`, `>` and `>=` require two numbers or two strings, else they fail with `type`. Numbers compare numerically. Strings compare lexicographically by code point. ISO 8601 dates and datetimes in the canonical forms of section 9 therefore compare chronologically.

### 5.5 Membership

`a in b`: if `b` is a list, the result is `true` when some element equals `a` (section 5.3). If `b` is a map, `a` MUST be a string (else `type`) and the result is `true` when `b` has the key `a` (a key whose value is `null` is present). Any other `b` fails with `type`.

### 5.6 Arithmetic

- `a + b` adds two numbers, concatenates two strings, or concatenates two lists into a new list. Any other combination fails with `type`; there is no implicit conversion (use `string()` or a template).
- `a - b`, `a * b`, `a / b` and `a % b` require two numbers (else `type`). `/` is true division: `7 / 2` is `3.5`. `%` is the remainder of truncating division and has the sign of the dividend: `-7 % 3` is `-1`, `7.5 % 2` is `1.5`. Division or remainder by zero fails with `divideByZero`, including `0 / 0`.
- Unary `-` requires a number.
- Arithmetic is IEEE 754 binary64 with round-to-nearest-even. A non-finite result fails with `range`. A negative zero result is zero.

### 5.7 Templates and string conversion

A template evaluates to its literal text with each interpolation replaced by its value converted to a string. Conversion follows `string()`:

- `null`, `true` and `false` become `null`, `true` and `false`.
- A number becomes the string produced by ECMAScript `Number::toString` in radix 10 (ECMA-262): the shortest decimal that round-trips, without exponent for magnitudes from 1e-6 up to but excluding 1e21 (`100`, `1.5`, `0.000001`), with exponent otherwise (`1e+21`, `1e-7`). Zero, including negative zero, is `0`.
- A string is itself.
- A list or map becomes compact JSON text (RFC 8259) with no whitespace, map members in ascending code point order of keys, numbers as above, and strings escaped as follows: `"` and `\` are escaped with a backslash; U+0008, U+0009, U+000A, U+000C and U+000D become `\b`, `\t`, `\n`, `\f`, `\r`; other code points below U+0020 become `\u00XX` with lowercase hexadecimal digits; everything else, including non-ASCII characters, is written as is.

## 6. Dynamic values

A **dynamic value** (`core.md` section 3.2) is a JSON value in which strings may be expressions:

- A string that starts with `==` is a literal string: the first `=` is removed (`"==x"` is `=x`, `"=="` is `=`).
- Any other string that starts with `=` is an expression: the rest of the string is the source. `"="` alone is an expression with empty source, which is a syntax error.
- Any other string, and every number, boolean and null, is a literal.
- Arrays and objects are walked recursively. Object keys are never expressions.

A host MUST parse every expression in a dynamic value when it loads the definition, and MUST report a syntax error together with the JSON Pointer (RFC 6901) of the offending string, relative to the dynamic value. Evaluation produces a new value of the same shape. Expressions are evaluated depth first, array elements in index order and object members in ascending code point order of their keys, so every host reports the same first error; each expression is evaluated with its own budget. An evaluation error is reported with the JSON Pointer of the expression that failed.

## 7. Macros

Macros are written like calls but control how and whether their arguments are evaluated.

### 7.1 `has(path)`

`path` is a member access or index chain, such as `has(state.form.amount)` or `has(state.items[0].name)`. The innermost operand of the chain (usually a root identifier) is evaluated normally, so an unknown root identifier still fails with `unknownIdentifier`. Then each step is applied in turn:

- If the current value is `null`, the result is `false`.
- If the step would fail with `missing` (an absent key, or a list index out of range), the result is `false`.
- Any other error, including `type` for stepping into a number, and any error raised while evaluating an index expression, propagates.

If every step succeeds, the result is `true`. A path whose final value is `null` is present: `has(state.x)` is `true` when `state.x` is `null`.

### 7.2 `default(value, fallback)`

Evaluates `value`. If that evaluation fails with subcode `missing` (anywhere inside it), or produces `null`, the result is the evaluation of `fallback`. Otherwise the result is the value, and `fallback` is not evaluated. Errors with any other subcode propagate. `default(state.form.note, '')` reads an optional field; `default(false, true)` is `false`.

### 7.3 List macros

A list macro has the form `list.m(v, body)`. `list` MUST evaluate to a list (else `type`; maps and strings are not iterated). For each element visited, `body` is evaluated with the identifier `v` bound to the element. Elements are visited in order.

| Macro | Result |
| --- | --- |
| `l.map(x, e)` | New list of `e` for each element. |
| `l.filter(x, p)` | New list of the elements for which `p` is `true`. |
| `l.all(x, p)` | `true` if `p` is `true` for every element. Stops at the first `false`. `true` for an empty list. |
| `l.exists(x, p)` | `true` if `p` is `true` for some element. Stops at the first `true`. `false` for an empty list. |
| `l.find(x, p)` | The first element for which `p` is `true`, or `null`. Stops at the first match. |
| `l.count(x, p)` | The number of elements for which `p` is `true`. |
| `l.sortBy(x, k)` | New list sorted ascending by key `k`, stable. |
| `l.groupBy(x, k)` | Map from each key `k` to the list of elements with that key, in element order. |
| `l.sumBy(x, e)` | Sum of `e` over the elements, added left to right. `0` for an empty list. |
| `l.minBy(x, k)` | The element with the smallest key, the first one on ties, or `null` for an empty list. |
| `l.maxBy(x, k)` | The element with the largest key, the first one on ties, or `null` for an empty list. |
| `l.distinctBy(x, k)` | New list of the first element for each distinct key (keys compared with section 5.3). |

Predicates (`p`) MUST be booleans, else `type`. The keys of `sortBy`, `minBy` and `maxBy` MUST be all numbers or all strings, else `type`. `groupBy` keys MUST be strings, else `type`. `sumBy` values MUST be numbers, else `type`.

## 8. Functions

Every function can be called globally, `f(a, b)`, or as a method on its first argument, `a.f(b)`. Calling a name that is not a function fails with `unknownFunction`; this check happens before the arguments are evaluated. Calling with the wrong number of arguments fails with `arity`, also before the arguments are evaluated. A wrong argument kind fails with `type`. A right kind with a value the function does not accept fails with `range`; this includes a non-integer number where an integer is required and a string that is not in the format the function requires.

### 8.1 Collections and aggregates

| Function | Result |
| --- | --- |
| `size(x)` | Code points of a string, elements of a list, or keys of a map. |
| `sum(list)` or `sum(n, ...)` | Sum of numbers, added left to right. `0` for an empty list. |
| `avg(list)` or `avg(n, ...)` | Arithmetic mean, or `null` for an empty list. |
| `min(list)` or `min(v, ...)` | Smallest value, or `null` for an empty list. Values MUST be all numbers or all strings. |
| `max(list)` or `max(v, ...)` | Largest value, or `null` for an empty list. Same rule as `min`. |
| `keys(map)` | List of keys, in ascending code point order. |
| `values(map)` | List of values, in ascending code point order of their keys. |
| `entries(map)` | List of `{ "key": k, "value": v }` maps, in ascending code point order of keys. |
| `reverse(x)` | New list in reverse order, or a string with its code points reversed. |
| `slice(x, start, end?)` | New list (or string) of the elements from `start` up to but excluding `end` (default: the size). Negative indexes count from the end. Indexes are then clamped to the range 0 to size; if `end` is not greater than `start`, the result is empty. |
| `first(list)` | First element, or `null` when empty. |
| `last(list)` | Last element, or `null` when empty. |
| `flatten(list)` | New list in which each element that is a list is replaced by its elements (one level). |
| `distinct(list)` | New list of the first occurrence of each distinct element (section 5.3). |
| `range(n)` | The list `0, 1, ..., n - 1`. `n` MUST be a non-negative integer (else `range`). |
| `contains(x, y)` | For a list: `true` if some element equals `y`. For strings: `true` if `y` occurs in `x`. |
| `indexOf(x, y)` | For a list: the index of the first element equal to `y`. For strings: the code point index of the first occurrence of `y`. `-1` when not found. |

In the variadic forms, a call with exactly one argument that is a list uses that list; any other call uses its arguments.

### 8.2 Numbers and conversions

| Function | Result |
| --- | --- |
| `abs(n)`, `floor(n)`, `ceil(n)` | As in mathematics. |
| `round(n, digits?)` | `n` rounded to a multiple of 10 to the power `-digits` (default 0), with ties away from zero. `digits` is an integer from -15 to 15. The decision is made on the shortest decimal form of `n` that round-trips, so `round(1.005, 2)` is `1.01` and `round(-2.5)` is `-3`. |
| `int(x)` | A number truncated toward zero, or a numeric string (as for `number`) parsed and truncated. |
| `number(x)` | A number unchanged, or a string parsed as a decimal number matching `[+-]?([0-9]+(\.[0-9]*)?\|\.[0-9]+)([eE][+-]?[0-9]+)?`, with no surrounding whitespace. Other strings fail with `range`. |
| `string(x)` | Conversion as in section 5.7. |
| `bool(x)` | A boolean unchanged, or the string `"true"` or `"false"`. Other strings fail with `range`. |
| `type(x)` | One of `"null"`, `"boolean"`, `"number"`, `"string"`, `"list"`, `"map"`. |

### 8.3 Strings

| Function | Result |
| --- | --- |
| `startsWith(s, prefix)`, `endsWith(s, suffix)` | Booleans. |
| `lower(s)`, `upper(s)` | Full Unicode default case conversion, without locale tailoring (`upper('straße')` is `STRASSE`). |
| `trim(s)` | `s` without leading and trailing code points that have the Unicode `White_Space` property. |
| `split(s, sep)` | List of the parts of `s` between occurrences of `sep`. An empty `sep` splits into code points. `split('', ',')` is `['']`. |
| `join(list, sep?)` | The elements, which MUST all be strings, joined with `sep` (default `''`). |
| `replace(s, from, to)` | `s` with every non-overlapping occurrence of `from`, scanning left to right, replaced by `to`. Both are literal text. An empty `from` fails with `range`. |
| `substring(s, start, end?)` | Code points of `s` selected as in `slice`. |
| `padStart(s, length, pad?)`, `padEnd(s, length, pad?)` | `s` extended to `length` code points by repeating `pad` (default `' '`), truncating the last repetition. Unchanged if `s` is already at least `length` long or `pad` is empty. |

`join`, `replace`, `padStart`, `padEnd`, `upper` and `lower` are subject to the string length limit (section 1). There are no regular expressions.

### 8.4 Dates and times

In this table, *date* means a calendar date or a datetime, and the result has the same form as the argument unless stated. Formats are defined in section 9.

| Function | Result |
| --- | --- |
| `addDays(date, n)` | `n` (an integer) calendar days later. For a datetime, `n` times 86400 seconds later. |
| `addMonths(date, n)` | `n` (an integer) calendar months later, with the day clamped to the last day of the resulting month: `addMonths('2024-01-31', 1)` is `2024-02-29`. The time of day is kept. |
| `addDuration(datetime, duration)` | Applies years and months as in `addMonths`, then weeks and days as 86400 seconds each, then hours, minutes and seconds. A calendar date argument fails with `range`. |
| `daysBetween(a, b)` | Integer number of calendar days from `a` to `b` (negative if `b` is earlier). A datetime counts as its UTC calendar date. |
| `durationBetween(a, b)` | Seconds from `a` to `b`, which may be fractional. A calendar date counts as midnight UTC. |
| `datePart(date, part)` | An integer: `year`, `month` (1 to 12), `day`, `weekday` (1 = Monday to 7 = Sunday), `hour`, `minute`, `second` (whole seconds). Time parts of a calendar date, and any other `part`, fail with `range`. |
| `startOf(date, unit)` | The first instant of the `day`, `week` (starting Monday), `month` or `year` containing `date`. Any other `unit` fails with `range`. |
| `toDate(date)` | The UTC calendar date of a datetime, or a calendar date unchanged. |
| `seconds(duration)` | The length of a duration in seconds. Durations with a non-zero year or month component have no fixed length and fail with `range`. |

There is no function for the current time. Hosts expose it as `env.now` (`core.md` section 8.2).

### 8.5 Effectful functions

| Function | Result |
| --- | --- |
| `random()` | A number in the range 0 (inclusive) to 1 (exclusive). |
| `uuid()` | A UUID in lowercase canonical form (8, 4, 4, 4 and 12 hexadecimal digits separated by `-`). Hosts SHOULD generate random (version 4) UUIDs as defined in RFC 9562. |

These are the only functions whose results are not determined by their arguments. A host makes them available only where effects are allowed: in step expressions (`core.md` section 8.2). Elsewhere, calling either fails with subcode `effect`. An implementation MUST also fail with `effect` if the host's source of randomness returns a value outside the stated result.

## 9. Date, datetime and duration formats

All dates use the proleptic Gregorian calendar with years 0000 to 9999. A result outside that range fails with `range`.

- **Calendar date:** `YYYY-MM-DD`. It has no time zone.
- **Datetime:** `YYYY-MM-DDTHH:MM:SS`, optionally followed by `.` and 1 to 9 fractional digits, followed by `Z` or an offset `+HH:MM` or `-HH:MM`. `T` and `Z` are uppercase. Hours are 00 to 23, minutes and seconds 00 to 59 (no leap seconds). A datetime denotes an instant; offsets are applied to obtain UTC. Precision is milliseconds: further fractional digits are truncated. Functions that return a datetime always return the canonical UTC form `YYYY-MM-DDTHH:MM:SSZ`, with `.mmm` (exactly three digits) before the `Z` when the milliseconds are not zero.
- **Duration:** `[-]P[nY][nM][nW][nD][T[nH][nM][nS]]`, where each `n` is a non-negative integer, except that seconds may have a fraction of 1 to 9 digits. At least one component is required, and `T` must be followed by at least one time component. A leading `-` negates every component.

A string argument that is not in the form a function requires fails with `range`; an argument that is not a string fails with `type`.

## 10. Cost budget

Every evaluation has a budget of cost units. For expressions in a definition the budget is fixed at 100000: hosts MUST NOT use a different budget, so that an expression that evaluates on one host evaluates on every host. Each expression in a dynamic value has its own budget. When the total cost of an evaluation exceeds its budget, the evaluation fails with subcode `budget`.

The **deep size** of a value is 0 for a scalar, and for a list or map its number of elements or keys plus the deep sizes of its members. Costs are:

1. **Nodes.** Each time a syntax node is evaluated: 1. This includes literals and identifiers, every node of a macro body each time the body is evaluated, and every member or index node in the argument of `has`. Parentheses are not nodes.
2. **Macro iteration.** Each element a list macro visits: 1, in addition to the cost of evaluating its body. `all`, `exists` and `find` count only the elements they visit before stopping.
3. **Function arguments.** Each function call: the number of elements of every list argument plus the number of keys of every map argument (the receiver of a method call is an argument), charged after the arguments are evaluated.
4. **Built collections.** `range(n)` costs `n`; `split` costs the number of parts; `flatten` costs the size of its result; `+` on two lists costs the size of the result. Each is charged before the result is built.
5. **Built strings.** `+` on two strings, a template, `join`, `replace`, `padStart`, `padEnd`, `upper`, `lower`, and `string()` of a list or map each cost 1 per 1,024 code points of the string they return, rounded down. A string shorter than 1,024 code points costs 0. Converting a list or map inside a template also costs its number of elements or keys.
6. **Equality.** Each comparison of two values for equality costs the smaller of their deep sizes. This applies to `==` and `!=`, to every element compared by `in` on a list, `contains` on a list and `indexOf` on a list, which also cost the size of the list (by rule 3, or for `in` directly), and to nothing else. Comparing with a scalar therefore costs 0.
7. **Distinct values.** `distinct` costs the deep size of each element, and `distinctBy` the deep size of each key, in addition to rules 2 and 3. These functions compare elements by a canonical form whose construction is proportional to that deep size, rather than pairwise, so their charge does not depend on the other elements.

For example: `1 + 2` costs 3; `size([1, 2])` costs 6 (four nodes plus two elements); `[1, 2, 3].map(x, x)` costs 11 (five nodes for the call and the list, and two per element); `'a' in ['a', 'b']` costs 7 (five nodes, two for the list, and 0 for comparing two scalars); `[[1, 2]] == [[1, 2]]` costs 12 (nine nodes plus the deep size 3); `padStart('', 2048)` costs 5 (three nodes plus 2 for 2,048 code points).

Every expression has finite size, every macro visits a finite list, every list is paid for when it is built, and no string can exceed the length limit, so every evaluation terminates and the memory it can use is bounded.

## 11. Errors

A syntax error has `code` `expression.syntax` and a position in the source. An evaluation error has `code` `expression.error`, a position, and one of these subcodes:

| Subcode | Raised when |
| --- | --- |
| `missing` | A map has no such key, a member or index is applied to `null`, or a list index is out of range. |
| `type` | An operand or argument has the wrong kind, a condition or predicate is not a boolean, or a value is outside the data model. |
| `divideByZero` | The right operand of `/` or `%` is zero. |
| `budget` | The evaluation exceeded its cost budget, would have built a string longer than the length limit (section 1), or exhausted a resource of the implementation (section 5). |
| `unknownFunction` | A call names no function. |
| `unknownIdentifier` | A root identifier is not in the scope. |
| `arity` | A function was called with the wrong number of arguments. |
| `effect` | `random()` or `uuid()` was called where effects are not allowed. |
| `range` | A value has the right kind but is not accepted: a non-integer where an integer is required, a malformed date, duration or number string, an unknown part or unit name, a numeric result that is not finite, or a date outside years 0000 to 9999. |

Positions and messages are informative. The `code` and `subcode` are normative.

## 12. Paths

A **path** names a writable location, such as the target of a `set` step or a two-way binding (`core.md` sections 8.1 and 12.2). In 0.1 a path is one or more names separated by `.`, with no whitespace, indexes or expressions:

```
path = IDENT { "." NAME }
```

`IDENT` and `NAME` are as in section 2: the first name MUST NOT be a reserved word, and later names may be. A path that does not match is a syntax error. Reading a path follows section 5.1 for maps. How a host writes through a path is defined by the step or binding that uses it.

## 13. Static analysis

Hosts need to know what an expression reads, for example to recompute derived state when its inputs change (`core.md` section 7). The **references** of an expression are the root-anchored static paths it may read:

- A chain of member accesses and string-literal indexes starting at a free root identifier is one path: `state.m['k'].z` reads `state`, `m`, `k`, `z`.
- A chain stops at the first index that is not a string literal; the path read so far is reported and the index expression is analyzed on its own. `state.items[input.i].name` reads `state.items` and `input.i`.
- Identifiers bound by a list macro are not references. Paths are reported once each, in the order they first appear.

A reference to a path means the expression may depend on any value at or below that path.

## 14. Examples

```
state.goal - state.saved
sum(state.deposits.map(d, d.amount))
state.deposits.filter(d, d.date >= startOf(toDate(env.now), 'month')).sumBy(d, d.amount)
'manager' in user.roles
has(state.profile.email) && state.profile.email.endsWith('@example.com')
default(state.form.note, '')
`You saved ${round(state.saved / state.goal * 100)}% of ${state.goal}`
state.tasks.groupBy(t, t.status)
daysBetween(toDate(env.now), state.trip.departs) <= 7 ? 'soon' : 'later'
```

## 15. Differences from CEL

The syntax is a subset of CEL with template strings added. The semantics follow the JSON data model. Concretely:

- **One number kind.** There are no separate `int`, `uint` and `double` types and no integer overflow: every number is a double. `int()` truncates to an integral number rather than converting to an integer type.
- **True division.** `/` always divides exactly (`7 / 2` is `3.5`), where CEL truncates integer division. `%` accepts non-integers.
- **Errors instead of special values.** Results that would be infinite or NaN fail with `range`.
- **Left-to-right logic.** `&&` and `||` short-circuit from left to right and require booleans. CEL's commutative error absorption (`error || true` is `true`) does not apply: an error on the left side propagates.
- **Equality and `+`.** `==` compares deeply across kinds and never fails. `+` does not mix kinds.
- **Map literals.** A bare identifier key is the literal key name (`{goal: 1}` has key `goal`), where CEL evaluates it as an expression. Keys are limited to string literals and names.
- **Template strings** with `${...}` interpolation are not part of CEL.
- **`has()`** accepts index steps and whole chains, and returns `false` when any step is absent or passes through `null`, where CEL's `has()` tests one field and fails if an earlier step is absent.
- **Added macros and functions.** `default`, `find`, `count`, `sortBy`, `groupBy`, `sumBy`, `minBy`, `maxBy` and `distinctBy` are not CEL macros, and most functions in section 8 are not in CEL's standard library. CEL's `exists_one` and three-argument `map` are not provided.
- **Not supported:** bytes, `uint`, `timestamp` and `duration` types (dates and durations are ISO 8601 strings); protocol buffer messages; regular expressions (`matches`); type values (`type()` returns a string); optional values and `.?`; raw, triple-quoted and byte string literals; octal and hexadecimal escapes; hexadecimal and unsigned number literals; number literals starting with `.`; comments.
- **Reserved words.** Only `true`, `false`, `null` and `in` are reserved. CEL's other reserved words (`if`, `package`, `return` and so on) are ordinary identifiers, because they can be names in a definition.
- **Membership** with `in` on lists and maps is as in CEL and is not a difference.
- **Limits.** Strings built by an evaluation are limited to 1,048,576 code points (section 1).
- **Cost budget.** Every evaluation is bounded by the cost model of section 10.

## 16. Conformance

A conforming implementation MUST produce, for every vector in `conformance/0.1/expressions/`, exactly the result or error that vector states. Each file is a JSON array of vectors, grouped by topic. A vector has a `name` and one of these shapes:

| Shape | Meaning |
| --- | --- |
| `{ "expr", "scope"?, "budget"?, "effects"?, "expect" }` | Evaluating `expr` against `scope` (default `{}`) yields `expect`, compared with section 5.3: lists in order, maps structurally. |
| `{ "expr", ..., "error": subcode }` | Evaluation fails with `expression.error` and that subcode. |
| `{ "expr", ..., "syntaxError": true }` | Parsing fails with `expression.syntax`. |
| `{ "value", "scope"?, ... }` | As above, for a dynamic value (section 6). An optional `pointer` is the JSON Pointer the error must carry. |
| `{ "path", "expect" \| "syntaxError" }` | Parsing a path (section 12) yields the list of names `expect`, or fails. |
| `{ "expr", "references", "functions", "identifiers" }` | Static analysis (section 13): the references, the distinct names of functions and macros called, and the distinct free root identifiers, each in first-appearance order. |

`budget` overrides the default budget for that vector. `effects` supplies a provider whose `random()` always returns `effects.random` and whose `uuid()` always returns `effects.uuid`; without it, effects are not allowed.
