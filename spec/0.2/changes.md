# Open App Definition (OAD) 0.2: Changes from 0.1

Status: working draft.

This document lists what changed in OAD from draft 0.1 to draft 0.2, and why, for a reader who knows 0.1. It is grouped by subject. Each entry says what the change is, what it replaces, and whether a 0.1 definition has to change. Section numbers refer to the 0.2 chapters, `core.md`, `contracts.md`, `expressions.md` and `validation.md`, unless a reference says "above" or "below", in which case it means a section of this document.

Most of 0.2 answers questions that 0.1 left to each host: who acts when an app is shared, what a refusal says, what happens when a call is retried, how a source pages, what a control's events carry. Some answers are new features; many are behaviour that 0.1 implied and 0.2 now states.

## 1. Version and documents

**The version is 0.2.** Documents say `"oad": "0.2"`, `"oadCatalog": "0.2"`, `"oadDesign": "0.2"`, `"oadHistory": "0.2"` and `"oadSignature": "0.2"`. The core catalog is version `0.2.0`, and conformance fixtures live in `conformance/0.2/`. Before 1.0 every minor version is its own format: a host or tool states which versions it reads and refuses others with `document.version`, saying which versions it reads (`core.md` section 16). This replaces the 0.1 rule that a host rejects only a higher minor version. *0.1 definitions* must change their `oad` value, and their core catalog range (`^0.1.0` becomes `^0.2.0`), together with the changes marked below.

**`changes.md`** is this document. It is new.

**New reserved root names.** `grants` and `output` are new expression roots (`core.md` section 3.4), and a local name bound by `as`, `let` or `indexAs` may not be a root name. *0.1 definitions* that used `grants` or `output` as a local name must rename it.

## 2. Checking expressions

**Static types.** Validation now infers the type of every expression where it can be known: from state entry types, field maps, catalog types, operation outputs, view inputs and view state, macro variables and function signatures. It reports only what is certain; `any` and unknown types pass, and nullability is not reported. Two new errors:

- `expression.unknownMember`: a member access, or an index with a literal string, on a value whose type has no such property (an object with `additionalProperties: false`, or a field map), and an unknown name under a root (`grants.x`, `env.x`, `user.x`, `error.x` and a typed `event.x`) where no more specific diagnostic exists. Unknown names under `state`, `input`, `view`, `sources`, `capabilities`, `flows` and a part's state keep their own `reference.*` and `part.notExported` codes.
- `expression.typeMismatch`: an operator or function applied to operands whose known types cannot be right, and a computed value whose known type cannot fit where it goes: a `derive` against its entry's `type`, a `return` against `output`, a written value against its target, a `with` field against the field map it feeds, a prop value against the prop's type, a part's driven input against what the parent can drive, a binding, a `once` key and a capability `config`; and conditions and guards that are not boolean (`allow`, `if`, `when`, `where`, `becomes`, a `require` entry's `that`) and `each` values that are not lists. A 0.1 definition with, say, `"when": "state.count"` or a misspelt `env.tz` now fails.

`expressions.md` gives every function and macro a signature and says how types flow through operators, conditionals, `default`, member access and list macros (section "Static types").

Why: in 0.1 a definition with a misspelled field inside an expression validated cleanly and failed only at run time, sometimes after a person had confirmed the action. *0.1 definitions* that validated may now report errors where an expression was in fact wrong; correct definitions need no change.

## 3. Instances, people and who acts

0.1 described one person using one app. 0.2 says what happens when an app is shared (`core.md` section 6.4).

**Instances, owners and members.** An app instance is one installation of a definition on a host: its state, its issued grants and its audit log. It has one owner (the person who installed it, or the person or organization host policy names); other people who use it are members. How people join is host policy; unless it says otherwise, a member holds access to every action that is not `internal`. A person with no access to an instance cannot load it (`instance.forbidden`), and sees nothing of its state or audit log. A principal holds full access when it holds access to every action; an instance grant is revoked by the owner, a personal grant by its person or the owner. A session is one principal's use of an instance on one device; locking the device or moving the app to the background does not end it. Replaces the 0.1 wording "a person who installs an app", and settles what `session` scope means. *No change to definitions.*

**When a surface is active.** A surface is active while a person has it open. An agent's connection alone does not make the app active: `every` rules, flow `after` timers and timed refreshes need a person's surface open or a `background` grant, while an agent's own calls run whenever it makes them. 0.1 used "active" without defining it. *No change to definitions.*

**Updates.** Running an instance with a definition of the same `id` and a different digest is an update, and so is a change in any part the instance resolves. Only the owner may update; anyone else is refused with the new code `instance.forbidden`. The host records each update in the audit log, applies the rule that a kept grant answers only the request it was asked for, and SHOULD show the owner what changed. A stored value that no longer conforms to its entry's `type` is replaced by `initial`, and the host SHOULD keep the old value, and the values of entries no longer declared, for the person they belong to: `shared` values for the owner, a `user` value for its person. Members SHOULD be told at their next use that the definition changed. Likewise a flow instance whose state the new definition no longer declares is put in the flow's `initial` state without running `enter` steps, and the resolution report says so. A host MAY refuse an update that does not descend from the running definition, by its history or signer. Why: in 0.1, two files with the same `id` silently shared stored state, and a member opening a changed shared app could not withdraw grants the owner had answered. *No change to definitions.*

**Personal and instance grants.** A new capability trait, `personal`, marks a provider that acts for one person (their device, accounts or files). A request on a personal capability is answered by each person for themselves and covers only what is done on their behalf, with its `rate` counted per person. Every other request, code included, is an instance request: answered once by the owner, covering the instance whoever uses it, with its `rate` counted per instance. Members are shown instance grants and are not asked. A member whose required personal request is declined cannot load the app; a required instance request the owner declines fails the load for everyone. A request declined only because nobody entitled was present is declined for that use and asked again later. With one person nothing changes. In the core catalog `files`, `media`, `location`, `clipboard` and `share` are personal; in the example finance catalog, `accounts` is. Replaces the 0.1 rule that every grant is approved by "a person who holds full access". *No change to definitions.*

**Roles.** The owner assigns roles and holds every declared role unless host policy says otherwise. A member holds the roles the host assigns and none by default. A person who delegates access to an agent MAY include roles they hold; the agent holds exactly those, and none by default. A directory's roles are not assumed to be the app's. Replaces "a person who installs an app for their own use holds every declared role". *No change to definitions*, but see the flow example below.

**Who acts.** One table (`core.md` section 6.4.4) replaces statements scattered across 0.1. An action from a surface runs as the invoking principal; a flow transition caused by a `send` runs as the principal who sent it, which is the `user` its `allow` sees. A `becomes` or `changes` trigger is tested where a change happens, with the values of that place, and there are three kinds of change: a write by work that has an acting principal (tested once, on behalf of that principal's person), the result of a source read (once, on behalf of the person the value belongs to), and a change of a session's environment (in that session, on behalf of its person, so the same rule can fire in several sessions; with no active session and a `background` grant held, once for the instance on behalf of the owner). A change made in one place fires no rule in another: one person's write never makes the app act for another person. With `"initial": true`, a `becomes` fires when a session opens while it is true, in that session. An `every` rule fires once per interval in each active session for its person, or once for the instance on behalf of the owner when no session is active and a `background` grant is held. A flow `after` transition runs once per flow instance: for a singleton flow or a flow over a `shared` collection on behalf of the owner, and for a flow over a collection that is not `shared` on behalf of the person whose collection holds the element. A rule fired by an event of a personal capability, or by an event its contract says belongs to a person, runs once for that person; any other capability event fires in each active session, or once for the owner with a `background` grant and no session. For the app principal, `user.kind` is `app`, `user.id` the definition's `id`, `user.roles` empty and `user.onBehalfOf` the person. A principal with no person stands in for its person: values are kept for it, and it holds no personal grant, so a personal call fails with `grant.denied`. A rule runs after the transaction that triggered it commits, in its own transaction; a rule beyond the cascade limit does not run, and `rule.cascade` is recorded against the work that started it, instead of failing an action that has already committed. Why: 0.1 did not say who `user` is in a flow transition or a timer, nor where a trigger with no invoking person fires, and every approval guard depends on it. *No change to definitions*, but an effect meant to happen once for each person needs `user.person.id` in its `once` key (section 5 below).

**The person behind the principal.** `user.person` is `{ "id", "name" }` of the person the acting principal is or acts for, or `null`. A definition that records who owns something, or compares a stored person id with the caller, uses `user.person.id`, so work an agent does for a person belongs to the person. *0.1 definitions* that compared stored ids with `user.id` work as before for people acting themselves; to let agents act for them, compare with `user.person.id`.

**`user` in `derive`.** Inside `derive`, `user` is the principal the value is read for: the acting principal during an action, rule, transition or `can` evaluation, the person using a visual or voice surface, or the agent reading a resource. A derived entry that reads `user` has one value per principal; to follow the person, read `user.person`. `env.surface` and `env.invocation` are `null` there. 0.1 did not say. *No change.*

**Shared state is written only by actions.** A binding, or a step written directly in a visual handler, may not target a `shared` stored entry (`write.sharedDirect`). Shared state changes through actions run from the handler, so every change passes an `allow` and an agent can make it on the same terms. Entries of other scopes may still be written directly. Why: with members, a binding to shared state let anyone who could open a view change any record with no guard. *0.1 definitions* that bind to, or write from a handler to, a `shared` entry must move the write into an action.

**Steps in a visual handler.** A visual event handler holds only steps that stay with the person and the view: `set`, `append`, `remove` and `patch` (never on `shared` state), `let`, `if`, `each`, `navigate`, `refresh` and `run`. A `call`, `code`, `send`, `emit` or `return` step in a handler, at any depth, is an error (`view.handlerStep`). Every outside effect, flow event and app event therefore starts in an action, passes an `allow`, and can be done by an agent on the same terms. Replaces the 0.1 statement that a handler has the same semantics as an action body. *0.1 definitions* whose handlers call capabilities, run code, send flow events, emit events or return must move those steps into an action and `run` it from the handler.

**Confirmation cannot be bypassed.** A `run` of an action with `confirm` from a rule, from a flow's steps, or from an action without `confirm` is now an error, `action.confirmBypassed`. A `run` from a visual handler or a voice intent is the person's own invocation and is allowed, and a confirmed action that runs another is not asked about twice. *0.1 definitions* that ran a confirmed action from a rule, a flow or an unconfirmed action must change: give the calling action `confirm`, or invoke the confirmed action from a surface.

**Confirmation says more.** `confirm` may be `{ "message": dynamic value }` as well as `true` or `false`. The message is shown beside the action, its input and who is asking, marked as the app's own words, and sees the roots `allow` sees. Confirmation is asked of the person of the calling principal, and an invocation with no person to ask fails with `action.declined`. When the answer arrives, access, input, `allow` and `require` are checked again. Why: a person confirming saw only the input, not what the app knew about it. *No change.*

**Order of an invocation.** An invocation is checked in a fixed order: that the action exists, is not internal, is exposed by the surface used and is covered by the caller's access (all refused alike with `action.forbidden`); its input; `allow`; `require`; confirmation; then the steps. In 0.1 a host could validate input before access and so tell an agent that a hidden action exists. *No change.*

**Requirements with reasons.** A new action field, `require`, lists `{ "that", "message" }` entries checked after input validation and `allow`, and before confirmation and any step. The first that is not true fails the invocation with the new code `action.refused` and that entry's message. `allow` keeps the question of who may act; a refusal for `allow` (`action.forbidden`, `flow.forbidden`) MUST NOT carry the guard's text. A declined or unanswered confirmation now fails with the new code `action.declined`. Why: 0.1 had no readable refusal, so authors moved checks into `fail` steps that ran after the person had confirmed, and hosts showed raw guard expressions to agents. *0.1 definitions* need not change, but an `allow` that tests the input or the state rather than the principal reads better as a `require`.

**Asking in advance.** New functions `can(actionName, input?)` and `canSend(flowName, event, key?)` tell a view or a step whether an invocation or a flow event would pass its checks, without running anything. They are not available in `derive`, nor in the guards they evaluate (`allow`, a `require` entry's `that`, a transition's `if` and `allow`), where they would recurse. Why: views copied guards from actions and flows, and the copies drifted. *No change.*

## 4. Grants

**Narrowing to operations.** A capability grant request MAY carry `operations`, a list of operation and event names; the grant then covers only those, within its scopes. A parent may shorten a part's list. A name that is not an operation or event under one of the request's scopes is `grant.operationUnknown`. A request with `operations` on a capability with the `egress` trait permits egress only if the list names a `read` operation. Why: one scope often covers several operations (`directory.read` covers `find` as well as `manager`), and 0.1 could narrow them only by testing which input fields were present. *No change.*

**`where` sees defaults.** A grant's `where` is evaluated on the operation input after the contract's defaults are applied. 0.1 did not say, and a call that left out a defaulted field could be silently denied. *No change.*

**Knowing what was granted.** A new expression root, `grants`, gives `grants.<name>.held` for each request: whether a grant for it is in force for the person or instance acting. Why: an app could not tell that an optional request was declined, so it offered features that would fail. *0.1 definitions* that used `grants` as a local name must rename it (section 1 above).

**Part and parent requests.** A call made by a part's steps is covered only by that part's requests, as the parent attenuated them, and a call by the parent's steps only by the parent's. Each request has its own rate. 0.1 did not say which of two requests on one capability covered a call. *No change.*

**Code grants check the text at use.** A host refuses to run a module whose text is not the text the grant was issued for, at the moment it runs it. 0.1 implied this through the rule on kept grants. *No change.*

**Configuration left to the host.** `config` is evaluated once, when the capability is bound for the instance, with the owner's `env`, and kept until an update. A required capability `config` field MAY be left out of a definition; the owner or host policy supplies it when the capability is bound (for a personal capability, each person when they answer, or host policy), the resolution report shows it, and it is part of what the approver answered. A host with no value reports the capability as `missing`. Why: 0.1 forced organization-specific values (a collection name) into a file meant to be shared. *No change*, though such values can now be removed.

**Paid parts.** The rule that an approver sees pricing before a paid provider is bound now covers paid control implementations too, and the host shows the terms in the review the approver answers (`contracts.md` section 5). *No change.*

**Consent in history.** A history entry MAY carry `approvedBy: { "kind": "person", "id" }`. A tool that applies a change widening what the app may do SHOULD record who agreed. *No change.*

## 5. Outside effects

**`once`.** A `call` step MAY carry `once`, a key of 1 to 200 code points naming the effect. Within an instance, a call takes effect at most once per effect record, identified by the definition that made the call (root or part instance), the capability alias, the operation, the key and, for a personal capability, the person. A repeat with an equal input produces the recorded output, is audited as repeated, and does not count against `rate`; a repeat with a different input fails with the new code `capability.onceMismatch`; a call made while another with the same identity is in progress waits for its outcome. Failed calls are not recorded. The record is kept outside the action's transaction for at least 30 days, and the key is passed to the provider. `once` is allowed only on `write` and `external` operations (`call.onceEffect`). Why: an action that filed a report and then failed on a later step filed it again when retried, and nothing let an app prevent that. A key names the effect for the whole instance, so an effect that should happen once for each person includes `user.person.id` in its key. *No change*, but retried effects should gain `once`.

**`env.invocation`.** The id of the audit record of the outermost invocation, so app records can point at the audit log. *No change.*

**Failure handling.** `call`, `run` and `code` MAY carry `orElse`, the value bound to `as` when the step fails. A step with `onError` or `orElse` handles its own failure: after the `onError` steps finish normally, the action continues with the next step and `as` is `orElse` or `null`. `return` and `fail` end the whole action from any depth. When a `run` step fails, only the writes of the action it ran are discarded. 0.1 did not say whether the action continued after `onError`, and left `as` unbound. *No change* for definitions that relied on the reference host, which continued; helper actions that existed only to supply a fallback value can be replaced by `orElse`.

**`let` step.** `{ "let": name, "to": value }` binds a local name for the steps that follow. Why: a value used twice (one `uuid()` for both an `append` and a `send`) needed a helper action. *No change.*

**`refresh` step.** `{ "refresh": "state.<name>" }` asks for a sourced entry to be read again without waiting. Naming an entry that is not sourced is `state.notSourced`. Why: a "Try again" button could not be written. *No change.*

**Sources.** Several changes to sourced state (`core.md` section 7.1):

- `source.when` reads the entry only while it is true; otherwise its status is `idle` and its value is kept.
- `source.pages` (1 to 50, default 1) follows an operation's paging, joins the pages, and sets the new `sources.<name>.partial` when pages remained. It needs an operation that declares `paging` (`state.sourceNotPaged` otherwise).
- `refresh.on` defaults to `["open", "change"]` whenever it is absent, also when `every` is given. In 0.1 it was unclear whether `every` alone dropped them.
- `refresh.every` needs a `background` grant to run with no surface active, like an `every` rule.
- A sourced entry has one value per person, read on that person's behalf: `open` reads the value of the person whose session opens, `change` the value of each person whose `with` or `when` changed, `refresh.every` the value of each person with an active session (or the owner's, with no session and a `background` grant), a capability event the values of the persons it reaches, and a `refresh` step the acting person's value.
- Following pages continues while `next` is present and not `null`.
- At most one read per entry and person is in flight, a trigger during a read causes exactly one more, and a read that would exceed `rate` waits rather than fails.
- The last value read is kept, per person, across restarts; values restored at load make no `becomes` edge.
- The value is `null` until the first successful read whatever `type` says, and an output that does not conform to `type` is a failed read with `state.invalidValue`. `type` may be narrower than the operation's output.
- `sources.<name>.error` is `{ "code", "message" }` or `null`.

*0.1 definitions* that listed `["open", "change"]` beside `every` only to keep the defaults may drop them; others need no change.

**Environment changes.** A change to `env.online`, `env.today` or a refresh of `env.now` re-evaluates the derived values, bindings, `becomes` triggers and source inputs that read it; a source whose input changes this way is read again when its `refresh.on` includes `change`. Each session has its own environment. *No change.*

**Offline and scopes.** `session` and `device` values are always available. A host that synchronizes `user` and `shared` values keeps a local copy and applies offline writes on reconnection under the entry's `conflict` policy. `conflict` and `key` are sibling fields of the state entry. `merge` works on the top level of the value, matching list elements by `key`, and an element changed on both sides is taken whole from the later write. `device` entries always use last write wins, and under `reject` a stale write whose base still equals what storage holds is not a conflict. *No change.*

**Files across boundaries.** A file reference's `id` must be unguessable (at least 128 random bits). A reference stays readable as long as stored state holds it, and a host that cannot keep the file makes reading it fail rather than leave it looking valid. A reference kept in `shared` state shares the file with every member whose grant covers reading it. A file reference in an operation input typed as the core catalog's `FileRef`, at any depth, is resolved by the host so the provider can read it; a vendor catalog names that type through its own `uses` (section 10 below). A file reference in an agent's tool input, at any depth, must be one the host issued to that agent for this instance, or the call is refused as invalid input; a host SHOULD check any value in its own reference form whatever its declared type. Hosts SHOULD let agents hand files to the host. Why: an agent-only app could not attach a file, and nothing stopped an agent from passing a made-up handle. *No change.*

## 6. State, steps and flows

**`device` scope and people.** A `device` value belongs to one person on one device; another person using the same device does not see it. *No change.*

**`initial` is evaluated once.** A stored entry's `initial` is evaluated when the instance is created and the result is stored, so a later load sees the same value: a start date stays the day the app was installed. An entry an update adds is evaluated at that update. 0.1 said "evaluated once" without saying when. *No change.*

**`internal` state.** A state entry with `internal: true` is never an agent resource and never an export (`state.internal` if listed). Why: helper values leaked as agent resources unless every one was excluded by hand. *No change.*

**Sensitivity follows data.** A derived entry that reads a sensitive entry is itself sensitive, for agent resources, the audit log and the explanation alike, unless it sets `sensitive: false` to say the computed value may be shown. A new warning, `state.sensitivityUnstated`, flags a sourced entry on a high-sensitivity scope that does not state `sensitive`. Why: 0.1 redacted values computed from sensitive data in the audit log but exposed them to agents. *0.1 definitions* whose derived entries read sensitive data and were meant to be readable by agents must add `sensitive: false` to them.

**Redaction follows the value.** In the audit log, a recorded input, output or message is redacted when it was computed from a sensitive value, and recorded in full when it was not, even if the same invocation read sensitive values elsewhere. "Computed from" is defined by references, not conditions: a value is so computed when the expression producing it refers to a sensitive entry, or to a local name, `input` field or `event` field that was so computed; a `call` or `code` output when its input was. A derived entry with `sensitive: false`, and a stored entry without `sensitive: true`, stop it. A message returned to an agent that was computed from a sensitive value the agent cannot read is replaced by the host's own words; a tool's output is returned as computed, so returning a sensitive value makes it readable by every principal that may call the action. *No change.*

**Derived values in a transaction.** A derived entry read during an action reflects that action's pending writes. 0.1 implied it. *No change.*

**Optional inputs.** An optional field with no default that the caller left out is absent from `input`; read it with `has` or `default`. 0.1 did not say. *No change.*

**Keyed paths.** A path may select one list element with `[field=expression]`, as in `state.answers[id=item.id].note`, in the targets of `set`, `append`, `remove` and `patch` and in `bind`. A write that matches nothing fails with the new code `state.noElement`; a binding that matches nothing shows an empty, disabled control. Why: a row of a repeated list could not bind to its own element, so every editable list needed a change handler and an action per edit. *No change.*

**`patch` and `remove` scope.** In `where`, `item` and `index` are the element under test; in the `with` of a `patch` that has `where`, they are the element being patched. Both hide outer names. `each` steps and a node's `each` may name the position with `indexAs`. In 0.1, `with` could not see the element, and `index` meant two things in one step. *0.1 definitions* whose `patch ... with` read an outer `item` or `index` must name the outer element with `as` or `indexAs`.

**Flow state belongs to the flow.** The state field of a collection flow is written only by the flow; a step that writes it fails with `flow.fieldWrite`. At run time the host compares the collection's elements by key before and after each write, so a computed write, a whole-collection `set`, a re-added element or a changed key cannot change a state either. An appended element may omit the field or give `initial`, and the host writes `initial` into elements appended without it. No `enter` steps run for a new element's initial state. Why: any action could set an approval's status to `approved` and skip every guard. *0.1 definitions* that set the field to anything other than `initial`, or changed it outside the flow, must change.

**Rule edges.** The text now explains that a condition the edge depends on belongs inside `becomes`, because `if` is tested only when the edge happens. An `every` trigger may say `"foreground": true`, which silences `trigger.noBackground`. Cascade depth counts only rules whose `if` held. An app that waits for a condition of the environment that may already hold when a session opens sets `"initial": true`, which then fires in that session. A schedule (`every`, `refresh.every`) that fell due several times while the app was not running, or across a clock jump, fires once when it resumes. *No change*, though rules that guard a `becomes` with `if` should be checked.

**Parts.** A driven input is read-only inside the part (a write fails with `state.readonly`), and its type must accept every value the parent can drive; at run time a driven value that does not conform is not written and the host reports `state.invalidValue`. An agent surface's `include` lists may name a part's exported action, state entry or event as `part.name`. A host may let a person start a part from a copy of an instance they own: only `shared` entries and that person's own `user` entries are copied, and the copy is recorded in the source instance's audit log. *No change*, though wrapper actions and re-emitted events that existed only to reach a part from an agent can go.

**The resolution report.** A declared surface is `satisfied` only when the host serves it. A part's request the parent declines with `false` is not put to the approver and is listed as declined by the including definition, not as `missing`; a request the parent attenuated and the approver granted as shown is `satisfied`, and `degraded` is kept for a grant narrower than what was shown. A type from a catalog the host cannot find is treated as `any` at run time and marked `degraded`. When `meta.derivedFrom` has a `digest` and the host holds the definition it names, the host verifies it and fails the load on a mismatch; otherwise the report says the origin is unverified. A part node's `id` addresses the node that stands for the embedded view, and the ids of nodes inside an embedded view are qualified by the part's name and a dot (`savings.total`). *No change*, except that a definition whose `derivedFrom` digest is wrong now fails to load where the host can check it.

**Behaviour now stated.** These were the reference host's readings and are now in the text: a singleton flow's bookkeeping lives with the instance and a collection flow's with the collection; `action:<name>` is raised on success, nested runs included, with `{ "input", "output" }`; rules fire only in the session that made the write; `install` is an instance's first load, `open` runs when a session's first surface opens and `close` when its last closes; a failing `if` or `where` counts as false; `each` over a value that is not a list is `expression.error`; a `return` value is checked against `output` only when a return ran, and an action without one produces `null`; a request for an unavailable capability, or for code the host cannot run, is not asked and does not fail the load; a flow event for a missing element is `flow.noTransition`; an app may use its own codes in `fail`. *No change.*

**The flow example.** The flow example in `core.md` section 10 modelled "my manager" as a role, which let any manager approve anyone's request, and used an undeclared `director` role. It now stores `requesterId` and `managerId` on each request, lets only the requester (or their agent) submit, takes `managerId` from the directory rather than from input, compares it with `user.id` because the manager must approve in person, and declares every role the flow uses. `state.requests` is a `shared` list. Elsewhere a stored person id is compared with `user.person.id`, so an agent acting for the person passes. *No change*, but definitions copied from the old example have the same fault.

## 7. Audit log

**Record kinds.** The audit log gains kinds for a delivered capability event (`event`), a visual handler (`handler`), a timer (`timer`) and an update (`update`); `core.md` section 15 lists every kind. A declined grant request is recorded (which request, who declined, when), and so is a load that failed because of it. A state change names as its cause the action whose step wrote it; an `after` transition names the transition that entered its state; a timed source read names its timer. Members read their own records in full and the rest in outline; the owner reads all. *No change.*

**What the log holds and keeps.** Routine refreshes of the environment, such as the minute tick of `env.now`, are not recorded. `every` firings under one minute apart are recorded as one record per minute with a count; writes to view state are not recorded, and successive keystroke writes from one binding form one record. A host may bound the log's size, but keeps the records of grants and updates for the life of the instance and SHOULD keep at least 90 days of the rest. *No change.*

## 8. Views

**View state.** A view MAY declare `state`: entries of `{ "type", "initial", "description" }`, read and written as `view.<name>`, evaluated when the view opens and gone when it leaves the navigation stack. Actions never see `view`, and view state is never a resource. Why: every form needed a session state entry per field, each of which was also an agent resource. *No change*, but form drafts in session state can move to view state.

**Navigation returns to an open view.** A `navigate` to a view already on the stack with equal input returns to it and closes the views above, instead of pushing a second copy; `navigate: "back"` followed by a named `navigate` replaces the current view. Why: going "home" after deleting an item pushed a copy, and Back then showed the deleted item. *No change*, though handlers that worked around it can be simplified.

**Failed expressions in views and elsewhere.** A failing prop or title is absent (a required one gives the placeholder), a failing `each.in` repeats nothing, a failing binding shows an empty, disabled control, a failing source `with` or `when` is a failed read (not an idle source), a failing `config` member is left unsupplied, and a failing `initial` gives `null`. 0.1 said nothing for these positions. *No change.*

**Handler failures.** When a handler fails without handling the failure, the host SHOULD show the error's message at the control that raised the event, or in the form for a `submit`, and the handler's later steps do not run. *No change.*

**Fallbacks.** A `fallback` is a complete node: it takes nothing from the node it replaces but its place, and the outer `when` and `each` apply to whichever is drawn. A catalog the host cannot find no longer fails the load: its controls fall back and its capabilities are missing, which fails the load only if one is required. Validation still needs the catalog. `degradeTo` may name a contract in a catalog that the control's catalog uses (section 10 below). Why: a fallback could not save an app on a host that never installed the vendor's catalog. *0.1 definitions* whose fallbacks relied on inheriting props or handlers must repeat them; the reference host never inherited them.

**Control behaviour.** A new section, `contracts.md` section 8, settles what the core controls left open: a `select` event's `item` is the app's own element at the picked position, and chart, table and list `select` payloads are typed; `hidden` keeps a node while `when` removes it, and `disabled` passes down; only the app opens a dialog, and a dialog may be drawn inside the app's region; table paging, sorting and selection; which inputs count toward a form; canvas coordinates and lengths; an unknown icon shows nothing; `link` declares `activate`; `progress` and chart series take a `format`; choice values may be strings, numbers or booleans; the format of a date input's value in each mode; keyboard descriptions follow an alternate role when the host uses one; `slider` and `numberInput` refuse a value off their `step`, and `fileInput` refuses a file its `accept` excludes. *0.1 definitions* whose chart `select` handlers read only the plotted fields need no change; those that relied on choice values being strings still work.

## 9. Expressions

These are defined in `expressions.md`.

- **`let(name, value, body)`** binds a name inside an expression.
- **`merge(a, b)`** and **`compact(map)`** combine maps and drop `null` members, so optional fields need no duplicated literals.
- **`list.indexBy(x, key)`**, a list macro in method form, and **`enumerate(list)`** build lookups and give positions.
- **`formatNumber`**, **`formatDate`** and **`relativeTime`** format for people, using `env.locale` and `env.timezone`. Their results are for display only and vary between hosts.
- **`plural(n, forms)`** picks the plural form for `n` in `env.locale`, for display.
- **`atTime(date, "HH:MM", timezone?)`** and **`dateIn(datetime, timezone?)`** convert between local and UTC time.
- **`matches(string, pattern)`** tests a pattern. Patterns here and in a type's `pattern` use a restricted dialect that matches in linear time; a pattern outside it is `type.invalid` or `expression.syntax`. Its meaning is defined by `expressions.md` alone, so an implementation that uses another engine translates `.`, `\s`, `\S` and `\u`. This replaces the 0.1 rule that a type's `pattern` is any ECMAScript regular expression. *0.1 definitions and catalogs* whose patterns use backreferences, lookaround or other features outside the dialect must rewrite them.
- **Typical costs** are tabulated so authors can judge what fits the budget.
- **Long strings are paid for.** A function call costs 1 for every 1,024 code points of each string argument, comparing or ordering two strings costs the same for the shorter of them, and a pattern that is not a string literal costs a fixed 40 to compile. In 0.1 reading a long string cost nothing, so an expression within its budget could still keep a host busy for a long time. *0.1 definitions* are affected only where they work on strings of 1,024 code points or more.
- **Macros in method form.** `x.has(...)`, `x.default(...)` and `x.let(...)` are syntax errors, as `x.can(...)` and `x.canSend(...)` are. In 0.1 the first two parsed and always failed when evaluated.
- **`can`** and **`canSend`** (section 3 above).

*0.1 definitions* that use any of these names as local names in list macros are unaffected; a macro variable may shadow anything.

## 10. Catalogs and contracts

**`personal` trait.** Added to the closed set of traits (section 3 above).

**Paging and aggregates.** An operation MAY declare `paging: { "cursor", "next", "items" }`, where the output is a map type declaring both fields, `items` is a list and `cursor` an optional `string` or `string?` input (`contract.invalidPaging` otherwise). `core:records` `list` declares it, and `core:records` gains `count` and `aggregate` (grouped `count`, `sum`, `min`, `max` and `avg` with a group limit and a `truncated` flag), both `read` under `records.read`. Why: a dashboard over a few thousand records could neither count them nor page through them. *No change.*

**Capability behaviour.** A new section, `contracts.md` section 9, settles what the core capabilities left open: http paths are literal and never normalized, redirects are never followed, forbidden headers are refused and listed, and the response body for empty, binary and malformed content is defined; scheduler behaviour for past times, sessions and limits, and a wake belongs to the person on whose behalf it was scheduled, its rules acting for that person in one of their active sessions or, with none, unattended under the scheduler grant, with wake keys per instance (so a per-person wake includes `user.person.id` in its key), and its scope says plainly that it lets the app run while closed; the current user for `notify.send` and `directory.me` is the person of the acting principal; record filter, sort, paging and aggregate semantics; who may read a file reference; an `interactive` operation is asked of the acting principal's person on an active surface of theirs, and fails with `capability.unavailable` when there is none. `notify.send` and `notify.sendTo` gain `viewInput`, so a notification can open a particular record. *No change.*

**Catalogs may use other catalogs.** A catalog MAY carry `uses: { "catalogs": { alias: { "id", "version" } } }`, as a definition does. Inside it, a type reference may be `alias:TypeName`, a `requires` entry's `contract` may be `alias:contractName`, and `degradeTo` may be `alias:contractName`, each with a version range. The graph of catalogs using catalogs must be acyclic (`uses.catalogCycle`). A control named in a used control's `degradeTo` is itself used, so its `requires` and pricing count. This is how a vendor contract declares a file input the host resolves and checks: it types the field with the core `FileRef`. Why: vendor catalogs copied core types such as `FileRef` and `ChartSeries`, and a host could not tell a copied file handle from plain data. Replaces the 0.1 `catalogId:contractName` form in `requires`. *0.1 catalogs* that used that form must declare the other catalog in `uses` and refer to it by alias; catalogs with copied types should replace them with references.

**Type schemas** gain `minItems`, `maxItems` and `uniqueItems`. *No change.*

**Digests and sidecars.** The digest of a resource that is not JSON, such as a code module or a control implementation, is `sha256-` and the base64url SHA-256 of its bytes; 0.1 defined digests only for JSON. A signature sidecar is named after the document's file name with `.json` replaced by `.sig.json`. Fetching a control's implementation module, or a code module's `module.uri`, is the host's act at install, checked against its digest, and is not egress. *0.1 sidecars* named otherwise must be renamed; digests of JSON documents are unchanged.

**The core catalog README** is now named by the specification as the reference for core controls, their props and the core capabilities.

## 11. Voice

The voice surface is now fully described (`core.md` section 12.3), though still marked as less proven than the others:

- `greeting` is spoken when a voice session starts.
- An intent has `examples` (required, with `{slot}` placeholders naming input fields of the action), an optional `action` (without one the intent only replies), and `reply`, spoken after success with the state after the action, `input`, the new root `output`, `env` and `user` in scope.
- `announce` maps an app event (an `emit` name or `flow:<name>`) to words spoken when it is raised during a voice session.
- Recognition is the host's job and examples are guidance, with a stated minimum: each example is recognized as written, slots are converted to their field's type, a host asks again when it cannot convert, never runs an action whose required input it could not fill, and says so when nothing fits.
- When the action fails the host speaks the error's message, not the reply; for a `confirm` action it asks aloud and proceeds only on a clear yes.
- A control's `surfaces.voice` support level is about reading views aloud and is independent of intents.

Why: 0.1 gave one example and a sentence, so replies could not see results, questions needed dummy actions and nothing could be announced. *0.1 definitions* need no change, though actions that existed only to answer a question can become intents without `action`, and replies can read `output`.

## 12. Reference tools

These are not part of the standard, but they help with the move to 0.2. The reference implementation reads 0.2 only. `oad upgrade <file>` rewrites a 0.1 document to 0.2 where the change is mechanical and lists what needs a decision. `oad catalog <file> [contract]` prints a readable summary of a catalog or one contract. `run`, `approve` and `serve-mcp` accept `--roles` and `--config alias.field=value`. Sample documents for the scripted providers honour record filters, sorting, limits, counts and aggregates, can script a failure, and can mark the host offline. `explain` mentions the flow guards an action is subject to, `require` messages, the schedules of sourced entries and effective sensitivity.

## 13. Not in 0.2

These were considered and left out of 0.2. They remain open.

- Install-time parameters beyond capability `config`.
- Per-person visibility of rows in shared state.
- Sources scoped to a view.
- An app event for a rejected conflicting write.
- Grant lifetimes tied to app data, such as "until the trip".
- Timers whose duration is an expression.
- `send` with a computed event name.
- Listing the holders of an app role.
- A cell template per table column.
- More required color tokens.
- Contracts that extend a contract, generic record types, and asking for provider traits (such as offline queueing).
- Event payloads for agents.
- Not asking for a grant that only a control's fallback would have needed.
- Sharing a live instance as a part.
- A start time for `every`.
- Currency conversion.
- Which of an app's capabilities a control's `requires` is wired to, and whose rate its calls use.
- How a signature's `keyId` leads to a key.
