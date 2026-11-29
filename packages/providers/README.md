# @openappdefinition/providers

Part of the reference implementation of [Open App Definition](../../README.md) 0.2, a draft that may change before 1.0. The package is not published to a package registry yet: it runs from a clone of this repository with Node 24.3 or later.

Reference implementations of the ten capability contracts in the core catalog (`org.openappdefinition.core` 0.2.0), scripted providers that answer from sample data, demonstration providers for the two contracts the examples define, and `providersFor`, which chooses providers for a definition. Hosts pass the result to `new Host({ providers })` from `@openappdefinition/runtime`.

`src/` runs in browsers and Node alike and uses only standard globals (`fetch`, `URL`, `AbortSignal`, `crypto`, `TextEncoder`, `structuredClone`, `queueMicrotask`). Time comes from an injected `Clock` and identifiers from an injected id source, so every test is deterministic. Node-only helpers live in `@openappdefinition/providers/node`.

```ts
import { check } from '@openappdefinition/core';
import { Host, ManualClock } from '@openappdefinition/runtime';
import { providersFor } from '@openappdefinition/providers';
import { readSampleBeside } from '@openappdefinition/providers/node';

const linked = check(definition, registry).linked!;
const clock = new ManualClock();
let n = 0;
const set = providersFor(linked, {
  clock,
  newId: () => `id-${++n}`, // notification and record ids; file references always get 128 random bits of their own
  sample: readSampleBeside('examples/trip-savings/trip-savings.oad.json'),
  interactions: myInteractionHost, // the host's own interface for picking, saving, capturing and sharing
  http: { secrets: { 'https://api.example.com': 'Bearer ...' } }, // the owner's credential, the same for every caller
  directory: { people: [{ id: 'alice', name: 'Alice', roles: ['manager'] }] },
});
const host = new Host({ registry, providers: set.providers, approver, clock, isHostReference: set.isHostReference });
// set.scripted.calls(), set.scripted.emit('bank', 'transactionPosted', payload), set.reference.notify?.outbox({ to: 'alice' }), set.records.snapshot()
```

## API

| Export | What it is |
| --- | --- |
| `notifyProvider`, `schedulerProvider`, `httpProvider`, `filesProvider`, `mediaProvider`, `locationProvider`, `directoryProvider`, `recordsProvider`, `shareProvider`, `clipboardProvider` | One factory per core contract. Each returns a `CapabilityProvider` with `contract: "org.openappdefinition.core:<name>"`, `version: "0.2.0"`, a default id `org.openappdefinition.providers.<name>` and a name (see "Names"). |
| `InteractionHost`, `Interaction`, `InteractionRequest`, `InteractionResult`, `INTERACTION_KINDS` | The interface a host supplies so that a person completes an interactive operation in the host's own interface (below). |
| `scriptedInteractions(options)` | A stand-in for the person, for tests and demos, that answers as told and records what it was asked. |
| `placeholderPhoto()`, `placeholderRecording()` | A one-pixel PNG and a silent WAV, for a scripted person's answers. |
| `FileStore` | Files held by the host, shared by the files, media and share providers, with who handed each to which instance. `isHostReference`, `accepts` (so the store itself serves as `HostConfig.fileRefs`) and `resolve` are for the host and its renderer. |
| `RecordStore` | Record collections of instances (and of the host), with `seed`, `snapshot` and `restore`. |
| `scriptedProviders(linked, sample, options)` | Providers that answer from a sample document, with recorded calls, `emit` and per-operation handlers. |
| `validateSample(linked, sample)` | Problems in a sample document. |
| `financeDemoProvider(options)`, `expensesDemoProvider(options)`, `DEMO_KINDS`, `demoKindFor(contract, version)` | Demonstration providers of `com.example.finance:accounts` and `com.example.expenses:claims`, and the list `providersFor` and `validateSample` find them in (see "Demonstration providers"). `FINANCE_LIMITS`, `EXPENSES_LIMITS`, `MAX_SEED_BYTES` and `MAX_DELAY_MS` are their bounds; `readOperationInput` reads an operation's input against its contract, as they do. |
| `SAMPLE_AS_OF`, `asOfProblem`, `daysToMove`, `moveDates` | A sample's `$asOf` and how its dates are moved to today (see "A sample's dates"). |
| `providersFor(linked, options)` | The provider list for a definition, plus the stores, the scripted handle and the reference providers in use. |
| `controlProviders(linked, providers, options)` | The same providers, steerable while the app runs: capabilities left unbound, offline, events delivered by hand, answers replaced. `reachesNetwork` says which operations need a network. |
| `treeBindings(linked)` | The capabilities of a definition and its parts that a host connects a provider for. |
| `ProviderError`, `CallContext` | The error every provider throws, with `code` `capability.failed` or `capability.unavailable`; what a provider is told about each call. |
| `DEFAULT_PROVIDER_NAMES`, `MAX_PROVIDER_NAME` | The name each provider gives itself when the host gives none, and the longest name (80 characters). |
| `ONCE_KEEP_MS`, `compareCodePoints`, `compareValues`, `passes` | How long `once` records are kept; the record sort order and filter, for hosts and tests. |
| `/node`: `readSample`, `readSampleBeside`, `loadRecords`, `saveRecords`, `loadWakes`, `saveWakes` | Reading sample documents, and keeping a record store and a scheduler's wakes in files. |

## Names

Every provider has a `name`, the host's own label for it in plain text, which the runtime carries into a permission request and the permission sheet shows the person who decides, in place of the provider's id. Every factory takes an optional `name` (trimmed; 1 to 80 characters with no control characters, or the factory throws a `TypeError`); without one, the provider names itself by what serves the capability on this host, and claims no more than it does:

| Provider | Default name |
| --- | --- |
| notify | Notifications sent by this host |
| scheduler | Wake-ups timed by this host |
| http | Requests to the web |
| files | Files kept by this host |
| media | Photos and recordings taken through this host |
| location | This device's location |
| directory | People listed in this host's directory |
| records | Records kept by this host |
| share | Sharing through this host |
| clipboard | A clipboard kept by this host |
| scripted (`scriptedProviders`, `name` in its options) | Sample data, not a real service |
| demonstration (`financeDemoProvider`, `expensesDemoProvider`) | A demonstration service, not a real one (`DEMO_PROVIDER_NAME`) |

Providers that answer from sample data say so, because a person deciding about a permission must know that the service behind it is not the real one. In `providersFor`, a core contract whose capabilities the sample covers only in part is served by one provider that says both, `Sample data or <the reference provider's name>` (a default name in lower case; `Sample data or another provider of this host` when that would pass 80 characters); one whose capabilities the sample covers entirely takes the scripted providers' name. A records capability whose sample gives `$records` counts as covered, though the reference records provider answers it: what answers is still not the service the capability stands for. `controlProviders` keeps the names of the providers it wraps.

## Kept inside the app

A connection may promise, scope by scope, that everything done under a scope stays inside the app (`ProviderInstance.contained`, each scope with a phrase that completes "Not asked: ..."): it gives the app nothing that belongs to anyone, changes nothing outside the instance, reaches no network, program or person, costs nothing, and does nothing once the host stops the app. The runtime then asks nobody for a request whose scopes all carry it (core.md section 6, "When a request is asked"). Only the host makes the promise, through what it binds; a definition or a catalog cannot. These providers make it:

| Provider | Scopes promised | Phrase |
| --- | --- | --- |
| demonstration (`financeDemoProvider`, `expensesDemoProvider`) | every scope of its contract | `sample data, not a real service` (`SAMPLE_NOT_ASKED`) |
| scripted, for a capability no handler answers | every scope of its contract | the same |
| `providersFor`: records the sample gives with `$records` (unless the host shares collections among instances with `hostCollection`) and people it gives with `$people` | every scope of the contract | the same |
| notify, with `shownInside: true` | `notify.self` | `notices are shown inside this app` (`NOTICES_NOT_ASKED`) |

No other provider of this package makes it: `http` fetches from the web, `location` reads the device, `notify.others` reaches another person, the reference `directory` lists real people, the reference `records` keeps what the host may share, `scheduler` runs the app while nobody is present, and `files`, `media` and `share` are given by use already. `keptInside(instance, scopes, phrase)` and `containedScopes(scopes, phrase)` make the promise for a host's own provider; `controlProviders` passes it on. `providersFor(linked, { keptInside: false })` makes none, as on a host whose services are real, for trying how an app behaves where it is asked.

## What every provider is told

The runtime connects a provider once per instance (`connect(config, { app, alias, part })`) and disposes it when the instance stops. Each call gets a `CallContext`:

- `principal`: who acts (a person, an agent, or the app on behalf of a person);
- `person`: the person on whose behalf the call is made (`{ id, name }`), or `null` when the work acts for no person;
- `signal`: aborted when the call times out or the instance is disposed;
- `once`: the key of a call step's `once`, when it has one;
- `about`: whom the work of the call belongs to, always given: `{ person: { id, name }, from }` for a person, `{ standIn: { id, kind, name }, from }` for a principal acting for no person, where `from` is the part path of the definition whose steps made the call (`[]` for the app itself, `['budget']` for a part), and `cascade`, where the call stands in its cascade. A provider reads at most `from` and nothing else in it, and hands the whole of it back, a copy unchanged, as the `EventContext` of every event it delivers because of the call, so that the event is a level of the call's cascade. Of the providers here, two deliver events because of a call, and both hand `about` back: the scheduler's `wake` (the `about` of the `wakeAt` call that scheduled it) and the record store's `changed` (the `about` of the `create`, `update` or `delete` call that made the change, to every listener of the collection on every connection). A change or event no call made (a record store restore, a write the host makes on a `RecordStore` directly, an event a host pushes through `controlProviders` `deliver` or a scripted `emit`) carries only the `about` the host gives it, if any.

Every provider takes the person from `CallContext.person` and nowhere else: never from the connection, never from a "current user" of the host. An event a provider delivers names the person it belongs to in `EventContext.person` when the contract says it belongs to one.

## Per person and per instance

| Capability | Kept per person | Kept per instance | Shared beyond the instance |
| --- | --- | --- | --- |
| files (personal) | who handed each file to the instance; each person's allowance of files | the files issued to the instance: every person of it can read a reference issued to it (a reference kept in `shared` state shares the file) | nothing, unless the host gives a file to another instance with `store.give` |
| media (personal) | the person asked to take the photo or recording, and who handed it over | the captures, as files of the instance | nothing |
| location (personal) | the position of the person's device and the position remembered for `maxAge` | nothing | nothing |
| clipboard (personal) | the person's clipboard | nothing | the person's own clipboard in every instance, as their device's is |
| share (personal) | the person asked to share; `once` effects are the person's | nothing | nothing |
| notify | `send` reaches the person of the call; `sendTo` sends on that person's behalf; the outbox is kept per recipient | `once` effects | nothing |
| scheduler | each wake belongs to whom the work that scheduled it belongs (the call's `about`) and is delivered with exactly that | the wakes and their keys, per definition of the instance (a key is the instance's, so a per-person wake puts `user.person.id` in its key); they survive the instance stopping | nothing |
| directory | `me` is the person of the call | nothing | the directory is the organization's: every instance sees the same people |
| records | nothing: records are not personal | the collections the instance names, read and changed by all its people | only collections the host declares its own with `hostCollection` |
| http | nothing: the credential lookup is told nothing about the caller | the configured origin and credential (the owner's, connected for the origin, carried by every call of the instance whoever is using the app) | nothing |

Nothing a provider keeps for one person is readable through a call made for another. Every call made for no person fails on a personal capability (the runtime refuses it first, with `grant.denied`), and on `notify`, `directory.me` and `directory.manager` without `of`.

## Interactive operations

`files.pick`, `files.save`, `media.capturePhoto`, `media.captureAudio` and `share.send` are marked `interactive`: the person completes them in the host's own interface. A provider never answers one by itself. It puts one interaction to the host's `InteractionHost`, which every factory with interactive operations (and `scriptedProviders` and `providersFor`) takes as its `interactions` option:

```ts
interface InteractionHost {
  ask(request: InteractionRequest): InteractionResult | Promise<InteractionResult>;
}

interface InteractionRequest {
  interaction: Interaction;              // what the person is asked to do (below)
  app: AppRef & { name?: string };       // the instance asking, with the app's name when known
  alias: string;                         // the capability alias, and the part path that declares it
  part: string[];
  person: { id: string; name: string };  // the person asked: the person the call is made for
  agent: { id: string; name?: string } | null; // the agent that started the work, if one did
  principal: Principal;                  // who acts, as the runtime gave it
  signal: AbortSignal | undefined;       // aborted when the call is cancelled
}

type Interaction =
  | { kind: 'pickFiles'; accept: FileKind[]; multiple: boolean }
  | { kind: 'saveFile'; name: string; mediaType: string; size: number; bytes: Uint8Array } // name is the app's suggestion, bytes the content
  | { kind: 'capturePhoto'; facing: 'any' | 'front' | 'back' }
  | { kind: 'captureAudio'; maxDurationMs?: number }
  | { kind: 'share'; title?: string; text?: string; url?: string; files?: FileRef[] }
  | { kind: 'operation'; contract: string; operation: string; input: Record<string, unknown> }; // a scripted contract's own

type InteractionResult =
  | { done: false }                                                     // the person cancelled
  | { done: true; files?: FileContent[]; file?: FileContent; name?: string };
```

- The host shows the interaction in its own interface, says which app asks (`app.name`) and, when `agent` is set, that an agent started the work, and resolves with what the person produced: `files` for `pickFiles`, `file` for `capturePhoto` and `captureAudio`, optionally the `name` they chose for `saveFile`, nothing more for `share` and `operation`.
- **`saveFile` carries the content.** `bytes` is the file's content, `size` bytes long and within the store's `maxFileBytes` (a larger file fails before anyone is asked). The host hands it to the person's own save interface (a download in a browser, a save dialog elsewhere) and to nothing else. It is the host's own copy: whatever the host does with it, the stored copy and its reference stay as saved, under the name the person chose. A cancelled save stores nothing.
- A cancel gives the contract's answer: `[]` for `pick`, `null` for `save` and the captures, `false` for `share.send`. An `operation` that is cancelled fails.
- Whatever the host returns is checked: only files of an accepted kind, and one unless `multiple`; a photo must be an image and a recording audio; a name must be a file name. A host error becomes a fixed message.
- **With no interaction host**, or for work that acts for no person, an interactive operation fails with a `ProviderError` whose `code` is `capability.unavailable`, and nothing is stored.
- The runtime checks before calling that the person has an active surface; the provider asks the host only after that.

`scriptedInteractions({ answers, maxAsked })` is the stand-in a test or demo constructs on purpose: `answers` maps a kind to a result or a function of the request, a kind left out is cancelled, and `asked({ person?, kind? })` lists every request with the person asked, the app, and the agent (a `saveFile` with a copy of its `bytes`, which count against `maxAskedBytes` by their length in bytes, once, beside the size of the rest of the record).

The non-interactive `files.read`, given by use like `pick`, reads only a file the host issued to the calling instance (picked, saved, captured, or handed over through the host): any other reference fails as if there were no such file.

## `once`

A call step's `once` key reaches the provider as `CallContext.once` (1 to 200 code points; anything else fails the call). The providers whose effect leaves the host, and the records writes, make the effect once per key and answer a repeat as they answered the first call: `notify.send` and `notify.sendTo`, `http.send`, `share.send` (once per key and person, since share is personal), and `records.create`, `update` and `delete`.

- The input is kept only as its SHA-256. A repeat with a different input is refused; a repeat while the first is in progress waits for it.
- An effect is recorded as made the moment it happens (the notification delivered, the service's response received, the person's answer given, the record written), and stays made whatever then happens to its answer. A call that failed before its effect is forgotten, so it can be tried again.
- An answer up to 16 KiB of JSON is kept to answer a repeat with. For a larger answer, or one that never came back, a repeat fails with `capability.failed` saying the effect was already made under this key (the runtime keeps the output for the app).
- Effects are remembered per instance, in memory, across the instance's connections: at most 1000 and 1 MiB per instance, for 30 days, for at most 1000 instances per provider; the oldest are forgotten first.

## What every provider guarantees

- **Defensive input.** Operation input and `config` are treated as data an app author controls, even though the runtime validates them too. Each is copied as plain JSON (accessors, class instances, non-finite numbers and very deep or very large values are refused), unknown fields are refused, and every field is checked for type, range and length.
- **Safe errors.** Providers throw only `ProviderError`, whose message is written for a person and never contains a secret, a host's own error text (a path, a device name, an account) or another app's data. A host callback that throws is reported with a fixed message, and every call passes through one guard where it enters, so anything else that escapes (a stack overflow, a bug) is reported as `the capability failed unexpectedly`.
- **Bounded work.** No input can make a call run for long: everything a call builds from its input is bounded in size before it is built (records read from delimited text, pages of records, parsed response bodies), and the work of a records query is counted as it goes and refused past a budget.
- **Cancellation.** A call whose `ctx.signal` is already aborted is refused before any work. A call waiting on a host callback, an interaction, a network request or a response body stops waiting when the signal aborts and rejects with `the operation was cancelled`; the HTTP provider also cancels the request and the body stream.
- **Dispose.** `dispose` on an instance ends its subscriptions and makes later calls fail with `the capability has been disconnected`. The scheduler releases its clock timers and keeps the wakes.
- **Isolation.** State is kept per instance and never shared between instances, except where the table above says so. Within an instance, state that belongs to a person is never reached by a call made for another.
- **People act for themselves.** Everything that needs a person (picking or saving a file, taking a photo, recording, sharing) is completed by that person through the host's interaction interface, and everything that needs a device (the position, the clipboard, delivering a notification) goes through a host callback that is told the person. Nothing has a default that answers for the person.

## Limits

Everything an app can make grow is bounded per instance and per person, in number and in bytes (JSON text for data, raw bytes for files, UTF-16 code units for text). Defaults, each an option of its factory:

| What a provider keeps | Count | Bytes |
| --- | --- | --- |
| Files (`FileStore`) | 1000 per store (`maxFiles`), 500 per instance (`maxFilesPerInstance`), 200 handed to one instance by one person (`maxFilesPerPerson`) | 10 MiB per file (`maxFileBytes`), 256 MiB per store (`maxBytes`), 64 MiB per instance (`maxBytesPerInstance`), 32 MiB per person and instance (`maxBytesPerPerson`). The per-instance limits must be less than the store's, so one instance never uses up the store. |
| Who handed each file over | one entry per instance a file is issued to, counted as one of that instance's files | a person id (at most 256 characters) and an instance per entry |
| Records (`RecordStore`) | 10000 per collection (`maxRecords`), 1000 collections per store (`maxCollections`) | 256 KiB per record (`maxRecordBytes`), 16 MiB per collection (`maxCollectionBytes`), 64 MiB per instance (`maxInstanceBytes`); the store also keeps each record's list and object fields prepared for comparison, at most about the size of the data again |
| Wakes | 100 pending per instance, all its people together (`maxPending`; the contract's minimum), at most ten years ahead (`maxAheadMs`) | 512 KiB per instance, keys and whom each belongs to (`maxPendingBytes`) |
| Notifications kept | 200 per recipient of an instance (`outboxSize`), 1000 recipients per instance (`maxRecipients`), 1000 instances (`maxInstances`) | 256 KiB per recipient of an instance (`outboxBytes`), 1 MiB per instance (`instanceBytes`); title 200 characters, body 4000, `viewInput` 16 KiB |
| Clipboards | 1000 people (`maxPeople`) | 1 MiB per person (`maxText`), 16 MiB all together (`maxTotalText`) |
| Remembered positions | 10000, one per instance and person (`maxRemembered`) | 2 MiB, keys counted (`maxRememberedBytes`) |
| `once` records | 1000 per instance, for 30 days, 1000 instances per provider | 1 MiB per instance; the input as a digest, an answer only up to 16 KiB |
| Recorded scripted calls | 1000 (`maxCalls`) | 8 MiB (`maxCallBytes`); an input over 64 KiB is recorded as `null` |
| Recorded scripted interactions | 1000 (`maxAsked`) | 8 MiB (`maxAskedBytes`) |

| What one call may do | Limit |
| --- | --- |
| A records query | 50 filter conditions, 10 sort keys, 1000 `in` values, 500 records per page and 4 MiB of them (`maxPageBytes`; a page stops early, with a cursor), 10 `groupBy` fields, 50 measures, 1000 groups; at most 50 million units of work (`maxWork`), about one character examined or one comparison each |
| Reading delimited text as records | 1000 columns, 1 million cells, 16 MiB of text in the objects built (headings counted once per row), all checked before any object is built; writing records has the same cell limit |
| HTTP | 1 MiB request body (`maxRequestBytes`), 1 MiB response body (`maxResponseBytes`), a parsed JSON body nested at most 60 deep (deeper is returned as text), 30 s to answer in full (`timeoutMs`), 50 headers, 100 query parameters, a path of 2048 characters, an address of 8192 |
| Share | text of 100000 characters, 20 files, an address of 2048 characters |
| A sample document | 200000 values and 64 levels deep, the same for `validateSample` and `scriptedProviders` |

When a limit on what is kept is reached, a call that would pass it fails with a message that says which, and nothing already kept is dropped; the notification outbox, the clipboards, remembered positions, `once` records and the recorded calls and interactions instead forget their oldest entries, an instance's only ever its own.

## Providers

### notify

`notifyProvider({ name?, deliver?, canNotify?, shownInside?, outbox?, outboxSize?, outboxBytes?, instanceBytes?, maxRecipients?, maxInstances?, clock?, newId? })`

- `send` notifies the person the call is made for; `sendTo` notifies the principal id in `to`, sent on that person's behalf. An agent or the app is never the current user: work that acts for no person fails.
- **Whom `sendTo` may reach** is `canNotify(to, from, app)`, where `from` is the person sending. By default only `from` themselves, so an app cannot invent recipients; `providersFor` given a directory allows the directory's people.
- Each notification carries `from` (the person), `agent` (the agent that started the work, or null), `to`, `view` and `viewInput` (the view to open and its input; the host opens the start view when the view does not exist or the input does not fit). It is handed to `deliver(notification, { to, signal })` and, unless `outbox: false`, kept in an outbox per recipient. The host reads it with `outbox({ to?, app? })` and hears each one with `onNotification`. Neither is reachable from an app.
- Returns the notification id from the id source.
- **`shownInside: true`** is the host's word that it shows every notification inside this app, on the pages of the person it is for, and by itself hands none to anything outside it. `notify.self` is then kept inside the app (see "Kept inside the app"). What the person turns on themselves in the host's own interface, such as having the browser also show the notices while the page is in the background, is their choice and does not change this. Default false.

### scheduler

`schedulerProvider({ name?, clock?, maxPending?, maxPendingBytes?, maxAheadMs?, adjust? })`

- Wakes are kept by the instance, per bound capability (part path and alias), per definition that scheduled them (`about.from`) and per key, and timed on the injected clock. Each is delivered once, as `wake`, to the connection of the instance that listens.
- **A wake belongs to whom the work that scheduled it belongs.** The wake keeps the `wakeAt` call's `CallContext.about` whole and its event hands it back unchanged as the `EventContext`, so its rules act for that person, or for the stand-in of work that acts for no person. The call that last replaced a key decides whom the wake belongs to.
- **`about` is read before anything is scheduled.** It must be plain JSON of at most `MAX_ABOUT_BYTES` (8192) bytes of UTF-8 text, with `from` a list of strings; only `from` is read. A call whose `about` is missing, not plain data, too large, or has no `from` (or one that is not a list of strings) schedules and cancels nothing and fails with `capability.failed`: the scheduler could not tell whose wake it is.
- **Each definition has its own keys.** A part whose scheduler is mapped to the including app's shares the app's connection; `from` keeps their wakes apart. Scheduling, replacing and cancelling a key touch only the wakes of the same `from`, so neither the app nor a part can replace or cancel the other's wake, and each wake's event carries the `about`, and so the `from`, of the call that scheduled it. `pending(app?)` lists every wake with its `from`; `maxPending` (default 100) and `maxPendingBytes` (default 512 KiB) count every wake of the instance, across its bound capabilities and definitions, as before.
- **A time that has passed** is due at once: `wakeAt` returns the current time and the event follows when the clock next runs timers. **A repeated key** of the same definition replaces the earlier wake. `cancel` returns whether one was pending. `adjust` lets a host move a wake later (never earlier) where its platform limits background work. The event's `at` is the time `wakeAt` returned.
- **The instance stopping.** The runtime disposes the provider instance when the instance's last session ends. Its clock timers are released and the wakes are kept, each with its `from` and `about`; they are armed again when the instance connects again. A wake that falls due while the instance is stopped is held and delivered once, to the next connection that subscribes to `wake`. The runtime does not run an instance that no session holds open, so a held wake is delivered when someone next opens the app.
- Long waits are re-armed in steps, so a platform that clamps timer delays never fires early. `pending(app?)` lists pending and held wakes with their person, `from` and `about`.
- **Keeping wakes across a restart.** `snapshot()` returns every pending and held wake as plain JSON (`format: "oad-wakes"`, version 1), each with what `pending` lists: the instance, the part path and alias of the capability, `from`, the key, `at`, the person or null, the call's `about` whole and whether it is held. `restore(snapshot)` replaces every pending wake with the snapshot's, never adding to them, and releases the timers of those it replaces. It checks the whole snapshot first, as strictly as `wakeAt` checks a call: plain JSON with no accessors and no field it does not know, the format and version, each field's shape, the key's rules, `about` within `MAX_ABOUT_BYTES` with `from` equal to the wake's, `at` in the UTC form the scheduler writes and no further ahead than `maxAheadMs`, no key twice for one instance, capability and definition, and `maxPending` and `maxPendingBytes` per instance. A snapshot that fails a check, or is of a later version, is refused with a `TypeError` that says which check, and the wakes stay as they were.
- **A restored wake.** One whose time has passed is held: it is delivered once, to the first connection of its instance and capability that subscribes to `wake`, or at once when one already listens. One ahead is armed when its instance connects and fires at its time. Its event carries the stored `at` and `about` unchanged.
- **Saving.** `onChange(listener)` is told `{ kind, app }` after a wake is `scheduled`, `replaced`, `cancelled`, `delivered` or `cleared`, and after a restore (`restored`, with `app: null`). It carries no key and no `about`. A listener that throws harms nothing; the call returns a function that stops. A host saves the snapshot on each change and restores it at start; on Node, `saveWakes(scheduler, path)` writes it to a temporary file readable only by its owner and renames it into place, and `loadWakes(scheduler, path)` restores it (a missing file loads nothing and returns false; a damaged file throws and changes nothing).
- **An app that is removed.** `clearPending(app)` drops every wake of that instance, across its capabilities and definitions, releases their timers, tells `onChange` (`cleared`) when it dropped any, and returns how many it dropped.

### http

`httpProvider({ name?, fetch?, secrets?, allowPrivate?, allowHttp?, maxResponseBytes?, maxRequestBytes?, timeoutMs?, clock? })`

Every request goes to the one origin named by `config.origin`, and nowhere else.

- **Origin.** It must be `https://host[:port]` (the contract's pattern), or `http` when `allowHttp` is set. It is canonicalized the way the runtime and the grant store compare origins (lowercase, no default port). Loopback, private, link-local, shared, documentation, benchmarking, multicast and reserved IPv4 addresses in any notation the URL parser accepts (`127.1`, `0x7f.1`, `2130706433`), `localhost` and `*.localhost`, single-label names and names under `.local`, `.internal`, `.intranet`, `.lan`, `.home.arpa`, `.corp` and `.private` are refused unless `allowPrivate` is set. IPv6 literals are never accepted, as the contract's pattern has no brackets.
- **Path.** Taken literally and never normalized. It must start with exactly one `/`, use only the characters RFC 3986 allows in a path, and contain no `.` or `..` segment (also not percent-encoded, also not followed by `;` parameters, as some servers read `..;`), no percent-encoded slash, backslash, dot, percent sign (some services decode twice) or control character, and no malformed escape. Every percent escape must also decode as well-formed UTF-8 under strict decoding, so overlong forms (`%c0%ae` for a dot), lone continuation bytes, invalid lead bytes and encoded surrogates are refused. The decoded path, and its compatibility normalization (a fullwidth dot becomes a dot), must in turn contain no control character, backslash, percent sign, slash the literal path did not have, or dot segment. The URL is built as origin plus path, and the request is refused unless the parser leaves the path unchanged and the origin equal. A grant's `where` on `input.path` therefore sees exactly the path the service receives. Query parameters are added with `URLSearchParams` and cannot change the origin or path. The origin is compared once more just before sending.
- **Redirects** are never followed (`redirect: "manual"`). A 3xx answer is returned to the app as it is, with its `location` header. A platform that hides redirects (an opaque redirect in browsers) fails the call, and so does a response that says it was reached through a redirect (`redirected`) or whose address, when the platform gives one, is not on the configured origin (a host's `fetch` that follows redirects anyway).
- **Headers.** Every header the contract lists, and every name starting with `proxy-`, `sec-` or `x-forwarded-`, is refused, not dropped, so the app learns why; names must be header tokens and values printable ASCII. With `auth: "host"`, the credential's header (`authorization` by default) is reserved too. Requests go with `credentials: "omit"`, `referrerPolicy: "no-referrer"` and `cache: "no-store"`.
- **Credentials.** `config.auth: "host"` means the host attaches the credential it holds in `secrets`, either by origin (`{ "https://api.example.com": "Bearer ..." }` or `{ header, value }`) or from a function called per request with the origin, the app instance, the alias and the part path, and nothing about the caller: the credential is the owner's, connected for the origin, and every call of the instance carries it whoever is using the app. The credential is sent only to the configured origin. It never appears in an error, and occurrences a service echoes back in response headers or the body (the whole value, the token after its scheme word, and their JSON and URL encodings) are replaced with `[withheld]`. `set-cookie` is removed from responses. Connecting with `auth: "host"` and no credential for the origin fails.
- **Body.** Read as a stream and refused once it passes `maxResponseBytes`; a declared `content-length` over the limit is refused before reading. The body is `null` when the response has no content, the parsed value when it declares `application/json` or `application/*+json` and parses, and otherwise the content decoded as UTF-8 text with invalid sequences replaced, so binary content cannot be read through `http`. A JSON body nested deeper than 60 levels is returned as its text. A response that has not arrived in full within `timeoutMs` fails the call and the request is cancelled. Request bodies are encoded per `encoding` (`json`, `form` with scalar or list values, `text`) and capped at `maxRequestBytes`.
- Neither operation declares `paging`.

### files

`filesProvider({ name?, store?, interactions?, appName?, guardFormulas?, clock? })` and `new FileStore({ clock?, maxFileBytes?, maxFiles?, maxBytes?, maxFilesPerInstance?, maxBytesPerInstance?, maxFilesPerPerson?, maxBytesPerPerson?, uriPrefix?, check?, insecureIdsForTests? })`

- Each file gets an `id` and a separate `uri` (`oad-file:<random>`), each 128 random bits in base64url from the platform's `crypto`, so neither can be guessed. The store never takes them from a host's id source; `insecureIdsForTests` gives predictable ids for tests only, and `providersFor` never passes it.
- **An instance can read only files issued to it**: picked by one of its people, saved by it, captured for it, or handed over through the host with `store.add(content, app, from?)` or `store.give(id, app, from?)`. Any other reference, copied or guessed, reads as no file (`that file is not available to this app`), so an app cannot even learn that another app's file exists. A reference is presented whole: one with an `id` and no `uri`, or with a `uri` that is not the one issued with its `id`, is refused too. Within the instance, the reference is good for every person of it.
- **Who handed it over.** The store keeps, for each instance a file was issued to, the person who handed it over (or null for the host) and how (`pick`, `save`, `capture`, `host`, `sample`): `store.handings(id)`.
- **The host's own check.** `check({ size, app, person, via })` is called before every file enters an instance, whatever way it comes in (`add` from a pick, a save, a capture, a sample or the host, and `give` to an instance that could not read the file yet), once the store's own limits allow it; `person` is who hands the file over or for whom it is made (null for none). It refuses by throwing: the store then fails with the error's message, and nothing is stored or counted. A host uses it to keep room in an instance for some of its people. A `pick` of several files is all or nothing: when one is refused, none is kept.
- `pick` and `save` are asked of the person through `interactions`, as above. `save` encodes the content per `as` (`text`; `json`, pretty printed; `records` as CSV, or tab-separated when the name ends in `.tsv` or the media type is tab-separated, with the field names in order first seen and nested values as JSON text; `base64`, strictly decoded). Names are single file names, never paths. The media type is the one given, or inferred from `as` and the name's extension. With `guardFormulas` (the default), text cells that a spreadsheet would run as a formula (starting with `=`, `+`, `-`, `@`, tab or carriage return) are written with a leading `'`.
- `read` returns `text` (UTF-8, refused if not valid), `json`, `records` (comma- or tab-separated, first row as headings, every value as text, headings required and unique; bounded as the limits say before any object is built) or `base64`.
- For the host: `store.isHostReference(value, { app })` suits `HostConfig.isHostReference` and answers for the instance asking; `store.resolve(uri, app)` returns the bytes, media type and name so a renderer can show an image, only for a file issued to `app`, which it requires.
- **A file reference is good for one instance.** `store.accepts(ref, principal, app)` is the check of file references an agent passes in action input, so a host may give the store itself as `HostConfig.fileRefs`. It accepts a reference only when its `uri` was issued to `app`, the instance the call is made on, and an `id` given with it is the one issued with that `uri`. A reference issued to another instance, also another instance of the same definition, is refused, and so is every reference when no instance is named. Every other check of the store (`lookup`, `owns`, `refFor`, `refForUri`, `resolve`, `isHostReference`) answers per instance the same way; a file the host gives to another instance with `store.give` is issued to that instance too.
- **Keeping files.** The store holds files in memory. A host that keeps them elsewhere follows `onChange` (a file `added`, `given` to another instance or `deleted`), reads each one with `exportFile(id)` (id, uri, name, media type, creation time, owners, who handed it to each, and bytes) and puts it back with `restore(record)` after a restart. `restore` checks the record as strictly as a new file, takes a `uri` only of this store's own form, refuses an id or uri it already holds, and raises no change. `refForUri(uri, app)` gives the reference behind an issued `uri` to an instance that was given the file.

### media

`mediaProvider({ name?, store?, interactions?, appName? })`

`capturePhoto` and `captureAudio` are asked of the person through `interactions` (`capturePhoto` with `facing`, `captureAudio` with `maxDurationMs` from `maxDuration`). The result must be an image or audio file and goes into the file store as handed over by that person, so pass the same store as the files provider's for the app to read it. A person who cancels yields `null`.

### location

`locationProvider({ name?, source?, maxRemembered?, maxRememberedBytes?, clock? })`

- The position is that of the device of the person the call is made for: `source({ precision, person, app, alias, principal, signal })` is told who. Without a source, `current` fails with `capability.unavailable`: nothing answers for the person's device.
- `precision: "approximate"` (the default) snaps the position to the centre of a fixed 0.02 degree grid cell (about 2.2 km north to south) and reports an accuracy of at least 2000 m. The precise value never leaves the provider, and because the grid is fixed, repeated requests from one place give the same answer, so averaging cannot recover the position.
- `maxAge` reuses a position measured for the same person by the same instance within that age. A position measured for an approximate request is kept only in coarsened form, so it never satisfies a later precise request. Positions are never shared between people or instances.

### directory

`directoryProvider({ people, name? })`, where each person is `{ id, name, roles?, manager? }`.

- The directory is the organization's, so every instance connected to one provider sees the same people.
- **Who `me` is**: the person the call is made for. Agents and the app are never `me`. A call made for no person, or for a person who is not listed, fails from `me` and from `manager` without `of`.
- The contract has the `multiUser` trait: `whoIs(person)` gives a person's entry and `rolesOf(id)` the roles the directory assigns them, for a host that takes an app's roles from the directory and decides how they map.
- `manager`, `get` and an unknown `of` give `null` when there is none. `members` and `find` keep the listed order. `find` matches part of a name ignoring case and accents. Every principal returned is a `person` with `onBehalfOf: null`.

### records

`recordsProvider({ name?, store?, allowCollection?, hostCollection?, clock? })` and `new RecordStore({ newId?, seed?, maxRecords?, maxRecordBytes?, maxCollections?, maxCollectionBytes?, maxInstanceBytes?, maxWork?, maxPageBytes? })`

- **The instance's data.** A collection named by `config.collection` belongs to the instance and is read and changed by every person of it; nothing is kept per person. Two instances that name the same collection have two collections, since instances share nothing. A collection the host declares its own with `hostCollection(name, app)` is shared by every instance that names it. `allowCollection(name, app)` restricts which names an instance may use.
- **Natural order** is creation order. Ids come from the id source; `create` refuses a given `id`, `update` refuses changing it.
- **Filter.** Every condition must pass. Field names are top-level, and a missing field reads as `null`. `eq`, `ne` and `in` compare JSON values exactly with no conversion (`2` is not `"2"`; objects compare by content). `lt`, `lte`, `gt`, `gte` hold only between two numbers or two strings. `contains` holds between two strings when the field contains the value once both are in lower case (`toLowerCase`, no locale, no normalization, accents kept), so `"Refund"` contains `"refund"`; the other comparisons mind case.
- **Sort.** Keys apply most significant first, in one order across kinds: missing and `null`, then `false` and `true`, numbers by size, strings by code point, then lists, then objects. Lists, and objects, are ordered among themselves by the length of their canonical JSON text, then by a hash of it, then by the text, so equal values tie. Ties keep creation order, so every listing has one total order.
- **Work.** A record's list and object fields are prepared for comparison once, when it is written. Each query counts its work as it goes and fails with `capability.failed` once it passes `maxWork`; `store.lastWork` says what the last one did, and `store.bytesOf(app)` what an instance's collections take.
- **Paging.** `list` declares `paging`. `limit` is 1 to 500 (default 50). `next` is an opaque keyset cursor holding the sort values and natural position of the page's last record, bound to the instance, collection, filter and sort that produced it, and `null` on the last page; a cursor used with another listing is refused. A record that exists throughout the paging and keeps its sort values is listed exactly once; a record created, deleted or re-sorted meanwhile may or may not appear. `total` is the number of matching records at the time of each call. A page stops early, with a cursor, before its records pass `maxPageBytes`.
- **`count`** returns `{ count }`. **`aggregate`** groups the matching records by `groupBy` (none: one group) and computes `measures` (`count`; `sum` and `avg` of number values; `min` and `max` in the sort order over values that are not `null`; with no such values `sum` is 0 and the others `null`), returning groups in ascending order of their keys and `truncated` when more than `limit` (1 to 1000, default 100) existed.
- **Events.** `changed` reaches every subscriber of the collection after the write has succeeded and the writer has its result (delivered in a microtask), with `record` for `created` and `updated`, and with the `about` of the write call, whole and unchanged (a copy for each listener), also for the listeners of other connections and, for a collection the host declares its own, of other instances. Records are not personal: the runtime does not take the person in that `about` to mean the change is that person's. A write the host makes on the `RecordStore` directly (`create`, `update` and `delete` take an optional `about`) comes with the `about` it gives, or none. Seeding and restoring raise no events.
- **Persistence.** `snapshot()` returns the whole store as plain JSON (version 2: each collection with its owner instance, or `null` for the host's own, and its records in natural order); `restore()` checks a snapshot in full and leaves the store unchanged when it is not valid. `seed(collection, records, owner?)` and the `seed` option (the host's own collections) add initial records, keeping given ids.

### share and clipboard

`shareProvider({ name?, store?, interactions?, appName?, clock? })`: `send` needs at least one of `text`, `url` or `files`. A `url` must be an `http` or `https` address without credentials. Files must be in the store and issued to this instance; without a store, sharing files is refused. The person chooses where to share through `interactions`; the result says whether they completed it.

`clipboardProvider({ name?, clipboard?, maxText?, maxPeople?, maxTotalText? })`: the clipboard is the person's. The host's `clipboard` is a `{ read(ctx), write(text, ctx) }` told whose clipboard it is (`ctx.person`); by default each person has one in-memory clipboard, which every instance connected to the provider reads and writes for that person, as their device's clipboard is. `text(personId)` reads one for the host. Reading needs the `clipboard.read` grant, which the contract marks high sensitivity.

## Scripted providers

A sample document maps a capability alias to outputs by operation, as in `examples/*/sample-data.json`, and may give answers for one person under `$person`:

```json
{
  "bank": { "listTransactions": [{ "id": "txn-1", "amount": 250 }] },
  "notify": { "send": "ntf-1" },
  "$person": { "bob": { "bank": { "listTransactions": [] } } }
}
```

A capability of `core:records` may instead give the records its collection starts with, under `$records`:

```json
{
  "helpdesk": { "$records": [{ "id": "T-1", "subject": "Printer jams", "status": "open" }] }
}
```

Such an alias holds nothing else, and nothing for it goes under `$person`, as records are not personal. `providersFor` answers every operation of it (`list` with its filter, sort, limit and cursor, `count`, `aggregate`, `get`, the writes and the `changed` event) with the reference records provider, from the app instance's own collection named by `config.collection` (or the host's, with `hostCollection`). The collection is filled with a copy of the records the first time a capability connects to it while the store does not hold it: a store restored from a snapshot, or one in which every record was deleted, is never filled again, and two instances each start from the sample's records. A record without an `id` is given one. Records the store refuses (more than it holds, an id given twice) fail the connection, and nothing is kept. `scriptedProviders` on its own does not answer from `$records`; `records(alias, part?)` gives the list.

A capability of `core:directory` may likewise give the people of its directory under `$people`, each `{ "id", "name", "roles"?, "manager"? }` with `manager` the id of another person of the list: `{ "people": { "$people": [{ "id": "u-1", "name": "Ana Silva", "manager": "u-2" }, { "id": "u-2", "name": "Mara Lind" }] } }`. `providersFor` answers every operation of that alias with the reference directory provider over those people, so `manager` gives each person's own manager and `null` for a person nobody manages, and every instance reads the same people, as a directory is the organization's. The people are for everyone, never under `$person`, and the alias holds nothing beside them. `validateSample` reports a list that is not one of such objects, a field beside those four, an id that is not text of 1 to 256 characters or is listed twice, a name that is not text of 1 to 200 characters, more than 50 roles, a manager who is not in the list or is the person themselves, and more than 1000 people; people that fail these checks fail the connection. `scriptedProviders` on its own does not answer from `$people`; `people(alias, part?)` gives the list.

`scriptedProviders(linked, sample, { handlers?, maxCalls?, maxCallBytes?, idPrefix?, name?, store?, files?, interactions? })` returns one provider per capability contract (and catalog version) that the definition and its included parts use, and a handle:

- Each call answers with a fresh deep copy of its sample output: the person's own (under `$person.<id>`) when there is one, and otherwise the one for everyone. An operation with no sample fails with `no sample output for <alias>.<operation>`; an operation the contract lacks fails too. Calls are refused once aborted, and a handler that ignores its signal stops being waited for.
- **Interactive operations** are put to the person first through `interactions`, with the core interaction for the core contracts and `{ kind: "operation", contract, operation, input }` for others. The sample (or handler) answers only when the person completes it; a cancel gives the contract's answer for a cancel (`[]`, `null` or `false`, and a failure for another catalog's operation); with no interaction host the call fails with `capability.unavailable`.
- `calls({ alias?, operation?, person? })` lists recorded calls (alias, operation, app, input, principal, person, `once`, whether it answered), the last 1000 by default.
- `emit(alias, event, payload, about?)` pushes a capability event to every live connection made under that alias, with `about` naming the person it concerns (an event of a personal capability reaches the app only with one), and returns how many listeners heard it. The runtime still checks the payload and the grant before delivering it to the app.
- `handlers` (by `"<alias>.<operation>"`) and `handle(alias, operation, fn)` answer an operation with a function instead of the sample; the function's context has `person` and `once`. A handler stands in for a service, so the message of an error it throws is passed on as the service's.

**Aliases and parts.** The runtime connects a provider under the alias the capability has in the definition that declares it, with the part path of that definition as `part` in the connect context (the list of part names from the root, empty for the root app). A part capability that its parent maps onto one of its own shares the parent's connection, so it answers from the parent alias's samples. A part capability that is not mapped answers from the dotted key of its part path and alias, such as `savings.bank`, when the document has one, and otherwise from the samples of its own alias. A host that does not pass `part` (or passes something that is not a list of names) is treated as connecting the root, so only the alias rule applies. Handlers may be keyed the same way (`savings.bank.listTransactions`), `emit('savings.bank', ...)` reaches only that part's connections while `emit('bank', ...)` reaches every connection under the alias, and `calls({ alias: 'savings.bank' })` filters by part.

**File references.** When an operation's declared output is, or contains anywhere in its declared type, the core `FileRef` type, each file reference in the sample output is replaced by one the file store issued to the calling instance, handed over for the call's person (`via: "sample"`), so `isHostReference` accepts its `uri` for that instance and `resolve(uri, app)` shows it to that instance only. Its content comes from the `files` option, a map from the sample reference's `uri` (or its `id` when it has none) to `{ bytes, mediaType }`. Without an entry, an image gets a small SVG that shows the file name (escaped, as the name is untrusted) with media type `image/svg+xml`, and any other file is empty with the sample's media type. The returned reference keeps the sample's name when it is a valid file name and otherwise is named `file`; its `id`, `uri`, `size` and `mediaType` describe the stored content. Each call issues a fresh file. Handler results are returned as they are. `scripted.store` is the store in use; `providersFor` passes its own `files` store.

`validateSample(linked, sample)` returns `{ path, message }` problems: a key that is neither an alias of a connected capability nor the dotted key of an unmapped part capability, an operation the alias's contract lacks, an output that does not conform to the operation's output type (checked against the contract's catalog), the same within each person's answers under `$person` (paths such as `$person.bob.bank.listTransactions`), a `$person` that is not an object of person ids, and any other key starting with `$`. For `$records`: an alias of another contract, outputs beside the records, records under `$person` (and answers for one person of an alias whose records are given), a value that is not a list of objects, an `id` that is not a record id (text of 1 to 256 characters with no control characters) or that repeats, and more records, or larger ones, than a store with the default limits holds. For `$demo`: outputs beside it, answers for one person of an alias whose starting data is given for everyone, a contract with no demonstration provider (saying that `$demo` exists only for the contracts the examples define, and that the outputs of its operations are given instead), and starting data that does not match the provider's own description, with paths such as `bank.$demo.accounts.0.balance`. `$asOf` must be a date (`YYYY-MM-DD`), at the top level only. The sample documents of all ten examples have no problems.

## Demonstration providers

The examples define two contracts of their own: a bank (`com.example.finance:accounts`, used by trip savings and the trip planner) and an expense system (`com.example.expenses:claims`, used by expense filing). A fixed answer cannot follow what such a call asks or remember what it filed, so this package has a provider for each: provider code written as any host writes one for a vendor's contract, which keeps what it is given and answers every operation of the contract truly. They are not real services and say so: each is named "A demonstration service, not a real one" when a person is asked to allow it. They are also a worked example of a host binding a provider to a vendor's contract: read the contract's catalog, check each input against it and fail closed on anything it does not allow, keep data per app instance in the host's store, and raise the contract's events on the host's clock.

A sample opts in under the alias of such a capability with `{ "$demo": { ...the starting data... } }` and nothing beside it; under `$person.<id>` it gives that person starting data of their own, kept apart from everyone else's. `providersFor` then answers the alias with the provider registered for its contract (`demoKindFor`, catalog version 1), keeping its data in the `records` store as collections of the app instance whose names start with `demo:`, so a host that keeps the record store (the desktop host's `records.json`) keeps what was filed across a restart. No app can name that data: the records provider `providersFor` makes refuses every collection whose name starts with `demo:` (`DEMO_COLLECTION_PREFIX`), saying the prefix is kept for the demonstration providers, while the host's `allowCollection` is still asked for every other name; a real provider keeps its data in a store of its own. Everyone's data is kept from the first connection, a person's own from their first call; the starting data is never filled again once kept, and two instances each start from it. `set.demo` lists the providers in use. On its own, `financeDemoProvider({ catalog, seed?, people?, store?, clock?, asOf?, timeZone?, name? })` (and the same for expenses) binds one for a host's own use: `catalog` is the contract's catalog, `seed` the starting data for everyone and `people` the starting data of people who have their own.

**The bank** (`financeDemoProvider`). Starting data `{ accounts, transactions?, later? }`: `accounts` are 1 to 20 accounts of the contract, each with its current `balance`; `transactions` (at most 2000) are those booked before, newest first, each on an account of the list, of its kind and in its currency; `later` (at most 100) are `{ "after": "PT3S", "transaction": { ...without date } }`, booked that long after the data is first kept and dated the day they are booked in the provider's time zone: that of the environment it runs in (the person's browser in the playground, the computer of a desktop host) unless the `timeZone` option names one, so that a deposit booked now counts from today where the person is.

- `listAccounts` gives the accounts without their balances. `getBalance` gives the balance of the account asked, to the cent, and refuses an account that is not there, saying `listAccounts` gives the ids.
- `listTransactions` honours every input of the contract: `accountKind` (or `any`), `direction` as the contract defines it (`in` a positive amount, `out` a negative one, `any` both), `since` and `until` as booking dates, both included, and `limit` (1 to 1000, default 200), newest first; of two on one day, the one booked later, or listed first in the starting data, comes first.
- A transaction booked later is listed from then on, added to its account's balance unless pending, and announced with `transactionPosted` (`{ transaction, accountKind, direction }`), with `about` naming the person whose own data it is.

**The expense system** (`expensesDemoProvider`). Starting data `{ policy, claims?, review? }`: `policy` as the contract has it; `claims` (at most 500) filed before, in the policy currency; `review` (at most 3 steps) is what happens to a claim filed: `[{ "after": "PT1M", "status": "approved" }, { "after": "PT2M", "status": "paid" }]`, each delay counted from filing, later than the one before, `rejected` or `paid` last, each step with an optional `note` (at most 500 characters).

- `getPolicy` gives the policy.
- `submitClaim` makes a claim of what was filed: an id of its own continuing the prefix and digits of the highest numbered id of the starting data (`CLM-20577` is followed by `CLM-20578`; with none, `claim-1`), the total of its lines to the cent, their references in order, `submittedAt` the time of filing by the host's clock, and the status `submitted`. It is kept and its review is set going. A claim needs at least one line and holds at most 100, takes at most 64 KiB as JSON, and every line is in the policy currency; at most 200 claims are filed in one data set, and the next is refused saying to start the app again from its sample. A call with a `once` key is filed once.
- `listClaims` gives the claims filed before and since, newest first, those filed on or after `since` when it is given.
- Each step of review falls due on the host's clock (a timer while the app is connected; a change that fell due while it was not is made when it next connects or is called), changes the claim's status and note, and raises `claimUpdated` (`{ claim }`) with `about` naming the person it was filed for.

What both refuse, each with a message that says what to do: an input field the contract does not have, a value not of its declared type, a missing required input, an operation the contract lacks, starting data that does not match its description (at the connection, and in `validateSample`), more than 512 KiB of starting data, a delay that is not an ISO 8601 duration longer than nothing and at most a year, and more than 2000 changes waiting at once. A change that falls due while a call on the same data is in flight is made after that call; a change the store refuses stays waiting and is tried again a minute later.

What they do not do:

- The event of a change that fell due while the app was stopped is not sent afterwards; a read shows the change.
- Claims filed, and transactions, are seen by everyone of the app instance, unless the sample gave a person starting data of their own.

## A sample's dates: `$asOf`

A sample document may say at its top level which day its dates were written for: `{ "$asOf": "2026-11-13", ... }`. The host then moves every value whose declared type is a `date` or a `datetime` (a schema `format` of `date` or `date-time`) by the whole number of weeks from that day to today on its clock, so weekdays and the spacing between dates are kept; nothing moves while today is that day or earlier. "Declared" means the type the contract gives an operation's output, the record type the definition reads a `$records` collection as (the item type of the first state entry sourced from its `list`, else the type of one sourced from its `get`), or the types the demonstration providers give their starting data. A string is never taken for a date by how it looks: a date written inside free text, such as a ticket's subject, or inside a value the contract leaves untyped, such as the body of an HTTP response, is left as written. Data that is kept (the records of `$records` and the starting data of `$demo`) is moved once, when it is first filled, and keeps those dates afterwards; a fixed answer is moved each time it is given. `daysToMove(asOf, now)` says by how many days.

## Steering providers: controlProviders

`controlProviders(linked, providers, { online?, without? })` wraps a provider list (from `providersFor` or anywhere) and returns `{ providers, without, deliver, answer }`. A capability is named by its alias, which addresses every connection made under it, or by a part's dotted key (`savings.bank`), which addresses that part's only.

- **Left unbound.** Connecting a capability named in `without` fails (`the host was started without it`), so the runtime reports it `missing`, `capabilities.<alias>.available` is `false`, and a required one fails the load. A name the definition does not declare is refused when the wrapper is made.
- **Offline.** While `online()` returns false, every operation that reaches a network or a service fails with `OFFLINE_MESSAGE` before the provider is asked, and that capability's events are not passed on. `reachesNetwork(contract, operation)` decides: the core `http`, `records` and `directory` contracts, `notify.sendTo`, and every contract outside the core catalog (an outside service, whether a scripted provider or a real one answers it). `files`, `media`, `location`, `clipboard`, `share`, `scheduler` and `notify.send` act on the device and keep working.
- **Delivering an event.** `deliver(key, event, payload, about?)` calls the listeners the runtime subscribed under that key with a copy of the payload, and `about` (`{ person: { id, name? } }`) as a provider would say whom it concerns, and returns how many heard it. The runtime then checks the payload and the grant as for any event. An event the contract lacks, a payload that is not JSON data, or an `about` of another shape throws `TypeError`.
- **Replacing an answer.** `answer(key, operation, { value } | { error } | undefined)` answers the operation with a copy of the value, or fails it with the message, from then on; `undefined` gives the provider its own answers back. A dotted key's answer comes before its alias's. An operation the contract lacks, an answer of another shape, or a `value` for an interactive operation (which only the person completes) throws `TypeError`.

## providersFor

`providersFor(linked, options)` returns `{ providers, scripted, reference, demo, files, records, isHostReference }`:

- a scripted provider for each contract whose aliases the sample document (for anyone or for some person) or a scripted handler covers, except that a records capability given `$records` is answered by the reference records provider, from its collection filled with those records, a directory given `$people` by a reference directory of those people, and a capability of a contract that has a demonstration provider given `$demo` by that provider (one contract used under aliases with `$demo` and with fixed answers is served by one provider that sends each connection to the right one),
- the reference provider for each other capability of a core contract,
- nothing for a contract this package does not implement that the sample does not cover; the runtime reports it as missing.

When a core contract is used by covered and uncovered aliases alike, one provider serves it and sends each connection to the scripted or the reference implementation by alias, and by part path when the host gives one (so a dotted key covers only that part). Coverage is decided when `providersFor` runs; a handler added later with `scripted.handle` answers only aliases that were already covered.

Options (`ProvidersForOptions`):

| Option | What it sets |
| --- | --- |
| `clock`, `newId` | The clock of every provider and store it creates, and the id source of notifications and records. File references never use `newId`. |
| `sample` | The sample document. |
| `interactions` | The host's `InteractionHost`, used by the files, media and share providers and by the scripted providers. Without it, interactive operations fail with `capability.unavailable`. |
| `scripted` | `handlers`, `maxCalls`, `idPrefix`, `name` and `files` of the scripted providers. |
| `files`, `records` | The `FileStore` and `RecordStore` to use (default: new ones). |
| `notify`, `scheduler`, `http`, `fileOptions`, `media`, `location`, `directory`, `recordOptions`, `share`, `clipboard` | Each reference provider's own options and host callbacks. The person-facing ones are told the root definition's `meta.name` as the app's name unless `appName` is given. With `directory.people` and no `notify.canNotify`, `sendTo` may reach the directory's people. |

## Decisions where the contracts are silent

- **Records belong to the instance.** The contract names a collection "in the provider's terms"; this provider keeps each instance's collections apart (instances share nothing) unless the host declares a collection its own.
- **A file reference is good for every person of its instance.** The provider cannot see where a reference is kept, so it follows the rule that a reference kept in `shared` state shares the file: any person of the instance may read a reference issued to it. Who handed it over is recorded, not enforced.
- **Wakes per bound capability and definition.** Wake keys are per instance and, within it, per capability alias and part path and per definition that scheduled them (`about.from`), so a part never replaces or cancels the wakes of the app that includes it, also when its scheduler is mapped to the app's. A held wake waits until the instance runs again.
- **Which effects are made once.** `notify`, `http.send`, `share.send` and the records writes honour `once`, with the answer kept only up to 16 KiB.
- **The order among lists, and among objects,** in a records sort: by the length of the canonical text, then a hash, then the text.
- **Time and size limits** of `http` (30 s, 1 MiB each way), and every limit in the table above.
- **Approximate location** is a fixed 0.02 degree grid with at least 2000 m accuracy.
- **The clipboard** of a person is the same in every instance, as a device's clipboard is.
- **Formats.** `as: "records"` reads and writes CSV and tab-separated text only, chosen by name or media type, with a formula guard when writing. Spreadsheet formats such as `.xlsx` are not read.
- **`share.send` accepts only web addresses**, without credentials.
- **The outbox** is kept per recipient, for the host only.
- **Scripted interactive operations** answer from the sample once the person completes the interaction; what the person produced (a file they chose or a photo) is not used. A scripted file reference describes the content actually stored, so a placeholder for a sample `image/jpeg` reports `image/svg+xml`.
- **A sample document's dotted key** (`savings.bank`) is honoured only when the host passes the part path to `connect`.
- **A sample's dates** move by whole weeks, never by days, so a weekday stays a weekday; only values whose declared type is a date or a date-time move.

## Known limits

- **`capability.unavailable` from a provider.** A provider marks a failure that means the host cannot carry an operation out (an interactive operation with no interaction host, a location with no source) with `ProviderError.code`; a runtime that reports every provider failure as `capability.failed` loses the distinction.
- **The app's name** is not in the runtime's connect context; providers learn it from the `appName` option, which `providersFor` fills from the root definition. A host's interaction interface knows the instance it runs and may name it itself.
- **Name resolution.** The HTTP provider refuses private and special addresses written in the origin, but a public name that resolves to a private address (DNS rebinding, internal split-horizon names) is not detected: the provider does not resolve names. A host that needs that protection must enforce it in its network layer or its `fetch`.
- The redirect and opaque-response behaviour depends on the platform's `fetch`. In browsers, cross-origin requests are subject to CORS, and response headers not exposed by the service are invisible.
- Scrubbing an echoed credential is best effort: a service that transforms the credential (for example decodes a basic credential) can still send it back in another form.
- Files, records, wakes, the outbox, `once` records and the clipboards live in memory. Records can be saved with `saveRecords`, wakes with `saveWakes` (or `snapshot` and `restore`), and files kept through `onChange`, `exportFile` and `restore`; the outbox, `once` records and the clipboards do not persist across a restart of the host. The desktop host keeps its own copy of each notification for its person in the app's data folder (see the host package's README).
- The location grid coarsens latitude and longitude by the same angle, so cells are narrower east to west near the poles.

## Tests

From this folder: `npm test` and `npm run typecheck`. Every test runs on a `ManualClock` and a counter id source, with an injected `fetch` and no network, and interactive operations are answered by `scriptedInteractions`. Tests that concern a person use three people (Alice, Bob, Carol) on one instance and an agent acting for one of them. `test/examples.test.ts` loads all ten examples on a `Host` with `providersFor` and their own `sample-data.json`, opens their surfaces and reports sourced entries that end in error; `test/host.test.ts` runs the reference HTTP and records providers behind the runtime's gate; `test/control.test.ts` covers steering providers; `test/sample-records.test.ts` covers records a sample gives under `$records`, `test/sample-people.test.ts` the people it gives under `$people`, `test/sample-demo.test.ts` the starting data under `$demo` and the dates under `$asOf`, and `test/demo-finance.test.ts` and `test/demo-expenses.test.ts` the two demonstration providers.
