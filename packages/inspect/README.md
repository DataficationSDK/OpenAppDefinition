# @openappdefinition/inspect

Part of the reference implementation of [Open App Definition](../../README.md) 0.2, a draft that may change before 1.0. The package is not published to a package registry yet: it runs from a clone of this repository with Node 24.3 or later.

Says what an Open App Definition app does, from its definition alone, without running it.

The specification requires that a person can find out what an app does before using it (`spec/0.2/core.md`, "Inspection, explanation and audit"), and that agents can discover what an app offers them ("Agent surface"). This package computes both from a linked definition: a plain-language explanation of everything the app holds, does, uses and asks permission for; the agent manifest; and the explanation of a change between two versions, which lists first everything that widens what the app may touch. It depends on `@openappdefinition/core`, whose `link` produces the input it works on, and `@openappdefinition/expr`, and it imports nothing from Node. The CLI uses it to decide when a change needs consent, and hosts use it for the agent manifest and for what they show a person.

```ts
import { MemoryRegistry, link } from '@openappdefinition/core';
import type { Definition } from '@openappdefinition/core';
import { agentManifest, explain, explainChange, renderChange, renderExplanation } from '@openappdefinition/inspect';

const before = {
  oad: '0.2',
  id: 'com.example.locker',
  version: '1.0.0',
  meta: { name: 'Locker', description: 'Keeps a door code and counts openings.' },
  state: {
    code: { type: 'string', initial: '4711', sensitive: true },
    opened: { type: 'number', initial: 0 },
  },
  actions: {
    open: { description: 'Record that the door was opened.', allow: 'state.opened < 100', steps: [{ set: 'state.opened', to: '=state.opened + 1' }] },
    reset: { description: 'Set the count back to zero.', confirm: true, steps: [{ set: 'state.opened', to: 0 }] },
  },
  surfaces: { agent: { tools: { include: ['open'] } } },
};
const after: any = structuredClone(before);
after.version = '1.1.0';
after.surfaces.agent.tools.include.push('reset');
delete after.actions.reset.confirm;

const registry = new MemoryRegistry();
const linkedBefore = link(before as Definition, registry).linked!;
const linkedAfter = link(after, registry).linked!;

renderExplanation(explain(linkedBefore));
agentManifest(linkedBefore);
renderChange(explainChange(linkedBefore, linkedAfter));
```

Part of the explanation:

```text
WHAT IT HOLDS (2)
-----------------

Each value is stored (kept and changed by the app), calculated from other values, or fetched from an outside service. The values belong to you, not to the app’s author.

* Code
    - Stored. It starts with a value that is not shown because the entry is sensitive.
    - Each person who uses the app has their own value, which follows them across their devices.
    - It holds text.
    - Marked sensitive: it is hidden in audit records, and agents cannot read it unless it is listed for them by name.
```

The manifest's tool:

```json
{
  "name": "open",
  "description": "Record that the door was opened.",
  "inputSchema": {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "type": "object",
    "properties": {},
    "additionalProperties": false
  },
  "confirm": false,
  "conditions": "opened is less than 100"
}
```

The change:

```text
Changes to “Locker”
===================

The version changes from “1.0.0” to “1.1.0”.
2 changes affect what the app may touch, and 2 of them widen it. Read these first.
0 other changes.

WHAT IT MAY TOUCH AND WHAT IT DOES OUTSIDE (2)
----------------------------------------------

- WIDER: Agents can now call the action reset.
    - It does not ask a person to confirm.
    - There is no extra check: anyone with access to the app can do it.
- WIDER: The action reset no longer asks a person to confirm before it runs.

OTHER CHANGES (0)
-----------------

There are no other changes.
```

## Interface

Every function takes a `Linked` (the result of `link` in `@openappdefinition/core`: a definition joined to the catalogs, design system and included definitions it uses) and reads only the definition and what it links to. Every function is pure.

### Explanation

- `explain(linked: Linked, options?: ExplainOptions): Explanation`. `ExplainOptions` is `{ steps?, withhold? }`: `steps` (default true) includes each action's, rule's and flow's steps in words; `withhold` names more state entries whose values are not shown, beside the sensitive ones.
- `Explanation` is `{ id, version, name, summary, sections }`. `summary` is a list of `Line`s that answers in a few sentences what the app holds, what it does on its own, which outside services it uses, what it asks permission for, how people and agents use it, whether it runs code and where it can reach on the network. `sections` always holds these `Section`s, in this order: `state` (what it holds), `actions` (what it can do), `rules` (what it does on its own), `flows` (its processes), `capabilities` (what it uses from outside), `permissions` (what it asks permission for), `code` (code it runs), `surfaces` (how it can be used), `parts` (what it includes), `network` (where it can reach on the network), `roles`. `SectionId` is the union of these ids and `summary`.
- A `Section` is `{ id, title, pointer, intro, entries }`; an `Entry` describes one element (a state entry, an action, a grant request) as `{ pointer, kind, name, title, description?, lines }`; a `Line` is `{ text, pointer?, topic?, children? }`, where `topic` is a stable label such as `guard`, `confirm`, `step` or `sensitive` for viewers to style or filter on. The app's main sections are an entry of `surfaces` that lists them in order: a section by the screen it opens, the input it opens it with, what it shows as its count, when it is offered and its label; a repeated section as "one for each entry of" its list, with the names its `each` binds; and a group by its heading, with its sections. A change says which sections and groups came, went, moved or now read differently, naming a repeated section by its list and a section opened with input by that input.
- Prose is `Text`, a list of `Segment`s, so a viewer can tell generated wording from the author's: `text` (wording this package generates, never containing author strings), `author` (a description, reason or name the author wrote, with its `pointer`), `name` (a key from the definition in words: `cashDeposits` reads `cash deposits`), `literal` (a value written in the definition) and `formula` (an expression shown as written where no faithful phrase exists).
- `partGrants(linked): PartGrant[]` lists every grant request of every included definition, depth first in document order, each as `{ path, holder, name, grant, adjustments, pointer }`: the part names down to it, the definition that holds it, and how each including definition adjusted or declined it.

- When a picture the app carries has a `credit`, the explanation ends with a `credits` section whose intro lines give each credit, with the picture's `source` beside it. A picture without a credit is not listed, and an app none of whose pictures has a credit is explained exactly as if it had no assets. The bytes of a picture are never shown.
- A part whose definition came with the file as a carried copy (core.md section 4), and a design system that did, are said to be carried in the file: in the summary (`Carried in the file: ...`, with a word that what they are called is the file's own claim), in the part's `resolved` line, and beside a further part's name. A carried copy is never printed.

### Change

- `explainChange(before: Linked, after: Linked): ChangeExplanation` says what an edit did. `ChangeExplanation` is `{ before, after, summary, permissions, changes }`, with `before` and `after` each `{ id, version, name }`.
- `permissions` holds every change that affects what the app may touch or who may make it act, and every new or altered outside effect within permissions the app already asks for (a capability call in any steps, a value fetched from a capability): widening changes first, then outside effects, then the rest. `changes` holds everything else, most important first.
- A picture the app carries that is added, removed or replaced is one change that names it with its type, its size in pixels where given and in bytes where it carries them. Carrying or leaving out a picture's bytes is no change, and no output ever shows them. `included` is left out the same way: a part carried in the file and the same part found elsewhere are no change, and a carried copy nothing reaches is not compared. A part that stayed the same while a part of it resolves to another definition is a change said within it (`In the included app ...`).
- A `Change` is `{ kind, section, pointer, permission, widens, outside, rank, text, details }`. `ChangeKind` is `added`, `removed` or `changed`. `widens` is true when the change widens what the app may touch or loosens a check; `outside` when it adds or alters an outside effect.

### Agent manifest

- `agentManifest(linked, options?: ManifestOptions): AgentManifest` builds the manifest of "Agent surface" in core.md. `ManifestOptions` is `{ conditions? }`: with the default `true`, each tool's `allow` guard is given in words.
- `AgentManifest` is `{ oadAgentManifest, id, version, meta, instructions?, tools, resources, events, requests, navigation?, grants }`. `oadAgentManifest` is `MANIFEST_FORMAT` (`'0.2'`).
- A `ManifestTool` is `{ name, description, inputSchema, outputSchema?, confirm, conditions? }`, with self-contained JSON Schema 2020-12 for input and output. A `ManifestResource` is `{ name, description?, schema, kind: 'stored' | 'derived' | 'sourced', source?, sensitive? }`. A `ManifestEvent` is `{ name, description?, payload? }`. A `ManifestRequest` is a grant request as the approver would see it: `{ name, part?, kind: 'capability' | 'code', capability?, contract?, scopes?, code?, reason, required, rate?, duration?, where?, operations?, personal }`, with each scope's description and sensitivity from its catalog. `navigation` lists the visual surface's main sections as the definition declares them, never the data they repeat for: a section is `{ view, label, labelComputed?, icon?, offeredWhen?, forEach? }`, where `forEach` says in words the list a repeated section offers one section for each entry of, and a group is `{ group, groupComputed?, offeredWhen?, sections }`. They say what a screen offers and never what anyone may do.
- `grants` is `null`: a definition cannot know what it was granted. `withHeldGrants(manifest, grants: HeldGrant[]): AgentManifest` returns a copy with the grants a host has issued. A `HeldGrant` is `{ request, part?, ... }`; its other members are the host's to choose.

### The agent surface and the network

These are the analyses the explanation, the manifest and the change explanation share, so all three agree.

- `agentTools(linked): string[]`: the actions an agent can call, in document order: every action that is not `internal`, narrowed by `tools.include` and `tools.exclude`, then the exported actions of parts that `tools.include` names as `part.action`. Empty without an agent surface.
- `agentResources(linked): string[]`: the state entries an agent can read: every entry that is neither sensitive nor `internal`, or exactly those `resources.include` names (the only way to expose a sensitive entry; an internal one never is), less `resources.exclude`, then the exported state of parts named as `part.name`. View state is never a resource.
- `agentEvents(linked): string[]`: the app events `events.include` lists.
- `egressOrigins(linked): EgressOrigin[]`: where the host may load content from on the app's behalf: the configured origin of each capability with the `egress` trait that has a grant request permitting egress, as `{ capability, origin?, configured?, grants, pointer }`. `origin` is set when the configuration names an origin statically; `configured` is the value as written when it is an expression or not an http origin; both are absent when the host supplies the origin.
- `reachableOrigins(linked): ReachableOrigin[]`: every origin the app's capability calls can reach, here and in included apps, which is wider than `egressOrigins`. Each is `{ capability, part, origin?, configured?, grants, sends, pointer }`, where each `OriginGrant` is `{ name, part, sends, loads }`. `sends` is true when a covered operation's effect is not `read`, or when that cannot be told. A part's capability that its parent maps onto its own reaches the parent's origin.

### Expressions, steps and values in words

- `describeExpression(source, context?): string` reads an expression as a phrase: `state.saved >= state.goal` reads `saved is at least goal`. Where no faithful phrase exists, the formula is shown as written, introduced by "the formula". `phraseExpression(source, context?): Text` gives the same as segments. `expressionKind(source, context?)` gives the kind of value it produces as far as can be told (`number`, `string`, `boolean`, `date`, `list`, `map`, `null` or `unknown`).
- `ExpressionContext` (every member optional) says how to read names: `linked` for the types of state entries; `input` (`action`, `grant` or `generic`), `inputFields`, `item`, `event`, `locals` and `viewState` for what those roots stand for where the expression sits; `withholdLiterals` to show values that could become the result as "a value written in the definition"; `condition` to read the expression as a condition or as a value.
- `describeSteps(steps, pointer, context: StepContext): Line[]` gives one line per step, with nested lines for branches, loops and error handling. `StepContext` adds to `ExpressionContext` the required `linked`, and `sensitive` (the entries whose values are withheld; by default the sensitive entries of `linked`), `itemEntry`, `reachingLocals` and `origin`, which the explanation fills in itself.
- `describeValue(value, context, pointer): ValueWords` gives a dynamic value in words, as `{ text, fields? }` with one line per field of a record or list: `{ amount: '=input.amount', note: 'Deposit' }` reads `a record` with the fields `amount: the amount given` and `note: “Deposit”`.

### Rendering

- `renderExplanation(explanation, format?: RenderFormat, options?: RenderOptions): string` and `renderChange(change, format?, options?): string` give plain text (`'text'`, the default) or `'markdown'`. With `{ pointers: true }` each line ends with the JSON Pointer it describes.
- `renderText(text: Text, format?): string` renders one piece of prose.
- `escapeMarkdown(text): string` escapes every character Markdown or HTML could give a meaning to, autolinks included.

## Behaviour

- **Never throws, always the same.** `explain` and `explainChange` never throw for a linked definition, even one that is not well formed: it is explained as far as it can be. Identical definitions give byte-identical output, and nothing depends on the locale, the time zone or the clock.
- **Sensitive values are never printed.** A state entry is sensitive when it says `sensitive: true`, or when it is derived from a sensitive entry (directly, through other derived entries or through a part's exported state) and does not say `sensitive: false` ("Sensitivity" in core.md). The explanation, the change explanation and the manifest never show the initial value of a sensitive entry, nor any value written in the definition that can end up in one: a literal written by a step, a default of an input that a step stores there, a value given to an included app that keeps it in a sensitive entry, an event payload `const`. One analysis decides this for all three: it follows values from where they are written (action inputs, flow event payloads, app event payloads, action outputs, state, view state, included apps) through every step, rule, handler and binding to a fixed point. Where it cannot follow a value, it treats the value as reaching a sensitive entry, and when it has spent its bound of work (4,000,000 edge evaluations) it stops and treats every value as reaching one. In the formula of a sensitive derived entry, a value the formula could produce is withheld, and a value it is only compared with is kept.
- **Author text is inert.** Text the author wrote is kept verbatim apart from control characters, which become spaces, invisible direction and zero-width characters, which are removed, and a length cap (1200 code points for most author text, 4000 for agent instructions, 160 for the app's name, 200 for a literal, 300 for a formula), marked `[shortened]` when cut. When rendered it is always set in quotation marks after a label this package writes, never at the start of a line; in Markdown every character with a meaning is escaped. So an author's words cannot forge a heading, a link or a line that looks like one of the package's statements. A name longer than 32 characters, or not shaped like a name, is shown exactly as written rather than in words. The manifest is data, and keeps author text verbatim.
- **Long expressions** (over 400 characters) are summarized by what they read rather than phrased.
- **The manifest** carries no state values and no `initial` values, so it is safe to publish. It drops the `default` from the schema of an input field whose value can reach a sensitive entry, and from the schema of a resource whose values are withheld. An app without an agent surface still has a manifest, with no tools, resources, events or instructions, that lists its identity and grant requests. Requests of included apps are listed as their parent narrowed them, and requests a parent declined are left out.
- **When a change widens.** A change whose effect cannot be told (a rewritten condition, for example) is treated as widening. Widening includes a new permission or a wider one, a removed or loosened check on who may act (`allow`, confirmation, `require`, a refusal in the steps), a tool or resource newly exposed to agents, more done on a schedule, more asked of people, and sending data to an origin the app only read from before. Included apps are compared too, and the apps they include in turn, and a change in what a catalog makes of a request is reported although the definition did not change. A removal that would break other apps without a new major version is called out.
- **Permissions given by use.** A request whose scopes its contract marks as given by use is explained as never asked in advance only when the contract is in the core catalog (`org.openappdefinition.core`), whose mark holds on every host. For a contract of any other catalog, the explanation and the change explanation say that a host which trusts that catalog does not ask for it and that any other host does. A request on a capability with the `background` or `egress` trait is always explained as asked, whatever its contract's scopes say.
- **Code is not asked.** A request to run a code module is explained as never asked, because the module runs in the host's sandbox and reaches nothing, and the summary counts such requests apart from those given by use. The explanation knows nothing of a host's providers, so a capability request is explained as asked even where a host's own service keeps it inside the app and does not ask.
- **Bounds.** Work follows the size of the definition and its parts: the analyses follow included apps at most 8 deep and nested steps at most 40 deep, a record lists at most 40 fields in words, and an action lists at most 12 lines for the checks of flow moves and other actions it is subject to.

## Running the tests

From `packages/inspect`:

```sh
npm test
npm run typecheck
```

`test/golden.test.ts` compares the explanation and manifest of every example and every valid conformance fixture with the files in `test/golden/`.
