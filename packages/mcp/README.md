# @openappdefinition/mcp

The agent surface of a loaded OAD app (core.md section 12.1) over the Model Context Protocol. One adapter serves one app instance to one agent: the app's actions become MCP tools, its state entries become MCP resources, and every call goes through the runtime's checked `invoke` and `read` under the access a person delegated to that agent.

The party on the other side of the protocol is treated as hostile. The adapter lists only what the agent may use at that moment, refuses everything else in one indistinguishable way, bounds everything it reads from the agent and everything it keeps, and forwards no state that did not come back from `app.read`.

## Wiring it to a host

```ts
import { Host } from '@openappdefinition/runtime';
import { createAgentServer } from '@openappdefinition/mcp';
import { serveStdio } from '@openappdefinition/mcp/node';

const host = new Host({ registry, providers, approver });
const loaded = await host.load(definition, { principal: alice });
if (!loaded.ok) throw new Error(loaded.error.message);
const app = loaded.app;
await app.open('agent');

// The host authenticates the agent; the adapter trusts this principal and nothing the agent says.
const agent = { id: 'assistant-7', kind: 'agent', name: 'Assistant', roles: [], onBehalfOf: alice };
host.grants.grantAccess(app.ref, agent, { actions: ['setGoal', 'addCashDeposit'], resources: ['goal', 'saved'] }, alice);

const served = createAgentServer({ host, app, principal: agent, confirmation: { mode: 'ask', ask: askAlice } });
await serveStdio(served);                     // or: await served.server.connect(anyTransport)
// After issuing or revoking access: served.refresh(). When done: await served.close().
```

`createAgentServer` returns `{ server, refresh(), close() }`. `server` is the SDK's `Server`, so any transport can be attached. Create one adapter per connection. `@openappdefinition/mcp/node` exports `serveStdio(served, { stdin?, stdout?, maxMessageBytes? })`, which uses the SDK's standard input and output transport with a bounded read buffer (1 MiB by default; a longer line closes the connection).

The adapter takes two narrow interfaces rather than the runtime's types. `AgentApp` has exactly `ref`, `linked`, `report`, `invoke`, `read`, `subscribe` and `onEvent`; `AgentHost` has the grant store's `effectiveAccess` and `list`, the audit log's `query`, `get` and `append`, and the clock. A runtime `App` and `Host` satisfy them. The type checker therefore rejects any use of `snapshot`, `evaluate`, `test`, `dispatch`, `write`, `egress` or `parts`, and the tests run whole sessions through an app wrapped in a proxy that throws on any other member.

## Mapping

| OAD | MCP |
| --- | --- |
| Definition `id` and `version` | `serverInfo` name and version |
| `meta.name`, `meta.description` and the agent surface's `instructions` | `instructions` in the initialize result |
| An action of the agent surface the agent has access to | A tool, with the manifest's input JSON Schema |
| An action's `output`, when it is always an object | `outputSchema` and `structuredContent` (otherwise the output is JSON text) |
| An action with `confirm` | A tool whose description says a person must confirm each call |
| An action that fails | A tool result with `isError: true` and the text `{"code", "message"}` |
| A state entry of the agent surface the agent may read | A resource at `oad://<app id>/<instance>/state/<name>` (each component percent-encoded), JSON text |
| The agent manifest with the grants the app holds | `oad://<app id>/<instance>/manifest` |
| The plain-language explanation (full access only) | `oad://<app id>/<instance>/explanation` (markdown) |
| The resolution report (in full for full access, otherwise kind, name and status per item) | `oad://<app id>/<instance>/report` |
| App events listed in the agent surface | `oad://<app id>/<instance>/events`, a bounded list of recent events |
| The audit records the agent may read (its own invocations in full, the rest as outlines) | `oad://<app id>/<instance>/audit` |
| A committed change to a readable entry | `notifications/resources/updated` for its URI, to subscribers, with no value |
| An event the surface lists | `notifications/resources/updated` for the events resource, to subscribers |
| A change in what the agent may use | `notifications/tools/list_changed` and `notifications/resources/list_changed` |
| A file the agent hands over (with the `files` option, while it may call a tool that takes a file) | The tool `host_add_file` |

The server declares `tools` and `resources` (with `subscribe` and `listChanged`) only. There are no prompts, no sampling, no completion and no logging; `resources/templates/list` answers with an empty list.

## Guarantees

- **One way in.** A tool call goes to `app.invoke(name, arguments, { principal, surface: 'agent', confirm })` and nowhere else; a resource read of a state entry goes to `app.read(name, { principal })`. The runtime checks access, `allow`, `confirm` and the agent surface again on every call.
- **Listing follows access.** Every `tools/list` and `resources/list` is computed afresh from `GrantStore.effectiveAccess`, intersected with the agent manifest. Expiry and revocation show on the next request with no signal from the host.
- **Indistinguishable refusals.** An unknown name, an internal action, an action excluded from the surface, a part's exported action and an action the agent has no access to all get the same tool error, decided before anything reaches the app, so there is no difference in content or timing. Tool names are looked up in a `Map`, so `__proto__`, `constructor` and `toString` are just names.
- **Strict URIs.** A resource URI is accepted only if it is, character for character, one of the URIs this agent may read at that moment. Other apps, other instances, sensitive or excluded entries, part state, traversal, percent-encoded or double-encoded spellings, case changes, queries, fragments and trailing slashes all get the same `-32002` error, for reads and subscriptions alike.
- **Nothing borrowed.** The principal is copied and frozen when the adapter is created. `onBehalfOf` lends nothing: the agent's own grants decide, with the chain checks of the grant store.
- **No access, nothing learned.** An agent that holds no access when the adapter is created gets a generic server name and an instructions line saying so. While it holds none, both lists are empty, every call is refused, and no notification or event reaches it.
- **Descriptions follow access too.** The explanation and the full resolution report go only to an agent with full access; audit records other than the agent's own invocations are outlines without values.
- **Notifications carry no values** and are sent only for entries the agent may read at the moment of sending. A subscription to an entry the agent can no longer read is dropped, so access given again later does not revive it.
- **Error messages come from the audit log.** For a failed call the adapter returns the message the runtime recorded for it, which the runtime has replaced with a fixed message when the work read a sensitive value. Any other exception inside a handler becomes a fixed internal error.
- **Bounded.** Arguments are copied into fresh plain JSON within a size, depth and node budget before use. Names, URIs, cursors, results, the events list, the audit view, concurrent calls and the adapter's own refusal records are all capped (see `AgentServerLimits` and `DEFAULT_LIMITS`).

## Files

An agent may pass in a tool's input only a file reference the host gave it (core.md section 5). The adapter takes part through the `files` option, `{ given(ref), add?(file), maxBytes? }`:

- **What the agent receives.** Every object with a string `uri` (and its `id`, when it has one) found in a tool's output or in a state resource the agent read, at any depth, is passed to `given`. The host decides whether it is a reference of its own and remembers it for that agent; the runtime's `HostConfig.fileRefs` then accepts it back in that agent's input. The adapter never decides this itself.
- **What the agent hands over.** With `add`, while the agent may call some tool whose input takes a core `FileRef`, the adapter lists the tool `host_add_file`: `{ name, mediaType, data }`, the content in strict base64, up to `maxBytes` (default 512 KiB). The file is decoded and passed to `add`, which keeps it and returns the reference it issued; the adapter passes that to `given` too and returns it to the agent. A refusal, whether the adapter's (not base64, too large, other fields) or the host's (the message of the `Error` that `add` threw), is an `action.invalidInput` tool error recorded like the adapter's other refusals. The name has an underscore, which no action name can have, so it never hides an action. Without `add`, or for an agent that may call no tool taking a file, the name is refused exactly like any unknown tool.

## Confirmation policies

An agent never confirms for itself. The `confirmation` option is one of:

- `'refuse'` (the default): no confirmation callback is given to the runtime, so an action that needs confirmation fails with `action.forbidden` and a message saying it needs confirmation from a person.
- `{ mode: 'ask', ask, timeoutMs? }`: the host's `ask(request, { signal })` puts the question to a person and resolves `true` to allow. `request` holds the agent, the tool and the arguments the agent passed, and the action that needs confirmation with its description and validated input (which may be a nested action's input computed from state, so the callback must show it only to a person).
- `'elicit'` or `{ mode: 'elicit', timeoutMs? }`: the person at the MCP client is asked through a form elicitation request, when the client declared that capability; otherwise calls are refused without asking. The message names the agent, the app, the action and its description, and shows only the arguments the agent itself sent.

Under every policy, anything but an explicit yes is a refusal: `false`, a thrown error, a declined, cancelled or malformed elicitation answer, a cancelled tool call, or no answer within `timeoutMs` (default 120 s, measured on the host's clock). The callback's `signal` is aborted when the answer is no longer wanted.

## Decisions where the specification is silent

- **Who may see what without access.** Holding "some valid access" means `effectiveAccess` returns at least one action or resource. Without it the agent sees no tools, no resources (not even the fixed ones) and no events. The server name and instructions are fixed when the adapter is created: an agent that holds no access at that moment gets a generic name and a line saying it holds no access, and keeps them for that connection even if access is given later (the manifest resource then carries the instructions).
- **The manifest resource lists only what this agent may use**: its tools and resources are filtered exactly as `tools/list` and `resources/list` are; events, grant requests and held grants are not filtered. Held grants carry the request, part, kind, capability, contract, origin, scopes, code module, conditions, rate, issue time and expiry, but not grant ids or issuers.
- **Full access** means `effectiveAccess` returns `'*'` for both actions and resources: the agent may use every action and read every entry its grants could name.
- **The explanation is for full access only.** It describes the whole definition, including internal actions, actions and entries the surface leaves out, and the steps of every action, so for any other agent the resource does not exist: it is not listed, and reading or subscribing to it is refused exactly like an unknown URI. Such an agent learns the app from the filtered manifest. The explanation never shows a value of a sensitive entry (an initial value, a literal written into one, or a default that may be stored in one); `@openappdefinition/inspect` withholds those.
- **The resolution report** is returned as the runtime produced it to an agent with full access. Any other agent with access gets `{ ok, items }` with only `kind`, `name` and `status` per item: the notes, pointers and details name providers, grants and the definition's structure.
- **Audit: which records.** An agent with full access sees every record of the instance. Any other agent sees the records whose acting principal is exactly itself (same id, kind and `onBehalfOf` chain) and every record those caused, directly or through tombstones. The resource returns the newest `maxAuditRecords` visible records that fit in `maxResultBytes`, with `omitted` saying how many were left out.
- **Audit: how much of each.** Only the agent's own invocations are returned in full, as the log holds them: an action record it started from outside (no cause), the result record of such an invocation, and the refusals of its calls. It supplied that input and already received that output. Records of actions those run, of capability calls and of code runs also name the agent, but their inputs and outputs are computed by the app, so they are outlined like every other record. An outline (`outline: true`) has `id`, `at`, `kind`, `principal`, `surface`, `cause`, `outcome`, the error `code` without its message, and from `data` only names: the action, rule, flow, stages and transition event, the capability alias, operation, capability event and sourced entry, the code module, the phase and rule trigger, the part path, for grant refusals the check and what it was about, and for state records the names of the entries that changed and of the events raised. The fields are an allowlist per record kind, each checked for shape, so a field the runtime adds later is withheld until it is listed in `src/audit.ts`.
- **Events carry no payload.** The events resource keeps `{ seq, name, at }` for each event the surface lists, while the agent holds some access; payloads are dropped because they may hold state the agent cannot read. `action:<name>` events are never delivered to listeners by the runtime, so listing them in the surface has no effect here.
- **Refusals made by the adapter are recorded** as `action` records with code `action.forbidden` (or `action.invalidInput` for arguments beyond the limits), with the same message the agent received and without the arguments. After `maxRefusalRecords` such records on one connection, one more record says that further refusals are not recorded, so an agent cannot flood the log through refusals.
- **Output schemas** are declared only when the action's output type is an object (directly or through a `$ref` to an object type) and its last top-level step is `return`, so every successful call returns a value the runtime checked against that type. MCP clients reject a tool that declares an output schema and returns no structured content.
- **An output larger than `maxResultBytes`** is reported as a tool error whose message says the action completed and its changes are kept.
- **Tool descriptions** add the action's `allow` guard in words and, for `confirm` actions, whether this connection can obtain a confirmation.
- **Busy connections.** More than `maxConcurrentCalls` calls in progress at once (default 4) are refused with `action.failed` before the name is looked at.

## Known limits

- The `elicit` policy trusts the MCP client to put the question to a person. A client controlled by the agent can answer for itself, so use it only with a client the host trusts; for untrusted agents use `refuse` or a host callback.
- The runtime asks for confirmation inside the instance's queue, so while an answer is pending no other work on that instance runs. An agent with access to a `confirm` action can hold the queue for up to `timeoutMs` per call; keep the timeout short where that matters.
- An agent's own invocation records are returned as the log holds them, so its own action's output appears redacted there when the action read a sensitive value, even though the call returned it.
- Outlines name what happened, including the names of entries that changed and of events raised, among them entries and events the agent surface leaves out.
- A tool's output is what the action returns, and a failure's message is what the action says when it read no sensitive value. Both are part of the action's definition, and both can carry values of entries the agent cannot read as resources.
- `refresh()` or any app signal is needed for list-changed notifications after grants change; the next request always reflects the change regardless.
- Rates on access grants are not consulted when listing: a tool whose grant has used up its rate window stays listed, and a call is refused with `grant.rateLimited`.
- A state value or fixed resource whose text is larger than `maxResultBytes` cannot be read through the adapter; the read fails with an internal error that says so.
- Only the root app is served. Parts are reached only through actions of the root.
- Flooding with valid calls is bounded only by `maxConcurrentCalls` and by the audit log's own bound; rate limiting connections is the host's job.

## Tests

From this folder: `node --test` and `../../node_modules/.bin/tsc --noEmit -p .`. Tests connect an SDK client over the SDK's in-memory linked transport pair and run on a manual clock. They cover listing and calling tools, reading every resource, subscriptions, events, paging, the four examples with agent surfaces (`expense-agent`, `trip-savings`, `purchase-approval`, `support-dashboard`) loaded with scripted providers from their sample data, a hostile agent (hidden and look-alike names, prototype names, oversized and nested arguments, `__proto__` keys, foreign and malformed URIs, no access, revocation and expiry mid-session, borrowed access), every confirmation policy, audit visibility and outlines with two agents on one instance (including a rule and a tool that send state the narrow agent cannot read through a capability), the explanation and report for full and narrow access, a whole narrow session that never carries an initial value of a sensitive entry, the standard input and output helper, file references the agent receives and files it hands over, and whole sessions through a proxy that fails on any app member an agent adapter must not use.
