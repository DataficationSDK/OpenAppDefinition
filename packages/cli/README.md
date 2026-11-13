# @openappdefinition/cli

`oad` is the command line for Open App Definition apps. It checks a
definition, says in plain language what the app does, shows what an edit
changes, applies edits safely, and runs the app.

Definitions are written and changed by people and by AI agents alike. Before
an app runs, its author, whoever that is, needs to know what it does and what
an edit changed. `oad` is built for that: every command works from the
definition alone, prints text a person can read (or JSON a program can), and
refuses to write an edit that widens what the app may do unless a person has
said yes.

## Running it

The packages are not published, so `oad` runs from a checkout of this
repository with Node 22.18 or later, which runs the TypeScript sources
directly:

```sh
npm install
node packages/cli/src/bin.ts --help
```

`packages/cli/src/bin.ts` is executable, so it can also be linked onto your
`PATH` under the name `oad`. The examples below assume that.

## Commands

### `oad validate <file>...`

Checks each definition, catalog or design system (the kind is read from the
document) and prints its diagnostics, sorted by JSON Pointer, each with its
severity, code, pointer and message, then one summary line per file.

```console
$ oad validate examples/word-game/word-game.oad.json
  warning trigger.noBackground at /rules/tick/when/every: without a grant on a background capability this rule runs only while a surface is active
examples/word-game/word-game.oad.json: definition passes (0 errors, 1 warning)
```

| Option | Meaning |
| --- | --- |
| `--strict` | warnings count as failures |
| `--json` | the results as one JSON document |
| `--registry <dir>` | also search `<dir>` (repeatable) |

Exits 1 when any file has an error, or a warning with `--strict`. This is the
one command whose report goes to standard output; the others print
diagnostics on standard error.

### `oad explain <file>`

The plain-language explanation of an app: what it holds, what it can do,
what it does on its own, what it asks permission for and why. A definition
that fails its checks is not explained; its diagnostics are printed and the
command exits 1.

```sh
oad explain examples/trip-savings/trip-savings.oad.json --format markdown --pointers
```

| Option | Meaning |
| --- | --- |
| `--format text\|markdown` | output format (default `text`) |
| `--steps` | describe the steps of each action, rule and flow |
| `--pointers` | show the JSON Pointer each statement comes from |
| `--json` | the structured explanation |
| `--registry <dir>` | also search `<dir>` (repeatable) |

### `oad diff <before> <after>`

What changed between two versions of a definition. Changes that widen what
the app may do, and new or changed actions outside the app, come first. Exits
0 whether or not anything changed.

```sh
oad diff app.oad.json app-edited.oad.json
oad diff --patch app.oad.json app-edited.oad.json > edit.json
```

| Option | Meaning |
| --- | --- |
| `--format text\|markdown` | output format (default `text`) |
| `--pointers` | show the JSON Pointer of each change |
| `--patch` | print the RFC 6902 JSON Patch instead |
| `--json` | the structured change explanation |
| `--registry <dir>` | also search `<dir>` (repeatable) |

### `oad manifest <file>`

The agent discovery manifest as JSON: the tools, resources and events the
agent surface offers, and the permissions the app asks for.

```sh
oad manifest examples/expense-agent/expense-agent.oad.json
```

### `oad digest <file>`

The digest of any JSON document: `sha256-` and the base64url SHA-256 of its
canonical form (RFC 8785).

```sh
oad digest app.oad.json
oad digest app.oad.json --verify sha256-0Kww2dABHeGdyVIPBidFzO-3dWsFFBAgSCXf8_jCC7M
```

`--verify <digest>` exits 1 when the digest differs; `--json` prints the
result as JSON.

### `oad patch <file> --patch <patch.json>`

The editing command, for an agent or a person changing an existing app. It
applies the RFC 6902 patch in memory (`--patch -` reads it from standard
input), checks the result and prints a plain-language summary of the change.

- If the result fails its checks, nothing is written: the diagnostics are
  printed and the command exits 1.
- If the change widens what the app may do, nothing is written unless
  `--allow-wider` is given: the summary is printed with the changes that need
  consent, and the command exits 3. See [Consent](#consent-for-wider-changes).
- Otherwise the result is written to `--out <file>`, or over the original
  with `--in-place`. With neither, the patched definition is printed on
  standard output (the summary then goes to standard error) and nothing is
  written. `--dry-run` never writes.

```sh
oad patch app.oad.json --patch edit.json --in-place \
  --history --by agent:editor --intent "Remind me every Monday"
```

| Option | Meaning |
| --- | --- |
| `--patch <file>` | the patch; `-` for standard input |
| `--out <file>` | write the result to `<file>` |
| `--in-place` | replace `<file>` |
| `--dry-run` | check and summarize, write nothing |
| `--allow-wider` | allow a change that widens what the app may do |
| `--history` | record the change in the history beside the output |
| `--by person:<id>` or `--by agent:<id>` | who made the change (required with `--history`) |
| `--intent <text>` | the request that led to the change, in the requester's words (required with `--history`) |
| `--keep-version` | record the change although the version is unchanged |
| `--json` | the outcome as one JSON document |
| `--registry <dir>` | also search `<dir>` (repeatable) |

#### History

With `--history`, the change is appended to the history sidecar beside the
output: `app.oad.json` has `app.oad.history.json` (the format is in
`spec/0.2/core.md`, section 16). Each entry holds the version, a UTC time,
who made the change, the intent, the patch and the digest of the result.

- A missing history is started without a `base`. Its first entry adds the
  whole current definition (one `add` at the root path) with the intent
  "Recorded the existing definition as the start of its history", the author
  from `--by`, the current version and its digest; the requested change is
  the second entry. Such a history rebuilds the definition from nothing, so
  it needs no other file.
- A history that carries a `base` (written by another tool) starts from a
  document the sidecar does not hold. It cannot be replayed here, so it is
  neither extended nor undone.
- Before appending, the existing history is replayed, and a history that does
  not reproduce the current file (because the file was edited outside it, or
  the history was altered) is not extended.
- If the patch leaves `version` unchanged, the command says the version
  should be raised and refuses, unless `--keep-version` is given.

### `oad undo <file>`

Reverts the last entry of the history beside `<file>` and prints the summary
of the reversal. It takes `--out`, `--in-place`, `--dry-run`, `--json`,
`--registry` and `--allow-wider` as `patch` does, and writes the shortened
history beside the output. The first entry, which records where the history
starts, is never undone: there is nothing before it. Undoing can widen what
the app may do (it can bring back a permission a later edit removed), so the
consent rule applies.

### `oad run <file>`

Starts the app and prints the address to open. With `--agent`, it also serves
the agent surface and prints its endpoint and a ready-to-paste MCP client
configuration that carries the access token as an `Authorization` header. The
token is printed once, on standard output, and is kept out of the log. Runs
until interrupted (Ctrl+C), then closes the app and exits 0.

| Option | Meaning |
| --- | --- |
| `--sample <file>` / `--no-sample` | sample document for scripted providers (default: `sample-data.json` beside the definition, when present) |
| `--registry <dir>` | also search `<dir>` (repeatable) |
| `--data <dir>` | where state, grants and the audit log live (default `.oad` in the working directory) |
| `--as <id>` | the id of the person using the app |
| `--without <alias>` | leave this capability unbound, as on a device that lacks it (repeatable; `part.alias` for a part's own); leaving out a required one stops the app from opening |
| `--port <n>` | port to listen on |
| `--mode <name>` | design system mode |
| `--agent` | also serve the agent surface |
| `--agent-tools a,b`, `--agent-resources x,y` | only these tools and resources (with `--agent`) |
| `--open` | open the address in the default browser |
| `--offline` | start with no network connection: `env.online` is false and every service the app reaches fails as unreachable, while device capabilities keep working |

### `oad serve-mcp <file>`

Serves the agent surface over standard input and output, for an MCP client
that starts the command itself. Standard output carries only the protocol;
everything the command says goes to standard error. Takes the source options
of `run` (`--sample`, `--no-sample`, `--registry`, `--data`, `--as`, `--without`) and
`--agent-tools`, `--agent-resources`, `--confirm refuse|elicit` and
`--approve-all` (for testing only; it prints a warning).

### `oad approve <file>`

Reviews the app's permission requests in the terminal, stores the decisions
and prints what was granted and declined. The questions go to standard error.
Exits 1 when a request the app needs was declined. Takes the source options
of `run`, `--approve-all` (for testing only) and `--json`.

## Exit status

| Status | Meaning |
| --- | --- |
| 0 | success |
| 1 | the input has problems: a document fails its checks, a patch does not apply, a digest does not match, a history does not reproduce the file |
| 2 | the command was used wrongly: unknown option, missing value, missing file, a file that cannot be read or written |
| 3 | a change needs consent that was not given |

## Consent for wider changes

`oad patch` and `oad undo` compare the definition before and after the change
(through `explainChange` in `@openappdefinition/inspect`). A change needs
consent when it widens what the app may touch or loosens a check (a new
permission, a wider scope, a removed condition, a longer duration, broader
agent access and so on), or when it adds or changes an action outside the
app (a new or altered capability call), even inside permissions the app
already has. A definition that fails its checks before the change cannot be
compared reliably, so a change to it needs consent too.

Without `--allow-wider`, such a change is neither written nor printed (printed
output could be redirected into the file), and the command exits 3 with the
list of changes that need consent. The point is that an editing agent cannot
quietly give an app more reach: the flag has to appear in a command that a
person reviewed and approved, which is a step a person sees.

## How the registry is found

Commands that need catalogs, design systems or included definitions search,
in this order:

1. the core catalog and default design system shipped in `catalogs/core`;
2. the definition's own folder (recursively);
3. a `catalogs` folder beside the definition's folder, when there is one
   (for `examples/trip-savings/trip-savings.oad.json`, that is
   `examples/catalogs`);
4. each `--registry <dir>`, in the order given.

A document in a later directory replaces one with the same id and version
from an earlier directory. Folders named `node_modules` and folders whose
names start with a dot are not searched. Files that cannot be read or are not
OAD documents are reported on standard error and skipped, except a file named
on the command line, whose own diagnostics say what is wrong with it.

When the check reports that a catalog, design system or included definition
was not found, a line after the diagnostics names the missing id and says
that `--registry <dir>` adds a folder to search. `examples/trip-planner`
includes `examples/trip-savings` as a part, and that folder is a sibling, not
one of the folders searched:

```console
$ oad validate examples/trip-planner/trip-planner.oad.json
  error uses.definitionNotFound at /uses/definitions/tripSavings: definition com.example.trip-savings ^1.0.0 was not found
hint: none of the folders searched holds the definition com.example.trip-savings; --registry <dir> adds a folder to search
examples/trip-planner/trip-planner.oad.json: definition fails (1 error, 0 warnings)
$ oad validate --registry examples/trip-savings examples/trip-planner/trip-planner.oad.json
examples/trip-planner/trip-planner.oad.json: definition passes (0 errors, 0 warnings)
```

## Output and untrusted text

Output is for people by default; `--json` prints one JSON document on
standard output and nothing else there. Diagnostics, notes and progress go to
standard error. Colour is used only when the stream is a terminal, `NO_COLOR`
is not set and `TERM` is not `dumb`.

Names, descriptions, reasons, messages and file paths can come from a file
anyone wrote. Before such text is printed for people, every control
character, escape sequence, direction override and invisible character is
replaced by a visible escape such as `\u001b`, so a file cannot repaint the
terminal, hide a diagnostic or forge a prompt. JSON output keeps the exact
text, with those characters escaped in the JSON.

Files are read with a limit of 16 MiB, only when they are regular files, and
documents nested more than 256 levels deep are refused (1000 for `digest`).
Writes go to a temporary file in the same folder, which is then renamed over
the target, so a failed write leaves the original as it was. Nothing is
written outside the paths named on the command line, apart from the history
sidecar beside the output.

## Using it from code

```ts
import { main, processIo } from '@openappdefinition/cli';

const status = await main(['validate', 'app.oad.json'], processIo());
```

`main(argv, io)` takes the arguments and an `io` object (standard output and
error as functions, standard input as a stream, the working directory,
whether each stream is a terminal, the environment) and resolves with the
exit status. `io.host` replaces the host package, which is otherwise
imported only when `run`, `serve-mcp` or `approve` needs it.

## Known limits

- The packages are not published, so the command runs from a checkout of
  this repository.
- The registry search reads the definition's whole folder, recursively
  (apart from `node_modules` and hidden folders). A definition kept in a
  large folder, such as a home directory, makes every command slow; keep
  definitions in their own folders.
- A definition that includes a part from a sibling folder needs that folder
  as `--registry` (for example `examples/trip-planner` needs
  `--registry examples/trip-savings`).
- The history records the patch from the previous document to the new one as
  computed by the core package, which is equivalent to the patch given but
  not always identical to it (a `test` operation, for example, is not kept).
- Writing a definition and its history is two separate atomic writes, the
  history last. If the second fails, the history no longer matches the file
  and the next `--history` edit says so rather than extending it.
- `run` keeps the token out of log lines only from the moment the host
  returns it; the host is expected not to log it while starting.
