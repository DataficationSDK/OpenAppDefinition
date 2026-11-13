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

`id` and `version` follow the same rules as a definition's. `meta` has `name` and `description` (both required) and optional `publisher`, `license` and `homepage`. `types` is an optional object of shared type definitions, referenced from contracts by name and from definitions as `alias:TypeName`. `contracts` is required and is keyed by contract name.

**Names.** Contract names, and the names of props, outputs, events, slots, slot scope variables, operations, config fields, token and variant names, follow the name rule of core.md section 3. Scope names are one or more such names joined by dots (`transactions.read`).

A catalog MAY be **private**: scoped to an organization and distributed through that organization's host configuration. Private and public catalogs share one format, so a private catalog is published later by changing where it is hosted, not what it contains.

## 2. Contract shape

Controls and capabilities share one envelope, so vendors of either face the same rules.

```json
{
  "kind": "control",
  "intent": "Show progress toward a numeric target.",
  "since": "0.1.0",
  "interface": {
    "props": {
      "value": { "type": "number", "description": "Current amount." },
      "label": { "type": "string", "description": "Accessible name and visible caption." }
    }
  },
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
| `since` | Catalog version that introduced the contract. | no |
| `deprecated` | `{ "version", "replacement", "note" }`: the catalog version that deprecated the contract, and optionally the contract in the same catalog that replaces it and a note. | no |
| `interface` | The typed surface of the part (sections 3 and 4). | yes |
| `surfaces` | For controls: an entry for both `visual` and `voice`, each with `support` of `full`, `degraded` or `none`, a `note` (required when `degraded`), and optional `degradeTo` naming another contract in the same catalog to use instead when support is `degraded` or `none`. The host passes the replacement only the props it declares. | controls |
| `accessibility` | For controls: `role` (a WAI-ARIA role name, required), optional `alternateRoles` (other roles the host may use when it picks a different presentation, such as a `combobox` for a `listbox`, or when prop values make another listed role the correct one, such as `none` for a decorative image), optional `labelProp` (the prop that supplies the accessible name; omitted when the name comes from content or the role takes none), and optional `keyboard` (array of `{ "key", "does" }`). Key names are W3C UI Events `key` values, with `Space` for the space bar. Declared here so accessibility does not depend on each renderer. | controls |
| `implementations` | Array of `{ "adapter", "module", "digest" }` (all required) naming shipped implementations per adapter (`web`, `skia`, `native-ios`, `mcp`, `http`, and so on). Empty means descriptor-only: the host supplies its own. | no |
| `requires` | Array of `{ "contract", "scopes" }`: capabilities and scopes the part itself needs in order to work. `contract` is a contract name in the same catalog, or `catalogId:contractName` for another catalog. A definition using the part MUST request grants that cover these, so a part can never quietly widen an app's permissions. | no |
| `distribution` | `license` (SPDX), optional `pricing` (`{ "model": "free" \| "paid" \| "metered", "terms": uri }`, with `terms` required unless the model is `free`), optional `provenance` (`{ "source": uri, "build": uri }`, with `build` optional). | no |
| `conformance` | Array of `{ "suite", "version", "result": "pass" \| "partial", "report": uri }` referencing conformance suite results. `report` is optional. | no |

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
  "outputs": {
    "valid": { "type": "boolean", "description": "Whether every input inside currently meets its constraints." }
  },
  "slots": {
    "item": { "description": "Template for one row.", "scope": { "item": "any", "index": "integer" }, "required": true }
  },
  "children": "none"
}
```

All of `props`, `outputs`, `events` and `slots` are optional.

- `props` is a field map (core.md section 3.3) with two extra per-field keys. `bindable` (default `false`) marks a prop that may appear in a node's `bind` for a two-way binding; a bound prop counts as supplied when it is required. `remote` (default `false`) marks a prop whose value can make the host fetch from the network, such as an image address; such props fall under the egress rule of core.md section 6.3.
- `outputs` is a field map of values the control produces and the app can only read, such as a form's validity. An output MUST NOT share a name with a prop. A node receives one by naming it in `bind`; the host writes the bound state. Only `type` and `description` are meaningful on an output.
- `events` maps an event name to a description and a `payload` field map.
- `slots` maps a slot name to a description, the `scope` variables the slot's template can read (name to type reference), and `required` (default `false`).
- `children` is `none` (the default), `one` or `many`.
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

- `operations.<name>` has `description`, optional `input` (field map), optional `output` (type reference), `scope` (the scope a grant must include to call it), `effect` and optional `interactive`. `effect` is `read` (no outside change, safe to retry), `write` (changes data the capability manages), or `external` (acts in the world: sends, pays, publishes). `interactive: true` marks an operation that asks the person for something, such as picking a file or taking a photo; it needs an active surface and cannot be a state `source`.
- `events.<name>` has `description`, `payload` (field map) and `scope`. A grant condition written for the operations of a scope is applied to the payload of events under the same scope (core.md section 6), so an event SHOULD carry, under the same names, the fields those operations take as filters. An event that lacks them is withheld from every app whose grant is narrowed by them.
- `scopes.<name>` has a plain-language `description`, shown to approvers, and `sensitivity` of `low`, `medium` or `high`. Hosts SHOULD require stronger confirmation for higher sensitivity.
- `traits` is an array of strings that mark cross-cutting properties. The set is closed in 0.1: `background` (holding a grant on this capability permits unattended execution: timers and rules that run with no active surface), `offline` (operations work without a network and are queued or served locally by the provider), `multiUser` (the provider can supply identity and roles for more than one principal), and `egress` (the capability's config names one network origin in a field called `origin`, and a grant on it permits the host to fetch `remote` content from that origin, per core.md section 6.3).
- Only operations with `effect: "read"` that are not `interactive` MAY be used as a state `source`.
- An operation has exactly one scope. Where a permission should depend on an input value, use one scope and let the definition's grant narrow it with `where`.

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
    "color": {
      "surface": "#ffffff", "text": "#1f1f1f", "textMuted": "#5f6368", "outline": "#747775",
      "accent": "#0b57d0", "onAccent": "#ffffff",
      "neutral": "#5f6368", "info": "#0b57d0", "success": "#146c2e", "warning": "#8a5300", "danger": "#b3261e",
      "category1": "#0b57d0", "category2": "#b3261e", "category3": "#146c2e", "category4": "#8a5300",
      "category5": "#6b3fa0", "category6": "#00687a", "category7": "#a8326b", "category8": "#5f6368"
    },
    "space":   { "small": 4, "medium": 12, "large": 24 },
    "type":    { "body": { "family": "Inter", "size": 16, "weight": 400 }, "title": { "family": "Inter", "size": 24, "weight": 600 } },
    "radius":  { "medium": 8 },
    "motion":  { "quick": 120 }
  },
  "modes": {
    "dark": { "color": { "surface": "#121212", "text": "#f1f1f1" } }
  },
  "variants": {
    "org.openappdefinition.core:button": { "primary": { "emphasis": "high" }, "quiet": { "emphasis": "low" } }
  },
  "catalogs": [ { "id": "com.example.brand-controls", "version": "^1.0.0" } ],
  "agent": { "toolNaming": "camelCase", "errorStyle": "Say what failed and what to try next." }
}
```

- `meta` has `name` and `description` (both required) and optional `publisher` and `license`.
- `tokens` groups named values. Token group names in 0.1: `color`, `space`, `type`, `radius`, `motion`. Renderers map token names onto their own styling.
  - `color` values are `#rrggbb` or `#rrggbbaa`.
  - `space` and `radius` values are non-negative numbers in density-independent units (one unit is a CSS pixel at standard density).
  - `type` values are `{ "family", "size", "weight" }` with optional `lineHeight`. `family` is a font family name or one of the generic names `system-ui`, `serif`, `sans-serif` and `monospace`; `size` is in the same units as `space`; `weight` is an integer from 1 to 1000; `lineHeight` is a multiple of `size`.
  - `motion` values are durations in milliseconds, as numbers.
- `modes` optionally maps a mode name to a partial `tokens` object that overrides the base tokens while that mode is active. `dark` and `highContrast` are the well-known mode names; others are allowed, and a host ignores modes it does not offer. A mode MUST NOT introduce a token the base does not define.
- Definitions and catalogs refer to colors by token name, so portability needs a common minimum. Every design system MUST define these `color` tokens: `surface`, `text`, `textMuted`, `outline`, `accent`, `onAccent`, the tones `neutral`, `info`, `success`, `warning` and `danger`, and `category1` to `category8` for data series. It MUST define the `space` tokens `small`, `medium` and `large`. A host that meets an unknown token name uses its nearest default and reports the node as `degraded`. Text, tone and accent colors SHOULD reach a contrast ratio of at least 4.5:1 against the surface colors in every mode. Where a data-series color falls below 3:1 against its surface, hosts SHOULD keep labels or a tabular view of the same data available.
- `variants` maps a fully qualified control (`catalogId:contractName`) to named prop presets. A node selects one with the common `variant` prop. Presets MAY set only props the contract declares.
- `catalogs` lists catalogs of custom controls that belong to the design system.
- `agent` holds conventions for agent surfaces generated under this design system.
- A design system MAY restyle and preset any control. It MUST NOT alter a contract's interface, accessibility role or required grants.

## 7. Trust and distribution

- **Digest.** As in core.md section 16, over the canonical JSON of the catalog, design system or definition.
- **Signature sidecar.** A file beside the document (`<name>.sig.json`) holds `{ "oadSignature": "0.1", "digest", "signatures": [ { "keyId", "algorithm", "value", "signedAt", "signer" } ] }`. `algorithm` is `ed25519` in 0.1. The signed message is the UTF-8 bytes of the `digest` string, and `value` is the signature in unpadded base64url. `signedAt` is a UTC `datetime` written with `Z`. `signer` is a reverse-DNS identity that SHOULD match or be a parent of the document `id`. How hosts establish trust in keys (pinned keys, an organization root, a public registry) is host policy and outside 0.1.
- **Load policy.** A host MUST verify digests wherever a definition pins one. A host SHOULD verify signatures of catalogs that ship executable `implementations`, and MUST treat executable implementations from unsigned or untrusted catalogs as untrusted code.
- **Listing and certification.** Passing the conformance suite is recorded in `conformance`. Whether a registry requires it for listing is registry policy.
