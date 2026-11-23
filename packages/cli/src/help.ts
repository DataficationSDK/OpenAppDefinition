/** Help text for `oad` and each of its commands. */

export const EXIT_CODES = `Exit status:
  0  success
  1  the input has problems: a document fails its checks, a patch does not
     apply, a digest does not match, a history does not reproduce the file
  2  the command was used wrongly: unknown option, missing value, missing file,
     or a file that cannot be read or written
  3  a change needs consent that was not given (see --allow-wider and
     --approved-by)`;

const SOURCE_OPTIONS = `  --registry <dir>        also search <dir> for catalogs, design systems and
                          included definitions (repeatable)`;

const APP_OPTIONS = `  --sample <file>         sample document for scripted providers (default:
                          sample-data.json beside the definition, when present)
  --no-sample             use no sample document
${SOURCE_OPTIONS}
  --data <dir>            directory for state, grants and the audit log
                          (default: .oad in the working directory)
  --as <id>               the id of the person using the app
  --without <alias>       leave this capability unbound, as on a device that
                          lacks it (repeatable; part.alias for a part's own)`;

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
  run <file>              start the app and print the address to open
  serve-mcp <file>        serve the app's agent surface over standard input
                          and output
  approve <file>          review the app's permission requests in the terminal
  help [<command>]        show help for a command

Options:
  -h, --help              show help (also after a command)
  --version               print the version

This tool reads OAD 0.2 documents. A document written for another version
is refused, with a message that says so; oad upgrade rewrites a 0.1 document.

Catalogs, design systems and included definitions are looked up in the core
catalog, the document's own folder, a "catalogs" folder beside that folder,
and every --registry directory. When one is not found, a hint names it.

${EXIT_CODES}
`;

export const COMMAND_HELP: Readonly<Record<string, string>> = {
  validate: `Usage: oad validate <file>... [options]

Checks each definition, catalog, design system, history or signature (the
kind is read from the document's version marker) and prints its
diagnostics, sorted, with severity, code, JSON Pointer and message, then a
summary line per file that names the kind checked. A history or signature
is checked against its own schema, and a history must also replay.

Options:
${SOURCE_OPTIONS}
  --strict                treat warnings as failures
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
its canonical form (RFC 8785).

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

Example:
  oad upgrade app.oad.json --dry-run
  oad upgrade app.oad.json --in-place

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
standard output and the summary goes to standard error.

Example:
  oad undo app.oad.json --in-place

${EXIT_CODES}
`,

  run: `Usage: oad run <file> [options]

Starts the app and prints the address to open. With --agent it also serves
the app's agent surface and prints its endpoint with a ready-to-paste MCP
client configuration. The configuration holds the access token: it is shown
once, on standard output, and never written to the log. Runs until
interrupted.

Options:
${APP_OPTIONS}
  --port <n>              port to listen on (default: any free port)
  --mode <name>           design system mode, such as dark
  --agent                 also serve the agent surface
  --agent-tools <a,b>     only these agent tools (with --agent)
  --agent-resources <x,y> only these agent resources (with --agent)
  --open                  open the address in the default browser
  --offline               start with no network connection: services the
                          app reaches fail as unreachable
  -h, --help              show this help

Example:
  oad run examples/trip-savings/trip-savings.oad.json --agent --open

${EXIT_CODES}
`,

  'serve-mcp': `Usage: oad serve-mcp <file> [options]

Serves the app's agent surface over standard input and output, for an MCP
client that starts the command itself. Standard output carries only the
protocol; everything this command says goes to standard error.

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

Reviews the app's permission requests in the terminal, stores the decisions
and prints what was granted and declined. Exits with status 1 when a request
the app needs was declined.

Options:
${APP_OPTIONS}
  --approve-all           grant every request without asking (for testing
                          only)
  --json                  print the result as JSON
  -h, --help              show this help

Example:
  oad approve examples/trip-savings/trip-savings.oad.json

${EXIT_CODES}
`,

  help: `Usage: oad help [<command>]

Shows help for oad or for one command.
`,
};
