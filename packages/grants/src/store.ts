/**
 * The grant store: records app instances, their owners and the requests
 * each instance's definition makes; issues, delegates, withdraws and
 * revokes grants; remembers declined requests; and is the single
 * chokepoint every outside effect is checked against.
 *
 * Every decision path default-denies. Authorization never throws: a
 * malformed argument, an expression error, a broken clock or any other
 * surprise is a refusal. No message the store produces names a grant id or
 * quotes the text of a condition.
 *
 * Dead grants (revoked, expired, or derived from one that is) are purged
 * whenever the store changes; their audit records stay. Grants are indexed
 * by instance, holder, capability, module, origin and request, so a check
 * looks only at the grants that could answer it.
 */

import type { AuditInput, AuditPrincipal, AuditReader, AuditSink } from './audit.ts';
import { describeGrant } from './describe.ts';
import type { DescribeOptions } from './describe.ts';
import { GrantError, fail } from './errors.ts';
import type { GrantErrorReason } from './errors.ts';
import type {
  AppRef,
  AuthorizationResult,
  DenialCode,
  GrantKind,
  GrantRequest,
  IssuedGrant,
  Principal,
  PrincipalRef,
  Rate,
  RateAllowance,
  Validity,
} from './model.ts';
import { MAX_BEHALF_DEPTH, copyPrincipal, personRefOf } from './person.ts';
import { rateNoLooser, readNarrowing, readRequest } from './request.ts';
import { addDuration, canonicalDateTime, toMs } from './time.ts';
import {
  ORIGIN_RE,
  QUALIFIED_CONTRACT_RE,
  cloneJson,
  compareCodePoints,
  isBasis,
  deepFreeze,
  isAppRef,
  isDigest,
  isId,
  isName,
  isAccessName,
  isPlainObject,
  isScope,
  onlyKeys,
  own,
  readAppRef,
  readOnce,
  readDuration,
  readPartPath,
  readPrincipalRef,
  readRate,
  readStrictPrincipalRef,
  readUniqueList,
  sameApp,
  samePath,
  sameRef,
} from './validate.ts';
import { MAX_ENTRIES, RateWindow } from './window.ts';
import { MAX_CONDITIONS, checkWhere, whereHolds } from './where.ts';

export interface GrantStoreOptions {
  /** Returns the current UTC datetime. Called once per operation. */
  now(): string;
  /** Returns a new grant id. Ids that are malformed or already used are refused. */
  newId(): string;
  /** Receives a record for every issue, delegation, decline, denial, withdrawal and revocation. */
  audit?: AuditSink;
  /**
   * Most live grants and remembered declines one app instance may hold, and
   * most live authority grants that derive from one person. Issuing beyond
   * it is refused with reason `limit`. Default 10000.
   */
  maxPerInstance?: number;
  /**
   * Most live grants that may be derived by delegation below any one
   * principal other than the owner: below a member's access, or below an
   * authority a person gave. Default 100. It keeps one member or agent from
   * using up the instance's room.
   */
  maxDelegations?: number;
  /**
   * Most acts that write a record kept for the life of the instance (an
   * answer, a remembered decline, a delegation, a revocation) one member
   * may make, together with every agent below them, between two changes of
   * the instance's declared requests. The owner's own acts do not count.
   * Default 10000. It bounds the log's records kept for life.
   */
  maxActs?: number;
}

/** A request the instance's definition makes now, as `declareRequests` records it. */
export interface DeclaredRequest {
  request: string;
  /** Part path of the definition that makes the request; absent or `[]` for the root. */
  part?: string[];
  kind: 'capability' | 'code';
  /** The request as it would be put to the approver now; opaque to the store. */
  basis: string;
  /**
   * Other forms of the same request that an answer may have been given
   * for and still answers: the request as it reads in each language an
   * approver may have read it in, when the host shows its reason in more
   * than one. Opaque to the store, like `basis`. A grant or a remembered
   * decline answers the request while its basis is `basis` or one of these.
   * Absent when the request has one form.
   */
  bases?: string[];
  /** Whether the request is on a capability whose contract has the `personal` trait. Never for code. */
  personal: boolean;
}

/** An installed app instance, its owner and the requests it declares. */
export interface InstanceRecord {
  app: AppRef;
  owner: PrincipalRef;
  installedAt: string;
  /** The requests last declared, or absent before the first declaration. */
  requests?: DeclaredRequest[];
}

export interface InstallOptions {
  /** The roles the owner holds. Default `'*'`: every role the definition declares. */
  roles?: string[] | '*';
  cause?: string;
}

export interface DeclareOptions {
  /** The principal whose load made the declaration. Required. */
  by: Principal | PrincipalRef;
  /**
   * Set when host policy, not the owner, made the change (for example
   * configuration the host supplies changed): a short statement of the
   * policy, 1 to 256 characters, recorded in the audit records. Without it
   * a declaration that changes anything must come from the owner.
   */
  hostPolicy?: string;
  cause?: string;
}

export interface Withdrawn {
  grant: string;
  request: string;
  part: string[];
  person?: PrincipalRef;
  /** `changed`: the request is no longer as it was put; `removed`: the definition no longer makes it. */
  reason: 'changed' | 'removed';
}

export interface Forgotten {
  request: string;
  part: string[];
  person?: PrincipalRef;
  reason: 'changed' | 'removed';
}

export interface DeclareResult {
  /** Whether the declaration differed from the one recorded. */
  changed: boolean;
  withdrawn: Withdrawn[];
  /** Remembered declines forgotten, so their requests are asked again. */
  forgotten: Forgotten[];
  /** Id of the `update` record of a changed declaration, when the audit sink returns one. */
  record?: string;
}

/**
 * Context of `issue` and `decline`: which instance and request, and who
 * answers it. Whether the request is personal, and its basis, come from
 * the instance's declaration.
 */
export interface IssueContext {
  app: AppRef;
  /** Name of the request in the definition's `grants`. */
  request: string;
  /** Part path when the request came from an included definition. */
  part?: string[];
  /** Optional. When given it must equal the declared basis: an answer to an earlier form of the request is refused. */
  basis?: string;
  /** Optional. When given it must equal what the declaration says. */
  personal?: boolean;
  /** `catalogId:contractName` of the bound capability. Required for capability requests. */
  contract?: string;
  /** The capability's configured origin, when its contract has the egress trait. */
  origin?: string;
  /** The digest of the module's text, `sha256-` and base64url. Required for code requests. */
  digest?: string;
  /** The principal answering. */
  issuer: Principal | PrincipalRef;
  /** Id of an authority grant the issuer holds. Required when the issuer is an agent. */
  authority?: string;
  /** Audit record that led to this. */
  cause?: string;
  /**
   * `issue` only. Set when the request is given by use: every scope it names
   * is marked `consent: "use"` by a contract the host trusts, so nobody was
   * asked, and the person's own act each time is the consent. The issuer is
   * still the one entitled to answer (the owner for an instance request, the
   * person for a personal one), and every check on who may answer applies
   * unchanged. The `grant.issue` record carries `byUse: true`. Refused for a
   * code request, which is never given by use, and while a decline of the
   * request stands for the instance or the person concerned, since a
   * declined or revoked request is given again only when someone entitled
   * to answer allows it.
   */
  byUse?: true;
  /**
   * `issue` only. Set when the request is contained: what is done under it
   * stays inside the app, so nobody was asked. A code request is contained
   * when the host runs its module in its sandbox; a capability request when
   * the host's own provider promises it for every scope the request names.
   * The issuer is still the one entitled to answer, and every check on who
   * may answer applies unchanged. The `grant.issue` record carries
   * `contained: true`. Refused together with `byUse`, and while a decline of
   * the request stands for the instance or the person concerned, as for a
   * request given by use.
   */
  contained?: true;
}

/** Context of `decline`. */
export interface DeclineContext extends Omit<IssueContext, 'byUse' | 'contained'> {
  /**
   * Required. `true` when a person entitled to answer (or an agent holding
   * their authority) declined: the decline is remembered and the request is
   * not asked again while its basis is unchanged. `false` when nobody
   * entitled was present to answer: the decline holds for that use only and
   * the request is asked again later.
   */
  answered: boolean;
}

export interface DeclineResult {
  /** Whether a decline is remembered for this request, so it is not asked again. */
  remembered: boolean;
  /**
   * Set when a decline nobody answered was given while an answer to the
   * request is in force: nothing was recorded and the answer stands.
   */
  inForce?: true;
  /** Id of the audit record of the decline (an earlier one when nothing new was written), when known. */
  record?: string;
}

/** A decline the store remembers. */
export interface RememberedDecline {
  app: AppRef;
  request: string;
  part?: string[];
  basis: string;
  /** The person a personal request was declined for. Absent for an instance request. */
  person?: PrincipalRef;
  /** Who declined: a person, or an agent holding their authority. */
  by: PrincipalRef;
  at: string;
}

export interface DeclineQuery {
  app: AppRef;
  request: string;
  part?: string[];
  /** Optional. When given it must equal the declared basis, or the answer is `null`. */
  basis?: string;
  /** The principal who would be asked. Its person decides which personal decline counts; `null` for none. */
  principal: Principal | null;
}

export interface HeldQuery {
  app: AppRef;
  request: string;
  part?: string[];
  /** The principal acting. Its person decides which personal grant counts; `null` for none. */
  principal: Principal | null;
}

export interface AccessSpec {
  actions: string[] | '*';
  resources: string[] | '*';
  /** Roles the holder has in the instance. Default none. */
  roles?: string[] | '*';
  expiresAt?: string;
}

export interface AuthoritySpec {
  contract: string;
  scopes: string[];
  where?: string | string[];
  rate?: Rate;
  expiresAt?: string;
}

/** How a delegated access or authority grant narrows its parent. Every field is optional. */
export interface DelegationNarrowing {
  scopes?: string[];
  actions?: string[] | '*';
  resources?: string[] | '*';
  /** Roles (access). Default none: a delegation carries a role only when it names it. */
  roles?: string[] | '*';
  /** Conditions added to the parent's. */
  where?: string | string[];
  rate?: Rate;
  expiresAt?: string;
  /** Lifetime from now; the earlier of this and `expiresAt` applies. */
  duration?: string;
}

export interface AuditOptions {
  cause?: string;
}

export interface OperationCheck {
  app: AppRef;
  /**
   * The principal acting (core section 6.4.4). Required. Only a grant for
   * the instance, or a personal grant of this principal's person, can cover
   * the call; an agent's person counts only when the person gave it the
   * access it holds. `null` when no principal acts; then no personal grant
   * can. An app principal must carry the id of the instance's app.
   */
  principal: Principal | null;
  /** The capability alias, in the namespace of the part whose steps made the call. */
  capability: string;
  /** The operation's name. A grant whose request lists operations covers only those it names. */
  operation: string;
  /** The scope the contract declares for the operation. */
  scope: string;
  /** `catalogId:contractName` of the bound capability. Only grants for exactly this contract are candidates. */
  contract: string;
  /**
   * The operation input after the contract's defaults are applied: grant
   * conditions read it as `input`, so a field the call left out must already
   * hold its default.
   */
  input?: unknown;
  env?: unknown;
  /** The part path of the definition whose steps made the call; absent or `[]` for the root. */
  part?: string[];
  cause?: string;
  /**
   * `true` for a call that repeats an effect already made under the same
   * `once` key (core section 8.3): the provider is not called again, so the
   * check needs a grant that covers the call and is not counted against any
   * rate.
   */
  repeated?: boolean;
}

export interface EventCheck {
  app: AppRef;
  /**
   * The principal the event would be delivered for: on a personal
   * capability, the person it concerns. Required; `null` when the event
   * concerns no person, so that only a grant for the instance can cover it.
   */
  principal: Principal | null;
  /** The capability alias, in the namespace of the part that receives the event. */
  capability: string;
  /** The event's name. A grant whose request lists operations covers only events it names. */
  event: string;
  /** The scope the contract declares for the event. */
  scope: string;
  /** `catalogId:contractName` of the bound capability. */
  contract: string;
  /** The event payload. Grant conditions see it as `input`. */
  payload?: unknown;
  env?: unknown;
  part?: string[];
}

/** A read operation of the egress capability's contract: its name and its scope. */
export interface ReadOperation {
  operation: string;
  scope: string;
}

export interface EgressCheck {
  app: AppRef;
  /** The principal the content is loaded for. Required; `null` for none. */
  principal: Principal | null;
  origin: string;
  path: string;
  query?: unknown;
  env?: unknown;
  /**
   * Every operation of the egress capability's contract whose `effect` is
   * `read`, with its scope. Required and non-empty. A grant permits the
   * request when it holds one of these scopes and, when its request lists
   * operations, names that operation (core section 6.3).
   */
  reads: ReadOperation[];
  part?: string[];
  cause?: string;
}

export interface CodeCheck {
  app: AppRef;
  module: string;
  /** Digest of the module text about to run. Required: a grant issued for other text does not cover it. */
  digest: string;
  part?: string[];
  cause?: string;
}

export interface ActionCheck {
  app: AppRef;
  principal: Principal;
  action: string;
  cause?: string;
}

export interface ResourceCheck {
  app: AppRef;
  principal: Principal;
  resource: string;
  cause?: string;
}

export interface GrantFilter {
  kind?: GrantKind;
  app?: Partial<AppRef>;
  /** Holder id. */
  holder?: string;
  /** Issuer id. */
  issuer?: string;
  capability?: string;
  request?: string;
  /** Exact part path; `[]` matches grants of the root definition. */
  part?: string[];
  /** Person id of a personal grant, or `null` for grants that are not personal. */
  person?: string | null;
  /** Parent id, or `null` for root grants. */
  parent?: string | null;
  /** Only grants that are (or are not) currently valid. */
  valid?: boolean;
}

/**
 * What a principal may currently use of one app instance: the actions it may
 * invoke, the state entries it may read and the roles it holds, each a
 * sorted list or `'*'` for all of them.
 */
export interface EffectiveAccess {
  actions: '*' | string[];
  resources: '*' | string[];
  roles: '*' | string[];
}

/** An instance as a snapshot holds it, with what its members have spent since the last change of its requests. */
export interface SnapshotInstance extends InstanceRecord {
  /** What has been spent of `maxActs`: by a member (`principal`), or under a root authority grant (`authority`, its id). */
  acts?: ({ principal: PrincipalRef; count: number } | { authority: string; count: number })[];
}

/**
 * The uses counted for one answer slot: one request, of one part, for the
 * instance or for one person. They outlive the grants that answer the slot
 * and every new answer starts from them.
 */
export interface SnapshotSlot {
  app: AppRef;
  request: string;
  part?: string[];
  person?: PrincipalRef;
  /** The rate the window counts under: that of the last answer used. */
  rate: Rate;
  uses: [string, number][];
}

export interface GrantSnapshot {
  format: 'oad-grants';
  version: 2;
  instances: SnapshotInstance[];
  grants: IssuedGrant[];
  /** Access or authority grant id to the uses its rate window still counts, as `[datetime, uses]`, oldest first. */
  usage: Record<string, [string, number][]>;
  /** The uses counted for each answer slot of a capability or code request. */
  slots: SnapshotSlot[];
  declines: RememberedDecline[];
}

interface Slot {
  app: AppRef;
  part?: string[];
  request: string;
  person?: PrincipalRef;
  window: RateWindow;
}

interface Now {
  iso: string;
  ms: number;
}

interface StoredDecline extends RememberedDecline {
  record?: string;
}

interface InstanceState {
  app: AppRef;
  owner: PrincipalRef;
  installedAt: string;
  requests: Map<string, DeclaredRequest> | undefined;
  /** Principal key to acts spent since the last change of the declaration. */
  acts: Map<string, number>;
}

const SNAPSHOT_VERSION = 2;
const DEFAULT_MAX_PER_INSTANCE = 10_000;
const DEFAULT_MAX_DELEGATIONS = 100;
const DEFAULT_MAX_ACTS = 10_000;
/** Most grants below a root grant in one chain. */
const MAX_DELEGATION_DEPTH = 16;
const MAX_POLICY_LENGTH = 256;

const KIND_KEYS: Record<GrantKind, readonly string[]> = {
  capability: ['app', 'request', 'part', 'basis', 'person', 'capability', 'contract', 'origin', 'scopes', 'operations'],
  code: ['app', 'request', 'part', 'basis', 'code', 'digest'],
  access: ['app', 'actions', 'resources', 'roles'],
  authority: ['contract', 'scopes'],
};
const COMMON_KEYS = ['id', 'kind', 'where', 'rate', 'holder', 'issuer', 'parent', 'issuedAt', 'expiresAt', 'revokedAt'];

const NARROWING_KEYS: Record<'access' | 'authority', readonly string[]> = {
  access: ['actions', 'resources', 'roles', 'rate', 'expiresAt', 'duration'],
  authority: ['scopes', 'where', 'rate', 'expiresAt', 'duration'],
};

const ISSUE_KEYS = ['app', 'request', 'part', 'basis', 'personal', 'contract', 'origin', 'digest', 'issuer', 'authority', 'cause'];

function appPrincipal(app: AppRef): PrincipalRef {
  return { id: app.instance, kind: 'app' };
}

function appKey(app: AppRef): string {
  return `${app.id.length}:${app.id}|${app.instance}`;
}

function refKey(p: PrincipalRef): string {
  return `${p.kind}\u0000${p.id}`;
}

function partKey(part: readonly string[] | undefined): string {
  return (part ?? []).join('.');
}

function localKey(part: readonly string[] | undefined, request: string): string {
  return `${partKey(part)}\u0000${request}`;
}

function requestKey(app: AppRef, part: readonly string[] | undefined, request: string): string {
  return `${appKey(app)}\u0000${localKey(part, request)}`;
}

function declineKey(app: AppRef, part: readonly string[] | undefined, request: string, person: PrincipalRef | undefined): string {
  return `${requestKey(app, part, request)}\u0000${person === undefined ? '' : person.id}`;
}

function readNameList(v: unknown, what: string, reason: GrantErrorReason): string[] | '*' {
  if (v === '*') return '*';
  return readUniqueList(v, isName, what, { nonEmpty: false }, reason);
}

/** The actions or resources of an access grant: names, or `part.name` for what a part exports. */
function readAccessList(v: unknown, what: string, reason: GrantErrorReason): string[] | '*' {
  if (v === '*') return '*';
  return readUniqueList(v, isAccessName, what, { nonEmpty: false }, reason);
}

function listCovers(list: readonly string[] | '*' | undefined, item: string): boolean {
  if (list === undefined) return false;
  return list === '*' || list.includes(item);
}

function listSubset(child: readonly string[] | '*' | undefined, parent: readonly string[] | '*' | undefined): boolean {
  if (child === undefined || parent === undefined) return child === parent;
  if (parent === '*') return true;
  if (child === '*') return false;
  return child.every((x) => parent.includes(x));
}

function scopesSubset(child: readonly string[] | undefined, parent: readonly string[] | undefined): boolean {
  if (child === undefined || parent === undefined) return child === parent;
  return child.every((s) => parent.includes(s));
}

/** A child's operation list is no wider than its parent's: no list is "every operation". */
function operationsSubset(child: readonly string[] | undefined, parent: readonly string[] | undefined): boolean {
  if (parent === undefined) return true;
  if (child === undefined) return false;
  return child.every((o) => parent.includes(o));
}

function samePerson(a: PrincipalRef | undefined, b: PrincipalRef | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return sameRef(a, b);
}

/** Whether a grant (or an authority in its chain) covers a name under a scope. */
function coversName(g: IssuedGrant, scope: string, name: string): boolean {
  if (g.kind !== 'capability' && g.kind !== 'authority') return false;
  if (!(g.scopes ?? []).includes(scope)) return false;
  return g.operations === undefined || g.operations.includes(name);
}

/**
 * Reads a list of conditions: at most `MAX_CONDITIONS`, each a valid
 * condition of at most `MAX_CONDITION_LENGTH` code points. A longer list is
 * refused with `limitReason` (`limit` for a live call, `tampered` for a
 * snapshot) before any of it is parsed. Duplicates are dropped.
 */
function readWhereList(v: unknown, what: string, reason: GrantErrorReason, limitReason: GrantErrorReason = reason === 'tampered' ? 'tampered' : 'limit'): string[] {
  if (v === undefined) return [];
  const items = typeof v === 'string' ? [v] : v;
  if (!Array.isArray(items)) fail(reason, `${what} must be an expression or a list of expressions`);
  if (items.length > MAX_CONDITIONS) fail(limitReason, `a permission carries at most ${MAX_CONDITIONS} conditions`);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const w = checkWhere(item, what, reason);
    if (!seen.has(w)) {
      seen.add(w);
      out.push(w);
    }
  }
  return out;
}

/** The union of condition lists, in order, without duplicates. */
function mergeWhere(...lists: readonly (readonly string[])[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const l of lists) {
    for (const w of l) {
      if (!seen.has(w)) {
        seen.add(w);
        out.push(w);
      }
    }
  }
  return out;
}

/** Refuses a grant whose conditions, its ancestors' included, exceed `MAX_CONDITIONS`. */
function requireConditions(where: readonly string[], reason: GrantErrorReason): void {
  if (where.length > MAX_CONDITIONS) fail(reason, `a permission carries at most ${MAX_CONDITIONS} conditions, those of the permissions it derives from included`);
}

/**
 * The one rule on depth: no grant is more than `MAX_DELEGATION_DEPTH` below
 * the root of its chain, whatever its kind. `chainLength` counts the grant
 * and every ancestor.
 */
function requireDepth(chainLength: number, reason: GrantErrorReason): void {
  if (chainLength - 1 > MAX_DELEGATION_DEPTH) fail(reason, `a permission may be at most ${MAX_DELEGATION_DEPTH} steps below the permission its chain starts from`);
}

function readDateTime(v: unknown, what: string, reason: GrantErrorReason): string {
  const c = canonicalDateTime(v);
  if (c === undefined) fail(reason, `${what} must be a UTC datetime`);
  return c;
}

function readStoredDateTime(v: unknown, what: string): string {
  const c = canonicalDateTime(v);
  if (c === undefined || c !== v) fail('tampered', `${what} must be a canonical UTC datetime`);
  return c;
}

function earlier(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return toMs(a) <= toMs(b) ? a : b;
}

function readPersonRef(v: unknown, what: string, reason: GrantErrorReason): PrincipalRef {
  const ref = readStrictPrincipalRef(v, what, reason);
  if (ref.kind !== 'person') fail(reason, `${what} must be a person`);
  return ref;
}

/** Reads one declared request, untrusted. */
function readDeclared(v: unknown, what: string, reason: GrantErrorReason): DeclaredRequest {
  if (!isPlainObject(v)) fail(reason, `${what} must be an object`);
  onlyKeys(v, ['request', 'part', 'kind', 'basis', 'bases', 'personal'], what, reason);
  const request = own(v, 'request');
  const kind = own(v, 'kind');
  const basis = own(v, 'basis');
  const personal = own(v, 'personal');
  if (!isName(request)) fail(reason, `${what}: request must be a name`);
  if (kind !== 'capability' && kind !== 'code') fail(reason, `${what}: kind must be capability or code`);
  if (!isBasis(basis)) fail(reason, `${what}: basis must be 1 to 128 characters of letters, digits and :_=+/.-`);
  if (typeof personal !== 'boolean') fail(reason, `${what}: personal must be true or false`);
  if (kind === 'code' && personal) fail(reason, `${what}: a code request is never personal`);
  const out: DeclaredRequest = { request, kind, basis, personal };
  const part = readPartPath(own(v, 'part'), `${what}: part`, reason);
  if (part !== undefined) out.part = part;
  const bases = own(v, 'bases');
  if (bases !== undefined) {
    if (!Array.isArray(bases) || bases.length > MAX_BASES || !bases.every(isBasis)) fail(reason, `${what}: bases must be a list of at most ${MAX_BASES} bases`);
    const others = [...new Set(bases as string[])].filter((b) => b !== basis).sort();
    if (others.length > 0) out.bases = others;
  }
  return out;
}

/** Most other forms a declared request may have: one per language an approver may read it in, and more. */
const MAX_BASES = 256;

/** Whether an answer given for `basis` answers the request as declared now. */
function accepts(d: DeclaredRequest, basis: string): boolean {
  return d.basis === basis || (d.bases !== undefined && d.bases.includes(basis));
}

/** Whether two declarations of a request have a form in common, so an answer to the one may answer the other. */
function overlaps(a: DeclaredRequest, b: DeclaredRequest): boolean {
  return accepts(a, b.basis) || (b.bases ?? []).some((x) => accepts(a, x));
}

function sameBases(a: DeclaredRequest, b: DeclaredRequest): boolean {
  const x = a.bases ?? [];
  const y = b.bases ?? [];
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

function sameDeclared(a: DeclaredRequest, b: DeclaredRequest): boolean {
  return a.request === b.request && samePath(a.part, b.part) && a.kind === b.kind && a.basis === b.basis && sameBases(a, b) && a.personal === b.personal;
}

/** Why a capability or code grant does not answer its declared request, or `null` when it does. */
function staleness(g: IssuedGrant, d: DeclaredRequest | undefined): 'changed' | 'removed' | null {
  if (d === undefined) return 'removed';
  if (d.kind !== g.kind || g.basis === undefined || !accepts(d, g.basis) || d.personal !== (g.person !== undefined)) return 'changed';
  return null;
}

/**
 * Reads a stored grant strictly, as found in a snapshot. Throws `tampered`.
 * `at` names the grant in messages by its position, never by its id.
 */
function readGrant(v: unknown, at: string): IssuedGrant {
  const r: GrantErrorReason = 'tampered';
  if (!isPlainObject(v)) fail(r, `${at} must be an object`);
  const kind = own(v, 'kind') as GrantKind;
  if (typeof kind !== 'string' || !Object.prototype.hasOwnProperty.call(KIND_KEYS, kind)) fail(r, `${at} has an unknown kind`);
  onlyKeys(v, [...COMMON_KEYS, ...KIND_KEYS[kind]], at, r);
  const id = own(v, 'id');
  if (!isId(id)) fail(r, `${at} needs an id`);
  const rawWhere = own(v, 'where');
  if (!Array.isArray(rawWhere)) fail(r, `${at}: where must be an array`);
  const g: IssuedGrant = {
    id,
    kind,
    where: readWhereList(rawWhere, `${at}: a condition`, r),
    holder: readStrictPrincipalRef(own(v, 'holder'), `${at}: holder`, r),
    issuer: readStrictPrincipalRef(own(v, 'issuer'), `${at}: issuer`, r),
    issuedAt: readStoredDateTime(own(v, 'issuedAt'), `${at}: issuedAt`),
  };
  if (rawWhere.length !== g.where.length) fail(r, `${at} repeats a condition`);
  requireConditions(g.where, r);
  const rate = own(v, 'rate');
  if (rate !== undefined) g.rate = readRate(rate, `${at}: rate`, r);
  const parent = own(v, 'parent');
  if (parent !== undefined) {
    if (!isId(parent)) fail(r, `${at}: parent must be an id`);
    g.parent = parent;
  }
  const expiresAt = own(v, 'expiresAt');
  if (expiresAt !== undefined) g.expiresAt = readStoredDateTime(expiresAt, `${at}: expiresAt`);
  const revokedAt = own(v, 'revokedAt');
  if (revokedAt !== undefined) g.revokedAt = readStoredDateTime(revokedAt, `${at}: revokedAt`);
  if (g.expiresAt !== undefined && toMs(g.expiresAt) <= toMs(g.issuedAt)) fail(r, `${at} expires before it is issued`);
  if (kind !== 'authority') g.app = readAppRef(own(v, 'app'), `${at}: app`, r);
  if (kind === 'capability' || kind === 'code') {
    const request = own(v, 'request');
    if (!isName(request)) fail(r, `${at}: request must be a name`);
    g.request = request;
    const part = own(v, 'part');
    if (part !== undefined) {
      const p = readPartPath(part, `${at}: part`, r);
      if (p === undefined) fail(r, `${at}: part must not be empty`);
      g.part = p;
    }
    const basis = own(v, 'basis');
    if (!isBasis(basis)) fail(r, `${at}: basis must be 1 to 128 characters of letters, digits and :_=+/.-`);
    g.basis = basis;
    if (!sameRef(g.holder, appPrincipal(g.app as AppRef))) fail(r, `${at} must be held by its app instance`);
    if (g.where.length > 0 && kind === 'code') fail(r, `${at}: a code grant has no conditions`);
  }
  if (kind === 'capability') {
    const capability = own(v, 'capability');
    if (!isName(capability)) fail(r, `${at}: capability must be a name`);
    g.capability = capability;
    const person = own(v, 'person');
    if (person !== undefined) g.person = readPersonRef(person, `${at}: person`, r);
  }
  if (kind === 'capability' || kind === 'authority') {
    const contract = own(v, 'contract');
    if (typeof contract !== 'string' || !QUALIFIED_CONTRACT_RE.test(contract)) fail(r, `${at}: contract must be catalogId:contractName`);
    g.contract = contract;
    g.scopes = readUniqueList(own(v, 'scopes'), isScope, `${at}: scopes`, { nonEmpty: true }, r);
  }
  if (kind === 'capability') {
    const origin = own(v, 'origin');
    if (origin !== undefined) {
      if (typeof origin !== 'string' || !ORIGIN_RE.test(origin)) fail(r, `${at}: origin must be scheme://host[:port]`);
      g.origin = origin;
    }
    const operations = own(v, 'operations');
    if (operations !== undefined) g.operations = readUniqueList(operations, isName, `${at}: operations`, { nonEmpty: true }, r);
  }
  if (kind === 'code') {
    const code = own(v, 'code');
    if (!isName(code)) fail(r, `${at}: code must be a name`);
    g.code = code;
    const digest = own(v, 'digest');
    if (!isDigest(digest)) fail(r, `${at}: digest must be sha256- and a base64url SHA-256`);
    g.digest = digest;
  }
  if (kind === 'access') {
    g.actions = readAccessList(own(v, 'actions'), `${at}: actions`, r);
    g.resources = readAccessList(own(v, 'resources'), `${at}: resources`, r);
    g.roles = readNameList(own(v, 'roles'), `${at}: roles`, r);
    if (g.where.length > 0) fail(r, `${at}: an access grant has no conditions`);
    if (g.holder.kind === 'app') fail(r, `${at}: an app principal holds no access`);
  }
  return inFieldOrder(g);
}

const FIELD_ORDER: readonly (keyof IssuedGrant)[] = [
  'id', 'kind', 'app', 'request', 'part', 'basis', 'person', 'capability', 'contract', 'origin', 'scopes', 'operations', 'code', 'digest',
  'actions', 'resources', 'roles', 'where', 'rate', 'holder', 'issuer', 'parent', 'issuedAt', 'expiresAt', 'revokedAt',
];

/** The same grant with its members in the documented order, for readable inspection. */
function inFieldOrder(g: IssuedGrant): IssuedGrant {
  const out: Record<string, unknown> = {};
  for (const key of FIELD_ORDER) if (g[key] !== undefined) out[key] = g[key];
  return out as unknown as IssuedGrant;
}

/**
 * Checks that `child` is a valid derivation of `parent`: an access grant
 * from an access grant, an authority grant from an authority grant, or a
 * capability grant answered under an authority grant; issued by the
 * parent's holder, to another holder, and no wider in any dimension.
 * Messages never name a grant id.
 */
function checkDerivation(parent: IssuedGrant, child: IssuedGrant, reason: GrantErrorReason): void {
  const viaAuthority = parent.kind === 'authority' && child.kind === 'capability';
  if (!viaAuthority && (parent.kind !== child.kind || (child.kind !== 'access' && child.kind !== 'authority'))) {
    fail(reason, `a ${child.kind} grant cannot derive from a ${parent.kind} grant`);
  }
  if (!sameRef(child.issuer, parent.holder)) fail(reason, 'the grant was not issued by the holder of the grant it derives from');
  if (!viaAuthority && sameRef(child.holder, parent.holder)) fail(reason, 'a grant is not derived for its own holder');
  if (toMs(child.issuedAt) < toMs(parent.issuedAt)) fail(reason, 'the grant is issued before the grant it derives from');
  if (parent.expiresAt !== undefined) {
    if (child.expiresAt === undefined || toMs(child.expiresAt) > toMs(parent.expiresAt)) fail(reason, 'the grant would outlive the grant it derives from');
  }
  const kept = new Set(child.where);
  for (const w of parent.where) if (!kept.has(w)) fail(reason, 'the grant drops a condition of the grant it derives from');
  if (!viaAuthority && parent.rate !== undefined) {
    if (child.rate === undefined || !rateNoLooser(child.rate, parent.rate)) fail(reason, 'the grant has a looser rate than the grant it derives from');
  }
  if (child.kind === 'capability' || child.kind === 'authority') {
    if (child.contract !== parent.contract) fail(reason, 'the grant changes the contract');
    if (!scopesSubset(child.scopes, parent.scopes)) fail(reason, 'the grant has scopes the grant it derives from lacks');
  }
  if (viaAuthority) return;
  if (!sameApp(child.app, parent.app)) fail(reason, 'the grant changes the app');
  if (!listSubset(child.actions, parent.actions)) fail(reason, 'the grant has actions the grant it derives from lacks');
  if (!listSubset(child.resources, parent.resources)) fail(reason, 'the grant has resources the grant it derives from lacks');
  if (!listSubset(child.roles, parent.roles)) fail(reason, 'the grant has roles the grant it derives from lacks');
}

/**
 * The person an access chain acts for: walking up from the grant at its
 * end, the first holder that is a person. `chain` is root first. Every
 * access chain starts at the owner, so it always reaches a person.
 */
function chainPerson(chain: readonly IssuedGrant[]): PrincipalRef | null {
  for (let i = chain.length - 1; i >= 0; i--) {
    const holder = (chain[i] as IssuedGrant).holder;
    if (holder.kind === 'person') return holder;
  }
  return null;
}

/**
 * Why a copied principal may not use an access chain it holds, or `null`
 * when it may. A person uses their own access. An agent's access comes from
 * the delegation alone (`onBehalfOf` lends nothing), so an agent whose
 * `onBehalfOf` chain reaches no person acts for nobody and may use any
 * access grant it holds. An agent whose chain reaches a person acts for the
 * person the access it uses comes from (`chainPerson`), never for whom it
 * says: the person it names must be exactly that person, or the grant is
 * not usable; a wrong claim never falls back to acting for nobody. Agents
 * in the middle of the `onBehalfOf` chain lend nothing and change nothing.
 */
function claimFailure(chain: readonly IssuedGrant[], p: Principal): string | null {
  if (p.kind === 'person') return null;
  if (p.kind !== 'agent') return 'an app principal holds no access';
  const claimed = personRefOf(p);
  if (claimed === null) return null;
  const from = chainPerson(chain);
  if (from === null || !sameRef(claimed, from)) return 'the access this agent holds was not given by the person it says it acts for';
  return null;
}

/**
 * As `claimFailure`, for an authority chain: an agent using authority acts
 * for the person who gave the chain's root authority, and must name exactly
 * that person at the end of its `onBehalfOf` chain.
 */
function authorityClaimFailure(chain: readonly IssuedGrant[], p: Principal): string | null {
  if (p.kind !== 'agent') return 'only an agent uses authority';
  const claimed = personRefOf(p);
  const root = (chain[0] as IssuedGrant).issuer;
  if (claimed === null || !sameRef(claimed, root)) return 'this agent does not act for the person whose authority it holds';
  return null;
}

/** The members of an access list that a narrower list keeps. */
function intersectList(a: readonly string[] | '*', b: readonly string[] | '*' | undefined): string[] | '*' {
  if (b === undefined) return [];
  if (a === '*') return b === '*' ? '*' : [...b];
  if (b === '*') return [...a];
  return a.filter((x) => b.includes(x));
}

/** The audit form of a copied principal. */
function auditOf(p: Principal | PrincipalRef | null | undefined): AuditPrincipal | undefined {
  if (p === null || p === undefined) return undefined;
  const out: AuditPrincipal = { id: p.id, kind: p.kind };
  const behalf = (p as Principal).onBehalfOf;
  if (behalf !== null && behalf !== undefined) out.onBehalfOf = auditOf(behalf) as AuditPrincipal;
  return out;
}

/** The id an audit sink returned for a record, when it returned one. */
function recordId(result: unknown): string | undefined {
  if (!isPlainObject(result)) return undefined;
  const id = own(result, 'id');
  return isId(id) ? id : undefined;
}

/** The required, nullable `principal` member of a check, copied once. */
function readActing(c: Record<string, unknown>): Principal | null {
  const principal = own(c, 'principal');
  if (principal === undefined) fail('invalid', 'the check must name the principal acting, or null when none acts');
  return principal === null ? null : copyPrincipal(principal);
}

/** Whether a grant can cover work done for `person`: a grant for the instance always, a personal grant only for its own person. */
function forPerson(g: IssuedGrant, person: PrincipalRef | null): boolean {
  if (g.person === undefined) return true;
  return person !== null && sameRef(g.person, person);
}

/**
 * One candidate grant that did not allow a use. `reason` may be shown to
 * whoever asked, so it never names a grant id; `grant` is the id, kept for
 * the audit record.
 */
interface Attempt {
  code: DenialCode;
  reason: string;
  grant?: string;
}

/** What `choose` checks of each candidate besides its chain's validity. */
interface ChooseOptions {
  covers: (g: IssuedGrant) => boolean;
  extra?: (chain: IssuedGrant[]) => string | null;
  input?: unknown;
  env?: unknown;
  none: string;
  /** When true, rates are neither checked nor consumed. */
  unmetered?: boolean;
}

const CODE_RANK: Record<DenialCode, number> ={ 'grant.denied': 0, 'grant.expired': 1, 'grant.rateLimited': 2 };

/** What `readContext` gives `issue` and `decline`. */
interface ReadContext {
  app: AppRef;
  inst: InstanceState;
  requestName: string;
  part: string[] | undefined;
  declared: DeclaredRequest;
  /** The form of the request the answer was given for: the context's `basis`, else the declared one. */
  basis: string;
  contract: string | undefined;
  origin: string | undefined;
  digest: string | undefined;
  issuer: Principal;
  authorityId: unknown;
  cause: string | undefined;
  req: GrantRequest;
  /** The context's own data properties, each read once. */
  raw: Record<string, unknown>;
}

type Bucket = Map<string, Set<string>>;

export class GrantStore {
  private readonly nowFn: () => string;
  private readonly newIdFn: () => string;
  private readonly sink: AuditSink | undefined;
  private readonly maxPerInstance: number;
  private readonly maxDelegations: number;
  private readonly maxActs: number;
  private instances = new Map<string, InstanceState>();
  private grants = new Map<string, IssuedGrant>();
  private children = new Map<string, Set<string>>();
  /** Rate windows of access and authority grants, by grant id. */
  private usage = new Map<string, RateWindow>();
  /** Rate windows of answer slots (capability and code requests), by slot key. */
  private slots = new Map<string, Slot>();
  private slotsByInstance: Bucket = new Map();
  private declines = new Map<string, StoredDecline>();
  // Indexes, each from a key to grant (or decline) ids.
  private byInstance: Bucket = new Map();
  private byAuthorityRoot: Bucket = new Map();
  private byHolder: Bucket = new Map();
  private byCapability: Bucket = new Map();
  private byModule: Bucket = new Map();
  private byOrigin: Bucket = new Map();
  private byRequest: Bucket = new Map();
  private declinesByInstance: Bucket = new Map();
  /** Grant id to the subtree it counts against, and each subtree's count of live delegated grants. */
  private subtreeOf = new Map<string, string>();
  private subtreeCount = new Map<string, number>();

  constructor(options: GrantStoreOptions) {
    if (!isPlainObject(options) || typeof options.now !== 'function' || typeof options.newId !== 'function') {
      throw new TypeError('GrantStore needs now() and newId()');
    }
    const positive = (v: unknown, fallback: number, name: string): number => {
      const n = v ?? fallback;
      if (!Number.isSafeInteger(n) || (n as number) < 1) throw new TypeError(`${name} must be a positive integer`);
      return n as number;
    };
    this.nowFn = options.now;
    this.newIdFn = options.newId;
    this.sink = options.audit;
    this.maxPerInstance = positive(options.maxPerInstance, DEFAULT_MAX_PER_INSTANCE, 'maxPerInstance');
    this.maxDelegations = positive(options.maxDelegations, DEFAULT_MAX_DELEGATIONS, 'maxDelegations');
    this.maxActs = positive(options.maxActs, DEFAULT_MAX_ACTS, 'maxActs');
  }

  // Clock, ids and audit

  private clock(): Now {
    let raw: unknown;
    try {
      raw = this.nowFn();
    } catch {
      fail('clock', 'the clock failed');
    }
    const iso = canonicalDateTime(raw);
    if (iso === undefined) fail('clock', 'the clock did not return a UTC datetime');
    return { iso, ms: toMs(iso) };
  }

  private freshId(): string {
    let id: unknown;
    try {
      id = this.newIdFn();
    } catch {
      fail('collision', 'the id generator failed');
    }
    if (!isId(id)) fail('collision', 'the id generator returned an unusable id');
    if (this.grants.has(id)) fail('collision', 'the id generator returned an id that is already in use');
    return id;
  }

  /** Writes a record and returns its id when the sink gives one; errors propagate. */
  private record(input: AuditInput): string | undefined {
    if (this.sink === undefined) return undefined;
    return recordId(this.sink.append(input));
  }

  /** Writes a record and ignores failures. */
  private recordQuietly(input: AuditInput): string | undefined {
    try {
      return this.record(input);
    } catch {
      return undefined;
    }
  }

  private refusal(app: unknown, principal: Principal | PrincipalRef | undefined, cause: unknown, data: Record<string, unknown>, e: unknown): void {
    try {
      const error =
        e instanceof GrantError
          ? { code: e.code, message: e.message }
          : isPlainObject(e) && typeof own(e, 'code') === 'string' && typeof own(e, 'message') === 'string'
            ? { code: own(e, 'code') as string, message: own(e, 'message') as string }
            : { code: 'grant.denied', message: 'refused after an unexpected error' };
      const input: AuditInput = {
        app: isAppRef(app) ? { id: app.id, instance: app.instance } : null,
        kind: 'grant.deny',
        data,
        outcome: 'error',
        error,
      };
      const p = auditOf(principal);
      if (p !== undefined) input.principal = p;
      if (isId(cause)) {
        try {
          this.record({ ...input, cause });
          return;
        } catch {
          // Fall through: record the refusal without the cause rather than not at all.
        }
      }
      this.recordQuietly(input);
    } catch {
      // A refusal stands even if it cannot be described or recorded.
    }
  }

  // Indexes

  private bucketsOf(g: IssuedGrant): [Bucket, string][] {
    const out: [Bucket, string][] = [];
    if (g.app !== undefined) out.push([this.byInstance, appKey(g.app)]);
    if (g.kind === 'access' && g.app !== undefined) out.push([this.byHolder, `${appKey(g.app)}\u0000${refKey(g.holder)}`]);
    if (g.kind === 'capability' && g.app !== undefined) {
      out.push([this.byCapability, `${appKey(g.app)}\u0000${partKey(g.part)}\u0000${g.capability}`]);
      if (g.origin !== undefined) out.push([this.byOrigin, `${appKey(g.app)}\u0000${partKey(g.part)}\u0000${g.origin}`]);
    }
    if (g.kind === 'code' && g.app !== undefined) out.push([this.byModule, `${appKey(g.app)}\u0000${partKey(g.part)}\u0000${g.code}`]);
    if ((g.kind === 'capability' || g.kind === 'code') && g.app !== undefined) out.push([this.byRequest, requestKey(g.app, g.part, g.request as string)]);
    if (g.kind === 'authority') out.push([this.byAuthorityRoot, this.authorityScope(g)]);
    return out;
  }

  private authorityScope(g: IssuedGrant): string {
    const root = (this.chainOf(g) ?? [g])[0] as IssuedGrant;
    return refKey(root.issuer);
  }

  private bucket(map: Bucket, key: string): IssuedGrant[] {
    const ids = map.get(key);
    if (ids === undefined) return [];
    const out: IssuedGrant[] = [];
    for (const id of ids) {
      const g = this.grants.get(id);
      if (g !== undefined) out.push(g);
    }
    return out;
  }

  private static add(map: Bucket, key: string, id: string): void {
    let set = map.get(key);
    if (set === undefined) {
      set = new Set();
      map.set(key, set);
    }
    set.add(id);
  }

  private static remove(map: Bucket, key: string, id: string): void {
    const set = map.get(key);
    if (set === undefined) return;
    set.delete(id);
    if (set.size === 0) map.delete(key);
  }

  /** The subtree a delegated grant counts against: below a member's access, or below an authority a person gave. */
  private subtreeKeyOf(chain: readonly IssuedGrant[]): string | undefined {
    const root = chain[0] as IssuedGrant;
    if (root.kind === 'access' && chain.length >= 3) return `${appKey(root.app as AppRef)}\u0000${refKey((chain[1] as IssuedGrant).holder)}`;
    if (root.kind === 'authority' && chain.length >= 2 && (chain[chain.length - 1] as IssuedGrant).kind === 'authority') return `authority\u0000${root.id}`;
    return undefined;
  }

  private commit(g: IssuedGrant): void {
    this.grants.set(g.id, g);
    if (g.parent !== undefined) GrantStore.add(this.children, g.parent, g.id);
    for (const [map, key] of this.bucketsOf(g)) GrantStore.add(map, key, g.id);
    const chain = this.chainOf(g);
    const sub = chain === null ? undefined : this.subtreeKeyOf(chain);
    if (sub !== undefined) {
      this.subtreeOf.set(g.id, sub);
      this.subtreeCount.set(sub, (this.subtreeCount.get(sub) ?? 0) + 1);
    }
    if (g.rate !== undefined && g.kind !== 'capability' && g.kind !== 'code' && !this.usage.has(g.id)) this.usage.set(g.id, new RateWindow(g.rate.per, g.rate.count));
  }

  private uncommit(g: IssuedGrant): void {
    for (const [map, key] of this.bucketsOf(g)) GrantStore.remove(map, key, g.id);
    this.grants.delete(g.id);
    if (g.parent !== undefined) GrantStore.remove(this.children, g.parent, g.id);
    this.usage.delete(g.id);
    const sub = this.subtreeOf.get(g.id);
    if (sub !== undefined) {
      this.subtreeOf.delete(g.id);
      const n = (this.subtreeCount.get(sub) ?? 1) - 1;
      if (n <= 0) this.subtreeCount.delete(sub);
      else this.subtreeCount.set(sub, n);
    }
  }

  private isDead(g: IssuedGrant, ms: number): boolean {
    const v = this.validityAt(g, ms);
    return !v.valid && v.reason !== 'notYetValid' && v.reason !== 'ancestorNotYetValid';
  }

  /** Purges the dead grants among `ids`; their audit records stay. */
  private purge(ids: Iterable<string>, ms: number): void {
    for (const id of [...ids]) {
      const g = this.grants.get(id);
      if (g !== undefined && this.isDead(g, ms)) this.uncommit(g);
    }
  }

  private purgeInstance(app: AppRef, ms: number): void {
    const ids = this.byInstance.get(appKey(app));
    if (ids !== undefined) this.purge(ids, ms);
    // A slot is forgotten once nothing it counted is inside its window any more.
    for (const key of [...(this.slotsByInstance.get(appKey(app)) ?? [])]) {
      const slot = this.slots.get(key);
      if (slot === undefined || slot.window.inWindow(ms) === 0) this.dropSlot(key);
    }
  }

  private dropSlot(key: string): void {
    const slot = this.slots.get(key);
    this.slots.delete(key);
    if (slot !== undefined) GrantStore.remove(this.slotsByInstance, appKey(slot.app), key);
  }

  private purgeEverything(ms: number): void {
    // Ancestors first, so a dead chain is removed in one pass.
    this.purge(this.grants.keys(), ms);
  }

  // Counting

  private instanceCount(app: AppRef): number {
    return (this.byInstance.get(appKey(app))?.size ?? 0) + (this.declinesByInstance.get(appKey(app))?.size ?? 0);
  }

  private requireRoom(app: AppRef): void {
    if (this.instanceCount(app) >= this.maxPerInstance) {
      fail('limit', 'this app instance already holds as many permissions and remembered answers as this host allows');
    }
  }

  /** The principal whose budget an act within this chain spends: the member below the owner, or `undefined` for the owner. */
  private memberOf(inst: InstanceState, chain: readonly IssuedGrant[]): PrincipalRef | undefined {
    const member = chain.length >= 2 ? (chain[1] as IssuedGrant).holder : (chain[0] as IssuedGrant).holder;
    return sameRef(member, inst.owner) ? undefined : member;
  }

  /**
   * Whose budget an act spends: an act done under an authority spends that
   * authority's root authority grant, whoever gave it, the owner included;
   * an act of a member, together with the agents below them, spends the
   * member's; the owner's own direct acts spend nothing (`undefined`).
   */
  private actsKey(inst: InstanceState, actor: PrincipalRef | undefined, authority?: IssuedGrant): string[] {
    const keys: string[] = [];
    if (authority !== undefined) {
      const root = (this.chainOf(authority) ?? [authority])[0] as IssuedGrant;
      keys.push(`authority\u0000${root.id}`);
      // Authority a member gave also spends the member's own budget, so giving new authority starts no fresh count.
      if (!sameRef(root.issuer, inst.owner)) keys.push(refKey(root.issuer));
      return keys;
    }
    if (actor !== undefined && !sameRef(actor, inst.owner)) keys.push(refKey(actor));
    return keys;
  }

  private requireActs(inst: InstanceState, keys: readonly string[]): void {
    for (const key of keys) {
      if ((inst.acts.get(key) ?? 0) >= this.maxActs) {
        fail('limit', 'this principal, or the authority it acts under, has answered, delegated and revoked as often as this host allows until the app changes what it asks for');
      }
    }
  }

  private spendAct(inst: InstanceState, keys: readonly string[]): void {
    for (const key of keys) inst.acts.set(key, (inst.acts.get(key) ?? 0) + 1);
  }

  // Instances

  private instanceOf(app: AppRef | undefined): InstanceState | undefined {
    return app === undefined ? undefined : this.instances.get(appKey(app));
  }

  private isOwner(app: AppRef | undefined, p: PrincipalRef): boolean {
    const inst = this.instanceOf(app);
    return inst !== undefined && sameRef(inst.owner, p);
  }

  private declaredFor(app: AppRef, part: readonly string[] | undefined, request: string): DeclaredRequest | undefined {
    return this.instanceOf(app)?.requests?.get(localKey(part, request));
  }

  /** Whether a capability or code grant answers its request as the instance declares it now. */
  private current(g: IssuedGrant): boolean {
    if (g.kind !== 'capability' && g.kind !== 'code') return true;
    return staleness(g, this.declaredFor(g.app as AppRef, g.part, g.request as string)) === null;
  }

  private static publicInstance(inst: InstanceState): InstanceRecord {
    const out: InstanceRecord = { app: { ...inst.app }, owner: { ...inst.owner }, installedAt: inst.installedAt };
    if (inst.requests !== undefined) out.requests = [...inst.requests.values()].map((d) => cloneJson(d) as DeclaredRequest);
    return out;
  }

  /** The instance, its owner and its declared requests, or `undefined` when it is not installed. */
  instance(app: AppRef): InstanceRecord | undefined {
    if (!isAppRef(app)) return undefined;
    const inst = this.instances.get(appKey(app));
    return inst === undefined ? undefined : GrantStore.publicInstance(inst);
  }

  /** The owner of an instance, or `undefined` when it is not installed. */
  owner(app: AppRef): PrincipalRef | undefined {
    return this.instance(app)?.owner;
  }

  // Validity

  private ownState(g: IssuedGrant, ms: number): 'revoked' | 'expired' | 'notYetValid' | null {
    if (g.revokedAt !== undefined) return 'revoked';
    if (ms < toMs(g.issuedAt)) return 'notYetValid';
    if (g.expiresAt !== undefined && ms >= toMs(g.expiresAt)) return 'expired';
    return null;
  }

  /** The grant and its ancestors, root first, or `null` if the chain is broken. */
  private chainOf(g: IssuedGrant): IssuedGrant[] | null {
    const out: IssuedGrant[] = [g];
    const seen = new Set<string>([g.id]);
    let cur = g;
    while (cur.parent !== undefined) {
      const p = this.grants.get(cur.parent);
      if (p === undefined || seen.has(p.id)) return null;
      seen.add(p.id);
      out.push(p);
      cur = p;
    }
    return out.reverse();
  }

  private validityAt(g: IssuedGrant, ms: number): Validity {
    const chain = this.chainOf(g);
    if (chain === null) return { valid: false, reason: 'unknown', grant: g.id };
    const self = this.ownState(g, ms);
    if (self !== null) return { valid: false, reason: self, grant: g.id };
    for (let i = chain.length - 2; i >= 0; i--) {
      const a = chain[i] as IssuedGrant;
      const s = this.ownState(a, ms);
      if (s === 'revoked') return { valid: false, reason: 'ancestorRevoked', grant: a.id };
      if (s === 'expired') return { valid: false, reason: 'ancestorExpired', grant: a.id };
      if (s === 'notYetValid') return { valid: false, reason: 'ancestorNotYetValid', grant: a.id };
    }
    return { valid: true };
  }

  private requireValid(g: IssuedGrant, ms: number, what: string): void {
    const v = this.validityAt(g, ms);
    if (!v.valid) fail('inactive', `${what} is not valid (${v.reason})`, v.reason === 'expired' || v.reason === 'ancestorExpired' ? 'grant.expired' : 'grant.denied');
  }

  /** Sorts grants into the deterministic preference order used by authorization. */
  private ordered(grants: IssuedGrant[]): IssuedGrant[] {
    return grants.sort((a, b) => {
      const ea = a.expiresAt === undefined ? Infinity : toMs(a.expiresAt);
      const eb = b.expiresAt === undefined ? Infinity : toMs(b.expiresAt);
      if (ea !== eb) return ea < eb ? -1 : 1;
      const ia = toMs(a.issuedAt);
      const ib = toMs(b.issuedAt);
      if (ia !== ib) return ia < ib ? -1 : 1;
      return compareCodePoints(a.id, b.id);
    });
  }

  /** The valid access chains `ref` itself holds to `app`, each root first. */
  private accessChainsOf(app: AppRef, ref: PrincipalRef, ms: number): IssuedGrant[][] {
    const out: IssuedGrant[][] = [];
    for (const g of this.bucket(this.byHolder, `${appKey(app)}\u0000${refKey(ref)}`)) {
      const chain = this.chainOf(g);
      if (chain === null || !this.validityAt(g, ms).valid) continue;
      if (!chain.every((a) => a.kind === 'access' && sameApp(a.app, app))) continue;
      out.push(chain);
    }
    return out;
  }

  /** Whether `holder` itself holds a valid access grant to `app`. */
  private holdsAccess(holder: PrincipalRef, app: AppRef, ms: number): boolean {
    return this.accessChainsOf(app, holder, ms).length > 0;
  }

  /** The access chains a copied principal may use, with its `onBehalfOf` chain honoured. */
  private usableAccess(app: AppRef, p: Principal, ms: number): IssuedGrant[][] {
    if (p.kind === 'app') return [];
    return this.accessChainsOf(app, p, ms).filter((chain) => claimFailure(chain, p) === null);
  }

  /**
   * The person on whose behalf a copied principal acts, for deciding which
   * personal grants and declines count. A person is themselves. An agent
   * whose `onBehalfOf` chain reaches no person acts for nobody (`null`). An
   * agent that names a person acts for them only through access that person
   * gave it (directly or through agents below them), and must hold such
   * access (`claimFailure`); a claim it cannot back is refused, never taken
   * as acting for nobody. An app principal is the host's own statement and
   * must carry the id of the instance's app; it acts for the person it
   * names, or for the agent it names under the agent's rule.
   */
  private personFor(app: AppRef, p: Principal | null, ms: number): PrincipalRef | null {
    if (p === null) return null;
    if (p.kind === 'person') return personRefOf(p);
    if (p.kind === 'app') {
      if (p.id !== app.id) fail('invalid', 'an app principal must carry the id of this instance\'s app');
      const b = p.onBehalfOf;
      if (b === null) return null;
      if (b.kind === 'app') fail('invalid', 'an app principal does not act on behalf of an app principal');
      return this.personFor(app, b, ms);
    }
    const person = personRefOf(p);
    if (person === null) return null;
    if (this.usableAccess(app, p, ms).length === 0) fail('forbidden', 'this agent holds no access from the person it says it acts for');
    return person;
  }

  /**
   * The earliest moment at or after `ms` at which `personFor` accepts the
   * claim of `p`, or `Infinity` when no moment does. Only an agent that
   * names a person has a claim that depends on time: it holds while some
   * access chain the agent may use for that person is valid, and a chain not
   * valid yet because the clock went back counts from the moment its last
   * grant was issued. Anything `personFor` refuses whatever the moment gives
   * `ms`, for `personFor` to refuse.
   */
  private claimHoldsFrom(app: AppRef, p: Principal | null, ms: number): number {
    if (p === null || p.kind === 'person') return ms;
    if (p.kind === 'app') {
      const b = p.onBehalfOf;
      return p.id !== app.id || b === null || b.kind === 'app' ? ms : this.claimHoldsFrom(app, b, ms);
    }
    if (personRefOf(p) === null) return ms;
    let soonest = Infinity;
    for (const g of this.bucket(this.byHolder, `${appKey(app)}\u0000${refKey(p)}`)) {
      const chain = this.chainOf(g);
      if (chain === null || !chain.every((a) => a.kind === 'access' && sameApp(a.app, app)) || claimFailure(chain, p) !== null) continue;
      if (chain.some((a) => a.revokedAt !== undefined)) continue;
      let from = ms;
      let until = Infinity;
      for (const a of chain) {
        from = Math.max(from, toMs(a.issuedAt));
        if (a.expiresAt !== undefined) until = Math.min(until, toMs(a.expiresAt));
      }
      if (from < until && from < soonest) soonest = from;
    }
    return soonest;
  }

  // Installing

  /**
   * Installs an app instance for its owner, a person, and gives the owner
   * the instance's root access grant: every action, every resource and, by
   * default, every declared role. Refused when the instance is already
   * installed, except that its owner may renew a root access grant that is
   * no longer valid.
   */
  install(app: AppRef, owner: Principal | PrincipalRef, options: InstallOptions = {}): IssuedGrant {
    let by: Principal | undefined;
    try {
      by = copyPrincipal(owner);
      return this.installInner(app, by, options);
    } catch (e) {
      this.refusal(app, by, causeOf(options), { check: 'install' }, e);
      throw e;
    }
  }

  private installInner(app: AppRef, owner: Principal, options: InstallOptions): IssuedGrant {
    const appRef = readAppRef(app, 'app');
    const by = readPrincipalRef(owner, 'owner');
    if (by.kind !== 'person') fail('forbidden', 'an app instance is owned by a person');
    if (!isPlainObject(options)) fail('invalid', 'options must be an object');
    onlyKeys(options, ['roles', 'cause'], 'install options');
    const roles = own(options, 'roles') === undefined ? '*' : readNameList(own(options, 'roles'), 'roles', 'invalid');
    const cause = readCause({ cause: own(options, 'cause') });
    const now = this.clock();
    const existing = this.instances.get(appKey(appRef));
    if (existing !== undefined) {
      if (!sameRef(existing.owner, by)) fail('forbidden', 'this app instance belongs to someone else');
      this.purgeInstance(appRef, now.ms);
      const live = this.accessChainsOf(appRef, by, now.ms).some((c) => c.length === 1);
      if (live) fail('invalid', 'this app instance is already installed');
      this.requireRoom(appRef);
    }
    const id = this.freshId();
    const g: IssuedGrant = { id, kind: 'access', app: appRef, actions: '*', resources: '*', roles, where: [], holder: by, issuer: by, issuedAt: now.iso };
    const frozen = deepFreeze(readGrant(cloneJson(g), 'the new grant'));
    this.record({
      app: appRef,
      kind: 'grant.issue',
      principal: auditOf(owner) as AuditPrincipal,
      ...(cause === undefined ? {} : { cause }),
      data: { check: 'install', holder: by, grant: cloneJson(frozen) },
      outcome: 'ok',
    });
    if (existing === undefined) this.instances.set(appKey(appRef), { app: appRef, owner: by, installedAt: now.iso, requests: undefined, acts: new Map() });
    this.commit(frozen);
    return frozen;
  }

  // Declaring requests

  /**
   * Records the requests the instance's definition makes now (core section
   * 6, rule 5, and "Updates"): for each, its part path, name, kind, basis
   * and whether it is personal. The host makes this call at every load. A
   * declaration equal to the recorded one changes nothing and may be made
   * by anyone. One that differs must come from the owner, or state the host
   * policy that made the change (`hostPolicy`); otherwise it is refused and
   * nothing changes. A change withdraws every capability and code grant of
   * the instance that is not revoked, whatever its validity at this
   * instant, whose request is no longer declared or no longer as declared
   * (basis, kind or personal); forgets remembered declines that no longer
   * match; and resets what members have spent of `maxActs`. A changed
   * declaration is recorded as an `update` record (`check: "declare"`), and
   * each withdrawal and forgotten decline as a `grant.revoke` record caused
   * by it. If recording a withdrawal fails, the withdrawals still take
   * effect and the first error is rethrown at the end.
   */
  declareRequests(app: AppRef, requests: readonly DeclaredRequest[], options: DeclareOptions): DeclareResult {
    let by: Principal | undefined;
    try {
      if (!isPlainObject(options)) fail('invalid', 'options must be an object');
      by = copyPrincipal(own(options, 'by'));
      return this.declareInner(app, requests, options, by);
    } catch (e) {
      if (!(e instanceof DeferredError)) this.refusal(app, by, causeOf(options), { check: 'declare' }, e);
      throw e instanceof DeferredError ? e.error : e;
    }
  }

  private declareInner(app: AppRef, requests: readonly DeclaredRequest[], options: DeclareOptions, by: Principal): DeclareResult {
    const appRef = readAppRef(app, 'app');
    if (!Array.isArray(requests)) fail('invalid', 'requests must be a list');
    const next = new Map<string, DeclaredRequest>();
    requests.forEach((item, i) => {
      const d = readDeclared(item, `declared request ${i + 1}`, 'invalid');
      const key = localKey(d.part, d.request);
      if (next.has(key)) fail('invalid', 'the declaration names one request twice');
      next.set(key, d);
    });
    if (!isPlainObject(options)) fail('invalid', 'options must be an object');
    onlyKeys(options, ['by', 'hostPolicy', 'cause'], 'declare options');
    const byRef = readPrincipalRef(by, 'by');
    const hostPolicy = own(options, 'hostPolicy');
    if (hostPolicy !== undefined && (typeof hostPolicy !== 'string' || hostPolicy.length === 0 || hostPolicy.length > MAX_POLICY_LENGTH)) {
      fail('invalid', 'hostPolicy must be a statement of 1 to 256 characters');
    }
    const cause = readCause({ cause: own(options, 'cause') });
    const inst = this.instanceOf(appRef);
    if (inst === undefined) fail('forbidden', 'this app instance is not installed');
    const now = this.clock();
    const prev = inst.requests;
    const unchanged = prev !== undefined && prev.size === next.size && [...next].every(([k, d]) => {
      const p = prev.get(k);
      return p !== undefined && sameDeclared(p, d);
    });
    if (unchanged) {
      this.purgeInstance(appRef, now.ms);
      return { changed: false, withdrawn: [], forgotten: [] };
    }
    if (!sameRef(byRef, inst.owner) && hostPolicy === undefined) {
      fail('forbidden', 'only the owner changes what this app instance asks for, unless host policy made the change');
    }
    const policy = hostPolicy === undefined ? {} : { hostPolicy: hostPolicy as string };
    const record = this.record({
      app: appRef,
      kind: 'update',
      principal: auditOf(by) as AuditPrincipal,
      ...(cause === undefined ? {} : { cause }),
      data: { check: 'declare', requests: next.size, ...policy },
      outcome: 'ok',
    });
    inst.requests = next;
    inst.acts = new Map();
    const withdrawn: Withdrawn[] = [];
    const forgotten: Forgotten[] = [];
    let firstError: unknown;
    const write = (input: AuditInput): void => {
      try {
        this.record(record === undefined ? input : { ...input, cause: record });
      } catch (e) {
        if (firstError === undefined) firstError = e;
      }
    };
    for (const g of this.bucket(this.byInstance, appKey(appRef))) {
      if ((g.kind !== 'capability' && g.kind !== 'code') || g.revokedAt !== undefined) continue;
      const reason = staleness(g, next.get(localKey(g.part, g.request as string)));
      if (reason === null) continue;
      const descendants = this.descendantIds(g.id);
      this.setRevoked(g, now);
      const w: Withdrawn = { grant: g.id, request: g.request as string, part: [...(g.part ?? [])], reason };
      if (g.person !== undefined) w.person = { ...g.person };
      withdrawn.push(w);
      write({
        app: appRef,
        kind: 'grant.revoke',
        principal: auditOf(by) as AuditPrincipal,
        data: { request: g.request, part: g.part ?? [], ...(g.person === undefined ? {} : { person: g.person }), withdrawn: reason, ...policy, grant: g.id, descendants },
        outcome: 'ok',
      });
    }
    // The uses counted for a request are cleared only when the request is removed or its basis changes.
    for (const key of [...(this.slotsByInstance.get(appKey(appRef)) ?? [])]) {
      const slot = this.slots.get(key);
      if (slot === undefined) continue;
      const d = next.get(localKey(slot.part, slot.request));
      const p = prev?.get(localKey(slot.part, slot.request));
      if (d === undefined || p === undefined || !overlaps(d, p) || d.kind !== p.kind || d.personal !== p.personal) this.dropSlot(key);
    }
    for (const d of this.declinesOf(appRef)) {
      const decl = next.get(localKey(d.part, d.request));
      const reason = decl === undefined ? 'removed' : !accepts(decl, d.basis) || decl.personal !== (d.person !== undefined) ? 'changed' : null;
      if (reason === null) continue;
      this.forgetDecline(declineKey(d.app, d.part, d.request, d.person));
      const f: Forgotten = { request: d.request, part: [...(d.part ?? [])], reason };
      if (d.person !== undefined) f.person = { ...d.person };
      forgotten.push(f);
      write({
        app: appRef,
        kind: 'grant.revoke',
        principal: auditOf(by) as AuditPrincipal,
        data: { request: d.request, part: d.part ?? [], ...(d.person === undefined ? {} : { person: d.person }), forgotten: reason, ...policy },
        outcome: 'ok',
      });
    }
    this.purgeInstance(appRef, now.ms);
    if (firstError !== undefined) throw new DeferredError(firstError);
    return record === undefined ? { changed: true, withdrawn, forgotten } : { changed: true, withdrawn, forgotten, record };
  }

  // Issuing and declining

  private readContext(context: Record<string, unknown>, issuer: Principal, request: unknown, extraKeys: readonly string[]): ReadContext {
    onlyKeys(context, [...ISSUE_KEYS, ...extraKeys], 'issue context');
    const app = readAppRef(own(context, 'app'), 'app');
    const requestName = own(context, 'request');
    if (!isName(requestName)) fail('invalid', 'the request name must be a name');
    const part = readPartPath(own(context, 'part'), 'part');
    const basis = own(context, 'basis');
    if (basis !== undefined && !isBasis(basis)) fail('invalid', 'basis must be 1 to 128 characters of letters, digits and :_=+/.-');
    const cause = own(context, 'cause');
    if (cause !== undefined && !isId(cause)) fail('invalid', 'cause must be an id');
    const req = readRequest(request);
    const inst = this.instanceOf(app);
    if (inst === undefined) fail('forbidden', 'this app instance is not installed');
    const declared = inst.requests?.get(localKey(part, requestName));
    if (declared === undefined) fail('forbidden', 'this app instance does not declare that request; it can be answered only after the app declares it');
    if (basis !== undefined && !accepts(declared, basis)) fail('forbidden', 'the answer is for an earlier form of the request; it must be asked again');
    if (declared.kind !== (req.capability !== undefined ? 'capability' : 'code')) fail('invalid', 'the request is not of the kind the app declares');
    const personal = own(context, 'personal');
    if (personal !== undefined && personal !== declared.personal) fail('invalid', declared.personal ? 'the app declares this request personal' : 'the app declares this request for the whole instance');
    let contract: string | undefined;
    let origin: string | undefined;
    let digest: string | undefined;
    const rawContract = own(context, 'contract');
    const rawOrigin = own(context, 'origin');
    const rawDigest = own(context, 'digest');
    if (req.capability !== undefined) {
      if (typeof rawContract !== 'string' || !QUALIFIED_CONTRACT_RE.test(rawContract)) fail('invalid', 'a capability request needs the contract as catalogId:contractName');
      contract = rawContract;
      if (rawOrigin !== undefined) {
        if (typeof rawOrigin !== 'string' || !ORIGIN_RE.test(rawOrigin)) fail('invalid', 'origin must be a lowercase scheme://host[:port]');
        origin = rawOrigin;
      }
      if (rawDigest !== undefined) fail('invalid', 'a capability request has no module digest');
    } else {
      if (rawContract !== undefined || rawOrigin !== undefined) fail('invalid', 'a code request has no contract or origin');
      if (!isDigest(rawDigest)) fail('invalid', 'a code request needs the digest of the module text, as sha256- and a base64url SHA-256');
      digest = rawDigest;
    }
    return {
      app,
      inst,
      requestName,
      part,
      declared,
      basis: typeof basis === 'string' ? basis : declared.basis,
      contract,
      origin,
      digest,
      issuer,
      authorityId: own(context, 'authority'),
      cause: cause as string | undefined,
      req,
      raw: context,
    };
  }

  /**
   * Who answers this request, and for whom (core section 6.4.2). An
   * instance request is answered by the owner; a personal request by the
   * person it is for, who must hold access. Either may delegate the answer
   * to an agent through an authority grant for the contract; an agent never
   * answers a code request. Returns the person a personal grant is for, the
   * authority it derives from, and the person who answered.
   */
  private entitlement(c: ReadContext, now: Now): { person: PrincipalRef | undefined; authority: IssuedGrant | undefined; answerer: PrincipalRef } {
    let answerer: PrincipalRef;
    let authority: IssuedGrant | undefined;
    if (c.issuer.kind === 'person') {
      if (c.authorityId !== undefined) fail('invalid', 'a person answers under their own authority and presents no authority grant');
      answerer = { id: c.issuer.id, kind: 'person' };
    } else if (c.issuer.kind === 'agent') {
      if (c.req.code !== undefined) fail('forbidden', 'an agent cannot answer a request to run code');
      if (c.authorityId === undefined) fail('forbidden', 'an agent must present an authority grant to answer a request');
      if (!isId(c.authorityId)) fail('invalid', 'authority must be a grant id');
      const a = this.grants.get(c.authorityId);
      if (a === undefined) fail('unknown', 'the presented authority grant does not exist');
      if (a.kind !== 'authority') fail('forbidden', 'the presented grant is not an authority grant');
      if (!sameRef(a.holder, c.issuer)) fail('forbidden', 'the presented authority grant is not held by the answering agent');
      const claim = authorityClaimFailure(this.chainOf(a) ?? [a], c.issuer);
      if (claim !== null) fail('forbidden', claim);
      this.requireValid(a, now.ms, 'the presented authority grant');
      if (a.contract !== c.contract) fail('forbidden', `the authority covers ${String(a.contract)}, not ${String(c.contract)}`);
      if (!scopesSubset(c.req.scopes, a.scopes)) fail('forbidden', 'the authority does not cover every requested scope');
      answerer = ((this.chainOf(a) as IssuedGrant[])[0] as IssuedGrant).issuer;
      authority = a;
    } else {
      fail('forbidden', 'only a person, or an agent holding a person\'s authority, may answer a request');
    }
    if (c.declared.personal) {
      if (answerer.kind !== 'person' || !this.holdsAccess(answerer, c.app, now.ms)) fail('forbidden', 'a personal request is answered by a person who holds access to this app instance');
    } else {
      if (!sameRef(answerer, c.inst.owner)) fail('forbidden', 'a request for the whole instance is answered by its owner');
      if (!this.holdsAccess(answerer, c.app, now.ms)) fail('forbidden', 'the owner does not hold access to this app instance');
    }
    return { person: c.declared.personal ? answerer : undefined, authority, answerer };
  }

  /** The live root grants answering one request for one person (or for the instance). */
  private liveAnswers(app: AppRef, part: readonly string[] | undefined, request: string, person: PrincipalRef | undefined, ms: number): IssuedGrant[] {
    return this.bucket(this.byRequest, requestKey(app, part, request)).filter((g) => samePerson(g.person, person) && !this.isDead(g, ms));
  }

  /**
   * Issues a capability or code grant for an app instance from a
   * definition's request and an approver's decision, an object that may
   * narrow the request (to decline, call `decline`). The request must be
   * declared for the instance (`declareRequests`), which says whether it is
   * personal and what its basis is. The result never exceeds the request.
   *
   * An instance request is answered by the owner; a personal request by the
   * person it is for, and the grant covers only work done on that person's
   * behalf. An agent may answer a capability request when it presents an
   * authority grant it holds for the same contract whose scopes include
   * every requested scope, from the person entitled to answer; the new grant
   * derives from it, adds its conditions and expires no later. A code
   * request is answered only by the owner, and the grant names the digest of
   * the module text it was issued for.
   *
   * At most one grant answers a request for the instance, or for one
   * person, at a time. A new answer while one is in force replaces it: the
   * old grant is revoked as part of this issue (its record names this
   * issue's record as its cause), the uses counted against its rate count
   * against the new one, and the new one expires no later than the old.
   * Issuing forgets a remembered decline of the same request.
   */
  issue(request: GrantRequest, decision: unknown, context: IssueContext): IssuedGrant {
    let ctx: Record<string, unknown> = {};
    let issuer: Principal | undefined;
    try {
      ctx = readOnce(context, 'issue context');
      issuer = copyPrincipal(own(ctx, 'issuer'));
      return this.issueInner(request, decision, this.readContext(ctx, issuer, request, ['byUse', 'contained']));
    } catch (e) {
      this.refuseAnswer('issue', ctx, issuer, e);
      throw e;
    }
  }

  /** Records a refused answer from the context and issuer already copied once. */
  private refuseAnswer(check: string, ctx: Record<string, unknown>, issuer: Principal | undefined, e: unknown): void {
    const request = own(ctx, 'request');
    const part = own(ctx, 'part');
    const data: Record<string, unknown> = { check, request: typeof request === 'string' ? request : null };
    if (Array.isArray(part) && part.every((x) => typeof x === 'string')) data['part'] = part;
    this.refusal(own(ctx, 'app'), issuer, own(ctx, 'cause'), data, e);
  }

  private issueInner(request: GrantRequest, decision: unknown, c: ReadContext): IssuedGrant {
    if (decision === false) fail('invalid', 'a declined request is recorded with decline(), not issue()');
    if (!isPlainObject(decision)) fail('invalid', 'a decision is an object, which may narrow the request');
    const req = c.req;
    const n = readNarrowing(req, decision, 'decision');
    if (n === null) fail('invalid', 'a declined request is recorded with decline(), not issue()');
    const byUse = own(c.raw, 'byUse');
    if (byUse !== undefined && byUse !== true) fail('invalid', 'byUse is either true or left out');
    if (byUse === true && req.code !== undefined) fail('invalid', 'a request to run code is never given by use; nobody is asked for it when it is contained');
    const contained = own(c.raw, 'contained');
    if (contained !== undefined && contained !== true) fail('invalid', 'contained is either true or left out');
    if (contained === true && byUse === true) fail('invalid', 'a grant is given by use or contained, not both');
    const unasked = byUse === true || contained === true;
    const now = this.clock();
    this.purgeInstance(c.app, now.ms);
    const { person, authority, answerer } = this.entitlement(c, now);
    if (unasked) {
      const standing = this.declines.get(declineKey(c.app, c.part, c.requestName, person));
      if (standing !== undefined && accepts(c.declared, standing.basis)) {
        fail('forbidden', 'this request was declined, or its permission was revoked; it is given again only when someone entitled to answer allows it');
      }
    }
    const member = this.actsKey(c.inst, answerer, authority);
    this.requireActs(c.inst, member);

    const scopes = n.scopes ?? req.scopes;
    const operations = n.operations ?? req.operations;
    let where = mergeWhere(req.where === undefined ? [] : [req.where], n.where === undefined ? [] : [n.where]);
    let rate = n.rate ?? req.rate;
    const duration = n.duration ?? req.duration;
    let expiresAt: string | undefined;
    if (duration !== undefined) {
      expiresAt = addDuration(now.iso, duration);
      if (expiresAt === undefined) fail('invalid', `the duration ${duration} reaches beyond the year 9999`);
    }
    if (authority !== undefined) {
      requireDepth((this.chainOf(authority) as IssuedGrant[]).length + 1, 'limit');
      where = mergeWhere(where, authority.where);
      rate = rate ?? authority.rate;
      expiresAt = earlier(expiresAt, authority.expiresAt);
    }
    requireConditions(where, 'limit');

    // The result never exceeds the request.
    if (!scopesSubset(scopes, req.scopes)) fail('widen', 'the grant would add scopes');
    if (!operationsSubset(operations, req.operations)) fail('widen', 'the grant would add operations');
    if (req.rate !== undefined && (rate === undefined || !rateNoLooser(rate, req.rate))) fail('widen', 'the grant would have a looser rate than requested');
    if (req.duration !== undefined) {
      const limit = addDuration(now.iso, req.duration);
      if (expiresAt === undefined || limit === undefined || toMs(expiresAt) > toMs(limit)) fail('widen', 'the grant would outlive the requested duration');
    }

    // One answer at a time: a new one replaces the one in force, with its lifetime and its uses.
    const replaced = this.liveAnswers(c.app, c.part, c.requestName, person, now.ms);
    for (const old of replaced) expiresAt = earlier(expiresAt, old.expiresAt);
    if (expiresAt !== undefined && toMs(expiresAt) <= now.ms) fail('invalid', 'the grant would expire immediately');
    // A new answer takes the room of the answer it replaces, or of the decline it forgets.
    if (replaced.length === 0 && !this.declines.has(declineKey(c.app, c.part, c.requestName, person))) this.requireRoom(c.app);

    const id = this.freshId();
    const g: IssuedGrant = {
      id,
      kind: req.capability !== undefined ? 'capability' : 'code',
      app: c.app,
      request: c.requestName,
      basis: c.basis,
      where,
      holder: appPrincipal(c.app),
      issuer: { id: c.issuer.id, kind: c.issuer.kind },
      issuedAt: now.iso,
    };
    if (c.part !== undefined) g.part = c.part;
    if (req.capability !== undefined) {
      if (person !== undefined) g.person = person;
      g.capability = req.capability;
      g.contract = c.contract as string;
      if (c.origin !== undefined) g.origin = c.origin;
      g.scopes = [...(scopes as string[])];
      if (operations !== undefined) g.operations = [...operations];
    } else {
      g.code = req.code as string;
      g.digest = c.digest as string;
    }
    if (rate !== undefined) g.rate = { ...rate };
    if (authority !== undefined) g.parent = authority.id;
    if (expiresAt !== undefined) g.expiresAt = expiresAt;
    const frozen = deepFreeze(readGrant(cloneJson(g), 'the new grant'));
    if (authority !== undefined) checkDerivation(authority, frozen, 'widen');
    const issued = this.record({
      app: c.app,
      kind: 'grant.issue',
      principal: auditOf(c.issuer) as AuditPrincipal,
      ...(c.cause === undefined ? {} : { cause: c.cause }),
      data: { ...answerData(c, frozen), ...(byUse === true ? { byUse: true } : {}), ...(contained === true ? { contained: true } : {}), ...(replaced.length === 0 ? {} : { replaces: replaced.map((r) => r.id) }), grant: cloneJson(frozen) },
      outcome: 'ok',
    });
    this.commit(frozen);
    // The uses counted for this request and person belong to its answer slot, so the new answer starts from them.
    for (const old of replaced) {
      const descendants = this.descendantIds(old.id);
      this.setRevoked(old, now);
      this.recordQuietly({
        app: c.app,
        kind: 'grant.revoke',
        principal: auditOf(c.issuer) as AuditPrincipal,
        ...(issued === undefined ? {} : { cause: issued }),
        data: { request: old.request, part: old.part ?? [], ...(old.person === undefined ? {} : { person: old.person }), replaced: true, grant: old.id, descendants },
        outcome: 'ok',
      });
    }
    this.spendAct(c.inst, member);
    this.forgetDecline(declineKey(c.app, c.part, c.requestName, person));
    this.purge([...replaced.map((r) => r.id), ...replaced.flatMap((r) => this.descendantIds(r.id))], now.ms);
    return frozen;
  }

  /**
   * Records that a request was declined: which request, who declined and
   * when (core section 15). The request must be declared for the instance.
   * With `answered: true` the decliner must be entitled to answer the
   * request, as for `issue`, and the decline is remembered until the
   * request's basis changes or a grant is issued for it. With `answered:
   * false` nobody entitled was present: the decline is recorded for that
   * use only, is not remembered, and needs no entitlement. When a decline
   * of the same request and basis is already remembered (for the instance,
   * or for the person concerned), nothing new is written, whoever declines.
   */
  decline(request: GrantRequest, context: DeclineContext): DeclineResult {
    let ctx: Record<string, unknown> = {};
    let issuer: Principal | undefined;
    try {
      ctx = readOnce(context, 'issue context');
      issuer = copyPrincipal(own(ctx, 'issuer'));
      return this.declineInner(this.readContext(ctx, issuer, request, ['answered']));
    } catch (e) {
      this.refuseAnswer('decline', ctx, issuer, e);
      throw e;
    }
  }

  private declineInner(c: ReadContext): DeclineResult {
    const answered = own(c.raw, 'answered');
    if (typeof answered !== 'boolean') fail('invalid', 'the context must say whether a person entitled to answer declined (answered: true or false)');
    const now = this.clock();
    this.purgeInstance(c.app, now.ms);
    const base = {
      app: c.app,
      kind: 'grant.deny' as const,
      principal: auditOf(c.issuer) as AuditPrincipal,
      ...(c.cause === undefined ? {} : { cause: c.cause }),
      outcome: 'ok' as const,
    };
    const remembered = (person: PrincipalRef | undefined): StoredDecline | undefined => {
      const d = this.declines.get(declineKey(c.app, c.part, c.requestName, person));
      return d !== undefined && accepts(c.declared, d.basis) ? d : undefined;
    };
    const known = (d: StoredDecline): DeclineResult => (d.record === undefined ? { remembered: true } : { remembered: true, record: d.record });
    if (!answered) {
      const concerned = c.declared.personal ? this.personFor(c.app, c.issuer, now.ms) : null;
      const slotPerson = !c.declared.personal ? undefined : concerned === null ? null : concerned;
      const existing = slotPerson === null ? undefined : remembered(slotPerson);
      if (existing !== undefined) return known(existing);
      // A decline nobody answered never touches an answer in force: nothing is written.
      if (slotPerson !== null && this.liveAnswers(c.app, c.part, c.requestName, slotPerson, now.ms).length > 0) return { remembered: false, inForce: true };
      const record = this.record({ ...base, data: { ...answerData(c), decision: 'declined', answered: false } });
      return record === undefined ? { remembered: false } : { remembered: false, record };
    }
    const { person, answerer, authority } = this.entitlement(c, now);
    const live = this.liveAnswers(c.app, c.part, c.requestName, person, now.ms);
    const existing = remembered(person);
    if (existing !== undefined && live.length === 0) return known(existing);
    const member = this.actsKey(c.inst, answerer, authority);
    this.requireActs(c.inst, member);
    const key = declineKey(c.app, c.part, c.requestName, person);
    if (!this.declines.has(key)) this.requireRoom(c.app);
    const record = this.record({ ...base, data: { ...answerData(c), decision: 'declined', ...(person === undefined ? {} : { person }), ...(live.length === 0 ? {} : { replaces: live.map((g) => g.id) }) } });
    // One answer at a time: the decline replaces the answer in force; the uses counted for the slot stay.
    for (const old of live) {
      const descendants = this.descendantIds(old.id);
      this.setRevoked(old, now);
      this.recordQuietly({
        app: c.app,
        kind: 'grant.revoke',
        principal: auditOf(c.issuer) as AuditPrincipal,
        ...(record === undefined ? {} : { cause: record }),
        data: { request: old.request, part: old.part ?? [], ...(old.person === undefined ? {} : { person: old.person }), replaced: true, grant: old.id, descendants },
        outcome: 'ok',
      });
    }
    this.purge([...live.map((g) => g.id), ...live.flatMap((g) => this.descendantIds(g.id))], now.ms);
    const stored: StoredDecline = { app: c.app, request: c.requestName, basis: c.basis, by: { id: c.issuer.id, kind: c.issuer.kind }, at: now.iso };
    if (c.part !== undefined) stored.part = c.part;
    if (person !== undefined) stored.person = person;
    if (record !== undefined) stored.record = record;
    this.forgetDecline(key);
    this.declines.set(key, deepFreeze(stored));
    GrantStore.add(this.declinesByInstance, appKey(c.app), key);
    this.spendAct(c.inst, member);
    return record === undefined ? { remembered: true } : { remembered: true, record };
  }

  private declinesOf(app: AppRef): StoredDecline[] {
    const keys = this.declinesByInstance.get(appKey(app));
    if (keys === undefined) return [];
    return [...keys].map((k) => this.declines.get(k)).filter((d): d is StoredDecline => d !== undefined);
  }

  private forgetDecline(key: string): void {
    const d = this.declines.get(key);
    if (d === undefined) return;
    this.declines.delete(key);
    GrantStore.remove(this.declinesByInstance, appKey(d.app), key);
  }

  /**
   * The remembered decline that answers this request as the instance
   * declares it now, or `null`: a decline for the instance of an instance
   * request, or the principal's person's own decline of a personal request
   * (an agent's person counts only when that person gave it its access). A
   * host does not ask again a request for which this gives a decline, and
   * does not issue it by use. A decline left by a revocation is returned the
   * same way: `by` is the principal who revoked (the owner, when the owner
   * revoked a member's personal grant) and `at` the time of the revocation.
   * A host answers `grants.<name>.declined` from it, together with the
   * part requests the including definition declined. Never throws; anything
   * malformed gives `null`, so the request is asked.
   */
  declined(query: DeclineQuery): RememberedDecline | null {
    try {
      const q = readOnce(query, 'decline query');
      onlyKeys(q, ['app', 'request', 'part', 'basis', 'principal'], 'decline query');
      const app = readAppRef(own(q, 'app'), 'app');
      const request = own(q, 'request');
      if (!isName(request)) return null;
      const part = readPartPath(own(q, 'part'), 'part');
      const principal = readActing(q);
      const declared = this.declaredFor(app, part, request);
      if (declared === undefined) return null;
      const basis = own(q, 'basis');
      if (basis !== undefined && (typeof basis !== 'string' || !accepts(declared, basis))) return null;
      let person: PrincipalRef | undefined;
      if (declared.personal) {
        const now = this.clock();
        const p = this.personFor(app, principal, now.ms);
        if (p === null) return null;
        person = p;
      }
      const d = this.declines.get(declineKey(app, part, request, person));
      if (d === undefined || !accepts(declared, d.basis)) return null;
      const out = cloneJson(d) as StoredDecline;
      delete out.record;
      return out;
    } catch {
      return null;
    }
  }

  /**
   * `grants.<name>.held` (core section 6): whether an issued, unexpired,
   * unrevoked grant for this request, answering it as the instance declares
   * it now, is in force for the instance, or for the principal's person
   * when the request is personal (an agent's person counts only when that
   * person gave it its access). Rates and conditions are not consulted.
   * Never throws: anything malformed gives `false`. Looks only at the
   * grants of this one request.
   */
  held(query: HeldQuery): boolean {
    try {
      const q = readOnce(query, 'held query');
      onlyKeys(q, ['app', 'request', 'part', 'principal'], 'held query');
      const app = readAppRef(own(q, 'app'), 'app');
      const request = own(q, 'request');
      if (!isName(request)) return false;
      const part = readPartPath(own(q, 'part'), 'part');
      const principal = readActing(q);
      const now = this.clock();
      const person = this.personFor(app, principal, now.ms);
      for (const g of this.bucket(this.byRequest, requestKey(app, part, request))) {
        if (forPerson(g, person) && this.current(g) && this.validityAt(g, now.ms).valid) return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  /**
   * Gives a person or an agent access to an installed app instance. The
   * issuer must be the instance's owner: the owner assigns roles (core
   * section 6.4.3), and host policy that admits members acts through the
   * owner. The new grant derives from the owner's covering access, so
   * revoking it revokes everything given from it. `roles` defaults to none.
   */
  grantAccess(app: AppRef, to: Principal | PrincipalRef, spec: AccessSpec, issuer: Principal | PrincipalRef, options: AuditOptions = {}): IssuedGrant {
    let by: Principal | undefined;
    try {
      by = copyPrincipal(issuer);
      return this.grantAccessInner(app, copyPrincipal(to), spec, by, options);
    } catch (e) {
      this.refusal(app, by, causeOf(options), { check: 'grantAccess' }, e);
      throw e;
    }
  }

  private grantAccessInner(app: AppRef, to: Principal, spec: AccessSpec, issuer: Principal, options: AuditOptions): IssuedGrant {
    const appRef = readAppRef(app, 'app');
    const holder = readPrincipalRef(to, 'to');
    const by = readPrincipalRef(issuer, 'issuer');
    const cause = readCause(options);
    if (!isPlainObject(spec)) fail('invalid', 'access needs actions and resources');
    onlyKeys(spec, ['actions', 'resources', 'roles', 'expiresAt'], 'access');
    const actions = readAccessList(own(spec, 'actions'), 'actions', 'invalid');
    const resources = readAccessList(own(spec, 'resources'), 'resources', 'invalid');
    const roles = own(spec, 'roles') === undefined ? [] : readNameList(own(spec, 'roles'), 'roles', 'invalid');
    const now = this.clock();
    const rawExpiry = own(spec, 'expiresAt');
    let expiresAt = rawExpiry === undefined ? undefined : readDateTime(rawExpiry, 'expiresAt', 'invalid');
    if (expiresAt !== undefined && toMs(expiresAt) <= now.ms) fail('invalid', 'expiresAt must be in the future');
    if (holder.kind === 'app') fail('forbidden', 'an app principal holds no access');
    const inst = this.instanceOf(appRef);
    if (inst === undefined) fail('forbidden', 'this app instance is not installed');
    if (!sameRef(by, inst.owner)) fail('forbidden', 'only the owner of this app instance gives access to it');
    if (sameRef(holder, inst.owner)) fail('forbidden', 'the owner already holds access to every action');
    this.purgeInstance(appRef, now.ms);

    const covering = this.ordered(
      this.accessChainsOf(appRef, by, now.ms)
        .map((chain) => chain[chain.length - 1] as IssuedGrant)
        .filter(
          (g) =>
            listSubset(actions, g.actions) &&
            listSubset(resources, g.resources) &&
            listSubset(roles, g.roles) &&
            (rawExpiry === undefined || g.expiresAt === undefined || toMs(expiresAt as string) <= toMs(g.expiresAt)),
        ),
    );
    // Prefer the longest-lived covering grant, so the new access lasts as long as the owner's.
    const parent = covering[covering.length - 1];
    if (parent === undefined) fail('forbidden', 'the owner does not hold access that covers what is given');
    expiresAt = earlier(expiresAt, parent.expiresAt);
    this.requireRoom(appRef);
    const id = this.freshId();
    const g: IssuedGrant = { id, kind: 'access', app: appRef, actions, resources, roles, where: [], holder, issuer: by, parent: parent.id, issuedAt: now.iso };
    if (parent.rate !== undefined) g.rate = { ...parent.rate };
    if (expiresAt !== undefined) g.expiresAt = expiresAt;
    const frozen = deepFreeze(readGrant(cloneJson(g), 'the new grant'));
    checkDerivation(parent, frozen, 'widen');
    this.record({
      app: appRef,
      kind: 'grant.delegate',
      principal: auditOf(issuer) as AuditPrincipal,
      ...(cause === undefined ? {} : { cause }),
      data: { check: 'grantAccess', holder, grant: cloneJson(frozen), parent: parent.id },
      outcome: 'ok',
    });
    this.commit(frozen);
    return frozen;
  }

  /**
   * Gives a principal authority to answer capability requests for one
   * contract, within the given scopes, conditions, rate and expiry. Only a
   * person may create a root authority grant, and it lets the agent answer
   * only what that person is entitled to answer. The authority's rate
   * counts every operation made under grants issued with it.
   */
  grantAuthority(to: Principal | PrincipalRef, spec: AuthoritySpec, issuer: Principal | PrincipalRef, options: AuditOptions = {}): IssuedGrant {
    let copiedIssuer: Principal | undefined;
    try {
      copiedIssuer = copyPrincipal(issuer);
      const holder = readPrincipalRef(copyPrincipal(to), 'to');
      const by = readPrincipalRef(copiedIssuer, 'issuer');
      const cause = readCause(options);
      if (!isPlainObject(spec)) fail('invalid', 'authority needs a contract and scopes');
      onlyKeys(spec, ['contract', 'scopes', 'where', 'rate', 'expiresAt'], 'authority');
      const contract = own(spec, 'contract');
      if (typeof contract !== 'string' || !QUALIFIED_CONTRACT_RE.test(contract)) fail('invalid', 'contract must be catalogId:contractName');
      const scopes = readUniqueList(own(spec, 'scopes'), isScope, 'scopes', { nonEmpty: true });
      const where = readWhereList(own(spec, 'where'), 'where', 'invalid');
      const rawRate = own(spec, 'rate');
      const now = this.clock();
      const rawExpiry = own(spec, 'expiresAt');
      const expiresAt = rawExpiry === undefined ? undefined : readDateTime(rawExpiry, 'expiresAt', 'invalid');
      if (expiresAt !== undefined && toMs(expiresAt) <= now.ms) fail('invalid', 'expiresAt must be in the future');
      if (by.kind !== 'person') fail('forbidden', 'only a person may create authority; agents receive it by delegation');
      if (holder.kind === 'app') fail('forbidden', 'an app principal holds no authority');
      if (sameRef(holder, by)) fail('forbidden', 'a person answers for themselves without authority');
      const scope = refKey(by);
      const scoped = this.byAuthorityRoot.get(scope);
      if (scoped !== undefined) this.purge(scoped, now.ms);
      if ((this.byAuthorityRoot.get(scope)?.size ?? 0) >= this.maxPerInstance) fail('limit', 'this person has given as much authority as this host allows');
      const id = this.freshId();
      const g: IssuedGrant = { id, kind: 'authority', contract, scopes, where, holder, issuer: by, issuedAt: now.iso };
      if (rawRate !== undefined) g.rate = readRate(rawRate, 'rate');
      if (expiresAt !== undefined) g.expiresAt = expiresAt;
      const frozen = deepFreeze(readGrant(cloneJson(g), 'the new grant'));
      this.record({ app: null, kind: 'grant.issue', principal: auditOf(copiedIssuer) as AuditPrincipal, ...(cause === undefined ? {} : { cause }), data: { check: 'grantAuthority', holder, contract, grant: cloneJson(frozen) }, outcome: 'ok' });
      this.commit(frozen);
      return frozen;
    } catch (e) {
      this.refusal(null, copiedIssuer, causeOf(options), { check: 'grantAuthority' }, e);
      throw e;
    }
  }

  // Delegation

  /**
   * Derives a narrower access or authority grant from one `by` holds, for
   * another principal `to`. The result keeps the parent's app and contract;
   * its scopes, actions, resources and roles are subsets (roles default to
   * none, every other list to the parent's); its conditions are the
   * parent's plus any added; its rate is no looser (the parent's when not
   * given); and it expires no later. Any attempt to widen throws. A grant is
   * never delegated to its own holder, and a chain is at most 16 grants
   * below its root. Capability and code grants belong to their instance
   * and are not delegated. Access is delegated to agents; only the owner
   * gives a person access. At most `maxDelegations` live grants derive by
   * delegation below any one member, or below any one authority a person
   * gave.
   */
  delegate(grantId: string, to: Principal | PrincipalRef, narrowing: DelegationNarrowing, by: Principal | PrincipalRef, options: AuditOptions = {}): IssuedGrant {
    let copiedBy: Principal | undefined;
    try {
      copiedBy = copyPrincipal(by);
      return this.delegateInner(grantId, copyPrincipal(to), narrowing, copiedBy, options);
    } catch (e) {
      const parent = typeof grantId === 'string' ? this.grants.get(grantId) : undefined;
      this.refusal(parent?.app, copiedBy, causeOf(options), { check: 'delegate', ...(parent?.request === undefined ? {} : { request: parent.request }) }, e);
      throw e;
    }
  }

  private delegateInner(grantId: string, to: Principal, narrowing: DelegationNarrowing, byCopy: Principal, options: AuditOptions): IssuedGrant {
    if (!isId(grantId)) fail('invalid', 'grant id must be a string');
    const holder = readPrincipalRef(to, 'to');
    const delegator = readPrincipalRef(byCopy, 'by');
    const cause = readCause(options);
    const now = this.clock();
    const found = this.grants.get(grantId);
    if (found !== undefined && found.app !== undefined) this.purgeInstance(found.app, now.ms);
    const parent = this.grants.get(grantId);
    if (parent === undefined) fail('unknown', 'there is no such grant');
    if (parent.kind === 'capability' || parent.kind === 'code') fail('forbidden', 'capability and code grants belong to their app instance and are not delegated');
    if (!sameRef(delegator, parent.holder)) fail('forbidden', 'only the holder of a grant may delegate it');
    if (byCopy.kind === 'agent') {
      const chainNow = this.chainOf(parent) ?? [parent];
      const claim = parent.kind === 'access' ? claimFailure(chainNow, byCopy) : authorityClaimFailure(chainNow, byCopy);
      if (claim !== null) fail('forbidden', claim);
    }
    this.requireValid(parent, now.ms, 'the grant being delegated');
    if (sameRef(holder, parent.holder)) fail('forbidden', 'a grant is not delegated to its own holder');
    if (holder.kind === 'app') fail('forbidden', 'an app principal holds no access or authority');
    if (parent.kind === 'access' && holder.kind === 'person' && !this.isOwner(parent.app, delegator)) fail('forbidden', 'only the owner of this app instance gives a person access');
    const parentChain = this.chainOf(parent) as IssuedGrant[];
    requireDepth(parentChain.length + 1, 'limit');
    if (!isPlainObject(narrowing)) fail('invalid', 'narrowing must be an object');
    onlyKeys(narrowing, NARROWING_KEYS[parent.kind], 'narrowing', 'widen');

    const id = this.freshId();
    const child: IssuedGrant = { id, kind: parent.kind, where: [...parent.where], holder, issuer: delegator, parent: parent.id, issuedAt: now.iso };
    if (parent.app !== undefined) child.app = { ...parent.app };
    if (parent.contract !== undefined) child.contract = parent.contract;

    const scopes = own(narrowing, 'scopes');
    if (parent.scopes !== undefined) {
      if (scopes === undefined) child.scopes = [...parent.scopes];
      else {
        const list = readUniqueList(scopes, isScope, 'scopes', { nonEmpty: true });
        for (const s of list) if (!parent.scopes.includes(s)) fail('widen', `the scope ${JSON.stringify(s)} is not in the parent grant`);
        child.scopes = list;
      }
    }
    for (const field of ['actions', 'resources', 'roles'] as const) {
      const pv = parent[field];
      if (pv === undefined) continue;
      const raw = own(narrowing, field);
      if (raw === undefined) {
        // A delegation carries a role only when it names it (core section 6.4.3).
        child[field] = field === 'roles' ? [] : pv === '*' ? '*' : [...pv];
        continue;
      }
      const list = field === 'roles' ? readNameList(raw, field, 'invalid') : readAccessList(raw, field, 'invalid');
      if (!listSubset(list, pv)) fail('widen', `${field} would include more than the parent grant`);
      child[field] = list;
    }
    const added = readWhereList(own(narrowing, 'where'), 'where', 'invalid');
    child.where = mergeWhere(parent.where, added);
    requireConditions(child.where, 'limit');

    const rawRate = own(narrowing, 'rate');
    if (rawRate !== undefined) {
      const r = readRate(rawRate, 'rate');
      if (parent.rate !== undefined && !rateNoLooser(r, parent.rate)) fail('widen', 'the rate would be looser than the parent grant');
      child.rate = r;
    } else if (parent.rate !== undefined) {
      child.rate = { ...parent.rate };
    }

    let expiresAt = parent.expiresAt;
    const rawExpiry = own(narrowing, 'expiresAt');
    if (rawExpiry !== undefined) {
      const e = readDateTime(rawExpiry, 'expiresAt', 'invalid');
      if (parent.expiresAt !== undefined && toMs(e) > toMs(parent.expiresAt)) fail('widen', 'the grant would outlive its parent');
      expiresAt = earlier(expiresAt, e);
    }
    const rawDuration = own(narrowing, 'duration');
    if (rawDuration !== undefined) {
      const d = readDuration(rawDuration, 'duration');
      const e = addDuration(now.iso, d);
      if (e === undefined) fail('invalid', `the duration ${d} reaches beyond the year 9999`);
      if (parent.expiresAt !== undefined && toMs(e) > toMs(parent.expiresAt)) fail('widen', 'the grant would outlive its parent');
      expiresAt = earlier(expiresAt, e);
    }
    if (expiresAt !== undefined) {
      if (toMs(expiresAt) <= now.ms) fail('invalid', 'the grant would expire immediately');
      child.expiresAt = expiresAt;
    }
    const frozen = deepFreeze(readGrant(cloneJson(child), 'the new grant'));
    checkDerivation(parent, frozen, 'widen');
    const chain = [...parentChain, frozen];
    const sub = this.subtreeKeyOf(chain);
    if (sub !== undefined && (this.subtreeCount.get(sub) ?? 0) >= this.maxDelegations) {
      fail('limit', 'as many permissions have been delegated from this one as this host allows');
    }
    const inst = this.instanceOf(parent.app);
    const memberRef = inst === undefined || this.isOwner(parent.app, delegator) ? undefined : this.memberOf(inst, chain);
    const member = inst === undefined ? [] : this.actsKey(inst, memberRef);
    if (inst !== undefined) {
      this.requireActs(inst, member);
      this.requireRoom(parent.app as AppRef);
    } else {
      const scope = this.authorityScope(parent);
      if ((this.byAuthorityRoot.get(scope)?.size ?? 0) >= this.maxPerInstance) fail('limit', 'this person has given as much authority as this host allows');
    }
    this.record({
      app: parent.app === undefined ? null : { ...parent.app },
      kind: 'grant.delegate',
      principal: auditOf(byCopy) as AuditPrincipal,
      ...(cause === undefined ? {} : { cause }),
      data: { check: 'delegate', holder, grant: cloneJson(frozen), parent: parent.id },
      outcome: 'ok',
    });
    this.commit(frozen);
    if (inst !== undefined) this.spendAct(inst, member);
    return frozen;
  }

  // Revocation

  /** Whether `revoker` may revoke `g` (core section 6, rule 4). */
  private mayRevoke(g: IssuedGrant, revoker: PrincipalRef): boolean {
    if (g.kind === 'capability' || g.kind === 'code') {
      // An instance grant is revoked by the owner; a personal grant by its person or by the owner.
      return this.isOwner(g.app, revoker) || (g.person !== undefined && sameRef(g.person, revoker));
    }
    const chain = this.chainOf(g) ?? [g];
    if (chain.some((a) => sameRef(a.holder, revoker) || sameRef(a.issuer, revoker))) return true;
    return g.kind === 'access' && this.isOwner(g.app, revoker);
  }

  /**
   * A principal's revocation of a capability or code grant leaves its
   * request declined (core section 6, rule 4): a decline is remembered for
   * the grant's answer slot on the current basis, by the revoker, exactly
   * as an answered decline is, and replaces nothing since no other answer
   * is in force for the slot. It takes the room the grant held, so it needs
   * none of its own, and writes no record of its own: the revocation's
   * record stands for it. Returns the decline's key, or `undefined` for a
   * grant of another kind or one that no longer answers its request as
   * declared.
   */
  private leaveDeclined(g: IssuedGrant, by: Principal, now: Now): string | undefined {
    if ((g.kind !== 'capability' && g.kind !== 'code') || g.app === undefined || g.request === undefined) return undefined;
    const declared = this.declaredFor(g.app, g.part, g.request);
    if (declared === undefined || staleness(g, declared) !== null) return undefined;
    const key = declineKey(g.app, g.part, g.request, g.person);
    const stored: StoredDecline = { app: { ...g.app }, request: g.request, basis: g.basis ?? declared.basis, by: { id: by.id, kind: by.kind }, at: now.iso };
    if (g.part !== undefined) stored.part = [...g.part];
    if (g.person !== undefined) stored.person = { ...g.person };
    this.forgetDecline(key);
    this.declines.set(key, deepFreeze(stored));
    GrantStore.add(this.declinesByInstance, appKey(g.app), key);
    return key;
  }

  private setRevoked(g: IssuedGrant, now: Now): void {
    const updated = deepFreeze(inFieldOrder({ ...(cloneJson(g) as IssuedGrant), revokedAt: now.iso }));
    this.grants.set(g.id, updated);
    this.usage.delete(g.id);
  }

  /**
   * Revokes a grant. Every descendant becomes invalid at once, because
   * validity requires every ancestor to be valid, and the grant and its
   * descendants are then purged. A capability or code grant for the
   * instance is revoked by the instance's owner; a personal one by its
   * person or by the owner. An access or authority grant is revoked by its
   * holder or issuer, or the holder or issuer of any ancestor, and an access
   * grant also by the owner. Returns the ids of the grant and its
   * descendants. An id the store no longer holds (never issued, or already
   * revoked and purged) is refused with reason `unknown`. The revocation
   * takes effect even if recording it fails; the recording error is then
   * rethrown.
   *
   * Revoking a capability or code grant leaves its request declined (core
   * section 6, rule 4): a decline by the revoker is remembered for the
   * grant's answer slot (instance, part, request, person) on the current
   * basis, as an answered decline is, so `declined` returns it and the host
   * neither asks nor issues again until someone entitled to answer allows
   * the request. When the owner revokes a member's personal grant, the
   * decline names the owner. The revocation's record carries `declined:
   * true` and stands for the decline. Grants that die otherwise (replaced,
   * withdrawn, expired, purged, or below a revoked authority) leave no
   * decline.
   */
  revoke(grantId: string, by: Principal | PrincipalRef, options: AuditOptions = {}): string[] {
    let revokerCopy: Principal | undefined;
    let g: IssuedGrant | undefined;
    let cause: string | undefined;
    let now: Now;
    let inst: InstanceState | undefined;
    let member: string[] = [];
    try {
      if (!isId(grantId)) fail('invalid', 'grant id must be a string');
      revokerCopy = copyPrincipal(by);
      const revoker = readPrincipalRef(revokerCopy, 'by');
      cause = readCause(options);
      now = this.clock();
      const found = this.grants.get(grantId);
      if (found?.app !== undefined) this.purgeInstance(found.app, now.ms);
      g = this.grants.get(grantId);
      if (g === undefined) fail('unknown', 'there is no such grant');
      if (!this.mayRevoke(g, revoker)) fail('forbidden', g.kind === 'capability' || g.kind === 'code'
        ? (g.person === undefined ? 'only the owner of this app instance may revoke this permission' : 'only the person this permission is for, or the owner, may revoke it')
        : 'only the holder or issuer of this grant or of one it derives from may revoke it');
      inst = this.instanceOf(g.app);
      if (inst !== undefined && !sameRef(revoker, inst.owner)) {
        member = this.actsKey(inst, g.kind === 'capability' || g.kind === 'code' ? revoker : this.memberOf(inst, this.chainOf(g) ?? [g]));
        this.requireActs(inst, member);
      }
    } catch (e) {
      this.refusal(g?.app, revokerCopy, causeOf(options), { check: 'revoke', ...(g?.request === undefined ? {} : { request: g.request }) }, e);
      throw e;
    }
    const affected = [g.id, ...this.descendantIds(g.id)];
    if (g.revokedAt !== undefined) return affected;
    const declinedKey = this.leaveDeclined(g, revokerCopy, now);
    this.setRevoked(g, now);
    if (inst !== undefined) this.spendAct(inst, member);
    try {
      const record = this.record({
        app: g.app === undefined ? null : { ...g.app },
        kind: 'grant.revoke',
        principal: auditOf(revokerCopy) as AuditPrincipal,
        ...(cause === undefined ? {} : { cause }),
        data: { ...(g.request === undefined ? {} : { request: g.request, part: g.part ?? [] }), ...(g.person === undefined ? {} : { person: g.person }), grant: g.id, descendants: affected.slice(1), ...(declinedKey === undefined ? {} : { declined: true }) },
        outcome: 'ok',
      });
      // The revocation's record stands for the decline it leaves, as an answered decline's own record does.
      const left = declinedKey === undefined ? undefined : this.declines.get(declinedKey);
      if (left !== undefined && record !== undefined) this.declines.set(declinedKey as string, deepFreeze({ ...(cloneJson(left) as StoredDecline), record }));
    } finally {
      this.purge(affected, now.ms);
    }
    return affected;
  }

  // Authorization

  /**
   * Authorizes one capability operation (core section 6, rule 1).
   * Candidates are capability grants for exactly this app, alias, contract
   * and part path (so a part's call is covered only by the part's requests,
   * and the parent's only by the parent's), that answer their request as
   * the instance declares it now, that are for the instance or for the
   * acting principal's person, and that include the scope and, when they
   * list operations, name the operation. They are tried in order of
   * earliest expiry (grants without expiry last), then earliest issue, then
   * id; the first that passes every check is used. Every grant in its chain
   * must be valid and cover the call, every condition in the chain must be
   * exactly `true` with `{ input, env }` in scope, and every rate in the
   * chain must have room. On success the use is counted against every rate
   * in the chain.
   */
  authorizeOperation(check: OperationCheck): AuthorizationResult {
    return this.guard(check, 'operation', (now, c, acting) => {
      const { candidates, opts } = this.operationUse(now, c, acting);
      return this.choose(candidates, now, opts);
    });
  }

  /**
   * Reads an operation check: its instance, its candidate grants and what
   * `choose` checks of them. With `waiting`, an agent's claim to act for its
   * person is judged at the earliest moment it holds rather than now, so
   * that a claim not valid yet because the clock went back is not refused.
   */
  private operationUse(now: Now, c: Record<string, unknown>, acting: Principal | null, waiting = false): { app: AppRef; candidates: IssuedGrant[]; opts: ChooseOptions } {
    onlyKeys(c, ['app', 'principal', 'capability', 'operation', 'scope', 'contract', 'input', 'env', 'part', 'cause', 'repeated'], 'operation check');
    const repeated = own(c, 'repeated');
    if (repeated !== undefined && typeof repeated !== 'boolean') fail('invalid', 'repeated must be true or false');
    const app = readAppRef(own(c, 'app'), 'app');
    const claimAt = waiting ? this.claimHoldsFrom(app, acting, now.ms) : now.ms;
    const person = this.personFor(app, acting, claimAt === Infinity ? now.ms : claimAt);
    const capability = own(c, 'capability');
    const operation = own(c, 'operation');
    const scope = own(c, 'scope');
    if (!isName(capability) || !isName(operation) || !isScope(scope)) fail('invalid', 'operation check needs a capability alias, an operation name and a scope');
    const part = readPartPath(own(c, 'part'), 'part');
    const contract = readCheckContract(own(c, 'contract'));
    const { candidates, excluded } = this.capabilityCandidates(app, capability, contract, part, person, scope, operation);
    return {
      app,
      candidates,
      opts: {
        covers: (g) => coversName(g, scope, operation),
        input: own(c, 'input'),
        env: own(c, 'env'),
        none: excluded
          ? `the permission this app holds for ${capability} does not include ${operation}`
          : noPermission(`${capability}.${operation}`, person),
        ...(repeated === true ? { unmetered: true } : {}),
      },
    };
  }

  /**
   * When the rates allow the use that `authorizeOperation` with the same
   * check would count, read without counting it: the earliest moment at
   * which every `rate` in the chain of a grant the use would be authorized
   * through has room, as a canonical datetime on the store's clock, if no
   * other use is counted before it. `now` when the use would be allowed at
   * this instant; `later` with the moment otherwise, at which
   * `authorizeOperation` allows it and one millisecond before which it
   * refuses it; `never` when no wait makes it allowed: no grant covers the
   * use or its conditions, the grant or one it derives from is revoked or
   * expires before its rate has room, or an agent's access ends before
   * then. Candidates are those of `authorizeOperation`, and the answer is
   * the soonest any of them allows the use. A grant not valid yet because
   * the clock went back counts from the moment it was issued, and so does
   * the access an agent acts under for its person: the answer is never
   * earlier than the moment that access is valid, and `never` only when no
   * moment makes it valid. Counts,
   * changes and records nothing, and never throws: anything malformed
   * gives `never` with code `grant.denied`.
   */
  rateAllowsAt(check: OperationCheck): RateAllowance {
    try {
      const c = readOnce(check, 'operation check');
      const acting = readActing(c);
      const now = this.clock();
      const { app, candidates, opts } = this.operationUse(now, c, acting, true);
      let best: Attempt | undefined;
      const note = (a: Attempt): void => {
        if (best === undefined || CODE_RANK[a.code] > CODE_RANK[best.code]) best = a;
      };
      let soonest = Infinity;
      let claimEnds = false;
      for (const s of this.screened(candidates, now, opts, true)) {
        if (!('chain' in s)) {
          note(s);
          continue;
        }
        let at = now.ms;
        for (const a of s.chain) {
          at = Math.max(at, toMs(a.issuedAt));
          if (a.rate !== undefined && opts.unmetered !== true) at = Math.max(at, this.peekWindow(a, now.ms)?.freeAt(now.ms) ?? now.ms);
        }
        if (at === Infinity) {
          note({ code: 'grant.rateLimited', reason: 'the rate of the permission for this use does not allow another use', grant: s.g.id });
          continue;
        }
        // An agent's claim to act for its person must hold then too: the
        // earliest moment from `at` at which it does, if any.
        const from = this.claimHoldsFrom(app, acting, at);
        if (from === Infinity) {
          claimEnds = true;
          continue;
        }
        at = from;
        if (s.chain.some((a) => a.expiresAt !== undefined && at >= toMs(a.expiresAt))) {
          note({ code: 'grant.expired', reason: 'the permission for this use expires before its rate allows another use', grant: s.g.id });
          continue;
        }
        if (at < soonest) soonest = at;
        if (soonest === now.ms) break;
      }
      if (soonest === now.ms) return { when: 'now', at: now.iso };
      if (soonest !== Infinity) {
        try {
          // Fail closed should the claim not hold at the moment found.
          this.personFor(app, acting, soonest);
        } catch {
          return { when: 'never', code: 'grant.expired', reason: 'the access this agent acts under ends before the rate allows this use' };
        }
        const at = canonicalDateTime(new Date(soonest).toISOString());
        if (at !== undefined) return { when: 'later', at };
      }
      if (claimEnds) return { when: 'never', code: 'grant.expired', reason: 'the access this agent acts under ends before the rate allows this use' };
      const b = best as Attempt | undefined;
      if (b === undefined) return { when: 'never', code: 'grant.denied', reason: opts.none };
      return b.grant === undefined ? { when: 'never', code: b.code, reason: b.reason } : { when: 'never', code: b.code, reason: b.reason, grantId: b.grant };
    } catch (e) {
      return { when: 'never', code: 'grant.denied', reason: e instanceof GrantError ? e.message : 'refused after an unexpected error' };
    }
  }

  /**
   * Capability grants for one alias, contract and part path that answer
   * their declared request, can cover work for `person` and include
   * `scope`. `excluded` says whether some of them were left out only
   * because their list does not name `name`.
   */
  private capabilityCandidates(app: AppRef, capability: string, contract: string, part: string[] | undefined, person: PrincipalRef | null, scope: string, name: string): { candidates: IssuedGrant[]; excluded: boolean } {
    let excluded = false;
    const candidates = this.bucket(this.byCapability, `${appKey(app)}\u0000${partKey(part)}\u0000${capability}`).filter((g) => {
      if (g.contract !== contract || !forPerson(g, person) || !this.current(g)) return false;
      if (!(g.scopes ?? []).includes(scope)) return false;
      if (g.operations !== undefined && !g.operations.includes(name)) {
        excluded = true;
        return false;
      }
      return true;
    });
    return { candidates, excluded: excluded && candidates.length === 0 };
  }

  /**
   * Decides whether one capability event may be delivered (core section 6,
   * rule 1). The candidates and chain checks are those of
   * `authorizeOperation`, with the event's name standing for the operation
   * and its payload for the input: a grant whose request lists operations
   * delivers only the events it names, a condition that is not true for the
   * payload withholds the event, and so does a condition that cannot be
   * evaluated because the payload lacks a field it reads. On a personal
   * capability, pass the person the event concerns as `principal`.
   * Delivery is not a use, so rates are neither checked nor consumed. A
   * withheld event is the host filtering, not the app being refused, so
   * nothing is written to the audit log here; the caller records what it
   * needs.
   */
  authorizeEvent(check: EventCheck): AuthorizationResult {
    try {
      const c = readOnce(check, 'event check');
      const now = this.clock();
      onlyKeys(c, ['app', 'principal', 'capability', 'event', 'scope', 'contract', 'payload', 'env', 'part'], 'event check');
      const app = readAppRef(own(c, 'app'), 'app');
      const person = this.personFor(app, readActing(c), now.ms);
      const capability = own(c, 'capability');
      const event = own(c, 'event');
      const scope = own(c, 'scope');
      if (!isName(capability) || !isName(event) || !isScope(scope)) fail('invalid', 'event check needs a capability alias, an event name and a scope');
      const part = readPartPath(own(c, 'part'), 'part');
      const contract = readCheckContract(own(c, 'contract'));
      const { candidates, excluded } = this.capabilityCandidates(app, capability, contract, part, person, scope, event);
      return this.choose(candidates, now, {
        covers: (g) => coversName(g, scope, event),
        input: own(c, 'payload'),
        env: own(c, 'env'),
        none: excluded ? `the permission this app holds for ${capability} does not include the event ${event}` : noPermission(`the event ${capability}.${event}`, person),
        unmetered: true,
      });
    } catch (e) {
      return { allowed: false, code: 'grant.denied', reason: e instanceof GrantError ? e.message : 'refused after an unexpected error' };
    }
  }

  /**
   * Authorizes a network request the host would make to present or run the
   * app (core section 6.3): a capability grant, answering its declared
   * request, for the instance or for the principal's person, whose origin
   * equals the request's origin and that covers one of the contract's read
   * operations: it holds the operation's scope and, when its request lists
   * operations, names it. Its conditions and rate apply with
   * `input = { path, query }`. The caller maps a refusal to `egress.denied`.
   */
  authorizeEgress(check: EgressCheck): AuthorizationResult {
    return this.guard(check, 'egress', (now, c, acting) => {
      onlyKeys(c, ['app', 'principal', 'origin', 'path', 'query', 'env', 'reads', 'part', 'cause'], 'egress check');
      const app = readAppRef(own(c, 'app'), 'app');
      const person = this.personFor(app, acting, now.ms);
      const origin = own(c, 'origin');
      const path = own(c, 'path');
      if (typeof origin !== 'string' || !ORIGIN_RE.test(origin)) fail('invalid', 'origin must be a lowercase scheme://host[:port]');
      if (typeof path !== 'string') fail('invalid', 'path must be a string');
      const reads = readReads(own(c, 'reads'));
      const part = readPartPath(own(c, 'part'), 'part');
      const candidates = this.bucket(this.byOrigin, `${appKey(app)}\u0000${partKey(part)}\u0000${origin}`).filter((g) => forPerson(g, person) && this.current(g));
      const query = own(c, 'query');
      const input: Record<string, unknown> = { path };
      if (query !== undefined) input.query = query;
      return this.choose(candidates, now, {
        covers: (g) => g.kind === 'capability' || g.kind === 'authority',
        extra: (chain) => (reads.some((r) => chain.every((a) => coversName(a, r.scope, r.operation))) ? null : 'the permission for this address does not include an operation that reads'),
        input,
        env: own(c, 'env'),
        none: `no permission of this app lets it fetch content from ${origin}`,
      });
    });
  }

  /**
   * Authorizes running a code module, for exactly this app and part path,
   * and only as the text the grant was issued for: `digest` is the digest
   * of the text about to run, and a grant issued for other text does not
   * cover it (core section 6, rule 2). The grant must answer its request as
   * the instance declares it now.
   */
  authorizeCode(check: CodeCheck): AuthorizationResult {
    return this.guard(check, 'code', (now, c) => {
      onlyKeys(c, ['app', 'module', 'digest', 'part', 'cause'], 'code check');
      const app = readAppRef(own(c, 'app'), 'app');
      const module = own(c, 'module');
      if (!isName(module)) fail('invalid', 'module must be a name');
      const digest = own(c, 'digest');
      if (!isDigest(digest)) fail('invalid', 'the check needs the digest of the module text about to run');
      const part = readPartPath(own(c, 'part'), 'part');
      const candidates = this.bucket(this.byModule, `${appKey(app)}\u0000${partKey(part)}\u0000${module}`).filter((g) => this.current(g));
      return this.choose(candidates, now, {
        covers: (g) => g.kind === 'code' && g.code === module && g.digest === digest,
        extra: (chain) => (chain.every((a) => a.digest === digest) ? null : `the text of ${module} is not the text its permission was approved for; it must be approved again`),
        none: `no permission lets this app run ${module}`,
      });
    });
  }

  /**
   * Authorizes a principal to invoke an action. The principal must itself
   * hold a valid access grant covering the action; holding access is never
   * borrowed from a principal it acts on behalf of. When `onBehalfOf` is
   * set, the grant's chain must also pass through each principal in that
   * chain, nearest first, so an agent can only use access that the person
   * it acts for delegated to it.
   */
  authorizeAction(check: ActionCheck): AuthorizationResult {
    return this.authorizeAccess(check, 'action');
  }

  /** As `authorizeAction`, for reading a state entry as a resource. */
  authorizeResource(check: ResourceCheck): AuthorizationResult {
    return this.authorizeAccess(check, 'resource');
  }

  private authorizeAccess(check: ActionCheck | ResourceCheck, what: 'action' | 'resource'): AuthorizationResult {
    return this.guard(check, what, (now, c, acting) => {
      onlyKeys(c, ['app', 'principal', what, 'cause'], `${what} check`);
      const app = readAppRef(own(c, 'app'), 'app');
      if (acting === null) fail('invalid', 'the check needs the principal acting');
      const name = own(c, what);
      if (!isAccessName(name)) fail('invalid', `${what} must be a name, or part.name for what a part exports`);
      const field = what === 'action' ? 'actions' : 'resources';
      const candidates = acting.kind === 'app' ? [] : this.bucket(this.byHolder, `${appKey(app)}\u0000${refKey(acting)}`).filter((g) => listCovers(g[field], name));
      return this.choose(candidates, now, {
        covers: (g) => g.kind === 'access' && sameApp(g.app, app) && listCovers(g[field], name),
        extra: (chain) => claimFailure(chain, acting),
        none: `this principal has no access that lets it ${what === 'action' ? 'invoke' : 'read'} ${name}`,
      });
    });
  }

  /**
   * The union of what the principal's currently valid access grants to this
   * app instance cover: exactly the actions `authorizeAction` and the
   * resources `authorizeResource` would allow at this instant, with the same
   * validity, chain and `onBehalfOf` checks, and the roles those grants
   * carry. Rates are not consulted, so a grant that has used up its window
   * still counts here while a use is refused with `grant.rateLimited`;
   * nothing is consumed. Writes nothing to the audit log and never throws: a
   * malformed argument or a broken clock yields empty lists. Lists are
   * sorted by code point.
   */
  effectiveAccess(app: AppRef, principal: Principal): EffectiveAccess {
    try {
      return this.effectiveOf(readAppRef(app, 'app'), copyPrincipal(principal), this.clock().ms);
    } catch {
      return { actions: [], resources: [], roles: [] };
    }
  }

  private effectiveOf(app: AppRef, p: Principal, ms: number): EffectiveAccess {
    let actions: Set<string> | '*' = new Set();
    let resources: Set<string> | '*' = new Set();
    let roles: Set<string> | '*' = new Set();
    for (const chain of this.usableAccess(app, p, ms)) {
      let a: string[] | '*' = '*';
      let r: string[] | '*' = '*';
      let o: string[] | '*' = '*';
      for (const link of chain) {
        a = intersectList(a, link.actions);
        r = intersectList(r, link.resources);
        o = intersectList(o, link.roles);
      }
      if (a === '*') actions = '*';
      else if (actions !== '*') for (const x of a) actions.add(x);
      if (r === '*') resources = '*';
      else if (resources !== '*') for (const x of r) resources.add(x);
      if (o === '*') roles = '*';
      else if (roles !== '*') for (const x of o) roles.add(x);
    }
    const sorted = (s: Set<string> | '*'): string[] | '*' => (s === '*' ? '*' : [...s].sort(compareCodePoints));
    return { actions: sorted(actions), resources: sorted(resources), roles: sorted(roles) };
  }

  /**
   * `user.roles` for a principal (core section 6.4.3): the roles its own
   * valid access grants to the instance carry, limited to `declared`, the
   * role names the definition declares, in their order. A role reaches a
   * principal only through its own access: `onBehalfOf` lends nothing, and
   * an app principal holds none. Never throws: anything malformed gives no
   * roles.
   */
  roles(app: AppRef, principal: Principal, declared: readonly string[]): string[] {
    try {
      const names = readUniqueList(declared, isName, 'declared roles', { nonEmpty: false });
      const held = this.effectiveOf(readAppRef(app, 'app'), copyPrincipal(principal), this.clock().ms).roles;
      return held === '*' ? names : names.filter((n) => held.includes(n));
    } catch {
      return [];
    }
  }

  /**
   * Who `principal` is as a reader of one instance's audit log (core
   * section 15), for `AuditLog.readFor` and `whyFor`: the instance it reads,
   * whether it is the owner, a member (any other person) or an agent, and
   * `fullAccess`, the caller's own answer to whether the principal holds
   * full access (core section 6.1): its access says every action, as the
   * owner's does, as a member's does unless host policy narrowed it, and as
   * a delegation of all of such an access does; an access that lists
   * actions never is, whatever it lists. Only the caller knows which access
   * is a member's default, so the store takes the answer as given and
   * derives nothing from what the principal's grants list. `null` when the
   * principal holds no access to the instance, so it reads nothing, or
   * when `fullAccess` is not a boolean. Never throws.
   */
  auditReader(app: AppRef, principal: Principal, fullAccess: boolean): AuditReader | null {
    try {
      const appRef = readAppRef(app, 'app');
      const p = copyPrincipal(principal);
      if (typeof fullAccess !== 'boolean') return null;
      if (p.kind === 'app') return null;
      const ms = this.clock().ms;
      if (this.usableAccess(appRef, p, ms).length === 0) return null;
      const standing = p.kind === 'agent' ? 'agent' : this.isOwner(appRef, p) ? 'owner' : 'member';
      return { app: { ...appRef }, id: p.id, kind: p.kind, standing, fullAccess };
    } catch {
      return null;
    }
  }

  /**
   * Runs an authorization, turning any failure into a refusal and recording
   * refusals. The check's own data properties are copied once up front, and
   * its principal is copied once into plain data, so accessors are refused
   * and nothing is read twice.
   */
  private guard(check: unknown, what: string, run: (now: Now, c: Record<string, unknown>, acting: Principal | null) => AuthorizationResult): AuthorizationResult {
    let result: AuthorizationResult;
    let c: Record<string, unknown> = {};
    let acting: Principal | null = null;
    try {
      c = readOnce(check, `${what} check`);
      // A code check names no principal: a code grant is always for the instance.
      acting = what === 'code' ? null : readActing(c);
      const now = this.clock();
      result = run(now, c, acting);
    } catch (e) {
      result = { allowed: false, code: 'grant.denied', reason: e instanceof GrantError ? e.message : 'refused after an unexpected error' };
    }
    if (!result.allowed) {
      try {
        const data: Record<string, unknown> = { check: what };
        for (const key of ['capability', 'operation', 'contract', 'scope', 'origin', 'path', 'module', 'part', 'action', 'resource']) {
          const v = own(c, key);
          if (typeof v === 'string' || (Array.isArray(v) && v.every((x) => typeof x === 'string'))) data[key] = v;
        }
        // The message never names a grant; the record does.
        if (result.grantId !== undefined) data['grant'] = result.grantId;
        const app = own(c, 'app');
        const principal = acting ?? (isAppRef(app) ? appPrincipal(app) : undefined);
        this.refusal(app, principal, own(c, 'cause'), data, { code: result.code, message: result.reason });
      } catch {
        // A refusal stands even if it cannot be described or recorded.
      }
    }
    return result;
  }

  private choose(candidates: IssuedGrant[], now: Now, opts: ChooseOptions): AuthorizationResult {
    let best: Attempt | undefined;
    const note = (a: Attempt): void => {
      if (best === undefined || CODE_RANK[a.code] > CODE_RANK[best.code]) best = a;
    };
    for (const s of this.screened(candidates, now, opts, false)) {
      if (!('chain' in s)) {
        note(s);
        continue;
      }
      const { g, chain } = s;
      if (opts.unmetered === true) return { allowed: true, grant: g };
      const limited = chain.find((a) => a.rate !== undefined && this.windowOf(a, now.ms).inWindow(now.ms) >= a.rate.count);
      if (limited !== undefined) {
        note({ code: 'grant.rateLimited', reason: limited === g ? 'the permission for this use has reached its rate limit' : 'a permission the one for this use derives from has reached its rate limit', grant: g.id });
        continue;
      }
      for (const a of chain) if (a.rate !== undefined) this.windowOf(a, now.ms).add(now.iso, now.ms);
      return { allowed: true, grant: g };
    }
    const b = best as Attempt | undefined;
    if (b === undefined) return { allowed: false, code: 'grant.denied', reason: opts.none };
    return b.grant === undefined ? { allowed: false, code: b.code, reason: b.reason } : { allowed: false, code: b.code, reason: b.reason, grantId: b.grant };
  }

  /**
   * The candidates in the order they are tried, each with its chain when it
   * passes every check but the rates, or with why it fails. With `waiting`,
   * a grant not valid yet passes here, for the caller to judge when it
   * becomes valid.
   */
  private *screened(candidates: IssuedGrant[], now: Now, opts: ChooseOptions, waiting: boolean): Generator<{ g: IssuedGrant; chain: IssuedGrant[] } | Attempt> {
    /** Plain JSON copies of input and env, made once and only when a condition needs them; `null` when they are not JSON. */
    let data: { input: unknown; env: unknown } | null | undefined;
    for (const g of this.ordered(candidates)) {
      const chain = this.chainOf(g);
      if (chain === null) {
        yield { code: 'grant.denied', reason: 'the permission for this use has a broken chain', grant: g.id };
        continue;
      }
      let failed: Attempt | undefined;
      for (const a of chain) {
        const s = this.ownState(a, now.ms);
        if (s === 'notYetValid' && waiting) continue;
        if (s === 'expired') failed = failed ?? { code: 'grant.expired', reason: a === g ? 'the permission for this use has expired' : 'a permission the one for this use derives from has expired', grant: g.id };
        else if (s === 'revoked') failed = { code: 'grant.denied', reason: a === g ? 'the permission for this use was revoked' : 'a permission the one for this use derives from was revoked', grant: g.id };
        else if (s === 'notYetValid') failed = { code: 'grant.denied', reason: 'the permission for this use is not valid yet', grant: g.id };
        if (failed !== undefined && failed.code === 'grant.denied') break;
      }
      if (failed !== undefined) {
        yield failed;
        continue;
      }
      if (opts.extra !== undefined) {
        const why = opts.extra(chain);
        if (why !== null) {
          yield { code: 'grant.denied', reason: why, grant: g.id };
          continue;
        }
      }
      if (!chain.every((a) => opts.covers(a))) {
        yield { code: 'grant.denied', reason: 'the permission for this use derives from one that does not cover it', grant: g.id };
        continue;
      }
      const conditions = mergeWhere(...chain.map((a) => a.where));
      if (conditions.length > 0 && data === undefined) {
        try {
          data = { input: opts.input === undefined ? undefined : cloneJson(opts.input), env: opts.env === undefined ? undefined : cloneJson(opts.env) };
        } catch {
          data = null;
        }
      }
      if (data === null) {
        yield { code: 'grant.denied', reason: 'the input or environment is not plain data', grant: g.id };
        continue;
      }
      const w = conditions.length === 0 ? ({ ok: true } as const) : whereHolds(conditions, data?.input, data?.env);
      if (!w.ok) {
        yield { code: 'grant.denied', reason: w.reason, grant: g.id };
        continue;
      }
      yield { g, chain };
    }
  }

  /**
   * The rate window a grant's uses count in. For a capability or code
   * grant it is the window of its answer slot, which outlives the grant;
   * when the answer's rate differs from the one the window counts under, a
   * window of the new rate takes over the uses still counted.
   */
  private windowOf(g: IssuedGrant, ms: number): RateWindow {
    const rate = g.rate as Rate;
    if ((g.kind === 'capability' || g.kind === 'code') && g.app !== undefined) {
      const key = declineKey(g.app, g.part, g.request as string, g.person);
      let slot = this.slots.get(key);
      if (slot === undefined) {
        slot = { app: g.app, request: g.request as string, window: new RateWindow(rate.per, rate.count) };
        if (g.part !== undefined) slot.part = [...g.part];
        if (g.person !== undefined) slot.person = { ...g.person };
        this.slots.set(key, slot);
        GrantStore.add(this.slotsByInstance, appKey(g.app), key);
      } else if (slot.window.per !== rate.per || slot.window.count !== rate.count) {
        const w = new RateWindow(rate.per, rate.count);
        w.absorb(slot.window, ms);
        slot.window = w;
      }
      return slot.window;
    }
    let w = this.usage.get(g.id);
    if (w === undefined) {
      w = new RateWindow((g.rate as Rate).per, (g.rate as Rate).count);
      this.usage.set(g.id, w);
    }
    return w;
  }

  /**
   * The window `windowOf` would give for a grant with a rate, without
   * creating or changing one: when the answer's rate differs from the one
   * its slot counts under, a separate window of the new rate holding the
   * uses still counted. `undefined` when no use of it is counted.
   */
  private peekWindow(g: IssuedGrant, ms: number): RateWindow | undefined {
    const rate = g.rate as Rate;
    if ((g.kind === 'capability' || g.kind === 'code') && g.app !== undefined) {
      const slot = this.slots.get(declineKey(g.app, g.part, g.request as string, g.person));
      if (slot === undefined) return undefined;
      if (slot.window.per === rate.per && slot.window.count === rate.count) return slot.window;
      const w = new RateWindow(rate.per, rate.count);
      w.absorb(slot.window, ms);
      return w;
    }
    return this.usage.get(g.id);
  }

  // Inspection

  /** Grants matching the filter, in issue order. */
  list(filter: GrantFilter = {}): IssuedGrant[] {
    let ms: number | undefined;
    if (filter.valid !== undefined) {
      try {
        ms = this.clock().ms;
      } catch {
        return filter.valid ? [] : [...this.grants.values()];
      }
    }
    return [...this.grants.values()].filter((g) => {
      if (filter.kind !== undefined && g.kind !== filter.kind) return false;
      if (filter.app !== undefined) {
        if (g.app === undefined) return false;
        if (filter.app.id !== undefined && g.app.id !== filter.app.id) return false;
        if (filter.app.instance !== undefined && g.app.instance !== filter.app.instance) return false;
      }
      if (filter.holder !== undefined && g.holder.id !== filter.holder) return false;
      if (filter.issuer !== undefined && g.issuer.id !== filter.issuer) return false;
      if (filter.capability !== undefined && g.capability !== filter.capability) return false;
      if (filter.request !== undefined && g.request !== filter.request) return false;
      if (filter.part !== undefined && !samePath(g.part, filter.part)) return false;
      if (filter.person !== undefined && (g.person?.id ?? null) !== filter.person) return false;
      if (filter.parent !== undefined && (g.parent ?? null) !== filter.parent) return false;
      if (ms !== undefined && this.validityAt(g, ms).valid !== filter.valid) return false;
      return true;
    });
  }

  get(id: string): IssuedGrant | undefined {
    return this.grants.get(id);
  }

  /** The grant and its ancestors, root first. Empty for an unknown id. */
  chain(id: string): IssuedGrant[] {
    const g = this.grants.get(id);
    if (g === undefined) return [];
    return this.chainOf(g) ?? [g];
  }

  private descendantIds(id: string): string[] {
    const out: string[] = [];
    const queue = [id];
    const seen = new Set<string>([id]);
    while (queue.length > 0) {
      const cur = queue.shift() as string;
      for (const k of this.children.get(cur) ?? []) {
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(k);
        queue.push(k);
      }
    }
    return out;
  }

  /** Every grant derived from this one, directly or transitively, nearest generations first. */
  descendants(id: string): IssuedGrant[] {
    return this.descendantIds(id).map((k) => this.grants.get(k)).filter((g): g is IssuedGrant => g !== undefined);
  }

  /** Whether the grant is valid now, or why not. A purged grant is `unknown`. */
  validity(id: string): Validity {
    const g = this.grants.get(id);
    if (g === undefined) return { valid: false, reason: 'unknown' };
    let ms: number;
    try {
      ms = this.clock().ms;
    } catch {
      return { valid: false, reason: 'clock' };
    }
    return this.validityAt(g, ms);
  }

  /** A plain-language sentence describing a grant (by value or by id). */
  describe(grant: IssuedGrant | string, options: DescribeOptions = {}): string {
    const g = typeof grant === 'string' ? this.grants.get(grant) : grant;
    if (g === undefined) return 'Unknown permission';
    return describeGrant(g, options);
  }

  // Persistence

  /**
   * A JSON copy of every instance (with its declared requests and what its
   * members have spent of `maxActs`), every grant that is not dead, every
   * remembered decline and the rate windows. Dead grants are purged first.
   */
  snapshot(): GrantSnapshot {
    let ms: number | undefined;
    try {
      ms = this.clock().ms;
      this.purgeEverything(ms);
    } catch {
      ms = undefined;
    }
    const usage: Record<string, [string, number][]> = {};
    for (const [id, w] of this.usage) {
      if (!this.grants.has(id)) continue;
      const entries = w.dump(ms ?? -Infinity);
      if (entries.length > 0) Object.defineProperty(usage, id, { value: entries, enumerable: true, writable: true, configurable: true });
    }
    const declines = [...this.declines.values()].map((d) => {
      const out = cloneJson(d) as StoredDecline;
      delete out.record;
      return out as RememberedDecline;
    });
    const instances = [...this.instances.values()].map((inst) => {
      const out: SnapshotInstance = GrantStore.publicInstance(inst);
      if (inst.acts.size > 0) {
        const acts: NonNullable<SnapshotInstance['acts']> = [];
        for (const [key, count] of inst.acts) {
          const [kind, id] = key.split('\u0000') as [string, string];
          if (kind === 'authority') {
            if (this.grants.has(id)) acts.push({ authority: id, count });
          } else acts.push({ principal: { id, kind: kind as PrincipalRef['kind'] }, count });
        }
        if (acts.length > 0) out.acts = acts;
      }
      return out;
    });
    return {
      format: 'oad-grants',
      version: SNAPSHOT_VERSION,
      instances,
      grants: [...this.grants.values()].map((g) => cloneJson(g) as IssuedGrant),
      usage,
      slots: this.slotDump(ms),
      declines,
    };
  }

  private slotDump(ms: number | undefined): SnapshotSlot[] {
    const out: SnapshotSlot[] = [];
    for (const slot of this.slots.values()) {
      const uses = slot.window.dump(ms ?? -Infinity);
      if (uses.length === 0) continue;
      const entry: SnapshotSlot = { app: { ...slot.app }, request: slot.request, rate: { count: slot.window.count, per: slot.window.per }, uses };
      if (slot.part !== undefined) entry.part = [...slot.part];
      if (slot.person !== undefined) entry.person = { ...slot.person };
      out.push(entry);
    }
    return out;
  }

  /**
   * Replaces the store's contents with a snapshot after checking its
   * integrity, and leaves the store unchanged if any check fails (a
   * `GrantError` with reason `tampered`). Only snapshots of this version
   * (`oad-grants` version 2) are read; an earlier version is refused, not
   * converted. Checked: known shapes only; unique ids and instances; every
   * grant's instance installed; every parent present and earlier; no
   * cycles; a root access grant held and issued by the owner; a capability
   * or code grant answering a request its instance declares, with the
   * declared basis and kind, carrying a person exactly when the request is
   * personal, and answered by the owner, or by its person (directly or
   * through that person's authority); at most one such grant in force per
   * request and person; every derived grant issued by its parent's holder
   * to another holder, no wider than its parent, and at most 16 below its
   * root; a person given access only by the owner; usage only for
   * rate-limited grants and within bounds; remembered declines for
   * declared requests, one per request and person. Dead grants are then
   * purged. What these checks cannot detect is listed in the README.
   */
  restore(snapshot: unknown): void {
    const r: GrantErrorReason = 'tampered';
    if (!isPlainObject(snapshot)) fail(r, 'a grant snapshot must be an object');
    if (own(snapshot, 'format') !== 'oad-grants') fail(r, 'not an oad-grants snapshot');
    const version = own(snapshot, 'version');
    if (version !== SNAPSHOT_VERSION) {
      fail(r, version === 1
        ? 'this is an oad-grants version 1 snapshot, written for OAD 0.1; this store reads version 2 only, and grants must be asked for again'
        : 'this store reads oad-grants version 2 snapshots only');
    }
    onlyKeys(snapshot, ['format', 'version', 'instances', 'grants', 'usage', 'slots', 'declines'], 'grant snapshot', r);

    const rawInstances = own(snapshot, 'instances');
    if (!Array.isArray(rawInstances)) fail(r, 'instances must be an array');
    const authoritiesNamed: string[] = [];
    const instances = new Map<string, InstanceState>();
    rawInstances.forEach((item, i) => {
      const at = `instance ${i + 1}`;
      if (!isPlainObject(item)) fail(r, `${at} must be an object`);
      onlyKeys(item, ['app', 'owner', 'installedAt', 'requests', 'acts'], at, r);
      const inst: InstanceState = {
        app: readAppRef(own(item, 'app'), `${at}: app`, r),
        owner: readPersonRef(own(item, 'owner'), `${at}: owner`, r),
        installedAt: readStoredDateTime(own(item, 'installedAt'), `${at}: installedAt`),
        requests: undefined,
        acts: new Map(),
      };
      const reqs = own(item, 'requests');
      if (reqs !== undefined) {
        if (!Array.isArray(reqs)) fail(r, `${at}: requests must be an array`);
        inst.requests = new Map();
        reqs.forEach((d, j) => {
          const decl = readDeclared(d, `${at}: request ${j + 1}`, r);
          const key = localKey(decl.part, decl.request);
          if ((inst.requests as Map<string, DeclaredRequest>).has(key)) fail(r, `${at} declares one request twice`);
          (inst.requests as Map<string, DeclaredRequest>).set(key, deepFreeze(decl));
        });
      }
      const acts = own(item, 'acts');
      if (acts !== undefined) {
        if (!Array.isArray(acts)) fail(r, `${at}: acts must be an array`);
        for (const a of acts) {
          if (!isPlainObject(a)) fail(r, `${at}: acts must hold objects`);
          onlyKeys(a, ['principal', 'authority', 'count'], `${at}: acts`, r);
          const count = own(a, 'count');
          if (!Number.isSafeInteger(count) || (count as number) < 1) fail(r, `${at}: acts count must be a positive integer`);
          const authority = own(a, 'authority');
          let key: string;
          if (authority !== undefined) {
            if (own(a, 'principal') !== undefined || !isId(authority)) fail(r, `${at}: acts names a principal or an authority grant`);
            key = `authority\u0000${authority}`;
            authoritiesNamed.push(authority);
          } else {
            key = refKey(readStrictPrincipalRef(own(a, 'principal'), `${at}: acts principal`, r));
          }
          if (inst.acts.has(key)) fail(r, `${at}: acts names one principal or authority twice`);
          inst.acts.set(key, count as number);
        }
      }
      if (instances.has(appKey(inst.app))) fail(r, `${at} repeats an instance`);
      instances.set(appKey(inst.app), inst);
    });
    const instanceAt = (app: AppRef | undefined, at: string): InstanceState => {
      const inst = app === undefined ? undefined : instances.get(appKey(app));
      if (inst === undefined) fail(r, `${at} belongs to an instance the snapshot does not install`);
      return inst;
    };

    const rawGrants = own(snapshot, 'grants');
    if (!Array.isArray(rawGrants)) fail(r, 'grants must be an array');
    const grants = new Map<string, IssuedGrant>();
    const depthOf = new Map<string, number>();
    const answers = new Set<string>();
    const rootOf = (g: IssuedGrant): IssuedGrant => {
      let cur = g;
      while (cur.parent !== undefined) cur = grants.get(cur.parent) as IssuedGrant;
      return cur;
    };
    rawGrants.forEach((item, i) => {
      const at = `grant ${i + 1}`;
      const g = readGrant(item, at);
      if (grants.has(g.id)) fail(r, `${at} repeats the id of an earlier grant`);
      const inst = g.kind === 'authority' ? undefined : instanceAt(g.app, at);
      const owner = inst?.owner;
      if (g.kind === 'capability' || g.kind === 'code') {
        const decl = inst?.requests?.get(localKey(g.part, g.request as string));
        if (staleness(g, decl) !== null) fail(r, `${at} does not answer a request its instance declares, as declared`);
        if (g.revokedAt === undefined) {
          const key = declineKey(g.app as AppRef, g.part, g.request as string, g.person);
          if (answers.has(key)) fail(r, `${at} is a second answer in force for one request`);
          answers.add(key);
        }
      }
      if (g.parent === undefined) {
        depthOf.set(g.id, 0);
        if (g.issuer.kind !== 'person') fail(r, `${at} is a root grant not issued by a person`);
        if (g.kind === 'access' && !(sameRef(g.holder, g.issuer) && sameRef(g.issuer, owner as PrincipalRef))) fail(r, `${at} is a root access grant not held and issued by the owner`);
        if (g.kind === 'capability' || g.kind === 'code') {
          const answerer = g.person ?? (owner as PrincipalRef);
          if (!sameRef(g.issuer, answerer)) fail(r, `${at} was not answered by the person entitled to answer it`);
        }
      } else {
        const p = grants.get(g.parent);
        if (p === undefined) fail(r, `${at} names a parent that is not earlier in the snapshot`);
        checkDerivation(p, g, r);
        const depth = (depthOf.get(p.id) ?? 0) + 1;
        requireDepth(depth + 1, r);
        depthOf.set(g.id, depth);
        if (p.kind === 'authority' && g.kind === 'capability') {
          const answerer = g.person ?? (owner as PrincipalRef);
          if (!sameRef(rootOf(p).issuer, answerer)) fail(r, `${at} was answered under authority from someone not entitled to answer it`);
        }
        if (g.kind === 'access' && g.holder.kind === 'person' && !sameRef(g.issuer, owner as PrincipalRef)) fail(r, `${at} gives a person access, which only the owner does`);
      }
      grants.set(g.id, deepFreeze(g));
    });

    const rawUsage = own(snapshot, 'usage');
    if (!isPlainObject(rawUsage)) fail(r, 'usage must be an object');
    const usage = new Map<string, RateWindow>();
    for (const id of Object.keys(rawUsage)) {
      const g = grants.get(id);
      if (g === undefined || g.rate === undefined || g.kind === 'capability' || g.kind === 'code') fail(r, 'usage names something that is not a rate-limited access or authority grant');
      const list = own(rawUsage, id);
      if (!Array.isArray(list)) fail(r, 'usage entries must be arrays');
      if (list.length > MAX_ENTRIES) fail(r, 'usage holds more entries than a window keeps');
      const w = new RateWindow(g.rate.per, g.rate.count);
      for (const entry of list) {
        if (!Array.isArray(entry) || entry.length !== 2) fail(r, 'a usage entry is [datetime, uses]');
        const iso = readStoredDateTime(entry[0], 'usage time');
        const n = entry[1];
        if (!Number.isSafeInteger(n) || (n as number) < 1) fail(r, 'a usage entry counts a positive whole number of uses');
        if (g.rate.count <= MAX_ENTRIES && n !== 1) fail(r, 'a usage entry of an exact window counts one use');
        w.add(iso, -Infinity, n as number);
      }
      usage.set(id, w);
    }

    for (const id of authoritiesNamed) {
      if (grants.get(id)?.kind !== 'authority') fail(r, 'acts name an authority grant the snapshot does not hold');
    }

    const rawSlots = own(snapshot, 'slots');
    if (!Array.isArray(rawSlots)) fail(r, 'slots must be an array');
    const slots = new Map<string, Slot>();
    rawSlots.forEach((item, i) => {
      const at = `slot ${i + 1}`;
      if (!isPlainObject(item)) fail(r, `${at} must be an object`);
      onlyKeys(item, ['app', 'request', 'part', 'person', 'rate', 'uses'], at, r);
      const app = readAppRef(own(item, 'app'), `${at}: app`, r);
      const request = own(item, 'request');
      if (!isName(request)) fail(r, `${at}: request must be a name`);
      const part = own(item, 'part');
      const path = part === undefined ? undefined : readPartPath(part, `${at}: part`, r);
      if (part !== undefined && path === undefined) fail(r, `${at}: part must not be empty`);
      const person = own(item, 'person') === undefined ? undefined : readPersonRef(own(item, 'person'), `${at}: person`, r);
      const inst = instanceAt(app, at);
      const decl = inst.requests?.get(localKey(path, request));
      if (decl === undefined || decl.personal !== (person !== undefined)) fail(r, `${at} counts uses for a request its instance does not declare, as declared`);
      const rate = readRate(own(item, 'rate'), `${at}: rate`, r);
      const uses = own(item, 'uses');
      if (!Array.isArray(uses) || uses.length === 0) fail(r, `${at}: uses must be a non-empty array`);
      if (uses.length > MAX_ENTRIES) fail(r, `${at}: uses hold more entries than a window keeps`);
      const window = new RateWindow(rate.per, rate.count);
      for (const entry of uses) {
        if (!Array.isArray(entry) || entry.length !== 2) fail(r, `${at}: a use entry is [datetime, uses]`);
        const iso = readStoredDateTime(entry[0], `${at}: use time`);
        const n = entry[1];
        if (!Number.isSafeInteger(n) || (n as number) < 1) fail(r, `${at}: a use entry counts a positive whole number of uses`);
        if (rate.count <= MAX_ENTRIES && n !== 1) fail(r, `${at}: a use entry of an exact window counts one use`);
        window.add(iso, -Infinity, n as number);
      }
      const key = declineKey(app, path, request, person);
      if (slots.has(key)) fail(r, `${at} repeats a slot`);
      const slot: Slot = { app, request, window };
      if (path !== undefined) slot.part = path;
      if (person !== undefined) slot.person = person;
      slots.set(key, slot);
    });

    const rawDeclines = own(snapshot, 'declines');
    if (!Array.isArray(rawDeclines)) fail(r, 'declines must be an array');
    const declines = new Map<string, StoredDecline>();
    rawDeclines.forEach((item, i) => {
      const at = `decline ${i + 1}`;
      if (!isPlainObject(item)) fail(r, `${at} must be an object`);
      onlyKeys(item, ['app', 'request', 'part', 'basis', 'person', 'by', 'at'], at, r);
      const d: StoredDecline = {
        app: readAppRef(own(item, 'app'), `${at}: app`, r),
        request: own(item, 'request') as string,
        basis: own(item, 'basis') as string,
        by: readStrictPrincipalRef(own(item, 'by'), `${at}: by`, r),
        at: readStoredDateTime(own(item, 'at'), `${at}: at`),
      };
      if (!isName(d.request)) fail(r, `${at}: request must be a name`);
      if (!isBasis(d.basis)) fail(r, `${at}: basis is malformed`);
      const part = own(item, 'part');
      if (part !== undefined) {
        const p = readPartPath(part, `${at}: part`, r);
        if (p === undefined) fail(r, `${at}: part must not be empty`);
        d.part = p;
      }
      const person = own(item, 'person');
      if (person !== undefined) d.person = readPersonRef(person, `${at}: person`, r);
      const inst = instanceAt(d.app, at);
      const decl = inst.requests?.get(localKey(d.part, d.request));
      if (decl === undefined || !accepts(decl, d.basis) || decl.personal !== (d.person !== undefined)) fail(r, `${at} does not decline a request its instance declares, as declared`);
      if (d.by.kind === 'app') fail(r, `${at} was declined by an app principal`);
      const key = declineKey(d.app, d.part, d.request, d.person);
      if (declines.has(key)) fail(r, `${at} repeats a decline`);
      declines.set(key, deepFreeze(d));
    });

    this.instances = instances;
    this.grants = new Map();
    this.children = new Map();
    this.usage = new Map();
    this.declines = declines;
    this.byInstance = new Map();
    this.byAuthorityRoot = new Map();
    this.byHolder = new Map();
    this.byCapability = new Map();
    this.byModule = new Map();
    this.byOrigin = new Map();
    this.byRequest = new Map();
    this.declinesByInstance = new Map();
    this.subtreeOf = new Map();
    this.subtreeCount = new Map();
    for (const g of grants.values()) this.commit(g);
    for (const [id, w] of usage) this.usage.set(id, w);
    this.slots = slots;
    this.slotsByInstance = new Map();
    for (const [key, slot] of slots) GrantStore.add(this.slotsByInstance, appKey(slot.app), key);
    for (const [key, d] of declines) GrantStore.add(this.declinesByInstance, appKey(d.app), key);
    try {
      this.purgeEverything(this.clock().ms);
    } catch {
      // Without a clock, dead grants are purged at the next change.
    }
  }
}

/** Carries an error that must be rethrown without recording a refusal: the work it reports on has taken effect. */
class DeferredError extends Error {
  readonly error: unknown;
  constructor(error: unknown) {
    super('deferred');
    this.error = error;
  }
}

/** The plain-language refusal when no grant covers a use at all. */
function noPermission(what: string, person: PrincipalRef | null): string {
  return person === null
    ? `no permission for this app instance covers ${what}, and work done for no person cannot use a personal permission`
    : `no permission for this app instance, or of the person this is done for, covers ${what}`;
}

/** What the audit record of an answer says about the request answered. */
function answerData(c: ReadContext, g?: IssuedGrant): Record<string, unknown> {
  const out: Record<string, unknown> = { check: 'issue', request: c.requestName, part: c.part ?? [], personal: c.declared.personal };
  if (c.req.capability !== undefined) out['capability'] = c.req.capability;
  else out['module'] = c.req.code;
  if (g?.person !== undefined) out['person'] = g.person;
  return out;
}

/** The required `contract` of an operation or event check. */
function readCheckContract(v: unknown): string {
  if (typeof v !== 'string' || !QUALIFIED_CONTRACT_RE.test(v)) fail('invalid', 'the check needs the contract as catalogId:contractName');
  return v;
}

/** The required, non-empty `reads` of an egress check. */
function readReads(v: unknown): ReadOperation[] {
  if (!Array.isArray(v) || v.length === 0) fail('invalid', 'an egress check needs the read operations of the contract');
  if (v.length > 256) fail('invalid', 'an egress check names too many read operations');
  const out: ReadOperation[] = [];
  for (let i = 0; i < v.length; i++) {
    const item: unknown = Object.prototype.hasOwnProperty.call(v, i) ? v[i] : undefined;
    if (!isPlainObject(item)) fail('invalid', 'each read operation must be an object');
    onlyKeys(item, ['operation', 'scope'], 'read operation');
    const operation = own(item, 'operation');
    const scope = own(item, 'scope');
    if (!isName(operation) || !isScope(scope)) fail('invalid', 'each read operation needs a name and a scope');
    out.push({ operation, scope });
  }
  return out;
}

/** The `cause` option, read without throwing; used only to describe a refusal. */
function causeOf(options: unknown): unknown {
  return isPlainObject(options) ? own(options, 'cause') : undefined;
}

function readCause(options: unknown): string | undefined {
  if (options === undefined) return undefined;
  if (!isPlainObject(options)) fail('invalid', 'options must be an object');
  onlyKeys(options, ['cause'], 'options');
  const cause = own(options, 'cause');
  if (cause !== undefined && !isId(cause)) fail('invalid', 'cause must be an id');
  return cause as string | undefined;
}
