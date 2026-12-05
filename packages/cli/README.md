# @openappdefinition/cli

Part of the reference implementation of [Open App Definition](../../README.md) 0.2, a draft that may change before 1.0. The package is not published to a package registry yet: it runs from a clone of this repository with Node 24.3 or later.

`oad` is the command line for Open App Definition apps. It checks a
definition, says in plain language what the app does, shows what an edit
changes, applies edits safely, and runs the app.

Definitions are written and changed by people and by AI agents alike. Before
an app runs, its author, whoever that is, needs to know what it does and what
an edit changed. `oad` is built for that: every command works from the
definition alone, prints text a person can read (or JSON a program can), and
refuses to write an edit that widens what the app may do unless a person has
said yes.

`oad` reads OAD 0.2 documents. Before 1.0 every minor version of OAD is its
own format, so a definition, catalog or design system written for another
version is refused: `validate` reports it as `document.version`, and every
other command stops with a message that names the version the document
declares and the versions `oad` reads:

```console
$ oad explain old-app.oad.json
oad: old-app.oad.json: it is written for OAD 0.1, and this tool reads OAD 0.2 only
```

[`oad upgrade`](#oad-upgrade-file) rewrites an OAD 0.1 document as 0.2.

## Running it

The packages are not published, so `oad` runs from a checkout of this
repository with Node 24.3 or later, which runs the TypeScript sources
directly. From the root of the checkout:

```sh
npm ci
node packages/cli/bin/oad.js --help
```

`packages/cli/bin/oad.js` is a small launcher in plain JavaScript: on an
older Node it prints `oad needs Node 24.3 or later (this is <version>).` to
standard error and exits with 1, and otherwise it starts the command in
`src/bin.ts`. After `npm ci`, `npx oad` runs the same launcher from anywhere
inside the checkout. The launcher is executable, so it can also be linked
onto your `PATH` under the name `oad`. The examples below write `oad` and are
run from the root of the checkout.

## Commands

### `oad validate <file>...`

Checks each definition, catalog, design system, history or signature (the
kind is read from the document's version marker) and prints its
diagnostics, sorted by JSON Pointer, each with its severity, code, pointer
and message, then one summary line per file that names the kind checked. A
history or a signature is checked against its own schema, and a history must
also replay (one that starts from a base it does not hold is not replayed).

```console
$ oad validate examples/word-game/word-game.oad.json
examples/word-game/word-game.oad.json: definition passes (0 errors, 0 warnings)
```

| Option | Meaning |
| --- | --- |
| `--strict` | warnings count as failures |
| `--costs` | also draw the first screen of each definition that passes, and warn about an expression near or over its cost budget (below) |
| `--json` | the results as one JSON document |
| `--registry <dir>` | also search `<dir>` (repeatable; see [How the registry is found](#how-the-registry-is-found)) |

Exits 1 when any file has an error, or a warning with `--strict`. This is the
one command whose report goes to standard output; the others print
diagnostics on standard error.

#### What the expressions cost

The checks are static: they evaluate nothing, so an expression that needs
more than the 100,000 cost units one expression may use passes them, and
the part it draws is left out when the app runs. With `--costs`, each
definition that passes its checks also has its first screen drawn once, in
memory, as its owner would see it, and an expression that used more than 80
percent of that budget, or ran out of it, is a warning (`expression.cost`)
with where it is, what it used and what to do, in the words the authoring
tools use:

```console
$ oad validate --costs square.oad.json
  warning expression.cost at /surfaces/visual/views/home/body/children/1/props/scene: the scene of "Board" used 89,015 of the 100,000 cost units one expression may use (89 percent) when the first screen was drawn; a frame that needs more is not drawn, so an animation stutters, and a canvas whose scene cannot be drawn at all shows a placeholder. Move what is the same on every frame into a derived state entry, which is evaluated only when what it reads changes and has a budget of its own, or split the scene into several expressions, such as the shapes of several groups, each with its own budget
square.oad.json: definition passes (0 errors, 1 warning)
```

The warning counts as every warning does: it fails the file only with
`--strict`. A definition that fails its checks is not drawn. Drawing reads
no file but those `validate` reads (no sample document), makes no request,
writes nothing and asks nothing: each capability the app uses is a stand-in
that fails every call as an unreachable service would, every permission is
given without asking, a code module is refused when it is called, the app's
own rules run on state held in memory, and the clock stands still, so no
timer falls due and an animation is checked on its first frame alone. A
first screen that does not open, or is not drawn within 5 seconds, is said
in one line, and nothing is warned about. In the JSON results a file checked
this way has `costs`: whether the first screen was drawn, why not, and how
many evaluations were counted.

It is an option because it loads the runtime and draws a screen: a quarter
to a third of a second more for each example of this repository, and about
half a second more for a definition of 1 MB whose first screen has 1,500
parts.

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
| `--registry <dir>` | also search `<dir>` (repeatable; see [How the registry is found](#how-the-registry-is-found)) |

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
| `--registry <dir>` | also search `<dir>` (repeatable; see [How the registry is found](#how-the-registry-is-found)) |

A picture the app carries is described by its type, pixels and size, and
never shown. When one file carries a picture that the other only names, by
the same digest, the two hold the same picture, and a line after the summary
says where its bytes are kept (with `--json`, a `pictureData` member lists
those assets; with `--patch`, the line goes to standard error and the patch
leaves picture data out):

```console
$ oad diff app.oad.json app-small.oad.json
...
The picture hero is carried in app.oad.json and left out of app-small.oad.json; it is the same picture in both (the same digest), so only where its bytes are kept differs.
```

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
result as JSON. The digest of a definition leaves out the data of the
pictures it carries, so a file with its pictures and the same file without
them have one digest.

### `oad patch <file> --patch <patch.json>`

The editing command, for an agent or a person changing an existing app. It
applies the RFC 6902 patch in memory (`--patch -` reads it from standard
input), checks the result and prints a plain-language summary of the change.

- If the result fails its checks, nothing is written: the diagnostics are
  printed and the command exits 1.
- If the change widens what the app may do, nothing is written unless
  `--allow-wider` is given: the summary is printed with the changes that need
  consent, and the command exits 3. See [Consent](#consent-for-wider-changes).
- If the patch leaves the definition's `version` as it was, nothing is
  written unless `--keep-version` is given: the summary is printed with a
  line that says so, and the command exits 1. To give the change a version,
  the patch also replaces `/version`.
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
| `--approved-by person:<id>` | the person who agreed to a change that needs consent (with `--history` and `--allow-wider`) |
| `--keep-version` | record the change although the version is unchanged |
| `--json` | the outcome as one JSON document |
| `--registry <dir>` | also search `<dir>` (repeatable; see [How the registry is found](#how-the-registry-is-found)) |

#### History

With `--history`, the change is appended to the history sidecar beside the
output: `app.oad.json` has `app.oad.history.json` (the format is in
`spec/0.2/core.md`, section 16). Each entry holds the version, a UTC time,
who made the change, the intent, the patch and the digest of the result.

- A change that needs consent is recorded with the person who agreed to it,
  given as `--approved-by person:<id>`, in the entry's `approvedBy`. Only a
  person agrees to a change, so an agent id is refused, and such a change is
  not recorded without it. A change that needs no consent records no
  `approvedBy`.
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

#### Pictures

A file that carries pictures (its `assets` member, see
[`oad asset`](#oad-asset-action-file)) is taken apart as it is read: the
patch applies to the definition without the data of its pictures, and the
result is written with the picture of every asset still there, matched by
digest, so a picture follows an asset that a `move` renames. Nothing printed
and no history entry holds picture data: a printed definition leaves it out,
with a note on standard error, and a history that holds some (written by an
earlier tool) has it taken out of its entries when it is extended, which
leaves every digest it records as it was. A file whose picture data breaks
the rules is refused, with the name of the asset and what is wrong.

A patch that carries picture data, or reads or writes the `data` of an
asset, is refused with exit 1: `oad asset add` puts a picture in, after
reading its header and measuring it against what every host accepts. A
patch may add, change or remove an asset entry without `data`; when a
change leaves an asset without its picture in the file (a new digest, for
example), a note says so and how to put it in.

#### Carried copies

A file that carries copies of the apps it includes (its `included` member,
see [`oad pack`](#oad-pack-file)) is handled the same way: the patch and the
history work on the definition without the copies, and the result is written
with them unchanged, as the file's last member. A patch whose `path` or
`from` lies in `/included`, or that makes a document with that member, is
refused with exit 1; `oad pack` writes the copies and `oad unpack` takes them
out. When the result's copies no longer match its references (a copy no
reference reaches, or a reference no copy answers), one line says so and
names `oad pack <file> --in-place`; the list is not repaired by itself. The
same holds for `undo`, `upgrade` and the `oad asset` actions that rewrite a
file.

### `oad undo <file>`

Reverts the last entry of the history beside `<file>` and prints the summary
of the reversal. It takes `--out`, `--in-place`, `--dry-run`, `--json`,
`--registry` and `--allow-wider` as `patch` does. The first entry, which
records where the history starts, is never undone: there is nothing before
it.

Undoing can widen what the app may do (it can bring back a permission a
later edit removed, or remove a check a later edit added), so the consent
rule applies, for every kind of widening listed under
[Consent](#consent-for-wider-changes). A reversal that widens needs
`--allow-wider` and the person who agreed, `--approved-by person:<id>`, as a
widening `patch` recorded in a history does; without the approver nothing is
written or printed and the command exits 1. Such a reversal is recorded,
not erased: an entry is appended to the history with the patch that takes
the change back, the intent "Took back the change recorded for version
<version>: <its intent>", the author from `--by person:<id>` or
`--by agent:<id>` (required when the history is written) and the approver.
A reversal that widens nothing drops the last entry, and the shortened
history is written beside the output; `--by` and `--approved-by` are then
not recorded.

Pictures are kept as `patch` keeps them. Undoing a change that removed a
picture brings its entry back, but the history holds no picture data, so the
picture itself is back only when the file still carries the same bytes under
another name. Otherwise a note says so:

```console
$ oad undo app.oad.json --in-place
...
note: the asset hero is in app.oad.json without its picture; put it in with oad asset add app.oad.json hero <picture file> --replace, or from a folder of pictures with oad asset pack app.oad.json --from <folder>
```

### `oad upgrade <file>`

Rewrites an OAD 0.1 definition, catalog, design system or history as 0.2
where the change is mechanical, and lists what needs a decision. A document
that is already 0.2 is left alone (exit 0, and the command says so); any
other version is refused, and so is a signature, which covers the exact
content it signed: upgrade the document, then sign it again.

An upgrade never guesses, and never gives the app more reach than its 0.1
document had without saying so and without a person's yes. Each change
between 0.1 and 0.2 (`spec/0.2/changes.md`) falls in one of five groups:

- **Rewritten**, because one correct rewrite exists and it changes nothing
  about what the document means (what moving to the 0.2 core catalog lets
  a request cover is the next group):
  - the version marker (`oad`, `oadCatalog`, `oadDesign`, `oadHistory`) and
    a `$schema` that names the official 0.1 schema;
  - the range of the core catalog and of the default design system, when it
    selects their 0.1 line (`^0.1.x`, `~0.1.x`, `0.1.x`), becomes `^0.2.0`;
  - a request on the core `records` capability that includes `records.read`
    and has no `operations` is limited, with `operations`, to what its scopes
    covered in 0.1 (`list`, `get`, `changed`, plus `create`, `update` and
    `delete` for the write and delete scopes): in 0.2 `records.read` also
    covers `count` and `aggregate`, which the request never asked for;
  - in a catalog, a `requires` entry that names a core contract by catalog
    id (`org.openappdefinition.core:files`) is written through an alias
    (`core:files`), and the core catalog is declared in `uses` at `^0.2.0`.
- **Wider than before**: what a request covers under the 0.2 core catalog
  beyond what it covered under 0.1, with the request's JSON Pointer and one
  sentence each. The 0.1 core catalog is kept with this package and compared
  with the 0.2 one the way the change report compares any two versions of a
  catalog: a scope described as covering more, an operation or event a scope
  now covers, a request whose scopes are now all given by use (nobody is
  asked in advance), a different sensitivity, a lost `personal` trait,
  another new trait, and pricing that may now cost money. Between the two
  core catalogs that means a request on `scheduler.background` (the app now
  also refreshes its data on a schedule, answers events of its other
  capabilities and wakes itself while nobody has it open), on `files.read`
  (it now also covers photos and recordings taken, files the app saved and
  files other people shared), and a request whose scopes are all among
  `files.pick`, `files.read`, `files.save`, `media.camera`,
  `media.microphone` and `share.send`, which are now given by use. When
  there is at least one, nothing is written or printed unless a person
  approved with `--approved-by person:<id>`, and the command exits 3, as
  `patch` does for a change that needs consent.
- **Needs a decision**, listed with its JSON Pointer, what 0.2 requires and
  the choices, and never made by the upgrade:
  - a core catalog or design system range that is neither a 0.1 range nor
    one that 0.2.0 satisfies;
  - a sourced value with `refresh.every` and no `refresh.on`: 0.1 left open
    whether it was also read on open and on change, 0.2 says it is;
  - a `patch` with `where` whose `with` reads `item` or `index`: in 0.2 they
    name the element being patched, where in 0.1 they named the outer one.
    Each expression of the `with`, at any depth, is parsed, and only a name
    it reads freely counts (not one in a string, a map key, or a variable
    bound inside the expression); an expression that does not parse is
    listed as one that could not be read;
  - an included definition pinned by `digest`, and a `meta.derivedFrom`
    digest: both name 0.1 content, which changes when it is upgraded;
  - in a catalog, a `requires` entry naming another catalog by id: its
    version range cannot be known;
  - what the 0.2 checks report where 0.2 made a rule stricter: a local name
    that is now a root (`grants`, `output`; `name.shadowsRoot`), a direct
    write to shared state (`write.sharedDirect`), a step a visual handler may
    no longer hold (`view.handlerStep`), a confirmed action run without
    confirmation (`action.confirmBypassed`), a write to a flow's state field
    (`flow.fieldWrite`) and a write to a read-only value (`state.readonly`).
- **Good to know**, behaviour 0.2 states differently where nothing has to
  change: `user.id` read where `user.person.id` lets an agent act for the
  person (every expression is parsed, and one that does not parse is listed
  as such), a derived value computed from a sensitive one, directly or
  through other computed values or a part (now sensitive itself, so agents
  no longer read it, where 0.1 kept from agents only an entry marked
  sensitive; the upgrade does not add `"sensitive": false`), a control's
  conformance result for the 0.1 suite (kept as recorded), and a signature
  beside a file upgraded in place (it no longer matches).
- **Nothing to do**: every other change either adds something new or states
  behaviour that hosts carry out. Expressions 0.2 checks more strictly
  (static types, the pattern dialect, macros in method form) are reported by
  the 0.2 checks.

The result is then checked with the 0.2 checks and the diagnostics are
printed as `validate` prints them.

```console
$ oad upgrade word-game.oad.json --dry-run
Upgraded word-game.oad.json (definition) from OAD 0.1 to 0.2.

Rewritten:
  - /oad: the version marker oad is now "0.2"
  - /$schema: the $schema address names the 0.2 schema
  - /uses/catalogs/core/version: the core catalog is used at version ^0.2.0 (it was ^0.1.0)
  - /uses/design/version: the default design system is used at version ^0.2.0 (it was ^0.1.0)

Needs a decision:
  - /actions/shuffleTiles/steps/0/do/0/with: in 0.2, index in the with of a patch that has where names the element being patched; in 0.1 the with saw the outer index
      * if it meant the outer element, name it with as or indexAs where it is bound and use that name here
      * if it meant the element being patched, nothing changes

  warning trigger.noBackground at /rules/tick/when/every: without a grant on a background capability this rule runs only while a person has a surface of the app open; set foreground: true if that is intended

word-game.oad.json: the upgraded definition passes its 0.2 checks (0 errors, 1 warning); 1 decision open
Dry run: nothing was written.
```

| Option | Meaning |
| --- | --- |
| `--out <file>` | write the result to `<file>`, whatever remains open |
| `--in-place` | replace `<file>`, only when the result passes its checks with no decision open |
| `--dry-run` | list the changes and decisions, write nothing |
| `--by person:<id>` or `--by agent:<id>` | with `--in-place`, record the upgrade in the history beside the file (required when there is one) |
| `--approved-by person:<id>` | the person who agreed to what is wider than before; required to write or print a result that has any, and recorded in the history entry |
| `--json` | the rewrites, decisions, what is wider than before, notes and diagnostics as one JSON document (with the upgraded document when it is printed rather than written) |
| `--registry <dir>` | also search `<dir>` (repeatable; see [How the registry is found](#how-the-registry-is-found)) |

With neither `--out` nor `--in-place`, the upgraded document is printed on
standard output and the summary goes to standard error. The exit status is 3
when something is wider than before and no person approved (nothing is
written or printed, and the summary goes to standard output); otherwise 0
when the result passes its checks with no decision open, and 1 otherwise.

`--in-place` keeps the 0.1 file while a decision is open or the result fails
its checks (and so does `--out` when it names the input file itself, under
any spelling: through a link, in another letter case, or by another route): the 0.1 file is the only record of what an open decision is
about, and running `upgrade` on the 0.2 result only says it is already 0.2.
Printing and `--out` write the result whatever remains open, once any
widening is approved, since an open decision is about what the document
means and not about more reach; make the decisions there.

When a definition with a history beside it is upgraded in place, the history
is upgraded too (its entries, which record the 0.1 documents, are kept) and
the upgrade is appended as an entry with the intent "Upgraded from OAD 0.1 to
0.2", the author from `--by` and, when something was wider than before, the
approver from `--approved-by`, so the history still reproduces the file.
A history that does not reproduce the file is not extended, and the file is
not written.

A definition that carries pictures is upgraded without their data and
written with them, as `patch` does; a printed result and the history leave
the data out.

### `oad catalog <file> [<contract>]`

A readable summary of a catalog: its name, id and version and the catalogs
it uses, then its capability contracts, control contracts and types, one
line each, in name order. With a contract's name, that contract in full:

- for a capability, its traits, pricing, settings, scopes (with sensitivity
  and whether a scope is given by use: on every host when the core catalog
  marks it, and only on a host that trusts the catalog when another catalog
  does, any other host asking for it), operations (effect, scope, whether
  it is interactive, input fields, output and paging) and events;
- for a control, its props (type, required, default, bindable, and whether
  it loads content from the web), events, slots, children, role and keyboard.

The catalog is checked first and its diagnostics are printed as `validate`
prints them. A catalog that fails its checks is still summarized as far as
it can be, after a line that says so, and the command exits 1. A name that
is not a contract of the catalog is an error that lists the names there are.
`--json` prints the same as one JSON document; `--registry <dir>` adds a
folder to search for the catalogs it uses.

```console
$ oad catalog catalogs/core/core.oadcatalog.json location
location: capability contract of org.openappdefinition.core 0.2.0
Find where the device is right now, once per request. A grant can be limited to approximate positions with a where condition on precision.
Traits: personal
Pricing: not stated
Settings: none
Scopes:
  location.current: See where your device is when the app asks. Sensitivity: high. Asked of a person before it is used.
Operations:
  current: Get the device's current position.
    Effect: read (only reads). Scope: location.current.
    Input:
      maxAge (duration, optional): Accept a recently known position up to this old instead of measuring again.
      precision (one of "approximate", "precise", optional, default "approximate"): approximate is accurate to roughly a neighborhood; precise is as exact as the device allows.
    Output: GeoPoint
Events: none
```

### `oad asset <action> <file>`

An app can carry its own pictures inside its one file, in its `assets`
member: a PNG, JPEG, WebP or GIF of at most 4096 pixels on each side, under
a name. The app refers to a picture as `asset:<name>`, for example as the
`source` of an image control. `oad asset` puts pictures in, takes them out
and lists them. Nothing in it reaches the network, and no output shows
picture data.

The whole way, from a picture on this computer to an app that shows it:

```console
$ oad asset add app.oad.json hero photo.jpg --credit "Photo by Ada Example, CC BY 4.0"
Added the picture hero to app.oad.json: a JPEG picture of 640 by 480 pixels, 1,340 bytes (1.4 KB).
The app refers to it as "source": "asset:hero", in the props of an image control.
```

Then, in a view of `app.oad.json`:

```json
{ "control": "core:image", "props": { "source": "asset:hero", "alt": "The harbor at dawn" } }
```

```console
$ oad validate app.oad.json
app.oad.json: definition passes (0 errors, 0 warnings)
```

| Action | What it does |
| --- | --- |
| `add <file> <name> <picture file>` | Reads the picture (a regular file, or a symbolic link to one; at most 786,432 bytes are read, or on a Mac 50 MB) and puts it into `<file>` under `<name>`, with its type, digest, width and height read from its header. Says the name, type, pixels and size, and how the app refers to it. The path of the picture file is never written into the app, and neither is the place where a photo was taken: the GPS data of its EXIF and XMP metadata is removed before the digest is taken, and a line says so. On a Mac, a picture that does not fit (more bytes or pixels than below, or a HEIC) is first made smaller with `/usr/bin/sips`, and the first line says from what size to what size; `--no-shrink` refuses it instead. |
| `remove <file> <name>` | Takes the picture out. As with `oad patch`, nothing is written when the result fails its checks, for example when a control still refers to `asset:<name>`; the diagnostics say where. |
| `list <file>` | Each picture: name, type, pixels, size (or that its picture is not in this file), credit and source; then the number of pictures, the size of their data together, the largest picture and the size of the definition without picture data, each against what every host accepts. |
| `unpack <file>` | Writes the definition without picture data. With `--to <folder>`, each picture is first written into the folder as `<name>.png`, `.jpg`, `.webp` or `.gif` (the folder is made when missing). The digest of the definition does not change. |
| `clean <file> [<name>...]` | Removes the place where they were taken from the pictures the file carries (all, or those named): the GPS data of their EXIF and XMP metadata, and nothing else. Each cleaned entry gets the digest of its new bytes, and each picture gets one line that says what was done. With `--out <file>` the result is written there and `<file>` is left as it is; otherwise the change is recorded in the history beside the file, as `add` records one. `validate` and `list` warn about a carried picture that holds such a place, naming this command. |
| `pack <file> --from <folder>` | Puts back the picture of every asset that has none in the file, from the regular files of the folder (not below it, no symbolic links, at most 1,000 files, each at most 786,432 bytes), matched by digest whatever the files are called. Says which were put in and which are still missing. |

`add` refuses, with exit 1 unless the arguments themselves are wrong (exit
2), and writes nothing:

- a name that is not an asset name (a lowercase letter, then letters and
  digits, at most 64 characters, not `true`, `false`, `null` or `in`);
- a name already in use, unless `--replace` is given (the new picture then
  takes the old one's place, with its own credit and source);
- bytes that are not a PNG, JPEG, WebP or GIF picture, whatever the file is
  called;
- a picture beyond what every host accepts: more than 786,432 bytes (whose
  base64 is 1,048,576 characters) or more than 4096 pixels on a side, or a
  HEIC, unless it is made to fit on a Mac (a photo becomes a JPEG of at most
  2048 pixels on its longer side, then smaller steps of 1600, 1280, 1024 and
  800 until it fits; a PNG stays a PNG while it fits at 1024, and one with
  an alpha channel that does not is refused rather than flattened; an
  animated GIF is never changed);
- a picture that would take the file beyond what every host accepts: more
  than 64 pictures, or more than 2,621,440 characters of base64 for all of
  them together. A file already beyond a size is not refused for staying
  there, only for going further.

```console
$ oad asset add app.oad.json big huge.png --no-shrink
oad: huge.png: the picture is 768.1 KB, more than the 768 KB (786432 bytes) one picture may have; making pictures smaller is turned off for these tools; nothing was written: make it smaller first, such as 2048 pixels on its longer side as a JPEG, which fits
```

`unpack` without `--out` rewrites `<file>` itself, and the pictures would be
thrown away, so it is refused unless `--to <folder>` keeps them or
`--discard` says to throw them away. A picture already in the folder is
replaced only with `--force`. `unpack --to` followed by `pack --from` gives
back the same file, byte for byte when `oad` wrote it (the data goes back as
the last member of each entry, and `assets` stays the last member of the
file), and otherwise the same digest and pictures in the form `oad` writes.

```sh
oad asset unpack app.oad.json --to pictures   # edit with small files and short diffs
oad asset pack app.oad.json --from pictures   # put the pictures back before sharing
```

`pack` exits 0 when every asset then has its picture in the file, and 1 when
some are still without one, as `validate` exits 1 when the input has a
problem; it writes what it found either way, and nothing when it found
nothing.

A file is rewritten as `patch` writes one: atomically, indented by two
spaces, with `assets` as its last member, so the long text of the pictures
comes after everything a person reads. `add` and `remove` change the
definition, so when a history is beside the file they record the change in
it (`--by` is then required, and the history holds no picture data);
`unpack` and `pack` change only where the bytes are kept, which leaves the
digest of the definition, and so the history, as it is.

| Option | Meaning |
| --- | --- |
| `--credit <text>` | `add`: one line of at most 300 characters that credits the author and the license |
| `--source <address>` | `add`: the `http` or `https` address the picture came from, recorded for people and never loaded |
| `--replace` | `add`: put the picture in place of the one of that name |
| `--by person:<id>` or `--by agent:<id>` | `add`, `remove`: who made the change, for the history beside the file (required when there is one) |
| `--intent <text>` | `add`, `remove`: the request that led to the change (default: what was done) |
| `--to <folder>` | `unpack`: write the pictures into `<folder>` |
| `--force` | `unpack`: replace pictures already in the folder |
| `--discard` | `unpack`: rewrite `<file>` without its pictures and keep them nowhere |
| `--from <folder>` | `pack`: the folder that holds the pictures |
| `--out <file>` | `unpack`, `pack`: write the result to `<file>` instead of rewriting `<file>` |
| `--registry <dir>` | `remove`: also search `<dir>` (repeatable; see [How the registry is found](#how-the-registry-is-found)) |
| `--json` | `list`: the list as one JSON document |

### `oad pack <file>`

An app can include other apps as parts, and name a design system. The file a
person hands over should open alone, so it can carry copies of what the app
includes in a top-level member, `included`. `oad pack` writes that file: the
definitions the app's parts use, the parts of those, and the design systems
they name, found as every command finds them, relative `source` hints
included (see [How the registry is found](#how-the-registry-is-found)).
The format's own documents, such as the default design system, are never
carried: every host has them. Catalogs
are not carried either: a catalog names what a host itself provides, so the
last line names the catalogs a host needs to open the file, and a note names
a design system that was not found and so is not carried.

```console
$ oad pack examples/trip-planner/trip-planner.oad.json --out trip-planner-to-share.oad.json
Wrote trip-planner-to-share.oad.json: the app and the app it includes.
  com.example.trip-savings 1.0.0  from examples/trip-savings/trip-savings.oad.json
The file opens alone where the host has the catalog it uses, which no file carries (com.example.finance); its digest is the app's (sha256-sEC0LBXht69_-jOI07J3oo0_j0NZAbOv_0sMneY7ogk).
$ oad validate trip-planner-to-share.oad.json --registry examples/catalogs
trip-planner-to-share.oad.json: carried in the file: com.example.trip-savings 1.0.0 at /included/0
trip-planner-to-share.oad.json: definition passes (0 errors, 0 warnings)
```

Nothing else in the app changes, so the file has the app's digest: a pin, a
history and a grant given for the app hold for both forms. The copies come
after everything a person reads, each with the pictures its own file
carries, in a fixed order, so the same app is written as the same bytes.

- `--out <file>` writes the file. The default never writes over `<file>`: a
  file that carries copies answers its references from them, so in the
  folder where its parts are built the next edit of a part would seem to do
  nothing. `--in-place` writes over it when asked for by name, and the
  command then says so; `--out` that names `<file>` itself is refused.
  `--dry-run` says what the file would hold and writes nothing.
- A file that already carries copies is written again from what its
  references reach now, looked up among its own copies first: a copy it
  carries wins over a file of a folder, also when that file was edited
  since, and a line says so; a copy nothing reaches is dropped, with a line.
  `--fresh` leaves the copies aside and takes everything from the folders.
- Nothing is written, and the reasons are printed, when a reference does not
  resolve (which, and where it is written), when two different documents
  claim one id and version (both, by digest, and where each came from), when
  the app includes more apps than `--max-included` allows or the copies
  would be beyond the size of one definition (which size, by how much), and
  when the app fails its checks.
- A picture of a part whose bytes are not in the part's own file is named in
  a note; the file is written without it.

| Option | Meaning |
| --- | --- |
| `--out <file>` | write the file to `<file>`, never `<file>` itself |
| `--in-place` | write it over `<file>` |
| `--dry-run` | say what the file would hold, write nothing |
| `--fresh` | take every copy from the folders, not from the copies the file carries |
| `--max-included <n>` | the most apps the app may include in all, counting the parts of its parts once each (0 to 1024, default 16) |
| `--registry <dir>` | also search `<dir>` (repeatable; see [How the registry is found](#how-the-registry-is-found)) |
| `--json` | what the file holds, where each copy came from, and what was dropped, as one JSON document |

### `oad unpack <file> --out <folder>`

Takes the one file apart, for going on building with separate files. It is
the only step that does: no command takes a file apart by itself.

```console
$ oad unpack trip-planner-to-share.oad.json --out trip-planner
Wrote trip-planner/trip-planner-to-share.oad.json: the app, without the copies it carried.
Wrote trip-planner/com.example.trip-savings-1.0.0.oad.json: com.example.trip-savings 1.0.0.
oad pack trip-planner/trip-planner-to-share.oad.json --out <file> writes the one file again.
```

Into `<folder>`, made when missing, it writes the app without `included`
under the name of `<file>`, and each copy as a file of its own, with the
pictures it carried. A definition is named `<id>-<version>.oad.json` and a
design system `<id>-<version>.oaddesign.json`. The id is a claim of the file,
so it never chooses where a file goes: every character other than an ASCII
letter, a digit, `.`, `-` or `_` is written `_`, as is each dot of a run of
dots; a name that would begin with `.` or `-`, or whose first piece is a
name of the system such as `con` or `nul`, gets `_` in front; a name longer
than 100 characters is cut and ended with part of the copy's digest; and two
names that differ only in letter case get `-2`, `-3`.

- All or nothing: the file must pass `oad validate`, and everything is
  checked before anything is written.
- It never writes over other content. A document of the same kind, id and
  version already directly in the folder, under any name, is kept when it is the same
  content: the same digest, the bytes of every picture the copy holds, and
  no copies of its own. A digest covers neither the bytes of pictures nor
  `included`, so a document with the same digest that is without a picture
  the copy holds, or that carries copies of its own (and answers its
  references from them), is other content too. With other content the step
  is refused and says what differs (the digests, which pictures the folder's
  document is without, or that it carries copies of its own), unless
  `--keep-existing` keeps the folder's; the line for it then says the app
  runs with it, and what that means (which pictures are not in it, or that
  it answers its references from the copies it carries). A file name taken
  by something else is refused. When `<file>` lies in `<folder>`, it is
  written again without its copies: the same definition, with the same
  digest.
- Before it writes, it lists the other apps directly in the folder that would resolve
  to a copy it is about to add (they resolve to nothing now, or to a lower
  version), and writes nothing unless `--yes` is given; the exit status is
  then 3.
- Without its copies the app resolves its references where every command
  looks: the folder, a `catalogs` folder beside it, each `--registry`
  folder and relative `source` hints (see
  [How the registry is found](#how-the-registry-is-found)). When a
  reference of the app, or of a part as it then resolves, resolves to something other than the copy the
  file carried (a higher version that fits, already in the folder), a note
  says so, one line for each such reference, and the copy is still written
  as a file of its own:

  ```console
  note: the reference to com.example.trip-savings ^1.0.0 at /uses/definitions/savings of the app now resolves to 1.3.0 in trip-planner/savings-1.3.0.oad.json, a higher version that fits, not to the copy 1.2.0 the file carried, so the app runs with that one
  ```

  A reference that resolves to a document kept with `--keep-existing` gets
  no note: the line for that document already says it.
- `oad pack` of the unpacked app, from that folder, gives back the same
  bytes as `oad pack` of the original file.

| Option | Meaning |
| --- | --- |
| `--out <folder>` | the folder to write into (required) |
| `--keep-existing` | keep a document of the folder with the same id and version and other content, in place of the copy |
| `--yes` | write although other apps of the folder would resolve to a copy written here |
| `--registry <dir>` | also search `<dir>` when the file is checked (repeatable; see [How the registry is found](#how-the-registry-is-found)) |
| `--json` | what was written and kept as one JSON document |

With `--json` the outcome has `written`, `kept` and, when there are any,
`affected` (the other apps of the folder) and `resolvesElsewhere` (each
reference the note above names: `kind`, `id`, `range`, `pointer`, `in` for
a part's reference, `carried`, the version of the copy, and `resolvesTo`
with `version`, `digest` and `path`). A document kept with
`--keep-existing`, and the reason a refusal gives for one, have `differs`:
`digest` (the folder's, when it is another), `missingPictures` (the assets
whose picture it is without) or `carriesCopies`.

### `oad run <file>`

Starts the app and prints its name, the address to open and how to stop it.
One instance of the app is shared by its people, each at an address of their
own, and an agent can work beside them. The first person is the owner, who
answers what the app asks for; the others are members. Runs until
interrupted (Ctrl+C), then closes the app, waiting up to 5 seconds for work
it is doing to finish (a rule a wake set off, a code module, a call of a
service), and exits 0; a second Ctrl+C stops without waiting (status 130).

An address is that person's key: whoever has it uses the app as them, so
give each address only to its person, and never to an agent. Addresses are
printed on standard output only, never into a file or the log, and every run
gives new ones.

With no option about people the app runs for one owner, `local-user`, named
You (`--as <id>` names another). `--person` names the people one by one,
`--people <file>` reads them from a JSON file, and the two do not mix with
each other or with `--as`. Whatever the host refuses about a person (an id
it does not accept, the same id twice, too many people or devices) is
refused with the host's own message.

Whoever sets the app up in a data directory stays its owner there: a later
run that names someone else first, or gives the owner other roles than they
were given then, is refused. A member's roles are among the owner's, since a
member's access is given from the owner's own: leave the owner's roles out,
so that the owner holds every role, or give the owner the members' roles
too. When several people share an app that has optional permissions, the
owner sees them on the one sheet as the app is set up, as switches that
start off, since no member can answer them. A person who closes the sheet
without answering has decided nothing and is asked again.

The purchase approval example, shared by three people. Dmitri Holt is the
owner: he sets the app up and holds every role, `finance` among them. In the
sample directory beside the definition Marisol Vega manages both Dmitri
and Sam Ortiz. Sam Ortiz asks to buy something.

```console
$ oad run examples/purchase-approval/purchase-approval.oad.json --person 'u-0177:Dmitri Holt' --person 'u-0412:Marisol Vega' --person 'u-0388:Sam Ortiz'
Running Purchase approvals for 3 people. Each opens their own address:
  Dmitri Holt (owner)  http://127.0.0.1:<port>/<token>/
  Marisol Vega         http://127.0.0.1:<port>/<token>/
  Sam Ortiz            http://127.0.0.1:<port>/<token>/
Press Ctrl+C to stop.
```

- Dmitri allows what the app asks for, then sees Finance, where he gives the
  last decision on approved requests and sets the approval limit.
- Marisol finds requests over the limit under "Waiting for your decision"
  and approves, sends back or declines them.
- Sam files requests under "Your requests" and follows where each stands.

Members wait on a calm page until the owner has set the app up. The ports
and tokens change on every run. Once Dmitri has allowed the app to run the
three-day escalation while nobody has it open, the app keeps running after
the last page closes, and says so once:

```text
No page is open, and the app keeps running because it was allowed to work in the background. Press Ctrl+C to stop it.
```

The expense example with an agent beside you. The agent acts for the owner
(`--agent-for <id>` names another of the people), and the configuration
holds its access token, printed once and kept out of the log:

```console
$ oad run examples/expense-agent/expense-agent.oad.json --agent
Running Expense filing.
Open http://127.0.0.1:<port>/<token>/
Agent acting for You: http://127.0.0.1:<port>/mcp
MCP client configuration (it holds the agent's access token; keep it private):
{
  "mcpServers": {
    "expense-agent": {
      "type": "http",
      "url": "http://127.0.0.1:<port>/mcp",
      "headers": {
        "Authorization": "Bearer <token>"
      }
    }
  }
}
Press Ctrl+C to stop.
```

Everything else the host says (the data directory it created, the
permissions it is asking for, pages and agents connecting, errors) follows
on standard error, one line each.

So does a part of a screen sent to a page that could not be drawn as the
app gives it: a prop, a `when` or a view title that could not be evaluated.
Such a problem is said once, in a line that starts with `problem:`, when it
is first seen in this start, with where it is (the pointer, and the node's
label where the definition gives one in plain words) and why, in the words
of the presenter, which name no value of the app's state. While it lasts it
is counted, not repeated: at most one more line a minute, with how many of
the screens sent in that minute had it, and none once a minute passes
without it. When the app stops, a problem still counted gets its last
count. At most 20 distinct problems are followed in one start; the screens
that have others are counted together, in lines of their own.

```console
problem: "Game screen" at /surfaces/visual/views/home/body/children/1: the prop "scene" could not be evaluated, as it needed more than the budget of cost units one expression may use; it is left out (view.expression); while it lasts, it is counted once a minute
problem: "Game screen" at /surfaces/visual/views/home/body/children/1: the same again on 212 of the 479 screens sent in the minute after its first line
```

`oad validate --costs` finds an expression near its budget before the app
runs (see [What the expressions cost](#what-the-expressions-cost)).

| Option | Meaning |
| --- | --- |
| `--sample <file>` / `--no-sample` | sample document for scripted providers (default: `sample-data.json` beside the definition, when present) |
| `--registry <dir>` | also search `<dir>` (repeatable; see [How the registry is found](#how-the-registry-is-found)) |
| `--data <dir>` | where state, grants and the audit log live (default `.oad` in the working directory) |
| `--as <id>` | the id of the owner, when nobody else shares the app |
| `--person <id>[:<name>[:<role,role>]]` | one of the people, the owner first (repeatable). The name defaults to the id; a member holds the roles listed and none by default, and they must be among the owner's; the owner holds every role unless roles are listed. A name with a colon goes in a `--people` file |
| `--people <file>` | the people from a JSON file holding the host's list, `[{ "id", "name", "roles"?, "devices"? }]`, the owner first; `devices` gives a person an address for each device |
| `--roles <a,b>` | the owner's roles, fewer than every role the definition declares (with `--as` or no option about people) |
| `--config <alias.field>=<value>` | configuration of a capability that the definition leaves out (`part.alias.field` for a part's own). The value is JSON when it reads as JSON and text otherwise. Repeatable, once per field |
| `--without <alias>` | leave this capability unbound, as on a device that lacks it (repeatable; `part.alias` for a part's own); leaving out a required one stops the app from opening |
| `--max-included <n>` | the most apps the app may include in all, counting the parts of its parts once each, carried in the file or found (0 to 1024, default 16); an app beyond it is refused with the number in force |
| `--port <n>` | port to listen on |
| `--agent` | also serve an agent acting for the owner |
| `--agent-for <id>` | serve an agent acting for this person (implies `--agent`) |
| `--agent-tools a,b`, `--agent-resources x,y` | only these tools and resources (with an agent) |
| `--dev` | show the developer part of App info: the resolution report and the log |
| `--open` | open the owner's address in the default browser |
| `--offline` | start with no network connection: `env.online` is false and every service the app reaches fails as unreachable, while device capabilities keep working |
| `--language <tag,tag>` | the languages of the person who runs it, in order of preference (`ar-EG,en`): an app that carries its texts in several languages is shown in the one chosen from them in the terminal and on a page that says none of its own (default: this computer's locale). A page in a browser says its browser's languages; an agent always reads the app's default language. Also taken by `oad approve` and `oad look` |
| `--watch` | watch the definition and the sample document, and start the new version at the same addresses when they change (see below) |

The colour mode follows the system's setting; `--mode` is no longer taken,
and a command that gives it stops with a line that says so.

#### Watching the files

With `--watch` the command watches the definition file and the sample
document in use (`sample-data.json` beside the definition unless `--sample`
names another or `--no-sample` is given). Changes that come together count
once, and an editor that saves by renaming a new file over the old one is
seen too, also when the definition is given through a symbolic link: the
folder the file really is in is watched, and so is the folder of the link,
so that the link pointed at another file is seen as well. A change made
while the
command starts, after it first read the files and before it watches them,
is not missed. The new version starts in place of the running one, in the
same process and on the same listener (the host's `replaces`): the port is
never free in between, the addresses and the agent's token stay as they
are, and nothing about them is written anywhere. Each change is read and
checked before the running app is touched:

- It fails its checks: the diagnostics are printed as `oad validate` prints
  them, then `The app keeps running the version it ran.` Nothing is stopped.
- The definition's `id` changed: one line says that it now describes another
  app and that the command must be started again to run it. Nothing is
  stopped.
- Nothing that matters changed (the same definition digest and the same
  sample document): nothing happens.
- Otherwise the summary of the change is printed as `oad diff` prints it
  (when the definition changed), and the host is asked to start the new
  version in place of the running app. It checks everything that could
  refuse the start first (the files as it reads them, the people and their
  roles, the agent, the limits, and what the instance in the data directory
  admits). When it refuses, its words are printed, then `The app keeps
  running the version it ran.` Nothing is stopped.
- When it accepts, the running app closes as on Ctrl+C (work it is doing is
  waited for and the last save is made) while the listener stays bound, the
  new version serves at once, and one line says which version now runs:
  `Now running <name> <version> at the same addresses.` A person whose
  address is new (one added to the people, say) has it printed after
  `These addresses are new:`, as at a first start. Every open page says
  `Updating. This page opens again by itself.` and loads the new version
  once it is served. A person dismissed during the run is not admitted
  again until the command is started again.
- A change that comes within 1.5 seconds after a new version started in
  place waits until those 1.5 seconds have passed, so that the open pages
  finish loading the new version before the listener pauses again; changes
  that come meanwhile count once, and the files are read again when the wait
  is over, so the newest content is what starts. A first start, a start after
  a failure and Ctrl+C never wait.

When the new version cannot start after the running app closed (the disk
failed, say), the reason is printed (`oad: the new version could not start
after the app closed: ...`), then `The app is not running; the next change to
its files starts it again, at new addresses.` The command keeps watching, and
the next change starts the app anew as a first start does: on the port given
with `--port`, or otherwise on any free port, since a port that was free for
a while may be held by another program by then. Every address is new then,
since the old ones stopped working, so they are printed after
`Now running <name> <version>. Its addresses are new, since the earlier ones
stopped working:`. Everything the watching says goes to standard error, and
the addresses to standard output. Ctrl+C stops the watching and closes the
app as without it; during a replacement it lets the running app close and
starts nothing in its place.

What needs a person's consent is not decided here: the runtime withdraws a
permission whose request changed, and the owner is asked again in the page;
a permission nobody is asked for (a code module, or a service this host keeps
inside the app) is given again without asking.
The summary in the terminal is for the person watching it. The new version is
the owner's next load of the instance (see "Update" in the runtime's README):
the host makes that load as the new version starts, so a changed permission waits
for the owner's page, and members see that the app is not set up yet until
the owner has answered; an app allowed to run with nobody present starts
again with no session, and its owner is updated only when they open their
page.

```console
$ oad run examples/word-game/word-game.oad.json --watch
Running Word builder.
Open http://127.0.0.1:<port>/<token>/
Press Ctrl+C to stop.
Watching examples/word-game/word-game.oad.json and examples/word-game/sample-data.json: a change starts the new version at the same addresses.
```

### `oad serve-mcp <file>`

Serves the agent surface over standard input and output, for an MCP client
that starts the command itself. The agent acts for the owner (`--as`), with
what the owner allowed earlier with `oad run` or `oad approve`; a required
permission nobody allowed stops it from starting, with a message that says
to approve it first. Standard output carries only the protocol; everything
the command says goes to standard error. Takes the source options of `run`
(`--sample`, `--no-sample`, `--registry`, `--data`, `--as`, `--roles`,
`--config`, `--without`, `--max-included`) and `--agent-tools`, `--agent-resources`,
`--confirm refuse|elicit` and `--approve-all` (for testing only; it prints a
warning).

### `oad approve <file>`

Shows everything the app asks for, its optional requests included, as one
short summary on standard error and reads one answer: `yes` allows all of it
(`allow`, when something deserves a closer look), and anything else allows
nothing, so the next `oad approve` asks again. The decisions are kept in the data
directory for `oad run` and `oad serve-mcp`. Standard output holds one line
that says whether the app can now open, or with `--json` the result
(`ok`, and the requests `granted`, `declined` and `missing`, the last being
those not asked because what they need is not available here). Takes the
source options of `run`, `--approve-all` (for testing only) and `--json`.

| Status | Meaning |
| --- | --- |
| 0 | the app can open: everything it needs is allowed |
| 1 | the app cannot open yet: something it needs was not allowed or is not available here, or the app could not be read |
| 2 | the command was used wrongly |

### `oad author`

Serves the tools a model uses to write apps for a person and run them, over
standard input and output, for an MCP client that starts the command itself,
such as the Claude desktop app. The tools are those of the authoring
package (`guide`, `create_app`, `change_app`, `add_asset`, `look_at_app`,
`read_app`, `open_app`, `list_apps`, `undo_change` and `read_use_report`).
Each app is a folder in the drafts
folder (`--drafts <dir>`; by default `oad-drafts` in your home folder, made
readable by you only when it does not exist), and nothing outside that folder
is read but the core catalog. Standard output carries only the protocol;
everything the command says goes to standard error. It stops when its input
ends or on an interruption, and closes every app it runs. `--max-included <n>`
sets the most apps one app may include in all, counting the parts of its
parts once each (0 to 1024, default 16). `--max-acts <n>` sets the most acts
one `look_at_app` does (1 to 1000, default 100): the tool's description and
its input say the number in force, and more acts are refused with words that
name the option. Each look still starts from the app's first state and keeps
its own time limit.

What an app may reach outside itself is allowed by you, in the app's page,
and by nobody else: no tool answers a permission or approves one in advance.

For a client that draws pages under tool calls, the tools that create,
change, take back or open an app also show it in the chat. Where the client
passes on the calls of that page, the chat shows the app itself, running on
this computer, and what the app saves is kept in the drafts folder; where it
does not, the chat shows a preview of the app on its sample data that keeps
nothing. The app is opened in your browser when you ask for it. For such a
client the tools also include four that only the app's page calls
(`app_view`, `app_answer`, `app_file` and `app_open_in_browser`).
`--no-screen` turns that off for every client, and the tools then answer in
text only: each app they create is started and its address given, as for a
client that draws nothing.

`--max-definition-bytes <n>` sets the largest app definition the tools take,
in bytes as compact JSON: by default 2621440 (2.5 MB), the size every host
accepts. A lower number refuses more; a higher one takes more, and the bounds
of patches, files and histories follow it.

`add_asset` adds a picture to an app, which then carries it in its own file:
from a file on this computer, from base64 the model made, or from an https
address. `--no-fetch` switches fetching from the web off, so a picture is
added from a file or as data only. `--fetch-hosts <a,b,...|any>` sets the
hosts it fetches from, separated by commas, where a name that starts with a
dot takes every host under it, or `any` for every public host; by default
`upload.wikimedia.org`, `thumb.wikimedia.org`, `images.unsplash.com`,
`images.pexels.com` and `cdn.pixabay.com`, libraries of pictures that are free
to reuse. `--fetch-user-agent <text>` sets the `User-Agent` a fetch sends in
place of the tools' own, 1 to 200 characters from space to tilde. A fetch only
ever goes to a public `https` address on a listed host, redirects included,
and sends nothing of yours. `--print-config` keeps each of these flags in the
entry it prints.

`oad author --print-config [--drafts <dir>]` prints, instead of serving, the
entry for an MCP client's configuration, with the absolute paths of this
node and of the command:

```json
{
  "mcpServers": {
    "oad-author": {
      "command": "/usr/local/bin/node",
      "args": ["/path/to/OpenAppDefinition/packages/cli/bin/oad.js", "author"]
    }
  }
}
```

and, on standard error, where the Claude desktop app keeps that file on this
platform (`~/Library/Application Support/Claude/claude_desktop_config.json`
on macOS, `%APPDATA%\Claude\claude_desktop_config.json` on Windows). Add the
entry to its `mcpServers` and restart the app.

### `oad guide [<topic>]`

Prints a topic of the guide for writing an app, as Markdown. With no topic it
lists the topics, one per line with what each covers, and then the example
apps. `--example <name>` prints the whole definition of an example, and with
`--sample` its sample document instead (status 1 for an example without
one). An unknown topic or example prints the list on standard error, with
status 2.

### `oad look <file>`

Opens the app as a person would see it, without a browser and without
reaching anything real, and prints what they would see: whose screen it is,
what the app asks to be allowed (every request is allowed, except those
declined), its sections, what it keeps and for whom, each screen with its
problem lines, and notes.

```console
$ oad look water.oad.json --press "I drank a glass"
```

Options: `--sample <file>` and `--no-sample` (the sample document that
answers for services; by default `sample-data.json` beside the definition),
`--registry <dir>` (repeatable), `--as <id>` (whose screen to look at),
`--person <id>[:<name>[:<role,role>]]` (repeatable, as `run` takes it; the
owner first), `--decline <key>` (repeatable), `--acts <file>` (a JSON list of
acts, such as `[{ "press": "Add" }, { "set": "Amount", "value": 5 }]`; `-`
reads it from standard input; the acts are `section`, `press`, `set`,
`select`, `paint`, `back`, `answer`, `as` and `wait`, each described in the
README of the authoring package), `--press <name>` and `--section <name>`
(shorthands that add one act each, after those of `--acts`, in the order
given), `--now <time>`, `--show <all|last>` (every screen printed whole, the
default, or only the last, each one before it as a line), `--language
<tag,tag>` (the languages of the person looked as, in order of preference,
read and refused as `run` reads them: an app that carries its texts in
several languages is shown in the one chosen from them; by default in its
language for the look's locale, `en-US`, else in its default), `--max-included
<n>` (the most apps the app may include in all, as `run` takes it), `--max-acts
<n>` (the most acts the look does, 1 to 1000, default 100; acts beyond it are
not tried, and a note says so) and `--json`. The
status is 0 when the app opened and no screen had a problem line, and 1
otherwise.

## Exit status

| Status | Meaning |
| --- | --- |
| 0 | success |
| 1 | the input has problems: a document fails its checks, a patch does not apply, a digest does not match, a history does not reproduce the file |
| 2 | the command was used wrongly: unknown option, missing value, missing file, a file that cannot be read or written; for `run`, `serve-mcp` and `approve` also what the host refuses at start (`host.options`, `host.data`): configuration the app does not declare, people or roles that do not fit, a data directory that another owner or other roles set up, or data an earlier version wrote, each printed as one line in the host's words |
| 3 | a change needs consent that was not given |

## Consent for wider changes

`oad patch` and `oad undo` compare the definition before and after the change
(through `explainChange` in `@openappdefinition/inspect`). A change needs
consent when the change report marks it as widening what the app may touch
or loosening a check, or as adding or changing an action outside the app,
even inside permissions the app already has. Among them:

- a new permission, a wider scope or list of operations, a removed or
  rewritten condition, a higher rate, a longer duration, a request made
  required;
- a removed or loosened check on who or what may act: an action's `allow`,
  its confirmation, a `require` entry, or a `fail` in its steps that no
  longer refuses under the same conditions; the same for a process move;
- a process that may do more: a new move, a move that leads elsewhere, a
  timed move that comes sooner, or a move or a stage's `enter` or `exit`
  that now runs an action, calls a capability, sends to a process or raises
  an event it did not before;
- more given to agents, a value no longer sensitive or internal, a value
  newly shared with everyone who uses the app;
- a new or changed outside action: a capability call, a value fetched from a
  service more often or more widely, new code, a new web origin, a control
  prop that now loads content from the web;
- a change in a catalog the app uses, which can widen a request whose words
  did not change: a capability that is no longer answered by each person for
  themselves (it lost `personal`, so one answer from the owner covers
  everyone), a scope described differently, a scope now given by use, a
  higher sensitivity, new operations or events, and a service that is now
  marked as paid or as charging by use.

A definition that fails its checks before the change cannot be compared
reliably, so a change to it needs consent too.

Without `--allow-wider`, such a change is neither written nor printed (printed
output could be redirected into the file), and the command exits 3 with the
list of changes that need consent. The point is that an editing agent cannot
quietly give an app more reach: the flag has to appear in a command that a
person reviewed and approved, which is a step a person sees.

## How the registry is found

Every command that resolves the references of a document (`validate`,
`explain`, `diff`, `manifest`, `patch`, `undo`, `upgrade`, `asset remove`,
`catalog`, `pack`, `unpack`, and the check `run --watch` makes before each
start) finds catalogs, design systems and included definitions the same way,
in this order:

0. for an included definition or a design system, the copies the file
   carries in `included` (see [`oad pack`](#oad-pack-file)); when one fits,
   nothing else is searched for that reference;

1. the core catalog and default design system shipped in `catalogs/core`;
2. the files directly in the definition's own folder, not the folders below
   it, whose names do not begin with a dot;
3. a `catalogs` folder beside the definition's folder, when there is one
   (for `examples/trip-savings/trip-savings.oad.json`, that is
   `examples/catalogs`), with the folders below it;
4. each `--registry <dir>`, in the order given, with the folders below it;
5. the file named by the relative `source` hint of each reference of
   `uses.definitions` that no carried copy answers: a path that ends in
   `.oad.json`, read relative to the folder of the document that holds the
   hint, never an address and never an absolute path. The hints of a
   definition found this way are followed too, at most 32 files in all.

A document of a folder replaces one with the same kind, id and version from
an earlier place. A hint adds a document only when nothing found before it
has the same kind, `id` and version: what a folder or a registry directory
holds is never replaced by what a hint names, and the hints of a file passed
over are not followed. A hint that names another version of that `id` adds
it, and the highest version that fits a reference is used. Nothing is said
when a hint's file is passed over this way; `oad pack` names the file each
copy came from, which is then the folder's. Below a `catalogs` folder and a
`--registry` folder, folders named `node_modules` and folders whose names
start with a dot are not searched. Files of the folders that cannot be read or are
not OAD documents are reported on standard error and skipped, except a file
named on the command line, whose own diagnostics say what is wrong with it.
A hint is only a hint: a file it names that is not there, cannot be read or
holds another app is passed over without a message of its own, and the
reference is left to the folders. `oad look` has a rule of its own: it
follows a hint only when it stays inside the app's folder. No command that
resolves references reads the definition from standard input, so a hint is
always read against the folder of a file. `run`, `serve-mcp` and `approve`
load the app through the host, which looks in the same places, in the same
order, and follows hints the same way.

`examples/book-club` includes `examples/goal` as a part through the hint
`../goal/goal.oad.json`, and `examples/trip-planner` includes
`examples/trip-savings` the same way, so both are checked as they run:

```console
$ oad validate examples/book-club/book-club.oad.json
examples/book-club/book-club.oad.json: definition passes (0 errors, 0 warnings)
```

When the check reports that a catalog, design system or included definition
was not found, a line after the diagnostics names the missing id and says
that `--registry <dir>` adds a folder to search. When the reference has a
relative hint whose file is not there, is not JSON, cannot be read or holds
another app, the line says so, since that is then the likeliest cause. Here
`book-club.oad.json` was copied into a folder without `goal` beside it:

```console
$ oad validate book-club/book-club.oad.json
  error uses.definitionNotFound at /uses/definitions/goalCard: definition com.example.goal ^1.0.0 was not found
hint: none of the folders searched holds the definition com.example.goal (its source hint ../goal/goal.oad.json names a file that is not there); --registry <dir> adds a folder to search
book-club/book-club.oad.json: definition fails (1 error, 0 warnings)
```

## Output and untrusted text

Output is for people by default; `--json` prints one JSON document on
standard output and nothing else there. Diagnostics, notes and progress go to
standard error. Colour is used only when the stream is a terminal, `NO_COLOR`
is not set and `TERM` is not `dumb`.

Names, descriptions, reasons, messages and file paths can come from a file
anyone wrote. Before such text is printed for people, every control
character, escape sequence, direction override and invisible character (a
format character such as the soft hyphen, a zero-width or tag character, a
private-use or unassigned code point, a Hangul filler) is replaced by a
visible escape such as `\u001b` or `\u{e0041}`, so a file cannot repaint
the terminal, hide a diagnostic or forge a prompt. JSON output keeps the exact
text, with those characters escaped in the JSON.

No command prints the data of a picture an app carries, in any format,
diagnostics and errors included: a picture is described by its name, type,
pixels and size. A definition printed in full (by `patch`, `undo` or
`upgrade` without `--out`) leaves picture data out and says so on standard
error. No command prints a copy the file carries whole either, apart from
`oad pack`, whose job is to write the file that holds them: a printed
definition leaves `included` out and says so, `validate` names each copy with
its place in the file, `explain` says which parts are carried in the file,
and `diff` compares the app without its copies and says apart which copies
one file carries and the other does not. The digest of a definition leaves
`included` out, as it leaves picture data out.

Files are read with a limit of 16 MiB, only when they are regular files, and
documents nested more than 256 levels deep are refused (1000 for `digest`).
Writes go to a temporary file in the same folder, which is then renamed over
the target, so a failed write leaves the original as it was. A file that is
replaced keeps its permission bits, and a history created beside a
definition takes the definition's, so it can be read by no more people. Nothing is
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
imported only when `run`, `serve-mcp` or `approve` needs it, and
`io.authoring` the authoring package, imported only when `author`, `guide`
or `look` needs it.

## Known limits

- The packages are not published, so the command runs from a checkout of
  this repository.
- A definition that includes a part from another folder, beside its own or
  below it, finds it only through a relative `source` hint, a `catalogs`
  folder beside its folder, or a `--registry` folder (see
  [How the registry is found](#how-the-registry-is-found)).
- A finding inside a part is reported at the reference of the part, one
  level deep: for a carried part of a carried part, the line names the outer
  copy and the reference inside it, and `oad unpack` with `oad validate` of
  the part's own file shows the rest.
- Files are read up to 16 MiB. A file that carries copies of the largest
  apps every host accepts, with their pictures, can be larger than that.
- `--max-included` is taken by `run`, `serve-mcp`, `approve`, `pack`, `author` and `look`.
- The history records the patch from the previous document to the new one as
  computed by the core package, which is equivalent to the patch given but
  not always identical to it (a `test` operation, for example, is not kept).
- Writing a definition and its history is two separate atomic writes, the
  history last. If the second fails, the history no longer matches the file
  and the next `--history` edit says so rather than extending it.
- `upgrade` compares the requests of the definition itself with the 0.1 and
  0.2 core catalogs. The requests of an included definition are compared
  when that definition is upgraded, since the catalogs it uses are its own.
- `run` keeps the tokens out of log lines by removing the ones the host
  returns; the host is expected not to log them in any other form.
- `oad asset` prints JSON for `list` only; the other actions print text.
- `oad asset pack` looks through at most 1,000 files of its folder and reads
  only those that start like a picture of a type it still needs.
- `--watch` watches the definition and the sample document only: a change
  to a catalog, a design system or an included definition is read at the
  next change of one of those two files, or the next run.
