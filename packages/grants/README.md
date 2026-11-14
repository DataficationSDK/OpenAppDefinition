# @openappdefinition/grants

Permission enforcement and the audit log for Open App Definition hosts.

A definition only requests grants. A host issues them when a person entitled to answer approves, and checks every outside effect against them at one chokepoint. This package is that chokepoint's logic (`GrantStore`) and the log of core section 15 (`AuditLog`). It depends only on `@openappdefinition/expr`, imports nothing from Node, and takes its clock and id generator as arguments, so every result is deterministic under test. It knows nothing of hosts, sessions or providers: the caller tells it who acts and what a contract says, and it decides.

```ts
import { AuditLog, GrantStore, personOf } from '@openappdefinition/grants';

const log = new AuditLog({ now: () => new Date().toISOString(), newId: () => crypto.randomUUID() });
const grants = new GrantStore({ now: () => new Date().toISOString(), newId: () => crypto.randomUUID(), audit: log });

grants.install(app, alice);                                                      // alice owns the instance
grants.declareRequests(app, [                                                    // at every load
  { request: 'readSavings', kind: 'capability', basis: basisOf('readSavings'), personal: false },
  { request: 'photos', kind: 'capability', basis: basisOf('photos'), personal: true },
], { by: loadingPrincipal });
grants.grantAccess(app, bob, { actions: memberActions, resources: '*', roles: ['finance'] }, alice);
grants.issue(definition.grants.readSavings, {}, { app, request: 'readSavings', contract: 'com.example.finance:accounts', issuer: alice });
const r = grants.authorizeOperation({
  app, principal: acting, capability: 'bank', operation: 'listTransactions', scope: 'transactions.read',
  contract: 'com.example.finance:accounts', input: inputWithDefaults, env,
});
if (!r.allowed) throw new Error(r.code);                                         // grant.denied, grant.expired or grant.rateLimited
const user = { ...acting, roles: grants.roles(app, acting, declaredRoles), person: personOf(acting) };
```

## Instances, owners and members

An instance is installed once, by its owner, a person (`install`). The owner receives the instance's root access grant: every action, every resource and, unless host policy names fewer (`install(app, owner, { roles })`), every declared role (`roles: '*'`). `owner(app)` and `instance(app)` say who owns an instance and what it declares. Every other person who uses it is a member and holds the access the owner gives with `grantAccess`, which derives from the owner's root grant; host policy that admits members acts through the owner. A member holds no role unless given one. Only the owner gives a person access; anyone holding access may delegate part of it to an agent.

## Declared requests

At every load the host declares the requests the instance's definition makes now (`declareRequests`): for each, its part path, name, kind (`capability` or `code`), `basis` and whether it is personal. The basis is an opaque string that stands for the request as it would be put to the approver: the request, the capability's contract, `config` (including values the host supplied) and origin, and for code the module's text. The store records the declaration with the instance, and it is part of the snapshot. It is the one place the store learns whether a request is personal and what its current basis is:

- `issue` and `decline` take `personal` and the basis from the declaration. A caller may pass either, and then it must agree; an answer for a request that is not declared, or for an earlier basis, is refused. Nothing is issued for an instance with no declaration.
- `authorizeOperation`, `authorizeEvent`, `authorizeEgress`, `authorizeCode` and `held` use a grant only while it answers its request as declared now: the same kind and basis, and a person exactly when the request is personal.
- A declaration that differs from the recorded one withdraws every capability and code grant that is not revoked, whatever its validity at that instant (expired, not valid yet because the clock went back, anything), whose request is no longer declared or no longer as declared, and forgets remembered declines that no longer match. Narrowing chosen by the approver does not change the basis, so such a grant stays.
- A declaration equal to the recorded one changes nothing and may be made by anyone. One that changes anything must come from the owner (updates are the owner's) or say that host policy made the change (`hostPolicy`, a short statement, for example that configuration the host supplies changed); otherwise it is refused and nothing changes. A change is recorded as an `update` record (`check: "declare"`, with `hostPolicy` when given), and each withdrawal and forgotten decline as a `grant.revoke` record caused by it.

## Model

An issued grant (`IssuedGrant`) is plain JSON and has one of four kinds:

| Kind | Held by | Lets the holder |
| --- | --- | --- |
| `capability` | an app instance, for the instance or for one `person` | call operations of one capability alias, for the listed scopes and, when given, only the listed `operations` |
| `code` | an app instance | run one code module, as the text whose `digest` it names |
| `access` | a person or agent | invoke the listed actions, read the listed state entries and hold the listed `roles` of one instance |
| `authority` | a person or agent | answer capability requests for one contract on behalf of the person who gave it, within scopes, conditions, rate and expiry |

Every grant records its `holder`, its `issuer`, when it was issued, and optionally when it expires, when it was revoked and which grant it was derived from (`parent`). `where` is a list of conditions that must all be exactly `true`. Capability and code grants carry the request name, the part path and the basis they were issued for. They belong to their instance and are never delegated; they derive only from the authority grant an agent answered under.

### One answer at a time

At most one live grant answers a request for the instance, or for one person: its **answer slot** (instance, part, request, person). A new answer while one is in force replaces it: the old grant is revoked as part of the same issue (the issue record names it in `replaces`, and its revocation record names the issue as its cause), and the new grant expires no later than the old one. A decline by someone entitled to answer replaces the answer in force the same way. The uses counted against a capability or code grant's `rate` belong to its slot, not to the grant: they outlive the grant however it dies (revocation, expiry, the revocation of an authority it was answered under, purging) for as long as they are inside their window, and every new answer to the slot starts from them, so answering again never resets or multiplies a rate. Only a declaration that removes the request or changes its basis clears the slot. An answer after the old one is dead starts a new lifetime, since someone entitled to answer decided again.

### Personal and instance grants

A personal grant is for the person who answered it and covers only work done on that person's behalf: by the person, by an agent acting for them, or by the app acting on their behalf. A grant for the instance covers whoever acts. Each grant counts its own `rate`, so a personal grant's rate is counted per person and an instance grant's per instance. A code request is never personal.

Every check takes the acting principal (`principal`, required, `null` when none acts), and every public call copies each principal it is given once into plain data (`copyPrincipal`) and decides on the copy only. The copy refuses a principal whose chain is cyclic or longer than 16, in which a person acts on behalf of someone, whose `person` member disagrees with its chain, or which holds accessor properties, so every entry point refuses it alike.

**The person an agent acts for is decided by the grant it uses, never by what it says.** An agent's access comes from the delegation alone: `onBehalfOf` records for whom it acts and lends it nothing. An agent whose `onBehalfOf` chain reaches no person acts for nobody: it may use any access grant it holds, with exactly the actions, resources and roles delegated to it; its person is `null`, so no personal grant or personal decline counts for it; and it cannot answer or delegate under authority. An agent whose chain reaches a person acts for that person only through access that person gave it: walking up from the access grant it uses, the first holder that is a person must be exactly the person it names, or that grant is not usable for it; a claim it cannot back is refused and never falls back to acting for nobody. An agent that holds access from two persons has two grants, and its claim selects between them; agents in the middle of the `onBehalfOf` chain lend nothing and change nothing. So a member's agent claiming the owner gets nothing of the owner's, although every access chain starts at the owner, and acting for nobody gives an agent nothing beyond the access delegated to it: under one grant it never gives more than acting for the right person would, and an agent that holds access from two persons has, acting for nobody, the actions, resources and roles of both grants and the personal grants of neither. The same rule decides `authorizeAction`, `authorizeResource`, `effectiveAccess`, `roles`, `auditReader`, whose personal grants and declines `authorizeOperation`, `authorizeEvent`, `authorizeEgress`, `held` and `declined` count, and delegating. An agent using authority acts for the person who gave the root of the authority chain and must name that person to delegate or answer under it. An app principal acting on behalf of someone is the host's own statement and is taken as it is (an agent it names is judged by the rule above, so the app acting for an agent that acts for nobody uses instance grants only), but must carry the id of the instance's app. A principal with no person can use no personal grant.

Who answers: an instance request (code included) is answered by the owner; a personal request by the person it is for, who must hold access. Either may delegate the answer to an agent with an authority grant for the contract (`grantAuthority`); the grant the agent issues is for the person whose authority it holds, never for anyone it claims to act for. An agent never answers a code request. Who revokes: an instance grant, by the owner; a personal grant, by its person or by the owner.

### Operations and egress

A request may list `operations`, names of operations and events of its capability. The grant then covers an operation or event only when it is under one of its scopes and named in the list. An approver may shorten the list (or give one where the request had none) and a parent may shorten a part's list with `attenuateRequest`; neither may lengthen it. `authorizeOperation` takes the operation's name and `authorizeEvent` the event's. Egress (`authorizeEgress`) takes `reads`, every read operation of the egress capability's contract with its scope: a grant permits a request when its chain holds one of those scopes and, when it lists operations, names that read operation. Without `reads` the check is refused, so the contract's read operations must be looked up for every egress check.

### Code

A code grant names the digest of the module text it was issued for (`digest`, required at issue). `authorizeCode` takes the digest of the text about to run, also required, and refuses when it is not the one the grant was issued for.

### What was granted

`held({ app, request, part, principal })` answers `grants.<name>.held`: whether an issued, unexpired, unrevoked grant answering the request as declared is in force for the instance, or for the principal's person when the request is personal. It consults no rate or condition, writes nothing, never throws, and looks only at the grants of that one request.

### Roles

`roles(app, principal, declared)` gives `user.roles`: the roles the principal's own valid access grants carry, limited to the declared role names. `onBehalfOf` lends nothing, and an app principal holds none. `effectiveAccess` gives the actions, resources and roles the principal may currently use.

## Enforcement rules

- **Default deny.** Authorization calls never throw. A malformed argument, an unknown member, a missing principal, operation, contract or digest, an accessor property, an expression error, a broken clock, an unexpected exception or a failing audit sink all end in a refusal with code `grant.denied`, `grant.expired` or `grant.rateLimited`.
- **Requests are an upper bound.** `issue` and `attenuateRequest` refuse a decision or attenuation that adds scopes or operations, raises the rate or lengthens the duration. The result is checked against the request after every adjustment.
- **Depth.** One rule, in one function, for `delegate`, answering under authority and `restore`: no grant of any kind is more than 16 grants below the root of its chain. Answering under an authority that is already 16 below its root is refused with reason `limit`, so the store never writes a snapshot it would refuse.
- **Delegation is attenuation only.** Access and authority grants may be delegated, never to their own holder. A derived grant keeps its parent's app and contract; its scopes, actions, resources and roles are subsets; its conditions include all of its parent's; its rate is no looser; and it expires no later. A delegation carries a role only when it names one. Any attempt to widen throws a `GrantError` with reason `widen`.
- **Chains.** A grant is valid only while it and every ancestor are unexpired, unrevoked and already issued. Revoking a grant invalidates every descendant at once. Authorization checks the whole chain on every call: every ancestor must cover the use, every condition in the chain must hold, and every rate in the chain must have room. A permitted use is counted against every rate in the chain.
- **Parts.** A call made by a part's steps is covered only by grants for that part's requests, and a call by the parent's steps only by the parent's: part paths match exactly. Each request has its own grant and rate.
- **Exact matching.** Scope names, aliases, operation names, module names, actions, roles and resources match by string equality (`http.read` never matches `http.readAll`). Origins match exactly and must be lowercase `scheme://host[:port]`. Only grants for exactly the check's contract are candidates.
- **Conditions.** A `where` must parse, may read only `input` and `env`, and may not call `random()` or `uuid()`; this is checked when a grant is issued, delegated or restored. One condition is at most 10000 code points (the expression package's own limit, also checked here), and a grant carries at most 32 conditions (`MAX_CONDITIONS`), those of every grant it derives from included: a longer list is refused with reason `limit` before any of it is parsed, on issue and on delegation, and a snapshot holding one is refused. Duplicates are found with a set. At use it is evaluated with the default budget and no effects provider, against plain JSON copies of `input` and `env`. Anything other than exactly `true` refuses. `input` is evaluated as given: **the caller passes the operation input after the contract's defaults are applied**, so a field the call left out reads as its default.
- **Events.** `authorizeEvent` decides whether a capability event may be delivered. It runs the same chain checks as an operation with the event's name for the operation and its payload for `input`, so a narrowed grant lets through only the events its list names and its conditions accept, and a payload that lacks a field a condition reads is withheld. On a personal capability the caller passes the person the event concerns. Delivery is not a use: rates are neither checked nor consumed. Nothing is written to the audit log; the host records deliveries.
- **Rate limits** are sliding windows: a use counts while `addDuration(usedAt, per)` is later than now. A capability or code grant counts in its answer slot's window, an access or authority grant in its own. A window keeps at most 10000 entries (`MAX_ENTRIES`) and does constant work per use. For a count of at most 10000 every use is kept; above it, uses are kept per slice of time and each counts until the end of its slice plus the window, so the window can refuse early but never allows more than `count` uses in any window. When the clock goes back, a use that a check already saw leave the window does not come back.
- **Expiry** takes effect at the expiry instant: a grant expiring at `T` refuses at `T`.

## Bounds

- **Dead grants are purged.** A grant that is revoked or expired, or derives from one that is, is removed whenever the store changes (its audit records stay). A grant not valid yet because the clock went back is kept. Revoking an id the store no longer holds is refused with reason `unknown`.
- **Room per instance.** An instance holds at most `maxPerInstance` live grants and remembered declines (default 10000), and the authority deriving from one person is bounded the same way; beyond it, issuing is refused with reason `limit`.
- **Room per member.** At most `maxDelegations` live grants (default 100) derive by delegation below any one member's access, or below one authority a person gave, so one member or agent cannot use up the instance's room; after it is cut off the owner can still issue, give access and decline.
- **Acts per member and per authority.** Between two changes of the declaration, a member, together with every agent below them, may make at most `maxActs` acts that write a record kept for the life of the instance (default 10000): answering a request, remembering a decline, delegating, revoking. Acts done under an authority (answering and declining) count against that authority's root authority grant, under the same limit, whoever gave it, the owner included; a new authority starts a new count of its own, and when a member gave it, its acts also count against the member's budget. The owner's own direct acts do not count.
- **Every check a host makes per request** (`roles`, `effectiveAccess`, `auditReader`, the `authorize*` calls, `held`, `declined`) looks only at the grants indexed for the principal, capability, module, origin or request in question, and walks chains of at most 17 grants, so its time does not grow with dead or unrelated grants.

**What bounds the records kept for life.** Records belonging to no instance (giving and delegating authority) are ordinary. An instance's kept records are: records of the owner's own direct acts; the `update`, withdrawal and forgotten-decline records of each change of the declaration, at most one withdrawal per live grant and one per remembered decline; per member and per change of the declaration, at most `maxActs` acts (each writing at most two records, an answer and the revocation of the one it replaced) from that member and the agents below them; and per root authority grant and per change of the declaration, at most `maxActs` such acts done under it. A further decline of a request whose decline is remembered, for the same basis, writes no record, whoever declines. So the kept records grow only with what the owner controls: the requests declared, the people given access, the authorities given, and the updates made (and with changes the host makes as stated host policy). Acts under authority a member gave count against the member's own budget as well, so a member who gives new authority starts no fresh count.

## Declined requests

`decline(request, context)` records that a request was declined: which request, who, and when. With `answered: true` the decliner must be entitled to answer; a decline given while an answer is in force replaces it (the answer is revoked, recorded with the decline as its cause, and the slot's counted uses stay); and the decline is remembered: `declined(query)` returns it while the request's declared basis is unchanged, for the instance (an instance request) or for the person concerned (a personal request), so the host does not ask again. Issuing a grant for the request forgets the decline, and so does a declaration that changes the request. With `answered: false` nobody entitled was present: the decline is recorded for that use only and the request is asked again later; while an answer is in force such a decline changes nothing and writes nothing, and the result says `inForce: true`. `decline` returns the id of its audit record, which the host gives as the `cause` of the record of a load that failed because of it. `issue` refuses `false`.

## Audit

`AuditLog` is append-only. Records carry `{ id, at, app, kind, principal?, surface?, cause?, data, outcome, error?, count?, until? }`; the kinds are those of core section 15 (`AUDIT_KINDS`). `query` filters by app, kind, principal (including principals acted on behalf of), time range, outcome and cause. `why(id)` returns the cause chain root first; `effects(id)` returns everything a record caused. `redact(value, paths)` replaces sensitive values with `[redacted]` and keeps the structure.

- **Retention.** An instance's records of grants (`grant.issue`, `grant.delegate`, `grant.revoke`, `access`, and `grant.deny` records of declines a person entitled to answer gave) and of updates are kept for the life of the log (`keptForLife`). Every other record is ordinary, refused operations, refused attempts to issue, unanswered declines and records of no instance included: when more than `maxRecords` ordinary records are held, the oldest is evicted, so a principal that provokes refusals in a loop cannot make the log grow. An evicted record that a retained record still names as its cause is kept as a tombstone with its identity, time, app, kind, principal and outcome but without `data` or `error`; tombstone chains are collapsed so that a retained record reaches the oldest known cause in at most two tombstone steps, and `omitted` says how many evicted records were skipped.
- **Coalescing.** `append(input, { coalesce: { key, within } })` folds a record into the open record of the same key, when that record has the same app, kind, retention class, principal, surface, cause, outcome and error and was first appended less than `within` before: the open record takes the new data, its `count` grows and `until` moves. A record kept for life never coalesces. Use one key per `every` rule and session with `within: "PT1M"` for timer firings under a minute apart, and one key per binding while a person types for `state` writes. The caller decides when to coalesce.
- **Readers.** `readFor(app, reader, filter)` returns the records of one instance that a reader may see, already reduced. Build the reader with `GrantStore.auditReader(app, principal, actions)`: it names the instance it was made for, whether the principal is the owner, a member or an agent, and whether it holds full access (an empty list of actions never gives full access); it is `null` for a principal without access. `readFor` and `whyFor` refuse a reader made for another instance, and never follow a cause chain into another instance. The owner reads everything in full. A member reads in full the records of their own invocations and of what those caused (decided by walking the cause chain), and the rest in outline. An agent reads in full only its own invocations, in outline what those caused and, with full access, every other record, and nothing else. A record is a reader's own when its principal is exactly the reader. A `principal` filter matches only records given in full. `whyFor(app, id, reader)` walks a cause chain the same way.
- **Outlines.** An outline (`AuditOutline`, `outline: true`) keeps id, time, app, kind, cause, outcome, the error's code, `count` and `until`, and from `data` only the members `OUTLINE_FIELDS` names for its kind, and only when they are short strings, numbers, booleans, `null` or short lists of short strings. It never carries inputs, outputs, messages, the surface or who acted.

| Kind | Outline keeps from `data` |
| --- | --- |
| `action` | `action`, `part`, `phase` |
| `operation` | `capability`, `operation`, `part`, `phase`, `repeated` |
| `event` | `capability`, `event`, `part` |
| `egress` | `origin`, `part` |
| `code` | `module`, `part` |
| `rule` | `rule`, `part`, `phase`, `depth` |
| `flow` | `flow`, `part`, `from`, `to`, `transition`, `after` |
| `handler` | `handler`, `part` |
| `timer` | `rule`, `flow`, `source`, `part`, `every`, `after` |
| `state` | `bind`, `entry`, `part` |
| `lifecycle` | `event`, `phase`, `definition`, `version`, `request`, `part` |
| `update` | `check`, `requests`, `fromVersion`, `fromDigest`, `toVersion`, `toDigest` |
| `access` | `check` |
| `grant.issue` | `check`, `request`, `part`, `personal`, `capability`, `module` |
| `grant.delegate` | `check`, `request`, `part` |
| `grant.deny` | `check`, `request`, `part`, `personal`, `capability`, `operation`, `scope`, `module`, `action`, `resource`, `decision`, `answered` |
| `grant.revoke` | `request`, `part`, `withdrawn`, `forgotten`, `replaced` |

The grant store writes its own records when given an audit sink: `grant.issue` (installing, answering, authority), `grant.delegate` (access given, delegation), `grant.revoke` (revocation, replacement, withdrawal, forgotten declines), `update` (a changed declaration), and `grant.deny` for declines, refused attempts to issue, delegate, revoke, declare or decline, and refused authorizations. Denial records name the capability, operation, scope, action or resource, and the grant that came closest to allowing the use (`grant`), but never the operation input. If the sink fails while issuing or delegating, nothing is issued. If it fails while revoking or withdrawing, the revocation still takes effect and the error is rethrown. If it fails while recording a refusal, the refusal stands.

## Messages

No message the store produces names a grant id or quotes the text of a condition: refusals say what was refused (`the permission this app holds for people does not include find`, `no permission for this app instance, or of the person this is done for, covers bank.listTransactions`), and the id of the grant that came closest is in the result's `grantId` and in the denial record. Errors about a snapshot name a grant by its position in the snapshot.

## Persistence

`snapshot()` gives `{ format: "oad-grants", version: 2, instances, grants, usage, slots, declines }`: each instance with its owner, declared requests and what its members and root authorities have spent of `maxActs`; every grant that is not dead; the rate windows of access and authority grants (`usage`) and of answer slots (`slots`, each with the rate it counts under), as `[datetime, uses]` entries; and the remembered declines. `restore` reads exactly that version: an earlier snapshot is refused with reason `tampered` and a message that says it was written for OAD 0.1 and that this store reads version 2 only. It is never converted: grants and declines must be asked for again. The audit log's snapshot is `{ format: "oad-audit", version: 2, entries }` and is likewise refused in any other version.

`restore` checks that a snapshot is well formed and consistent: known shapes; unique ids and instances; every grant's instance installed; parents earlier in the list; no cycles; a root access grant held and issued by the owner; every capability and code grant answering a request its instance declares, with the declared kind and basis and a person exactly when the request is personal, answered by the owner (instance requests) or its person (personal requests), directly or through that person's authority, and at most one in force per request and person; every derived grant issued by its parent's holder to another holder, no wider than it, and at most 16 below its root; a person given access only by the owner; usage only for rate-limited access and authority grants and within a window's bounds; slots only for declared requests as declared, within a window's bounds; acts only for authority grants the snapshot holds; at most 32 conditions on any grant; and remembered declines only for declared requests as declared. Dead grants are then purged.

**What `restore` cannot detect.** It checks consistency, not authenticity: anything a consistent author could have written passes. In particular, an edit to an unsealed snapshot can, without being detected: add a grant that looks answered by the owner or a member (a new capability, code or access grant, a new member, or new roles); widen a root grant (its scopes, operations, conditions, rate) or lengthen or remove its expiry, since a root grant has nothing to be checked against; bring back a grant that was revoked or withdrawn, or delete one; remove uses from a rate window or an answer slot, or make them older; add, remove or move a remembered decline; change the declared requests together with the grants that answer them; change the owner together with the root access grant; reset what members have spent of `maxActs`; change any time consistently; and, in the audit log, delete records or append consistent ones. **A host that cannot protect its storage must seal snapshots.** `sealSnapshot(snapshot, key, { sequence })` authenticates any JSON snapshot (the grant store's or the audit log's): the sealed form `{ format: "oad-sealed", version: 1, sequence?, text, mac }` holds the exact JSON text and an HMAC-SHA-256, computed with Web Crypto, over a domain label, the sequence and the text. `openSnapshot(sealed, key, { minSequence })` verifies the tag with `crypto.subtle.verify`, refuses anything malformed or altered and any sequence that is missing or below `minSequence` (reason `tampered`), and only then parses the text; pass the result to `restore`. The key is an HMAC SHA-256 `CryptoKey` or at least 32 bytes. What remains the host's job: generating the key and keeping it away from wherever snapshots are stored; giving each snapshot it writes a higher `sequence` and remembering the latest one somewhere an attacker cannot roll back, since without `minSequence` an older sealed snapshot (one taken before a revocation, for example) still opens; and rotating the key.

## Decisions where the specification is silent

- **Owner and approval.** The owner must still hold valid access to answer a request. A person answering a personal request must hold access themselves; access an agent holds does not count.
- **Choosing among grants.** Candidates are tried in order of earliest expiry (grants without expiry last), then earliest issue, then id by code point. The first that passes every check is used, so short-lived grants are spent first.
- **Refusal codes.** When several candidates fail, the reported code is the most specific: `grant.rateLimited`, then `grant.expired`, then `grant.denied`. Egress callers map a refusal to `egress.denied`.
- **Comparing durations** is done without a starting instant and never errs towards permissive: a duration is no longer than another if it has no more calendar months and no more fixed time, or if its longest possible length (31 days per month) is no more than the other's shortest (28 days per month). `P30D` is therefore not accepted as a narrowing of `P1M`.
- **Comparing rates.** A rate is no looser than another if its count is no higher and its window no shorter. Rates with different windows that would be equivalent on average (`12 per 12 hours` against `24 per day`) are refused.
- **Durations and counts** must be positive: `P0D` and `count: 0` are refused.
- **Combining conditions.** A part attenuation's `where` is joined to the request's as `(a) && (b)` after each operand is parsed on its own, so text cannot escape its parentheses. A combination beyond the expression limits is refused.
- **Audit causes** must already be in the log and belong to the same app instance. Records about no single app (issuing authority) use `app: null`.

## Hosts must also

- Pass the same `input` to the provider that was authorized, after the contract's defaults are applied; conditions see a copy taken at authorization.
- Authenticate principals. The store trusts the `id`, `kind` and `onBehalfOf` it is given, and decides an agent's person from the grant it uses: present an agent that acts for a person with that person at the end of its `onBehalfOf` chain, and one that acts for nobody with a chain that reaches no person. Present the app principal with the instance's app id.
- Declare the instance's requests at every load, saying truthfully whether each is personal and giving each a basis that changes whenever what the approver would be asked changes; look up a contract's read operations for egress; and compute the digest of the code text it is about to run.
- Redact sensitive values before appending records.
