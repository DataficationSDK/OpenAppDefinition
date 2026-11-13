# @openappdefinition/providers

Reference implementations of the ten capability contracts in the core catalog (`org.openappdefinition.core` 0.2.0), scripted providers that answer from sample data, and `providersFor`, which chooses providers for a definition. Hosts pass the result to `new Host({ providers })` from `@openappdefinition/runtime`.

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
  newId: () => `id-${++n}`,
  sample: readSampleBeside('examples/trip-savings/trip-savings.oad.json'),
  http: { secrets: { 'https://api.example.com': 'Bearer ...' } },
  directory: { people: [{ id: 'alice', name: 'Alice', roles: ['manager'] }] },
});
const host = new Host({ registry, providers: set.providers, approver, clock, isHostReference: set.isHostReference });
// set.scripted.calls(), set.scripted.emit('bank', 'transactionPosted', payload), set.reference.notify?.outbox(), set.records.snapshot()
```

## API

| Export | What it is |
| --- | --- |
| `notifyProvider`, `schedulerProvider`, `httpProvider`, `filesProvider`, `mediaProvider`, `locationProvider`, `directoryProvider`, `recordsProvider`, `shareProvider`, `clipboardProvider` | One factory per core contract. Each returns a `CapabilityProvider` with `contract: "org.openappdefinition.core:<name>"`, `version: "0.2.0"` and a default id `org.openappdefinition.providers.<name>`. |
| `FileStore` | Files held by the host, shared by the files, media and share providers. `isHostReference` and `resolve` are for the host and its renderer. |
| `RecordStore` | Record collections, with `seed`, `snapshot` and `restore`. |
| `scriptedProviders(linked, sample, options)` | Providers that answer from a sample document, with recorded calls, `emit` and per-operation handlers. |
| `validateSample(linked, sample)` | Problems in a sample document. |
| `providersFor(linked, options)` | The provider list for a definition, plus the stores, the scripted handle and the reference providers in use. |
| `controlProviders(linked, providers, options)` | The same providers, steerable while the app runs: capabilities left unbound, offline, events delivered by hand, answers replaced. `reachesNetwork` says which operations need a network. |
| `treeBindings(linked)` | The capabilities of a definition and its parts that a host connects a provider for. |
| `ProviderError` | The error every provider throws. |
| `/node`: `readSample`, `readSampleBeside`, `loadRecords`, `saveRecords` | Reading sample documents and keeping a record store in a file. |

## What every provider guarantees

- **Defensive input.** Operation input and `config` are treated as data an app author controls, even though the runtime validates them too. Each is copied as plain JSON (accessors, class instances, non-finite numbers and very deep or very large values are refused), unknown fields are refused, and every field is checked for type, range and length.
- **Safe errors.** Providers throw only `ProviderError`, whose message is written for a person and never contains a secret, a host's own error text (a path, a device name, an account) or another app's data. A host callback that throws is reported with a fixed message.
- **Cancellation.** A call whose `ctx.signal` is already aborted is refused before any work. A call waiting on a host callback, a network request or a response body stops waiting when the signal aborts and rejects with `the operation was cancelled`; the HTTP provider also cancels the request and the body stream.
- **Dispose.** `dispose` on an instance ends its subscriptions and makes later calls fail with `the capability has been disconnected`. The scheduler releases its clock timers when the last session of an instance is disposed.
- **Isolation.** Each `connect` is one session of one app instance (`ctx.app`). State is kept per instance and never shared between instances, except where the contract implies shared data: a records collection, the directory and the clipboard (see each provider).
- **Device and person.** Everything that needs a device or a person (picking or saving a file, taking a photo, recording, the position, the share sheet, the clipboard, delivering a notification) goes through a host-supplied callback. Each has a safe in-memory default for tests and demos.

## Providers

### notify

`notifyProvider({ deliver?, canNotify?, outbox?, outboxSize?, clock?, newId? })`

- `send` notifies the current user: the person the caller acts for (a person, or the first person on an agent's or app's `onBehalfOf` chain). Agents and apps are never the current user, so `send` from a caller whose chain reaches no person fails with `the caller does not act for a person`, as `directory.me` does. `sendTo` notifies the principal id given in `to`; `canNotify(to, from)` can restrict who that may be.
- Each notification is handed to `deliver` and, unless `outbox: false`, kept in a bounded in-memory outbox (200 by default). The host reads it with `outbox()` and hears each one with `onNotification`. Neither is reachable from an app.
- Returns the notification id from the id source. Title up to 200 characters on one line, body up to 4000.

### scheduler

`schedulerProvider({ clock?, maxPending?, maxAheadMs?, adjust? })`

- Wake-ups are kept per app instance and key and timed on the injected clock. `wake` is delivered through `subscribe` to exactly one session of the instance (the earliest connected one that listens), so a wake triggers its rules once per instance.
- **A time that has passed** is due at once: `wakeAt` returns the current time and the event follows when the clock next runs timers. `adjust` lets a host move a wake later (never earlier) where its platform limits background work.
- **A repeated key** replaces the earlier wake-up, as the contract says. `cancel` returns whether one was pending.
- **Dispose.** Pending wake-ups belong to the instance, not the session. When the last session of an instance is disposed, its timers are released and the wake-ups are kept; they are armed again when a session of the instance connects. A wake that falls due while nobody listens is held and delivered once, to the next session that subscribes to `wake`.
- The event's `at` is the time `wakeAt` returned. At most 100 pending wake-ups per instance and ten years ahead, by default. Long waits are re-armed in steps, so a platform that clamps timer delays never fires early.

### http

`httpProvider({ fetch?, secrets?, allowPrivate?, allowHttp?, maxResponseBytes?, maxRequestBytes? })`

Every request goes to the one origin named by `config.origin`, and nowhere else.

- **Origin.** It must be `https://host[:port]` (the contract's pattern), or `http` when `allowHttp` is set. It is canonicalized the way the runtime and the grant store compare origins (lowercase, no default port). Loopback, private, link-local, shared, documentation, benchmarking, multicast and reserved IPv4 addresses in any notation the URL parser accepts (`127.1`, `0x7f.1`, `2130706433`), `localhost` and `*.localhost`, single-label names and names under `.local`, `.internal`, `.intranet`, `.lan`, `.home.arpa`, `.corp` and `.private` are refused unless `allowPrivate` is set. IPv6 literals are never accepted, as the contract's pattern has no brackets.
- **Path.** It must start with exactly one `/`, use only the characters RFC 3986 allows in a path, and contain no `.` or `..` segment (also not percent-encoded, also not followed by `;` parameters, as some servers read `..;`), no percent-encoded slash, backslash, dot, percent sign (some services decode twice) or control character, and no malformed escape. Every percent escape must also decode as well-formed UTF-8 under strict decoding, so overlong forms (`%c0%ae` for a dot), lone continuation bytes, invalid lead bytes and encoded surrogates are refused; a service that decodes them leniently could read a dot or a slash past a prefix check. The decoded path, and its compatibility normalization (a fullwidth dot becomes a dot), must in turn contain no control character (C0 or C1), backslash, percent sign, slash the literal path did not have, or dot segment. Escapes of ordinary text such as `/caf%C3%A9` or `/%41` are allowed. The URL is built as origin plus path, and the request is refused unless the parser leaves the path unchanged and the origin equal. A grant's `where` on `input.path` therefore sees exactly the path the service receives. Query parameters are added with `URLSearchParams` and cannot change the origin or path. The origin is compared once more just before sending.
- **Redirects** are never followed (`redirect: "manual"`). A 3xx answer is returned to the app as it is, with its `location` header. A platform that hides redirects (an opaque redirect in browsers) fails the call.
- **Headers.** An app may not set `host`, cookies, `origin`, `referer`, `forwarded`, `via`, `x-forwarded-*`, `x-real-ip`, URL-rewriting headers, method-override headers (which would let a `get` under `http.read` act as a write), `proxy-*`, `sec-*`, hop-by-hop headers, `content-length`, `expect`, `accept-encoding` and a few others; names must be header tokens and values printable ASCII. Such a request is refused, not sent with the header silently dropped, so the app learns why. With `auth: "host"`, the credential's header (`authorization` by default) is reserved too. Requests go with `credentials: "omit"`, `referrerPolicy: "no-referrer"` and `cache: "no-store"`.
- **Credentials.** `config.auth: "host"` means the host attaches the credential it holds in `secrets`, either by origin (`{ "https://api.example.com": "Bearer ..." }` or `{ header, value }`) or from a function called per request with the origin, app, alias and principal. The credential is sent only to the configured origin. It never appears in an error, and occurrences a service echoes back in response headers or the body (the whole value, the token after its scheme word, and their JSON and URL encodings) are replaced with `[withheld]`. `set-cookie` is removed from responses. Connecting with `auth: "host"` and no credential for the origin fails.
- **Body.** Read as a stream and refused once it passes `maxResponseBytes` (1 MiB). A declared `content-length` over the limit is refused before reading. The body is parsed JSON when the content type is `application/json` or `application/*+json`, otherwise UTF-8 text; an empty body is `null`; a body declared as JSON that does not parse is returned as text. Request bodies are encoded per `encoding` (`json`, `form` with scalar or list values, `text`) and capped at `maxRequestBytes` (1 MiB).

### files

`filesProvider({ store?, pick?, pickable?, save?, guardFormulas?, newId?, clock? })` and `new FileStore({ newId?, clock?, maxFileBytes?, maxFiles?, uriPrefix? })`

- Each file gets an `id` and a separate `uri` (`oad-file:<id>`) from the id source; the default source gives 128 random bits in base64url, so neither can be guessed. `providersFor` passes its `newId` to the store it creates when one is given.
- **An app instance can read only files it was itself given**: picked by its person, saved by it, or captured for it, or handed over by the host with `store.give`. Any other reference, copied or guessed, reads as no file (`that file is not available to this app`), so an app cannot even learn that another app's file exists. A forged `uri` on a real `id` is refused too.
- `pick` asks the host's `pick` callback. Whatever it returns, only files of an accepted kind reach the app, and only the first unless `multiple`. The default picker offers the `pickable` files. Cancelling gives `[]`.
- `save` encodes the content per `as` (`text`; `json`, pretty printed; `records` as CSV with the field names in order first seen and nested values as JSON text; `base64`, strictly decoded) and asks the host's `save` callback, which may cancel (`null` is returned) or choose another name. Names are single file names, never paths. The media type is the one given, or inferred from `as` and the name's extension. With `guardFormulas` (the default), text cells that a spreadsheet would run as a formula (starting with `=`, `+`, `-`, `@`, tab or carriage return) are written with a leading `'`.
- `read` returns `text` (UTF-8, refused if not valid), `json`, `records` (CSV or tab-separated, first row as headings, every value as text, headings required and unique) or `base64`.
- For the host: `store.isHostReference` suits `HostConfig.isHostReference`; `store.resolve(uri, app)` returns the bytes, media type and name so a renderer can show an image. A renderer should always pass the app it draws, so one app cannot display another app's file by its `uri`.
- Limits: 10 MiB per file and 1000 files by default.
- **Keeping files.** The store holds files in memory. A host that keeps them elsewhere follows `onChange` (a file `added`, `given` to another instance or `deleted`), reads each one with `exportFile(id)` (id, uri, name, media type, creation time, owners and bytes) and puts it back with `restore(record)` after a restart. `restore` checks the record as strictly as a new file, takes a `uri` only of this store's own form, refuses an id or uri it already holds, and raises no change. `refForUri(uri, app)` gives the reference behind an issued `uri` to an instance that was given the file.

### media

`mediaProvider({ store?, camera?, microphone? })`

`capturePhoto` and `captureAudio` call the host's `camera` and `microphone` callbacks (with `facing`, and `maxDurationMs` from `maxDuration`). The result must be an image or audio file and goes into the file store, so pass the same store as the files provider's for the app to read it. A person who cancels yields `null`. The defaults capture a one-pixel PNG and a short silent WAV.

### location

`locationProvider({ source?, position?, clock? })`

- `precision: "approximate"` (the default) snaps the position to the centre of a fixed 0.02 degree grid cell (about 2.2 km north to south) and reports an accuracy of at least 2000 m. The precise value never leaves the provider, and because the grid is fixed, repeated requests from one place give the same answer, so averaging cannot recover the position.
- `maxAge` reuses a position this app instance measured within that age instead of measuring again. A position measured for an approximate request is kept only in coarsened form, so it never satisfies a later precise request. Positions are never shared between instances.
- The default source reports a fixed `position` (latitude 0, longitude 0).

### directory

`directoryProvider({ people })`, where each person is `{ id, name, roles?, manager? }`.

- The directory is the organization's, so every instance connected to one provider sees the same people.
- **Who `me` is**: the person the caller acts for. A person is themselves; an agent or an app (rules act as the app on behalf of the session's person) is followed along `onBehalfOf` to the first person. Agents and apps are never `me`. A caller that acts for no person, or whose person is not listed, gets an error from `me` and from `manager` without `of`. `whoIs(principal)` answers the same question for the host.
- `manager`, `get` and an unknown `of` give `null` when there is none. `members` and `find` keep the listed order. `find` matches part of a name ignoring case and accents. Every principal returned is a `person` with `onBehalfOf: null`.

### records

`recordsProvider({ store?, allowCollection? })` and `new RecordStore({ newId?, seed?, maxRecords?, maxRecordBytes?, maxCollections? })`

- **Shared data.** Collections are keyed by `config.collection` within one store. Every instance connected with the same name reads and changes the same records and hears the same `changed` events, as the contract says ("by this app or anyone else"). A host that must keep apps apart gives them different stores or restricts names with `allowCollection(name, app)`.
- **Natural order** is creation order. Ids come from the id source; `create` refuses a given `id`, `update` refuses changing it.
- **Filter.** Every condition must pass. A missing field reads as `null`. `eq` and `ne` compare JSON values exactly with no conversion (`2` is not `"2"`; objects compare by content). `lt`, `lte`, `gt`, `gte` hold only between two numbers or two texts (texts by UTF-16 code units, so ISO datetimes in one format compare by time). `contains` is a case-sensitive text search on text fields. `in` needs a list.
- **Sort.** Keys apply most significant first. Values of different kinds order as missing or null, then false and true, numbers, texts, lists and objects. Ties keep natural order, so every listing has one total order.
- **Paging.** `limit` is 1 to 500 (default 50). `next` is an opaque keyset cursor holding the sort values and natural position of the page's last record, bound to the collection, filter and sort that produced it; a cursor used with another listing is refused. While records change between pages, a record that exists and keeps its sort values throughout is listed exactly once; a record created, deleted or re-sorted meanwhile may or may not appear. `total` is the number of matching records at the time of each call.
- **Events.** `changed` reaches every subscriber of the collection after the write has succeeded and the writer has its result (delivered in a microtask), with `record` for `created` and `updated`. Seeding and restoring raise no events.
- **Persistence.** `snapshot()` returns the whole store as plain JSON (records in natural order); `restore()` checks a snapshot in full and leaves the store unchanged when it is not valid. `seed(collection, records)` and the `seed` option add initial records, keeping given ids.
- Limits: 10000 records per collection, 256 KiB per record as JSON text and 1000 collections by default.

### share and clipboard

`shareProvider({ store?, share?, historySize? })`: `send` needs at least one of `text`, `url` or `files`. A `url` must be an `http` or `https` address without credentials. Files must be in the store and given to this app instance; without a store, sharing files is refused. The host's `share` callback returns whether the person completed it; the default records the request (readable with `shared()`) and completes.

`clipboardProvider({ clipboard?, maxText? })`: the clipboard is the device's, so by default one in-memory clipboard is shared by every instance connected to the provider, as a real clipboard is. Reading it needs the `clipboard.read` grant, which the contract marks high sensitivity.

## Scripted providers

A sample document maps a capability alias to outputs by operation, as in `examples/*/sample-data.json`:

```json
{ "bank": { "listTransactions": [{ "id": "txn-1", "amount": 250 }] }, "notify": { "send": "ntf-1" } }
```

`scriptedProviders(linked, sample, { handlers?, maxCalls?, idPrefix?, store?, newId?, files? })` returns one provider per capability contract (and catalog version) that the definition and its included parts use, and a handle:

- Each call answers with a fresh deep copy of its alias's sample output. An operation with no sample fails with `no sample output for <alias>.<operation>`; an operation the contract lacks fails too. Calls are refused once aborted, and a handler that ignores its signal stops being waited for.
- `calls()` lists recorded calls (alias, operation, app, input, principal, whether it answered), the last 1000 by default.
- `emit(alias, event, payload)` pushes a capability event to every live connection made under that alias and returns how many listeners heard it. The runtime still checks the payload and the grant before delivering it to the app.
- `handlers` (by `"<alias>.<operation>"`) and `handle(alias, operation, fn)` answer an operation with a function instead of the sample.

**Aliases and parts.** The runtime connects a provider under the alias the capability has in the definition that declares it, with the part path of that definition as `part` in the connect context (the list of part names from the root, empty for the root app). A part capability that its parent maps onto one of its own shares the parent's connection, so it answers from the parent alias's samples. A part capability that is not mapped answers from the dotted key of its part path and alias, such as `savings.bank`, when the document has one, and otherwise from the samples of its own alias. A host that does not pass `part` (or passes something that is not a list of names) is treated as connecting the root, so only the alias rule applies. Handlers may be keyed the same way (`savings.bank.listTransactions`), `emit('savings.bank', ...)` reaches only that part's connections while `emit('bank', ...)` reaches every connection under the alias, and `calls({ alias: 'savings.bank' })` filters by part.

**File references.** When an operation's declared output is, or contains anywhere in its declared type, the core `FileRef` type (`FileRef`, `FileRef?`, `FileRef[]`, or a type with such a field), each file reference in the sample output is replaced by one the file store issued and gave to the calling app instance, so `isHostReference` accepts its `uri` and `resolve(uri, app)` shows it to that instance only. Its content comes from the `files` option, a map from the sample reference's `uri` (or its `id` when it has none) to `{ bytes, mediaType }`. Without an entry, an image gets a small SVG that shows the file name (escaped, as the name is untrusted) with media type `image/svg+xml`, and any other file is empty with the sample's media type. The returned reference keeps the sample's name when it is a valid file name and otherwise is named `file`; its `id`, `uri`, `size` and `mediaType` describe the stored content. Each call issues a fresh file. Handler results are returned as they are. `scripted.store` is the store in use; `providersFor` passes its own `files` store.

`validateSample(linked, sample)` returns `{ path, message }` problems: a key that is neither an alias of a connected capability nor the dotted key of an unmapped part capability, an operation the alias's contract lacks, and an output that does not conform to the operation's output type (checked against the contract's catalog). All eight examples' sample documents currently have no problems.

## Steering providers: controlProviders

`controlProviders(linked, providers, { online?, without? })` wraps a provider list (from `providersFor` or anywhere) and returns `{ providers, without, deliver, answer }`. A capability is named by its alias, which addresses every connection made under it, or by a part's dotted key (`savings.bank`), which addresses that part's only.

- **Left unbound.** Connecting a capability named in `without` fails (`the host was started without it`), so the runtime reports it `missing`, `capabilities.<alias>.available` is `false`, and a required one fails the load. A name the definition does not declare is refused when the wrapper is made.
- **Offline.** While `online()` returns false, every operation that reaches a network or a service fails with `OFFLINE_MESSAGE` before the provider is asked, and that capability's events are not passed on. `reachesNetwork(contract, operation)` decides: the core `http`, `records` and `directory` contracts, `notify.sendTo`, and every contract outside the core catalog (an outside service, whether a scripted provider or a real one answers it). `files`, `media`, `location`, `clipboard`, `share`, `scheduler` and `notify.send` act on the device and keep working.
- **Delivering an event.** `deliver(key, event, payload)` calls the listeners the runtime subscribed under that key with a copy of the payload, as the provider would, and returns how many heard it. The runtime then checks the payload and the grant as for any event. An event the contract lacks, or a payload that is not JSON data, throws `TypeError`.
- **Replacing an answer.** `answer(key, operation, { value } | { error } | undefined)` answers the operation with a copy of the value, or fails it with the message, from then on; `undefined` gives the provider its own answers back. A dotted key's answer comes before its alias's. An operation the contract lacks, or an answer of another shape, throws `TypeError`.

## providersFor

`providersFor(linked, options)` returns `{ providers, scripted, reference, files, records, isHostReference }`:

- a scripted provider for each contract whose aliases the sample document or a scripted handler covers,
- the reference provider for each other capability of a core contract,
- nothing for a contract this package does not implement that the sample does not cover; the runtime reports it as missing.

When a core contract is used by covered and uncovered aliases alike, one provider serves it and sends each connection to the scripted or the reference implementation by alias, and by part path when the host gives one (so a dotted key covers only that part). Coverage is decided when `providersFor` runs; a handler added later with `scripted.handle` answers only aliases that were already covered. Options carry the clock, the id source, the sample, scripted options, the shared `FileStore` and `RecordStore`, and each reference provider's options and host callbacks.

## Decisions where the contracts are silent

- Who `send` notifies and who `me` is, when the caller is an agent or an app (above).
- A scheduled time that has passed is due at once; wake-ups belong to the instance and survive its sessions; the event's `at` is the time `wakeAt` returned.
- HTTP redirects are returned, never followed; forbidden headers are refused rather than dropped; `set-cookie` is removed from responses; an empty body is `null`; a body declared as JSON that does not parse is text; non-JSON bodies are decoded as UTF-8 text.
- Approximate location is a fixed 0.02 degree grid with at least 2000 m accuracy.
- Records: field names are top-level only; missing reads as null; exact equality; ordering only within numbers or within texts; case-sensitive `contains`; the sort order across kinds; keyset paging.
- `files.read` with `as: "records"` reads CSV and tab-separated files only, with every value as text. Saved records are CSV with a formula guard.
- `share.send` accepts only web addresses.
- A scripted file reference describes the content actually stored, so a placeholder for a sample `image/jpeg` reports `image/svg+xml`; an app that checks for the sample's exact media type sees the difference.
- A sample document's dotted key (`savings.bank`) is honoured only when the host passes the part path to `connect`.

## Known limits

- **Name resolution.** The HTTP provider refuses private and special addresses written in the origin, but a public name that resolves to a private address (DNS rebinding, internal split-horizon names) is not detected: the provider does not resolve names. A host that needs that protection must enforce it in its network layer or its `fetch`.
- The redirect and opaque-response behaviour depends on the platform's `fetch`. In browsers, cross-origin requests are subject to CORS, and response headers not exposed by the service are invisible.
- Scrubbing an echoed credential is best effort: a service that transforms the credential (for example decodes a basic credential) can still send it back in another form.
- `isHostReference` in the runtime's `HostConfig` is not told which app is asking, so the egress check accepts any `uri` the store issued; only `store.resolve(uri, app)` enforces ownership for display.
- Files, records, wake-ups, the outbox and the clipboard live in memory. Records can be saved with `saveRecords`, and files kept through `onChange`, `exportFile` and `restore`; nothing else persists.
- Spreadsheet formats other than CSV and tab-separated text are not read.
- The location grid coarsens latitude and longitude by the same angle, so cells are narrower east to west near the poles.

## Tests

From this folder: `node --test` and `../../node_modules/.bin/tsc --noEmit -p .`. Every test runs on a `ManualClock` and a counter id source, with an injected `fetch` and no network. `test/examples.test.ts` loads all eight examples on a `Host` with `providersFor` and their own `sample-data.json`, opens their surfaces and reports sourced entries that end in error; `test/host.test.ts` runs the reference HTTP and records providers behind the runtime's gate; `test/control.test.ts` covers steering providers.
