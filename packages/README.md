# Reference implementation

The packages here check, explain, edit and run app definitions, for people in a browser and for agents over the Model Context Protocol, from one running instance. They are written in TypeScript and each has a README of its own.

| Package | Does |
| --- | --- |
| [`expr`](expr) | Parses and evaluates the expression language under a cost budget. |
| [`schema`](schema) | Validates documents against the JSON Schemas. |
| [`core`](core) | Links a definition to its catalogs, runs the semantic checks, computes digests, applies patches and history. |
| [`grants`](grants) | Issues, narrows, delegates and revokes permissions, authorizes every use, and keeps the audit log. |
| [`sandbox`](sandbox) | Runs code modules in an isolated engine with time, memory and stack limits. |
| [`runtime`](runtime) | Loads and runs a definition: state, actions, rules, flows, parts and one gate for every outside effect. |
| [`inspect`](inspect) | Explains a definition and a change to it in plain language, and builds the manifest agents read. |
| [`providers`](providers) | Reference providers for the core capabilities, a file store, and scripted providers that answer from a sample document. |
| [`mcp`](mcp) | Serves a running app to an agent over the Model Context Protocol: actions as tools, state as resources. |
| [`view`](view) | Resolves a running app's view into a plain tree that any painter can draw, with a session protocol for painters in another process. |
| [`web`](web) | Draws a resolved view in a browser, and provides the permission sheet, the confirmation dialog and the explanation, report and activity views. |
| [`host`](host) | The reference host for Node: one process that serves one running app to a person in a browser and to an agent at the same time, and keeps its state, grants and audit log. |
| [`cli`](cli) | The `oad` command: validate, explain, diff, patch with history and undo, run, serve to an agent, and serve the tools a model writes apps with. |
| [`authoring`](authoring) | What a model needs to write an app for a person: a guide in short topics, a look at an app's screens as text, and the tool server behind `oad author`. |

Every package is marked `private` in its `package.json`, so none can be published to a registry by accident; a release will lift that.

## The `oad` command

From the root of a clone, after `npm ci`:

```sh
node packages/cli/bin/oad.js run examples/trip-savings/trip-savings.oad.json --agent --open
node packages/cli/bin/oad.js explain examples/trip-savings/trip-savings.oad.json
node packages/cli/bin/oad.js validate examples/trip-savings/trip-savings.oad.json
node packages/cli/bin/oad.js guide start
node packages/cli/bin/oad.js help
```

The first runs an example that uses outside services, with an agent endpoint on the same running app, and prints the address to open and a client configuration for the agent. Without live services behind them, the examples answer from the `sample-data.json` beside each definition. The [`cli` README](cli/README.md) describes every command and option.

## Tests

The packages need Node 24.3 or later and run their TypeScript sources directly; there is nothing to build. From the root of a clone:

```sh
npm ci
npm run typecheck
npm test
```

`npm test` runs every package's tests, one package after another, then those of the examples, and takes about fifteen minutes on a recent machine. Tests that drive a real browser are skipped unless `OAD_CHROME` holds the path of a Chrome binary, such as `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` on macOS. [CONTRIBUTING.md](../CONTRIBUTING.md#running-the-tests) says how to run one package's tests or one file.

## Status

The implementation follows version 0.2 of the specification, a working draft. There is no voice host yet, and the providers are reference ones meant for trying apps out, not for production use. [`examples/FRICTION.md`](../examples/FRICTION.md) lists what the example apps found missing or awkward in 0.1, and [`spec/0.2/changes.md`](../spec/0.2/changes.md) lists what changed from 0.1.
