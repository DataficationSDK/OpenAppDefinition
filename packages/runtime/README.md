# @openappdefinition/runtime

The host runtime of the OAD reference implementation. It loads a definition, resolves and binds what it uses, asks for and enforces grants, and runs its state, actions, rules, flows, code and parts. It knows nothing about rendering or wire protocols: renderers, agent adapters and hosts drive it through the `App` interface.

`src/` runs in browsers and Node alike. Everything that depends on time goes through an injected `Clock`, and everything random through an injected `RandomSource`, so a test can run an app for days of simulated time without sleeping.

```ts
import { Host, ManualClock, SeededRandom } from '@openappdefinition/runtime';

const host = new Host({ registry, providers, approver, clock: new ManualClock(), random: new SeededRandom(1) });
const loaded = await host.load(definition, { principal });
if (loaded.ok) {
  const app = loaded.app;
  await app.open('visual');
  const result = await app.invoke('setGoal', { amount: 500 }, { principal, surface: 'visual' });
}
```

## Who may call what

The `App` interface has three kinds of members.

- **For agents and any caller acting for a principal:** `invoke(action, input, ctx)` and `read(resource, ctx)`. They check the caller's access grants, the action's `allow` and `confirm`, and the agent surface's tool and resource lists. An agent adapter (MCP or any other protocol) must use only these two. An agent is held to the agent surface whatever `ctx.surface` it names. Its tools are the actions that are not `internal`, or exactly those in `tools.include`, and `tools.exclude` then removes from the result; its resources are the entries that are not `sensitive`, or exactly those in `resources.include` (the only way to expose a sensitive entry), and `resources.exclude` then removes from the result. When an agent may not use a name, the refusal does not say why (core.md section 12.1): an unknown name, an `internal` action, a name the agent surface does not expose (for a part: does not export) and a name the agent's access does not cover all give `action.forbidden` with one fixed message for actions and one for resources, recorded the same way. Persons and apps get the specific message.
- **For the visual surface, a person at the device:** `dispatch(pointer, ctx)` runs a visual handler and `write(pointer, value, ctx)` writes through a binding. Both name a place in the app's own definition by JSON Pointer: `dispatch` takes the pointer of the value under a node's `on/<event>`, and `write` the pointer of an entry of a node's `bind` map (two-way bindings and control outputs alike). The runtime takes the steps or the state path from its linked definition; the caller supplies only data for the scope (`event`, `view`, and `locals` for `item`, `index`, a node's `as` name and slot variables). Any other pointer, any steps, and any path are refused with `action.forbidden`. Both are refused unless `ctx.surface` is `visual`, the app declares a visual surface and this host serves it, and the principal is a person; agents and apps are refused whatever access they hold. The person then needs some valid access grant to dispatch, access to the entry's resource to write, and every `run` step in the handler is checked for access, `allow` and `confirm` as an invocation would be. A handler has no output: `dispatch` returns `{ ok, record }`. Audit records of both carry the pointer in `data.handler` or `data.bind`. For a part, use the part's `App` (`app.parts.<name>`) with pointers into the part's definition.
- **Host-internal, with no access checks:** `snapshot`, `subscribe`, `onEvent`, `evaluate`, `tryEvaluate` and `test`. They exist so the renderer can present the app to the person at the device, who already holds the app; they read state without asking who is reading, and an agent adapter must never expose them. `evaluate` returns `null` for a failure as well as for a value that is `null`; `tryEvaluate` returns `{ ok: true, value }` or `{ ok: false, error }` with the runtime's error code and message. Both record a diagnostic on failure, and both take `surface` in their scope to set `env.surface` (default `null`). Compiled values are cached by identity for objects, held weakly, and by text for strings, in a bounded cache, so a renderer that passes fresh objects keeps nothing alive. `egress(url)` is the renderer's check before loading a `remote` prop (below). `open`, `close`, `dispose`, `settled` and `diagnostics` are for the host.

## Modules

| Module | Responsibility |
| --- | --- |
| `host.ts` | `Host`: shared services (registry, providers, approver, storage, code runner, clock, randomness, grant store, audit log) and `load`. |
| `resolution.ts` | Loading: `check`, the tree of app nodes, provider binding, the resolution report, grant requests and approval, starting the kernel. |
| `compile.ts` | The compiled model of one definition: parsed expressions, dependency sets, derived order, rule and flow indexes. |
| `node.ts` | `AppNode`: one definition instance (root or part) with its committed state, bindings and storage bookkeeping. |
| `state.ts` | Layers (pending changes), views that read through them, and derived recomputation. |
| `kernel.ts` | One running instance for one session: the queue, units, cascades, commits, triggers, flush and persistence, sources, timers, lifecycle and changes from other sessions. |
| `steps.ts` | The step executor and `runAction`. |
| `flows.ts` | Flow transitions, `send` and `after`. |
| `gate.ts` | The single gate for outside effects: operations, capability events, code runs and egress. |
| `scope.ts` | Expression scopes and contained evaluation. |
| `fields.ts` | Field-map and type validation. |
| `timers.ts` | Timers gated on activity. |
| `queue.ts` | Serial execution and `settled()`. |
| `storage.ts`, `conflict.ts` | Versioned state storage and the pure conflict resolver. |
| `audit.ts` | Writing audit records into the grants package's log. |
| `app.ts` | The `App` interface over a kernel node. |
| `clock.ts`, `random.ts`, `time.ts`, `util.ts`, `errors.ts`, `principal.ts`, `types.ts` | Support. |

## Execution model

**One queue per instance.** All work on an app instance (the root and all its parts) runs one item at a time in arrival order. A queued item is a *unit*: an invocation, a visual handler, a binding write, a timer, a capability event, a source result, a lifecycle event, or a change saved by another session. Provider calls made to refresh sourced entries run outside the queue so a slow provider never blocks actions; their results come back as units. `settled()` resolves when nothing is queued, running or in flight.

**Transactions.** A unit runs its body in a transaction layer stacked on a cascade layer, which is stacked on committed state. Every write goes into the top layer, and every read goes through a `View` of the stack, so steps see their own pending writes and derived entries are recomputed from them. A nested `run` pushes a savepoint layer that is merged on success and dropped on failure (so `onError` sees a clean state). When an outermost unit fails, its layer is dropped and nothing it wrote remains; capability calls it already made stay in the audit log.

**Commit and rules.** When the body succeeds, its layer is committed into the cascade: inputs of parts are re-driven from their parents' `with`, collection flow bookkeeping is updated, and the changes are computed per node. Rules triggered by the commit (rising `becomes` edges, `changes`, and events raised by `emit`, `action:name`, `flow:name`, exported part events and capability events) are queued in the cascade one level deeper. Each queued rule runs as its own transaction and commits into the same cascade. Rules therefore run after the work that triggered them commits and before the next queued unit.

**Flush.** When no rule is left, the cascade is flushed: persisted entries are saved with the version they were based on (applying the entry's conflict policy if storage moved on), committed state is replaced, subscribers hear once per committed transaction, event listeners get the app events, and `after` timers and sourced entries are brought up to date. `onEvent` listeners receive every app event exactly as rules see it, in the order raised: `emit` events, `action:<name>` (`{ input, output }`) and `flow:<name>` (`{ from, to, event, key }`) of the app the listener is on, and a part's exported events on its parent as `<part>.<event>`. Capability events are not app events and are not told to listeners. A rule whose guard holds at a depth past 16 discards the whole cascade, so the originating unit fails with `rule.cascade`; a rejected save does the same with `state.conflict`. Listeners only ever see state that was flushed.

**Providers** are connected with `connect(config, { app, alias, part })`, where `part` is the list of part names from the root to the definition that declares the capability (`[]` for the root app), so one provider serving several parts can tell them apart. A part capability mapped to the parent's uses the parent's connection. **Provider calls** receive `{ principal, signal }`. The `AbortSignal` is aborted when the call times out (`callTimeoutMs`) or the app is disposed; the runtime has stopped waiting by then and the provider should stop its work.

**Egress.** `egress(url)` decides whether the renderer may load the value of a `remote` prop, records the decision, and returns `{ allowed, code?, record }` with the id of that audit record. An absolute http or https URL is a remote address: it is allowed only by a grant on a capability with the `egress` trait whose configured origin matches, with the grant's `where` and `rate` applied to `{ path, query }`. Any other value (another scheme, a relative reference) loads only when `HostConfig.isHostReference(value, { app, part })` says the host issued it to this app, such as the `uri` of a file reference a capability returned or a bundled asset; that is not egress and needs no grant. The second argument names the `AppRef` and part path of the app whose view is loading the value, since a reference is good only for the instance it was issued to; implementations that take only the value keep working. The default host issues no references, so everything else is refused with `egress.denied`. The rule holds whatever a validator reported, so an app with no egress grant can never cause a request.

**Sourced entries** are read through the gate on `open` (when the first surface opens), when a dependency of their `with` changes, every `refresh.every`, and on delivered capability events named in `refresh.on`. While loading or after a failure they keep their previous value; the provider's output is checked against the operation's output type and the entry's type.

**Timers.** `every` rules, flow `after` transitions, `refresh.every`, and the one-minute refresh of `env.now` (only when something reads `env` in a derived entry or a `becomes`) run only while a surface is open or the app holds a valid grant on a capability with the `background` trait. Views may read `env.now` too, so while any surface is open `env` moves on each minute on the injected clock and subscribers of every app in the tree hear a change naming `env.now` (and `env.today` when the date moved). When nothing else reads `env` this recomputes nothing and runs no rule, and it does nothing while no surface is open. A timer that falls due while the app is inactive is suspended; when the app becomes active again a repeating timer restarts its interval and a one-shot timer that is past due fires once.

**Parts** are nodes of the same kernel with isolated state. A parent sees only exports; exported actions run in the parent's transaction; exported events trigger the parent's `part.event` rules; inputs follow the parent's `with` after every commit and cannot be written by the part; mapped capabilities share the parent's provider instance while grants stay attributed to the part path.

**Sessions.** Each `load` is a session for one principal. Sessions of one instance share `shared` state, and a principal's sessions share `user` state, through `StateStorage`; each session applies saves made by others when storage tells it.

## Audit

Records go into the grants package's `AuditLog`, all under the root `AppRef`, with `cause` links: an `action` record when an invocation starts (`phase: "invoke"`) and one when it ends (`phase: "result"`, the id returned in `ActionResult.record`); a `state` record per committed transaction listing what changed and which events were raised; `rule` records when a rule fires and when it ends (caused by the state record that triggered it); `flow` records per transition; `operation` records per capability call and per delivered capability event; `code` records per code run; `egress` records per remote load decision; `lifecycle` records for load, install, open and close; and the grant store's own `grant.*` records, caused by the record that led to them. From any record, `audit.why(id)` walks back to the invocation or trigger that started it.

**Sensitive values never reach a record.** The runtime tracks, for each piece of work (an invocation, a handler, a rule run, a timer transition), whether it has read a sensitive value: an expression that reads a `sensitive` entry, a derived entry computed from one (transitively), the whole state, a part's exported state that includes one, the element of a flow over a sensitive collection, or an event raised by work that had read one. Nested runs share their caller's flag, and locals bound after the read (`as` names, `each` items) are covered because the flag never clears. From then on, everything the work records that carries app data is redacted: action inputs and outputs, call inputs and outputs, flow keys, and error messages, which are recorded with the code and a fixed message saying it was withheld (the caller still gets the real message). Inputs that flow into sensitive entries and the output of sensitive sourced entries are always redacted. The analysis is static and conservative, so it may redact more than necessary but never less.

## Settled semantics

These points are settled and will be stated in the specification.

- **Rules fire only in the session that made the write.** Changes from other sessions update state, derived entries and `becomes` memory, and refresh sources, but fire no rules in the receiving session.
- **A timer transition happens exactly once per instance.** Before taking an `after` transition of a persisted flow, a session records a claim in storage with a versioned save; only the session whose claim succeeds takes it.
- **Events are delivered only if the transaction commits.** This covers events raised by `emit`, transitions and action completion.
- **Rules act as the app with empty roles**: `user` is `{ id: <instance>, kind: "app", roles: [], onBehalfOf: <session principal> }`, and providers see that principal.
- **A missing approval decision means declined.**
- **`device` entries are last write wins.**

## Decisions where the specification is silent

- **Where flow state lives.** A singleton flow's state and entry time are kept per instance (`shared` storage). A collection flow's bookkeeping is kept with the collection's scope, and not at all for `session` collections. Elements appended without the state field get it set to `initial` when the transaction commits (if the element type allows). No `enter` steps run for an initial state, for a new element or at install.
- **`after` transitions** see `event` as `null`, and their `flow:<name>` event has `event: null`. A false `if` leaves the instance where it is; a false `allow` is recorded as `flow.forbidden` and nothing changes.
- **Action completion events.** `action:<name>` is raised for every successfully completed action, nested ones included, with `{ input, output }`.
- **Cascade depth** counts rules that actually run: a triggered rule whose `if` is false does not extend the cascade.
- **Confirmation.** A `confirm` action needs an approving `confirm` callback whenever it runs within an invocation from a person or an agent (asked once per action per invocation), and is refused without one, for persons as well as agents. Rules and timers act as the app and are not asked. The callback receives `{ action, description, input, principal }`, where `principal` is who is invoking; the runtime records no prompt. When the action named in `invoke` needs confirmation, the caller is asked before the work is queued, so a pending answer holds up nothing else on the instance: exposure and access are checked, the input is validated, and then the caller is asked. A refusal, a missing callback or no answer within `HostConfig.confirmTimeoutMs` (default 120000 ms) ends the call with `action.forbidden` and queues nothing. An approval is remembered for that invocation, so the action is not asked about again when it runs. The `allow` guard is evaluated when the action runs, against the state of that moment; before asking it is also tried against committed state so that nobody is asked about a call that cannot run, and when it does not hold then, the work is queued without asking, so work queued earlier can still make it hold, and the question is then asked when the action runs. An action with `confirm` reached through a `run` step inside other work (another action, a visual handler) is asked about where it is reached, inside the queue, because its input is known only then; that wait is bounded by the same `confirmTimeoutMs`, after which the answer counts as a refusal.
- **Access** is checked when an invocation enters the app (`invoke`, and each `run` step of a visual handler), not again for nested runs. An invocation from `invoke` uses its access before it is queued and is checked again, without using it, when it runs, in case the access ended while it waited. Using a part directly needs full access to the root app. What a principal holds is always `GrantStore.effectiveAccess`, the grant store's one definition, including the rule for principals acting `onBehalfOf` someone.
- **Derived entries** always evaluate with `user` as the session's principal, and a derived value that does not conform to its type is `null` with a diagnostic.
- **Error codes for cases the list does not name:** an unknown or unexposed action is `action.forbidden`, and so is every refusal of an agent described under "Who may call what"; an operation input that does not match the contract is `capability.failed`; a code input that does not match is `code.failed`; a code runner that does not answer within its time limit plus one second is `code.limit`; a storage failure is `action.failed`; a declined confirmation is `action.forbidden`.
- **Approval.** All requests, parts' included after their parent's attenuation, go to the approver in one call, keyed by part path and name joined with dots. The approver's context carries `app`, the loading `principal`, and `meta: { name, description }` from the root definition, so it can say which app is asking. Without an approver everything is declined. Requests for a capability that is not available, or for code this host cannot run, are not asked and are reported `missing`; they do not fail the load. A part request the parent declines with `false` does not fail the load. Grants issued during a load that fails because a required grant was declined are revoked.
- **Providers** must implement the contract in a version that satisfies the definition's catalog range. An explicit binding to a provider that does not match leaves the capability unbound rather than choosing another.
- **Loading principal.** A person who loads an instance nobody holds access to receives full access. On an instance that belongs to someone else, the load succeeds without access (reported) until access is given. A principal with no roles gets every declared role.
- **Surfaces.** A host may open any surface it serves, even for an app that declares none (how a headless app is used). `open` rules and `open` source reads happen when the first surface opens; `close` rules when the last closes. `dispose` runs no rules.
- **Install** is the first load of an instance, remembered in storage.
- **Controls in the report.** Every item of kind `control` carries `detail.use`: `control` (drawn as requested, possibly with reduced fidelity), `fallback` (the node's fallback is drawn), `degradeTo` (the contract's declared replacement is drawn) or `placeholder`, and `detail.contract`, the fully qualified name (`catalogId:contract`) of the contract drawn when there is one. The `note` texts stay as they were. Each `App`'s report lists the controls of its own definition's views, with pointers into that definition: the root's report has the root's controls, and `app.parts.<name>.report` has the part's, beside the same items for everything else.
- **`onError`** binds the step's `as` name to `null`.
- **`return`** output is checked against `output` only when a `return` ran.
- **Host limits.** At most `maxSteps` (default 100000) steps per unit, which no `onError` can catch; provider calls and connections time out after `callTimeoutMs` (default 30 s); `every` intervals are at least `minIntervalMs` (default 16 ms).
- **Conflict.** `reject` treats a stale write whose base still equals storage as no conflict.

## Tests

From this folder: `node --test` and `../../node_modules/.bin/tsc --noEmit -p .`. Every test runs on a `ManualClock`, a `SeededRandom` and `MemoryStorage`, with no real timers or network. `test/fixtures/` holds scenario definitions and a test catalog; `test/examples.test.ts` loads every app under `examples/` with scripted providers from its `sample-data.json` opens their surfaces, presses every handler outside `each` and slots by pointer with a payload shaped by the control's contract, reports what fails, and fails if any sensitive value reaches the audit log.
