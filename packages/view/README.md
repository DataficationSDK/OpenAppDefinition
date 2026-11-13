# @openappdefinition/view

The presenter of the visual surface. It turns a running app's current view into a fully resolved, plain JSON tree that any painter can draw (a web page, a native toolkit, a terminal), and it carries what the person does back to the runtime. It contains no DOM code and no drawing, and `src/` runs in browsers and in Node alike.

## Why this layer exists

A painter should only draw what it is given and report what the person did. Everything that decides what a view contains lives here instead: conditions, repetition, slot templates, bindings, variants, fallbacks, navigation, the page and sort order of a table, whether a form is valid, which remote addresses may load. Here it can be tested without a browser, and it can run next to the runtime while the painter runs somewhere else, such as a browser connected to a host process.

The painter may be less trusted than the host. It names nodes only by key and sends only "this node, this event, this payload" or "this node, this prop, this value". It never names a scope, a step, a state path or a definition pointer, and it never supplies the locals of a node: the presenter keeps those itself, next to every node it put in the tree.

## Example

```ts
import { createSession, renderText } from '@openappdefinition/view';

const app = (await host.load(definition, { principal })).app;
await app.open('visual');                       // the host opens and closes the surface
const session = createSession(app, { principal, confirm: askThePerson });

session.subscribe((view) => paint(view));       // after every change, bursts coalesced
console.log(renderText(session.current()));

// What the person did, by key:
await session.event(button.key, 'press', {});
await session.input(nameField.key, 'value', 'Ada');
await session.event(table.key, 'select', { index: 3 });
await session.back();
await session.setMode('dark');
```

Over a wire, wrap the session on the host and connect from the painter:

```ts
// Host
const server = serveSession(session, { send: (t) => socket.send(t), listen: (h) => onMessage(socket, h) });
// Painter
const remote = connectSession({ send: (t) => ws.send(t), listen: (h) => onMessage(ws, h) });
remote.subscribe(paint);           // the same ViewSession interface
```

## The tree

`ResolvedView` is plain JSON, frozen, and shares nothing with the app's state.

| Field | Meaning |
| --- | --- |
| `revision` | Increases by one each time the tree changes. |
| `view`, `title` | The view's name and its evaluated title. |
| `canGoBack` | Whether there is a view to go back to. |
| `root` | The root node, or `null`. |
| `design` | `{ id, version, mode, tokens }`: the design system that applies, the active mode, and the tokens of that mode in the specification's own shape (`color`, `space`, `type`, `radius`, `motion`). |
| `diagnostics` | `{ code, message, key?, pointer?, part? }` for everything the presenter contained or replaced. |

Every `ViewNode` has:

| Field | Meaning |
| --- | --- |
| `key` | Stable across updates and unique in the tree: the node's JSON Pointer, with `[<id>]` after every node repeated by `each` and every slot instance, `/fallback` when a fallback is drawn, and `|<part><pointer>` where an embedded part view starts. An `each` element's id is the JSON text of its `key` value, or `#<position>`. |
| `pointer`, `part` | The JSON Pointer of the definition node drawn, relative to the definition named by the part path (`[]` for the app itself). |
| `id` | The author's `id`, or `null`. Inside an embedded part view it is qualified by the part path and a dot (`savings.total`), so it never collides with an id of the app's own view or of another part. The root node of an embedded part view carries the part node's own `id`, when it has one. |
| `control` | The fully qualified control drawn (`<catalog id>:<name>`), or `null` for a placeholder. |
| `replaced` | `{ requested, by, note }` when a `fallback`, a declared `degradeTo` or a `placeholder` replaced the requested control. |
| `degraded` | Notes on reduced fidelity: the contract's own note, a token that had to be replaced. |
| `accessibility` | `{ role, label, keyboard }` from the contract; `label` is the value of `labelProp`. |
| `variant` | The design variant applied, or `null`. |
| `props` | Evaluated props: contract defaults, then the variant's preset, then the node's own props, then the bound state or local view state. Only props the drawn contract declares, each checked against its type. |
| `hidden`, `disabled` | The common props. `disabled` is true when any enclosing node is disabled. A hidden node has no children, no slots and loads nothing remote. |
| `events` | Events a painter may raise. `handled` lists those with an author's handler. |
| `writable` | Props a painter may write: `bound` (written through the binding) or `local` (view state the presenter keeps). |
| `problems` | `{ code, message }` constraint problems of an input, for the painter to show. |
| `blocked` | `{ prop, path, code }` for each remote address the presenter refused; the value in `props` is `null` there. |
| `display` | Data the control model derived for drawing (a table's shown rows, a form's validity, tab captions), or `null`. |
| `children`, `slots` | Resolved children, and `slots: { name: [{ id, nodes }] }` with one entry per slot instance. |

## The session

`createSession(app, options)` returns a `LocalSession` for one person. `connectSession(transport)` returns a `RemoteSession`. Both implement `ViewSession`:

| Member | Does |
| --- | --- |
| `current()` | The current tree. |
| `subscribe(listener)` | Called after the tree changes. State changes of the app and of every part, including the runtime's minute change of `env.now`, are coalesced: a burst schedules one resolve (`options.schedule`, a zero-delay timer by default). A resolve that produces the same tree gives no new revision and calls no listener. |
| `event(key, name, payload)` | Finds the node by key in the current tree; refuses a key it does not have, a hidden or disabled node, an event the control does not declare, and a payload that does not fit the event; runs the control model's behaviour; then runs the author's handler through `app.dispatch` with the locals the presenter recorded for that node. |
| `input(key, prop, value)` | Refuses props that are not writable, values of the wrong type and values the control model rejects; writes bound props through `app.write` and keeps unbound ones as local view state. A prop whose change the contract reports as an event (an input's `value`, a table's `page`) runs that event, so the handler runs whichever way the painter reports the change. |

A control writes the local view state an event changes (a choice's `value`, a table's `page` and `sort`, a dialog's `open`) before the author's handler runs, so a change the handler accepts shows at once. When the control model, the handler or a confirmation refuses the event, or it fails, those local writes are undone and the view shows again what the app's state says. Bound props are not undone: their write went through the app, so their value already is the app's state. Undoing writes nothing to the app, so it cannot start another round of writes.
| `back()` | Pops the navigation stack. |
| `setMode(mode)` | Switches design mode; `null` for the base tokens. |
| `dispose()` | Stops listening and refuses further requests. |

Every request returns `{ ok: true }` or `{ ok: false, error: { code, message } }` with the runtime's error codes. Refusals by the presenter use `action.forbidden` (no such node, event or writable prop; hidden, disabled; too many requests) and `action.invalidInput` (a payload or value that does not fit). Requests run one at a time in arrival order, and at most `limits.maxPending` (256) wait at once.

`LocalSession.settled()` resolves when the app is idle, every output write is done and the tree is current; tests use it.

Options: `principal` (required), `mode`, `start` (a view and input to open instead of `start`), `models`, `registry` (to find the default design system; a built-in copy is used otherwise), `controls` (what the painter can draw), `confirm` (asks the person to confirm an action marked `confirm`; without it such actions are refused), `acceptFiles`, `schedule` and `limits` (`maxNodes`, `maxInstances`, `maxPending`, `maxStack`, `maxDepth`).

### Navigation

The session keeps a stack of `{ view, input }`. `navigate` steps arrive through the callback `app.dispatch` calls after a handler commits; a handler that fails navigates nowhere. The target must be a view of the app and its input must fit the view's `input` field map: missing fields take their defaults, unknown fields are dropped with a diagnostic, and an input that does not fit cancels the navigation with a diagnostic. `back` pops. A view opened again, by navigation or by going back, starts fresh: local view state of an earlier instance does not carry over. The stack keeps at most `limits.maxStack` (64) entries, dropping the oldest.

## Resolution rules

- **when**: the node exists only while its expression is exactly `true`. A failure or a non-boolean is reported and leaves the node out.
- **each**: one instance per element, with the `as` name (default `item`) and `index` in scope. `key` gives identity; an element whose key is missing or repeats an earlier one is identified by position, with a diagnostic. At most `limits.maxInstances` (2000) instances.
- **Props** are evaluated with `app.tryEvaluate` and the node's scope (`view`, the locals of enclosing `each` elements and slot instances, and `surface: 'visual'`, so `env.surface` is `visual` in view bindings). An expression error is contained by the runtime and told apart from a value that is `null`; the presenter leaves the prop out and reports which prop failed with the runtime's error code and message. A value that does not fit the prop's type is left out with a diagnostic, so a painter only sees values that fit the contract.
- **bind**: a bound prop shows the bound state's current value. An output (a form's `valid`) is computed by the presenter and written through `app.write` when the computed value changes; it is never rewritten while the computed value stays the same, so a write that comes back as a state change cannot loop.
- **Local view state**: an unbound bindable prop is kept per node key, seeded from its evaluated value or default. When the author's value changes, the local value follows it. It is dropped when the node disappears, and undone when the event that wrote it is refused or fails.
- **Slots** are filled by the control's model. A control with slot templates and no model gets no slot instances and a diagnostic.
- **Forms**: inputs inside a form report their constraint problems to the innermost enclosing form; hidden and disabled inputs do not count. `valid` is true when no input has a problem. `submit` is refused while the form is not valid, and `display.attempted` tells the painter to show the problems.
- **Parts**: `{ "part", "view" }` embeds an exported view of a part, resolved with the part's own `App`, with pointers relative to the part's definition, its own (default) view input and no locals of the parent. Events and writes go to the part's `App`. The root node of the embedded view stands for the part node and carries its `id`; ids inside the embedded view are qualified by the part path (`part.id`, `outer.inner.id`), which an author's id, a plain name, can never be.
- **Missing controls** (core.md section 14): the node's `fallback` first, then the contract's `degradeTo` (passing only the props, handlers, bindings and slots the replacement declares), then a placeholder with the accessible label. What the painter can draw comes from `options.controls` when given, and otherwise from the resolution report of the app the node belongs to: each control item's `detail.use` (`control`, `fallback`, `degradeTo` or `placeholder`) decides, and an embedded part view reads its part's own report, whose pointers are relative to the part's definition.
- **Remote props** (core.md section 6.3): before a value of a `remote` prop reaches the tree the presenter asks `app.egress(address)`; a refused address becomes `null` and is listed in `blocked`. The decision is kept per node and address, so updates do not ask again (and do not spend a grant's rate); a new address is asked once. Structured values are searched by the control's model (`addresses`); a structured remote value of a control without such a model is left out entirely. Host-issued references go through the same call, which lets the host's `isHostReference` decide.
- **Design**: `uses.design`, or the default design system when the definition names none or it cannot be found. The active mode's overrides apply over the base tokens. Token values are checked (colors are `#rrggbb` or `#rrggbbaa`, sizes are finite numbers, families are plain names), so a painter can put them into its styling without escaping. Tokens the design system lacks come from the default design system; a token a prop names that neither has is replaced by a fallback token and the node is marked degraded.
- **Links**: `core:link` with `view` navigates inside the app; with `url` it leaves it. Only `http`, `https`, `mailto` and `tel` addresses with no spaces or control characters reach the tree; anything else (such as `javascript:`) is dropped with a diagnostic.

## Control models

A model (`ControlModel`) is the DOM-free logic of one control. The session starts with the models of the core catalog and adds `options.models`, keyed by fully qualified control name. A host registers a model for a control of another catalog the same way; for example, a chart control that "accepts every prop of the core chart with the same meaning" can be given the core chart's model (`coreModels()['org.openappdefinition.core:chart']`).

A model may declare: `events` (behaviour before the author's handler, and the fields a painter sends when they differ from the contract's payload), `inputs` (props whose change is an event), `check` (refuses a value beyond its type), `problems` (constraint problems; makes the control a form input), `collectsInputs` and `finish` (a form), `prepare` (props to replace, display data, slot instances, which children to resolve, data kept for events), `addresses` (remote addresses inside a structured value) and `tokens` (design tokens the props name).

| Control | Model |
| --- | --- |
| `textInput`, `numberInput`, `dateInput`, `toggle`, `choice`, `multiChoice`, `slider`, `fileInput` | `change` writes `value` (binding or local state), then the handler runs. Problems per the contract (`required`, `min`, `max`, `step`, `maxLength`, `kind`, date format, options, `accept`, `multiple`, the author's `error`). `choice` and `multiChoice` refuse values that are not options; `slider` refuses values outside `min` and `max`; `slider` and `numberInput` refuse a value that is not `min` (or 0 without one) plus a whole number of steps; `fileInput` refuses an added file of a kind `accept` excludes and accepts only files the host issued (below). |
| `tabs` | Only the selected panel is resolved; `display.tabs` gives every panel's caption (its accessible label). `change` checks the position and writes `selected`. |
| `dialog` | Contents are resolved only while `open`. `dismiss` is refused for a closed or non-dismissible dialog and writes `open: false`. A painter cannot open a dialog. |
| `alert` | `dismiss` is refused unless the alert is dismissible. |
| `form` | Computes `valid`, writes the output, refuses `submit` while invalid, refuses `cancel` without `cancelLabel`. `display: { valid, attempted, invalid }`. |
| `link` | Adds the `activate` event (payload `{}`): a view link navigates; an address link is left to the painter, which shows the destination before leaving. |
| `list` | One `item` instance per element of `items`, identified by `itemKey`. `items` itself stays with the presenter. `select` takes `{ index }` and derives `item`. |
| `table` | With `complete: true` the presenter sorts (numbers by size, text without regard to case, missing values last, ties in the given order) and pages. With `complete: false` the rows are shown in the order given and the page count comes from `total`. `cell` instances exist only for custom columns of shown rows, with `item`, `index`, `column` and `value`. `display.rows` gives each shown row's id, position, selection and cell values; `items` itself stays with the presenter. `select` takes `{ index }` (a shown row) and derives `item` and the new `selected`; `sort` accepts only sortable columns; `page` only existing pages. |
| `chart` | Passes on only the fields the chart plots. `select` takes `{ index, series }` and derives `item`. Series colors name tokens. |
| `canvas` | Image shapes' `source` addresses go through egress. `pointer` targets must be named shapes; `key` events only for listed keys, never Tab. Shape colors name tokens. |

Painter payloads therefore differ from contract payloads in one way: where a contract payload carries data the presenter already holds (`item`, a table's `selected`), the painter sends a position and the presenter fills the rest. Contract fields a model supplies are ignored when a painter sends them.

## The protocol

Messages are JSON text with `v: 1`. Client to server: `hello`, `event { id, key, name, payload }`, `input { id, key, prop, value }`, `back { id }`, `mode { id, mode }`. Server to client: `tree { tree }` (pushed after every change and in answer to `hello`), `result { id, result }`, `closed`. The transport is anything with `send(text)` and `listen(handler)`.

The server half treats every message as hostile and never throws on one. It ignores messages longer than `maxMessageLength` (65536 code units), text that is not JSON, other versions, unknown types and messages without a usable id. A known request whose fields are malformed is answered with a refusal, so a client never waits forever. It reads only the fields the protocol defines, so a client can never pass locals, pointers or state paths, and it refuses requests past `maxPending` (64) unanswered ones at once. The client half implements `ViewSession`, keeps the newest tree it has seen, refuses to send requests longer than `maxRequestLength`, and answers every waiting request with an error when the server closes.

## Text rendering

`renderText(view)` is a deterministic plain-text outline: one line per node with its role, control, accessible name, the values that matter for that control, and state in brackets (variant, hidden, disabled, problems, blocked addresses, handled events, bound props). Tables print their columns and shown rows. Used in tests (golden files), in terminals, and to read a view without a browser.

## Decisions where the specification is silent

- **Painter payloads.** Events whose contract payload carries an item (`list`, `table` and `chart` `select`) take a position from the painter; the presenter supplies the item, so a painter cannot invent one.
- **Link activation** is a presenter event, `activate`, because the link contract declares none.
- **Inputs and events.** Writing a prop that the contract reports through an event runs that event, so `input` and `event` lead to the same handler run.
- **Tabs and dialogs** resolve only what is shown. Local view state inside a hidden panel is dropped when the panel is switched away.
- **Hidden** nodes are in the tree with no children and no slots, load nothing remote and take no events. **Disabled** passes down to every node inside.
- **Forms** count the inputs of the innermost enclosing form only, and leave out hidden and disabled inputs. Whitespace-only text counts as empty for `required`. Email, phone and url checks are deliberately simple.
- **File inputs** accept added files only when the host's `acceptFiles` says it issued them; without it a painter can remove files but not add them. The kind of an added file is told from its reference: its `mediaType`, or, when that is empty or `application/octet-stream`, its name's extension. A file whose kind cannot be told is taken only where `accept` allows any kind. Files the app itself put in the value may stay when others are added or removed.
- **Steps** are compared with an allowance for binary fractions, so 0.3 is three steps of 0.1. A `numberInput` value outside `min` and `max` is a problem the person can type past, as before, while a value between steps is refused, because the step is the precision values are kept to.
- **Single-selection tables** unpick a row picked again. Sorting a complete table resets a local page to 1.
- **Tables without `pageSize`** show every row, except that a complete table of more than 100 rows is paged by 50.
- **Embedded part views** cannot change the app's view: navigation requested by a part's handler is reported and not applied. Part views use the root's design system.
- **Navigation input** with unknown fields drops them (reported); input that does not fit cancels the navigation (reported).
- **A view opened again** is a new instance: keys repeat, but local view state, form state and egress decisions start fresh.
- **Variants** the chosen design system lacks fall back to the default design system's variant of the same name, with a diagnostic. Presets that set undeclared props or values of the wrong type are ignored.
- **Modes** the design system does not offer leave the base tokens and the reported mode is `null`. Tokens from the default design system use its same mode only when the chosen design system offers that mode.
- **A view body that repeats** with `each` shows only its first instance.

## Known limits

- The protocol sends the whole tree after every change, not a difference; fast-changing views (a canvas game) send a lot.
- Placeholder roles are always `note`; the requested control's role is not reused because a placeholder is not interactive.
- Painter-written local values of a bindable remote prop would be asked about through `app.egress`; no core control has such a prop.
- A third-party control with no model receives its contract's event payloads from the painter as sent (after type checks); hosts should register models for controls whose events carry data the presenter holds.
- `renderText` expects a tree produced by this package.

## Tests

From this folder: `node --test` and `../../node_modules/.bin/tsc --noEmit -p .`. `test/examples.test.ts` loads the seven example apps that declare a visual surface on a host with a manual clock, scripted providers from each `sample-data.json` and an approver that approves everything, compares the start view with `test/golden/<example>.txt`, then triggers every handler reachable from the start view (inside `each` and slots too, following navigation two views deep), locally and through the protocol, and requires both to give the same answers. Regenerate the golden files after an intended change with `OAD_UPDATE_GOLDEN=1 node --test test/examples.test.ts`, and set `OAD_VIEW_WALK_LOG=1` to print each walk.
