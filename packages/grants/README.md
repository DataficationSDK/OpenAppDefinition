# @openappdefinition/grants

Permission enforcement and the audit trail for Open App Definition hosts.

A definition only requests grants. A host issues them when a principal approves, and checks every outside effect against them at one chokepoint. This package is that chokepoint's logic (`GrantStore`) and the log behind "inspectable by any user" (`AuditLog`). It depends only on `@openappdefinition/expr`, imports nothing from Node, and takes its clock and id generator as arguments, so every result is deterministic under test.

```ts
import { AuditLog, GrantStore } from '@openappdefinition/grants';

const log = new AuditLog({ now: () => new Date().toISOString(), newId: () => crypto.randomUUID() });
const grants = new GrantStore({ now: () => new Date().toISOString(), newId: () => crypto.randomUUID(), audit: log });

grants.grantAccess(app, alice, { actions: '*', resources: '*' }, alice);           // install
grants.issue(definition.grants.readSavings, {}, { app, request: 'readSavings', contract: 'com.example.finance:accounts', issuer: alice });
const r = grants.authorizeOperation({ app, capability: 'bank', scope: 'transactions.read', input, env });
if (!r.allowed) throw new Error(r.code);                                             // grant.denied, grant.expired or grant.rateLimited
```

## Model

An issued grant (`IssuedGrant`) is plain JSON and has one of four kinds:

| Kind | Held by | Lets the holder |
| --- | --- | --- |
| `capability` | an app instance | call operations of one capability alias, for the listed scopes |
| `code` | an app instance | run one code module |
| `access` | a person or agent | invoke the listed actions and read the listed state entries of one app instance |
| `authority` | a person or agent | approve capability requests for one contract, within scopes, conditions, rate and expiry |

Every grant records its `holder`, its `issuer`, when it was issued, and optionally when it expires, when it was revoked and which grant it was derived from (`parent`). `where` is a list of conditions that must all be exactly `true`.

`effectiveAccess(app, principal)` returns `{ actions, resources }`, each `'*'` or a sorted list: the union of what the principal's currently valid access grants to that instance cover, with exactly the validity, chain and `onBehalfOf` checks of `authorizeAction` and `authorizeResource`. It is for deciding what to show (an agent adapter lists only the tools and resources the agent can use). It writes nothing to the audit log, never throws (anything malformed gives empty lists) and does not look at rates: a grant whose rate window is full still counts, and a use is then refused with `grant.rateLimited`.

## Enforcement rules

- **Default deny.** Authorization calls never throw. A malformed argument, an accessor property, an expression error, a broken clock, an unexpected exception or a failing audit sink all end in a refusal with code `grant.denied`, `grant.expired` or `grant.rateLimited`.
- **Requests are an upper bound.** `issue` and `attenuateRequest` refuse a decision or attenuation that adds scopes, raises the rate or lengthens the duration. The result is re-checked against the request after every adjustment.
- **Delegation is attenuation only.** A derived grant keeps its parent's app, request, part, capability, contract, origin and code module; its scopes, actions and resources are subsets; its conditions include all of its parent's; its rate is no looser; and it expires no later. Any attempt to widen throws a `GrantError` with reason `widen`.
- **Chains.** A grant is valid only while it and every ancestor are unexpired, unrevoked and already issued. Revoking a grant invalidates every descendant at once. Authorization re-checks the whole chain on every call: every ancestor must cover the use, every condition in the chain must hold, and every rate in the chain must have room. A permitted use is counted against every rate in the chain, so delegated grants share their ancestors' windows.
- **Approval traces back to a person.** Only a person approves under their own authority. An agent must present an `authority` grant it holds for the same contract.
- **Exact matching.** Scope names, aliases, module names, actions and resources match by string equality (`http.read` never matches `http.readAll`). Part paths match exactly: a grant for part `a` covers neither part `b`, nor `a.b`, nor the parent definition. Origins match exactly and must be lowercase `scheme://host[:port]`.
- **Conditions.** A `where` must parse, may read only `input` and `env`, and may not call `random()` or `uuid()`; this is checked when a grant is issued, delegated or restored. At use it is evaluated with the default budget and no effects provider, against plain JSON copies of `input` and `env`. Anything other than exactly `true` refuses.
- **Events.** `authorizeEvent` decides whether a capability event may be delivered. It runs the same chain checks as an operation with the event payload standing in for `input`, so a narrowed grant lets through only the events its conditions accept, and a payload that lacks a field a condition reads is withheld. Delivery is not a use: rates are neither checked nor consumed. Nothing is written to the audit log, because a withheld event is the host filtering rather than the app being refused; the host records deliveries.
- **Rate limits** are sliding windows: a use counts while `addDuration(usedAt, per)` is later than now.
- **Expiry** takes effect at the expiry instant: a grant expiring at `T` refuses at `T`.

## Audit

`AuditLog` is append-only and bounded. Records carry `{ id, at, app, kind, principal?, surface?, cause?, data, outcome, error? }`. `query` filters by app, kind, principal (including principals acted on behalf of), time range, outcome and cause. `why(id)` returns the cause chain root first; `effects(id)` returns everything a record caused. `redact(value, paths)` replaces sensitive values with `[redacted]` and keeps the structure. Snapshots are plain JSON and are checked on restore.

When the log is full the oldest record is evicted. If a retained record still names it as a cause, it is kept as a tombstone with its identity, time, app, kind, principal and outcome but without `data` or `error`. Chains of evicted causes are collapsed: a retained record reaches the oldest known cause in at most two tombstone steps, and `omitted` says how many evicted records were skipped. At most twice `maxRecords` tombstones exist.

The grant store writes its own records when given an audit sink: `grant.issue`, `grant.delegate`, `grant.revoke`, and `grant.deny` for declined requests, refused issue, delegation and revocation attempts, and refused authorizations. A declined request is recorded by calling `issue` with the decision `false`: the record names the request, `decision: "declined"` and the person who declined, and carries `answered: false` when the issue context says nobody answered (`answered: false` in `IssueContext`: no approver, a failed approver, or no decision for that request). Denial records name the capability, scope, action or resource, and the grant that came closest to allowing the use (`grant`), but never the operation input. If the sink fails while issuing or delegating, nothing is issued. If it fails while revoking, the revocation still takes effect and the error is rethrown. If it fails while recording a refusal, the refusal stands.

## Decisions where the specification is silent

- **Who may approve.** A person who approves a capability or code request must hold a valid access grant to every action and resource of that app instance. An agent must hold an authority grant whose scopes include every scope of the request (not only the scopes it decides to issue), and the person at the root of that authority must hold such access too. Agents cannot approve code requests, and app principals cannot approve anything.
- **Authority grants** are created only by persons (`grantAuthority`); agents receive authority by delegation. A capability grant issued under authority derives from it: it adds the authority's conditions, expires no later, falls back to the authority's rate when the request has none, and the authority's rate counts every operation made under the grants it approved.
- **Access.** The first access grant of an app instance must be the installing person's own (`to` and `issuer` are the same person). Later access is derived from the issuer's own covering access grant, so revoking an owner's access revokes everything they shared. A person who held an earlier root grant of the instance may renew it. Access grants carry no conditions.
- **Acting on behalf of someone.** Access is never borrowed: the acting principal must itself hold the access grant. When `onBehalfOf` is set, the grant's chain must pass through each principal of the `onBehalfOf` chain, nearest first. A malformed, cyclic or over-deep (more than 16) chain refuses.
- **Capability and code grants stay with their app instance.** They may be narrowed for the same holder but not delegated to another principal.
- **Revocation** is permitted to the grant's holder and issuer and to the holder or issuer of any ancestor. It is idempotent and recorded once. A revoked grant stays revoked even if the clock moves backwards.
- **Choosing among grants.** Candidates are tried in order of earliest expiry (grants without expiry last), then earliest issue, then id by code point. The first that passes every check is used, so short-lived grants are spent first.
- **Refusal codes.** When several candidates fail, the reported code is the most specific: `grant.rateLimited`, then `grant.expired`, then `grant.denied`. Egress callers map a refusal to `egress.denied`.
- **Refusal messages.** A refusal's `reason` may reach the person or agent who asked, so it never names a grant id (it says, for example, that the grant for this use has reached its rate limit). The id of the grant that came closest is in the result's `grantId` and in the denial record's `grant`.
- **Comparing durations** is done without a starting instant and never errs towards permissive: a duration is no longer than another if it has no more calendar months and no more fixed time, or if its longest possible length (31 days per month) is no more than the other's shortest (28 days per month). `P30D` is therefore not accepted as a narrowing of `P1M`.
- **Comparing rates.** A rate is no looser than another if its count is no higher and its window no shorter. Rates with different windows that would be equivalent on average (`12 per 12 hours` against `24 per day`) are refused.
- **Durations and counts** must be positive: `P0D` and `count: 0` are refused.
- **Combining conditions.** A part attenuation's `where` is joined to the request's as `(a) && (b)` after each operand is parsed on its own, so text cannot escape its parentheses. A combination beyond the expression limits is refused.
- **Snapshot integrity.** `restore` checks structure: known shapes, unique ids, parents earlier in the list, no cycles, root grants issued by a person, every derived grant issued by its parent's holder and no wider than it, usage only for rate-limited grants. On its own it cannot detect a consistent edit, such as lengthening a root grant, removing a revocation or deleting usage. `sealSnapshot(snapshot, key, { sequence })` authenticates any JSON snapshot (the grant store's or the audit log's): the sealed form `{ format: "oad-sealed", version: 1, sequence?, text, mac }` holds the exact JSON text and an HMAC-SHA-256, computed with Web Crypto, over a domain label, the sequence and the text. `openSnapshot(sealed, key, { minSequence })` verifies the tag with `crypto.subtle.verify`, refuses anything malformed or altered and any sequence that is missing or below `minSequence` (reason `tampered`), and only then parses the text; pass the result to `restore`. The key is an HMAC SHA-256 `CryptoKey` or at least 32 bytes. What remains the host's job: generating the key and keeping it away from wherever snapshots are stored; giving each snapshot it writes a higher `sequence` and remembering the latest one somewhere an attacker cannot roll back, because without `minSequence` an older sealed snapshot (one taken before a revocation, for example) still opens; and rotating the key, since a snapshot sealed with a retired key keeps verifying under it.
- **Audit causes** must already be in the log and belong to the same app instance. Records about no single app (issuing authority) use `app: null`. The kind list is closed.

## Hosts must also

- Pass the same `input` to the provider that was authorized; conditions see a copy taken at authorization.
- Authenticate principals. The store trusts the `id` and `kind` it is given.
- Redact `sensitive` state before appending records.
