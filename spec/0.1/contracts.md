# Open App Definition (OAD) 0.1: Catalogs and Contracts

Status: working draft. Read `core.md` first.

## 1. Catalogs

A **catalog** is a versioned, publishable JSON document (`*.oadcatalog.json`) that holds **contracts**. A contract describes one reusable part: a **control** (a building block for visual and voice surfaces) or a **capability** (typed access to the outside world). Anyone can publish a catalog. The standard defines how parts are described, not which parts exist.

```json
{
  "oadCatalog": "0.1",
  "id": "org.openappdefinition.core",
  "version": "0.1.0",
  "meta": { "name": "OAD Core", "description": "Baseline controls and capabilities.", "publisher": "Open App Definition", "license": "Apache-2.0" },
  "types": {},
  "contracts": {}
}
```

`id` and `version` follow the same rules as a definition's. `types` is an optional object of shared type definitions, referenced from contracts by name. `contracts` is keyed by contract name (`^[a-z][a-zA-Z0-9]*$`).

A catalog MAY be **private**: scoped to an organization and distributed through that organization's host configuration. Private and public catalogs share one format, so a private catalog is published later by changing where it is hosted, not what it contains.

## 2. Contract shape

Controls and capabilities share one envelope, so vendors of either face the same rules.

```json
{
  "kind": "control",
  "intent": "Show progress toward a numeric target.",
  "since": "0.1.0",
  "interface": {},
  "surfaces": { "visual": { "support": "full" }, "voice": { "support": "degraded", "note": "Spoken as a percentage." } },
  "accessibility": { "role": "progressbar", "labelProp": "label" },
  "implementations": [],
  "requires": [],
  "distribution": { "license": "Apache-2.0" },
  "conformance": []
}
```

| Field | Declares | Required |
| --- | --- | --- |
| `kind` | `control` or `capability`. | yes |
| `intent` | What the part is for, written so an AI can choose it and an agent can understand it. | yes |
| `since` | Catalog version that introduced the contract. `deprecated` MAY name the version that deprecated it and a replacement. | no |
| `interface` | The typed surface of the part (sections 3 and 4). | yes |
| `surfaces` | For controls: per surface (`visual`, `voice`), `support` of `full`, `degraded` or `none`, with a `note` and optional `degradeTo` naming another contract in the same catalog to use instead. | controls |
| `accessibility` | For controls: `role` (a WAI-ARIA role name), `labelProp` (the prop that supplies the accessible name), and optional `keyboard` (array of `{ "key", "does" }`). Declared here so accessibility does not depend on each renderer. | controls |
| `implementations` | Array of `{ "adapter", "module", "digest" }` naming shipped implementations per adapter (`web`, `skia`, `native-ios`, `mcp`, `http`, and so on). Empty means descriptor-only: the host supplies its own. | no |
| `requires` | Array of `{ "contract", "scopes" }`: capabilities and scopes the part itself needs in order to work. A definition using the part MUST request grants that cover these, so a part can never quietly widen an app's permissions. | no |
| `distribution` | `license` (SPDX), optional `pricing` (`{ "model": "free" \| "paid" \| "metered", "terms": uri }`), optional `provenance` (`{ "source": uri, "build": uri }`). | no |
| `conformance` | Array of `{ "suite", "version", "result": "pass" \| "partial", "report": uri }` referencing conformance suite results. | no |

Compatibility within a catalog follows semver on the catalog version: within a major version, a contract MAY gain optional props, optional operation inputs, events and operations. Anything else is breaking.

## 3. Control interface

```json
"interface": {
  "props": {
    "value": { "type": "number", "description": "Current amount.", "bindable": false },
    "max":   { "type": "number", "description": "Target amount.", "default": 100 },
    "label": { "type": "string", "description": "Accessible name and visible caption." }
  },
  "events": {
    "press": { "description": "The user activated the control.", "payload": {} }
  },
  "slots": {
    "item": { "description": "Template for one row.", "scope": { "item": "any", "index": "integer" } }
  },
  "children": "none"
}
```

- `props` is a field map (core.md section 3.3) with one extra per-field key: `bindable` (default `false`). Only bindable props may appear in a node's `bind`.
- `events` maps an event name to a description and a `payload` field map.
- `slots` maps a slot name to a description and the `scope` variables the slot's template can read.
- `children` is `none`, `one` or `many`.
- Common props every control accepts without declaring them: `variant` (string, a design-system variant name), `hidden` (boolean), `disabled` (boolean).

## 4. Capability interface

```json
"interface": {
  "config": {
    "accountKind": { "type": "string", "description": "Which kind of account to read.", "required": false }
  },
  "operations": {
    "listTransactions": {
      "description": "List transactions, newest first.",
      "input":  { "since": { "type": "date", "required": false } },
      "output": "Transaction[]",
      "scope":  "transactions.read",
      "effect": "read"
    }
  },
  "events": {
    "transactionPosted": { "description": "A new transaction appeared.", "payload": { "transaction": { "type": "Transaction" } }, "scope": "transactions.read" }
  },
  "scopes": {
    "transactions.read": { "description": "Read your transactions.", "sensitivity": "high" }
  },
  "traits": []
}
```

- `operations.<name>` has `description`, `input` (field map), `output` (type reference), `scope` (the scope a grant must include to call it) and `effect`: `read` (no outside change, safe to retry and to use as a state `source`), `write` (changes data the capability manages), or `external` (acts in the world: sends, pays, publishes).
- `events.<name>` has `description`, `payload` (field map) and `scope`.
- `scopes.<name>` has a plain-language `description`, shown to approvers, and `sensitivity` of `low`, `medium` or `high`. Hosts SHOULD require stronger confirmation for higher sensitivity.
- `traits` is an array of strings that mark cross-cutting properties. Defined in 0.1: `background` (holding a grant on this capability permits unattended execution: timers and rules that run with no active surface), `offline` (operations work without a network and are queued or served locally by the provider), `multiUser` (the provider can supply identity and roles for more than one principal).
- Only operations with `effect: "read"` MAY be used as a state `source`.

## 5. Capability identity and equivalent providers

A definition references a capability by **contract** (`alias:name` within a catalog `id` and version range). A **provider** is an implementation of that contract registered with a host under a provider id. Two providers that implement the same contract are equivalent as far as the definition is concerned.

When several providers match, the host chooses. The choice SHOULD follow, in order: an explicit user choice, host or organization policy, the definition's `prefer` list, and then a host default. Hosts MUST show which provider is bound, and SHOULD disclose when a paid provider was selected and why. An AI selecting parts on a user's behalf MUST NOT bind a paid provider without the approver seeing its pricing terms.

## 6. Design systems

A design system is a JSON document (`*.oaddesign.json`):

```json
{
  "oadDesign": "0.1",
  "id": "com.example.brand",
  "version": "2.0.0",
  "meta": { "name": "Example Brand", "description": "House style." },
  "tokens": {
    "color":   { "accent": "#0b57d0", "surface": "#ffffff", "text": "#1f1f1f" },
    "space":   { "small": 4, "medium": 12, "large": 24 },
    "type":    { "body": { "family": "Inter", "size": 16, "weight": 400 }, "title": { "family": "Inter", "size": 24, "weight": 600 } },
    "radius":  { "medium": 8 },
    "motion":  { "quick": "120ms" }
  },
  "variants": {
    "org.openappdefinition.core:button": { "primary": { "emphasis": "high" }, "quiet": { "emphasis": "low" } }
  },
  "catalogs": [ { "id": "com.example.brand-controls", "version": "^1.0.0" } ],
  "agent": { "toolNaming": "camelCase", "errorStyle": "Say what failed and what to try next." }
}
```

- `tokens` groups named values. Token group names in 0.1: `color`, `space`, `type`, `radius`, `motion`. Renderers map token names onto their own styling.
- `variants` maps a fully qualified control (`catalogId:contractName`) to named prop presets. A node selects one with the common `variant` prop. Presets MAY set only props the contract declares.
- `catalogs` lists catalogs of custom controls that belong to the design system.
- `agent` holds conventions for agent surfaces generated under this design system.
- A design system MAY restyle and preset any control. It MUST NOT alter a contract's interface, accessibility role or required grants.

## 7. Trust and distribution

- **Digest.** As in core.md section 16, over the canonical JSON of the catalog, design system or definition.
- **Signature sidecar.** A file beside the document (`<name>.sig.json`) holds `{ "digest", "signatures": [ { "keyId", "algorithm", "value", "signedAt", "signer" } ] }`. `algorithm` is `ed25519` in 0.1. `signer` is a reverse-DNS identity that SHOULD match or be a parent of the document `id`. How hosts establish trust in keys (pinned keys, an organization root, a public registry) is host policy and outside 0.1.
- **Load policy.** A host MUST verify digests wherever a definition pins one. A host SHOULD verify signatures of catalogs that ship executable `implementations`, and MUST treat executable implementations from unsigned or untrusted catalogs as untrusted code.
- **Listing and certification.** Passing the conformance suite is recorded in `conformance`. Whether a registry requires it for listing is registry policy.
