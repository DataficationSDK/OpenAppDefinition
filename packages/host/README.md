# @openappdefinition/host

The reference host for Node. One process loads one app from files on disk, keeps its state, grants and audit log in a data directory, and serves that single running instance to a person in a browser and to an AI agent over the Model Context Protocol at the same time. The browser and the agent are both thin clients of this process, which is the one place where grants, confirmation and the audit log are enforced.

It assembles the other packages: the runtime (`Host`, `App`), providers chosen by `providersFor`, the view presenter and its session protocol, the web package's page pieces and painter, the MCP adapter, sealed snapshots from the grants package, the sandbox (run in a worker thread) and the inspect package's explanation.

## Entry points

### `runApp`: a person in a browser, and optionally an agent

```ts
import { runApp } from '@openappdefinition/host';

const running = await runApp({
  definition: 'examples/trip-savings/trip-savings.oad.json',
  agent: true,                       // also serve an agent over MCP on the same instance
  log: (line) => console.error(line),
});
console.log(running.url);            // open in a browser; the address carries the access token
console.log(running.agent);          // { url: 'http://127.0.0.1:<port>/mcp', token: '<bearer token>' }
const ready = await running.ready;   // { ok: true } once loaded and open, or { ok: false, error }
await running.close();               // stops the server, persists, resolves running.closed
```

`runApp` resolves as soon as the server is listening, so the caller can open the page right away: when the app asks for permissions it has not been given before, the person reviews them in that page. `ready` says when the app is open, or why it could not be. The server keeps running after a failure so the page can show why.

Options beyond the app source (below): `port` (default 0, any free port), `mode` (a design mode such as `dark`), `agent` (`true`, or `{ id, name, tools, resources }` to name the agent and narrow what it is given), `log`, `logUrl` (include the address with its token in the listening line; default false), `timeouts` (`approvalMs`, default 10 minutes; `confirmMs`, default 2 minutes) and `limits` (see "Bounds").

### `serveAgentStdio`: an agent alone

```ts
import { serveAgentStdio } from '@openappdefinition/host';

const served = await serveAgentStdio({ definition: 'app.oad.json', log: (line) => process.stderr.write(`${line}\n`) });
await served.closed;
```

There is no person at a screen. Grant requests are answered from what the data directory already holds, approved earlier with `runApp` or `approveInTerminal`. A required request with no stored grant, including one whose earlier grant was withdrawn because the definition changed, fails the start with a `HostError` (`host.approval`) that names it, says when it changed, and says to approve it first; an optional one leaves what needs it unavailable. `approveAll: true` approves every request as asked and logs a warning that this is for testing. Confirmation is refused by default; `confirm: 'elicit'` asks the person at the MCP client instead, which trusts that client to ask a person. Only protocol messages are written to `stdout` (or the `stdout` option): diagnostics go to `log`, and the code worker's own output streams are dropped.

### `approveInTerminal`: reviewing permissions without a browser

```ts
import { approveInTerminal } from '@openappdefinition/host';

const result = await approveInTerminal({ definition: 'app.oad.json' });
// { ok, granted: ['readSavings'], declined: ['notices'], missing: [] }
```

Each request is printed in plain language with the web package's wording helpers: what it gives access to (each scope's description and sensitivity from its catalog), the capability and the catalog it comes from, the app's reason quoted and labelled as the app's own words, the limits (the `where` condition in words, the rate, the duration), whether the app opens without it, the provider and its pricing, and which included part asked. The person answers each one. `yes`, `y` or `allow` allows a request; a request of high (or unknown) sensitivity, one whose provider may charge, or one that replaces a permission given before (printed as "This replaces a permission you gave before: what the app asks for has changed.") needs the word `allow` typed for it. Anything else is a no, and the end of input declines every request not yet decided. Text from the definition or a catalog has escape sequences removed whole and every other control character turned into a space, and characters that change direction or are invisible removed, so an app cannot move the cursor, recolour or clear the screen, or print a line that looks like a prompt. The result is kept in the data directory. Narrowing a request (fewer scopes, a shorter duration) is offered by the browser's permission sheet, not here.

### The app source

All three take an `AppSource`:

| Field | Default | Meaning |
| --- | --- | --- |
| `definition` | required | Path of the definition file. |
| `registry` | none | Extra directories searched, recursively, for catalogs, design systems and included definitions. |
| `sample` | `sample-data.json` beside the definition, when it exists | A sample document for scripted providers, or `false` for none. |
| `data` | `.oad` in the working directory | The data directory. |
| `person` | `{ id: 'local-user', name: 'You' }` | Who is using the app. |

The registry holds, in order (a later document replaces an earlier one with the same id and version): the core catalog directory, the files directly in the definition's folder, a `catalogs` folder beside the definition's folder when there is one, the `registry` directories, and the local files named by a relative `source` hint of a `uses.definitions` entry. Failures are `HostError`s whose `code` says what went wrong (`host.options`, `host.definition`, `host.registry`, `host.sample`, `host.data`, `host.load`, `host.approval`, `host.agent`, `host.build`, `host.listen`) and whose message says what to do. A definition that does not pass its checks lists its diagnostics in the message and in `error.diagnostics`.

### Building blocks

For other hosts: `loadSource` and `buildRegistry` (reading an app from disk), `openAppData`, `AppData` and `ObservedAuditLog` (the data directory), `FileStateStorage` (state that survives restarts, with the runtime's versioning), `assembleHost` and `loadInstance` (a runtime `Host` over all of it), `delegateToAgent` and `agentPrincipal`, `createNodeCodeRunner` and `nodeWorkerPort` (the code runner in a worker thread), `HostRequests` (questions to a person with ids, timeouts and validation), `validateDecisions`, `terminalText`, `pageCsp` and `writeFileAtomic`.

## The data directory

```
<data>/seal.key                   the sealing key, created on first use (owner only)
<data>/apps/<app id>/index.json   sealed: the instance id and the latest snapshot sequences
<data>/apps/<app id>/state.json   stored state with its versions
<data>/apps/<app id>/grants.json  sealed snapshot of the grant store
<data>/apps/<app id>/audit.json   sealed snapshot of the audit log
<data>/apps/<app id>/lock         the process using the instance, while it runs
```

- **One instance per app id.** Its id is created once and kept. Grants approved in one run are found again in the next, because the runtime reuses valid grants it holds for the instance, so a person is asked only for what is new. A request that was declined is asked again next time.
- **A changed definition is asked again.** A stored grant answers a request only while what would be asked is unchanged: the request's terms, the capability's contract, configuration, origin and provider, or a code module's text and limits. When any of these changes, the runtime withdraws the earlier grant and asks again, so a permission given for one web service, say, never carries over to another. The page's permission sheet and the terminal both say that such a request replaces one given before, and an agent served alone is refused until it is approved again.
- **Private.** Directories are created readable by their owner only, and group or other permissions found on them are removed (with a log line). A data directory that belongs to another user is refused, since whoever owns it could read or replace what is stored there. Files are created readable and writable by the owner only.
- **Atomic.** Every write goes to a temporary file in the same folder, which is flushed and renamed over the old file. Changes are written a short time after they happen (250 ms) and when the app closes. The snapshots are written before the index that names their sequence, so a crash at any point leaves files that open: the index never asks for a newer snapshot than the one on disk. Temporary files a crash left behind are removed on the next start.
- **Sealed.** The grant and audit snapshots and the index are sealed with `sealSnapshot` (an HMAC-SHA-256 over the exact text) using the key in `seal.key`, and each carries a sequence number. Opening checks the seal and refuses a snapshot older than the sequence the index records, so an older snapshot put back in place (one taken before a revocation, for example) is refused.
- **Never replaced silently.** A snapshot that fails to open (edited, truncated, sealed with another key, older than the index says, or missing while the index names it), a damaged state file, or a missing key while data exists, fails the load with a `HostError` (`host.data`) that says the stored permissions could not be trusted and how to start over (move or delete the app's folder; the app then asks for its permissions again and its state starts empty). Nothing is written in that case.
- **One process at a time.** The `lock` file holds the process id. A second process using the same instance is refused; a lock left by a process that has ended is taken over.

**What this does not cover.** The key sits beside the data. Sealing detects accidental damage and partial edits; it does not stop someone with full control of the directory, who can read the key, seal whatever they like and rewrite the index. The state file is checked for shape but not sealed. Files and records held by the providers (`FileStore`, `RecordStore`) live in memory and do not survive a restart.

## The local server

The server listens on `127.0.0.1` only. Any web page the person visits can send requests to that address, and a hostile name can be pointed at it (DNS rebinding), so every request passes these checks before it is routed:

- **Host and origin.** The `Host` header must appear once and be exactly `127.0.0.1:<port>`; a request that repeats it, or repeats `Origin` or `Sec-Fetch-Site`, is refused. An `Origin` header, when present, must be exactly `http://127.0.0.1:<port>`. A `Sec-Fetch-Site` of `cross-site` or `same-site` (another port on the same machine is the same site) is refused.
- **Access token.** A random token of 256 bits is created at start. Page paths begin with it (`/<token>/`), and it is compared in constant time (both sides are hashed first). It is never read from a cookie, a header or a query.
- **One answer for every refusal.** No token, a wrong token, a wrong `Host`, a foreign `Origin` and every unknown path get the same 404 response, which also closes the connection.
- **JSON only.** Requests that change anything are POST with `Content-Type: application/json` (optionally with a UTF-8 charset) and a size cap; other content types get 415, so a cross-site form cannot produce one. No CORS headers are ever sent, so a cross-site script cannot send a JSON request either.
- **Fixed content.** The page, its script and its stylesheet come from a fixed in-memory map built at start. Nothing is served from a path on disk derived from a request. Query strings are refused.
- **Headers on every response:** `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` (so the token never leaves in a referrer), `Cache-Control: no-store`, `Cross-Origin-Resource-Policy: same-origin`, `Cross-Origin-Opener-Policy: same-origin` and `X-Frame-Options: DENY`.

The page's Content Security Policy:

```
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data: <origins>;
media-src 'self' blob: data: <origins>; connect-src 'self'; font-src 'self'; worker-src 'none';
frame-src 'none'; child-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'
```

There is no inline script and no `eval`: the script is one bundle from the page's own origin, built with esbuild when the first server starts in the process, and checked for code compiled from strings. `style-src 'self'` covers the page's own stylesheet; the web package applies its styles as constructable stylesheets and custom properties, which `style-src` does not restrict. `img-src` and `media-src` permit the page's origin (stored files), `blob:` and `data:` (images the painter makes, and the page's empty icon, `<link rel="icon" href="data:,">`, which keeps the browser from asking the server for one), and the origins named statically by the app's capabilities with the `egress` trait; whether such an address may load at all is still decided by the runtime's egress check against the app's grants.

### Paths

| Path | What it is |
| --- | --- |
| `GET /<token>/`, `app.js`, `app.css` | The page, its script and its styles. |
| `GET /<token>/events` | Server-sent events: `connection` (the stream's id), `view` (view session protocol messages) and `host` (status, requests to the person, withdrawals). |
| `POST /<token>/view/<connection>` | One view session protocol message from the page. |
| `POST /<token>/answer` | `{ id, answer }` for a request to the person. |
| `GET /<token>/info/explanation`, `report`, `audit` | The plain-language explanation, the resolution report and the newest 500 audit records, as JSON. |
| `GET /<token>/files/<uri>` | A stored file, only when the file store says this instance was given it. |
| `POST /<token>/upload` | `{ name, mediaType, data }` (base64): stores a file the person chose and returns the issued reference. |
| `/mcp` | The agent endpoint (streamable HTTP), with its own bearer token. |

**Stored files are untrusted.** A file is served with its own policy, `sandbox; default-src 'none'; frame-ancestors 'none'`, with `nosniff`, and with a `Content-Disposition` that is `inline` only for raster images, audio and video and `attachment` for everything else (an SVG or HTML file included), with the name reduced to safe characters plus its UTF-8 form. A stored SVG or HTML file opened directly therefore cannot run script with the page's access. A file input in the view accepts only references the store issued to this instance.

### Requests to the person

Permission approval (the runtime's `Approver.decide`) and confirmation (the runtime's `confirm` callback for the person, and the MCP adapter's `ask` policy for the agent) are put to the page as requests. Each has a random id, is answered at most once (a second answer gets 409), and counts as a refusal when no answer arrives in time. An answer is checked for shape before it reaches the runtime, which checks it again: only `true` confirms, and a permission decision that is not `false` or a narrowing of its request (checked with the web package's `isNarrowing`) becomes a decline. A confirmation is refused at once when no page is connected. When a request ends without the page's answer (it timed out, or the agent's call was cancelled), the host tells the page, and the permission sheet or confirmation dialog for it closes as a refusal. Requests still waiting are shown again to a page that connects, so a reload loses nothing; the page's view session starts again over the new stream and continues where the session was.

The page shows requests with the web package's permission sheet and confirmation dialog, in the host root's dialog layer above the app region. The host bar beside the app region shows the app's name as the app's own claim, switches between light and dark, and opens the explanation, the resolution report and the audit log in host dialogs.

### Bounds

| Limit | Default |
| --- | --- |
| Pages connected at once (event streams) | 4; more get 503 |
| Requests waiting for the person | 16; more are refused |
| POST body | 256 KiB |
| Upload body | 14 MiB (the file store keeps files up to 10 MiB) |
| Agent request body | 1 MiB |
| Agent sessions | 4; a new one replaces the one used least recently |
| Connections | 64 |
| Buffered output per page | 32 MiB; a page that does not keep up is dropped and reconnects |

Headers are limited to 16 KiB and must arrive within 15 seconds; a request must arrive in full within 60 seconds. The view session protocol caps messages at 64 Ki code units and 64 unanswered requests per page.

## The agent

With `agent`, the same server offers MCP over the SDK's streamable HTTP transport at `/mcp`. The agent authenticates with its own random bearer token (`Authorization: Bearer <token>`), separate from the page's token and compared the same way, after the same `Host` and `Origin` checks; anything else gets the same 404 as an unknown path. The agent never learns the page's token, so it cannot answer the person's requests.

The agent principal is `{ kind: 'agent', id, name, roles: [], onBehalfOf: the person }`. At start it is given access derived from the person's own access grant in the grant store: exactly the tools and resources the app's agent surface exposes (`agentTools` and `agentResources` of the inspect package), by name, or the narrower lists given in `agent.tools` and `agent.resources`. Names the surface does not offer are left out, with a log line; it is never given `'*'`. A grant from an earlier run that covers exactly the same names is reused; otherwise the agent's earlier grants on the instance are revoked and a new one issued. An app with no agent surface serves no agent, and the log says so. When grants change, every agent session is told (the adapter's `refresh`). Confirmation for an agent's call is asked of the person in the page; with no page connected it is refused at once.

## The code runner

Code modules run in the sandbox inside a Node worker thread, through the web package's worker-backed runner and a small adapter from `node:worker_threads` to the worker interface it expects; the worker entry answers with the web package's own `serve` (from `@openappdefinition/web/worker`). The main thread stays free while a module runs, a module that does not answer within its limit plus a grace period costs a fresh worker, and the worker's heap is capped.

## Decisions where the specification is silent

- **The permission review at start waits for a page.** The page cannot be open before its address exists, so the review the runtime asks for while loading is held until a page connects (10 minutes by default), and then counts as declined. Every other request to the person is refused at once when no page is connected.
- **Declined requests are asked again** on the next start; approved ones are reused while they are valid.
- **The agent holds no roles** of its own and acts for the person who runs the host.
- **Confirmation without a person.** `serveAgentStdio` refuses calls that need confirmation unless asked to elicit them from the MCP client.
- **A high sensitivity, paid or changed request needs `allow` typed** in the terminal, and an unknown sensitivity counts as high.
- **The definition's folder is searched only at its top level**, so running a definition kept in a large folder does not read everything under it; `registry` directories and the `catalogs` folder are searched recursively.
- **Relative `source` hints are followed.** A `uses.definitions` entry whose `source` is a relative reference to a `.oad.json` file is read from beside the definition (at most 32 files). Hints with a scheme are not fetched.
- **One process per instance.** A second process on the same data directory is refused rather than sharing it; serve the browser and an agent together with `runApp`.
- **Logs** carry one line per notable event (listening address, pages and agents connecting, permission reviews and confirmations asked and answered, errors) and never a token, a state value or a request's input.

## Known limits

- The access token is in the page address, so it is in the browser's history and visible to anything that can read the address bar or the command that opened the browser. Anyone who has it controls the app as the person. Do not give the page address to an agent.
- Sealing does not protect against someone with full control of the data directory (see above).
- The page uses the host root in `auto` mode until the person picks light or dark; a change of the system colour scheme afterwards changes the host's own dialogs but not the app's view.
- Provider files and records live in memory and are lost on restart.
- The view session protocol sends the whole tree after every change.
- The page is built for current browsers (constructable stylesheets, `dialog`, `inert`).

## Tests

From this folder: `node --test` and `../../node_modules/.bin/tsc --noEmit -p .`. The tests start servers on port 0 in the test process and drive them without a browser: a headless page opens the event stream and connects the view package's `connectSession` over the same channel the page script uses, and an SDK client connects over streamable HTTP. They cover loading all eight examples with their sample data and the loading errors; persistence across restarts and every refused snapshot (edited, truncated, another key, an older one put back, a missing key) with nothing overwritten, permissions, atomic writes and the lock; the page's whole session including approval and confirmation round trips, timeouts, refusals, no page and reloads; requests without the token, with a wrong token, `Host` or `Origin`, wrong content types, oversized bodies, unknown paths and traversal in every parameter, another instance's file and too many streams, each answered identically where it must be and with nothing changed in the app; the agent on the same instance as the page, confirmation through the page, bearer tokens and delegation; the agent over standard input and output; terminal approval with scripted and hostile input; and a module that never returns while the server keeps answering.
