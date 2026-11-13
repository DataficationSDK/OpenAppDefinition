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
- Names (keys of `state`, `actions`, `rules`, `flows`, `code`, `capabilities`, `grants`, `parts`, `types`, `roles`, views, and catalog or definition aliases) MUST match `^[a-z][a-zA-Z0-9]*$`. Type names in `types` MUST match `^[A-Z][a-zA-Z0-9]*$`.
- Unknown top-level keys are an error, except keys under `extensions`, which is an object keyed by a reverse-DNS namespace (`"com.vendor.feature": {...}`). Hosts MUST ignore extension namespaces they do not understand.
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
| `meta` | `name` (required), `description` (required), and optional `authors` (array of strings), `license` (SPDX expression), `tags`, `icon`, `homepage`, `derivedFrom` (`{ "id", "version", "digest" }`, set when a definition is forked or remixed). |

### 3.2 Values and expressions

Many fields accept a **dynamic value**: a JSON value that may contain expressions.

- A string that starts with `=` is an expression. `"=state.goal - state.saved"` evaluates to a number.
- A string that starts with `==` is a literal string starting with a single `=` (the first `=` is removed).
- Any other JSON value is a literal. Objects and arrays are walked recursively, so `{ "amount": "=input.amount", "note": "Deposit" }` is a dynamic value.

Some fields are **always expressions** and are written without the leading `=`: `derive`, `when`, `if`, `allow`, `where`, `becomes`, `each.in` and the other fields this document marks as *expression*. Some fields are **paths**: a dotted reference to a writable location, such as `state.form.amount`. Paths are written without `=` and are marked *path*.

The expression language is defined in `expressions.md`. In short: it uses a subset of the syntax of the Common Expression Language (CEL) plus template strings (`` `Saved ${state.saved}` ``), is side-effect free, has no loops or recursion beyond bounded macros over finite lists, and always terminates.

### 3.3 Types

A **type reference** is either a string shorthand or a JSON Schema object.

- Shorthand primitives: `string`, `number`, `integer`, `boolean`, `date` (ISO 8601 calendar date), `datetime` (ISO 8601 UTC timestamp), `duration` (ISO 8601 duration), `any`.
- A name defined in `types`: `Transaction`.
- Suffix `[]` for a list and `?` for nullable, list first: `Transaction[]`, `string?`, `number[]?`.
- A JSON Schema object (2020-12) restricted to: `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, `format`, `minimum`, `maximum`, `minLength`, `maxLength`, `pattern`, `default`, `description`, `title`, and `$ref` of the form `#/types/Name`.

`types` is an object of type name to JSON Schema object.

A **field map** describes named inputs. It is used for action input, capability operation input, control props and capability config:

```json
{ "amount": { "type": "number", "description": "Amount saved", "required": true, "default": null } }
```

`type` is required. `required` defaults to `true`. A field with a `default` is not required.

## 4. Uses: catalogs, definitions, design

```json
"uses": {
  "catalogs": {
    "core": { "id": "org.openappdefinition.core", "version": "^0.1.0" }
  },
  "definitions": {
    "budgetApp": { "id": "com.example.budget", "version": "^1.2.0", "digest": "sha256-..." }
  },
  "design": { "id": "com.example.brand", "version": "^2.0.0" }
}
```

- `catalogs` maps a local alias to a catalog `id` and a semver range. Controls and capability contracts are referenced as `alias:contractName` (`core:list`).
- `definitions` maps a local alias to another definition, by `id` and semver range. `digest` is optional and pins exact content (section 16). `source` is an optional URI hint for where to fetch it.
- `design` optionally references a design system (section 12.4).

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
    "where": "input.accountKind == 'savings'",
    "rate": { "count": 24, "per": "P1D" },
    "duration": "P90D",
    "required": true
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
| `where` | *Expression* over `input` (the operation input). A call is permitted only if it evaluates to `true`. Optional. |
| `rate` | `{ "count", "per" }` with an ISO 8601 duration. Optional. |
| `duration` | Longest lifetime requested for the issued grant. Optional; hosts MAY shorten it. |
| `required` | Default `true`. When `false`, the app loads if the request is declined, and operations it would have covered fail with `grant.denied`. |

Enforcement rules:

1. A host MUST refuse a capability operation unless an issued, unexpired, unrevoked grant held by the app covers the operation's scope, satisfies `where`, and is within `rate`.
2. A host MUST refuse to run a code module without an issued grant naming it.
3. The definition's requests are an upper bound. A host MUST NOT issue the app more than it requested.
4. Issued grants are scoped, time-limited and revocable. Revocation takes effect before the next operation.

### 6.1 Principals and delegation

A **principal** is a person, an agent or an app. Expressions see the acting principal as `user`: `{ "id", "kind": "person" | "agent" | "app", "roles": [...], "onBehalfOf": principal or null }`.

Delegation is **attenuation only**. A principal MAY delegate a grant it holds to another principal, and the derived grant MUST have: scopes that are a subset of the parent's, an expiry no later than the parent's, and constraints (`where`, `rate`) no looser than the parent's. Revoking a grant revokes everything derived from it. A host MUST record the delegation chain and MUST be able to show it.

To **use an app**, a principal needs access to its actions. A person who installs an app holds access to all of them. That person MAY delegate access to an agent for a subset of actions, optionally time-limited. When an agent builds an app for another agent, the grants the new app requests MUST be approved by a principal that itself holds them and is allowed to delegate them, so approval always traces back to a person or organization policy.

## 7. State

```json
"state": {
  "goal":      { "type": "number", "initial": 5000, "description": "Savings target" },
  "deposits":  { "type": "Transaction[]", "source": { "call": "bank.listTransactions", "with": { "since": "=state.startDate" }, "refresh": { "every": "PT1H", "on": ["open"] } } },
  "saved":     { "type": "number", "derive": "sum(state.deposits.map(d, d.amount))" },
  "remaining": { "type": "number", "derive": "state.goal - state.saved" }
}
```

Each entry is exactly one of three kinds:

- **Stored**: has `initial` (a dynamic value evaluated once, with `env` in scope) or no kind key at all (starts as `null`). Written by steps and by two-way bindings.
- **Derived**: has `derive` (*expression*). Recomputed when any value it reads changes. Read-only. Derived values MUST NOT form a cycle; this is a load-time error.
- **Sourced**: has `source`. The value is the output of a capability operation, re-read per `refresh` (`every`: ISO duration; `on`: any of `open`, `change` (when a `with` dependency changes), or a capability event name `alias.event`). Read-only. While loading, or after a failed read, the previous value is kept. `state.$meta.<name>` exposes `{ "status": "idle" | "loading" | "ready" | "error", "error", "updatedAt" }` for every sourced entry.

Common fields:

| Field | Meaning |
| --- | --- |
| `type` | Type reference. Required. |
| `description` | Recommended. |
| `scope` | Where a stored value lives: `session` (gone when the app closes), `device`, `user` (default; follows the user across devices), `shared` (one value for all users of this app instance). |
| `sensitive` | Default `false`. When `true`, the host MUST redact the value in audit records and MUST NOT expose it on an agent surface unless explicitly listed there. |
| `conflict` | For `user` and `shared` scope, how concurrent or offline writes resolve: `lastWrite` (default), `merge` (lists merge by element key, objects by field), or `reject` (a stale write fails with `state.conflict`). `key` names the element key field for list merges. |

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
| `confirm` | Default `false`. When `true`, the host MUST obtain confirmation from a person before running it when the caller is an agent, and SHOULD when the caller is a person. |
| `internal` | Default `false`. When `true`, the action is callable only from steps inside this definition, never from a surface or a parent. |
| `steps` | Array of steps. Required. |

### 8.1 Steps

A step is an object whose **first key** names its kind. Steps run in order.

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
| `each` | `{ "each": expression, "as": name, "do": [steps] }` | Run steps once per element of a finite list. `name` defaults to `item`; `index` is also in scope. |
| `return` | `{ "return": value }` | End the action with an output. |
| `fail` | `{ "fail": "code", "message": value }` | End the action with an error. |

`call`, `run` and `code` steps MAY carry `onError`: an array of steps that runs if the step fails, with `error` (`{ "code", "message" }`) in scope. Without `onError`, a failed step fails the action.

### 8.2 Execution semantics

- **Scope.** Expressions in steps see `state`, `input`, `env`, `user`, `flows`, `parts`, `capabilities`, `event` (when triggered by a rule or flow), and local names bound by `as`. Local names MUST NOT shadow these root names.
- **Transaction.** State writes made by an action are applied atomically when the outermost action completes. Steps see their own pending writes. If the action fails, its writes are discarded. Outside effects (capability calls) that already happened are not undone; they are recorded in the audit log.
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
| `{ "event": name }` | On an app event raised by `emit`, a capability event `alias.event`, an action completion `action:name`, or a part's exported event `part.name`. `event` is the payload. |
| `{ "every": duration }` | Repeatedly at an ISO 8601 interval while the app is active. |
| `{ "lifecycle": "install" \| "open" \| "close" }` | At that point in the app's life. |

`if` is an optional *expression* guard. `do` is an array of steps, run as an anonymous internal action with the same semantics as section 8.2. Rules run as the app principal, on behalf of the user whose state they act on.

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
- With `over`, there is one instance **per element** of a stored list. `key` names the element's identity field and `field` names the element field that holds the current flow state. Elements appended without that field start in `initial`. In transitions, `item` is the element.
- `states.<s>.on.<event>` is a transition or an ordered array of transitions; the first whose `if` is true (or absent) is taken. A transition has `to` (required), `if` (*expression*), `allow` (*expression* guard; failing it is `flow.forbidden`, while a false `if` just moves on to the next candidate), and `do` (steps).
- `enter` and `exit` are optional step arrays on a state. Order on a transition: source `exit`, transition `do`, state change, target `enter`. All run in one transaction.
- `after` maps an ISO 8601 duration to a transition taken if the instance stays in the state that long. Like `every`, timers that must fire while no surface is active need a `background` grant.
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
- Input and output are validated against their declared types and copied by value across the sandbox boundary.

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

- **Tools.** Every non-`internal` action is a tool: its name, `description`, `input` and `output` are the tool's schema. `tools.include` or `tools.exclude` narrows the set. `describe` overrides a description for agent readers.
- **Resources.** Every state entry that is not `sensitive` is a readable resource with its type and description. `resources.include` or `resources.exclude` narrows the set, and `include` is the only way to expose a `sensitive` entry.
- **Events.** App events listed are observable by agents (as notifications or subscriptions, depending on the adapter).
- **Discovery.** A host MUST be able to produce, for any loaded app, a machine-readable **manifest**: the app's `id`, `version`, `meta`, instructions, tools with input and output schemas, resources with types, events, and the grants the app holds. This is how agents discover what an app can do. Adapters map the manifest onto concrete protocols (for example MCP tools and resources).
- An agent invoking a tool is subject to the action's `allow` and `confirm`, and to the agent's own access to that action (section 6.1).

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
            { "control": "core:list", "each": { "in": "state.deposits", "as": "d", "key": "d.id" },
              "slots": { "item": { "control": "core:text", "props": { "value": "=d.memo" } } } }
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
- A part node: `{ "part": "partName", "view": "viewName" }`, which embeds an exported view of a part.

Control node fields:

| Field | Meaning |
| --- | --- |
| `control` | `alias:name` of a control contract. Required. |
| `id` | Optional name, unique within the view. Gives the node a stable address for edits and tests. |
| `props` | Object of prop name to dynamic value, matching the contract's props. |
| `bind` | Object of bindable prop name to a state *path*. Two-way: the control shows the value and writes user input back. The target MUST be stored state. |
| `on` | Object of event name to a step or an array of steps. `event` holds the control event's payload. |
| `children` | Array of nodes, for controls whose contract accepts children. |
| `slots` | Object of slot name to a node, for controls with named template regions. Slot scope variables are declared by the contract. |
| `when` | *Expression*. The node exists only while it is `true`. |
| `each` | `{ "in": expression, "as": name, "key": expression }`. Repeats the node per element. `as` defaults to `item`; `index` is in scope. |
| `fallback` | A node used instead if the host cannot provide the control (section 14). |

Navigation is a built-in step available only in visual handlers: `{ "navigate": "viewName", "with": value }` and `{ "navigate": "back" }`.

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
- **Capabilities.** `parts.<name>.capabilities` maps each of the part's capability aliases to one of the parent's. Contracts MUST be compatible. Unmapped part capabilities are bound by the host as if the part were standalone.
- **Grants.** A part's grant requests become part of the parent's and are shown to the approver as such, attributed to the part. `parts.<name>.grants` MAY attenuate a request (tighter `where`, lower `rate`, shorter `duration`, fewer `scopes`) or decline it with `false`. A parent can never widen what a part requested, and a part can never exercise more than the parent holds.
- **Versions.** A part is resolved by its semver range, and by `digest` when given. Two parts MAY resolve to different versions of the same definition; instances are independent.
- **Limits.** The include graph MUST be acyclic. Hosts MUST support a depth of at least 8.

## 14. Resolution and graceful degradation

Before running a definition, a host **resolves** it and produces a **resolution report**: for every catalog, control, capability, part, surface, grant and code module, one of `satisfied`, `degraded` (with a note on what differs) or `missing`.

- A missing `required` capability, a declined `required` grant, or an unresolvable part fails the load.
- A missing optional capability leaves `capabilities.<alias>.available` as `false`. Calls to it fail with `capability.unavailable`.
- A missing control is replaced by the node's `fallback` if present, otherwise by the control contract's declared degradation, otherwise by a host placeholder that shows the node's accessible label. The app still loads.
- A host that lacks a whole surface simply does not serve it. The kernel is unaffected.
- The report MUST be available to the user and to agents.

## 15. Inspection, explanation and audit

- **Explain.** A host MUST be able to render any definition as plain language without running it: what the app holds, each action, each rule as "When ..., then ...", each flow's stages and moves, each capability and each grant request with its reason and limits. The rendering is derived from structure plus `description` and `reason` text. It is deterministic, so two people looking at the same definition see the same explanation.
- **Audit.** A host MUST record, per app instance: every action invocation (principal, surface, input, outcome), every capability operation (grant used, outcome), every code run, every rule firing and flow transition (with a reference to the record that caused it), and every grant issue, delegation, denial and revocation. `sensitive` values are redacted. The record MUST be readable by the app's user, and by agents that hold access to it.
- **Why.** From any audit record, a user MUST be able to walk the cause chain back to the principal action or trigger that started it.

## 16. Versioning, identity and history

- **Spec version.** `oad` is `MAJOR.MINOR`. A host that supports `0.x` MUST reject documents with a higher minor unless it declares support for it. From 1.0 on, minor versions only add; a 1.2 host runs any 1.x document, ignoring nothing silently: unknown constructs are reported as `degraded` or `missing` in the resolution report.
- **Definition version.** Semver. Removing or renaming an export, action, action input field or agent-exposed state entry is a breaking change and requires a major bump.
- **Digest.** The digest of a document is `sha256-` followed by the base64url (no padding) SHA-256 of its canonical JSON form (RFC 8785, JCS). Digests pin exact content in `uses.definitions`, `meta.derivedFrom`, catalogs and history.
- **History.** A definition does not carry its own change log. History is a sidecar document (`*.oad.history.json`) of ordered entries: `{ "version", "at", "by": { "kind": "person" | "agent", "id" }, "intent", "patch", "digest" }` where `patch` is an RFC 6902 JSON Patch from the previous version and `intent` is the request that led to the change, in the requester's words. Applying inverse patches undoes AI edits one at a time. Keeping it beside the file keeps the definition small and lets a definition be shared without its past.
- **Signatures.** Detached signatures over the digest are carried in a sidecar and are specified in `contracts.md` together with catalog signing.

## 17. Errors

Failures carry a stable `code` and a human-readable `message`. Codes defined here:

`action.forbidden`, `action.invalidInput`, `action.failed`, `grant.denied`, `grant.expired`, `grant.rateLimited`, `capability.unavailable`, `capability.failed`, `code.unsupported`, `code.limit`, `code.failed`, `flow.forbidden`, `flow.noTransition`, `rule.cascade`, `state.conflict`, `state.readonly`, `expression.error`, `resolution.failed`.

Expression errors are contained where they occur: a failing `derive` yields `null` and a diagnostic; a failing guard (`allow`, `if`, `when`, `where`) counts as not-true and produces a diagnostic; a failing expression in a step fails the step.

## 18. Conformance

A **conforming definition** validates against the 0.1 JSON Schema and passes the semantic checks in this document (references resolve, names are unique and well-formed, expressions parse, derived state and the action call graph are acyclic, every capability operation used has a scope covered by some grant request, every code module has a grant request).

A **conforming host** loads conforming definitions, produces resolution reports, enforces grants as in section 6, implements execution semantics as in sections 7 to 11, and provides explanation and audit as in section 15. A host declares which surfaces and code runtimes it supports. Conformance fixtures live in `conformance/0.1/`.
