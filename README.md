# Open App Definition (OAD)

Open App Definition is a standard for **app definitions**: small, portable, inspectable files that describe a working app. A person or an AI agent describes what it needs, an AI writes the definition by composing trusted parts, and any compliant host can run it, for people on a screen or for agents as callable tools.

A definition describes what an app does, never how a platform draws or runs it:

- **State, actions, rules and flows** are the app itself, with no user interface in them.
- **Capabilities** are typed access to the outside world, referenced by contract so any host can bind an equivalent provider.
- **Grants** are the permissions the app asks for. Nothing has an outside effect without one.
- **Surfaces** project the app for a kind of user: visual controls for people, tools and resources for agents, intents for voice. Every surface is optional.

## Repository

| Path | Holds |
| --- | --- |
| [`spec/0.1/core.md`](spec/0.1/core.md) | The core specification. |
| [`spec/0.1/contracts.md`](spec/0.1/contracts.md) | Catalogs, contracts, design systems, trust. |
| `spec/0.1/schema/` | JSON Schemas. |
| `conformance/0.1/` | Fixtures and test vectors for any implementation. |
| `catalogs/` | The core catalog of controls and capabilities. |
| `examples/` | Example definitions. |
| `packages/` | TypeScript reference implementation. |

The specification also has chapters on [expressions](spec/0.1/expressions.md) and [validation](spec/0.1/validation.md).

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

The packages need Node 22.18 or later and run TypeScript sources directly.

```sh
npm install
npm test
npm run typecheck
```

## Status

Working draft of version 0.1. Everything may change. The reference implementation can check, explain and run definitions as a library. It does not yet include a screen renderer, a command-line tool, providers for the core capabilities, or an adapter that serves an app to agents. [`examples/FRICTION.md`](examples/FRICTION.md) lists what the example apps found missing or awkward in 0.1.

## License

Apache-2.0. See [LICENSE](LICENSE).
