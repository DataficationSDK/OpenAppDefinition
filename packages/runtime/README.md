# @openappdefinition/runtime

The host runtime of the OAD reference implementation. It loads a definition, resolves and binds what it uses, asks for and enforces grants, and runs its state, actions, rules, flows, code and parts for everyone who shares an instance. It knows nothing about rendering or wire protocols: renderers, agent adapters and hosts drive it through the `App` interface.

`src/` runs in browsers and Node alike. Everything that depends on time goes through an injected `Clock`, and everything random through an injected `RandomSource`, so a test can run an app for days of simulated time without sleeping.

```ts
import { Host, ManualClock, SeededRandom } from '@openappdefinition/runtime';

const host = new Host({ registry, providers, approver, clock: new ManualClock(), random: new SeededRandom(1) });
const loaded = await host.load(definition, { principal: alice, instance: 'team', device: 'phone' });
if (loaded.ok) {
  const app = loaded.app;                      // Alice's session on the instance
  await app.open('visual');
  const result = await app.invoke('setGoal', { amount: 500 }, { surface: 'visual' });
  host.admit(app.ref, bob);                    // host policy: Bob joins as a member
  const bobs = await host.load(definition, { principal: bob, instance: 'team' });
}
```

## Instances and sessions

An **instance** is one installation of a definition on a host, named by the definition's `id` and an instance name (core section 6.4). The host keeps one running `Instance` per name: the tree of app nodes (root and parts), the providers bound once for it, its declared grant requests, the values it keeps, its queue and its timers. A **session** is one principal's use of it on one device: its own environment, its own `session` values and its open surfaces. `Host.load` finds or creates the instance and opens a session; the `App` it returns is that session's handle.

- **Install.** The first load installs the instance in the grant store. The owner is the loading principal's person, or the person `LoadOptions.owner` names (host policy); a principal acting for no person with no owner named is refused with `instance.forbidden`. When the named owner is not the loading principal's person, the loading principal is admitted as a member by the same policy. The owner holds every action and every declared role, or the roles `LoadOptions.ownerRoles` names.
- **Access.** A later load needs access to the instance; without it the load fails with `instance.forbidden`, with one message for everyone without access (it does not say whether the instance runs the definition presented), no report items and no diagnostics. Who joins is host policy: `Host.admit(ref, person, spec?)` gives a person (or an agent acting for nobody) access from the owner, by default every action that is not `internal`, every resource and no role; a member admitted with the default holds the new definition's default after an update, one admitted with a list keeps it. A limit on resources binds agents only: a person who holds access sees what the surfaces show, so `admit` refuses a `resources` limit for a person. `admit` on a member gives the new access before it revokes the old one (a refusal changes nothing) and keeps, narrowed, the delegations the new access still covers. `Host.dismiss` takes access away. A person gives an agent part of their access, its resources included, with roles they hold and none by default, with `App.delegate`, and takes it back with `App.undelegate`. Roles a caller presents on a principal are ignored: `user.roles` always comes from `GrantStore.roles`.
- **Access that ends.** Access taken away (`dismiss`, `undelegate`, a revocation) or run out ends at once: every session whose principal no longer holds access ends, checked whenever the store changes through the runtime and whenever a session is used or counted (each handle method, each delivery to a listener, each test of whether a person is active, each unit of work before it runs and again before its flush). Such a session is shown nothing more (an empty snapshot, `null` from `evaluate`, no notices), asked nothing, and nothing runs on its behalf; its calls are refused with `grant.denied`. Work at a place with no session runs only while the person it is for holds access. A dismissed person with no session leaves the table of people (`$people`); what storage keeps of their values stays there and comes back if they are admitted again.
- **Update.** A load with a definition of another digest, or with a part that resolves to another digest, is an update. Only the owner may make it; anyone else is refused with `instance.forbidden` and the instance keeps running what it ran. An update ends every session on the old definition, records an `update` audit record (`check: "definition"`, previous and new version and digest), declares the new requests (kept grants are withdrawn when their request changed), evaluates the `initial` of entries it adds, replaces stored `shared` and `user` values that no longer conform with their initial value, resets flow instances in states the definition no longer declares to the flow's `initial` without `enter` steps, and keeps the replaced values and those of entries no longer declared for the people they belong to (`$replaced`: the owner's for `shared` values, each person's for their `user` values; at most 100 per owner). The report lists each as a `state` or `flow` item. A member's next load says the definition changed (`LoadResult.changed`).
- **Ending.** `App.dispose` ends the session: the waits of the work its handle started end first, a surface still open is closed (so `close` rules run at its place), then its values are dropped. The instance stops, disposing its providers and timers, when its last session ends; the next load builds it again from storage. Work never goes on, calls out or saves after its session ended or its instance stopped: a held call, a confirmation and a provider call end with them, an answer that arrives after is not used, and the flush of such work discards it.
- **Bounds.** `HostConfig.maxSessions` (default 64) sessions per instance and `maxSessionsPerPerson` (default 8) per person; `maxPeople` (default 1000) people (or principals standing in for one) whose values one instance keeps; `maxListeners` (default 256) listeners per session (a further one throws a `RangeError`); `maxQueuedPerSession` (default 64) and `maxQueued` (default 1024) invocations, handlers and binding writes waiting or running per session and per instance: a further one is refused at once with `action.failed`, before its input is read.

## Where values are kept

Every unit of work runs at one **place** (`place.ts`): one person (or a principal acting for no person, which stands in a person's place), on a device, in a session or with none. Committed values live in **slots** per node: one shared slot for the instance, one per person (their `user` values, their sourced values and the status of their sources), one per person and device, and one per session. Slot keys are the JSON of `[scope, ...owner]`, so no two places share one whatever characters their ids hold, and a key is never parsed: each slot keeps its place. An agent's session has a device of its own (`["agent", id]`) unless the host names one. A collection flow's bookkeeping lives in the slot of its collection; a singleton flow's in the shared slot. With no session, `session` and `device` values hold their initial values, and a write to them is seen by the rest of that work and then dropped (a flow timer over a `device` collection runs at that person's device). A derived value is computed for the principal reading it, at the reader's place, and cached per place and reader.

`initial` is evaluated once, when the instance is created (with the environment of the session that creates it) or at the update that adds the entry; a dynamic one is stored as `$initial.<entry>`, so a new person's `user` value and a new session's `session` value start from the same result.

### Storage layout

`StorageKey` is `{ app, instance, scope, person, device, entry }` (see `storage.ts` for what a persistent storage must do):

| Scope | `person` | `device` | Entries |
| --- | --- | --- | --- |
| `shared` | `''` | `''` | stored `shared` entries; `$initial.<entry>`; `$config.<alias>` (a capability's config as evaluated when it was bound, kept until an update); `$flow.<flow>` of singletons and shared collections; root only: `$installed`, `$owner`, `$definition` (what the instance runs, to tell an update, and its default member actions), `$people` (whose values it keeps), `$replaced` (the owner's kept values), `$replacing` (requests that replace an earlier answer, until answered) |
| `user` | `person:<id>` or `agent:<id>` | `''` | stored `user` entries; `$source.<entry>` (the last value read for the person); `$flow.<flow>` of `user` collections; root only: `$seen` (the definition the person last used), `$replaced` |
| `device` | as `user` | the device id | stored `device` entries; `$flow.<flow>` of `device` collections |

Entry names are prefixed by the part path (`budget.saved`). `session` values never reach storage. A runtime sharing a storage with another host applies the other host's saves to the slots it has loaded (when the storage supports `subscribe`), with the entry's conflict policy and without firing rules.

## Who acts

Every piece of work carries its acting principal, place and session from start to end (`Frame.principal`, `Frame.place`, `Cascade.actor`), by the table of core section 6.4.4. `user` in every expression (`userOf`, with `user.person` from `personOf`) and the principal of every grant check and provider call come from there.

| Work | Acting principal | Place |
| --- | --- | --- |
| `invoke`, a visual handler, a binding write | the session's principal | the session |
| a transition caused by `send`, and an action a `run` step runs | the principal whose steps sent or ran it | the same |
| a rule fired by a write or an app event of a unit | the app on behalf of that place's person | the same; nothing fires at any other place |
| a source read and a rule its result fires | the app on behalf of the person whose value is read | that person, in the session that occasioned the read |
| a change of a session's environment | the app on behalf of the session's person | that session, only while it is active |
| an `every` rule | the app on behalf of the session's person | each active session; with none and a `background` grant, the owner with no session |
| `install`, `open`, `close` | the app on behalf of the session's person | the session |
| a flow `after` transition | the app on behalf of the owner (singleton, `shared` collection) or of the person whose collection holds the element | the owner with no session, or that person (on that device, or in that session) |
| an event of a `personal` capability, or one the provider says belongs to a person (`EventContext.person`) | the app on behalf of that person | one of their active sessions; with none and a `background` grant, with no session; a person who holds no access is reached by nothing |
| any other capability event | the app on behalf of each active session's person | each active session; with none and a `background` grant, the owner |

The app principal presented to the grant store and providers carries the instance's app id, also inside a part, while `user.id` in a part's expressions is the part's own id. Work whose session ended does not run. A session is **active** while a person who still holds access has a visual or voice surface of it open; an agent's session never is. Another person's sourced value, read because someone else's change altered its input, is read at that person's place with no session.

On an agent's session, `snapshot()` holds only what `read` would give the agent (on a part's handle only what the agent surface exposes as `part.name`), and `evaluate`, `tryEvaluate` and `test` are refused: an agent uses tools, resources and events. On a person's session they read what the person's surfaces show.

App events of a unit are told to the `onEvent` listeners of the sessions of the person the work was done for, that person's agents included. Change notices (`subscribe`) go to every session whose view of a node changed, as that session sees it.

## When a request is asked

`requests.ts` describes the instance's requests and the store records them at every load (`declareRequests`, with a basis covering the request after attenuation, the contract, configuration as written and as supplied by the host, origin, provider and pricing, whether it is personal and whether it is given by use; for code the digest of the module's text).

- **Given by use**: every scope `consent: "use"` in a contract from a catalog the host trusts (`HostConfig.untrustedConsent` names catalogs it does not). Issued with `byUse: true` without asking, as the owner (instance requests) or the person (personal requests), at load and again when a call needs it after it changed or expired; never while a decline stands.
- **Required**: asked before the load completes, of the owner (instance requests) or of each person at their first session (personal requests), by the person present, or by an agent presenting authority (`LoadOptions.authority`) whose chain starts with that very person (the owner for an instance request, the session's person for a personal one); any other agent asks nobody. A decline, or no answer, fails the load: for everyone, or for that person. A request nobody entitled is present to answer is declined for that use only (`answered: false`) and asked again later. A principal acting for no person does not load an instance with a required personal request. A decline stands until the person allows it (`LoadOptions.allow` at load, `App.allow` in a session), and only a person changes it, never an agent.
- **Optional**: asked at load when `HostConfig.askOptional` is `load`; otherwise (the default) when the host puts them to the person (`App.ask(keys?)`), or when the person's own work, started from a visual or voice surface of theirs that is still active, makes a call one would cover: the call waits while the approver is asked that one request (`moment: "call"`), at most `askTimeoutMs` (default 60000), and continues if a grant is issued. Any other work, an agent's or a rule's included, fails with `grant.denied` at once and asks nobody. With no answer in time the request stays unanswered. **While a call waits, every later unit of the instance (other sessions' invocations, handlers, rules, timers, events and source results) waits behind it in the queue; reads (`snapshot`, `read`, `evaluate`) do not.**
- **One at a time**: a request is at the approver at most once per answerer: `App.ask` leaves out what is being asked, and a held call waits for the answer already on its way. Whether a request replaces an earlier answer is kept in storage until it is answered.
- **Together**: everything asked at one moment goes in one `Approver.decide` call. Each `ApprovalRequest` carries `askedOf`, `personal`, `required`, `replaces`, `sensitivity` (highest among its scopes), `traits` (`background`, `egress`), `code`, `provider` with pricing and `config` the host supplied.
- **Once**: a request whose decline stands is never put to the approver. `App.revoke` leaves a request declined: the person or owner entitled to answer revokes with an answered decline, the owner revokes a member's personal grant with the store's revocation.

`grants.<name>` gives `{ held, declined }` for the acting principal's person (personal requests) or the instance, with a part's request the parent declined with `false` counting as declined. `App.grants()` lists the requests a session's person may see, the instance's included, with their status.

## Capabilities

A capability is bound once per instance. Its `config` is evaluated member by member with the owner's environment (a member that fails is left unsupplied) when it is first bound, kept (`$config.<alias>`) and reused at every rebuild until an update, which evaluates it again with the owner's environment; a required field still missing is supplied by `HostConfig.config(ctx)`, shown in the report and in what the approver sees; with no value the capability is `missing`. A provider call receives `{ principal, person, signal }`. An interactive operation needs an active surface of the acting principal's person, or fails with `capability.unavailable`. A grant's `where` sees the input after the contract's defaults. A code module's text is checked against its grant when it runs.

## Modules

| Module | Responsibility |
| --- | --- |
| `host.ts` | `Host`: shared services, `load`, `admit`, `dismiss`, `setEnvironment`. |
| `resolution.ts` | Loading: install, access, updates, building an instance (tree, binding, report), declaring requests, opening a session and answering what must be answered. |
| `requests.ts` | Describing requests, their basis, given by use, and issuing and declining answers. |
| `instance.ts` | One running instance: places and slots, composite state per place and reader, the queue, units, cascades, commits, triggers, flush, persistence, sources, timers, capability events, asking during a call and sessions ending. |
| `session.ts` | One session: principal, place, environment, surfaces, listeners. |
| `place.ts` | Places, slots and the app principal. |
| `compile.ts` | The compiled model of one definition. |
| `node.ts` | `AppNode`: one definition (root or part) with its slots, initial values and bindings. |
| `state.ts` | Layers (pending changes) and views that read through them at one place for one reader. |
| `steps.ts` | The step executor and `runAction`. |
| `flows.ts` | Flow transitions, `send` and `after`. |
| `gate.ts` | The single gate for outside effects: operations, capability events, code runs and egress. |
| `scope.ts` | Expression scopes and contained evaluation. |
| `fields.ts`, `filerefs.ts` | Field-map and type validation; the core `FileRef` values in an input. |
| `timers.ts`, `queue.ts` | Gated timers; serial execution and `settled()`. |
| `storage.ts`, `conflict.ts` | Versioned state storage and the pure conflict resolver. |
| `audit.ts` | Writing audit records into the grants package's log. |
| `app.ts` | The `App` interface over a session and a node. |
| `clock.ts`, `random.ts`, `time.ts`, `util.ts`, `errors.ts`, `principal.ts`, `types.ts` | Support. |

## Execution model

**One queue per instance.** All work on an instance (every session, the root and all its parts) runs one item at a time in arrival order. A queued item is a *unit*: an invocation, a handler, a binding write, a timer, a capability event, a source result, a lifecycle event or a change of an environment. Provider calls made to read sourced entries run outside the queue; their results come back as units. `settled()` resolves when nothing is queued, running or in flight.

**Transactions.** A unit runs its body in a transaction layer stacked on a cascade layer, over the committed values of its place. Steps see their own pending writes and derived entries reflect them. A nested `run` pushes a savepoint. When an outermost unit fails, nothing it wrote remains; capability calls it made stay in the audit log.

**Commit and rules.** When the body succeeds, its layer is committed into the cascade: part inputs are re-driven from their parents' `with`, collection flow bookkeeping is updated, and the changes are computed. A `becomes` trigger is evaluated before and after the commit with the place's values, so an edge is a change at that place; `changes`, emitted events, `action:<name>`, `flow:<name>` and exported part events are routed there too. Triggered rules run in the cascade one level deeper; a rule whose guard holds more than 16 levels down discards the cascade with `rule.cascade`. Then the flush saves persisted values (applying the entry's conflict policy when storage moved on), replaces committed values in the place's slots, tells sessions what changed, and brings `after` timers and sourced entries up to date.

**Sourced entries** are read per person: on `open` for the person whose session opens, on a change of what their `with` reads (for a `shared` value, every person with a session whose input changed), on `refresh.every` for each person with an active session (the owner's with none and a background grant), and on delivered events named in `refresh.on`. At most one read per entry and person is in flight. The last value read is kept per person (`$source.<entry>`) and restored at load with no `becomes` edge.

**Environment.** Each session has its own environment (`LoadOptions.env`, `App.setEnvironment`); `Host.setEnvironment({ online })` changes the host's own, which work with no session sees, and every session's that did not set the field. A session's environment moves on each minute while any of its surfaces is open. Its changes fire triggers and source reads only while the session is active; otherwise derived values follow and nothing fires. Routine refreshes write no audit record.

**Parts** are nodes of the same instance with isolated state, at the same place as the work that reaches them.

## Audit

Records go into the grants package's `AuditLog`, all under the root `AppRef`, with `cause` links: `action` records when an invocation starts and ends, `handler` records for visual handlers, `state` records per committed transaction caused by the work whose step wrote the value, `rule` records when a rule fires and ends, `flow` records per transition (an `after` transition caused by the transition that entered its state), `timer` records when a flow `after` timer or a timed source refresh fires, `operation` records per call and per delivered event, `code`, `egress`, `lifecycle` (load, install, open, close; a failed load caused by the decline that failed it, or by the load record), `update` records and the grant store's own `grant.*` records. Sensitive values never reach a record (`Taint`).

## Constructs not carried out yet

A definition that uses these loads, and the step, read or invocation that meets one fails with `action.failed` and a message naming it, through `notImplemented` (`errors.ts`): the `let` and `refresh` steps, `once` on a call, `orElse`, an action's `require`, `confirm` with a message, `source.when`, `source.pages` above 1, paths that select a list element (`[field=value]`), and writes to view state (`view.<name>`). `can()` and `canSend()` fail as an expression error (no answerer is given to the expression engine).

## Decisions where the specification is silent

- **Instance names.** A load without `instance` creates a new instance with a fresh name.
- **Owner named by policy.** A load that installs with `LoadOptions.owner` naming someone other than the loading principal's person admits the loading principal as a member with the default access.
- **A grant store that forgot an instance** whose owner storage records (`$owner`) is installed again only by that owner; anyone else is refused.
- **A principal with no person** holds no personal grant: its personal requests are neither asked nor fail its load; its calls on personal capabilities fail with `grant.denied`.
- **A failed load keeps the answers given during it**: an answer stands.
- **Events to listeners** go to the sessions of the person the work was done for, so one person's work never tells another's listeners its payloads.
- **Default member access** is told from a list by comparing a member's actions with the default of the definition they were given under (`$definition`); a list equal to that default follows updates.
- **The instance stops with its last session**, so unattended work under a `background` grant needs a session to be open (an inactive one suffices).
- **Confirmation.** A `confirm` action needs an approving `confirm` callback whenever it runs within an invocation from a person or an agent; a refusal, a missing callback or no answer within `confirmTimeoutMs` ends the call with `action.forbidden`.
- **Host limits.** At most `maxSteps` (default 100000) steps per unit; provider calls and connections time out after `callTimeoutMs` (default 30 s); `every` intervals are at least `minIntervalMs` (default 16 ms).

## Tests

From this folder: `node --test` and `../../node_modules/.bin/tsc --noEmit -p .`. Every test runs on a `ManualClock`, a `SeededRandom` and `MemoryStorage`, with no real timers or network. `test/who-acts.test.ts` shows each row of the table of who acts with an owner, two members, an agent and two devices; `test/people.test.ts` instances, members, updates and where values are kept; `test/asking.test.ts` when requests are asked; `test/examples.test.ts` loads every app under `examples/` with scripted providers and fails if any sensitive value reaches the audit log.
