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

## Status

Working draft of version 0.1. Everything may change.

## License

Apache-2.0. See [LICENSE](LICENSE).
