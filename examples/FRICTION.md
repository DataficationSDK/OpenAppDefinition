# Friction log

Eight example apps were written against OAD 0.1 exactly as specified (`core.md`, `contracts.md`, `expressions.md`, `validation.md` and the core catalog). This file records every place the standard felt forced, missing, ambiguous, verbose or error-prone. Pointers are JSON Pointers into `examples/<app>/<app>.oad.json` unless another file is named.

Severity:

- **Blocks**: the app cannot be written as needed, or the spec contradicts itself so a conforming result is impossible without over-privilege.
- **Awkward**: the app works, but the workaround is verbose, fragile or hides intent.
- **Papercut**: small, but it will be hit often.

Groups are ordered by the worst entry in them, and entries within a group are ordered by severity.

## 1. Validation and egress

### 1.1 `egress.ungranted` fires on props that never reach the network

- **Where:** `word-game` `/surfaces/visual/views/play/body/children/1/props/scene`; `site-inspection` `/surfaces/visual/views/inspect/body/children/1/children/5/children/0/children/2/props/source`.
- **Needed:** a canvas whose scene has only rectangles and text, and thumbnails of photos the app received from `camera.capturePhoto` (host file references).
- **Wrote:** exactly that. The reference validator reports `egress.ungranted` (an error) on both, because `validation.md` section 9 says a `remote` prop "MAY be set only when some capability whose contract has the `egress` trait has a grant request". `core.md` section 6.3 says the opposite for these cases ("Content the host already holds, such as a file reference returned by a capability, is not egress"), and the core catalog's own `image.source` description says file references need no grant.
- **Severity:** blocks. Two apps are non-conforming unless they declare an `http` capability to some unrelated origin and request `http.read`, which is a high-sensitivity permission the app does not need. Every canvas game and every photo app hits this.
- **Proposal:** make the rule value-sensitive: report `egress.ungranted` only when the value is a literal absolute URL, or an expression not typed as coming from a `FileRef`. Better, change the contracts: mark only `Shape` `image.source` as remote (not the whole `scene` prop), and give `image` a separate non-remote `file: FileRef` prop for host files, so validators can tell the two apart statically.
- **Status:** resolved in 0.1. `egress.ungranted` is now reported only for a literal `http` or `https` address, and `core.md` section 6.3 says what counts as a remote address and that the rule is enforced when content is loaded. Both apps pass without a network permission. Telling the two kinds of value apart in the contract is still open.

### 1.2 No way to say a timer is meant to run only in the foreground

- **Where:** `word-game` `/rules/tick/when/every`.
- **Needed:** a one-second game clock that stops when nobody is looking.
- **Wrote:** an `every` rule without a background grant, which is correct, and accepted the `trigger.noBackground` warning.
- **Severity:** papercut. Warnings that cannot be silenced train authors to ignore warnings.
- **Proposal:** an explicit `"foreground": true` on `every` triggers and `after` timers that suppresses the warning and documents intent in the plain-language explanation.
- **Status:** resolved in 0.2. An `every` trigger takes `"foreground": true` (core.md section 9, "Rules"); `word-game` says it on `tick` and validates with no warning.

## 2. Grants, principals and permissions

### 2.1 A grant's `where` cannot narrow capability events

- **Where:** `trip-savings` `/state/deposits/source/refresh/on/2` (`bank.transactionPosted`) with `/grants/readSavingsDeposits/where`.
- **Needed:** refresh savings progress when a deposit lands, while the permission stays limited to incoming money on savings accounts.
- **Wrote:** the event in `refresh.on`. `core.md` section 6 rule 1 now says an event is delivered when a grant "covers the event's scope"; `where` is only described over operation input. So the host may deliver every `transactionPosted`, including card spending on checking accounts, to an app whose grant was carefully narrowed to savings deposits. The approver is shown the narrow `where` and gets the wide event stream.
- **Severity:** blocks (a privacy hole the definition cannot close; leaving the event out is the only safe choice).
- **Proposal:** apply `where` to events too, with the payload as `input`, or let contracts declare event subscription inputs (as operations have inputs) that `where` constrains. Validators should flag a narrowed grant whose scope also covers a used event.
- **Status:** resolved in 0.1. A grant's `where` is now applied to event payloads as `input`, and an event that fails it, or lacks a field it reads, is withheld (`core.md` section 6). `grant.eventWithheld` warns when a used event can never pass. The example finance catalog's `transactionPosted` now carries `accountKind` and `direction` so the narrowed grant here still receives deposits. Subscription inputs declared by the contract are still open.

### 2.2 Grants in a shared, multi-user app have no defined owner

- **Where:** `purchase-approval` `/flows/approval/states/managerReview/enter/0` (Sam's submit notifies Marisol), `/flows/approval/states/managerReview/after/P3D` (a timer with no acting person), `/grants/notifyApprovers`.
- **Needed:** one approval process shared by a team, with notifications, directory look-ups and an escalation timer.
- **Wrote:** ordinary grant requests. The spec never says whether each member approves the grants separately, whose `rate` a team-wide timer consumes, or which principal the P3D escalation runs as ("on behalf of the user whose state they act on" has no answer for `shared` state). Roles are covered only for single-user installs ("a person who installs an app for their own use holds every declared role"); for a shared instance, whether the installer is also `finance` is left to the host.
- **Severity:** blocks for any real deployment; the definition is written, but its meaning depends on host guesses.
- **Proposal:** define instance grants for `shared` state (approved once by the instance owner, shown to members) separately from per-user grants; state that rules and timers on shared state run as the app principal under instance grants; and say how roles are assigned in a shared instance when no directory supplies them.

### 2.3 Optional grants that were declined are invisible to the app

- **Where:** `trip-planner` `/parts/savings/grants/progressNotices` (declined); `trip-savings` `/rules/celebrateGoal/do/3/onError`; `support-dashboard-premium` `/surfaces/visual/views/overview/body/children/3/props/exportable`.
- **Needed:** skip a notification, or hide an export button, when the permission was not given.
- **Wrote:** `onError` on every call to swallow `grant.denied`, and `exportable: "=capabilities.files.available"`, which is still `true` when the grant was declined, so the vendor chart offers an export that will fail.
- **Severity:** awkward.
- **Proposal:** expose `grants.<name>.held` (boolean) in expressions, or make `capabilities.<alias>` report the scopes actually held (`capabilities.files.scopes`).

### 2.4 `where` cannot name the operation

- **Where:** `purchase-approval` `/grants/lookUpPeople/where` (`"!has(input.text)"`).
- **Needed:** allow `directory.manager` and `directory.members` but not `directory.find`, which share `directory.read`.
- **Wrote:** a test for the absence of `find`'s only input field. It works by accident of field names and breaks if another operation gains a `text` field.
- **Severity:** awkward.
- **Proposal:** an optional `operations: [...]` list on capability grant requests, or an `operation` root in `where`.

### 2.5 `fileInput` captures photos with no grant; `media.capturePhoto` needs a high-sensitivity one

- **Where:** `site-inspection` `/surfaces/visual/views/inspect/body/children/1/children/5/children/0/children/5/props/capture` against `/grants/problemPhotos`.
- **Needed:** a photo of a problem, with the camera capability optional.
- **Wrote:** `camera.capturePhoto` behind `media.camera` (sensitivity high), and as a fallback `core:fileInput` with `capture: "camera"`, which yields the same photo with no grant at all.
- **Severity:** awkward (the permission model is inconsistent, and an author minimizing prompts will always pick the control).
- **Proposal:** say explicitly that a person's own act through a control is not a permissioned effect (and reserve `media` for app-initiated capture), or make `capture: "camera"` require the camera scope.

### 2.6 A control's `requires` has no defined binding

- **Where:** `catalogs/com.example.premium-charts.oadcatalog.json` `/contracts/breakdownChart/requires/0`; `support-dashboard-premium` `/capabilities/files`, `/grants/chartExport`.
- **Needed:** the vendor chart saves its export through `files.save`.
- **Wrote:** an optional `core:files` capability and an optional grant. Nothing defines which capability alias the control's implementation uses, whose rate it consumes, whether the grant is requested when the node renders its `fallback`, or how a requirement on a configured capability (an `http` origin) would be matched.
- **Severity:** awkward.
- **Proposal:** let a node name the capability alias that satisfies each requirement (`"requires": { "org.openappdefinition.core:files": "files" }`), and state that a grant requested only to satisfy a control's requirement is not requested when the control resolves to its fallback.

### 2.7 Does `where` see defaults?

- **Where:** `trip-savings` `/grants/readSavingsDeposits/where` (`input.accountKind == 'savings' && input.direction == 'in'`); both fields have defaults in the contract.
- **Needed:** to know whether a call that omits a defaulted field is evaluated with the default or with the field absent (absent makes the expression fail, which counts as not-true and denies the call).
- **Wrote:** every field the `where` reads, explicitly, in the source's `with`.
- **Severity:** papercut, but it silently denies calls.
- **Proposal:** state that `where` sees the operation input after defaults are applied.

### 2.8 Grant lifetimes cannot follow app data

- **Where:** `trip-savings` `/grants/readSavingsDeposits/duration` (`P1Y`); `trip-planner` `/parts/savings/grants/readSavingsDeposits/duration` (`P9M`).
- **Needed:** bank access "until the trip".
- **Wrote:** fixed guesses, which either outlive the trip or expire before it.
- **Severity:** papercut.
- **Proposal:** an optional `until` expression over state, evaluated when the grant is issued and shown to the approver as a date.

### 2.9 Directory role names and app role names are separate namespaces

- **Where:** `purchase-approval` `/actions/findFinanceTeam/steps/0/with/role` (`"finance"`) and `/roles/finance`.
- **Needed:** notify everyone who holds the app's `finance` role.
- **Wrote:** `directory.members({ role: "finance" })`, whose role is "as the directory knows it", hoping it matches the app role that `user.roles` reports.
- **Severity:** papercut.
- **Proposal:** a way to list principals holding an app role (`directory.members` documented to accept app role names, or a host-provided `roles.<name>.members`).

### 2.10 Work with nobody present reaches only the owner's values

- **Where:** `site-inspection` `/rules/retryWaiting` and `/state/queued`.
- **Needed:** send every inspector's finished reports in the background, on a host that several inspectors share.
- **Wrote:** the finished reports in `user` state, so the background retry finds them. Work with nobody present runs for the owner with no device, so it sees the owner's `user` values only: the reports of anyone else wait until that person opens the app.
- **Severity:** awkward.
- **Proposal:** let a rule with an `every` trigger run once for each person who holds the grant behind it (or for each person with a non-empty value of a named entry), each run on behalf of that person and under that person's grants.
- **Status:** resolved in 0.2 for this app, by a wake in place of the `every` rule. A scheduler `wake` belongs to the person on whose behalf it was scheduled (`core.md` section 6.4.4, `contracts.md` section 9), and its rules run for that person with nobody present. When Finish leaves a report waiting, `/actions/wakeForWaiting` asks for one wake per person (key `waiting:${user.person.id}`), and `/rules/sendOnWake` sends that person's waiting reports when it comes; a host shared by several inspectors sends each one's reports in the background. An `every` rule with nobody present still runs for the owner only, so `/rules/retryWaiting` is now `foreground: true` and retries only while the app is open.

## 3. Sourced state and data access

### 3.1 A source is one call: no paging through, no aggregates

- **Where:** `support-dashboard` `/state/overview/source/with/limit` (500), `/state/chartIsPartial`.
- **Needed:** open tickets counted by priority across a few thousand tickets.
- **Wrote:** counts over the 500 most recently updated open tickets, a caption admitting the chart is partial, and `total` for the headline number. `core:records` has no count or group operation and `list` caps at 500 per page.
- **Severity:** blocks for accurate dashboards over real data.
- **Proposal:** add `count` (with `filter`) and `aggregate` (`groupBy` field, `count`/`sum`) operations to `core:records`; separately, allow a source to follow cursors (`"pages": "all"` with a row cap) within the grant's rate.
- **Status:** resolved in 0.2 for counting and grouping. `core:records` has `count` (with `filter`) and `aggregate` (`groupBy`, and `count`, `sum`, `min`, `max` and `avg` measures, with a group limit and a `truncated` flag), both `read` under `records.read` (`contracts.md` section 9), and `list` declares `paging`. `support-dashboard` does not use them yet: `/state/overview` still lists the 500 most recently updated open tickets and `/state/chartIsPartial` still says when the chart counts only those. A source that follows cursors is still open.

### 3.2 No step to re-read a source

- **Where:** `support-dashboard` `/surfaces/visual/views/home/body/children/2` (error alert); `trip-savings` `/surfaces/visual/views/home/body/children/2`.
- **Needed:** a "Try again" button after a failed read, and pull-to-refresh.
- **Wrote:** error messages that tell the user to wait for the next scheduled refresh.
- **Severity:** awkward (every error state is a dead end).
- **Proposal:** a `{ "refresh": "state.overview" }` step.

### 3.3 Sourced values, persistence and edge triggers

- **Where:** `trip-savings` `/state/celebrated`, `/rules/celebrateGoal/if`, `/rules/warnWhenBehind/when/becomes`, `/state/lastBehindNotice`.
- **Needed:** "celebrate once when savings pass half the goal".
- **Wrote:** a stored `celebrated` list consulted in every rule's `if`, and a `becomes` that includes `sources.deposits.status == 'ready'`. The spec does not say whether a sourced value survives a restart. If it does not, `saved` drops to zero on every open and rises again when the bank answers, so every `becomes` over it re-fires; the readiness clause in turn makes the trigger flap on every refresh.
- **Severity:** awkward, and easy to get wrong: a naive `becomes` spams notifications.
- **Proposal:** state that sourced values are cached across sessions with `updatedAt`, and that `becomes` triggers are evaluated only after the initial reads settle; optionally add `"once": true` to a `becomes` trigger, recorded by the host.

### 3.4 Rate limits and automatic refresh do not know about each other

- **Where:** `support-dashboard` `/grants/readTickets/rate`, `/state/ticketPage/source/refresh`.
- **Needed:** re-query on each filter change without exhausting the grant.
- **Wrote:** a generous rate (600 an hour) and a search form that only applies on submit, to avoid a call per keystroke.
- **Severity:** awkward.
- **Proposal:** `refresh.debounce` (a duration), and a host rule that refreshes are coalesced and deferred rather than failed when the next one would exceed `rate`.

### 3.5 Sourced types are implicitly nullable, and narrowing is undefined

- **Where:** `trip-savings` `/state/deposits/type`; `expense-agent` `/state/policy/type`; `support-dashboard` `/state/overview/type` (`TicketPage` where the operation returns `core:RecordPage`).
- **Needed:** honest types for values that are `null` until the first read, and a typed record shape for a generic records collection.
- **Wrote:** non-nullable types as in the spec's own example, then `default(...)` at every read; and a local `TicketPage` type narrower than the operation output, with no statement of what happens when the provider returns something that does not match.
- **Severity:** awkward.
- **Proposal:** say sourced entries are always nullable (or require `?`), and that a source output is validated against the entry's declared type with a mismatch reported as `sources.<name>.status == 'error'` and `state.invalidValue`.

### 3.6 Sources cannot depend on the current view

- **Where:** `support-dashboard` `/surfaces/visual/views/ticket/body/children/1/each/in`.
- **Needed:** a ticket detail view that loads one ticket.
- **Wrote:** a detail view that searches the current page of results, with a fallback message when the ticket has moved off the page.
- **Severity:** awkward.
- **Proposal:** view-scoped sources (`views.<v>.sources`, with `view` in scope) that load while the view is shown.

### 3.7 Does a source refresh unattended?

- **Where:** `expense-agent` `/state/knownClaims`, `/rules/pollClaims`.
- **Needed:** follow claim status every six hours in an app no one opens.
- **Wrote:** stored state updated by an `every` rule that calls `listClaims`, because the spec only says `every` rules and `after` timers need the `background` trait; it is silent on `refresh.every`.
- **Severity:** awkward.
- **Proposal:** state that `refresh.every` follows the same rule as `every` triggers.

## 4. State model

### 4.1 Install-time parameters do not exist

- **Where:** `trip-savings` `/state/goal/initial`, `/state/targetDate/initial`; `support-dashboard` `/capabilities/helpdesk/config/collection`; `site-inspection` `/capabilities/reports/config/collection`.
- **Needed:** "$5,000 by next summer" without putting the user's details in a shareable file, and an organization's collection name that differs per deployment.
- **Wrote:** seed values and a computed date in `initial`, and hard-coded collection names in `config` (which sees only `env`). Sharing the dashboard means editing the file.
- **Severity:** awkward (it pushes per-user and per-organization values into the definition, against section 7's ownership principle).
- **Proposal:** a top-level `parameters` field map, asked for at install, readable in `initial` and `config`, and stored with the instance rather than the file.

### 4.2 Form drafts and form errors must be app state

- **Where:** `trip-planner` `/state/draftDestination` through `/state/formError` (eight entries), and every form `submit` handler such as `/surfaces/visual/views/editTrip/body/on/submit`.
- **Needed:** forms.
- **Wrote:** a session-scoped state entry per field, a `formError` entry, an `onError` that copies the error into it, an `if` that navigates only on success, and a button handler that pre-fills drafts before navigating.
- **Severity:** awkward (the bulk of every visual surface is this plumbing, and every draft is also an agent resource unless excluded).
- **Proposal:** view-local state (`views.<v>.state`, gone when the view closes), and let a failed handler step show its error on the enclosing form automatically.

### 4.3 Derived helpers leak as agent resources

- **Where:** `support-dashboard` `/state/byPriority`; `word-game` `/state/tileStart`, `/state/scene`; `expense-agent` `/state/limits`.
- **Needed:** intermediate values that exist only because expressions have no local bindings.
- **Wrote:** derived entries, then `resources.include` lists to keep them off the agent surface.
- **Severity:** awkward.
- **Proposal:** expression-level `let` (see 6.1), and an `internal: true` flag on state entries that keeps them off agent surfaces and exports.

### 4.4 Derived values inside a transaction, and derived values that read `user`

- **Where:** `expense-agent` `/flows/review/states/filed/on/check/0/if` (reads `state.findings` right after `/actions/fileExpenses/steps/0/do/0` appended the expense); `purchase-approval` `/surfaces/visual/views/home/body/children/1/when`.
- **Needed:** a policy check that sees the expense just filed; "requests waiting for me".
- **Wrote:** the transition relies on derived state reflecting pending writes, which the spec implies ("steps see their own pending writes") but does not say for derived entries. For "waiting for me" a derived entry reading `user` would have one value per viewer, which the spec does not address, so the filter is repeated in views and in a `myQueue` action instead.
- **Severity:** awkward.
- **Proposal:** state that derived entries read inside a transaction reflect its pending writes, and either allow `user` in `derive` with per-principal evaluation (and say what an agent resource returns) or forbid it.

### 4.5 `reject` conflicts and offline writes

- **Where:** `site-inspection` `/state/checklist/conflict`; `purchase-approval` `/state/settings/conflict`.
- **Needed:** an edit made offline on one device that collides with a newer one must not be lost silently.
- **Wrote:** `reject`. The action that wrote offline completed long ago when the conflict is detected at sync; the spec does not say who is told, whether the action's other writes stay, or how the app can react.
- **Severity:** awkward.
- **Proposal:** define when conflicts are detected, and raise an app event (`state:conflict` with the entry, the rejected value and the current one) that rules can handle.
- **Status:** `site-inspection` no longer has this: its checklist is fixed, so `/state/checklist` has no conflict policy and no action writes it. `purchase-approval` `/state/settings/conflict` still does.

## 5. Actions, steps and transactions

### 5.1 Retries of outside effects duplicate them

- **Where:** `site-inspection` `/actions/fileReport/steps/0` (run per queued inspection by `/actions/sendWaiting`); `expense-agent` `/actions/submitClaim/steps/0`.
- **Needed:** send a queued report exactly once.
- **Wrote:** call, then mark sent. If anything after the call fails, the action's writes are discarded but the report was filed, so the next retry files it again. Nothing in a step or contract lets the provider deduplicate.
- **Severity:** blocks for anything with money or records (the app cannot be made correct).
- **Proposal:** a host-generated idempotency key per step invocation, readable as `env.invocation`, and a contract convention that `write` and `external` operations accept it.
- **Status:** `site-inspection` no longer has this: the call is now `/actions/fileReport/steps/1`, with `once` keyed to the inspection (core.md section 8.3), so a retry after a lost write repeats the recorded filing and does not file the report again. `expense-agent` `/actions/submitClaim/steps/0` is unchanged.

### 5.2 `onError` cannot supply a value for `as`

- **Where:** `purchase-approval` `/actions/findManagerOf`, `/actions/findFinanceTeam`; `word-game` `/actions/wordsIn`.
- **Needed:** "look up the manager, or carry on with nobody".
- **Wrote:** an internal helper action per call whose `onError` is `[{ "return": null }]`, then `run` with `as`. After a plain `call` with `onError`, the `as` name is unbound and later steps fail.
- **Severity:** awkward.
- **Proposal:** `"orElse": <dynamic value>` on `call`, `run` and `code`, bound to `as` when the step fails.

### 5.3 Screens re-implement guards to decide what to show

- **Where:** `purchase-approval` `/surfaces/visual/views/home/body/children/1/when`, `/surfaces/visual/views/home/body/children/1/children/0/props/items`, `/surfaces/visual/views/request/body/children/1/children/3/when`, `/actions/myQueue/steps/0/return`.
- **Needed:** show the approve panel only to someone the flow will let approve.
- **Wrote:** the flow's `allow` logic copied four times. The copies will drift from the flow.
- **Severity:** awkward and error-prone.
- **Proposal:** a side-effect-free expression function that evaluates guards: `can('approveRequest', { 'id': r.id })` for actions, and `flows.approval.can(key, 'approve')` for transitions.

### 5.4 Optional inputs: absent or null?

- **Where:** `trip-savings` `/actions/setGoal/allow` (`default(input.by, null)`); `support-dashboard` `/actions/filterTickets/steps/0/to` (`has(input.priority)`).
- **Needed:** optional fields without defaults.
- **Wrote:** `default(...)` or `has(...)` around every read, because an absent field makes `input.by` fail with `missing`.
- **Severity:** papercut.
- **Proposal:** say whether an absent optional field is absent or `null` in `input`; if absent, recommend `has` in the spec text.

### 5.5 `patch` cannot read the element it patches

- **Where:** `site-inspection` `/actions/takePhoto/steps/1/then/0/with/photos`; `trip-planner` `/actions/updateCost/steps/0/with`.
- **Needed:** append a photo to one answer's `photos`; keep a field when the input omits it.
- **Wrote:** a second `find` over the whole list inside `with` to fetch the element again, since `item` is in scope only in `where`.
- **Severity:** awkward.
- **Proposal:** put `item` (and `index`) in scope for `with` when `where` is present.

### 5.6 Nothing links app records to the audit log

- **Where:** `expense-agent` `/types/Expense/properties/filedBy`, `/types/Expense/properties/onBehalfOf`, `/types/Expense/properties/filedVia`.
- **Needed:** an expense record that says which audited invocation filed it and which claim submission carried it.
- **Wrote:** copies of `user.id`, `user.onBehalfOf.id` and `env.surface` into each record. The host's audit chain exists but cannot be referenced.
- **Severity:** awkward.
- **Proposal:** `env.invocation` (the audit record id of the current invocation), which also serves as the idempotency key of 5.1.

### 5.7 `confirm` and unattended execution

- **Where:** `expense-agent` `/actions/submitClaim/confirm`, `/rules/pollClaims`.
- **Needed:** to know whether a rule or schedule may run a `confirm` action.
- **Wrote:** no unattended submission, to stay safe.
- **Severity:** papercut.
- **Proposal:** state that a `confirm` action run from a rule, flow or schedule fails with `action.forbidden` unless a person confirmed the originating invocation.

### 5.8 `send` takes only a literal event name

- **Where:** `expense-agent` `/actions/settleClaim/steps/0/then/0/do/0`.
- **Needed:** send `pay` or `refuse` depending on the claim.
- **Wrote:** an `if` with two `send` steps.
- **Severity:** papercut.

## 6. Expressions

### 6.1 No local bindings

- **Where:** `expense-agent` `/state/findings/derive` (repeats `state.limits[e.category][0]` eight times); `word-game` `/actions/dealRound/steps/0/to` (the same filtered list twice); `site-inspection` `/actions/fileReport/steps/0/with/fields` (the same `find` six times).
- **Needed:** name a sub-result once.
- **Wrote:** repetition, or helper derived state (4.3).
- **Severity:** awkward (the longest expressions in the examples are mostly repetition, and cost budget is spent on it).
- **Proposal:** CEL's `cel.bind(name, value, body)`, or a `let` form.
- **Status:** `site-inspection` no longer has this: `/actions/fileReport/steps/0` is a `let` step that finds the waiting report once, and the fields of `/actions/fileReport/steps/1/with/fields` read it.

### 6.2 No conditional keys or object merge

- **Where:** `expense-agent` `/actions/submitClaim/steps/0/with/lines` (the whole claim line written twice to omit an absent `receipt`); `trip-planner` `/actions/updateCost/steps/0/with`; `purchase-approval` `/actions/editDraft/steps/0/with`.
- **Needed:** omit an optional field, and "change only what was given".
- **Wrote:** duplicated object literals behind a ternary, and re-reads of the current value as the fallback for every field.
- **Severity:** awkward (with two optional fields it is four copies).
- **Proposal:** `merge(a, b)` and `compact(map)` (drops `null` members), or a spread in map literals.

### 6.3 No formatting for numbers, money and dates in text

- **Where:** `trip-savings` `/rules/warnWhenBehind/do/3/with/body`; `support-dashboard` `/surfaces/visual/views/home/body/children/1/props/value`; `purchase-approval` `/surfaces/visual/views/request/body/children/1/children/6/children/0/slots/item`.
- **Needed:** "Put aside $89.97 a week", "Updated 12 minutes ago", "3 Nov, 09:01".
- **Wrote:** `round(...)` without a currency, manual minute arithmetic, and raw ISO timestamps in the request history.
- **Severity:** awkward (text output looks unfinished; only `stat` and `table` format values).
- **Proposal:** deterministic, locale-aware `formatNumber(n, style, currency?)`, `formatDate(d, style)` and `relativeTime(d)` using `env.locale` and `env.timezone`.
- **Status:** resolved in 0.2. `formatNumber`, `formatDate`, `relativeTime` and `plural` are in expressions.md section 8.6, and the examples use them for money, dates and "Updated a minute ago".

### 6.4 No time zone conversion

- **Where:** `expense-agent` `/rules/deadlineReminder`.
- **Needed:** "remind me at 9 in the morning, three days before the deadline", via `scheduler.wakeAt`.
- **Wrote:** a daily `every` rule instead, because `wakeAt` takes a UTC datetime and nothing turns a local date and time into one.
- **Severity:** awkward.
- **Proposal:** `atTime(date, 'HH:MM', timezone)` returning a UTC datetime, and `toLocal(datetime, timezone)`.

### 6.5 No map from a list; no index in list macros

- **Where:** `site-inspection` `/state/answerByItem/derive` (then `[0]` at every read); `word-game` `/types/Tile/properties/pos`, `/actions/shuffleTiles/steps/0`.
- **Needed:** look answers up by item; lay tiles out by position.
- **Wrote:** `groupBy` plus `[0]`, and a stored `pos` per tile set from an `each` step's `index`, because `map` has no index.
- **Severity:** papercut.
- **Proposal:** `indexBy(list, x, key)` and a three-argument macro form `list.map(i, x, body)`.

### 6.6 `index` means two things in one step

- **Where:** `word-game` `/actions/shuffleTiles/steps/0/do/0`.
- **Needed:** set each tile's `pos` to the enclosing `each` position.
- **Wrote:** `{ "patch": "state.tiles", "where": "item.id == shuffled.id", "with": { "pos": "=index" } }`. In `where`, `index` is the patched element's position; in `with` it is the `each` position. It reads as the same name with two meanings, and depends on `with` not having `item`/`index` in scope (which 5.5 proposes to change).
- **Severity:** papercut, but a likely source of bugs.
- **Proposal:** let `each` name its index (`"index": "n"`), or rename the position in `where` to `position`.
- **Status:** `word-game` no longer has this: the `each` of `/actions/shuffleTiles/steps/0` names its position with `indexAs: "place"`, and the patch writes `pos: "=place"`.

### 6.7 Category order needs fixed lists

- **Where:** `support-dashboard` `/state/priorityChart/derive`; `trip-planner` `/state/costByCategory/derive`.
- **Needed:** urgent, high, normal, low in that order.
- **Wrote:** a literal list of priorities mapped over the `groupBy` result, since map keys come back in code point order.
- **Severity:** papercut.
- **Proposal:** `sortBy` with an explicit ranking, such as `orderBy(list, x, x.priority, ['urgent', 'high', 'normal', 'low'])`.

### 6.8 The fixed budget caps quadratic checks at modest sizes

- **Where:** `expense-agent` `/state/findings/derive` (per-day sums and duplicate detection are both quadratic); `word-game` `/code/findWords`.
- **Needed:** policy checks over a month of expenses.
- **Wrote:** checks over open expenses only, which keeps the list small. The word list scan needs about 150,000 units against a budget of 100,000, so it is code.
- **Severity:** papercut (fine for these apps; worth stating as guidance).
- **Proposal:** document typical costs in `expressions.md`, and with `let` (6.1) much of the repeated cost disappears.

## 7. Flows and rules

### 7.1 A flow's state field is ordinary data

- **Where:** `expense-agent` `/actions/fileExpenses/steps/0/do/0/value/status`; `purchase-approval` `/actions/requestPurchase/steps/0/value/status`.
- **Needed:** guarantee that an expense becomes `ready` only through the flow's guards.
- **Wrote:** the initial status explicitly (the spec does not say whether reads see `initial` before the first transition). Nothing stops any action from `patch`ing `status` to `approved` and skipping every `allow`.
- **Severity:** awkward (the strongest guarantee in an approval app is bypassable).
- **Proposal:** make the `field` of a collection flow writable only by the flow (a load-time error elsewhere), and have the host write `initial` into elements appended without it.

### 7.2 Timers are literal

- **Where:** `purchase-approval` `/flows/approval/states/managerReview/after/P3D`.
- **Needed:** an escalation delay finance can configure, next to the limit in `/state/settings`.
- **Wrote:** a fixed three days.
- **Severity:** papercut.
- **Proposal:** `after` as a list of `{ "in": expression, "to", "do" }`.

### 7.3 Who acts in a timer transition?

- **Where:** `purchase-approval` `/flows/approval/states/escalated/enter/1/then/1/value/by`.
- **Needed:** record who escalated.
- **Wrote:** `user.id` and `user.name`, which presumably are the app principal's, but the spec says only that rules run as the app principal; `after` transitions are not mentioned.
- **Severity:** papercut.
- **Proposal:** state that `after` transitions and their `enter`/`exit` steps run as the app principal with `user.kind == 'app'`.

## 8. Visual surface

### 8.1 Repeated rows cannot bind

- **Where:** `site-inspection` `/surfaces/visual/views/inspect/body/children/1/children/5/children/0/children/0/on/change` and `/surfaces/visual/views/inspect/body/children/1/children/5/children/0/children/1/on/change`.
- **Needed:** a pass/fail choice and a note field per checklist item.
- **Wrote:** `value` props plus `change` handlers that run an action per change, including one action per keystroke for notes, because paths have no index or key and so `bind` cannot target a list element.
- **Severity:** awkward (every editable list in every app needs this).
- **Proposal:** a keyed path form for binding to list elements, such as `state.answers[id=a1].note`, or a node-level `bindItem` that binds relative to the element a template is drawing.

### 8.2 A prop cannot be left out conditionally

- **Where:** `support-dashboard` `/surfaces/visual/views/home/body/children/6/props/total`.
- **Needed:** pass the total only when the help desk reports one.
- **Wrote:** `"=default(state.ticketPage.total, null)"`, which is `null` for a prop typed `integer 0..`.
- **Severity:** papercut.
- **Proposal:** a prop that evaluates to `null` and is not nullable counts as absent.

### 8.3 Notifications cannot open a specific record

- **Where:** `purchase-approval` `/flows/approval/states/managerReview/enter/0/with/view`.
- **Needed:** "open this request".
- **Wrote:** `"view": "home"`, where the request is somewhere in "Waiting for you"; `notify.send` and `sendTo` take a view name but not its input.
- **Severity:** papercut.
- **Proposal:** a `viewInput` field on both notify operations.

### 8.4 Cursor paging against a numbered table

- **Where:** `support-dashboard` `/actions/goToPage/allow`, `/state/cursors`.
- **Needed:** page through a help desk that pages by cursor.
- **Wrote:** a list of cursors per page visited, and a guard that refuses jumps to unvisited pages, which the table's page control nevertheless offers.
- **Severity:** papercut.
- **Proposal:** a table prop `paging: "numbered" | "cursor"` that shows only previous and next in cursor mode.

### 8.5 One cell template for all custom columns; list keys must be fields

- **Where:** `trip-planner` `/surfaces/visual/views/home/body/children/6/children/0/slots/cell`; `purchase-approval` `/surfaces/visual/views/request/body/children/1/children/6/children/0/props/itemKey`.
- **Needed:** a toggle in one custom column and a button in another; a list of history entries, which have no id.
- **Wrote:** a stack with two children switched on `column.field`; `itemKey: "at"`, which is not guaranteed unique.
- **Severity:** papercut.
- **Proposal:** per-column templates (`slots` keyed `cell.<field>`), and allow lists to key by position when items have no identity.

### 8.6 Canvas colors beyond the required tokens

- **Where:** `word-game` `/state/scene/derive`.
- **Needed:** a recessed color for used tiles and the timer track.
- **Wrote:** `neutral` and `outline`, since `surfaceSunken` exists in the default design system but not in the required minimum.
- **Severity:** papercut.
- **Proposal:** add one or two surface variants to the required color tokens.

## 9. Voice surface

### 9.1 Questions need dummy actions, replies cannot see results, and nothing can be announced

- **Where:** `word-game` `/actions/readLetters`, `/actions/checkProgress`, `/surfaces/voice/intents/guess/reply`, `/rules/tenSecondWarning`.
- **Needed:** "what are my letters?", a reply built from what the guess returned, and "ten seconds left!" spoken in the car.
- **Wrote:** two actions that only return a string; replies that re-read `state.lastMessage` because a reply's scope has no action output; and a ten-second warning that only shows on screen.
- **Severity:** awkward for a voice-first app.
- **Proposal:** intents with a `reply` and no `action`; the action's output as `output` in `reply`; and `announce` entries on the voice surface that speak on app events.

## 10. Parts

### 10.1 Part events cannot be passed to agents directly

- **Where:** `trip-planner` `/rules/passOnMilestone`, `/surfaces/agent/events/include`.
- **Needed:** let an agent following the trip see the savings part's milestones.
- **Wrote:** a rule that re-emits each part event under a new name, because `events.include` accepts only app events and `flow:` names.
- **Severity:** papercut.
- **Proposal:** accept `part.event` in `events.include`.

### 10.2 Driven inputs change part behavior in ways the part did not plan for

- **Where:** `trip-planner` `/parts/savings/with`; `trip-savings` `/state/targetDate/type`.
- **Needed:** drive the goal from trip costs and the deadline from the departure date.
- **Wrote:** that. Raising the goal from 0 to the first cost makes the part's `celebrateHalfway` fire at once if cash was already saved, and a trip with no date drives `null`, so every driven input of a part has to be nullable.
- **Severity:** papercut.
- **Proposal:** say in section 13 that a driven input's type must accept every value the parent can drive, including `null`, and that validators check the `with` expression's type against it.

### 10.3 A part cannot ask whether an input is driven

- **Where:** `goal` `/state/given`, `/state/count/derive`, `/surfaces/visual/views/card/body/children/2/children/0/when`.
- **Needed:** a card that keeps and steps its own count when it runs alone, and shows the count an including app gives it, without the steppers, when it is a part.
- **Wrote:** the input `count` drives a nullable `state.given` that nothing else writes; the count shown is `default(state.given, state.own)`, and the steppers are drawn `when` `state.given == null`. It works because an app that includes the card never drives `null`; one that did would bring the steppers back.
- **Severity:** papercut. Every part meant to be useful alone as well meets it.
- **Proposal:** let an expression ask whether an input is driven, such as `driven('count')`, true while a parent's `with` names it.

### 10.4 `oad validate` and `oad look` do not follow the relative hint that `oad run` and `oad pack` follow

- **Where:** `book-club` `/uses/definitions/goalCard/source`.
- **Needed:** check and look at the club as it lies beside `goal`.
- **Wrote:** `--registry examples/goal` on `oad validate` and `oad look`. Without it, `oad validate` reports `uses.definitionNotFound`, and `oad look` adds that `../goal/goal.oad.json` lies outside the app's folder and was not read, while `oad run` and `oad pack` find the card by the same hint.
- **Severity:** papercut. The same reference resolves for one command and not for the next.
- **Proposal:** follow a relative `source` hint in every command that resolves references, or say in each command's help which do.
- **Status:** resolved in 0.2 for the commands that check or describe an app. `oad validate`, `explain`, `manifest`, `diff`, `patch`, `asset`, `upgrade` and `unpack` find an included app the way `oad run` and `oad pack` do, relative `source` hints included, so the club validates as it lies beside `goal`. `oad look` still follows a hint only when it stays inside the app's folder.

### 10.5 The playground cannot hand over the one file

- **Where:** the playground's Book club sample.
- **Needed:** a visitor who likes the club takes it away and opens it elsewhere.
- **Wrote:** nothing the visitor can use. Save writes the document as the playground shows it, the club without `included`, which on another computer does not find Goal; Copy copies the same text; App info in the playground has no Download. Only `oad pack` and Download on the page `oad run` serves write the file with Goal inside.
- **Severity:** awkward for a sample whose point is the one file.
- **Proposal:** let the playground's Save write the carried form when the document includes apps, as the host's Download does, and say so on the button.
- **Status:** resolved in 0.2. Save in the playground writes the club with Goal in `included`, the same bytes `oad pack` writes, and says what the file holds. The text in the editor stays as it is, and Copy still copies that text.

### 10.6 A progress bar repeats a count put in its label

- **Where:** `goal` `/surfaces/visual/views/card/body/children/0/props`.
- **Needed:** "5 of 8 books" over the bar.
- **Wrote:** the bar as a fraction (`value` from 0 to 1, `format` `percent`), because with `value` 5 and `max` 8 the host writes its own "5 of 8 (63%)" beside a label that already says 5 of 8.
- **Severity:** papercut.
- **Proposal:** let a progress bar leave out its own figure, or let its label stand in for it.

### 10.7 No step moves an element of a list

- **Where:** `book-club` `/actions/finishBook/steps/1`.
- **Needed:** the book just finished at the head of the Finished list.
- **Wrote:** a second step that sets the whole list to the other books followed by the finished one, `state.books.filter(b, b.id != input.id) + state.books.filter(b, b.id == input.id)`, and the list shown in reverse.
- **Severity:** papercut.
- **Proposal:** a `move` step with a path, a `where` and a place (`first`, `last`, or before an element).

## 11. Catalogs, contracts and trust

### 11.1 Catalog types cannot reference another catalog's types

- **Where:** `catalogs/com.example.expenses.oadcatalog.json` `/types/ReceiptFile`; `catalogs/com.example.premium-charts.oadcatalog.json` `/types/Series`, `/types/NumberFormat`.
- **Needed:** a receipt attachment typed as the core `FileRef`, and a chart series typed as the core `ChartSeries`.
- **Wrote:** copies of both types. They will drift from the originals, and a host cannot tell that a `ReceiptFile` is a host file handle.
- **Severity:** awkward.
- **Proposal:** a catalog-level `uses.catalogs` with `alias:Type` references, as definitions have.

### 11.2 No declared compatibility between contracts in different catalogs

- **Where:** `support-dashboard-premium` `/surfaces/visual/views/overview/body/children/3/fallback`; `catalogs/com.example.premium-charts.oadcatalog.json` `/contracts/breakdownChart/intent`.
- **Needed:** a vendor chart that is a drop-in replacement for `core:chart`.
- **Wrote:** the claim in prose only, and every prop and handler twice: once on the vendor node and once on its `fallback`. `degradeTo` only names contracts in the same catalog.
- **Severity:** awkward.
- **Proposal:** `"extends": "org.openappdefinition.core:chart@^0.1.0"` on a contract: validators check it is a superset, and a host lacking the control falls back to the base contract with the shared props automatically, so `fallback` is needed only when the replacement differs.

### 11.3 Digests of non-JSON modules are undefined; implementation digests are unverifiable here

- **Where:** `catalogs/com.example.premium-charts.oadcatalog.json` `/contracts/breakdownChart/implementations/0/digest`.
- **Needed:** pin a JavaScript module.
- **Wrote:** a placeholder digest in the right format. The spec defines a digest as SHA-256 of canonical JSON, which a JavaScript file is not; code modules' `module.digest` has the same gap.
- **Severity:** papercut (blocks verification in practice).
- **Proposal:** define the digest of a non-JSON resource as SHA-256 of its bytes, same encoding.

### 11.4 Signature sidecar naming and key discovery

- **Where:** `catalogs/com.example.premium-charts.oadcatalog.sig.json`, `catalogs/keys.json`.
- **Needed:** a signed vendor catalog a host can check.
- **Wrote:** a correct Ed25519 signature over the catalog digest (the tests verify it), with the sidecar named after the full file name, and the public key in an ad hoc `keys.json`. `<name>.sig.json` could also mean `com.example.premium-charts.sig.json`, and nothing says how `keyId` leads to a key.
- **Severity:** papercut.
- **Proposal:** fix the sidecar name to the document file name with `.json` replaced by `.sig.json`, and define a minimal key set document (JWK set keyed by `keyId`, with the signer identity) even if trust in it stays host policy.

### 11.5 Restricted JSON Schema has no list size or uniqueness keywords

- **Where:** `catalogs/com.example.expenses.oadcatalog.json` `/contracts/claims/interface/operations/submitClaim/input/lines`.
- **Needed:** "at least one line".
- **Wrote:** it in the description.
- **Severity:** papercut.
- **Proposal:** allow `minItems`, `maxItems` and `uniqueItems`.

### 11.6 Generic contracts cannot carry the record type

- **Where:** `support-dashboard` `/types/Ticket`, `/types/TicketPage`.
- **Needed:** `core:records` over tickets, with ticket fields typed.
- **Wrote:** local `Ticket` and `TicketPage` types used as the state type of a source whose operation returns `core:RecordPage` (see 3.5).
- **Severity:** papercut.
- **Proposal:** a `recordType` parameter on the capability declaration (`"types": { "Record": "Ticket" }`) that specializes the contract's generic types.

### 11.7 Traits belong to contracts, not providers

- **Where:** `site-inspection` `/capabilities/reports`.
- **Needed:** prefer a records provider that queues offline, as the core catalog says some do.
- **Wrote:** app-side queuing, because `core:records` has no `offline` trait and a definition cannot ask for one.
- **Severity:** papercut.
- **Proposal:** let `prefer` name traits as well as provider ids, and let providers declare traits beyond their contract's.

## 12. Canvas apps and games

Five later apps are drawn on a canvas and were written against 0.2: `stackfall` (a falling-blocks game), `five-in-a-row` (a board game against a code module), `orrery` (the planets going round the Sun), `slide` (a sliding tile puzzle) and `rosette` (a pattern drawn from sliders). Each entry says how many of the five wanted it. The entries are ordered by severity, as within the other groups.

### 12.1 A shape that appears cannot fade or grow in

- **Wanted by:** three of the five (Stackfall, Five in a row, Rosette).
- **Where:** `stackfall` `/state/flash`, `/state/flashAt` and `/rules/fall`; `five-in-a-row` `/state/scene/derive` (the stone waiting under the board); `rosette` `/state/scene/derive`.
- **Needed:** a cleared row that flashes and fades by itself, a stone that arrives on the board instead of popping up, petals and rings that fade in and out as their count changes.
- **Wrote:** Stackfall draws the flash at full strength and its rule writes it again at opacity 0 a moment later, so the second change fades. Five in a row keeps the next stone waiting under the board with the id it will keep, so placing it is a glide from there. Rosette's added and removed petals appear and vanish at once. Slide met the same edge from the other side: motion cannot wait, so its solved board starts fading in while the last tile still glides.
- **Severity:** awkward. Every game and every drawing whose things come and go wants this.
- **Proposal:** an optional `enter` on Motion, such as `"enter": { "opacity": 0, "scale": 0 }`, the starting numbers for a shape whose id was not in the previous scene, with `leave` for one that is gone; and an optional `delay`.

### 12.2 No color is light, or dark, in both modes

- **Wanted by:** two of the five (Stackfall, Orrery).
- **Where:** `stackfall` `/surfaces/visual/views/home/body/props/symbols/block`; `orrery` `/surfaces/visual/views/model/body/children/0/props/symbols/planet`.
- **Needed:** a shine on each block and a lit side on each planet.
- **Wrote:** no shine and flat discs. `surface` at half strength shines in light mode but darkens the top of each block in dark mode, and no named color is lighter than every block color in both modes.
- **Severity:** awkward. Any glossy piece or lit object meets it.
- **Proposal:** two required color tokens, such as `highlight` (near white in both modes) and `shade` (near black in both modes).

### 12.3 A canvas beside or above other content is not fitted to the window

- **Wanted by:** two of the five (Five in a row, Orrery).
- **Where:** `five-in-a-row` `/surfaces/visual/views/play/body`; `orrery` `/surfaces/visual/views/model/body`.
- **Needed:** a square board with its buttons under it, and a model of the planets with its facts beside or under it, all in view at 1280 by 800.
- **Wrote:** Five in a row made the board the whole body, so the web host fits it to the window, and moved its buttons into the canvas's `actions` and its switch into `tools`. The Orrery made its canvas wider than tall and moved its settings into `tools`; the card of a picked planet still starts below the fold at 1280 by 800. Standing beside its facts would have needed columns of unequal width, which `core:grid` does not have.
- **Severity:** awkward. Any app with a picture and a panel meets it.
- **Proposal:** the host fits a canvas that is the first child of a single view's body the same way as one that is the whole body; column weights on `core:grid`.

### 12.4 A rotation glides the shorter way round

- **Wanted by:** one of the five (Orrery); Rosette meets the same rule when a ring jumps more than half a turn.
- **Where:** `orrery` `/surfaces/visual/views/model/body/children/0/props/motion` and the slider's `max` of 30.
- **Needed:** a year in about three seconds at the fastest speed.
- **Wrote:** a top speed of 30 days a second, a year in about 12 seconds, so that Mercury turns less than half a circle a step and never glides backwards.
- **Severity:** awkward. Anything that spins (orbits, wheels, clocks, gauges) meets it.
- **Proposal:** an optional `turn` on Motion: `shorter` (the default), `clockwise` or `counterclockwise`.

### 12.5 A press finds a gliding shape where the scene puts it, not where it is drawn

- **Wanted by:** one of the five (Orrery).
- **Where:** `orrery` `/state/scene/derive` (each orbit an `arc` with an id).
- **Needed:** a press on a moving planet to find the planet the person sees.
- **Wrote:** each orbit is a pressable arc with an id of its own, so a press on a planet where it is drawn lands on its orbit, and the halos are larger.
- **Severity:** awkward. Every scene with moving pieces a person presses meets it.
- **Proposal:** the host finds a press among the in-between shapes it draws, or the spec allows it to.

### 12.6 `env.today` while an app is set up is the date in UTC on the reference hosts

- **Wanted by:** one of the five (Orrery).
- **Where:** `orrery` `/state/day/initial`.
- **Needed:** to open on the person's own date, which the spec gives as `env.today`, the date in `env.timezone`.
- **Wrote:** `dateIn(env.now)`. In the reference runtime an `initial` value is worked out in an environment whose `today` is the date in UTC while its `timezone` names the person's zone; the views and actions of a session see the date in the zone. The web playground gives the runtime no zone at all, so there `env.timezone` is UTC and both are the date in UTC: in the evening west of Greenwich, the model opens on tomorrow and Today puts it there.
- **Severity:** awkward. Every app that keeps "today" meets it.
- **Proposal:** the runtime works out `today` in the zone in every environment it makes, and the web host gives the runtime the browser's zone and locale.
- **Status:** resolved in 0.2. Every environment the reference runtime makes, also the one an app is set up in, has as `today` the date in its `timezone`, and the web playground and the component gallery give the runtime the browser's zone. `orrery` `/state/day/initial` now reads `env.today`.

### 12.7 Motion matches ids only among shapes of the same level

- **Wanted by:** two of the five (Stackfall, Rosette).
- **Where:** `stackfall` `/state/scene/derive` (the falling piece in its groups, the settled blocks in the well); `rosette` `/surfaces/visual/views/home/body/props/symbols`.
- **Needed:** a dropped piece that glides down into the stack, and a petal whose shape glides from round to sharp.
- **Wrote:** a drop that lands at once, and a petal shape that changes at once, because the host does not match a shape with an id at another level, nor the shapes inside a symbol between scenes.
- **Severity:** papercut.
- **Proposal:** opt-in matching of ids across the whole scene, and matching a `use`'s symbol shape by shape when the symbol changes.

### 12.8 `every` takes only a fixed interval

- **Wanted by:** one of the five (Stackfall).
- **Where:** `stackfall` `/rules/fall/when/every`.
- **Needed:** a step that falls due faster at each stage.
- **Wrote:** a rule every tenth of a second that changes the state only when a step is due, so every step lasts a whole number of tenths.
- **Severity:** papercut. Every game whose pace rises meets it.
- **Proposal:** `every` accepting an expression, read again after each firing (compare 7.2).

### 12.9 A flow's `after` timer cannot say it runs only in the foreground

- **Wanted by:** one of the five (Five in a row).
- **Where:** `five-in-a-row` `/rules/computerTurn`.
- **Needed:** the computer's answer "a moment later", which is what `after` is for.
- **Wrote:** a foreground `every` rule checked five times a second that acts once 0.4 seconds have passed since `/state/handedAt`, because an `after` timer always raises `trigger.noBackground` and has no `foreground` key. 1.2 proposed the key for both; `every` has it.
- **Severity:** papercut.
- **Proposal:** accept `"foreground": true` on `after` and leave the warning out.

### 12.10 No random value that can be seeded

- **Wanted by:** one of the five (Slide).
- **Where:** `slide` `/state/luck`, `/actions/newGame`.
- **Needed:** a numbered deal that can be dealt again or shared, and tests that fix chance.
- **Wrote:** a generator of its own in state (`luck`, multiplied by 48271 modulo 2147483647) driven in steps, with a `seed` input on `newGame` that the tests pass through the agent surface.
- **Severity:** papercut. Every game with a shareable deal, and its tests, meets it.
- **Proposal:** a pure `random(seed, i)` in expressions, or a fold such as `reduce`; and a seeded random source as an option of the reference host's `runApp`.

### 12.11 Derived values are worked out again after every write inside an action

- **Wanted by:** one of the five (Slide).
- **Where:** `slide` `/state/mix`, `/actions/newGame`.
- **Needed:** a deal of up to 1000 moves in one action.
- **Wrote:** the mixing in an internal entry that nothing derived reads, and the board written once at the end. Mixing the board in place worked the scene out at every move: a four by four deal took 3.4 seconds, and now takes about 0.15.
- **Severity:** papercut. Any action that loops over state a large derived value reads meets it.
- **Proposal:** the runtime works derived values out when they are read, or once at the end of the unit.

### 12.12 A canvas has one set of words, for what it shows

- **Wanted by:** one of the five (Slide).
- **Where:** `slide` `/state/summary`.
- **Needed:** "Tile 7 moved left." said on its own after a move.
- **Wrote:** the move, then the whole board row by row, every time, since the `summary` is announced whenever it changes.
- **Severity:** papercut. Every canvas game meets it.
- **Proposal:** a canvas `said` prop: a short polite line for what just changed, apart from the `summary` of what is on the canvas.

### 12.13 A canvas card has no line of words of its own

- **Wanted by:** one of the five (Five in a row).
- **Where:** `five-in-a-row` `/state/scene/derive` (the status and tally above the board).
- **Needed:** "Your turn." and the games won, lost and drawn beside a board that is fitted to the window.
- **Wrote:** both drawn on the canvas, since a text control in the body would stop the host from fitting the canvas.
- **Severity:** papercut.
- **Proposal:** a `status` prop on the canvas, drawn by the host as text in the card's head or under the canvas.

### 12.14 The tools strip of a narrow canvas stands above it

- **Wanted by:** one of the five (Stackfall).
- **Where:** `stackfall` `/surfaces/visual/views/home/body/slots/tools`.
- **Needed:** the Left, Turn, Right, Down and Drop buttons under the well, where a thumb is.
- **Wrote:** the buttons in `tools`, which the host draws as a row above the canvas whenever the card is narrow.
- **Severity:** papercut. Every touch game meets it.
- **Proposal:** a canvas prop such as `toolsAt: "end"`.

### 12.15 No sine or cosine

- **Wanted by:** two of the five (Orrery, Rosette).
- **Where:** `orrery` `/state/scene/derive`; `rosette` `/state/scene/derive` (the petal's width).
- **Needed:** a place beside a turning thing, and a petal as wide as the gap between two neighbors.
- **Wrote:** groups turned by an angle, which covered the orbits, and a petal width fitted to the count (`0.06 + 2.6/n`).
- **Severity:** papercut.
- **Proposal:** `sin` and `cos` in degrees.

### 12.16 Colors do not glide

- **Wanted by:** one of the five (Rosette).
- **Where:** `rosette` `/state/colors`.
- **Needed:** a palette that changes over the same motion as the rings.
- **Wrote:** a palette that changes at once.
- **Severity:** papercut.
- **Proposal:** blend a color's values in the drawn mode over the motion, as numbers are.

### 12.17 A slider shows only a number

- **Wanted by:** one of the five (Rosette).
- **Where:** `rosette` `/surfaces/visual/views/home/body/slots/tools`.
- **Needed:** "15°" beside the Turn slider, and the petal's shape set by steps with names.
- **Wrote:** the bare number, and the shape as a `core:choice` of five named options, which the host draws as a drop-down.
- **Severity:** papercut.
- **Proposal:** an optional `unit` on `core:slider`, as `core:chart` has, and optional labels for its steps.

### 12.18 A figure wraps in a narrow column

- **Wanted by:** one of the five (Orrery).
- **Where:** `orrery` `/surfaces/visual/views/model/body/children/1`.
- **Needed:** a date such as "Dec 14, 2026" on one line in half a phone's width.
- **Wrote:** shorter figures, and the date moved onto the model.
- **Severity:** papercut.
- **Proposal:** a stat value that shrinks to its column, or a size hint.

### 12.19 A group cannot clip what it holds

- **Wanted by:** one of the five (Slide).
- **Where:** `slide` `/state/scene/derive`.
- **Needed:** a picture cut into tiles.
- **Wrote:** numbers and a sweep of color on the tiles.
- **Severity:** papercut. Picture puzzles, map windows and scrolling games meet it.
- **Proposal:** `clip: true` on a group, clipping to its unit square.

### 12.20 A swatch is one color

- **Wanted by:** one of the five (Rosette).
- **Where:** `rosette` `/state/palettes`.
- **Needed:** each palette's dot showing its colors.
- **Wrote:** the dot in the outer ring's color.
- **Severity:** papercut.
- **Proposal:** let a choice option's `swatch` take a list.

## What worked well

- **Objects keyed by name.** Every problem above has a stable pointer, and edits stayed local. The checker's diagnostics point at the exact node.
- **Collection flows with `allow`.** The purchase approval process, with branches, send-back, escalation and separation of duties, is one readable object, and `flow:approval` events give agents the history for free.
- **Headless apps are first-class.** The expense app needed no surface tricks; `confirm`, typed tools and the `events` list were exactly what an agent needs.
- **Parts.** Exported inputs, state, actions, events and views, capability mapping and grant attenuation worked as written, and pinning the part by digest was simple.
- **`sources.<name>` status.** Loading, error and freshness states fell out of sourced state naturally.
- **List macros.** `groupBy`, `count`, `sumBy`, `minBy` and `distinct` made dashboard aggregation short and readable.
- **Graceful degradation.** `required: false` with `capabilities.<alias>.available` produced clean fallbacks for location, camera and the scheduler.
- **Canvas as derived state.** The whole game board is a pure function of state, with pointer `target` names doing the hit testing.
- **Internal actions run from the app's own handlers.** The recent change removed the need to expose view plumbing (`tapBoard`, `goToPage`) as agent tools.
- **`random()` in steps** was enough for dealing and shuffling; code was needed only for the cost budget.

## The changes that would help most

1. Fix `egress.ungranted` so host file references and shape lists without images do not need network grants (1.1).
2. Apply grant `where` to capability events (2.1).
3. Define grants, roles and the acting principal for shared, multi-user instances (2.2).
4. Provide idempotency keys and an invocation id for outside effects (5.1, 5.6).
5. Add `count`/`aggregate` to `core:records` and let sources follow cursors (3.1).
6. Add `let`, `merge`/`compact` and formatting functions to expressions (6.1, 6.2, 6.3).
7. Add a `refresh` step, refresh debouncing and a defined cache and `becomes` start rule for sourced values (3.2, 3.3, 3.4).
8. Allow binding to list elements, and add view-local state for forms (8.1, 4.2).
9. Add a guard-evaluation function so views stop duplicating `allow` logic, and protect flow state fields from direct writes (5.3, 7.1).
10. Add install-time `parameters` for seed values and per-deployment config (4.1).
