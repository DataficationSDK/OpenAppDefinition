/** Help text for `oad` and each of its commands. */

export const EXIT_CODES = `Exit status:
  0  success
  1  the input has problems: a document fails its checks, a patch does not
     apply, a digest does not match, a history does not reproduce the file
  2  the command was used wrongly: unknown option, missing value, missing file,
     or a file that cannot be read or written; for run, serve-mcp and approve
     also what the host refuses at start: configuration the app does not
     declare, people or roles that do not fit, a data directory that another
     owner or other roles set up, or data an earlier version wrote
  3  a change needs consent that was not given (see --allow-wider and
     --approved-by; for unpack, --yes)`;

const SOURCE_OPTIONS = `  --registry <dir>        also search <dir> for catalogs, design systems and
                          included definitions (repeatable)`;

const MAX_INCLUDED_OPTION = `  --max-included <n>      the most apps the app may include in all, counting
                          the parts of its parts once each, carried in the
                          file or found (0 to 1024, default 16)`;

const APP_OPTIONS = `  --sample <file>         sample document for scripted providers (default:
                          sample-data.json beside the definition, when present)
  --no-sample             use no sample document
${SOURCE_OPTIONS}
  --data <dir>            directory for state, grants and the audit log
                          (default: .oad in the working directory)
  --as <id>               the id of the owner, who answers what the app asks
                          for (default: local-user)
  --roles <a,b>           the owner's roles, fewer than every role the
                          definition declares
  --config <alias.field>=<value>
                          configuration of a capability that the definition
                          leaves out; the value is JSON when it reads as JSON
                          and text otherwise (repeatable)
  --without <alias>       leave this capability unbound, as on a device that
                          lacks it (repeatable; part.alias for a part's own)
${MAX_INCLUDED_OPTION}`;

export const MAIN_HELP = `oad: check, explain, edit and run Open App Definition apps

Usage: oad <command> [options]

Commands:
  validate <file>...      check definitions, catalogs, design systems,
                          histories and signatures
  explain <file>          say in plain language what an app does
  diff <before> <after>   say what changed between two versions of an app
  manifest <file>         print the agent discovery manifest
  digest <file>           print or verify a document's digest
  patch <file>            apply a JSON Patch, with checks and a consent guard
  undo <file>             revert the last change recorded in the history
  upgrade <file>          rewrite an OAD 0.1 document as 0.2 and list what
                          needs a decision
  catalog <file> [<contract>]
                          summarize a catalog, or one contract in full
  asset <action> <file>   add, remove, list, unpack, pack or clean the
                          pictures an app carries in its file
  pack <file>             write the one file that holds the app and copies of
                          the apps and design systems it includes
  unpack <file>           write the app and each copy its file carries as
                          files of their own, in a folder
  run <file>              start the app and print the address to open
  serve-mcp <file>        serve the app's agent surface over standard input
                          and output
  approve <file>          review the app's permission requests in the terminal
  author                  serve the tools a model uses to write and run apps,
                          over standard input and output
  guide [<topic>]         print the guide for writing an app
  look <file>             print an app's screens as text, without a browser
  help [<command>]        show help for a command

Options:
  -h, --help              show help (also after a command)
  --version               print the version

This tool reads OAD 0.2 documents. A document written for another version
is refused, with a message that says so; oad upgrade rewrites a 0.1 document.

Every command looks up catalogs, design systems and included definitions the
same way: an included definition or design system first among the copies the
file carries ("included"); then the core catalog, the files directly in the
document's own folder (not the folders below it), a "catalogs" folder beside
that folder and every --registry directory (both with the folders below
them); then the file a relative "source" hint of an included definition
names (a path that ends in .oad.json, read from the folder of the document
that holds the hint, and the hints of what it adds too, at most 32 files;
never an address or an absolute path, and no hint for a reference a copy
answers). A hint adds a document only when nothing found before it has the
same kind, id and version. A hint whose file is not there, cannot be read or
holds another app is passed over.
oad look follows a hint only when it stays inside the app's folder. When
something is not found, a hint line names it, and says when its "source"
hint led nowhere.

${EXIT_CODES}
`;

export const COMMAND_HELP: Readonly<Record<string, string>> = {
  validate: `Usage: oad validate <file>... [options]

Checks each definition, catalog, design system, history or signature (the
kind is read from the document's version marker) and prints its
diagnostics, sorted, with severity, code, JSON Pointer and message, then a
summary line per file that names the kind checked. A history or signature
is checked against its own schema, and a history must also replay.

With --costs, each definition that passes its checks also has its first
screen drawn once, in memory, as its owner would see it, and an expression
that used more than 80 percent of the 100,000 cost units one expression may
use, or ran out of them, is a warning (expression.cost) that says where it
is, what it used and what to do. Drawing reads no file but those validate
reads, makes no request, writes nothing and asks nothing: each capability
is a stand-in that fails as an unreachable service would, every permission
is given, code modules are refused, and the clock stands still, so an
animation is checked on its first frame alone. It adds a quarter to a third
of a second to each file, more for a large first screen.

Options:
${SOURCE_OPTIONS}
  --strict                treat warnings as failures
  --costs                 also draw the first screen and warn about an
                          expression near or over its cost budget
  --json                  print the results as one JSON document
  -h, --help              show this help

Example:
  oad validate examples/trip-savings/trip-savings.oad.json

${EXIT_CODES}
`,

  explain: `Usage: oad explain <file> [options]

Says in plain language what the app holds, what it can do, what it does on
its own, what it asks permission for and why. A definition that fails its
checks is not explained: its diagnostics are printed instead.

Options:
  --format text|markdown  output format (default: text)
  --steps                 describe the steps of each action, rule and flow
  --pointers              show the JSON Pointer each statement comes from
${SOURCE_OPTIONS}
  --json                  print the structured explanation as JSON
  -h, --help              show this help

Example:
  oad explain examples/trip-savings/trip-savings.oad.json --format markdown

${EXIT_CODES}
`,

  diff: `Usage: oad diff <before> <after> [options]

Says what changed between two versions of a definition. Changes that widen
what the app may do, and new or changed actions outside the app, are listed
first. The exit status is 0 whether or not anything changed.

A picture the app carries is described by its type, pixels and size, never
shown. A picture that one file carries and the other names by the same
digest without carrying it is the same picture; a line says where its bytes
are kept, and --patch leaves picture data out of the patch. The copies a file
carries ("included") are compared apart in the same way: lines name the
copies one file carries and the other does not, or carries with other
content, and the app is compared without them.

Options:
  --format text|markdown  output format (default: text)
  --pointers              show the JSON Pointer of each change
  --patch                 print the RFC 6902 JSON Patch from <before> to
                          <after> instead
${SOURCE_OPTIONS}
  --json                  print the structured change explanation as JSON
  -h, --help              show this help

Example:
  oad diff app.oad.json app-edited.oad.json

${EXIT_CODES}
`,

  manifest: `Usage: oad manifest <file> [options]

Prints the agent discovery manifest of a definition as JSON: the tools,
resources and events its agent surface offers and the permissions it asks
for.

Options:
${SOURCE_OPTIONS}
  --json                  accepted for symmetry; the output is always JSON
  -h, --help              show this help

Example:
  oad manifest examples/expense-agent/expense-agent.oad.json

${EXIT_CODES}
`,

  digest: `Usage: oad digest <file> [options]

Prints the digest of a JSON document: "sha256-" and the base64url SHA-256 of
its canonical form (RFC 8785). The digest of a definition leaves out the data
of the pictures it carries and the copies it carries ("included"), so a file
with its pictures and copies and the same file without them have one digest.

Options:
  --verify <digest>       exit 1 unless the document has this digest
  --json                  print the result as JSON
  -h, --help              show this help

Example:
  oad digest app.oad.json --verify sha256-...

${EXIT_CODES}
`,

  patch: `Usage: oad patch <file> --patch <patch.json> [options]

Applies an RFC 6902 JSON Patch to a definition in memory, checks the result
and prints a plain-language summary of the change. Nothing is written when
the result fails its checks. Nothing is written either when the change
widens what the app may do unless --allow-wider is given: the command then
lists the changes that need consent and exits with status 3. This keeps an
editing tool from quietly giving an app more reach: the flag has to appear
in a command a person approved.

A change widens what the app may do when it asks for a new or wider
permission, removes or loosens a check (a condition, a confirmation, a
requirement, a refusal in an action's steps), lets a process move or stage
do more, gives agents more, or adds or changes an action outside the app,
such as a capability call or a control that loads content from the web. A
change to a catalog the app uses counts too: a service that is no longer
answered by each person for themselves, a scope described differently, or
a service that may now cost money or charges by use.

When the definition fails its checks before the patch, the change cannot be
compared reliably, so it also needs --allow-wider.

Options:
  --patch <file>          the patch to apply; "-" reads it from standard input
  --out <file>            write the result to <file>
  --in-place              replace <file> with the result
  --dry-run               check and summarize, but write nothing
  --allow-wider           allow a change that widens what the app may do
  --history               record the change in the history beside the output
                          (<name>.oad.history.json); a missing history is
                          started with an entry that records the current
                          file, so it replays on its own
  --by person:<id>|agent:<id>
                          who made the change (required with --history)
  --intent <text>         the request that led to the change, in the
                          requester's words (required with --history)
  --approved-by person:<id>
                          the person who agreed to a change that needs
                          consent; with --history and --allow-wider, it is
                          recorded in the history entry, and such a change
                          is not recorded without it
  --keep-version          record the change although the version is unchanged
${SOURCE_OPTIONS}
  --json                  print the outcome as one JSON document
  -h, --help              show this help

With neither --out nor --in-place, the patched definition is printed on
standard output and the summary goes to standard error. With --history, the
existing history is replayed first, and a history that does not reproduce
the current file is not extended.

A patch works on the definition without the data of the pictures it
carries, and the result is written with the pictures of every asset still
there. Neither the printed definition nor the history holds picture data.
A patch that carries picture data, or reaches into an asset's "data", is
refused: oad asset add puts a picture in.

The copies a file carries ("included") are kept the same way: the patch
works without them, the result is written with them unchanged, and a patch
that addresses "/included" is refused (oad pack writes the copies, oad
unpack takes them out). When the copies no longer match the references of
the result, a line says so.

Example:
  oad patch app.oad.json --patch edit.json --in-place --history \\
    --by agent:editor --intent "Add a weekly reminder"

${EXIT_CODES}
`,

  upgrade: `Usage: oad upgrade <file> [options]

Rewrites an OAD 0.1 definition, catalog, design system or history as 0.2
where the change is mechanical: the version marker and $schema, the core
catalog and default design system ranges, a catalog's reference to a core
contract, and a records request that 0.2 would let cover more than it did.

Moving to the 0.2 core catalog can let a request cover more than it did
under 0.1 (a scope that now covers more, or one now given by use, so nobody
is asked in advance). Each such change is listed as wider than before, with
the request's JSON Pointer, and then nothing is written or printed unless a
person approved with --approved-by: the command exits with status 3.

What it cannot do without guessing is listed as needing a decision, with
its JSON Pointer, what 0.2 requires and the choices; behaviour 0.2 states
differently, with nothing to change, is listed as good to know. The result
is then checked with the 0.2 checks and the diagnostics are printed as
validate prints them. A document that is already 0.2 is left alone; any
other version is refused.

Options:
  --out <file>            write the result to <file>, whatever remains open;
                          the input file itself, however it is spelled, is
                          replaced only as --in-place replaces it
  --in-place              replace <file>, only when the result passes its
                          checks with no decision open
  --dry-run               list the changes and decisions, write nothing
  --by person:<id>|agent:<id>
                          with --in-place, record the upgrade in the history
                          beside the file (required when there is one)
  --approved-by person:<id>
                          the person who agreed to what is wider than
                          before; without it such a result is neither
                          written nor printed, and with --in-place it is
                          recorded in the history entry
${SOURCE_OPTIONS}
  --json                  print the changes, decisions, what is wider than
                          before, notes and diagnostics as one JSON document
  -h, --help              show this help

With neither --out nor --in-place, the upgraded document is printed on
standard output and the summary goes to standard error. The exit status is 3
when something is wider than before and no person approved; otherwise 0
when the result passes its checks with no decision open, and 1 otherwise.
A definition that carries pictures is written with them; the printed
document and the history leave picture data out.

Example:
  oad upgrade app.oad.json --dry-run
  oad upgrade app.oad.json --in-place

${EXIT_CODES}
`,

  asset: `Usage: oad asset add <file> <name> <picture file> [options]
       oad asset remove <file> <name> [options]
       oad asset list <file> [--json]
       oad asset unpack <file> [--to <folder>] [--out <file>] [options]
       oad asset pack <file> --from <folder> [--out <file>]
       oad asset clean <file> [<name>...] [--out <file>] [options]

Works with the pictures an app carries in its own file, in its "assets"
member. A picture is a PNG, JPEG, WebP or GIF of at most 4096 pixels on
each side; the app refers to it by name, as "asset:<name>" in the props of
an image control. Nothing here reaches the network, and no output shows
picture data. A file is rewritten atomically, indented by two spaces, with
"assets" as its last member.

  add       reads a picture from a file on this computer and puts it into
            <file> under <name>, refusing a name already in use (unless
            --replace), anything but a picture, and a picture or a file
            beyond what every host accepts: 786,432 bytes for one picture,
            64 pictures, and 2,621,440 characters of base64 for all of them
            together. The path of the picture file is never written into
            the app, and neither is the place where a photo was taken: the
            GPS data of its EXIF and XMP metadata is removed first. On a
            Mac, a picture with more bytes or pixels than that, or a HEIC,
            is first made smaller with /usr/bin/sips (a JPEG of at most
            2048 pixels on its longer side; a PNG stays a PNG while it fits
            at 1024), and the person's file is left as it is.
  remove    takes the picture <name> out. As with oad patch, nothing is
            written when the result fails its checks, for example when a
            control still refers to the picture.
  list      lists each picture: its type, pixels and size, or that the
            picture is not in this file, its credit and its source, and a
            warning when it tells where it was taken; then the totals
            against what every host accepts.
  unpack    writes the definition without picture data. With --to, each
            picture is first written into the folder as <name>.<ending>
            (png, jpg, webp or gif). The digest of the definition does not
            change.
  pack      puts back the picture of every asset that has none in the file,
            looking among the regular files of the folder (not below it, at
            most 1,000 files) for bytes with the asset's digest, whatever the
            files are called. Exits 0 when every asset then has its picture,
            and 1 when some are still without one.
  clean     removes the place where they were taken from the pictures the
            file carries (all of them, or those named): the GPS data of
            their EXIF and XMP metadata, nothing else. Each cleaned entry
            gets the digest of its new bytes, and the change is recorded in
            the history beside the file, as add does. oad validate and
            list warn about a picture that still holds such a place.

Options:
  --credit <text>         add: one line of at most 300 characters that
                          credits the author and the license
  --source <address>      add: the http or https address the picture came
                          from, recorded for people and never loaded
  --replace               add: put the picture in place of the one of that
                          name
  --no-shrink             add: refuse a picture that does not fit, rather
                          than make it smaller
  --by person:<id>|agent:<id>
                          add, remove, clean: who made the change, recorded in the
                          history beside the file (required when there is one)
  --intent <text>         add, remove, clean: the request that led to the change,
                          for the history (default: what was done)
  --to <folder>           unpack: write the pictures into <folder>, which is
                          made when missing
  --force                 unpack: replace pictures already in the folder
  --discard               unpack: rewrite <file> without its pictures and
                          keep them nowhere
  --from <folder>         pack: the folder that holds the pictures
  --out <file>            unpack, pack, clean: write the result to <file>
                          instead of rewriting <file>
  --registry <dir>        remove: also search <dir> for catalogs, design
                          systems and included definitions (repeatable)
  --json                  list: print the list as one JSON document
  -h, --help              show this help

unpack without --out rewrites <file> itself, which is refused without --to
unless --discard is given, since the pictures would be thrown away.

Example: put a picture in, show it, and check the app
  oad asset add app.oad.json hero photo.jpg --credit "Photo by Ada, CC BY 4.0"
  # in a view of app.oad.json:
  #   { "control": "core:image",
  #     "props": { "source": "asset:hero", "alt": "The harbor at dawn" } }
  oad validate app.oad.json

Example: keep the pictures beside the file while editing, then put them back
  oad asset unpack app.oad.json --to pictures
  oad asset pack app.oad.json --from pictures

${EXIT_CODES}
`,

  pack: `Usage: oad pack <file> (--out <file> | --in-place | --dry-run) [options]

Writes the one file that holds the app and copies of what it includes, so
that it opens alone: the definitions its parts use, the parts of those, and
the design systems they name, found as every command finds them (see oad
help: the file's folder, a "catalogs" folder beside it, each --registry
folder, and relative "source" hints). The format's own documents, such
as the default design system, are never carried: every host has them. The
copies go into the member "included" after everything a person reads, each
with the pictures its own file carries. Nothing else in the app changes, so
the file has the app's digest.

A file that already carries copies is written again from what its references
reach now, looked up among its own copies first: a copy it carries wins over
a file of a folder, also when that file was edited since, and a copy nothing
reaches is dropped. --fresh leaves the copies aside and takes everything from
the folders.

Nothing is written, and the reasons are printed, when a reference does not
resolve, when two different documents claim one id and version, when the app
would include more apps than --max-included allows, when the copies would be
beyond the size of one definition, and when the app fails its checks.

The default never writes over <file>: a file that carries copies answers its
references from them, so in the folder where its parts are built an edit of a
part would seem to do nothing. --in-place does it when asked for by name.

Options:
  --out <file>            write the file to <file>; never <file> itself
  --in-place              write it over <file>
  --dry-run               say what the file would hold, write nothing
  --fresh                 take every copy from the folders, not from the
                          copies <file> already carries
${MAX_INCLUDED_OPTION}
${SOURCE_OPTIONS}
  --json                  print what the file holds as one JSON document
  -h, --help              show this help

Example:
  oad pack trip.oad.json --out trip-to-share.oad.json

${EXIT_CODES}
`,

  unpack: `Usage: oad unpack <file> --out <folder> [options]

Takes the one file apart, for going on building with separate files: writes
into <folder> (made when missing) the app without its copies, under the name
of <file>, and each copy it carries as a file of its own, a definition as
<id>-<version>.oad.json and a design system as <id>-<version>.oaddesign.json,
each with the pictures it carried. In a file name every character other than
a letter, a digit, ".", "-" or "_" is written "_", a name that would begin
with "." or "-" or be a name of the system gets "_" in front, a long name is
cut and ended with part of the copy's digest, and two names that differ only
in letter case get a number: the id is the file's claim and never chooses
where a file goes.

Everything is checked first; when anything is refused, nothing is written.
The file must pass oad validate. Nothing is written over other content: a
document of the same kind, id and version already directly in the folder,
under any name, is kept when it is the same content (the same digest, the bytes of
every picture the copy holds, and no copies of its own), and otherwise the
step is refused and says what differs (--keep-existing keeps the folder's,
and the app then runs with it); a file name taken by something else is
refused. When <file> is itself in <folder>, it is written again without its
copies, which leaves its digest as it is.

When another app directly in the folder would resolve to a copy about to be
written (it now resolves to nothing, or to a lower version), the apps are
listed and nothing is written unless --yes is given; the exit status is then
3.

Without its copies the app resolves its references where every command
looks (see oad help). A note names each reference of the app, or of a
part, that then resolves to something other than the copy the file carried,
such as a higher version already in the folder.

Options:
  --out <folder>          the folder to write into (required)
  --keep-existing         keep a document of the folder with the same id and
                          version and other content, in place of the copy
  --yes                   write although other apps of the folder would
                          resolve to a copy written here
${SOURCE_OPTIONS}
  --json                  print what was written and kept as one JSON
                          document
  -h, --help              show this help

Example:
  oad unpack trip-to-share.oad.json --out trip
  oad pack trip/trip-to-share.oad.json --out trip-again.oad.json

${EXIT_CODES}
`,

  catalog: `Usage: oad catalog <file> [<contract>] [options]

Summarizes a catalog: its id, version and the catalogs it uses, then its
capability contracts, control contracts and types, one line each. With the
name of a contract, describes that contract in full: for a capability its
traits, pricing, settings, scopes (sensitivity, and whether a scope is given
by use: on every host for the core catalog, only on a host that trusts the
catalog for any other), operations (effect, scope, input, output, paging)
and events; for
a control its props (type, required, bindable, loads from the web), events,
slots, children, role and keyboard.

The catalog is checked first and its diagnostics are printed as validate
prints them. A catalog that fails its checks is still summarized as far as
it can be, and the command exits 1.

Options:
${SOURCE_OPTIONS}
  --json                  print the summary as one JSON document
  -h, --help              show this help

Example:
  oad catalog catalogs/core/core.oadcatalog.json records

${EXIT_CODES}
`,

  undo: `Usage: oad undo <file> [options]

Reverts the last change recorded in the history beside <file>
(<name>.oad.history.json) and prints a summary of the reversal. The first
entry, which records where the history starts, is never undone. Undoing can
widen what the app may do, for example by bringing back a permission a later
edit removed, or by removing a check a later edit added, so the same
--allow-wider rule as for patch applies, and such a reversal also needs the
person who agreed to it (--approved-by). It is recorded, not erased: an
entry that takes the change back is appended to the history, with who made
it and who agreed. A reversal that widens nothing drops the last entry.

Options:
  --out <file>            write the result to <file>, and the history beside it
  --in-place              replace <file> and its history
  --dry-run               check and summarize, but write nothing
  --allow-wider           allow a reversal that widens what the app may do
  --approved-by person:<id>
                          the person who agreed to a reversal that widens;
                          with --allow-wider, required for such a reversal
                          and recorded in the entry that takes the change back
  --by person:<id>|agent:<id>
                          who takes the change back; required when a reversal
                          that widens is recorded in the history
${SOURCE_OPTIONS}
  --json                  print the outcome as one JSON document
  -h, --help              show this help

With neither --out nor --in-place, the reverted definition is printed on
standard output and the summary goes to standard error, without picture
data. A reversal that brings back a picture whose bytes are no longer in
the file says so, and how to put them in again.

Example:
  oad undo app.oad.json --in-place

${EXIT_CODES}
`,

  run: `Usage: oad run <file> [options]

Starts the app and prints its name, the address to open and how to stop it.
One instance of the app is shared by its people, each at an address of their
own; the first person is the owner, who answers what the app asks for. With
an agent it also prints where the agent is served, for whom, and a
ready-to-paste MCP client configuration that holds the agent's access token,
shown once on standard output and never written to the log. Runs until
interrupted (Ctrl+C): the app then closes, waiting up to 5 seconds for work
it is doing to finish; a second Ctrl+C stops without waiting.

An address is that person's key: whoever has it uses the app as them. Every
run gives new addresses. With --watch, a change to the definition or the
sample document is checked first and then starts the new version in place
of the running one, in the same process and at the same addresses, and open
pages load it by themselves. A change that fails its checks, that describes
another app, or that the host refuses leaves the app running as it was. When
the new version cannot start once the running app has closed, the next change
starts it anew at new addresses: on the --port given, or on any free port.

A part of a screen sent to a page that could not be drawn as the app gives
it (a prop, a when or a view title that could not be evaluated) is said on
standard error in a line that starts with problem: once when it is first
seen, with where it is and why; then, while it lasts, at most one line a
minute that counts the screens that had it, and its last count when the app
stops. oad validate --costs finds an expression near its cost budget before
the app runs.

Whoever sets the app up in a data directory stays its owner there, so name
them first on every later run. A member's roles are among the owner's: leave
the owner's roles out, so that the owner holds every role, or give the owner
the members' roles too. When several people share an app that has optional
permissions, the owner sees them on the one sheet as the app is set up, as
switches that start off. A person who closes the sheet without answering is
asked again.

Options:
${APP_OPTIONS}
  --person <id>[:<name>[:<role,role>]]
                          one of the people sharing the instance, the owner
                          first (repeatable; not with --as or --people); a
                          member's roles are among the owner's
  --people <file>         the people from a JSON file: a list of
                          { "id", "name", "roles", "devices" }, the owner
                          first, for a person on more than one device
  --port <n>              port to listen on (default: any free port)
  --agent                 also serve an agent acting for the owner
  --agent-for <id>        serve an agent acting for this person instead
  --agent-tools <a,b>     only these agent tools (with an agent)
  --agent-resources <x,y> only these agent resources (with an agent)
  --dev                   show the developer part of App info
  --open                  open the owner's address in the default browser
  --offline               start with no network connection: services the
                          app reaches fail as unreachable
  --watch                 watch the definition and the sample document and
                          start the new version at the same addresses when
                          they change
  --language <tag,tag>    the languages of the person who runs it, in order
                          of preference (such as ar-EG,en): an app that
                          carries its texts in several languages is shown in
                          the one chosen from them, in the terminal and on a
                          page that does not say its own (default: this
                          computer's locale); a page in a browser says the
                          languages of its browser. An agent always reads
                          the app's default language
  -h, --help              show this help

The colour mode follows the system's setting.

Examples:
  Purchase approvals shared by three people. Dmitri Holt is the owner: he
  sets the app up and holds every role, finance among them. In the sample
  directory Marisol Vega manages both Dmitri and Sam Ortiz. Sam Ortiz asks
  to buy something.

  oad run examples/purchase-approval/purchase-approval.oad.json \\
    --person 'u-0177:Dmitri Holt' --person 'u-0412:Marisol Vega' \\
    --person 'u-0388:Sam Ortiz'

  Dmitri allows what the app asks for, then sees Finance and decides last.
  Marisol finds Sam's request under "Waiting for your decision".
  Sam files requests under "Your requests" and follows where each stands.

  Expense filing with an agent beside you, acting for you:

  oad run examples/expense-agent/expense-agent.oad.json --agent

${EXIT_CODES}
`,

  'serve-mcp': `Usage: oad serve-mcp <file> [options]

Serves the app's agent surface over standard input and output, for an MCP
client that starts the command itself. The agent acts for the owner (--as),
with what the owner allowed earlier with oad run or oad approve; a required
permission nobody allowed stops it from starting. Standard output carries
only the protocol; everything this command says goes to standard error.

Options:
${APP_OPTIONS}
  --agent-tools <a,b>     only these agent tools
  --agent-resources <x,y> only these agent resources
  --confirm refuse|elicit what to do with actions that need confirmation:
                          refuse them, or ask through the client
  --approve-all           grant every permission request without asking
                          (for testing only)
  -h, --help              show this help

Example:
  oad serve-mcp examples/expense-agent/expense-agent.oad.json

${EXIT_CODES}
`,

  approve: `Usage: oad approve <file> [options]

Shows everything the app asks for as one short summary in the terminal, on
standard error, and reads one answer: yes allows all of it (allow, when
something deserves a closer look), anything else allows nothing and asks
again next time. The decisions are kept in the data directory for oad run
and oad serve-mcp.

Options:
${APP_OPTIONS}
  --approve-all           allow everything without asking (for testing
                          only)
  --json                  print the result as JSON
  --language <tag,tag>    the languages of the person who answers, in order
                          of preference (such as ar-EG,en): an app that
                          carries its texts in several languages names
                          itself and gives its reasons in the one chosen
                          from them (default: this computer's locale)
  -h, --help              show this help

Example:
  oad approve examples/trip-savings/trip-savings.oad.json

Exit status:
  0  the app can open: everything it needs is allowed
  1  the app cannot open yet: something it needs was not allowed or is not
     available here, or the app could not be read
  2  the command was used wrongly: unknown option, missing value, missing
     file, or a file that cannot be read; or the host refused what it was
     given (configuration, people, roles, or a data directory that another
     owner or other roles set up, or that an earlier version wrote)
`,

  help: `Usage: oad help [<command>]

Shows help for oad or for one command.
`,
  author: `Usage: oad author [options]

Serves the tools a model uses to write apps for a person and run them (the
guide, create_app, change_app, add_asset, look_at_app, read_app, open_app,
list_apps, undo_change, unpack_app and read_use_report) over standard input
and output, for an MCP client that starts the command itself, such as a
desktop chat app. Each app is a folder in the drafts folder, and nothing
outside that folder is read but the core catalog. Standard output carries only
the protocol; everything the command says goes to standard error. It stops
when its input ends or on an interruption, and closes every app it runs.

What an app may reach outside itself is allowed by the person, in the app's
page, and by nobody else: no tool answers a permission.

For a client that draws pages under tool calls, the tools that create,
change, take back or open an app also show it in the chat. Where the client
passes on the calls of that page, the chat shows the app itself, running on
this computer, and what the app saves is kept in the drafts folder; where it
does not, the chat shows a preview of the app on its sample data that keeps
nothing. The app is opened in the browser when the person asks for it.

Options:
  --drafts <dir>          the drafts folder (default: oad-drafts in your home
                          folder; it is made, readable by you only, when it
                          does not exist)
  --max-definition-bytes <n>
                          the largest app definition the tools take, in bytes
                          as compact JSON (default 2621440, 2.5 MB, the size
                          every host accepts); a lower number refuses more
  --max-included <n>      the most apps one app includes in all, counting the
                          parts of its parts once each, whether they are
                          drafts or copies its file carries, from 0 to 1024
                          (default 16)
  --max-acts <n>          the most acts one look_at_app does, from 1 to 1000
                          (default 100); each look starts from the app's
                          first state and keeps its own time limit
  --print-config          print the entry for an MCP client's configuration
                          and where the Claude desktop app keeps that file,
                          instead of serving
  --no-screen             do not show the app's screen in the chat, for any
                          client; the tools answer in text only
  --no-fetch              add_asset fetches no picture from the web; a
                          picture is added from a file or as data only
  --no-shrink             add_asset does not make a person's own picture
                          smaller when it does not fit in an app (on a Mac,
                          a large photo or a HEIC given by its path is made
                          smaller with /usr/bin/sips by default)
  --fetch-hosts <a,b,...|any>
                          the hosts add_asset fetches pictures from, separated
                          by commas, a name that starts with a dot taking
                          every host under it, or any (default:
                          upload.wikimedia.org, thumb.wikimedia.org,
                          images.unsplash.com, images.pexels.com and
                          cdn.pixabay.com, libraries of pictures that are
                          free to reuse)
  --fetch-user-agent <text>
                          the User-Agent a fetch sends in place of the tools'
                          own
`,
  guide: `Usage: oad guide [<topic>] [options]

Prints a topic of the guide for writing an app, as Markdown. With no topic,
lists the topics, each with one line that says what it covers, and then the
example apps.

Options:
  --example <name>        print the whole definition of an example app
  --sample                with --example, print its sample document instead

Exit status: 0 printed, 1 the example has no sample document, 2 an unknown
topic or example (the list is printed on standard error).
`,
  look: `Usage: oad look <file> [options]

Opens the app as a person would see it, without a browser and without
reaching anything real, and prints what they would see: what it asks to be
allowed (every request is allowed, except those declined), its sections,
what it keeps and for whom, each screen with its problem lines, and notes.
With no acts, every main section is shown once (of the sections one repeated
section offers, the first).

Options:
  --sample <file>         sample document that answers for services (default:
                          sample-data.json beside the definition, when present)
  --no-sample             use no sample document
${SOURCE_OPTIONS}
${MAX_INCLUDED_OPTION}
  --max-acts <n>          the most acts the look does, from 1 to 1000 (default
                          100); acts beyond it are not tried, with a note
  --as <id>               whose screen to look at (default: the owner)
  --person <id>[:<name>[:<role,role>]]
                          someone who shares the app, the owner first
                          (repeatable; default: one owner with every role)
  --decline <key>         decline this permission request (repeatable)
  --acts <file>           a JSON list of acts to do in order, such as
                          [{ "press": "Add" }, { "set": "Amount", "value": 5 }];
                          - reads it from standard input. An act is one of
                          { section }, { press }, { set, value },
                          { select, row }, { paint, grid, cells }, { back },
                          { answer }, { as } or { wait }
  --press <name>          press the control with this name (repeatable; added
                          after --acts, in the order given)
  --section <name>        go to this main section (repeatable, as --press)
  --now <time>            the moment the app's clock starts at, such as
                          2026-11-24T09:00:00Z (default: now)
  --show <all|last>       print every screen whole (all, the default), or only
                          the last, each one before it as a line
  --language <tag,tag>    the languages of the person looked as, in order of
                          preference (such as ar-EG,ar): an app that carries
                          its texts in several languages is shown in the one
                          chosen from them (default: the app's language for
                          the look's locale, en-US, else its default)
  --json                  print the result as JSON

Exit status: 0 the app opened and no screen had a problem line, 1 otherwise,
2 the command was used wrongly.
`,
};
