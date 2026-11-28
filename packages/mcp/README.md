# @openappdefinition/mcp

Part of the reference implementation of [Open App Definition](../../README.md) 0.2, a draft that may change before 1.0. The package is not published to a package registry yet: it runs from a clone of this repository with Node 24.3 or later.

The agent surface of an OAD app (core.md section 12.1) over the Model Context Protocol. One adapter serves one agent's session on an app instance: the actions the agent surface exposes become MCP tools, its state entries become MCP resources, and every call goes through the session's own `invoke` and `read`, which act and read as the agent and check its access every time.

The party on the other side of the protocol is treated as hostile. The adapter lists only what the agent may use at that moment, refuses everything else in one indistinguishable way, bounds everything it reads from the agent and everything it keeps, and forwards no state that did not come back from the session's `read` or `invoke`.

## Wiring it to a host

```ts
import { Host } from '@openappdefinition/runtime';
import { createAgentServer } from '@openappdefinition/mcp';
import { serveStdio } from '@openappdefinition/mcp/node';

const host = new Host({ registry, providers, approver, confirm: askThePerson });
const mine = await host.load(definition, { principal: alice, instance: 'home' });
if (!mine.ok) throw new Error(mine.error.message);

// Alice gives her agent part of her access. The host authenticates the agent; nothing the agent says changes who it is.
const agent = { id: 'assistant-7', kind: 'agent', name: 'Assistant', roles: [], onBehalfOf: alice };
mine.app.delegate(agent, { actions: ['setGoal', 'addCashDeposit'], resources: ['goal', 'saved'] });

// The agent's own session on the instance, and an adapter for it.
const loaded = await host.load(definition, { principal: agent, instance: 'home' });
if (!loaded.ok) throw new Error(loaded.error.message);
const served = createAgentServer({
  host,
  app: loaded.app,
  confirmation: 'ask',
  onEnd: () => void loaded.app.dispose(),
});
await serveStdio(served);                     // or: await served.server.connect(anyTransport)
```

`createAgentServer({ host, app, confirmation?, limits?, files?, onEnd? })` returns `{ server, refresh(), confirm(prompt, signal?), ended, close() }`. `server` is the SDK's `Server`, so any transport can be attached. The package also exports `MAX_PENDING_QUESTIONS`, the most confirmation questions one connection puts to the person at once. Create one adapter per agent session and connection. `@openappdefinition/mcp/node` exports `serveStdio(served, { stdin?, stdout?, maxMessageBytes? })`, which uses the SDK's standard input and output transport with a bounded read buffer (1 MiB by default; a longer line closes the connection).

- **`app`** is the agent's own session handle (the root handle `Host.load` returned for the agent principal). The adapter takes the agent from `app.session.principal`, copies and freezes it, and refuses a session whose principal is not an agent with a `TypeError`. It never holds a person's handle.
- **`onEnd(reason)`** is called once when the adapter stops serving: `'ended'` when the session ended, `'closed'` when the connection or the adapter was closed. The host then disposes of the session if it has not ended already, and closes the connection when it wants to.
- **`refresh()`** tells the adapter that grants may have changed, so that it sends list-changed notifications without waiting for the next request. **`ended`** says whether the adapter has stopped serving. **`close()`** stops listening to the session and closes the server; it does not dispose of the session.

The adapter takes two narrow interfaces rather than the runtime's types. `AgentApp` has exactly `ref`, `linked`, `report`, `session`, `ended`, `fullAccess`, `invoke`, `read`, `audit`, `currentReport`, `onEnd`, `subscribe` and `onEvent`; `AgentHost` has the grant store's `effectiveAccess` and `list`, the audit log's `append` (for the adapter's own refusals only), and the clock. A runtime `App` and `Host` satisfy them. The type checker therefore rejects any use of `snapshot`, `evaluate`, `test`, `dispatch`, `write`, `egress`, `parts`, `delegate`, `dispose` or any other member, and the tests run whole sessions through a session handle wrapped in a proxy that throws on any other member.

## When the session ends

The runtime ends an agent's session at the moment its access is taken away or runs out, or its person is dismissed, and also when the host disposes of it or an update replaces the definition; every method of the session then refuses, and the session says so (`App.ended`, and the listener the adapter registers with `App.onEnd`). The adapter stops at once, without waiting for a request: from then on it lists nothing, refuses every call and read exactly as it refuses a name that does not exist, sends no notification, sends list-changed notifications once, stops listening to the session, ends any confirmation question it is waiting on, and calls `onEnd('ended')`. It never serves that session again, even if access is given again before the agent's next request: access given again means a new session and a new adapter, which the host builds. A call in progress when the session ends gets the same refusal as any other name the agent may not use.

## Mapping

| OAD | MCP |
| --- | --- |
| Definition `id` and `version` | `serverInfo` name and version |
| `meta.name`, `meta.description` and the agent surface's `instructions` | `instructions` in the initialize result |
| An action of the agent surface the agent has access to | A tool with the action's name, and the manifest's input JSON Schema |
| A part's exported action the surface names as `part.action` (or `outer.inner.action`) | A tool named with each dot replaced by a hyphen: `part-action`, `outer-inner-action` |
| An action's `output`, when it is always an object | `outputSchema` and `structuredContent` (otherwise the output is JSON text) |
| An action with `confirm` | A tool whose description says the agent's person is asked to confirm each call, or, under the `refuse` policy, that calls fail |
| An action that fails | A tool result with `isError: true` and the text `{"code", "message"}` |
| An action's `done` message, after a call that succeeded | A second text in the tool result, after the output's, `{"done": {"message"}}`, with `"by": "host"` when the host's words replace the app's; `structuredContent` is the output alone |
| A state entry of the agent surface the agent may read, a part's as `part.name` | A resource at `oad://<app id>/<instance>/state/<name>` (each component percent-encoded), JSON text |
| The agent manifest with the grants the app holds | `oad://<app id>/<instance>/manifest` |
| The plain-language explanation (full access only) | `oad://<app id>/<instance>/explanation` (markdown) |
| The resolution report as it stands now, as `App.currentReport()` gives it (in full for full access, otherwise kind, name and status per item) | `oad://<app id>/<instance>/report` |
| App events the surface lists, a part's as `part.name` | `oad://<app id>/<instance>/events`, a bounded list of recent events, each a name and a time |
| The audit records the agent may read, as `App.audit` gives them (its own invocations in full, the rest as outlines) | `oad://<app id>/<instance>/audit` |
| A committed change to a readable entry, as the agent sees it | `notifications/resources/updated` for its URI, to subscribers, with no value |
| An event the surface lists | `notifications/resources/updated` for the events resource, to subscribers |
| A change in what the agent may use, or the end of the session | `notifications/tools/list_changed` and `notifications/resources/list_changed` |
| A file the agent hands over (with the `files` option, while it may call a tool that takes a file) | The tool `host_add_file` |
| What changed since the agent last asked (while it may use the agent surface) | The tool `host_changes` (see below) |

**Tool names.** Many MCP clients accept only ASCII letters, digits, underscores and hyphens in a tool name, and refuse a dot. Names in a definition are letters and digits only, so replacing each dot of a part's name with a hyphen is reversible (`toolNameOf` and `actionNameOf` are exported), never makes the name of another action, and never makes the adapter's own `host_add_file`, whose underscore no name in a definition can have. The manifest resource lists the names as the definition gives them. Resource URIs carry the name with its dot, percent-encoded like every other component.

The server declares `tools` and `resources` (with `subscribe` and `listChanged`) only. There are no prompts, no sampling, no completion and no logging; `resources/templates/list` answers with an empty list.

## Guarantees

- **One way in.** A tool call goes to the session's `invoke(action, arguments, { surface: 'agent' })` and nowhere else; a resource read of a state entry goes to the session's `read(name)`. The runtime checks the agent surface, access, `allow`, `require` and `confirm` again on every call, as the agent.
- **Listing follows access.** Every `tools/list` and `resources/list` is computed afresh from `GrantStore.effectiveAccess`, intersected with the agent manifest. A part's name is covered when the agent's access names it or covers every action (or resource), as the runtime decides. A narrower access shows on the next request with no signal from the host; the end of the session, the runtime says at once.
- **Indistinguishable refusals.** An unknown name, an internal action, an action excluded from the surface, a part's action the surface does not name, an action the agent has no access to, a dotted or other spelling of a tool name, and any name once the session has ended all get the runtime's own refusal, `{"code": "action.forbidden", "message": "this action is not available"}`, decided before anything reaches the session, so there is no difference in content or timing. Tool names are looked up in a `Map`, so `__proto__`, `constructor` and `toString` are just names.
- **Strict URIs.** A resource URI is accepted only if it is, character for character, one of the URIs this agent may read at that moment. Other apps, other instances, sensitive or excluded entries (a derived entry that reads a sensitive one included), part state the surface does not name, traversal, percent-encoded or double-encoded spellings, case changes, queries, fragments and trailing slashes all get the same `-32002` error, for reads and subscriptions alike.
- **Nothing borrowed.** The agent is the session's principal. `onBehalfOf` lends nothing: the agent's own access decides, with the chain checks of the grant store.
- **Nothing of other people's values.** On an instance several people share, an agent learns nothing of another person's `user`, `device` or `session` values, sourced values or personal grants, through any tool result, resource, notification, event, audit record or error message. A derived entry that reads `user` is read for the agent. The manifest's held grants are the instance's and the agent's own person's personal grants only.
- **Other people's invocations in outline only, and only with full access.** The runtime decides which records an agent reads and how much of each (`App.audit`, core.md section 15). An agent without full access reads, in the audit resource, nothing of another person's invocations. An agent with full access reads every record of the instance, so it sees that an action was invoked, when, and how it ended, but only in outline: not who acted, no input, no output, no message (see "Audit: what is passed on" below).
- **No session, nothing learned.** An agent whose session has ended gets a generic server name and an instructions line saying it holds no access, if the session ended before the adapter was made; either way both lists are empty, every call and read is refused, and no notification or event reaches it.
- **Descriptions follow access too.** Full access means access to every action (core.md section 6.1), never a list, even one that names each action the definition has today, since a list does not cover an action a later version adds. The explanation goes only to an agent that holds full access as the runtime says it at the moment of the request (`App.fullAccess`: access to every action, or a delegation of all of such an access, for example all of a member's default access; `false` once the session ended), since it describes the whole definition; for any other agent it is not listed, and reading or subscribing to it is refused exactly like an unknown URI. `App.fullAccess` decides nothing else: what the agent may call and read is taken from the grant store, as "Listing follows access" says. It never shows a value written in the definition for a sensitive entry; `@openappdefinition/inspect` withholds those. The resolution report is the one `App.currentReport()` gives the agent's session: in full for an agent with full access, and for any other as `{ ok, items }` with only `kind`, `name` and `status` per item.
- **Notifications carry no values** and are sent only for entries the agent may read at the moment of sending, and only when the agent's own view of them changed. A subscription to an entry the agent can no longer read is dropped, so access given again later does not revive it.
- **Events carry a name and a time.** The events resource keeps `{ seq, name, at }` for each event the surface lists, of work done for the agent's own person; the runtime gives an agent's session no payload, and the adapter keeps none.
- **Error messages are the runtime's.** For a failed call the adapter returns the code and message the runtime gave (a `require` entry's message is how an agent learns why it cannot act), cut to `maxMessageLength`; the runtime replaces a message computed from a sensitive value the agent cannot read with its own words. Any other exception inside a handler becomes a fixed internal error.
- **Bounded.** Arguments are copied into fresh plain JSON within a size, depth and node budget before use. Names, URIs, cursors, results, the events list, the audit resource, concurrent calls and the adapter's own refusal records are all capped (see `AgentServerLimits` and `DEFAULT_LIMITS`).

## What changed

For a chat product that calls tools and does not listen for notifications, the adapter lists the tool `host_changes` beside the app's own tools whenever the agent holds access and the app has an agent surface. It takes `{ since? }`, the marker its last answer gave (none on the first call, which answers from the start of the connection, or with the reset below when some of that is no longer kept), and answers, as JSON text and as `structuredContent`:

`{ marker, changed: [{ entry, at }], changedMore, events: [{ event, count, last }], eventsMore, failed: [{ tool, code, count, last }], failedMore, failedUnnamed }`

- **Names, counts, codes and times, never a value.** `changed` names the state entries that changed since the marker, `events` the events with how many of each, `failed` the agent's own calls that failed, by tool and code; `failedUnnamed` counts failed calls of a tool the connection does not offer, whose name is not given. A name is given only when it fits its pattern in the schema (`$defs/exposedName` for an entry, the agent event pattern of `surfaces.agent.events.include` for an event, names joined by hyphens for a tool), a code only when it is one of the runtime's `ERROR_CODES` (`null` for a code of the app's own, from a `fail` step), and a time only when it is a UTC date and time (`null` otherwise). Values are read through the resources and tools the agent already has.
- **The same access as reading.** An entry is kept only when the adapter's view of what the agent may read names it at the moment it changes (the view that decides `resources/list` and every read), and given only when that view names it at the moment of the answer; events only while the agent holds access, of the events the surface lists. Sensitive and excluded entries are never in that view, so they are never named.
- **The marker.** `c1.<tag>.<n>`: a random tag of the connection and a number in its sequence, at most 64 characters. A marker of another connection, one ahead of the sequence, one older than what is kept, or anything not of that shape is answered with `{ marker, reset: true, note }`, a fixed note that says to read again from the start, and a new marker. A first call without a marker, after more has happened on the connection than is kept, gets the same shape with a second fixed note: what changed since the start cannot be told in full, so read from the start and ask again with the marker given. The adapter keeps the names of the entries that changed (at most 10000), the last `maxEvents` events and the last 100 failed calls, so no marker makes it do more work than that, and every connection keeps only its own.
- **Bounded lists.** Each list holds at most 50 items, the newest, and `changedMore`, `eventsMore` and `failedMore` count the rest.
- **Its name.** `host_changes` has an underscore, which no tool made from an action's name can have.

## Files

An agent may pass in a tool's input only a file reference the host issued to that agent for this instance (core.md section 5). The adapter takes part through the `files` option, `{ given(ref, holder), add?(file, holder), maxBytes? }`, where `holder` is `{ app, agent }`: the instance and the agent the reference is for.

- **What the agent receives.** Every object with a string `uri` (and its `id`, when it has one) found in a tool's output or in a state resource the agent read, at any depth, is passed to `given` with its holder. The host decides whether it is a reference of its own and remembers it for that agent on that instance; the runtime's `HostConfig.fileRefs.accepts(ref, principal, app)`, which is passed the instance the call is made on, then accepts it back in that agent's input on that instance and refuses it on any other. The adapter never decides this itself.
- **What the agent hands over.** With `add`, while the agent may call some tool whose input takes a core `FileRef`, the adapter lists the tool `host_add_file`: `{ name, mediaType, data }`, the content in strict base64, up to `maxBytes` (default 512 KiB). The file is decoded and passed to `add` with its holder, which keeps it and returns the reference it issued; the adapter passes that to `given` too and returns it to the agent. Before `add` is reached, the adapter refuses a name that is empty, longer than 255 characters, holds a `/`, a `\`, a NUL or any other control character, or is `.` or `..`; a media type that is not `type/subtype` in the token characters of a media type, with no parameters and at most 127 characters each side; content that is not strict base64, empty, or larger than `maxBytes`; and any other field. A refusal, whether the adapter's or the host's (the message of the `Error` that `add` threw), is an `action.invalidInput` tool error recorded like the adapter's other refusals. When `add` returns something that is not a well-formed reference (an id, a name, a media type and a URI, each non-empty text, and at most a size), the agent gets `action.failed` with no reference, and the same is recorded. Without `add`, or for an agent that may call no tool taking a file, the name is refused exactly like any unknown tool.

## Confirmation policies

An agent never confirms for itself: the runtime asks the agent's person, through a handler registered with `App.onConfirm` on a session of that person (an active one first), then through `HostConfig.confirm`, and declines when there is nobody to ask. An invocation whose `allow` and `require` hold is asked before its work is queued, so a pending answer holds up no other work on the instance. The `confirmation` option says what this connection does with a tool that needs confirmation:

- `'refuse'` (the default): the adapter refuses the call before it reaches the session, with `action.declined` and a message saying the action needs a person's confirmation and this connection does not ask for it. The agent cannot put questions to its person at all.
- `'ask'`: the call goes to the session, and the runtime asks the agent's person through the channels the host set up.
- `'elicit'` or `{ mode: 'elicit', timeoutMs? }`: as `ask`, and the adapter's `confirm(prompt, signal?)` asks the person at the MCP client through a form elicitation, for the host to use as one of those channels: `personApp.onConfirm((prompt) => served.confirm(prompt))`, or from `HostConfig.confirm` with the request's `prompt` and `signal`.

`confirm` asks only about a tool call this adapter passed to the session and is still waiting on: the prompt's principal is this agent, and its action, part and input are those of the call (the input as the runtime checks it, with the default of each field the agent left out). A call is asked about by at most one question at a time, and at most `MAX_PENDING_QUESTIONS` (4) questions wait at once on one connection. Any other prompt is answered `false` at once and nothing is shown; so is every prompt under another policy, when the client did not declare form elicitation, and once the adapter has stopped serving.

The question is plain text, one statement per line, and every line starts with words the adapter writes:

```
An agent asks to run an action in an app.
Agent: “Helper”, with the id “agent-1”
App: “Payer”
Action: “pay”
The app describes the action in its own words: “Pays someone.”
Input field “payee”: “Bob”
Input field “memo”: “thanks”
The app's message, in its own words: “This pays Bob.”
Allow it?
```

Everything that comes from the definition, the agent or the app (the agent's name and id, the app's name, the action's name and description, each input field's name and value, the app's message) is set after a label in quotation marks it cannot close (a `“` or `”` inside becomes `"`), with invisible, direction and other format characters removed and control characters and line breaks turned into spaces, so it can never start a line or pass as the adapter's own words. A value that is not text is shown as compact JSON. Each piece is cut to 200 characters (the description and the message to 500), and a cut piece is followed by `(cut; the full value is N characters)`. An action without input shows `Input: none`; one with input shows every field. A message the runtime wrote in place of the app's shows as `The host's message`. When the whole question would be longer than 4000 characters even so, nobody is asked and the call is declined.

Anything but an explicit yes is a refusal: `false`, a thrown error, a declined, cancelled or malformed elicitation answer, an aborted `signal`, or no answer within `timeoutMs` (default 120 s, measured on the host's clock). The runtime's own limit, `HostConfig.confirmTimeoutMs`, applies as well.

**Cancelled calls.** When the client cancels a tool call, the call's place among the calls in progress is freed at once, and under `elicit` a question waiting for that call is withdrawn and counts as a no, so a later yes runs nothing; a prompt that arrives for it later is declined unasked.

## Decisions where the specification is silent

- **How the end of a session is known.** The runtime says it: the adapter registers a listener with `App.onEnd` and reads `App.ended` on every request, signal and `refresh()`; anything but `false` counts as ended. An agent whose session goes on but whose access lists nothing at the moment is served nothing until it does. The server name and instructions are fixed when the adapter is created; an adapter made for a session that had already ended gets the generic ones.
- **The manifest resource lists only what this agent may use**: its tools and resources are filtered exactly as `tools/list` and `resources/list` are; events and grant requests are not filtered. Held grants are the instance's capability and code grants and the personal grants of the agent's own person, with the request, part, kind, capability, contract, origin, scopes, code module, conditions, rate, issue time and expiry, but not grant ids, issuers or whose they are.
- **Audit: what is passed on.** The runtime gives the agent's session its records (`App.audit`), each in full or in outline, and the adapter adds nothing to them. It passes on no more than this: in full, only `action` records (the agent's own invocations, their results and its refused calls); any other record the runtime gives in full (the load of the agent's own session, for one) as the runtime's outline of it. Of an outline (`outline: true`) it passes on `id`, `at`, `app`, `kind`, `cause`, `outcome`, the error `code` without its message, and from `data` only the names listed per record kind in `src/audit.ts`: the action, rule, flow and its stages, the capability alias, operation, capability event and sourced entry, the code module, the phase, the part path, for lifecycle records the event, for updates the check, and for grant refusals the check and what it was about. A field the runtime gives that is not listed there is withheld until it is, and a record the log let go of is left out. The resource reads the runtime's pages in order with the runtime's own cursor and returns the newest `maxAuditRecords` records that fit in `maxResultBytes`, with `omitted` saying how many were left out.
- **Refusals made by the adapter are recorded** as `action` records with the code the agent received (`action.forbidden`, `action.invalidInput` for arguments beyond the limits, `action.declined` under the `refuse` policy), with the same message and without the arguments. After `maxRefusalRecords` such records on one connection, one more record says that further refusals are not recorded, so an agent cannot flood the log through refusals.
- **The `refuse` policy declines** a call of a tool that needs confirmation before its input is checked by the runtime: the tool is listed and says calls fail, so nothing about the app is told by the order.
- **Output schemas** are declared only when the action's output type is an object (directly or through a `$ref` to an object type) and its last top-level step is `return`, so every successful call returns a value the runtime checked against that type. MCP clients reject a tool that declares an output schema and returns no structured content.
- **An output larger than `maxResultBytes`** is reported as a tool error whose message says the action completed and its changes are kept.
- **Tool descriptions** add the action's `allow` guard in words and, for `confirm` actions, what this connection does with them.
- **Busy connections.** More than `maxConcurrentCalls` calls in progress at once (default 4) are refused with `action.failed` before the name is looked at. A call the client cancelled no longer counts among them, but while the session still works on it, it counts toward a second bound: calls in progress and cancelled calls not yet finished together may not reach twice `maxConcurrentCalls`.

## Known limits

- The `elicit` policy trusts the MCP client to put the question to a person. A client controlled by the agent can answer for itself, so use it only with a client the host trusts; for untrusted agents use `refuse`, or `ask` with a channel the host controls.
- An invocation whose `allow` or `require` did not hold when it was made is asked once its work has started, when they may hold. The work is suspended while the answer is waited for, for up to `HostConfig.confirmTimeoutMs`, and other work on the instance goes on meanwhile.
- An agent's own invocation records are returned as the log holds them, so an output computed from a sensitive value appears redacted there even though the call returned it.
- Outlines name what happened (an action, rule, flow, operation or code module, and the part), among them some the agent surface leaves out.
- A change of what the agent may use while the session goes on shows at the next request; notifications about it need a signal from the session or `refresh()`.
- When the host's `add` keeps a file and then returns something that is not a well-formed reference, the agent gets no reference, but the stored file stays; removing it is the host's to do.
- Under `ask`, the question is put through the host's own channels, which the adapter cannot withdraw: cancelling a tool call frees its place on the connection, but the call still runs if the person says yes there.
- Rates on access grants are not consulted when listing: a tool whose grant has used up its rate window stays listed, and a call is refused with `grant.rateLimited`.
- A state value or fixed resource whose text is larger than `maxResultBytes` cannot be read through the adapter; the read fails with an internal error that says so.
- Flooding with valid calls is bounded only by `maxConcurrentCalls`, the runtime's bounds on work waiting and the audit log's own bound; rate limiting connections is the host's job.

## Tests

From this folder: `npm test` and `npm run typecheck`. Tests connect an SDK client over the SDK's in-memory linked transport pair, to an agent's own session, and run on a manual clock. They cover listing and calling tools, reading every resource, subscriptions, events, paging, a part's exported action, entry and event under their tool and resource names, a derived entry read for the agent, the four examples with agent surfaces (`expense-agent`, `trip-savings`, `purchase-approval`, `support-dashboard`) loaded with scripted providers from their sample data, a hostile agent (hidden and look-alike names, prototype names, oversized and nested arguments, `__proto__` keys, foreign and malformed URIs, a derived entry that reads a sensitive one), sessions that end (access taken away, run out, run out and given again before the agent's next request, the person dismissed, the session disposed, access given again), every confirmation policy with the runtime's channels, the confirmation question (text from the agent and the app that tries to pass as the host's, values cut and inputs too large to show, prompts that match no call in flight, the bound on questions waiting, cancelled calls), audit visibility and outlines with two agents on one instance, what is passed on of the runtime's records, a log longer than one page of the runtime, two people each with a narrow agent and an agent with full access on one instance, an access that lists every action and is still not full access, limits on files handed over, the explanation and report for full and narrow access, a whole narrow session that never carries an initial value of a sensitive entry, the standard input and output helper, file references the agent receives and files it hands over, a reference refused on another instance and for another agent, and whole sessions through a proxy that fails on any member of the session an agent adapter must not use.
