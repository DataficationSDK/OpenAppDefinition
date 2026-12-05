# Open App Definition (OAD)

Open App Definition is a standard for **app definitions**: small, portable, inspectable files that describe a working app. A person or an AI agent describes what it needs, an AI writes the definition by composing trusted parts, and any compliant host can run it, for people on a screen or for agents as callable tools.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/trip-savings-dark.webp">
  <img src=".github/assets/trip-savings-light.webp" width="825" alt="The example app Trip savings running in a browser: $175 saved so far, $4,825 still to save, $168.88 to put aside each week, a goal card with a progress bar and the buttons Change goal and Add cash, and a table of deposits.">
</picture>

The app in the picture is one file, [`examples/trip-savings/trip-savings.oad.json`](examples/trip-savings/trip-savings.oad.json), drawn by the reference host in this repository.

The project's site is **[openappdefinition.org](https://openappdefinition.org)**. Its [playground](https://openappdefinition.org/playground/) runs and edits apps in your browser with nothing to install, and it has the [example apps](https://openappdefinition.org/examples/), the [guide](https://openappdefinition.org/guide/), the [built-in components](https://openappdefinition.org/components/) and the [specification](https://openappdefinition.org/spec/).

The format is at version 0.2, a draft that may change before 1.0. The packages here are its reference implementation and are not published to a package registry yet.

## See an app running

You need Node 24.3 or later (`node --version` shows yours) and a clone of this repository. From the root of the clone:

```sh
npm ci
node packages/cli/bin/oad.js run examples/component-gallery/component-gallery.oad.json --open
```

The first command installs the dependencies; there is nothing to build. The second starts the component gallery, an example app that shows every built-in control, and opens it in your default browser. The gallery asks for no permissions, so the app itself is the first thing you see. If no browser opens, open the address the command prints. Press Ctrl+C in the terminal to stop the app. It keeps its data in a `.oad` folder in the folder you ran the command from, which git ignores.

Nothing checks the Node version for you: an older Node may stop with an error that does not mention the version.

## What a definition holds

A definition describes what an app does, never how a platform draws or runs it:

- **State, actions, rules and flows** are the app itself, with no user interface in them.
- **Capabilities** are typed access to the outside world, referenced by contract so any host can bind an equivalent provider.
- **Grants** are the permissions the app asks for. Nothing has an outside effect without one.
- **Surfaces** project the app for a kind of user: visual controls for people, tools and resources for agents, intents for voice. Every surface is optional.

The smallest complete app is at the start of the guide for writing apps, [`packages/authoring/guide/start.md`](packages/authoring/guide/start.md). The definitions of the example apps are in [`examples/`](examples), each with a README that says what it shows.

## More to try

Run an example that uses outside services, with an agent endpoint on the same running app:

```sh
node packages/cli/bin/oad.js run examples/trip-savings/trip-savings.oad.json --agent --open
```

The command prints the address to open and a client configuration for the agent. Without live services behind them, the examples answer from the `sample-data.json` beside each definition. Sample data is nobody's, so the host does not ask for permission to use it; App info lists what the app was given without asking, and a permission that reaches something real, such as another person, is asked in the page before the app opens. What an agent does shows up in the page as it happens, and an action marked as needing confirmation is put to the person in the page, never to the agent.

Have a model write an app for you, in a chat product that starts tool servers itself, such as the Claude desktop app:

```sh
node packages/cli/bin/oad.js author --print-config
```

The command prints the entry to add to the client's configuration. Then describe the app you want in your own words: the model writes the definition, and the chat shows the app itself, running on this computer. Where the chat product does not draw pages, the model gives you the app's address to open in a browser. What the app may reach outside itself is allowed by you, by a press of your own, and by nobody else.

Write an app yourself: `node packages/cli/bin/oad.js guide start` prints the first topic of the guide, and `node packages/cli/bin/oad.js guide` lists the others.

Other things the command does:

```sh
node packages/cli/bin/oad.js explain examples/trip-savings/trip-savings.oad.json
node packages/cli/bin/oad.js validate examples/trip-savings/trip-savings.oad.json
node packages/cli/bin/oad.js help
```

The [`cli` README](packages/cli/README.md) describes every command and option.

## Repository

| Path | Holds |
| --- | --- |
| [`spec/0.2/core.md`](spec/0.2/core.md) | The core specification. |
| [`spec/0.2/contracts.md`](spec/0.2/contracts.md) | Catalogs, contracts, design systems, trust. |
| `spec/0.2/schema/` | JSON Schemas. |
| `conformance/0.2/` | Fixtures and test vectors for any implementation. |
| `catalogs/` | The core catalog of controls and capabilities. |
| `examples/` | Example definitions. |
| `packages/` | TypeScript reference implementation. |

The specification also has chapters on [expressions](spec/0.2/expressions.md) and [validation](spec/0.2/validation.md). A host in another language can be built from the specification and checked against the fixtures in [`conformance/0.2/`](conformance/0.2), whose README says what each folder holds.

## Reference implementation

| Package | Does |
| --- | --- |
| [`expr`](packages/expr) | Parses and evaluates the expression language under a cost budget. |
| [`schema`](packages/schema) | Validates documents against the JSON Schemas. |
| [`core`](packages/core) | Links a definition to its catalogs, runs the semantic checks, computes digests, applies patches and history. |
| [`grants`](packages/grants) | Issues, narrows, delegates and revokes permissions, authorizes every use, and keeps the audit log. |
| [`sandbox`](packages/sandbox) | Runs code modules in an isolated engine with time, memory and stack limits. |
| [`runtime`](packages/runtime) | Loads and runs a definition: state, actions, rules, flows, parts and one gate for every outside effect. |
| [`inspect`](packages/inspect) | Explains a definition and a change to it in plain language, and builds the manifest agents read. |
| [`providers`](packages/providers) | Reference providers for the core capabilities, a file store, and scripted providers that answer from a sample document. |
| [`mcp`](packages/mcp) | Serves a running app to an agent over the Model Context Protocol: actions as tools, state as resources. |
| [`view`](packages/view) | Resolves a running app's view into a plain tree that any painter can draw, with a session protocol for painters in another process. |
| [`web`](packages/web) | Draws a resolved view in a browser, and provides the permission sheet, the confirmation dialog and the explanation, report and activity views. |
| [`host`](packages/host) | The reference host for Node: one process that serves one running app to a person in a browser and to an agent at the same time, and keeps its state, grants and audit log. |
| [`cli`](packages/cli) | The `oad` command: validate, explain, diff, patch with history and undo, run, serve to an agent, and serve the tools a model writes apps with. |
| [`authoring`](packages/authoring) | What a model needs to write an app for a person: a guide in short topics, a look at an app's screens as text, and the tool server behind `oad author`. |

Every package is marked `private` in its `package.json`, so none can be published to a registry by accident; a release will lift that.

The packages need Node 24.3 or later and run TypeScript sources directly. After `npm ci`, from the root of the clone:

```sh
npm test
npm run typecheck
```

`npm test` runs every package's tests, one package after another, then those of the examples; the whole run takes about eight to ten minutes on an eight-core machine. Tests that drive a real browser are skipped unless `OAD_CHROME` holds the path of a Chrome binary, such as `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` on macOS. Each browser a test starts has a profile of its own in the system's temporary folder and saves whatever a page downloads inside it, never in your Downloads folder, and the profile is removed when the test ends. [CONTRIBUTING.md](CONTRIBUTING.md#running-the-tests) says how to run one package's tests or one file.

## Status

Working draft of version 0.2. Everything may change. The reference implementation checks, explains, edits and runs definitions, for people in a browser and for agents over the Model Context Protocol, from one running instance. There is no voice host yet, and the providers are reference ones meant for trying apps out, not for production use. [`examples/FRICTION.md`](examples/FRICTION.md) lists what the example apps found missing or awkward in 0.1.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) has the layout, the conventions and how to sign your work. [SECURITY.md](SECURITY.md) says how to report a vulnerability. [`spec/0.2/changes.md`](spec/0.2/changes.md) lists what changed from 0.1.

## License

Apache-2.0. See [LICENSE](LICENSE).
