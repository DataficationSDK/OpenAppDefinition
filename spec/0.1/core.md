# Open App Definition (OAD) 0.1: Core Specification

Status: working draft.

The key words MUST, MUST NOT, SHOULD, SHOULD NOT and MAY are to be read as in RFC 2119.

## 1. What OAD is

An **app definition** is a single JSON document that describes what an app does: the values it holds, the things it can do, when it does them, what it needs from the outside world, what it is permitted to touch, and how people and agents use it. A **host** loads a definition, binds real capabilities, enforces grants and serves surfaces. An AI writes and edits definitions; people and agents use the resulting apps.

Four principles are fixed:

1. **Intent over implementation.** A definition says what the app does, never how a platform draws or runs it.
2. **Explicit, enforceable permissions.** Nothing has an effect outside the app unless a grant covers it.
3. **Everything is versioned.** The spec, catalogs, contracts and definitions all carry versions.
4. **Inspectable by any user.** A person or agent can always see what an app does, what it touches and why.

## 2. The model in one page

OAD is built around a **kernel** and **projections** of it.

The kernel is the app itself, with no user interface in it:

- **State**: named, typed values. Stored, derived from other values, or sourced from a capability.
- **Actions**: named, typed operations. Every way of changing state or causing an outside effect is an action or runs inside one.
- **Rules**: "when X, do Y". A trigger plus steps.
- **Flows**: explicit state machines for multi-step processes.
- **Code**: sandboxed pure functions for logic nothing else can express.

Around the kernel:

- **Capabilities**: typed access to the outside world (data, devices, services), referenced by contract and bound by the host.
- **Grants**: the permissions the app asks for. Every capability operation and every code module is gated by one.
- **Surfaces**: projections of the kernel for a kind of user. A visual surface projects state into controls and events into actions. An agent surface projects actions into callable tools and state into readable resources. A voice surface projects actions into intents. Every surface is optional, and none of them holds logic.
- **Parts**: other definitions included in this one.

Two consequences follow, and both are deliberate:

- An app with no surfaces is still a complete app. A headless agent app and a visual app share one model.
- Any action a person can trigger from a screen, an agent can call as a tool, subject to the same grants and the same guards. There is no second, weaker path for agents.

## 3. Document format

- A definition is a JSON document (RFC 8259), UTF-8, conventionally named `*.oad.json`.
- JSON is the only canonical form. Tools MAY offer other authoring views, but interchange is JSON.
- Named things live in **objects keyed by name**, not arrays, wherever order carries no meaning. This gives every element a stable JSON Pointer (`/rules/warnOverBudget`), which is what makes small, reviewable AI edits (RFC 6902 patches) reliable.
- **Names** MUST match `^[a-z][a-zA-Z0-9]*$` and MUST NOT be one of the reserved words `true`, `false`, `null` and `in`. This applies to every key that names something: entries of `state`, `actions`, `rules`, `flows`, `code`, `capabilities`, `grants`, `parts` and `roles`, views, flow states, events, intents, field-map keys, local names bound by `as`, and catalog or definition aliases. Type names in `types` MUST match `^[A-Z][a-zA-Z0-9]*$`.
- Capability aliases and part names share one namespace and MUST be distinct, because both appear before a dot in references such as `bank.listTransactions` and `budget.logDeposit`.
- Unknown keys are an error at every level of the document. The one extension point is the top-level `extensions` object, keyed by a reverse-DNS namespace (`"com.vendor.feature": {...}`) whose values are objects. Hosts MUST ignore extension namespaces they do not understand. A top-level `$schema` key holding a schema URI or relative reference is permitted so editors can validate files.
- `description` fields are part of the contract with users. They are the source of the plain-language explanation of the app (section 15). They are REQUIRED on actions, rules, flows, code modules and capabilities, and `reason` is REQUIRED on grants.

### 3.1 Top-level shape

```json
{
  "oad": "0.1",
  "id": "com.example.trip-savings",
  "version": "1.0.0",
  "meta": { "name": "Trip Savings", "description": "Tracks progress toward a savings goal." },
  "uses": { "catalogs": {}, "definitions": {}, "design": null },
  "types": {},
  "roles": {},
  "capabilities": {},
  "grants": {},
  "state": {},
  "actions": {},
  "rules": {},
  "flows": {},
  "code": {},
  "parts": {},
  "exports": {},
  "surfaces": {},
  "extensions": {}
}
```

Only `oad`, `id`, `version` and `meta` are required. Every other key defaults to empty.

| Key | Meaning |
| --- | --- |
| `oad` | Spec version the document targets, `MAJOR.MINOR`. |
| `id` | Globally unique identifier in reverse-DNS form, lowercase, segments of `[a-z0-9-]`, at least two segments. |
| `version` | Semantic version (semver 2.0.0) of this definition. |
| `meta` | `name` (required), `description` (required), and optional `authors` (array of strings), `license` (SPDX expression), `tags` (array of strings), `icon` (a semantic icon name, as taken by an icon control), `homepage` (absolute URI), `derivedFrom` (`{ "id", "version", "digest" }` with `digest` optional, set when a definition is forked or remixed). |

### 3.2 Values and expressions

Many fields accept a **dynamic value**: a JSON value that may contain expressions.

- A string that starts with `=` is an expression. `"=state.goal - state.saved"` evaluates to a number.
- A string that starts with `==` is a literal string starting with a single `=` (the first `=` is removed).
- Any other JSON value is a literal. Objects and arrays are walked recursively, so `{ "amount": "=input.amount", "note": "Deposit" }` is a dynamic value.

Some fields are **always expressions** and are written without the leading `=`: `derive`, `when`, `if`, `allow`, `where`, `becomes`, `each.in` and the other fields this document marks as *expression*. Some fields are **paths**: a dotted reference to a writable location, such as `state.form.amount`. Paths are written without `=` and are marked *path*. A path addresses fields by name only, so fields of values an app writes through paths are named as identifiers; data from outside with other key shapes is read with index syntax (`row["posted-at"]`) and reshaped by an expression before it is stored.

The expression language is defined in `expressions.md`. In short: it uses a subset of the syntax of the Common Expression Language (CEL) plus template strings (`` `Saved ${state.saved}` ``), is side-effect free, has no loops or recursion beyond bounded macros over finite lists, and always terminates.

### 3.3 Types

A **type reference** is either a string shorthand or a JSON Schema object.

- Shorthand primitives: `string`, `number`, `integer`, `boolean`, `date` (ISO 8601 calendar date), `datetime` (ISO 8601 timestamp with `Z` or a numeric offset; hosts produce UTC with `Z`), `duration` (ISO 8601 duration), `any`.
- A name defined in this document's `types`: `Transaction`.
- A type defined by a catalog, written `alias:TypeName` with an alias from `uses.catalogs`: `finance:Transaction`.
- Suffix `[]` for a list and `?` for nullable, list first: `Transaction[]`, `string?`, `finance:Transaction[]?`. At most one of each is allowed; deeper nesting needs a named type.
- A JSON Schema object (2020-12) restricted to: `type` (a JSON type name, or an array of them such as `["string", "null"]`), `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, `oneOf`, `format` (`date`, `date-time`, `duration` or `uri`), `minimum`, `maximum`, `minLength`, `maxLength`, `pattern`, `default`, `description`, `title` and `$ref`. A `$ref` is `#/types/Name` for a type in the same document or, in a definition, `alias:TypeName` for a catalog type. Members of `oneOf` SHOULD be objects told apart by a `const` property, so hosts and people can name the variants. The one other accepted pattern is a nullable reference: a `$ref` beside `{ "type": "null" }`. Any other JSON Schema keyword is an error.

`types` is an object of type name to JSON Schema object.

A **field map** describes named inputs. It is used for action input, capability operation input, control props and capability config:

```json
{
  "amount": { "type": "number", "description": "Amount saved" },
  "memo":   { "type": "string", "description": "Optional note", "required": false },
  "kind":   { "type": "string", "description": "Deposit or withdrawal", "default": "deposit" }
}
```

`type` is required. `required` defaults to `true`. A field with a `default` is optional and MUST NOT also set `required: true`. The default is a literal JSON value, used when the field is absent.

### 3.4 Expression scope

Expressions read from a fixed set of root names. Which roots are present depends on where the expression sits.

| Root | Holds | Present |
| --- | --- | --- |
| `env` | The environment (section 3.5). | Everywhere. |
| `state` | Every state entry, by name. | Everywhere except `initial` and capability `config`. |
| `sources` | For each sourced entry: `{ "status", "error", "updatedAt" }` (section 7). | Wherever `state` is. |
| `capabilities` | For each alias: `{ "available": boolean }`. | Wherever `state` is. |
| `flows` | For each singleton flow: `{ "state": name }`. | Wherever `state` is. |
| `parts` | For each part: `{ "state": { exported entries } }`. | Wherever `state` is. |
| `user` | The acting principal (section 6.1). | Wherever `state` is. |
| `input` | The action's input, or the operation input in a grant's `where`. | Action guards and steps; grant `where`. |
| `event` | The payload of the trigger or control event. | Rule `if` and `do`, flow transitions and `enter` and `exit` steps, visual handlers. |
| `view` | The current view's input values, by field name (`view.requestId`). | Visual surface. |
| `item`, `index` | The current element and its position. | `where` of `remove` and `patch`, the steps of a collection flow, and `each` (`item` only when `as` is not given). |
| `error` | `{ "code", "message" }` of the failed step. | `onError` steps. |

A grant's `where` is the exception to the table: it sees only `input` and `env`, so a permission never depends on app state the app itself can change.

Local names bound by `as` (on `call`, `run`, `code` and `each` steps, and on a node's `each`) join the scope for the steps that follow or the nodes inside. A local name MUST NOT be any root name in this table. Variables bound by list macros inside an expression are separate and MAY reuse any name (see `expressions.md`).

### 3.5 Environment

`env` is read-only and supplied by the host.

| Field | Meaning |
| --- | --- |
| `env.now` | Current UTC datetime. Fixed for the duration of an action. For derived values and view bindings the host refreshes it at least once a minute while the app is active. |
| `env.today` | Current calendar date in the user's time zone. |
| `env.timezone` | IANA time zone name. |
| `env.locale` | BCP 47 language tag. |
| `env.currency` | ISO 4217 code of the user's default currency, or `null`. |
| `env.online` | Whether the host currently has network connectivity. |
| `env.surface` | The surface the current invocation came from: `visual`, `voice` or `agent`, or `null` for rules, timers and derived values. |
| `env.host` | `{ "name", "version" }` of the host. |

## 4. Uses: catalogs, definitions, design

```json
"uses": {
  "catalogs": {
    "core": { "id": "org.openappdefinition.core", "version": "^0.1.0" }
  },
  "definitions": {
    "budgetApp": { "id": "com.example.budget", "version": "^1.2.0", "digest": "sha256-RBNvo1WzZ4oRRq0W9-hknpT7T8If536DEMBg9hyq_4o" }
  },
  "design": { "id": "com.example.brand", "version": "^2.0.0" }
}
```

- `catalogs` maps a local alias to a catalog `id` and a semver range. Controls and capability contracts are referenced as `alias:contractName` (`core:list`).
- `definitions` maps a local alias to another definition, by `id` and semver range. `digest` is optional and pins exact content (section 16). `source` is an optional URI hint for where to fetch it.
- `design` optionally references a design system (section 12.4).
- Version ranges use a subset of node-semver syntax: exact versions, comparators and space-separated comparator sets (`>=1.2.0 <2.0.0`), caret and tilde ranges, `x` and `*` wildcards, hyphen ranges, and `||` alternatives.

Hosts resolve these references. How a host locates a catalog or definition by `id` (registry, local folder, bundle) is outside this document.

## 5. Capabilities

A capability is typed access to something outside the app. A definition never names a provider or protocol. It names a **contract** from a catalog, and the host binds any provider that implements that contract. This is what lets a definition move between hosts.

```json
"capabilities": {
  "bank": {
    "contract": "finance:accounts",
    "description": "Your bank accounts, used to read deposits into savings.",
    "config": { "accountKind": "savings" },
    "required": true,
    "prefer": ["com.examplebank.connector"]
  }
}
```

| Field | Meaning |
| --- | --- |
| `contract` | `alias:name` of a capability contract. Required. |
| `description` | Why the app uses it, in plain language. Required. |
| `config` | Dynamic value matching the contract's `config` field map. Evaluated once at load, with only `env` in scope. |
| `required` | Default `true`. When `false`, the app loads without it and `capabilities.<name>.available` is `false` in expressions. |
| `prefer` | Optional ordered list of provider ids. A preference, never a requirement: the host and user have the final say over which equivalent provider is bound. |

Capabilities have **operations** (called by steps), and MAY have **events** (which trigger rules). Both are declared by the contract (see `contracts.md`).

## 6. Grants

The `grants` section lists what the app **asks for**. It never contains issued permissions: those are created by the host when a user approves, and they live with the host, not in the file.

```json
"grants": {
  "readSavings": {
    "capability": "bank",
    "scopes": ["transactions.read"],
    "reason": "Read deposits into your savings account to track progress.",
    "rate": { "count": 24, "per": "P1D" },
    "duration": "P90D",
    "required": true
  },
  "readTickets": {
    "capability": "helpdesk",
    "scopes": ["http.read"],
    "reason": "Fetch open support tickets.",
    "where": "input.path.startsWith('/v1/tickets')"
  },
  "scoring": {
    "code": "scoreWord",
    "reason": "Runs a small scoring function for the game."
  }
}
```

| Field | Meaning |
| --- | --- |
| `capability` or `code` | Exactly one. The capability alias or code module name the request covers. |
| `scopes` | For capabilities: scope names defined by the contract. Required and non-empty. |
| `reason` | Plain-language justification shown to the approver. Required. |
| `where` | *Expression* over `input` (the operation input) and `env`. A call is permitted only if it evaluates to `true`. Optional. This is also how a permission is narrowed by an input value, for example `input.precision == 'approximate'`. |
| `rate` | `{ "count", "per" }` with an ISO 8601 duration. Optional. |
| `duration` | Longest lifetime requested for the issued grant. Optional; hosts MAY shorten it. |
| `required` | Default `true`. When `false`, the app loads if the request is declined, and operations it would have covered fail with `grant.denied`. |

A request that names `code` MAY set only `reason`, `rate`, `duration` and `required`.

Enforcement rules:

1. A host MUST refuse a capability operation unless an issued, unexpired, unrevoked grant held by the app covers the operation's scope, satisfies `where`, and is within `rate`. Likewise a host MUST NOT deliver a capability event to the app unless such a grant covers the event's scope. A grant's `where` narrows events as it narrows operations: it is evaluated with `input` set to the event payload, and an event for which it is not true, or cannot be evaluated because the payload lacks a field it reads, is not delivered. Delivery does not count against `rate`.
2. A host MUST refuse to run a code module without an issued grant naming it.
3. The definition's requests are an upper bound. A host MUST NOT issue the app more than it requested.
4. Issued grants are scoped, time-limited and revocable. Revocation takes effect before the next operation.
5. A grant answers one request as it was put to the approver. A host that keeps grants between runs MUST treat a kept grant as covering a request only while what the approver would be asked now is what they were asked then: the request itself, the capability it names (its contract, its `config` and the origin it reaches) and, for a code request, the module's text. When any of these has changed the host MUST withdraw the kept grant and ask again, and SHOULD tell the approver that the request replaces one they answered before. A kept grant for a request the definition no longer makes MUST be withdrawn. Narrowing chosen by the approver is not a change: a grant issued narrower than its request stays in force while the request is unchanged.
6. A request is answered by someone who can see it. A host MAY hold the review until a person is present. When nobody is present to answer (an agent served on its own, a run without a screen), a request that was not answered earlier is declined; a host MUST NOT approve it on the person's behalf.

### 6.1 Principals and delegation

A **principal** is a person, an agent or an app. Expressions see the acting principal as `user`: `{ "id", "kind": "person" | "agent" | "app", "name", "roles": [...], "onBehalfOf": principal or null }`.

Delegation is **attenuation only**. A principal MAY delegate a grant it holds to another principal, and the derived grant MUST have: scopes that are a subset of the parent's, an expiry no later than the parent's, and constraints (`where`, `rate`) no looser than the parent's. Revoking a grant revokes everything derived from it. A host MUST record the delegation chain and MUST be able to show it.

To **use an app**, a principal needs access to its actions. A person who installs an app holds access to all of them. That person MAY delegate access to an agent for a subset of actions, optionally time-limited. When an agent builds an app for another agent, the grants the new app requests MUST be approved by a principal that itself holds them and is allowed to delegate them, so approval always traces back to a person or organization policy.

**Approval.** A grant request is approved by a person who holds full access to the app instance, or by an agent acting under authority such a person delegated to it for that contract. An agent never approves a request to run code. A request that receives no decision is declined. `onBehalfOf` records for whom a principal acts and lends it nothing: an agent has exactly the access delegated to it. A capability or code grant belongs to the app instance it was issued to and cannot be delegated to another holder.

**Agents and surfaces.** An agent uses an app only through its agent surface (section 12.1). A host MUST NOT let an agent run a visual handler or write a binding, whatever access the agent holds.

### 6.2 Roles

```json
"roles": {
  "manager": { "description": "Approves purchase requests from their reports." },
  "finance": { "description": "Gives final approval and releases payment." }
}
```

`roles` declares the role names the app's guards refer to, each with a required `description`. A definition never says who holds a role. The host assigns roles to principals, from a capability with the `multiUser` trait (such as a directory), from organization policy, or from the app's owner, and exposes them as `user.roles`. A person who installs an app for their own use holds every declared role. A definition SHOULD declare every role its guards test.

### 6.3 Egress

A network request made in order to present or run the app is an outside effect even when no step asked for it: loading an image, map tiles, a font or media named by a control prop, or prefetching a link. Such a request could carry app state to a third party inside its address.

- A host MUST NOT make such a request unless the app holds a grant, on a capability whose contract declares the `egress` trait, whose configured origin matches the request. In the core catalog that capability is `http`, with scope `http.read`.
- The grant's `where` and `rate` apply to such a request as they would to a read operation, with `input` being `{ "path", "query" }` of the requested address.
- Control contracts mark props that can cause requests with `remote: true` (see `contracts.md`). Hosts and validators use the mark to find every place egress can occur.
- A value in such a prop is a remote address when it is an absolute `http` or `https` URL. Every other value MUST be a reference the host itself issued, such as the `uri` of a file reference returned by a capability or the name of an asset bundled with the host. Loading content the host already holds is not egress and needs no grant. A reference is good only for the app instance the host issued it to. A value that is neither MUST NOT be loaded.
- The rule is enforced when content is loaded, whatever a validator reported, so an app that holds no egress grant can never cause a request. An app that shows only content the host holds requests no egress grant.
- Following a link is a user action, not egress, provided a person activates it and the host shows the destination before leaving the app.
- A refused request fails with `egress.denied`, and the control shows its fallback or its accessible label.

## 7. State

```json
"state": {
  "goal":      { "type": "number", "initial": 5000, "description": "Savings target" },
  "deposits":  { "type": "finance:Transaction[]", "source": { "call": "bank.listTransactions", "with": { "since": "=state.startDate" }, "refresh": { "every": "PT1H", "on": ["open"] } } },
  "saved":     { "type": "number", "derive": "sum(state.deposits.map(d, d.amount))" },
  "remaining": { "type": "number", "derive": "state.goal - state.saved" }
}
```

Each entry is exactly one of three kinds:

- **Stored**: has `initial` (a dynamic value evaluated once, with `env` in scope) or no kind key at all (starts as `null`). Written by steps and by bindings. A write whose value does not conform to the entry's `type` fails with `state.invalidValue`.
- **Derived**: has `derive` (*expression*). Recomputed when any value it reads changes. Read-only. Derived values MUST NOT form a cycle; this is a load-time error.
- **Sourced**: has `source`. The value is the output of a capability operation, re-read per `refresh` (`every`: ISO duration; `on`: any of `open`, `change` (when a `with` dependency changes), or a capability event name `alias.event`). Without `refresh`, the value is read on `open` and on `change`. Read-only. While loading, or after a failed read, the previous value is kept (`null` before the first successful read). `sources.<name>` exposes `{ "status": "idle" | "loading" | "ready" | "error", "error", "updatedAt" }` for every sourced entry. Only operations whose effect is `read` and that are not `interactive` may be sources.

Common fields:

| Field | Meaning |
| --- | --- |
| `type` | Type reference. Required. |
| `description` | Recommended. |
| `scope` | Stored entries only. Where the value lives: `session` (gone when the app closes), `device`, `user` (default; follows the user across devices), `shared` (one value for all users of this app instance). |
| `sensitive` | Default `false`. When `true`, the host MUST redact the value in audit records and MUST NOT expose it on an agent surface unless explicitly listed there. |
| `conflict` | Stored entries with `user` or `shared` scope only. How concurrent or offline writes resolve: `lastWrite` (default), `merge` (lists merge by element key, objects by field), or `reject` (a stale write fails with `state.conflict`). `key` names the element key field for list merges. |

**Ownership.** State belongs to the user (or, for `shared` scope, to the app instance's owner), never to the definition's author. The host stores it. A definition file carries no user data; `initial` is seed data and SHOULD be small.

## 8. Actions

An action is a named, typed, described operation. Actions are the only entry points into the app's behavior: surfaces invoke them, rules and flows run them, parent definitions call them.

```json
"actions": {
  "setGoal": {
    "description": "Change the savings target.",
    "input": { "amount": { "type": "number", "description": "New target amount" } },
    "allow": "input.amount > 0",
    "steps": [ { "set": "state.goal", "to": "=input.amount" } ]
  }
}
```

| Field | Meaning |
| --- | --- |
| `description` | Required. Written for both people and agents. |
| `input` | Field map. Default empty. |
| `output` | Type reference of the value produced by `return`. Optional. |
| `allow` | *Expression* guard over `input`, `state`, `user`. If present and not `true`, the invocation fails with `action.forbidden`. |
| `confirm` | Default `false`. When `true`, the host MUST obtain confirmation from a person before running it when the caller is an agent, and SHOULD when the caller is a person. The host shows the person the action, its input and who is asking. An agent never confirms for itself, and a request that receives no answer is declined. A host SHOULD ask before the work starts, so that a pending answer does not hold up other work on the app. |
| `internal` | Default `false`. When `true`, the action is callable only from steps inside this definition, including the steps of its own visual handlers. It is never a tool, an intent or an export. |
| `steps` | Array of steps. Required. |

### 8.1 Steps

A step is an object with exactly one **kind key** from the table below, plus that kind's other fields. By convention the kind key is written first. Steps run in order.

| Step | Shape | Effect |
| --- | --- | --- |
| `set` | `{ "set": path, "to": value }` | Write a stored state value or a field inside one. |
| `append` | `{ "append": path, "value": value }` | Add an element to a list. |
| `remove` | `{ "remove": path, "where": expression }` | Remove list elements for which the expression (with `item` and `index` in scope) is true. |
| `patch` | `{ "patch": path, "where": expression, "with": value }` | Shallow-merge an object into each matching list element. Without `where`, `path` is an object and is merged directly. |
| `call` | `{ "call": "alias.operation", "with": value, "as": name }` | Invoke a capability operation. The output is bound to `name` for later steps. |
| `run` | `{ "run": "actionName", "with": value, "as": name }` | Run another action in this definition, or `partName.actionName` for an exported action of a part. |
| `code` | `{ "code": "moduleName", "with": value, "as": name }` | Run a sandboxed code module. |
| `send` | `{ "send": "eventName", "to": "flowName", "key": value, "with": value }` | Send an event to a flow instance. `key` is required for collection flows. |
| `emit` | `{ "emit": "eventName", "with": value }` | Raise an app event that rules can trigger on and parent definitions and agents can observe. |
| `if` | `{ "if": expression, "then": [steps], "else": [steps] }` | Branch. `else` is optional. |
| `each` | `{ "each": expression, "as": name, "do": [steps] }` | Run steps once per element of a finite list. Without `as` the element is `item`, which hides any outer `item` for the body; `index` is also in scope. |
| `return` | `{ "return": value }` | End the action with an output. |
| `fail` | `{ "fail": "code", "message": value }` | End the action with an error. |

**Write targets.** The path of `set`, `append`, `remove` and `patch` MUST start with `state.` followed by the name of a stored entry. Writing to a derived or sourced entry is a load-time error (`state.readonly`). `set` on a nested path creates missing intermediate objects, and fails with `state.invalidValue` if an intermediate value exists and is not an object. In the steps of a collection flow (a transition's `do` and a state's `enter` and `exit`), `item` is also a write target and writes through to the element (section 10).

`call`, `run` and `code` steps MAY carry `onError`: an array of steps that runs if the step fails, with `error` (`{ "code", "message" }`) in scope. Without `onError`, a failed step fails the action.

### 8.2 Execution semantics

- **Scope.** Expressions in an action's steps see `state`, `sources`, `input`, `env`, `user`, `flows`, `parts`, `capabilities` and local names bound by `as` (section 3.4). The steps of a rule, a flow or a visual handler see `event` in place of `input`. An action run from such steps receives only what the `run` step's `with` passes.
- **Transaction.** State writes made by an action are applied atomically when the outermost action completes. Steps see their own pending writes. If the action fails, its writes are discarded. Outside effects (capability calls) that already happened are not undone; they are recorded in the audit log.
- **Only the definition runs.** A host MUST execute only steps, bindings and expressions that are part of the loaded definition. A surface names a handler or a binding by its location in the definition and supplies data for its scope; it never supplies steps.
- **Events.** An app event raised by `emit`, an `action:<name>` completion and a `flow:<name>` transition are delivered only if the transaction that raised them commits.
- **Termination.** There are no unbounded loops. `each` iterates a finite list. `run` MUST NOT recurse: the static call graph of actions MUST be acyclic, which is a load-time check.
- **Effectful functions.** `random()` and `uuid()` are available only in step expressions, never in `derive`, guards or view bindings. Time comes from `env.now`, which is fixed for the duration of an action.

## 9. Rules

```json
"rules": {
  "celebrateGoal": {
    "description": "When savings reach the goal, send a congratulation.",
    "when": { "becomes": "state.saved >= state.goal" },
    "if": "state.goal > 0",
    "do": [ { "call": "notify.send", "with": { "title": "Goal reached", "body": "=`You saved ${state.saved}`" } } ]
  }
}
```

`when` holds exactly one trigger:

| Trigger | Fires |
| --- | --- |
| `{ "becomes": expression }` | When the expression changes from not-true to `true` (edge-triggered). It does not fire at load if already true, unless `"initial": true` is set beside it. |
| `{ "changes": path }` | When the value at a state path changes. `event` is `{ "previous", "current" }`. |
| `{ "event": name }` | On an app event raised by `emit`, a capability event `alias.event`, an action completion `action:name`, a flow transition `flow:name`, or a part's exported event `part.name`. `event` is the payload. |
| `{ "every": duration }` | Repeatedly at an ISO 8601 interval while the app is active. |
| `{ "lifecycle": "install" \| "open" \| "close" }` | At that point in the app's life. |

`if` is an optional *expression* guard. `do` is an array of steps, run as an anonymous internal action with the same semantics as section 8.2. Rules run as the app principal, on behalf of the user whose state they act on: inside a rule `user.kind` is `app` and `user.roles` is empty. When several sessions share an app instance, a rule fires only in the session whose write or event triggered it; the other sessions receive the resulting state.

- A rule with an `every` trigger runs only while a surface is active, unless the app holds a grant on a capability whose contract declares the `background` trait. Unattended execution is an outside effect and is permissioned like one.
- Hosts MUST bound rule cascades (a rule's writes triggering further rules). The limit is 16 levels; exceeding it fails the originating action with `rule.cascade`.
- Hosts MAY enforce a minimum interval for `every`. A host that renders a visual surface SHOULD support intervals down to 16 ms.

## 10. Flows

A flow is a finite state machine. Use one when a process has named stages and only certain moves between them are legal.

```json
"flows": {
  "approval": {
    "description": "Purchase requests move from draft through manager and finance review.",
    "over": { "collection": "state.requests", "key": "id", "field": "status" },
    "initial": "draft",
    "states": {
      "draft": {
        "on": { "submit": [ { "to": "managerReview", "if": "item.amount > 500" }, { "to": "approved" } ] }
      },
      "managerReview": {
        "description": "Waiting for the requester's manager.",
        "on": {
          "approve": { "to": "financeReview", "allow": "'manager' in user.roles" },
          "reject":  { "to": "rejected", "allow": "'manager' in user.roles", "do": [ { "patch": "item", "with": { "rejectedBy": "=user.id" } } ] }
        },
        "after": { "P3D": { "to": "escalated" } }
      },
      "financeReview": { "on": { "approve": { "to": "approved", "allow": "'finance' in user.roles" }, "reject": { "to": "rejected", "allow": "'finance' in user.roles" } } },
      "escalated": { "on": { "approve": { "to": "financeReview", "allow": "'director' in user.roles" } } },
      "approved": { "final": true },
      "rejected": { "final": true }
    }
  }
}
```

- Without `over`, the flow is a **singleton**: one instance per app, current state readable as `flows.<name>.state`.
- With `over`, there is one instance **per element** of a stored list. `collection` is a *path* to that list, `key` names the element's identity field and `field` names the element field that holds the current flow state; all three are required. Elements appended without that field start in `initial`. In transitions, `item` is the element, and steps may write to it (`{ "patch": "item", "with": {...} }`).
- `states.<s>.on.<event>` is a transition or an ordered array of transitions; the first whose `if` is true (or absent) is taken. A transition has `to` (required), `if` (*expression*), `allow` (*expression* guard; failing it is `flow.forbidden`, while a false `if` just moves on to the next candidate), and `do` (steps).
- `enter` and `exit` are optional step arrays on a state. Order on a transition: source `exit`, transition `do`, state change, target `enter`. All run in one transaction.
- `after` maps an ISO 8601 duration to a transition taken if the instance stays in the state that long. Like `every`, timers that must fire while no surface is active need a `background` grant. The transition is taken once per flow instance, however many sessions have the app open.
- An event sent to an instance whose current state has no transition for it fails with `flow.noTransition`.
- `final: true` marks a state with no outgoing transitions.
- Every transition raises the app event `flow:<name>` with `{ "from", "to", "event", "key" }`.

## 11. Code

Code is the last resort, for logic that expressions, steps, rules and flows cannot express.

```json
"code": {
  "scoreWord": {
    "description": "Scores a word by letter rarity and length.",
    "runtime": "js",
    "input": { "word": { "type": "string" } },
    "output": "integer",
    "source": "export default function ({ word }) { return word.length * 2; }",
    "limits": { "timeMs": 50, "memoryMb": 16 }
  }
}
```

- A module is a **pure function** from input to output. It has no ambient authority: no network, storage, clock, randomness, timers or host objects. Anything it needs is passed in `input`. It cannot call capabilities.
- `runtime` is `js` (an ECMAScript module whose default export is the function) or `wasm` (reserved in 0.1).
- `source` holds the module text inline. `module` MAY be used instead: `{ "uri", "digest" }`.
- Hosts MUST run code in an isolated sandbox, MUST enforce `limits` (defaults: 100 ms, 32 MB), and MUST require a grant naming the module (section 6). Hosts MAY decline to support code at all; a definition that uses code on such a host fails resolution for the steps that need it (section 14).
- Input and output are validated against their declared types and copied by value across the sandbox boundary as plain JSON data. A result that holds anything else (a function, `undefined`, a class instance, a non-finite number, a cycle) fails with `code.failed`.
- `limits` cover everything the module does: evaluating it, the call, any promise it returns and copying the result. A returned promise is awaited; one that cannot settle fails with `code.failed`. A host MAY cap the limits a module asks for.
- A module has no time zone: dates behave as UTC.

## 12. Surfaces

A surface is a projection of the kernel. Surfaces hold no logic of their own: event handlers on a visual node are steps with the same semantics as an action body, and SHOULD be a single `run` step in anything but trivial cases.

A surface exists only if its key is present. `"agent": {}` is a complete agent surface.

### 12.1 Agent surface

```json
"surfaces": {
  "agent": {
    "instructions": "Use setGoal before logging deposits. Amounts are in the user's currency.",
    "tools": { "include": ["setGoal", "logDeposit"], "describe": { "setGoal": "Set the savings target in whole currency units." } },
    "resources": { "include": ["goal", "saved", "remaining"] },
    "events": { "include": ["goalReached"] }
  }
}
```

- **Tools.** Every non-`internal` action is a tool: its name, `description`, `input` and `output` are the tool's schema. `tools.include` or `tools.exclude` narrows the set; a surface gives one or the other, not both. `describe` overrides a description for agent readers.
- **Resources.** Every state entry that is not `sensitive` is a readable resource with its type and description. `resources.include` or `resources.exclude` narrows the set in the same way, and `include` is the only way to expose a `sensitive` entry.
- **Events.** App events listed are observable by agents (as notifications or subscriptions, depending on the adapter), while the agent holds access to the app. An agent learns an event's name and time. Access grants in 0.1 do not name events, so a host SHOULD withhold event payloads from agents; an agent reads what changed through the resources it has access to.
- **Discovery.** A host MUST be able to produce, for any loaded app, a machine-readable **manifest**: the app's `id`, `version`, `meta`, instructions, tools with input and output schemas, resources with types, events, and the grants the app holds. This is how agents discover what an app can do. Adapters map the manifest onto concrete protocols (for example MCP tools and resources). An app that declares no `agent` surface exposes no tools, resources or events to agents; its manifest still carries its identity, `meta` and grants.
- An agent invoking a tool is subject to the action's `allow` and `confirm`, and to the agent's own access to that action (section 6.1).
- **Least privilege.** A host SHOULD show an agent only the tools and resources its access covers. A refusal MUST NOT tell an agent whether a name exists: an unknown name, an `internal` action, a name the surface does not expose and a name the agent's access does not cover are refused alike. Change notices reach an agent only for resources it may read.

### 12.2 Visual surface

```json
"surfaces": {
  "visual": {
    "start": "home",
    "views": {
      "home": {
        "title": "Trip Savings",
        "body": {
          "control": "core:stack",
          "children": [
            { "control": "core:progress", "props": { "value": "=state.saved", "max": "=state.goal", "label": "Saved so far" } },
            { "control": "core:numberInput", "props": { "label": "New goal" }, "bind": { "value": "state.draftGoal" } },
            { "control": "core:button", "props": { "label": "Update goal" }, "on": { "press": { "run": "setGoal", "with": { "amount": "=state.draftGoal" } } } },
            { "control": "core:list", "props": { "items": "=state.deposits", "itemKey": "id" },
              "slots": { "item": { "control": "core:text", "props": { "value": "=item.memo" } } } },
            { "control": "core:badge", "each": { "in": "state.milestones", "as": "m", "key": "m.id" }, "props": { "label": "=m.name" } }
          ]
        }
      }
    }
  }
}
```

A **view** has an optional `title` (dynamic value), optional `input` (field map; values are passed on navigation and visible as `view.<name>`), and a `body` node. `start` names the first view.

A **node** is one of:

- A control node: `{ "control": "alias:name", ... }`.
- A part node: `{ "part": "partName", "view": "viewName" }`, which embeds an exported view of a part. It MAY also carry `id` and `when`, and nothing else.

Control node fields:

| Field | Meaning |
| --- | --- |
| `control` | `alias:name` of a control contract. Required. |
| `id` | Optional name, unique within the view. Gives the node a stable address for edits and tests. |
| `props` | Object of prop name to dynamic value, matching the contract's props. |
| `bind` | Object of bindable prop name or output name to a state *path*. For a bindable prop the binding is two-way: the control shows the value and writes user input back. For an output the control only writes. The target MUST be stored state. A bound prop counts as supplied when the contract marks it required. |
| `on` | Object of event name to a step or an array of steps. `event` holds the control event's payload. |
| `children` | Array of nodes, for controls whose contract accepts children. |
| `slots` | Object of slot name to a node, for controls with named template regions. The variables a slot's template can read are declared by the contract, not by the node. |
| `when` | *Expression*. The node exists only while it is `true`. |
| `each` | `{ "in": expression, "as": name, "key": expression }`. Repeats the node itself once per element. `as` defaults to `item`; `index` is in scope. `key` is optional and gives elements a stable identity across updates. To feed a list-like control, pass the list as a prop instead. |
| `fallback` | A node used instead if the host cannot provide the control (section 14). |

Navigation is a built-in step available only in visual handlers, including steps nested inside them: `{ "navigate": "viewName", "with": value }` and `{ "navigate": "back" }`. No view may be named `back`.

Props that a contract marks `remote` are subject to the egress rule in section 6.3.

The definition never specifies pixels, coordinates, fonts or colors. Layout intent is expressed through layout controls (stack, grid, group) and their props (`direction`, `gap` as a named size, `emphasis`), which the host and design system realize.

### 12.3 Voice surface

```json
"voice": {
  "greeting": "=`You have saved ${state.saved} of ${state.goal}.`",
  "intents": {
    "logDeposit": { "action": "logDeposit", "examples": ["I saved {amount} dollars", "add {amount} to savings"], "reply": "=`Added. ${state.remaining} to go.`" }
  }
}
```

An intent maps example utterances with `{slot}` placeholders onto an action's input. The voice surface is experimental in 0.1; its shape may change.

### 12.4 Design systems

A design system is a separately versioned document referenced from `uses.design`. It supplies **tokens** (named colors, type styles, spacing, motion), **variants** (named prop presets for controls), and MAY reference a catalog of custom controls. For agent surfaces it MAY supply naming and error-message conventions. Definitions refer to tokens and variants by name only (`"variant": "primary"`, `"gap": "medium"`), so swapping the design system restyles every app that references it. A design system MAY restyle any control but MUST NOT change a control's contract (props, events, accessibility role). The design system document format is specified in `contracts.md`.

## 13. Parts: building apps from apps

```json
"uses": { "definitions": { "budgetApp": { "id": "com.example.budget", "version": "^1.2.0" } } },
"parts": {
  "budget": {
    "definition": "budgetApp",
    "with": { "goal": "=state.tripCost" },
    "capabilities": { "bank": "bank" },
    "grants": { "readSavings": { "rate": { "count": 4, "per": "P1D" } } }
  }
}
```

The included definition declares what it offers in its own `exports`:

```json
"exports": {
  "inputs":  { "goal": "state.goal" },
  "state":   ["saved", "remaining"],
  "actions": ["logDeposit"],
  "events":  ["goalReached"],
  "views":   ["summary"]
}
```

- **Encapsulation.** A parent sees only what a part exports: `parts.budget.state.remaining` in expressions, `{ "run": "budget.logDeposit" }` in steps, `{ "event": "budget.goalReached" }` in rule triggers, `{ "part": "budget", "view": "summary" }` in views. Everything else is private.
- **Inputs.** `exports.inputs` maps an input name to a stored state *path* in the part. The parent's `with` drives it reactively: the part's value follows the parent's expression, and the part can no longer write it.
- **State.** Each part instance has its own isolated state. Nothing is shared implicitly. A definition MAY be included more than once under different part names.
- **Capabilities.** `parts.<name>.capabilities` maps each of the part's capability aliases to one of the parent's. Contracts MUST be compatible: the same catalog id and contract name, at the same major version. Unmapped part capabilities are bound by the host as if the part were standalone.
- **Grants.** A part's grant requests become part of the parent's and are shown to the approver as such, attributed to the part. `parts.<name>.grants` MAY attenuate a request (an additional `where`, which is combined with the part's own by logical and, a lower `rate`, a shorter `duration`, fewer `scopes`) or decline it with `false`. A parent can never widen what a part requested, and a part can never exercise more than the parent holds.
- **Versions.** A part is resolved by its semver range, and by `digest` when given. Two parts MAY resolve to different versions of the same definition; instances are independent.
- **Limits.** The include graph MUST be acyclic and MUST NOT be more than 8 levels deep, a depth every host supports.

## 14. Resolution and graceful degradation

Before running a definition, a host **resolves** it and produces a **resolution report**: for every catalog, control, capability, part, surface, grant and code module, one of `satisfied`, `degraded` (with a note on what differs) or `missing`.

- A missing `required` capability, a declined `required` grant, or an unresolvable part fails the load.
- A missing optional capability leaves `capabilities.<alias>.available` as `false`. Calls to it fail with `capability.unavailable`.
- A missing control is replaced by the node's `fallback` if present, otherwise by the control contract's declared degradation, otherwise by a host placeholder that shows the node's accessible label. The app still loads.
- A host that lacks a whole surface simply does not serve it. The kernel is unaffected.
- The report MUST be available to the user and to agents that hold access to the app. For an agent that does not hold full access, a host MAY reduce it to the name and status of each item.

## 15. Inspection, explanation and audit

- **Explain.** A host MUST be able to render any definition as plain language without running it: what the app holds, each action, each rule as "When ..., then ...", each flow's stages and moves, each capability and each grant request with its reason and limits. The rendering is derived from structure plus `description` and `reason` text. It is deterministic, so two people looking at the same definition see the same explanation. An explanation is meant to be shown and passed on, so it MUST NOT print a value written in the definition for an entry marked `sensitive`. It describes the whole definition, so a host SHOULD give it only to principals that hold full access to the app or hold the definition itself.
- **Audit.** A host MUST record, per app instance: every action invocation (principal, surface, input, outcome), every capability operation (grant used, outcome), every code run, every rule firing and flow transition (with a reference to the record that caused it), and every grant issue, delegation, denial and revocation. `sensitive` values are redacted, and so is any recorded input, output or error message computed from one. The record MUST be readable by the app's user, and by agents that hold access to it. An agent reads in full only the records of its own invocations, whose input it supplied and whose output it received. The other records it may see, which are those its invocations caused and, for an agent with full access, every record of the instance, are given in outline: what happened, when, and to which action, rule, flow or operation, without inputs, outputs or messages.
- **Why.** From any audit record, a user MUST be able to walk the cause chain back to the principal action or trigger that started it.

## 16. Versioning, identity and history

- **Spec version.** `oad` is `MAJOR.MINOR`. A host that supports `0.x` MUST reject documents with a higher minor unless it declares support for it. From 1.0 on, minor versions only add; a 1.2 host runs any 1.x document, ignoring nothing silently: unknown constructs are reported as `degraded` or `missing` in the resolution report.
- **Definition version.** Semver. Removing or renaming an export, action, action input field or agent-exposed state entry is a breaking change and requires a major bump.
- **Digest.** The digest of a document is `sha256-` followed by the base64url (no padding) SHA-256 of its canonical JSON form (RFC 8785, JCS). Digests pin exact content in `uses.definitions`, `meta.derivedFrom`, catalogs and history.
- **History.** A definition does not carry its own change log. History is a sidecar document (`*.oad.history.json`) of the form `{ "oadHistory": "0.1", "id", "base", "entries" }`, where `id` is the definition's id and `entries` is an ordered list of `{ "version", "at", "by": { "kind": "person" | "agent", "id" }, "intent", "patch", "digest" }`. `at` is a UTC `datetime` written with `Z`, `patch` is an RFC 6902 JSON Patch from the previous entry's document, `intent` is the request that led to the change, in the requester's words, and `digest` is the digest of the document after the patch. `base` is optional: `{ "version", "digest" }` of the document the first patch applies to. Without `base`, the first patch applies to the empty object, so the history rebuilds the definition from nothing. A history with a `base` can be replayed only by someone who also holds that base document, which the sidecar does not carry; a tool that starts a history for an existing definition SHOULD therefore omit `base` and record the whole definition as the first entry. Edits are undone one at a time by replaying the history up to the entry before; a JSON Patch alone does not carry the values it removed. Keeping it beside the file keeps the definition small and lets a definition be shared without its past.
- **Signatures.** Detached signatures over the digest are carried in a sidecar and are specified in `contracts.md` together with catalog signing.

## 17. Errors

Failures carry a stable `code` and a human-readable `message`. Codes defined here:

`action.forbidden`, `action.invalidInput`, `action.failed`, `grant.denied`, `grant.expired`, `grant.rateLimited`, `capability.unavailable`, `capability.failed`, `code.unsupported`, `code.limit`, `code.failed`, `flow.forbidden`, `flow.noTransition`, `rule.cascade`, `state.conflict`, `state.readonly`, `state.invalidValue`, `egress.denied`, `expression.syntax`, `expression.error`, `resolution.failed`.

Expression errors are contained where they occur: a failing `derive` yields `null` and a diagnostic; a failing guard (`allow`, `if`, `when`, `where`) counts as not-true and produces a diagnostic; a failing expression in a step fails the step.

## 18. Conformance

A **conforming definition** validates against the 0.1 JSON Schema and passes the semantic checks in this document (references resolve, names are unique and well-formed, expressions parse, derived state and the action call graph are acyclic, every capability operation used has a scope covered by some grant request, every code module has a grant request).

A **conforming host** loads conforming definitions, produces resolution reports, enforces grants as in section 6, implements execution semantics as in sections 7 to 11, and provides explanation and audit as in section 15. A host declares which surfaces and code runtimes it supports. Conformance fixtures live in `conformance/0.1/`.
