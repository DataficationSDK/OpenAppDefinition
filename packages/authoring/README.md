# @openappdefinition/authoring

What a person or a model needs to write an Open App Definition app without the specification at hand: a guide in topics, each short enough to read on its own, whose every example is checked against the implementation; a way to look at an app's screens as text, without a browser; and a tool server through which a model in a chat product writes an app for a person and runs it.

The guide is written for a reader who has never seen OAD and has nothing else: no specification, no examples folder, no source code. A reader with only the `start` topic should be able to write a small app that passes `oad validate` at the first or second try; one who also reads two or three more topics should be able to write an app with records, a form, a flow and a permission.

## The guide

```ts
import { guideTopics, readGuide, guideExamples, guideExamplePath } from '@openappdefinition/authoring';

guideTopics();          // [{ id: 'start', title, summary, bytes }, ...] in reading order
readGuide('views');     // the topic as Markdown, generated parts in place
guideExamples();        // [{ name: 'water', title, summary, definition, sample? }, ...]
guideExamplePath('weather', 'sample'); // the file, for callers that need a path
```

| Export | What it does |
| --- | --- |
| `guideTopics(): GuideTopic[]` | Every topic in reading order, `start` first, with `id`, `title`, a one-sentence `summary` and its size in `bytes` as `readGuide` returns it. |
| `readGuide(id): string` | The topic as Markdown. The reference parts are rendered from the core catalog, and the lines that only mark checks are left out. An unknown id throws an error that lists the ids. |
| `guideTopicPath(id): string` | The topic's source file, marks included. |
| `guideExamples(): GuideExample[]` | Every example app with its `name`, `title` and `summary` (the app's `meta.name` and `meta.description`), the text of its `definition`, and the text of its `sample` document when it uses a service. |
| `guideExamplePath(name, file?): string` | The path of an example's definition, or of its sample document with `'sample'`. Throws for an unknown example. |
| `iconNames(): string[]` | The icon names every host knows, as the core catalog lists them. |

Everything is read synchronously from the files in `guide/` beside the sources, with no network access and no writing.

### Topics

| Topic | What it covers |
| --- | --- |
| `start` | What an app is, the smallest complete app, the keys of a definition, how to work, rules of thumb and the newcomer's mistakes. At most 12 KB. |
| `state` | Stored, derived and sourced values, types, scopes, sensitivity. |
| `expressions` | Where the `=` goes, operators, functions, list macros, the habits from other languages that break. |
| `actions` | Input, `allow`, `require`, `confirm`, every step, failures, `once`. |
| `views` | Views, nodes, bindings, handlers, view state, forms, navigation. |
| `controls` | Which control to use, then every core control, generated from the catalog. |
| `capabilities` | Capabilities, grant requests, when people are asked, then every core capability, generated from the catalog. |
| `sample-data` | Sample documents that answer for a service. |
| `mistakes` | The diagnostics a writer meets most, each with a wrong fragment, its code and the fix. |
| `rules` | Triggers, edges, timers and who a rule acts as. |
| `flows` | Collection and singleton flows, transitions, guards and timers. |
| `people` | Several people on one app: roles, `user.person`, shared state. |
| `agents` | Tools, resources, events and instructions on the agent surface. |
| `changing` | Patches, changes that need a person's yes, history, versions, and people's data across an update. |

Every topic other than `start` is at most 16 KB, except `controls`, a generated reference, which is at most 24 KB. Each topic ends with a "Next" section that names the topics a reader may want after it.

### Examples

Six small apps (each at most 10 KB) in `guide/examples/`, each passing `oad validate` with no error and no warning:

| Example | Shows |
| --- | --- |
| `water` | The smallest app: stored and derived state, one action, one view. |
| `reading` | Records with a closed type, a form with view state, a table, a detail view, a selector write, `confirm`. |
| `timeoff` | Shared records, a role, a collection flow with guarded transitions, sections offered by role, `canSend`. |
| `weather` | A `core:http` source answered by `weather.sample.json`, loading and error states. |
| `plants` | `core:scheduler` wakes, a rule on the `wake` event, `once`, and notification and schedule permissions asked at first use. |
| `groceries` | A shared list with an agent surface, an internal helper, an emitted event and a `becomes` rule. |

## The marks

Nothing in the guide that looks like OAD is unchecked. The topics say what each block is in a way that still reads as plain Markdown:

| Mark | Meaning | Checked by |
| --- | --- | --- |
| A fence `json example=reading` | The whole example file. | Parsed and compared with the file. |
| A fence `json example=reading#/actions/addBook` | The value at that JSON Pointer of the example. | Compared with that value. |
| A fence `json sample=weather` | The sample document, or a pointer into it. | Compared with the sample. |
| A fence `json wrong=water#/oad expect=document.version` | A wrong fragment: put at that pointer in a copy of the example, it must make the check report that code. | `check` from `@openappdefinition/core`. |
| A fence `json patch=water consent=no` | A JSON Patch to the example. | Applied; the result must pass the checks with nothing reported, and `explainChange` of `@openappdefinition/inspect` must find that it needs a person's consent exactly when `consent=yes`. |
| A fence `expr` | One expression per line. | Parsed by `@openappdefinition/expr`. |
| A fence `expr example=reading` | As above, and each line checked as a derived value of the example; with a pointer to a list of steps, as a `let` step at its start. | `check`, which must report nothing. |
| A comment line `<!-- expr column=1 example=reading -->` before a table | The inline code in that column are expressions, checked as for an `expr` fence. | As above. |
| A fence `sh` | Commands. | Each `oad` command and option must exist in the command line tool. |
| Inline code anywhere | A name or an expression. | Each span must be a diagnostic or error code, a name from the core catalog, the definition schema or an example, a type reference, an expression or path over declared names, a JSON value, a duration, a file name or an `oad` command. |

A JSON fence without a mark fails the tests, and so does any other fence language than `json`, `expr`, `sh` and `text`. `readGuide` leaves the comment lines out; the info strings stay, and tell a reader which example a block comes from.

## The tests

- `test/guide.test.ts`: the module's interface; the sizes of topics and examples; every example passes the checks with no diagnostics, and its sample passes `validateSample`; every mark as above; every code in the newcomer table of `start` is shown by a wrong block or is a runtime error code; no em dash anywhere; every topic ends with a "Next" section naming topics that exist; the reference parts name every core contract and are not typed into the topic source; every icon an example uses is one every host knows.
- `test/guide-run.test.ts`: opens each example on the reference host for an owner who approves every request, with its sample document, both online and with the host offline, and goes to every section. A placeholder, a replaced control, a refused address, a handler failure or a view diagnostic fails the test, as does an app that does not open. It uses the drivers of `examples/test/drive.ts` and loopback sockets.
- `test/guide-marks.ts` reads the marks, and `test/guide-names.ts` holds the names the inline code may use. The names are taken from the implementation: the diagnostic and error codes, the core catalog, the definition schema, the functions and macros of the expression package, and the guide's own examples.

Run them inside this folder with `node --test test/guide*.test.ts`.

## Adding a topic

1. Write `guide/<id>.md`. Say what matters most first; a reader may stop early. End with a `## Next` section whose items each start with a topic id in code.
2. Add the topic to the `TOPICS` list in `src/guide.ts`, in reading order, with a title and a one-sentence summary.
3. Quote examples with marked fences, never by hand-copying fragments without a mark. Put a wrong fragment in a `wrong=` fence with the code it causes.
4. Run the tests. An unknown name in inline code is reported with its line; use the name the implementation has, or say it in plain words.

A reference part that comes from the catalog is a line `<!-- generated: <name> -->` in the topic, rendered by `renderGenerated` in `src/guide.ts`.

## Adding an example

1. Write `guide/examples/<name>.oad.json`, small (at most 10 KB) and something a person would want. Add `<name>.sample.json` when it uses `core:http`.
2. Check it with `oad validate` until it reports nothing, and run it with `oad run` to see that it works.
3. Add its name to the `EXAMPLES` list in `src/guide.ts`.
4. Run the tests: the example is checked, and opened on the reference host in every section.

## Looking at an app without a browser

`look(source, options)` opens a definition as a person would see it, with no browser, and returns its screens as text; `lookText(result)` prints the result. It is made for a model that has just written an app, so the definition, the sample and every option are treated as chosen by someone hostile. `oad look <file>` is the same from a terminal.

What it promises:

- **Nothing real is reached.** A service answers from the sample document only. Notifications are kept in memory and reported in the notes. What is the person's to complete (choosing or saving a file, a photo, a recording, sharing) is answered as cancelled. A note names a sample entry the look does not use.
- **Only the app's folder is read.** The load is confined (see the host's README): the app's folder is the folder of the definition's real path, the sample and every included definition must lie in it, and a `source` hint or a symbolic link that leads elsewhere is not followed, with a note. A caller that keeps its apps in one folder sets `source.within` to it: a definition elsewhere is then refused before anything of it is looked up. `within` is the caller's, never a model's.
- **It ends in time.** The look runs in a thread of its own that is ended at `timeoutMs` (default 20000, from 3000 to 60000). Up to 4 looks run at once in a process and 16 more wait their turn.
- **The text is bounded and clean.** `lookText(result)` is at most `maxChars` long (default 60000, from 2000 to 1000000), every line is fitted, and every text that comes from the definition is cleaned of control characters and cannot start a line of the look's own.
- **The same input gives the same text.** The clock starts at `now` and only a `wait` act moves it.
- **What it says is true of the app as the reference host would run it:** the people are checked and admitted as the host does, permissions are asked when the host would ask them, and what falls due during a wait happens as it would with nobody at a screen.

Options: `people` (the owner first, at most 64; the owner holds every role the app and its parts declare unless roles are named), `as` (whose screen to open on), `decline` (requests to answer no to, by key; every other request is allowed when it is asked), `acts`, `now`, `maxChars`, `timeoutMs`, `allowOptional` and `show`. The comments in `src/look.ts` give every bound.

Acts, at most 40, run in order, with the screen read after each:

| Act | What it does |
| --- | --- |
| `{ "section": "Plants" }` | Goes to a main section, by id or label. |
| `{ "press": "Add" }` | Presses a button, a link, a tab or a form's submit, by its label; a table row by its whole text, or by the text of one of its cells. |
| `{ "set": "Amount", "value": 25 }` | Writes a value to the input with that label; a choice takes an option's value or its label. |
| `{ "back": true }` | Leaves the view on top. |
| `{ "answer": "yes" }` | Answers the confirmation the app asks for. |
| `{ "as": "ana" }` | Goes on as another of the look's people (at most 4 screens are kept open), to see whether what one person does reaches another. |
| `{ "wait": "P1D" }` | Moves the clock forward by an ISO 8601 duration with nobody at a screen, letting what falls due happen. |

`press` and `set` may say where: `in` names a row, an item or a group by the whole of one text it shows itself, by the key the screen prints for it, or by a part of one of its texts (at least 3 characters) when exactly one place shows that part; `nth` (from 1) picks among controls of the same name, and counts rows when the name is the text of a cell or a part of one: `{ "press": "open", "nth": 2 }` presses the second row that shows it. A text that fits a place and one nested in it names neither. A name that fits several things gives a problem line with a ready act for each, and the line of the screen always gives the whole text that was matched. A ready act is always one whole JSON object, never cut, and it was read back and found to reach that one alone; when rows cannot be told apart by a text short enough to offer, the line says so and offers each row by its number.

Every text the app holds (a label, a cell, a title, an option, a key, the words of a refusal or an error) is printed as a JSON string wherever it stands in the look's own lines: the head, the line of an act, problem lines, notes, permission lines and wake lines. An id, a key or a code is printed bare when it is a plain word, and quoted the same way otherwise. So text inside quotes is the app's, and no text of an app can pose as a line or an act of the look.

Who refused an act decides whether the walk goes on. What the app refuses in its own words (a `require`, an `allow`, a flow that does not take the event) was done as a person would do it: the refusal is printed as the app's, in quotes (`was refused: "Bumping is closed."`), and the walk goes on, for a press, a value and an answer alike. A value the input's own limits refuse ends the walk, even after the app refused another value in the same words. An act a person could not do ends the walk: its screen is the last, its problem line says why and what to do, a further problem line and `actsNotTried` say how many acts were not tried. That covers a control behind an open dialog (the line names the dialog and what it holds), anything while a question waits (the line offers the `answer` act), a hidden or disabled control, a session that ended, a name not found, a value the input does not take, and a form that refuses to submit. An answer with no question waiting is passed over; going on as the person already looking, and writing the value an input already has, change nothing, and the walk goes on.

A table row is pressed by the text of the whole row, or by the text of one of its cells, whole or a part of at least 3 characters, when exactly one row shows it; `in` takes the same text to name the row. When several rows show it, nothing is pressed and the problem line offers each row with an act that presses it alone. The screen's line gives the cell's whole text and the row, such as `press "Balls for practice" (the row "Ben | 2026-11-20 | Balls for practice | 42.5")`. When a place's text is longer than a line gives, the line gives the text around the part that named it, marked `...` where text was left out.

The text holds, in order: the app; `checks:` (passed, and how many warnings); `looking as:` (whose screen, and their roles); `clock:`; `warnings:`; `asked:` (each permission request and how the look answered it); `sections:`; `keeps:` (each stored entry and whose it is: one for everyone, one for each person, one for each person on each device, or for the session only); each screen after what led to it, with a problem line for anything that draws as an error and for an act that could not be done; and `notes:` (what notifications said and to whom, what still waits on the clock, permissions nobody was asked, any limit the look reached, with a repeat counted). With `show: 'last'` the last screen is always printed whole, with its problem lines; each earlier screen keeps its line, its problem lines, waiting questions, permission lines, the presenter's diagnostics and a line if the session ended, and they get what room is left, the oldest left out first with one line such as `(screens 1 to 30 are left out, 30 in all, to keep the look within maxChars)`. At any budget the screen a walk ended on keeps its line, why it ended and how many acts were not tried: a screen's tree is cut before its problem lines.

The screen of an act that asked for a permission says which request, of whom, and the answer (`allowed`, `declined, as the decline option says`, or that nobody was there to ask). That nobody was there to ask is said only on the screen of the act or the wait whose need was refused; a screen reads at most 2000 new audit records, and refusals beyond them are passed over, never said on a later screen. The `clock:` line names the time zone the look uses (UTC). After a `wait`, a line gives the next three wakes still pending and how many more. An input's problems are printed when the page shows them: after a value was written to it, after its form tried to submit, or at once for the app's own error; until then a required input says only `required`. An input is untouched again once its view was left and come back to, and a slider's problems show only for the app's own error or after its form tried to submit.

A value the page formats is printed as stored with its format named beside it, such as `value 15.5 (currency EUR)` or `columns: "Name" | "Last spoke" (date)`; the person sees it in their own notation. A number format is named only beside a number; a stat that holds a date or a date and time says `(date)` or `(datetime)`. A progress prints its share as the page does, `20 of 50 (40%)` (11.5 of 20 is 58%), and names only money. The money words are said for the column or the series that asked for money, by its place; a currency given as an expression is read as it came out, and a format given as an expression is not named when it is shown plain. A currency format on a host that knows no currency (a look's host knows none) is shown as the plain number the page shows, and the look says so: `(currency format, shown as a plain number because the host knows no currency for this person)`, the same for a stat, a number input, a progress, a table column and a chart series. A chart prints its records, at most 12, with the series the page draws (those with a field, at most 24, a pie's first), a record with no category as `"Item N"`, and a value that is not a number as `not drawn`.

## Drafts on disk

`openDrafts({ folder })` opens a drafts folder: one folder for each app a model writes for a person.

    <drafts>/<name>/app.oad.json           the definition
    <drafts>/<name>/sample-data.json       the sample document, when the app has one
    <drafts>/<name>/app.oad.history.json   the history of its changes
    <drafts>/<name>/app.oad.base.json      the document the history starts from, after a roll-over
    <drafts>/<name>/.oad/                  the host's data directory for it

- **Names.** A name is lower-case letters, digits and hyphens, starts with a letter and is at most 40 characters; `catalogs` is kept for the host, which searches a `catalogs` folder beside every app's folder. Nothing a caller passes is joined into a path before its name is checked. A draft folder that is a symbolic link, or whose files are, is refused, and files are read without following links.
- **The trusted root.** The drafts folder is made readable by its owner only when it does not exist, and it may not be the root, the home folder or a folder above it. Every look and every run is given `within: <drafts folder>` (and is confined), so nothing outside it is read but the core catalog, whatever a definition says. No registry directory is ever passed.
- **Bounds.** At most 200 drafts (a folder with nothing in it is not counted); a definition and a sample of at most 1 MiB of JSON each, nested at most 256 deep; a patch of at most 200 operations, held to the size and depth of a definition after every operation, whose copy and move operations are measured before they are made, whose copies copy at most 1 MiB in all, and whose operations copy at most 262144 members of the objects and lists on their paths (past that the patch is refused, and the result says to replace the object or list once); an intent of at most 2000 characters. A whole message over standard input is at most 4 MiB, and a longer one is answered with an error while the server goes on. A patch whose result has another `id` than the app's is refused and nothing is written; an app with another id is made with `create_app` under another name.
- **Checked by looking.** A definition is accepted only when `look` opens it. When the checks fail, the diagnostics come back (code, JSON pointer and message, at most 40 and a count of the rest) and nothing is written. A look that opens the app but reports problem lines does not refuse the change.
- **Creating** looks at the definition in a folder of its own inside the drafts folder and moves it into place with a new history whose first entry adds the whole definition. **Changing** applies an RFC 6902 patch; a version the patch leaves as it was is raised by the tools above every version the history holds: its last number, or its major number when the change removes or renames an action, an input of an action, an export or a value agents can read, as the standard asks. A change of the sample alone writes no history entry.
- **History.** At most 200 entries and 8 MiB. A change that would pass either bound first rolls the history over: the full one is kept aside as `app.oad.history.rolled-over-<time>.json` (at most 5), the definition as it stood becomes `app.oad.base.json`, and a new history starts from it with the change. A history that cannot be read (too large, not JSON, of another app, or holding operations other than add, remove, replace and test) is kept aside as `app.oad.history.unreadable-<time>.json` (at most 5; the oldest are removed), and a new one starts from the file as it stands, in an entry the tools record (author: agent `authoring-tools`). A history is written indented when that fits within 8 MiB, and compact otherwise. When the file differed from its history and the change rolls the history over, no entry records the difference: the base file holds the file as it stood. Whether a history matches the file is decided by digests alone. When `app.oad.json` differs from the end of its history (changed outside these tools, or a change that was not finished), the next change first records the difference as an entry the tools record themselves (author: agent `authoring-tools`), whose intent says that the difference was recorded and that who made it is not known, so that the history is whole. A change whose diff would be large (by the size and depth of the document, or by the pointers the diff writes) is recorded as the whole document, and no entry is larger than that one. A history larger than its bound is never written: a change whose entry alone would pass it is refused.
- **Undo** takes back the last recorded change, never the first entry, so right after a roll-over there is nothing to take back. A reversal that widens what the app may do, or one whose effect could not be worked out, is recorded as a change of its own; any other removes the last entry, so the history ends at the file again. A reversal that would give the app another id is refused, and nothing is written. The result says an entry was recorded by these tools only of an entry the tools recorded themselves. Taking back again after a recorded reversal brings back what was taken back. Right after a history was started again (it could not be read, or there was none) there is nothing to take back, and the result says so. The replay runs in a thread of its own, within a time limit.
- Every write is atomic, a change that fails at any step leaves the draft as it was, and operations on one draft run one at a time, also across processes: a lock file `.<name>.lock` in the drafts folder, taken with an exclusive create, is held for the whole of a create, change or undo. A lock whose process is gone, or that is ten minutes old, is taken over; a live one is waited for two seconds and then refused. Right before its first write an operation reads the definition and the history again, and writes nothing when either changed meanwhile. A folder that cannot be written gives a refusal that says so.

## The tool server

`createAuthoringServer({ drafts })` gives `{ server, drafts, close, closed }`, where `server` is an MCP server (`@modelcontextprotocol/sdk`) with these tools. `serveAuthoringStdio({ drafts, stdin, stdout, log })` serves it over standard input and output; standard output carries only the protocol.

| Tool | Input | Result |
| --- | --- | --- |
| `guide` | `topic?` or `example?` | The `start` topic with the lists of topics and examples; a topic; or a whole example with its sample document. |
| `create_app` | `name`, `definition`, `sample?`, `intent` | For a client that is shown the app in the chat: the app under the call and no address, since nothing is started. For any other client: the address for the person. Then what the person will be asked to allow, the first screen, problems and notes; or the diagnostics. |
| `change_app` | `name`, `patch`, `intent`, `sample?` | The new version, the change in plain words, what to tell the person, whether the page open in a browser is updating (nothing about it for an app that is shown in the chat and open nowhere else), and the look's problems. |
| `look_at_app` | `name`, `acts?`, `as?`, `people?`, `decline?`, `show?` | `lookText` of the draft as it is now. |
| `read_app` | `name`, `pointer?` | The definition or a part of it as JSON, with the version, cut at 200000 characters. |
| `open_app` | `name` | Starts the draft when it does not run and gives the address. For a client that is shown apps in the chat it is the only tool that starts one, called when the person asks for the app in their browser. |
| `list_apps` | none | One line for each draft: name, the app's name and version, whether it runs in this server (said to a client that is shown apps in the chat as whether it is open in a browser). |
| `undo_change` | `name` | What was taken back, and the version now. |

- Every input schema refuses unknown fields, and every input is bounded before it is used (the acts as the look bounds them). A refusal is a tool result with `isError: true` and one message that says what to do next. Text from a definition, a sample or a file is cleaned of control characters; JSON is written with every character a terminal would act on as an escape.
- At most 8 calls are under way at once; a further call is refused with a message to try again. A call on a draft that is busy waits; others are answered meanwhile.
- The author recorded in the history is `{ kind: 'agent', id }`, with the client's name from `initialize` (cleaned, at most 64 characters), or `unnamed-client` when it gives none or a blank one. A client whose cleaned name is `authoring-tools` or `unnamed-client` is recorded as `client-` and that name, so `authoring-tools` names only entries the tools record of their own accord.
- **Running.** A draft runs on the reference host as its default owner, with the drafts folder as `within`, its `.oad` folder as data, and its log lines kept in memory (the last 200). At most three run at once; starting a fourth closes the one used least recently, and the result names it. After a change of a draft that runs, the new version is started in its place, so the open page becomes the new version at the same address; when the host refuses, the version before keeps running, the files keep the change, and the result says both. No version is started before its checks, with its sample document, were timed in a thread in this process: `create_app` and the first `open_app` after the server started time them first. For a client that is shown apps in the chat (see The screen), `create_app` times them and starts nothing: `open_app` starts the app, when the person asks for it in their browser. A version whose checks took more than 5 seconds there is not started, since the host checks it again on the server's own thread, and `open_app` refuses it by that time while the server runs, until a change gives a quicker version. One that could not be timed in time is timed again by each `open_app`, and started when that is quick enough. At most two threads time, work out or take back changes at once. An address lives as long as the server process. When the server stops (its input ends, a signal, `close()`), every app it runs is closed, and every thread still timing, working out or taking back a change is ended at once.
- **What runs where.** A definition is checked by a look, in a thread the look ends at its time limit. What a change does is worked out, and a change is taken back, in another thread with the same bound on memory, ended at a time limit (by default the look's); when it is reached, the change is still made and the person is told to look the app over. The server's own thread does only work bounded by the sizes above: a patch is also held to the members it copies, a history entry records the whole document when its diff would be large, and a file or an answer is indented only when a walk of the value, stopped at the bound, shows that the indented text fits (a definition, sample or base file within 2 MiB, a history within 8 MiB, `read_app` within its 200000 characters); otherwise it is compact. The host's own check as it starts an app runs on the server's own thread too, so no version is started before that check, with its sample document, was timed in a thread in this process, a new app and the first start after the server started included. In our measurements a start held the server's thread for up to about 1.4 times what the thread measured.
- **The record of calls.** The server appends one line of JSON to `.calls.jsonl` in the drafts folder when it starts (`{"at", "pid", "event": "start", "version"}`) and when each call ends: `{"at", "pid", "tool", "app"?, "topic"?, "example"?, "ms", "in", "out", "ok"}`. `at` is when the call arrived, `ms` the whole milliseconds until the answer, `in` the bytes of the arguments as JSON, `out` the characters answered, and `ok` is false for an error. The time between one line's end and the next line's `at` is the time the model took. It holds no content: no definition, intent, patch, sample, result, address or token. `app` appears only when the name fits the pattern of a name, and `topic` or `example` only when the guide has it. The file is readable by its owner only; past 1 MiB it is moved to `.calls.1.jsonl` (replacing the one before) and begun again. Writing it never fails or delays a call. `serveAuthoringStdio` keeps it unless given `recordCalls: false`; `createAuthoringServer` keeps it only with `recordCalls: true`. Neither file is ever an app.
- **A folder with nothing in it is not an app.** `list_apps` leaves it out and `create_app` takes its name. A folder that holds something but no `app.oad.json` is listed as one that cannot be read, and `create_app` refuses its name and asks for another.

## The screen

A chat product that draws pages under tool calls (the MCP Apps extension, `io.modelcontextprotocol/ui`) can show the app itself in the chat. The server carries that page, the screen, for every client that declares the extension with the media type `text/html;profile=mcp-app` in its `initialize`. It decides this for each connection, from what that client declared. A client that does not declare it gets the same tools, descriptions, input schemas and results as from a server without the screen; it sees only the extension and `resources` among the server's capabilities, and an empty `resources/list`.

- **What it is.** One self-contained HTML page that runs the whole app inside the chat product's frame: the runtime, the presenter and the painter, with nothing behind them. `screenPage()` builds it from this package's own sources, once per process, and the server serves only that page. It holds no app: the app arrives in the tool result. The page is served packed, at about 0.6 MB: its script is gzipped and carried as base64 text in one inline script, which unpacks it with `DecompressionStream` and adds it to the page as a script element. No code is compiled from strings and nothing is loaded by address. `screenPage({ pack: false })` gives the plain page, for reading only. A page that cannot be unpacked shows `This screen cannot be shown here.`
- **Which tools carry it.** For a client that draws screens, `tools/list` marks `create_app`, `change_app`, `undo_change` and `open_app` with `_meta.ui.resourceUri` (and the older flat `ui/resourceUri`), naming `ui://oad-author/screen-<12 characters of the page's digest>.html`. A successful result of those tools has a `structuredContent` beside its text: `{ oadScreen: 1, app, definition, sample?, version, address? }`, the draft's name, the definition and sample as stored after the call, read once within their bounds while the call still holds the draft, the version, and the address when the app runs. It is carried only for a version this server started or would start: after `create_app` when the version's checks were timed and were quick enough for a start (the app is not started then, and the data holds no address), and after `open_app` when the address serves the definition as it is now (not when the version that ran before keeps running because the new one was not started); after `change_app` and `undo_change` when the changed version now runs, or when the app does not run and that version's checks were timed and were quick enough for a start. A version held back as too slow to start, or one the host refused to start, is not given to a page to run either, so its result carries no screen, and neither does an `open_app` that then gives the address of the version before. An error carries none.
- **Shown in the chat, started nowhere until the person asks.** For a client that draws screens the chat is where the app is. `create_app` opens no listener and names no address, and its text ends with one sentence that tells the model that the person sees a preview where nothing they enter is kept, not to describe it, not to mention an address, a server or a browser on its own, and to offer `open_app` when the person wants to keep what they enter, to have the app reach anything outside the chat, or to use it in their browser. `change_app` and `undo_change` say nothing of running for an app that is open in no browser, and for one that is, that the page in the person's browser follows. `open_app` gives the address, says how long it works (until the chat app is closed), and tells the model never to speak of a server, a port or stopping anything: the server ends with the chat app and closes every app it runs, so there is nothing for the person to stop. A permission is said to be asked once the app is opened with `open_app`, since the preview asks for none. `tools/list` gives such a client descriptions of `create_app`, `change_app`, `undo_change`, `open_app` and `list_apps` that say the same; the server's instructions are one text for every client. A result that cannot carry the app says so in one sentence. A client that draws nothing, and every client of a server with the screen off, has each app started by `create_app` and is given its address.
- **The size bound.** Screen data of more than 100000 characters as JSON (`MAX_SCREEN_CONTENT_CHARS`) is left out of the result, since chat products cut a long tool result and a cut result never reaches the page. `create_app` then starts the app and gives its address, as for a client that draws nothing, with one sentence that says the chat does not show it; a change says the same of its version. The page shows a quiet line.
- **A preview on sample data.** The app runs on a host that keeps everything in memory, for one person, the owner, who holds every role. Services are answered from the app's sample document, and anything else that would reach a network fails as unreachable. Every permission request is allowed. Steps that need the person (choosing, saving or sharing a file, a photo, a recording) are answered as cancelled, notifications reach nobody, and the app's own code modules do not run. Nothing entered is kept from one screen to the next. A caption under the app says that it is a preview, and the page says the steps it cannot take in its own words, outside the app's region, which the app cannot cover.
- **What the page sends.** `ui/initialize`, `ui/notifications/initialized`, `ui/notifications/size-changed` (its height), `ui/request-display-mode` (for Expand and Shrink), `ui/open-link` for an address that is plain `http` on this computer with a port, and `tools/call` of `open_app`, only when the person presses its Open the app button. It never writes to the chat, never adds to the model's context, never reads a resource and calls no other tool.
- **What can be read.** `resources/read` answers only an address of the screen's form, of this page or an earlier one, always with the page as it is now under the address asked for, and only for a client that draws screens. Every other address is refused with the error for a resource that is not found (-32002). Nothing in a tool input chooses the page, its address or what is read.
- **When the page cannot be built.** The build starts in a thread of its own as the server is created, so the server's own thread only receives the finished page. `tools/list`, `resources/list` and `resources/read` of a client that draws screens wait for it, 15 seconds at most. When it fails, or is not done by then, the server serves a short notice page in its place, under an address made from that notice's own digest, the tools work exactly as before, and one line on standard error (never standard output) says why. A failed build is tried once more in the life of the process, and never again; a build that is late is served once it is done.
- **Turning it off.** `createAuthoringServer({ screen: false })`, and so `oad author --no-screen`, gives a server without the screen for every client: no extension, no resources, no `_meta`, no `structuredContent`, and no sentence.
- **Tests.** `test/server-screen.test.ts` covers the wiring with the SDK's in-memory pair. `test/screen-browser.test.ts` runs the page in a real browser, and only when `OAD_CHROME` holds the path of a Chrome binary.

## Who agrees to what

- The line that is never crossed by the tool: **what an app may reach outside itself is allowed by the person, in the app's page, and by nobody else.** The runtime asks the person again whenever a permission request is new or changed. Nothing in this server answers a permission, pre-approves one, or passes an approval along. No tool has a parameter by which a model says that the person agreed.
- A change that widens what the app may do in other ways (a check on who may act removed, a confirmation removed, more given to agents, and the rest of what `explainChange` marks as needing consent) is applied, because the model is building the draft at the person's request; but the result of the tool names each such change in plain words under a heading of its own and tells the model to tell the person. The history entry records the author and the intent and no `approvedBy`, because the tool did not see a person agree.

## Connecting the Claude desktop app

1. Print the entry for its configuration: `node packages/cli/src/bin.ts author --print-config` (add `--drafts <dir>` to keep the drafts elsewhere than `oad-drafts` in your home folder). Standard error says where the desktop app keeps its configuration on this computer: `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS, `%APPDATA%\Claude\claude_desktop_config.json` on Windows.
2. Add the `oad-author` entry to the `mcpServers` of that file, and restart the app.
3. Ask for an app in your own words. The model reads the guide and writes the app, and the chat shows it to you as a preview, where nothing you enter is kept. Ask for it in your browser to keep what you enter: the model gives you an address, whose page updates by itself after each change and works until you close the desktop app. When the app asks to reach something outside itself, the page in your browser asks you, and only you can allow it.
