# @openappdefinition/view

Part of the reference implementation of [Open App Definition](../../README.md) 0.2, a draft that may change before 1.0. The package is not published to a package registry yet: it runs from a clone of this repository with Node 24.3 or later.

The presenter of the visual surface. It turns the views of a running app into a fully resolved, plain JSON surface that any painter can draw (a web page, a native toolkit, a terminal), and it carries what the person does back to the runtime. It contains no DOM code and no drawing, and `src/` runs in browsers and in Node alike.

## Why this layer exists

A painter should only draw what it is given and report what the person did. Everything that decides what a view contains lives here instead: conditions, repetition, slot templates, bindings, view state, variants, fallbacks, the navigation stack and the app's sections, the page and sort order of a table, whether a form is valid, which remote addresses may load, which confirmations wait for an answer. Here it can be tested without a browser, and it can run next to the runtime while the painter runs somewhere else, such as a browser connected to a host process.

The painter may be less trusted than the host. It names nodes only by key, sections only by their key, and questions only by their id, and it sends only "this node, this event, this payload", "this node, this prop, this value", "this section", "this answer" or "this many views". It never names a scope, a step, a state path or a definition pointer, and it never supplies the locals of a node or the view state of a view: the presenter keeps those itself, next to every node it put in the surface.

## Example

```ts
import { createSession, renderText } from '@openappdefinition/view';

const app = (await host.load(definition, { principal })).app;   // one person's session on an instance
await app.open('visual');                       // the host opens and closes the surface
const session = createSession(app);             // the person comes from app.session

session.subscribe((surface) => paint(surface)); // after every change, bursts coalesced
console.log(renderText(session.current()));

// What the person did:
await session.event(button.key, 'press', {});
await session.input(nameField.key, 'value', 'Ada');
await session.event(table.key, 'select', { index: 3 });
await session.back();
await session.chooseSection('overview');
await session.answer('q1', true);
await session.setShown(2);                      // the window is wide enough for two views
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

A presenter session is built on one runtime session handle (`App`): one principal's session on an instance that other people may share. The person, the principal and the device come from `app.session`; changes other people make reach this session as state changes like any other, and nothing the presenter keeps for one session (view state, values of unbound inputs, egress decisions, questions) is reachable from another.

## The surface

`ResolvedSurface` is plain JSON, frozen, and shares nothing with the app's state.

| Field | Meaning |
| --- | --- |
| `form` | How the app is drawn, decided once from the definition (`surfaceForm(definition)`): `card` for a visual surface of exactly one view and no `navigation`, drawn as one card headed by the view's title (`core.md` section 12.2); `page` for every other app. |
| `revision` | Increases by one each time the surface changes. A resolve that produces the same surface gives no new revision. |
| `ended` | `true` once the session has ended (below). Nothing more happens after. |
| `end` | `{ reason }` once the session has ended, with the runtime's reason (below); `null` while it goes on. |
| `sections` | The app's main sections that are offered, in order, inside groups too, as `{ key, view, label, icon, count, current }`, or `null` when the app declares no `navigation`. |
| `navigation` | How `sections` are arranged: `{ items, leftOut }`, or `null` when the app declares no `navigation` (below). |
| `views` | The views shown, bottom first: the last is the top of the navigation stack. |
| `depth` | How many views the navigation stack holds. |
| `canGoBack` | Whether there is a view to go back to (`depth > 1`). |
| `shown` | How many views the painter asked to be shown (1 to 3). |
| `questions` | Confirmations waiting for an answer, oldest first (below). |
| `design` | `{ id, version, mode, tokens, modes?, base? }`: the design system that applies, the session's active mode, and the tokens of that mode in the specification's own shape (`color`, `space`, `type`, `radius`, `motion`). `modes` holds every mode the design system offers (at most 8), each with only the tokens it changes, and `base` the base tokens while a mode is active, so a painter can draw any page in that page's own mode with `designInMode(design, mode)` and never has to ask the session. |
| `diagnostics` | `{ code, message, key?, pointer?, part? }` for everything the presenter contained or replaced. The message is in the presenter's own words and never includes a value of the app's state or the runtime's message, so a painter may show it to anyone; the host reads the runtime's message with `LocalSession.hostDiagnostics()`. |

### Sections

The definition's `navigation` lists sections, repeated sections (a section with `each`, offered once for each element of a list) and groups of them under a heading. A section is offered while its `when` is true (a `when` that cannot be evaluated counts as not true) and its `with` opens its view (a `with` that cannot be evaluated, or does not fit the view's input, offers nothing). `label`, `when`, `with` and `count` are evaluated with the base roots and the names of the section's `each`, for the person whose session it is, and follow state as a title does; a label that cannot be evaluated is the view's name. `icon` is the semantic icon name, or `null`. `count` is a whole number not below zero, or `null` when it is not given, cannot be evaluated or is anything else; a painter shows it beside the label when it is above zero and makes it part of the section's name. `current` marks the first section whose view is at the bottom of the navigation stack with an input equal to the one the section opens with (a section without `with` opens with no input).

`key` is what `chooseSection` takes. A section that has neither `each` nor `with` is keyed by its view's name; any other by its place in the list (`@2`, or `@1.0` for the first section of the group at place 1) and, for a repeated section, the text of its element's `each.key` (`@1.0["c1"]`) or, without a usable key, its position (`@1.0#3`). A key stays the same while its element keeps its `each` key, however the list around it changes.

`navigation.items` holds the declared entries that are offered, in order: `{ kind: 'section', sections, leftOut }`, where `sections` are the places in `sections` of what a section or repeated section offers, and `{ kind: 'group', heading, items }`, a group whose `when` holds with its evaluated heading (an empty text when it cannot be evaluated), also when none of its sections is offered. The navigation offers at most 200 sections, counted in order, and is resolved within one budget of 2000 units, counting every expression evaluated and every element of a repeated section's list looked at; a group's `when` and heading and a repeated section's list are evaluated also once it is spent, so that what is left out can be counted. What the bound or the budget leaves out is counted in `leftOut`: for a repeated section the elements not looked at, for a section 1, and in all on `navigation.leftOut`, with a `view.limit` diagnostic. A list that is not a list gives a `view.each` diagnostic, and elements without a usable key a `view.key` diagnostic. A painter draws the offered sections as the app's own navigation, in whatever form suits the window, in the app's design, with each group's heading naming the group of its sections, marks the current one and says how many more there are when sections were left out. `when` decides what is offered, never what is allowed: a `navigate` step still opens a view that is not offered.

### Shown views

Each `ShownView` is `{ visit, position, view, title, root, modal }`:

| Field | Meaning |
| --- | --- |
| `visit` | The identity of this visit of the view. Every key of its nodes starts with it and a colon (`3:/surfaces/...`), so keys are unique across everything shown, also when one view is on the stack twice with different input. |
| `position` | Its place on the stack, `0` at the bottom. |
| `view`, `title` | The view's name and its evaluated title (`null` when it has none or it cannot be evaluated). |
| `root` | The root node, or `null`. |
| `modal` | The key of the open dialog that makes the rest of this view unavailable, or `null`. |

Only the views shown are resolved: the top `shown` views of the stack (one by default, at most three). A painter that has room draws a pushed view as a panel beside the view it was opened from; with one view shown it draws only the top one. Back (`back()`) and the protocol work on the stack, not on what is shown.

### Nodes

Every `ViewNode` has:

| Field | Meaning |
| --- | --- |
| `key` | Stable across updates and unique across the surface: the visit, a colon and the node's JSON Pointer, with `[<id>]` after every node repeated by `each` and every slot instance, `/fallback` when a fallback is drawn, and `|<part><pointer>` where an embedded part view starts. An `each` element's id is the JSON text of its `key` value, or `#<position>`. |
| `pointer`, `part` | The JSON Pointer of the definition node drawn, relative to the definition named by the part path (`[]` for the app itself). |
| `id` | The author's `id`, or `null`. Inside an embedded part view it is qualified by the part path and a dot (`savings.total`), so it never collides with an id of the app's own view or of another part. The root node of an embedded part view carries the part node's own `id`, when it has one. |
| `control` | The fully qualified control drawn (`<catalog id>:<name>`), or `null` for a placeholder. |
| `replaced` | `{ requested, by, note }` when a `fallback`, a declared `degradeTo` or a `placeholder` replaced the requested control. |
| `degraded` | Notes on reduced fidelity: the contract's own note, a token that had to be replaced. |
| `accessibility` | `{ role, alternateRoles, label, keyboard }`. `role` is the contract's role, or one of its alternate roles where the props make it the correct one: an image whose `alt` is empty and an icon without a label are `none`, a `warning` or `danger` alert is `alert`, a table whose rows can be picked is `grid`. `alternateRoles` lists the contract's others, for a painter that picks a different presentation; the `keyboard` describes the contract's role, and a painter presenting another role follows that role's conventions. `label` is the value of `labelProp`. |
| `variant` | The design variant applied, or `null`. |
| `props` | Evaluated props: contract defaults, then the variant's preset, then the node's own props, then the bound value or the value the presenter keeps. Only props the drawn contract declares, each checked against its type. |
| `hidden`, `disabled` | The common props. `hidden` and `disabled` pass down to every node inside. A node is also disabled when one of its bindings cannot be read, or when it is bound to state a binding may not write. |
| `events` | Events a painter may raise. `handled` lists those with an author's handler. |
| `writable` | Props a painter may write: `bound` (written through the binding) or `local` (a value the presenter keeps). A prop that only the control's own events change, such as a table's `selected`, is never listed. |
| `problems` | `{ code, message }` constraint problems of an input, for the painter to show. |
| `blocked` | `{ prop, path, code }` for each remote address the presenter refused; the value in `props` is `null` there. |
| `error` | `{ code, message, by }`: the failure of the last handler this node's event ran, or `null` (below). |
| `display` | Data the control model derived for drawing (a table's shown rows, a form's validity, tab captions), or `null`. |
| `children`, `slots` | Resolved children, and `slots: { name: [{ id, nodes }] }` with one entry per slot instance. A hidden node has none drawn. |

### What a painter must show

- **A node error.** When a handler fails without handling the failure, `error` carries its message at the node that raised the event (a form's `submit` failure is at the form) until that node's next event or write, or a change of view. `by` is whose words the message is, as the runtime says: `'app'` for the app's own (the message of a `fail` step or of a `require` entry, whatever its code), which a painter shows marked as such, and `'host'` for the host's (also when the runtime does not say). A write through a binding that the runtime refuses (a value its state entry does not accept, `state.invalidValue`), whether the painter wrote the prop or the control's event did, is shown the same way at that node.
- **A pending confirmation.** `questions` holds `{ id, kind, key, action, part, description, message, input, cut, agent }`. Wherever a message is shown, its text is marked as the app's words (`by: 'app'`) or the host's (`by: 'host'`). What the painter shows depends on the kind:
  - `kind: 'event'`: asked during an event of this session, about the person's own act. The painter asks at the node named by `key`, and need not interrupt anything else to do so: it shows there the `message`, or the action's `description` when `message` is `null`, and offers, one step away in the same place, the action's name with its `part` path, its description and its `input`, whole and with cut texts marked. The person chose the act, so its values need not be repeated to them unasked.
  - `kind: 'agent'`: about work an agent of this person does elsewhere. It is tied to no node (`key` is `null`), and the painter shows it as a dialog of the host saying which agent asks (`agent: { id, name }`), with all of it shown in the question: the action's name with its `part` path, its description, the message when there is one, and the `input`.
  - `kind: 'person'`: about this person's own invocation in another session of theirs that had no way to ask there. It is tied to no node (`key` is `null`) and names no agent (`agent` is `null`). The painter shows it as a dialog of the host, as for an agent, with all of it shown in the question, and says that the person started this somewhere else.

  The person answers yes or no with `answer(id, yes)`.
- **A withdrawn question.** When the runtime stops waiting for an answer (the time allowed ran out, the work that asked ended, the session that asked or this one ended, the app stopped), the question leaves `questions` in a new revision, with nothing else to mark it: the painter stops showing it. An answer to it after that is refused, as for any question that is not waiting.
- **The input of a confirmation, whole.** `input` is the action's input with every field and element. A text value too long to carry is cut to its beginning, and `cut` lists each one as `{ pointer, length }`: its JSON Pointer within `input` (`""` when the input itself is the text) and its full length in UTF-16 code units. Wherever it shows the input, the painter shows every field and marks each cut text as cut, with its full length, so the person knows there is more than they see. The presenter keeps as much of each text as lets the whole input fit in 16384 characters of JSON; an input that does not fit even with its texts cut is declined without asking, so a question never goes out without its input.
- **An open dialog.** While `modal` names a dialog, the rest of that view is unavailable: the presenter refuses requests for nodes outside the dialog, and the painter shows them as such.
- **An ended session.** When `ended` is true the painter shows that the app is no longer available, and why, in its own words, from `end.reason`: `access` (the person's access was taken away or ran out), `dismissed` (the person was dismissed from the app), `updated` (the app was updated and must be opened again), `stopped` (the app stopped) or `disposed` (the host closed the app's session).

## The session

`createSession(app, options?)` returns a `LocalSession` for the person whose session `app` is. `connectSession(transport)` returns a `RemoteSession`. Both implement `ViewSession`:

| Member | Does |
| --- | --- |
| `current()` | The current surface. |
| `subscribe(listener)` | Called after the surface changes. State changes of the app and of every part, including the runtime's minute change of `env.now`, are coalesced: a burst schedules one resolve (`options.schedule`, a zero-delay timer by default). |
| `event(key, name, payload)` | Finds the node by key among the shown views; refuses a key it does not have, a hidden, disabled or unavailable node, an event the control does not declare or does not offer now, and a payload that does not fit the event; runs the control model's behaviour; then runs the author's handler through `app.dispatch` with the locals and view state the presenter holds for that node. |
| `input(key, prop, value)` | Refuses props that are not writable, values of the wrong type and values the control model rejects; writes bound props through `app.write` and keeps unbound ones. A prop whose change the contract reports as an event (an input's `value`, a table's `page`) runs that event, so the handler runs whichever way the painter reports the change. |
| `back()` | Closes the top view. Refused when it is the only one. |
| `chooseSection(key)` | Replaces the navigation stack with the offered section's view, opened with its input as evaluated now and fresh view state; when that view with that input is already at the bottom of the stack, returns to it and closes the views above, keeping that visit as it was. A key that is not offered now changes nothing: it is refused, and the surface as it is now is sent. |
| `answer(question, yes)` | Answers a waiting question. Refused for an id that is not waiting (never asked, answered already, or withdrawn because the runtime stopped waiting for it) and for an answer that is not a boolean. |
| `setShown(count)` | How many views of the stack are shown, 1 to 3. |
| `setMode(mode)` | Switches design mode; `null` for the base tokens. |
| `dispose()` | Stops listening, declines waiting questions and refuses further requests. |

A control writes the values the presenter keeps that an event changes (a choice's `value`, a table's `page` and `sort`) before the author's handler runs, so a change the handler accepts shows at once. When the control model, the handler or a confirmation refuses the event, or it fails, those writes are undone and the view shows again what the app's state says. Bound props and view state are not undone: their write went through the runtime, so their value already is the app's. Undoing writes nothing to the app, so it cannot start another round of writes.

Every request returns `{ ok: true }` or `{ ok: false, error: { code, message } }` with the runtime's error codes. Refusals by the presenter use `action.forbidden` (no such node, event, writable prop, section or question; hidden, disabled, unavailable behind a dialog; a question waits; too many requests) and `action.invalidInput` (a payload, value, answer or count that does not fit). A session that is over answers `action.failed`. Requests run one at a time in arrival order, and at most `limits.maxPending` (256) wait at once. `answer`, `setShown` and `setMode` take effect at once: they never wait behind a request, since the request ahead may itself be waiting for the answer.

`LocalSession.settled()` resolves when the app is idle, every output write is done and the surface is current; tests use it.

`LocalSession.navigate(view, input?)` is for a host that opens a view for the person, such as a notification they chose to open: it goes to `view` with `input` as a `navigate` step of a handler would (a section the navigation offers is chosen; any other view is shown on top of what is open), and is refused when the app has no such view or the input does not fit it. It is not part of `ViewSession` and no message of the protocol reaches it, so a painter cannot ask for it.

`LocalSession.hostDiagnostics()` returns the current surface's diagnostics as `HostDiagnostic`s: the same entries, each with `detail` where the runtime or a control model gave a message of its own (an expression's error, a view input that did not fit, a token name a prop held). A detail may name values of the app's state, so it is for the host's logs only: it is not part of `ViewSession`, the protocol never sends it, and a `RemoteSession` has no such method. A control model reports a diagnostic the same way, with `diagnose(code, message, detail?)`.

Options: `mode`, `start` (a view and input to open instead of `start`), `shown` (views shown at first, default 1), `models`, `registry` (to find the default design system; a built-in copy is used otherwise), `controls` (what the painter can draw), `confirm` (for a host that asks the person in its own way: see below), `acceptFiles`, `schedule` and `limits` (`maxNodes`, `maxInstances`, `maxPending`, `maxStack`, `maxDepth`, `maxWork`).

### Navigation

The session keeps a stack of visits `{ visit, view, input }`. A handler's `navigate` steps come back from `app.dispatch` in order, and only when it succeeded: a handler that fails navigates nowhere. The target must be a view of the app and its input must fit the view's `input` field map: missing fields take their defaults, unknown fields are dropped with a diagnostic, and an input that does not fit cancels that navigation with a diagnostic.

- A `navigate` to a view that the navigation offers now as a section, with an input equal (after defaults) to the one that section opens with, chooses that section as `chooseSection` does: the stack is replaced with a new visit of it, or, when that view with that input is already at the bottom, returns to that visit and closes the views above it. The offered sections are the ones `sections` lists, resolved after the handler's writes; a section that is not offered now (its `when` is false, its element is gone, it is past the navigation's bounds) is not chosen.
- Any other `navigate` to a named view pushes a new visit, except that when the stack already holds that view with equal input (after defaults), navigation returns to that visit and closes the views above it.
- `navigate: "back"` closes the current view; followed by a named `navigate` in the same handler it replaces the current view, also when that view is the only one, or chooses the section when the named view and its input are one.
- A `navigate` step (`back` included) of a handler that runs in a view below the top first closes the views above that view, so opening another record from a list shown beside the record replaces the one that was open. A link that opens a view does the same. A handler that does not navigate closes nothing, whichever view it runs in, and neither does a write through a binding or a control's own behaviour (a table's sort, a tab).
- A `navigate` in an embedded part view's handler does nothing; the runtime lists it in the handler's result (`ignoredNavigations`), and the presenter reports it as a `view.navigate` diagnostic.
- When the handler succeeded, the event's result carries what the app says it did (`done: { message, by }`, the `done` message of the last action the handler's own `run` steps ran that has one), also when the handler navigated; a served session carries it to the painter, checked as it comes. `doneLine(result)` gives it as the text form's line, `said: "..."`.
- The stack keeps at most `limits.maxStack` (64) visits. When it is full it keeps its bottom visit, so the current section stays and Back still reaches it, and drops the oldest visit above it; navigating in a loop between visits with equal input does not grow it at all.

### View state and what the presenter keeps per visit

Everything that belongs to one visit lives with the visit on the stack and goes when the visit leaves it:

- The view's state entries (`view.<name>`). They start from `App.initialViewState`, evaluated when the view is pushed (an `initial` that fails gives `null`), and are read in props, conditions, titles and `each` beside the view's inputs. `bind` writes them through `app.write`, and handler steps through `app.dispatch`; the runtime validates each write against the entry's type (`state.invalidValue`) and returns the view state after it, which the presenter keeps. The runtime never stores view state, and actions never see it.
- The view state of each embedded part view, kept with the part node.
- What the presenter keeps for the visit's nodes: values of unbound bindable props (a text field's text, a table's page, sort and selection, a tab, a choice), model memory (a form's attempted submit), the output values last written, and egress decisions.

Returning to a visit still on the stack finds all of it as it was left; a view pushed again after its visit left the stack opens fresh. What is kept for a node is dropped when the node disappears (`when` no longer true) and kept while it is only hidden or not shown (a tab panel not selected, the contents of a closed dialog).

### Confirmation

Without `options.confirm`, a confirmation the runtime asks for is carried in the surface:

- **During an event of this session**, the runtime asks through the `confirm` callback the presenter passes to `app.dispatch`; the question is of `kind: 'event'` at the node that raised the event. While it waits, further events, inputs, `back` and `chooseSection` are refused at once with `action.forbidden` ("a question is waiting for an answer"): nothing changes behind a question. `setMode`, `setShown` and `answer` still work.
- **For work done for the person elsewhere**, the presenter registers with `App.onConfirm`. Who asks is told by the kind of the principal the runtime names in the prompt, never by its name or id: an agent of the person gives a question of `kind: 'agent'`; the person themselves, invoking in another session of theirs that gave the runtime no way to ask there, gives one of `kind: 'person'`. A prompt whose principal is neither a person nor an agent is declined unasked. Neither kind holds the person's view.
- The runtime calls both with the prompt and an `AbortSignal` that fires when it stops waiting for the answer: the time allowed ran out (`HostConfig.confirmTimeoutMs`), the work that asked ended, the session that asked or this one ended, or the app stopped. The question then leaves the surface at once, in a new revision, and its slot is free; an answer that comes later is refused (`action.forbidden`). A question the runtime asks without a signal is declined unasked, since nothing would say when to withdraw it. At most `MAX_QUESTIONS` (4) wait at once, and questions about work done elsewhere (`agent` and `person` together) take at most `MAX_QUESTIONS - 1` of them, so a question about an event of this session always has a place; a further one is declined at once.

With `options.confirm`, the host asks the person in its own way for their own events, no question is carried in the surface, and the presenter does not register with `App.onConfirm`.

### A session that ends

The presenter registers with `App.onEnd`, so the runtime tells it the moment the session ends, and why: `disposed`, `access`, `dismissed`, `updated` or `stopped`. It then publishes one last surface with `ended: true`, `end: { reason }` and no views, tells its listeners once, declines waiting questions, and refuses every request after with `action.failed`. The protocol carries `end` in that surface. When the runtime session holds as many listeners as it may, so that the presenter cannot register, it notices the end at its next request or resolve (by reading `App.ended`) and asks the runtime for the reason then.

## Resolution rules

- **when**: the node exists only while its expression is exactly `true`. A failure or a non-boolean is reported and leaves the node out, with what the presenter held for it.
- **each**: one instance per element, with the `as` name (default `item`) and the `indexAs` name (default `index`) in scope. `key` gives identity; an element whose key is missing or repeats an earlier one is identified by position, with a diagnostic. A failing `each.in`, or one that is not a list, repeats nothing. At most `limits.maxInstances` (2000) instances.
- **Work**: one resolve of the shown views does at most `limits.maxWork` (50000) units of work together, counting every expression evaluated (a `when`, an `each.in`, a `key`, a node's props, a title), every binding read, every element an `each` looks at (also one its `when` then leaves out) and every slot instance. When the budget is spent nothing more is expanded or resolved, and a `view.limit` diagnostic says so. The node being resolved at that moment is finished, so a resolve evaluates at most a few expressions beyond the budget.
- **Props** are evaluated with `app.tryEvaluate` and the node's scope (`view` with the inputs and the view state, the locals of enclosing `each` elements and slot instances, and `surface: 'visual'`). A failing prop is left out so its default applies, and reported with a diagnostic naming the prop and the kind of failure (one that needed more than the cost budget of one expression is said in words, any other kind by its subcode, such as `(missing)`), as are a failing `when` and view title; the runtime's error code and message go only to `hostDiagnostics()`. A value that does not fit the prop's type is left out with a diagnostic, so a painter only sees values that fit the contract. A required prop that ends up with no value, because it failed or does not fit, gives the node's placeholder.
- **bind**: a bound prop shows what `App.readBinding` reads through the path's selectors, so a row of a repeated list binds to its own element (`state.lists[id=l.id].done`). A binding whose selector matches no element, and one that fails, shows an empty, disabled control and writes nothing. A binding is offered for writing only when it targets view state or a stored entry that is not `shared`, derived or sourced; otherwise the node is shown read-only and disabled (the runtime refuses such a write too). An output (a form's `valid`) is computed by the presenter and written through `app.write` when the computed value changes, after the requests before it; it is never rewritten while the computed value stays the same, so a write that comes back as a state change cannot loop.
- **Values the presenter keeps**: an unbound bindable prop is kept per node key, seeded from its evaluated value or default. When the author's value changes, the kept value follows it.
- **Slots** are filled by the control's model. A control with slot templates and no model gets no slot instances and a diagnostic.
- **Forms**: inputs inside a form report their constraint problems to the innermost enclosing form, through children and slots, also those on a tab panel not selected or in a closed dialog; hidden and disabled inputs, and inputs inside an embedded part view, do not count. `valid` is true when no input has a problem. `submit` is refused while the form is not valid, and `display.attempted` tells the painter to show the problems.
- **Parts**: `{ "part", "view" }` embeds an exported view of a part, resolved with the part's own `App`, with pointers relative to the part's definition, its own view input defaults and view state, and no locals of the parent. Events and writes go to the part's `App`. The root node of the embedded view stands for the part node and carries its `id`; ids inside the embedded view are qualified by the part path.
- **Missing controls** (core.md section 14): the node's `fallback` first, then the contract's `degradeTo` (passing only the props, handlers, bindings and slots the replacement declares), then a placeholder with the accessible label. `degradeTo` names a contract of the control's own catalog, or `alias:name` for one of a catalog the control's catalog uses, resolved through that catalog's `uses.catalogs` (not the app's); the replacement is then built from that catalog. A control of a catalog the host cannot find takes the node's `fallback` when it has one, and otherwise a placeholder. A fallback is a complete node: it takes nothing from the node it replaces, and the outer node's `when` and `each` apply to it. What the painter can draw comes from `options.controls` when given, and otherwise from the resolution report of the app the node belongs to.
- **Remote props** (core.md section 6.3): before a value of a `remote` prop reaches the surface the presenter asks `app.egress(address)`; a refused address becomes `null` and is listed in `blocked`. The decision is kept per node and address for the visit, so updates do not ask again (and do not spend a grant's rate). Structured values are searched by the control's model (`addresses`); a structured remote value of a control without such a model is left out entirely. A hidden node loads nothing.
- **Number formats**: a core control whose `format` is `currency` with no `currency` takes `env.currency`; with neither it is shown as a plain number (`format: 'plain'`, a table column's `format: 'number'`, a chart series' `format: 'plain'`).
- **Design**: `uses.design`, or the default design system when the definition names none or it cannot be found. The active mode's overrides apply over the base tokens. Token values are checked (colors are `#rrggbb` or `#rrggbbaa`, sizes are finite numbers, families are plain names), so a painter can put them into its styling without escaping. Tokens the design system lacks come from the default design system; a token a prop names that neither has is replaced by a fallback token and the node is marked degraded.
- **Links**: `core:link` with `view` opens it inside the app as a `navigate` step would, after the author's `activate` handler succeeds; with `url` it leaves it. Only `http`, `https`, `mailto` and `tel` addresses with no spaces or control characters reach the surface; anything else (such as `javascript:`) is dropped with a diagnostic.

## Control models

A model (`ControlModel`) is the DOM-free logic of one control. The session starts with the models of the core catalog and adds `options.models`, keyed by fully qualified control name. A host registers a model for a control of another catalog the same way; for example, a chart control that "accepts every prop of the core chart with the same meaning" can be given the core chart's model (`coreModels()['org.openappdefinition.core:chart']`).

A model may declare: `events` (behaviour before the author's handler, and the fields a painter sends when they differ from the contract's payload), `inputs` (props whose change is an event), `eventOnly` (bindable props only its own events change, which a painter cannot write), `check` (refuses a value beyond its type), `problems` (constraint problems; makes the control a form input), `collectsInputs` and `finish` (a form), `prepare` (props to replace, display data, slot instances, which children to resolve, data kept for events, an alternate `role`, and declared events it does not offer now as `unavailable`; it is told the events that have handlers and `env.currency`), `addresses` (remote addresses inside a structured value) and `tokens` (design tokens the props name).

| Control | Model |
| --- | --- |
| `textInput`, `numberInput`, `dateInput`, `toggle`, `choice`, `multiChoice`, `slider`, `fileInput` | `change` writes `value` (binding or kept value), then the handler runs. Problems per the contract (`required`, `min`, `max`, `step`, `maxLength`, `kind`, date format, options, `accept`, `multiple`, the author's `error`). A value from the person that the props rule out is refused and raises no event: an option that is not among `options` (compared as `==` compares, so `1` and `"1"` differ; values may be strings, numbers or booleans and keep their type), a number outside a `slider`'s or `numberInput`'s `min` and `max` or between its steps, a date input value not in its mode's form (`YYYY-MM-DD`, `YYYY-MM-DDTHH:MM:SSZ` in UTC, `HH:MM`) or before its `min` or after its `max`, a file of a kind `accept` excludes, or a file the host did not issue. Clearing an input is always allowed. |
| `tabs` | Only the selected panel is in `children`; the others are resolved but not shown (below). `display.tabs` gives every panel's caption: the panel's accessible label (the value of its control's label prop, such as a group's `title` or a button's `label`), otherwise an embedded part view's title, otherwise `Tab` and its position counted from 1. Panels are counted as drawn, after `when` and `each`. `change` checks the position and writes `selected`. |
| `dialog` | Contents are in `children` only while `open`; while closed they are resolved but not shown (below). `dismiss` is refused for a closed or non-dismissible dialog; it writes `open: false` only when `open` is bound, so an unbound dialog stays open until the app closes it. A painter cannot open a dialog. While open, the rest of the view is unavailable. |
| `alert` | `dismiss` is refused unless the alert is dismissible. |
| `form` | Computes `valid`, writes the output, refuses `submit` while invalid, refuses `cancel` without `cancelLabel`. `display: { valid, attempted, invalid }`. |
| `link` | `activate` (payload `{}`): the author's handler runs, then a view link opens its view; an address link is left to the painter, which shows the destination before leaving. |
| `list` | One `item` instance per element of `items`, identified by `itemKey`. `items` itself stays with the presenter. `select` takes `{ index }` and derives `item`. |
| `table` | With `complete: true` the presenter sorts (numbers by size, text without regard to case, missing values last, ties in the given order), pages (without `pageSize`, more than 100 rows are shown 50 at a time) and returns to page 1 after sorting, bound or not. With `complete: false` the rows are shown in the order given and the page count comes from `total`; without it `display.hasNext` offers a next page while the current one is full, and `page` takes no page beyond it. `cell` instances exist only for custom columns of shown rows, with `item`, `index`, `column` and `value`. `display.rows` gives each shown row's id, position, selection and cell values; `items` itself stays with the presenter. Rows can be picked only when the app handles `select` or binds `selected` (`display.selectable`); such a table is presented as a `grid`, and otherwise `select` is not offered. `select` takes `{ index }` (a shown row) and derives `item` and the new `selected`, unpicking the selected row in single selection; `sort` accepts only sortable columns. `selected` is not writable through `input`: picking a row is the `select` event, and on a table whose rows cannot be picked neither is available. |
| `chart` | Passes on only the fields the chart plots. `select` takes `{ index, series }` and derives `item`. Series colors name tokens. |
| `canvas` | Image shapes' `source` addresses go through egress. `pointer` targets must be named shapes; `key` events only for listed keys, never Tab. Shape colors name tokens. Keeps the first 5000 shapes of a scene and 50000 path points in all (`CANVAS_LIMITS`), a path that crosses the limit up to it, and reports the node as degraded, saying how many shapes and path points were left out. |
| `diagram` | Leaves out a box whose id repeats an earlier one, a connection that names a box the diagram does not have and an id in `highlight` that names nothing, and draws a box that names an unknown group without one, each with a view diagnostic; a repeated connection id is dropped. Keeps the first 60 boxes, 120 connections and 12 groups (`DIAGRAM_LIMITS`), counts the rest in `display.leftOut` and reports the node as degraded. `select` takes `{ id }` (a box, or `null` for empty space) and derives `box` and the new `selected`: pressing the selected box again clears it. `selected` is not writable through `input`. |

Painter payloads therefore differ from contract payloads in one way: where a contract payload carries data the presenter already holds (`item`, a table's `selected`), the painter sends a position and the presenter fills the rest. Contract fields a model supplies are ignored when a painter sends them.

What remains the painter's: a text input writes its value at least when the person pauses or leaves the field, and may at every keystroke; `kind: 'secret'` hides what is typed; an icon whose name the painter does not know shows no symbol, and its label still goes to assistive technology; a canvas's positions and lengths are fractions of its size, and `target` is the topmost shape with an `id` under the pointer; a painter presenting a control in an alternate role follows that role's keyboard conventions.

## The protocol

Messages are JSON text with `v: 2`. Client to server: `hello`, `event { id, key, name, payload? }`, `input { id, key, prop, value }`, `back { id }`, `section { id, key }`, `answer { id, question, yes }`, `shown { id, count }`, `mode { id, mode }`. Server to client: `tree { tree }` (the `ResolvedSurface`, sent when the server starts, pushed after every change, and in answer to `hello`), `result { id, result }`, `closed`. The transport is anything with `send(text)` and `listen(handler)`.

The server half treats every message as hostile and never throws on one. It ignores messages longer than `maxMessageLength` (65536 code units), text that is not JSON, other versions, unknown types and messages without a usable id. A known request whose fields are malformed (a key or name that is not a bounded string, a section view that is not one, an answer whose `yes` is not a boolean, a count that is not an integer) is answered with a refusal, so a client never waits forever. It reads only the fields the protocol defines, so a client can never pass locals, pointers, state paths or view state, and it refuses requests past `maxPending` (64) unanswered ones at once. `answer`, `shown` and `mode` do not count against `maxPending`: they have an allowance of their own, `MAX_PROMPT_PENDING` (8) unanswered at once, so requests queued behind a waiting question never block its answer. A `hello` gets the surface only when this client has not been sent the current revision, and one resend of a revision it has been sent; further hellos for that revision are ignored, so a client cannot make the server send the whole surface over and over. The client half implements `ViewSession`, keeps the newest surface it has seen (dropping older revisions and surfaces of the wrong shape), refuses to send requests longer than `maxRequestLength`, and answers every waiting request with an error when the server closes.

## Text rendering

`renderText(surface)` is a deterministic plain-text outline: `session ended (<reason>)` once the session has ended, `drawn as a card` for an app of that form, the sections (the current one marked with `*`, a count above zero, each group's heading in square brackets before its sections, and how many more were left out), every shown view (with its place on the stack when the stack holds more than one), one line per node with its role, control, accessible name, the values that matter for that control, and state in brackets (variant, hidden, disabled, problems, blocked addresses, node errors, handled events, bound props), then waiting questions (with their input and its cut texts) and diagnostics. Tables print their columns and shown rows. A diagram prints its groups with their boxes and details, then its connections as `"A" to "B": "label"`, at most 50 of each, with what is selected and what is highlighted on its own line. Used in tests (golden files), in terminals, and to read a surface without a browser.

## Decisions where the specification is silent

- **Painter payloads.** Events whose contract payload carries an item (`list`, `table` and `chart` `select`) take a position from the painter; the presenter supplies the item, so a painter cannot invent one.
- **Inputs and events.** Writing a prop that the contract reports through an event runs that event, so `input` and `event` lead to the same handler run.
- **Tabs and dialogs**: a tab panel that is not selected, and the contents of a dialog that is not open, are present, because the specification makes a node absent only when its `when` is not true. They are resolved like a hidden node for drawing, requests and loading (left out of `children`, refused for events and writes, nothing remote loaded) and keep what is held for them, so switching tabs or closing a dialog loses nothing typed. Unlike a hidden node, their inputs count toward the enclosing form, since an input counts while it is present, not hidden and not disabled: a form whose required field is on another tab, or in a closed dialog inside it, is not valid and cannot be submitted. The same reading is used for both, so a closed dialog's contents behave as a panel not selected; a dialog that holds its own form keeps its inputs to that form.
- **The open dialog** whose view is unavailable around it is the last open dialog in document order; what is inside it stays available.
- **Forms**: email, phone and url checks are deliberately simple.
- **File inputs** accept added files only when the host's `acceptFiles` says it issued them; without it a painter can remove files but not add them. The kind of an added file is told from its reference: its `mediaType`, or, when that is empty or `application/octet-stream`, its name's extension. A file whose kind cannot be told is taken only where `accept` allows any kind. Files the app itself put in the value may stay when others are added or removed.
- **Steps** are compared with an allowance for binary fractions, so 0.3 is three steps of 0.1.
- **Selectable tables** are those whose app handles `select` or binds `selected`.
- **Navigation input** with unknown fields drops them (reported); input that does not fit cancels the navigation (reported). A navigation that comes after another in one handler applies to the stack the earlier one left.
- **A full stack** keeps its bottom visit and drops the oldest visit above it.
- **Shown views** count together against `maxNodes` and `maxWork`; the top view is resolved first, so it is the last to be cut short.
- **Work per resolve** is counted in units (an expression, a binding read, an element an `each` looks at, a slot instance) rather than time, so the bound is the same on a busy machine; the default of 50000 units is five per node of the default `maxNodes`.
- **Questions while one waits**: a question of this session's own event holds the view (other requests are refused, not queued); a question about work done elsewhere does not. At most four wait at once, at most three of them about work done elsewhere.
- **A confirmation's input** is carried whole for every kind of question, even where the painter offers it one step away rather than showing it with the question, with long texts cut and marked; one that cannot be carried within the bound is declined unasked rather than asked without its input.
- **Diagnostics** carry the presenter's own words only. The runtime's messages can quote state (an expression's error names the value it could not use), and a painter may be less trusted than the host or show diagnostics to someone else, so those messages, and values such as a token name or a view name read from state, go only to `hostDiagnostics()`.
- **Hello**: a client is sent each revision when it appears and may have it resent once, which covers a client that lost a message without letting one make the server repeat the surface.
- **Variants** the chosen design system lacks fall back to the default design system's variant of the same name, with a diagnostic. Presets that set undeclared props or values of the wrong type are ignored.
- **Modes** the design system does not offer leave the base tokens and the reported mode is `null`; `designInMode` answers the same way for a mode that is not among `modes`, and gives a design that carries no `modes` back as it is. Tokens from the default design system use its same mode only when the chosen design system offers that mode.
- **A view body that repeats** with `each` shows only its first instance.

## Known limits

- The protocol sends the whole surface after every change, not a difference; fast-changing views (a canvas game) send a lot.
- Placeholder roles are always `note`; the requested control's role is not reused because a placeholder is not interactive.
- A third-party control with no model receives its contract's event payloads from the painter as sent (after type checks); hosts should register models for controls whose events carry data the presenter holds.
- `renderText` expects a surface produced by this package.

## Tests

From this folder, through the repository's usual commands: `npm test` and `npm run typecheck`. `test/examples.test.ts` loads the fifteen example apps that declare a visual surface on a host with a manual clock, scripted providers from each `sample-data.json` and an approver that approves everything, compares the start view with `test/golden/<example>.txt`, then triggers every handler reachable from the start view (inside `each` and slots too, following navigation two views deep), locally and through the protocol, and requires both to give the same answers. Regenerate the golden files after an intended change with `OAD_UPDATE_GOLDEN=1 node --test test/examples.test.ts`, and set `OAD_VIEW_WALK_LOG=1` to print each walk. `test/navigation.test.ts` covers sections and shown views, `test/navigation-sections.test.ts` a `navigate` step, a link and the session's own `navigate` to a section, `test/session.test.ts` the stack, `test/viewstate.test.ts` view state, bindings and node errors, `test/confirm.test.ts` questions, `test/people.test.ts` two people on one instance, one person on two devices, and a session that ends, `test/controls.test.ts` and `test/models.test.ts` control behaviour, `test/hostile.test.ts` and `test/protocol.test.ts` hostile painters and messages.
