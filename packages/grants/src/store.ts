/**
 * The grant store: issues, delegates and revokes grants, and is the single
 * chokepoint every outside effect is checked against.
 *
 * Every decision path default-denies. Authorization never throws: a
 * malformed argument, an expression error, a broken clock or any other
 * surprise is a refusal.
 */

import type { AuditInput, AuditPrincipal, AuditSink } from './audit.ts';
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
  Validity,
} from './model.ts';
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
  isId,
  isName,
  isPlainObject,
  isScope,
  onlyKeys,
  own,
  principalRefOf,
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
import { checkWhere, whereHolds } from './where.ts';

export interface GrantStoreOptions {
  /** Returns the current UTC datetime. Called once per operation. */
  now(): string;
  /** Returns a new grant id. Ids that are malformed or already used are refused. */
  newId(): string;
  /** Receives a record for every issue, delegation, denial and revocation. */
  audit?: AuditSink;
}

/** Context of `issue`: which app and request, and who approves. */
export interface IssueContext {
  app: AppRef;
  /** Name of the request in the definition's `grants`. */
  request: string;
  /** Part path when the request came from an included definition. */
  part?: string[];
  /** `catalogId:contractName` of the bound capability. Required for capability requests. */
  contract?: string;
  /** The capability's configured origin, when its contract has the egress trait. */
  origin?: string;
  /**
   * An opaque string the host uses to recognise the request as it was put
   * to the approver, so it can tell later whether the request has changed.
   * 1 to 128 characters of letters, digits and `:_=+/.-`. Never interpreted.
   */
  basis?: string;
  /** The approving principal. */
  issuer: Principal;
  /** Id of an authority grant the issuer holds. Required when the issuer is an agent. */
  authority?: string;
  /** Audit record that led to this. */
  cause?: string;
  /**
   * `false` when the decision is a decline because nobody answered the
   * request (no approver, a failed approver, or no decision for it). The
   * denial record then says so. Default `true`.
   */
  answered?: boolean;
}

export interface AccessSpec {
  actions: string[] | '*';
  resources: string[] | '*';
  expiresAt?: string;
}

export interface AuthoritySpec {
  contract: string;
  scopes: string[];
  where?: string | string[];
  rate?: Rate;
  expiresAt?: string;
}

/** How a delegated grant narrows its parent. Every field is optional. */
export interface DelegationNarrowing {
  scopes?: string[];
  actions?: string[] | '*';
  resources?: string[] | '*';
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
  /** The capability alias, in the namespace of the part that calls it. */
  capability: string;
  scope: string;
  input?: unknown;
  env?: unknown;
  part?: string[];
  /** When given, only grants for exactly this `catalogId:contractName` are candidates. */
  contract?: string;
  cause?: string;
}

export interface EventCheck {
  app: AppRef;
  /** The capability alias, in the namespace of the part that receives the event. */
  capability: string;
  /** The scope the contract declares for the event. */
  scope: string;
  /** The event payload. Grant conditions see it as `input`. */
  payload?: unknown;
  env?: unknown;
  part?: string[];
  /** When given, only grants for exactly this `catalogId:contractName` are candidates. */
  contract?: string;
}

export interface EgressCheck {
  app: AppRef;
  origin: string;
  path: string;
  query?: unknown;
  env?: unknown;
  /** The scope the egress capability's contract uses for reads, such as `http.read`. */
  scope: string;
  part?: string[];
  cause?: string;
}

export interface CodeCheck {
  app: AppRef;
  module: string;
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
  /** Exact part path; `[]` matches grants of the root definition. */
  part?: string[];
  /** Parent id, or `null` for root grants. */
  parent?: string | null;
  /** Only grants that are (or are not) currently valid. */
  valid?: boolean;
}

/**
 * What a principal may currently use of one app instance: the actions it may
 * invoke and the state entries it may read, or `'*'` for all of them.
 */
export interface EffectiveAccess {
  actions: '*' | string[];
  resources: '*' | string[];
}

export interface GrantSnapshot {
  format: 'oad-grants';
  version: 1;
  grants: IssuedGrant[];
  /** Grant id to the datetimes of recorded uses still held for its rate window. */
  usage: Record<string, string[]>;
}

interface Use {
  at: string;
  /** When the use leaves the window, in ms; `Infinity` when that instant is out of range. */
  until: number;
}

interface Now {
  iso: string;
  ms: number;
}

const MAX_BEHALF_DEPTH = 16;

const KIND_KEYS: Record<GrantKind, readonly string[]> = {
  capability: ['app', 'request', 'part', 'basis', 'capability', 'contract', 'origin', 'scopes'],
  code: ['app', 'request', 'part', 'basis', 'code'],
  access: ['app', 'actions', 'resources'],
  authority: ['contract', 'scopes'],
};
const COMMON_KEYS = ['id', 'kind', 'where', 'rate', 'holder', 'issuer', 'parent', 'issuedAt', 'expiresAt', 'revokedAt'];

const NARROWING_KEYS: Record<GrantKind, readonly string[]> = {
  capability: ['scopes', 'where', 'rate', 'expiresAt', 'duration'],
  code: ['rate', 'expiresAt', 'duration'],
  access: ['actions', 'resources', 'rate', 'expiresAt', 'duration'],
  authority: ['scopes', 'where', 'rate', 'expiresAt', 'duration'],
};

function appPrincipal(app: AppRef): PrincipalRef {
  return { id: app.instance, kind: 'app' };
}

function readActionList(v: unknown, what: string, reason: GrantErrorReason): string[] | '*' {
  if (v === '*') return '*';
  return readUniqueList(v, isName, what, { nonEmpty: false }, reason);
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

function readWhereList(v: unknown, what: string, reason: GrantErrorReason): string[] {
  if (v === undefined) return [];
  const items = typeof v === 'string' ? [v] : v;
  if (!Array.isArray(items)) fail(reason, `${what} must be an expression or a list of expressions`);
  const out: string[] = [];
  for (const item of items) {
    const w = checkWhere(item, what, reason);
    if (!out.includes(w)) out.push(w);
  }
  return out;
}

function mergeWhere(...lists: readonly (readonly string[])[]): string[] {
  const out: string[] = [];
  for (const l of lists) for (const w of l) if (!out.includes(w)) out.push(w);
  return out;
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

/** Reads a stored grant strictly, as found in a snapshot. Throws `tampered`. */
function readGrant(v: unknown): IssuedGrant {
  const r: GrantErrorReason = 'tampered';
  if (!isPlainObject(v)) fail(r, 'a grant must be an object');
  const kind = own(v, 'kind') as GrantKind;
  if (!Object.prototype.hasOwnProperty.call(KIND_KEYS, kind) || typeof kind !== 'string') fail(r, 'a grant has an unknown kind');
  onlyKeys(v, [...COMMON_KEYS, ...KIND_KEYS[kind]], `grant ${JSON.stringify(own(v, 'id'))}`, r);
  const id = own(v, 'id');
  if (!isId(id)) fail(r, 'a grant needs an id');
  const g: IssuedGrant = {
    id,
    kind,
    where: readWhereList(own(v, 'where') ?? [], `grant ${id} where`, r),
    holder: readStrictPrincipalRef(own(v, 'holder'), 'holder', r),
    issuer: readStrictPrincipalRef(own(v, 'issuer'), 'issuer', r),
    issuedAt: readStoredDateTime(own(v, 'issuedAt'), 'issuedAt'),
  };
  if (!Array.isArray(own(v, 'where'))) fail(r, `grant ${id} where must be an array`);
  if ((own(v, 'where') as unknown[]).length !== g.where.length) fail(r, `grant ${id} repeats a condition`);
  const rate = own(v, 'rate');
  if (rate !== undefined) g.rate = readRate(rate, 'rate', r);
  const parent = own(v, 'parent');
  if (parent !== undefined) {
    if (!isId(parent)) fail(r, 'parent must be an id');
    g.parent = parent;
  }
  const expiresAt = own(v, 'expiresAt');
  if (expiresAt !== undefined) g.expiresAt = readStoredDateTime(expiresAt, 'expiresAt');
  const revokedAt = own(v, 'revokedAt');
  if (revokedAt !== undefined) g.revokedAt = readStoredDateTime(revokedAt, 'revokedAt');
  if (g.expiresAt !== undefined && toMs(g.expiresAt) <= toMs(g.issuedAt)) fail(r, `grant ${id} expires before it is issued`);
  if (kind !== 'authority') g.app = readAppRef(own(v, 'app'), 'app', r);
  if (kind === 'capability' || kind === 'code') {
    const request = own(v, 'request');
    if (!isName(request)) fail(r, 'request must be a name');
    g.request = request;
    const part = own(v, 'part');
    if (part !== undefined) {
      const p = readPartPath(part, 'part', r);
      if (p === undefined) fail(r, 'part must not be empty');
      g.part = p;
    }
    const basis = own(v, 'basis');
    if (basis !== undefined) {
      if (!isBasis(basis)) fail(r, 'basis must be 1 to 128 characters of letters, digits and :_=+/.-');
      g.basis = basis;
    }
    if (!sameRef(g.holder, appPrincipal(g.app as AppRef))) fail(r, `grant ${id} must be held by its app instance`);
    if (g.where.length > 0 && kind === 'code') fail(r, 'a code grant has no conditions');
  }
  if (kind === 'capability') {
    const capability = own(v, 'capability');
    if (!isName(capability)) fail(r, 'capability must be a name');
    g.capability = capability;
  }
  if (kind === 'capability' || kind === 'authority') {
    const contract = own(v, 'contract');
    if (typeof contract !== 'string' || !QUALIFIED_CONTRACT_RE.test(contract)) fail(r, 'contract must be catalogId:contractName');
    g.contract = contract;
    g.scopes = readUniqueList(own(v, 'scopes'), isScope, 'scopes', { nonEmpty: true }, r);
  }
  if (kind === 'capability') {
    const origin = own(v, 'origin');
    if (origin !== undefined) {
      if (typeof origin !== 'string' || !ORIGIN_RE.test(origin)) fail(r, 'origin must be scheme://host[:port]');
      g.origin = origin;
    }
  }
  if (kind === 'code') {
    const code = own(v, 'code');
    if (!isName(code)) fail(r, 'code must be a name');
    g.code = code;
  }
  if (kind === 'access') {
    g.actions = readActionList(own(v, 'actions'), 'actions', r);
    g.resources = readActionList(own(v, 'resources'), 'resources', r);
    if (g.where.length > 0) fail(r, 'an access grant has no conditions');
  }
  return inFieldOrder(g);
}

const FIELD_ORDER: readonly (keyof IssuedGrant)[] = [
  'id', 'kind', 'app', 'request', 'part', 'basis', 'capability', 'contract', 'origin', 'scopes', 'code', 'actions', 'resources',
  'where', 'rate', 'holder', 'issuer', 'parent', 'issuedAt', 'expiresAt', 'revokedAt',
];

/** The same grant with its members in the documented order, for readable inspection. */
function inFieldOrder(g: IssuedGrant): IssuedGrant {
  const out: Record<string, unknown> = {};
  for (const key of FIELD_ORDER) if (g[key] !== undefined) out[key] = g[key];
  return out as unknown as IssuedGrant;
}

/**
 * Checks that `child` is a valid derivation of `parent`: same kind (or a
 * capability grant approved under an authority grant), issued by the
 * parent's holder, and no wider in any dimension.
 */
function checkDerivation(parent: IssuedGrant, child: IssuedGrant, reason: GrantErrorReason): void {
  const viaAuthority = parent.kind === 'authority' && child.kind === 'capability';
  if (parent.kind !== child.kind && !viaAuthority) fail(reason, `a ${child.kind} grant cannot derive from a ${parent.kind} grant`);
  if (!sameRef(child.issuer, parent.holder)) fail(reason, `grant ${child.id} was not issued by the holder of its parent`);
  if (toMs(child.issuedAt) < toMs(parent.issuedAt)) fail(reason, `grant ${child.id} is issued before its parent`);
  if (parent.expiresAt !== undefined) {
    if (child.expiresAt === undefined || toMs(child.expiresAt) > toMs(parent.expiresAt)) fail(reason, `grant ${child.id} would outlive its parent`);
  }
  for (const w of parent.where) if (!child.where.includes(w)) fail(reason, `grant ${child.id} drops a condition of its parent`);
  if (!viaAuthority && parent.rate !== undefined) {
    if (child.rate === undefined || !rateNoLooser(child.rate, parent.rate)) fail(reason, `grant ${child.id} has a looser rate than its parent`);
  }
  if (child.kind === 'capability' || child.kind === 'authority') {
    if (child.contract !== parent.contract) fail(reason, `grant ${child.id} changes the contract`);
    if (!scopesSubset(child.scopes, parent.scopes)) fail(reason, `grant ${child.id} has scopes its parent lacks`);
  }
  if (viaAuthority) return;
  if (!sameApp(child.app, parent.app)) fail(reason, `grant ${child.id} changes the app`);
  if (child.request !== parent.request) fail(reason, `grant ${child.id} changes the request`);
  if (child.basis !== parent.basis) fail(reason, `grant ${child.id} changes the basis`);
  if (!samePath(child.part, parent.part) || (child.part === undefined) !== (parent.part === undefined)) fail(reason, `grant ${child.id} changes the part`);
  if (child.capability !== parent.capability) fail(reason, `grant ${child.id} changes the capability`);
  if (child.origin !== parent.origin) fail(reason, `grant ${child.id} changes the origin`);
  if (child.code !== parent.code) fail(reason, `grant ${child.id} changes the code module`);
  if (!listSubset(child.actions, parent.actions)) fail(reason, `grant ${child.id} has actions its parent lacks`);
  if (!listSubset(child.resources, parent.resources)) fail(reason, `grant ${child.id} has resources its parent lacks`);
}

/** The chain of principals an acting principal works on behalf of, nearest first, or `null` when malformed. */
function behalfChain(p: Principal): PrincipalRef[] | null {
  const out: PrincipalRef[] = [];
  const seen = new Set<unknown>([p]);
  let cur: unknown = own(p as unknown as Record<string, unknown>, 'onBehalfOf');
  while (cur !== null && cur !== undefined) {
    if (out.length >= MAX_BEHALF_DEPTH || seen.has(cur)) return null;
    seen.add(cur);
    const ref = principalRefOf(cur);
    if (ref === undefined) return null;
    out.push(ref);
    cur = own(cur as object, 'onBehalfOf');
  }
  return out;
}

/**
 * Why an access grant's chain does not pass through every principal of the
 * `onBehalfOf` chain, nearest first, or `null` when it does. `chain` is the
 * grant and its ancestors, root first.
 */
function behalfFailure(chain: readonly IssuedGrant[], behalf: readonly PrincipalRef[]): string | null {
  const ancestors = chain.slice(0, -1).reverse();
  let from = 0;
  for (const b of behalf) {
    let found = -1;
    for (let j = from; j < ancestors.length; j++) {
      if (sameRef((ancestors[j] as IssuedGrant).holder, b)) {
        found = j;
        break;
      }
    }
    if (found < 0) return `the access was not delegated by ${b.kind} ${b.id}, on whose behalf the principal acts`;
    from = found + 1;
  }
  return null;
}

/** The members of an access list that a narrower list keeps. */
function intersectList(a: readonly string[] | '*', b: readonly string[] | '*' | undefined): string[] | '*' {
  if (b === undefined) return [];
  if (a === '*') return b === '*' ? '*' : [...b];
  if (b === '*') return [...a];
  return a.filter((x) => b.includes(x));
}

function toAuditPrincipal(p: unknown, depth = 0): AuditPrincipal | undefined {
  if (depth >= MAX_BEHALF_DEPTH) return undefined;
  const ref = principalRefOf(p);
  if (ref === undefined) return undefined;
  const out: AuditPrincipal = { id: ref.id, kind: ref.kind };
  const behalf = toAuditPrincipal(own(p as object, 'onBehalfOf'), depth + 1);
  if (behalf !== undefined) out.onBehalfOf = behalf;
  return out;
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

const CODE_RANK: Record<DenialCode, number> = { 'grant.denied': 0, 'grant.expired': 1, 'grant.rateLimited': 2 };

export class GrantStore {
  private readonly nowFn: () => string;
  private readonly newIdFn: () => string;
  private readonly sink: AuditSink | undefined;
  private grants = new Map<string, IssuedGrant>();
  private children = new Map<string, string[]>();
  private usage = new Map<string, Use[]>();

  constructor(options: GrantStoreOptions) {
    if (!isPlainObject(options) || typeof options.now !== 'function' || typeof options.newId !== 'function') {
      throw new TypeError('GrantStore needs now() and newId()');
    }
    this.nowFn = options.now;
    this.newIdFn = options.newId;
    this.sink = options.audit;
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
    if (this.grants.has(id)) fail('collision', `the id generator returned ${JSON.stringify(id)}, which is already in use`);
    return id;
  }

  /** Writes a record; errors propagate. */
  private record(input: AuditInput): void {
    if (this.sink !== undefined) this.sink.append(input);
  }

  /** Writes a record and ignores failures: used where the outcome is already a refusal. */
  private recordQuietly(input: AuditInput): void {
    try {
      this.record(input);
    } catch {
      // A refusal stands even if it cannot be recorded.
    }
  }

  private refusal(app: unknown, principal: unknown, cause: unknown, data: Record<string, unknown>, e: unknown): void {
    try {
      const error =
        e instanceof GrantError
          ? { code: e.code, message: e.message }
          : isPlainObject(e) && typeof own(e, 'code') === 'string' && typeof own(e, 'message') === 'string'
            ? { code: own(e, 'code') as string, message: own(e, 'message') as string }
            : { code: 'grant.denied', message: e instanceof Error ? e.message : String(e) };
      const input: AuditInput = {
        app: isAppRef(app) ? { id: app.id, instance: app.instance } : null,
        kind: 'grant.deny',
        data,
        outcome: 'error',
        error,
      };
      const p = toAuditPrincipal(principal);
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

  /** Whether `holder` holds a valid access grant to every action and resource of `app`. */
  private holdsFullAccess(holder: PrincipalRef, app: AppRef, ms: number): boolean {
    for (const g of this.grants.values()) {
      if (g.kind !== 'access' || !sameApp(g.app, app) || !sameRef(g.holder, holder)) continue;
      if (g.actions !== '*' || g.resources !== '*') continue;
      if (this.validityAt(g, ms).valid) return true;
    }
    return false;
  }

  private commit(g: IssuedGrant): void {
    this.grants.set(g.id, g);
    if (g.parent !== undefined) {
      const kids = this.children.get(g.parent) ?? [];
      kids.push(g.id);
      this.children.set(g.parent, kids);
    }
  }

  // Issuing

  /**
   * Issues a capability or code grant for an app from a definition's
   * request and an approver's decision. `decision` is `false` to decline
   * (returns `null`) or an object that may narrow the request. The result
   * never exceeds the request.
   *
   * A person approves under their own authority and must hold full access
   * to the app instance. An agent must present an authority grant it holds
   * for the same contract whose scopes include every requested scope; the
   * new grant derives from it, adds its conditions, and expires no later.
   * No other principal may approve.
   */
  issue(request: GrantRequest, decision: unknown, context: IssueContext): IssuedGrant | null {
    try {
      return this.issueInner(request, decision, context);
    } catch (e) {
      let ctx: Record<string, unknown> = {};
      try {
        ctx = readOnce(context, 'issue context');
      } catch {
        // Describe the refusal without the context.
      }
      const request = own(ctx, 'request');
      this.refusal(own(ctx, 'app'), own(ctx, 'issuer'), own(ctx, 'cause'), { check: 'issue', request: typeof request === 'string' ? request : null }, e);
      throw e;
    }
  }

  private issueInner(request: GrantRequest, decision: unknown, rawContext: IssueContext): IssuedGrant | null {
    const context = readOnce(rawContext, 'issue context');
    onlyKeys(context, ['app', 'request', 'part', 'basis', 'contract', 'origin', 'issuer', 'authority', 'cause', 'answered'], 'issue context');
    const app = readAppRef(own(context, 'app'), 'app');
    const requestName = own(context, 'request');
    if (!isName(requestName)) fail('invalid', 'the request name must be a name');
    const part = readPartPath(own(context, 'part'), 'part');
    const basis = own(context, 'basis');
    if (basis !== undefined && !isBasis(basis)) fail('invalid', 'basis must be 1 to 128 characters of letters, digits and :_=+/.-');
    const issuer = readPrincipalRef(own(context, 'issuer'), 'issuer');
    const cause = own(context, 'cause');
    if (cause !== undefined && !isId(cause)) fail('invalid', 'cause must be an id');
    const answered = own(context, 'answered');
    if (answered !== undefined && typeof answered !== 'boolean') fail('invalid', 'answered must be true or false');
    const req = readRequest(request);
    if (decision !== false && !isPlainObject(decision)) fail('invalid', 'a decision is false or an object');
    const n = readNarrowing(req, decision, 'decision');
    const now = this.clock();
    const auditBase = { app, principal: toAuditPrincipal(own(context, 'issuer')) as AuditPrincipal, ...(cause === undefined ? {} : { cause: cause as string }) };

    if (n === null) {
      const data: Record<string, unknown> = { check: 'issue', request: requestName, part: part ?? [], decision: 'declined' };
      if (answered === false) data['answered'] = false;
      this.record({ ...auditBase, kind: 'grant.deny', data, outcome: 'ok' });
      return null;
    }

    let contract: string | undefined;
    let origin: string | undefined;
    const rawContract = own(context, 'contract');
    const rawOrigin = own(context, 'origin');
    if (req.capability !== undefined) {
      if (typeof rawContract !== 'string' || !QUALIFIED_CONTRACT_RE.test(rawContract)) fail('invalid', 'a capability grant needs the contract as catalogId:contractName');
      contract = rawContract;
      if (rawOrigin !== undefined) {
        if (typeof rawOrigin !== 'string' || !ORIGIN_RE.test(rawOrigin)) fail('invalid', 'origin must be a lowercase scheme://host[:port]');
        origin = rawOrigin;
      }
    } else if (rawContract !== undefined || rawOrigin !== undefined) {
      fail('invalid', 'a code grant has no contract or origin');
    }

    const scopes = n.scopes ?? req.scopes;
    let where = mergeWhere(req.where === undefined ? [] : [req.where], n.where === undefined ? [] : [n.where]);
    let rate = n.rate ?? req.rate;
    const duration = n.duration ?? req.duration;
    let expiresAt: string | undefined;
    if (duration !== undefined) {
      expiresAt = addDuration(now.iso, duration);
      if (expiresAt === undefined) fail('invalid', `the duration ${duration} reaches beyond the year 9999`);
    }
    let parent: IssuedGrant | undefined;
    const authorityId = own(context, 'authority');

    if (issuer.kind === 'person') {
      if (authorityId !== undefined) fail('invalid', 'a person approves under their own authority and presents no authority grant');
      if (!this.holdsFullAccess(issuer, app, now.ms)) fail('forbidden', 'the approving person does not hold full access to this app');
    } else if (issuer.kind === 'agent') {
      if (req.code !== undefined) fail('forbidden', 'an agent cannot approve running code');
      if (authorityId === undefined) fail('forbidden', 'an agent must present an authority grant to approve a request');
      if (!isId(authorityId)) fail('invalid', 'authority must be a grant id');
      const a = this.grants.get(authorityId);
      if (a === undefined) fail('unknown', `no grant ${JSON.stringify(authorityId)}`);
      if (a.kind !== 'authority') fail('forbidden', 'the presented grant is not an authority grant');
      if (!sameRef(a.holder, issuer)) fail('forbidden', 'the presented authority grant is not held by the approving agent');
      this.requireValid(a, now.ms, 'the presented authority grant');
      if (a.contract !== contract) fail('forbidden', `the authority covers ${String(a.contract)}, not ${String(contract)}`);
      if (!scopesSubset(req.scopes, a.scopes)) fail('forbidden', 'the authority does not cover every requested scope');
      const chain = this.chainOf(a) as IssuedGrant[];
      const root = chain[0] as IssuedGrant;
      if (!this.holdsFullAccess(root.issuer, app, now.ms)) fail('forbidden', 'the person behind this authority does not hold full access to this app');
      where = mergeWhere(where, a.where);
      rate = rate ?? a.rate;
      expiresAt = earlier(expiresAt, a.expiresAt);
      parent = a;
    } else {
      fail('forbidden', 'only a person, or an agent holding authority, may approve a request');
    }

    // The result never exceeds the request.
    if (!scopesSubset(scopes, req.scopes)) fail('widen', 'the grant would add scopes');
    if (req.rate !== undefined && (rate === undefined || !rateNoLooser(rate, req.rate))) fail('widen', 'the grant would have a looser rate than requested');
    if (req.duration !== undefined) {
      const limit = addDuration(now.iso, req.duration);
      if (expiresAt === undefined || limit === undefined || toMs(expiresAt) > toMs(limit)) fail('widen', 'the grant would outlive the requested duration');
    }
    if (expiresAt !== undefined && toMs(expiresAt) <= now.ms) fail('invalid', 'the grant would expire immediately');

    const id = this.freshId();
    const g: IssuedGrant = {
      id,
      kind: req.capability !== undefined ? 'capability' : 'code',
      app,
      request: requestName,
      where,
      holder: appPrincipal(app),
      issuer,
      issuedAt: now.iso,
    };
    if (part !== undefined) g.part = part;
    if (basis !== undefined) g.basis = basis as string;
    if (req.capability !== undefined) {
      g.capability = req.capability;
      g.contract = contract as string;
      if (origin !== undefined) g.origin = origin;
      g.scopes = [...(scopes as string[])];
    } else {
      g.code = req.code as string;
    }
    if (rate !== undefined) g.rate = { ...rate };
    if (parent !== undefined) g.parent = parent.id;
    if (expiresAt !== undefined) g.expiresAt = expiresAt;
    const frozen = deepFreeze(readGrant(cloneJson(g)));
    if (parent !== undefined) checkDerivation(parent, frozen, 'widen');
    this.record({ ...auditBase, kind: 'grant.issue', data: { grant: cloneJson(frozen) }, outcome: 'ok' });
    this.commit(frozen);
    return frozen;
  }

  /**
   * Gives a principal access to an app instance. The issuer must be a
   * person. The first access grant of an instance is the installing
   * person's own root grant (issuer and holder are the same person). After
   * that, the issuer must hold a valid access grant that covers what is
   * given, and the new grant derives from it, so revoking the issuer's
   * access revokes it too.
   */
  grantAccess(app: AppRef, to: Principal | PrincipalRef, spec: AccessSpec, issuer: Principal | PrincipalRef, options: AuditOptions = {}): IssuedGrant {
    try {
      return this.grantAccessInner(app, to, spec, issuer, options);
    } catch (e) {
      this.refusal(app, issuer, causeOf(options), { check: 'grantAccess' }, e);
      throw e;
    }
  }

  private grantAccessInner(app: AppRef, to: Principal | PrincipalRef, spec: AccessSpec, issuer: Principal | PrincipalRef, options: AuditOptions): IssuedGrant {
    const appRef = readAppRef(app, 'app');
    const holder = readPrincipalRef(to, 'to');
    const by = readPrincipalRef(issuer, 'issuer');
    const cause = readCause(options);
    if (!isPlainObject(spec)) fail('invalid', 'access needs actions and resources');
    onlyKeys(spec, ['actions', 'resources', 'expiresAt'], 'access');
    const actions = readActionList(own(spec, 'actions'), 'actions', 'invalid');
    const resources = readActionList(own(spec, 'resources'), 'resources', 'invalid');
    const now = this.clock();
    const rawExpiry = own(spec, 'expiresAt');
    let expiresAt = rawExpiry === undefined ? undefined : readDateTime(rawExpiry, 'expiresAt', 'invalid');
    if (expiresAt !== undefined && toMs(expiresAt) <= now.ms) fail('invalid', 'expiresAt must be in the future');
    if (by.kind !== 'person') fail('forbidden', 'only a person may give access to an app');

    let parent: IssuedGrant | undefined;
    let rate: Rate | undefined;
    const ofApp = [...this.grants.values()].filter((g) => g.kind === 'access' && sameApp(g.app, appRef));
    const covering = this.ordered(
      ofApp.filter(
        (g) =>
          sameRef(g.holder, by) &&
          this.validityAt(g, now.ms).valid &&
          listSubset(actions, g.actions) &&
          listSubset(resources, g.resources) &&
          (rawExpiry === undefined || g.expiresAt === undefined || toMs(expiresAt as string) <= toMs(g.expiresAt)),
      ),
    );
    // Prefer the longest-lived covering grant, so the new access lasts as long as the issuer's.
    parent = covering[covering.length - 1];
    if (parent !== undefined) {
      expiresAt = earlier(expiresAt, parent.expiresAt);
      rate = parent.rate;
    } else {
      // A root grant: the installing person's own, on an instance that has never had access,
      // or renewed by a person who held an earlier root grant of this instance.
      const reinstall = ofApp.some((g) => g.parent === undefined && sameRef(g.holder, by));
      if (ofApp.length > 0 && !reinstall) fail('forbidden', 'the issuer does not hold access that covers what is given');
      if (!sameRef(holder, by)) fail('forbidden', 'a root access grant must be held by the person who issues it');
    }
    const id = this.freshId();
    const g: IssuedGrant = { id, kind: 'access', app: appRef, actions, resources, where: [], holder, issuer: by, issuedAt: now.iso };
    if (parent !== undefined) g.parent = parent.id;
    if (rate !== undefined) g.rate = { ...rate };
    if (expiresAt !== undefined) g.expiresAt = expiresAt;
    const frozen = deepFreeze(readGrant(cloneJson(g)));
    if (parent !== undefined) checkDerivation(parent, frozen, 'widen');
    this.record({
      app: appRef,
      kind: parent === undefined ? 'grant.issue' : 'grant.delegate',
      principal: toAuditPrincipal(issuer) as AuditPrincipal,
      ...(cause === undefined ? {} : { cause }),
      data: { grant: cloneJson(frozen) },
      outcome: 'ok',
    });
    this.commit(frozen);
    return frozen;
  }

  /**
   * Gives a principal authority to approve capability requests for one
   * contract, within the given scopes, conditions, rate and expiry. Only a
   * person may create a root authority grant. The authority's rate counts
   * every operation made under grants approved with it.
   */
  grantAuthority(to: Principal | PrincipalRef, spec: AuthoritySpec, issuer: Principal | PrincipalRef, options: AuditOptions = {}): IssuedGrant {
    try {
      const holder = readPrincipalRef(to, 'to');
      const by = readPrincipalRef(issuer, 'issuer');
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
      const id = this.freshId();
      const g: IssuedGrant = { id, kind: 'authority', contract, scopes, where, holder, issuer: by, issuedAt: now.iso };
      if (rawRate !== undefined) g.rate = readRate(rawRate, 'rate');
      if (expiresAt !== undefined) g.expiresAt = expiresAt;
      const frozen = deepFreeze(readGrant(cloneJson(g)));
      this.record({ app: null, kind: 'grant.issue', principal: toAuditPrincipal(issuer) as AuditPrincipal, ...(cause === undefined ? {} : { cause }), data: { grant: cloneJson(frozen) }, outcome: 'ok' });
      this.commit(frozen);
      return frozen;
    } catch (e) {
      this.refusal(null, issuer, causeOf(options), { check: 'grantAuthority' }, e);
      throw e;
    }
  }

  // Delegation

  /**
   * Derives a narrower grant from one `by` holds, for `to`. The result keeps
   * the parent's app, request, part, basis, capability, contract, origin and
   * code module; its scopes, actions and resources are subsets; its conditions
   * are the parent's plus any added; its rate is no looser (the parent's
   * when not given); and it expires no later. Any attempt to widen throws.
   * Capability and code grants are held by their app instance and can only
   * be narrowed for that same holder.
   */
  delegate(grantId: string, to: Principal | PrincipalRef, narrowing: DelegationNarrowing, by: Principal | PrincipalRef, options: AuditOptions = {}): IssuedGrant {
    try {
      return this.delegateInner(grantId, to, narrowing, by, options);
    } catch (e) {
      const parent = typeof grantId === 'string' ? this.grants.get(grantId) : undefined;
      this.refusal(parent?.app, by, causeOf(options), { check: 'delegate', grant: typeof grantId === 'string' ? grantId : null }, e);
      throw e;
    }
  }

  private delegateInner(grantId: string, to: Principal | PrincipalRef, narrowing: DelegationNarrowing, by: Principal | PrincipalRef, options: AuditOptions): IssuedGrant {
    if (!isId(grantId)) fail('invalid', 'grant id must be a string');
    const parent = this.grants.get(grantId);
    if (parent === undefined) fail('unknown', `no grant ${JSON.stringify(grantId)}`);
    const holder = readPrincipalRef(to, 'to');
    const delegator = readPrincipalRef(by, 'by');
    const cause = readCause(options);
    if (!sameRef(delegator, parent.holder)) fail('forbidden', 'only the holder of a grant may delegate it');
    const now = this.clock();
    this.requireValid(parent, now.ms, 'the grant being delegated');
    if ((parent.kind === 'capability' || parent.kind === 'code') && !sameRef(holder, parent.holder)) {
      fail('forbidden', 'capability and code grants stay with their app instance');
    }
    if (!isPlainObject(narrowing)) fail('invalid', 'narrowing must be an object');
    onlyKeys(narrowing, NARROWING_KEYS[parent.kind], 'narrowing', 'widen');

    const id = this.freshId();
    const child: IssuedGrant = { id, kind: parent.kind, where: [...parent.where], holder, issuer: delegator, parent: parent.id, issuedAt: now.iso };
    if (parent.app !== undefined) child.app = { ...parent.app };
    if (parent.request !== undefined) child.request = parent.request;
    if (parent.part !== undefined) child.part = [...parent.part];
    if (parent.basis !== undefined) child.basis = parent.basis;
    if (parent.capability !== undefined) child.capability = parent.capability;
    if (parent.contract !== undefined) child.contract = parent.contract;
    if (parent.origin !== undefined) child.origin = parent.origin;
    if (parent.code !== undefined) child.code = parent.code;

    const scopes = own(narrowing, 'scopes');
    if (parent.scopes !== undefined) {
      if (scopes === undefined) child.scopes = [...parent.scopes];
      else {
        const list = readUniqueList(scopes, isScope, 'scopes', { nonEmpty: true });
        for (const s of list) if (!parent.scopes.includes(s)) fail('widen', `the scope ${JSON.stringify(s)} is not in the parent grant`);
        child.scopes = list;
      }
    }
    for (const field of ['actions', 'resources'] as const) {
      const pv = parent[field];
      if (pv === undefined) continue;
      const raw = own(narrowing, field);
      if (raw === undefined) {
        child[field] = pv === '*' ? '*' : [...pv];
        continue;
      }
      const list = readActionList(raw, field, 'invalid');
      if (!listSubset(list, pv)) fail('widen', `${field} would include more than the parent grant`);
      child[field] = list;
    }
    const added = readWhereList(own(narrowing, 'where'), 'where', 'invalid');
    child.where = mergeWhere(parent.where, added);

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
    const frozen = deepFreeze(readGrant(cloneJson(child)));
    checkDerivation(parent, frozen, 'widen');
    this.record({
      app: parent.app === undefined ? null : { ...parent.app },
      kind: 'grant.delegate',
      principal: toAuditPrincipal(by) as AuditPrincipal,
      ...(cause === undefined ? {} : { cause }),
      data: { grant: cloneJson(frozen), parent: parent.id },
      outcome: 'ok',
    });
    this.commit(frozen);
    return frozen;
  }

  // Revocation

  /**
   * Revokes a grant. Every descendant becomes invalid at once, because
   * validity requires every ancestor to be valid. Permitted for the grant's
   * holder and issuer, and for the holder or issuer of any ancestor.
   * Returns the ids of the grant and its descendants. Revoking a revoked
   * grant changes nothing. The revocation takes effect even if recording
   * it fails; the recording error is then rethrown.
   */
  revoke(grantId: string, by: Principal | PrincipalRef, options: AuditOptions = {}): string[] {
    let revoker: PrincipalRef;
    let g: IssuedGrant | undefined;
    let cause: string | undefined;
    let now: Now;
    try {
      if (!isId(grantId)) fail('invalid', 'grant id must be a string');
      g = this.grants.get(grantId);
      if (g === undefined) fail('unknown', `no grant ${JSON.stringify(grantId)}`);
      revoker = readPrincipalRef(by, 'by');
      cause = readCause(options);
      const chain = this.chainOf(g) ?? [g];
      const allowed = chain.some((a) => sameRef(a.holder, revoker) || sameRef(a.issuer, revoker));
      if (!allowed) fail('forbidden', 'only the holder or issuer of this grant or of one of its ancestors may revoke it');
      now = this.clock();
    } catch (e) {
      this.refusal(g?.app, by, causeOf(options), { check: 'revoke', grant: typeof grantId === 'string' ? grantId : null }, e);
      throw e;
    }
    const affected = [g.id, ...this.descendantIds(g.id)];
    if (g.revokedAt !== undefined) return affected;
    const updated = deepFreeze(inFieldOrder({ ...(cloneJson(g) as IssuedGrant), revokedAt: now.iso }));
    this.grants.set(g.id, updated);
    this.usage.delete(g.id);
    this.record({
      app: g.app === undefined ? null : { ...g.app },
      kind: 'grant.revoke',
      principal: toAuditPrincipal(by) as AuditPrincipal,
      ...(cause === undefined ? {} : { cause }),
      data: { grant: g.id, descendants: affected.slice(1) },
      outcome: 'ok',
    });
    return affected;
  }

  // Authorization

  /**
   * Authorizes one capability operation for an app. Candidates are
   * capability grants held by the app instance for exactly this app, alias
   * and part path (and contract, when the check names one) that include the
   * scope. They are tried in order of
   * earliest expiry (grants without expiry last), then earliest issue, then
   * id; the first that passes every check is used. Every grant in its chain
   * must be valid and include the scope, every condition in the chain must
   * be exactly `true` with `{ input, env }` in scope, and every rate in the
   * chain must have room. On success the use is recorded against every rate
   * in the chain.
   */
  authorizeOperation(check: OperationCheck): AuthorizationResult {
    return this.guard(check, 'operation', (now, c) => {
      onlyKeys(c, ['app', 'capability', 'scope', 'input', 'env', 'part', 'contract', 'cause'], 'operation check');
      const app = readAppRef(own(c, 'app'), 'app');
      const capability = own(c, 'capability');
      const scope = own(c, 'scope');
      if (!isName(capability) || !isScope(scope)) fail('invalid', 'operation check needs a capability alias and a scope');
      const part = readPartPath(own(c, 'part'), 'part');
      const contract = readCheckContract(own(c, 'contract'));
      const holder = appPrincipal(app);
      const candidates = [...this.grants.values()].filter(
        (g) =>
          g.kind === 'capability' &&
          sameApp(g.app, app) &&
          sameRef(g.holder, holder) &&
          g.capability === capability &&
          (contract === undefined || g.contract === contract) &&
          samePath(g.part, part) &&
          (g.scopes ?? []).includes(scope),
      );
      return this.choose(candidates, now, {
        covers: (g) => (g.kind === 'capability' || g.kind === 'authority') && (g.scopes ?? []).includes(scope),
        input: own(c, 'input'),
        env: own(c, 'env'),
        none: `no grant lets ${capability} use ${scope}`,
      });
    });
  }

  /**
   * Decides whether one capability event may be delivered to an app. The
   * candidates and the chain checks are those of `authorizeOperation`, with
   * the event payload standing in for the operation input: a grant narrowed
   * by a condition lets through only the events whose payload satisfies it,
   * and a condition that cannot be evaluated against the payload withholds
   * the event. Delivery is not a use, so rates are neither checked nor
   * consumed. A withheld event is the host filtering, not the app being
   * refused, so nothing is written to the audit log here; the caller records
   * what it needs.
   */
  authorizeEvent(check: EventCheck): AuthorizationResult {
    try {
      const c = readOnce(check, 'event check');
      const now = this.clock();
      onlyKeys(c, ['app', 'capability', 'scope', 'payload', 'env', 'part', 'contract'], 'event check');
      const app = readAppRef(own(c, 'app'), 'app');
      const capability = own(c, 'capability');
      const scope = own(c, 'scope');
      if (!isName(capability) || !isScope(scope)) fail('invalid', 'event check needs a capability alias and a scope');
      const part = readPartPath(own(c, 'part'), 'part');
      const contract = readCheckContract(own(c, 'contract'));
      const holder = appPrincipal(app);
      const candidates = [...this.grants.values()].filter(
        (g) =>
          g.kind === 'capability' &&
          sameApp(g.app, app) &&
          sameRef(g.holder, holder) &&
          g.capability === capability &&
          (contract === undefined || g.contract === contract) &&
          samePath(g.part, part) &&
          (g.scopes ?? []).includes(scope),
      );
      return this.choose(candidates, now, {
        covers: (g) => (g.kind === 'capability' || g.kind === 'authority') && (g.scopes ?? []).includes(scope),
        input: own(c, 'payload'),
        env: own(c, 'env'),
        none: `no grant lets ${capability} deliver events under ${scope}`,
        unmetered: true,
      });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return { allowed: false, code: 'grant.denied', reason: e instanceof GrantError ? message : `refused after an unexpected error: ${message}` };
    }
  }

  /**
   * Authorizes a network request the host would make to present or run the
   * app (core section 6.3): a capability grant whose origin equals the
   * request's origin and whose scopes include the egress read scope. Its
   * conditions see `input = { path, query }`. The caller maps a refusal to
   * `egress.denied`.
   */
  authorizeEgress(check: EgressCheck): AuthorizationResult {
    return this.guard(check, 'egress', (now, c) => {
      onlyKeys(c, ['app', 'origin', 'path', 'query', 'env', 'scope', 'part', 'cause'], 'egress check');
      const app = readAppRef(own(c, 'app'), 'app');
      const origin = own(c, 'origin');
      const path = own(c, 'path');
      const scope = own(c, 'scope');
      if (typeof origin !== 'string' || !ORIGIN_RE.test(origin)) fail('invalid', 'origin must be a lowercase scheme://host[:port]');
      if (typeof path !== 'string') fail('invalid', 'path must be a string');
      if (!isScope(scope)) fail('invalid', 'egress check needs the read scope');
      const part = readPartPath(own(c, 'part'), 'part');
      const holder = appPrincipal(app);
      const candidates = [...this.grants.values()].filter(
        (g) =>
          g.kind === 'capability' &&
          sameApp(g.app, app) &&
          sameRef(g.holder, holder) &&
          g.origin === origin &&
          samePath(g.part, part) &&
          (g.scopes ?? []).includes(scope),
      );
      const query = own(c, 'query');
      const input: Record<string, unknown> = { path };
      if (query !== undefined) input.query = query;
      return this.choose(candidates, now, {
        covers: (g) => (g.kind === 'capability' || g.kind === 'authority') && (g.scopes ?? []).includes(scope),
        input,
        env: own(c, 'env'),
        none: `no grant permits requests to ${origin}`,
      });
    });
  }

  /** Authorizes running a code module, for exactly this app and part path. */
  authorizeCode(check: CodeCheck): AuthorizationResult {
    return this.guard(check, 'code', (now, c) => {
      onlyKeys(c, ['app', 'module', 'part', 'cause'], 'code check');
      const app = readAppRef(own(c, 'app'), 'app');
      const module = own(c, 'module');
      if (!isName(module)) fail('invalid', 'module must be a name');
      const part = readPartPath(own(c, 'part'), 'part');
      const holder = appPrincipal(app);
      const candidates = [...this.grants.values()].filter(
        (g) => g.kind === 'code' && sameApp(g.app, app) && sameRef(g.holder, holder) && g.code === module && samePath(g.part, part),
      );
      return this.choose(candidates, now, { covers: (g) => g.kind === 'code' && g.code === module, none: `no grant lets the app run ${module}` });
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
    return this.guard(check, what, (now, c) => {
      onlyKeys(c, ['app', 'principal', what, 'cause'], `${what} check`);
      const app = readAppRef(own(c, 'app'), 'app');
      const principal = own(c, 'principal');
      const ref = readPrincipalRef(principal, 'principal');
      const behalf = behalfChain(principal as Principal);
      if (behalf === null) fail('invalid', 'the onBehalfOf chain of the principal is malformed, cyclic or too deep');
      const name = own(c, what);
      if (!isName(name)) fail('invalid', `${what} must be a name`);
      const field = what === 'action' ? 'actions' : 'resources';
      const candidates = [...this.grants.values()].filter(
        (g) => g.kind === 'access' && sameApp(g.app, app) && sameRef(g.holder, ref) && listCovers(g[field], name),
      );
      return this.choose(candidates, now, {
        covers: (g) => g.kind === 'access' && sameApp(g.app, app) && listCovers(g[field], name),
        extra: (chain) => behalfFailure(chain, behalf),
        none: `no access grant lets this principal ${what === 'action' ? 'invoke' : 'read'} ${name}`,
      });
    });
  }

  /**
   * The union of what the principal's currently valid access grants to this
   * app instance cover: exactly the actions `authorizeAction` and the
   * resources `authorizeResource` would allow at this instant, with the same
   * validity, chain and `onBehalfOf` checks. Rates are not consulted, so a
   * grant that has used up its window still counts here while a use is
   * refused with `grant.rateLimited`; nothing is consumed. Writes nothing to
   * the audit log and never throws: a malformed argument or a broken clock
   * yields empty lists. Lists are sorted by code point.
   */
  effectiveAccess(app: AppRef, principal: Principal): EffectiveAccess {
    const none = (): EffectiveAccess => ({ actions: [], resources: [] });
    try {
      const appRef = readAppRef(app, 'app');
      const ref = readPrincipalRef(principal, 'principal');
      const behalf = behalfChain(principal);
      if (behalf === null) return none();
      const now = this.clock();
      let actions: Set<string> | '*' = new Set();
      let resources: Set<string> | '*' = new Set();
      for (const g of this.grants.values()) {
        if (g.kind !== 'access' || !sameApp(g.app, appRef) || !sameRef(g.holder, ref)) continue;
        const chain = this.chainOf(g);
        if (chain === null) continue;
        if (chain.some((a) => this.ownState(a, now.ms) !== null)) continue;
        if (!chain.every((a) => a.kind === 'access' && sameApp(a.app, appRef))) continue;
        if (behalfFailure(chain, behalf) !== null) continue;
        const conditions = mergeWhere(...chain.map((a) => a.where));
        if (conditions.length > 0 && !whereHolds(conditions, undefined, undefined).ok) continue;
        let a: string[] | '*' = '*';
        let r: string[] | '*' = '*';
        for (const link of chain) {
          a = intersectList(a, link.actions);
          r = intersectList(r, link.resources);
        }
        if (a === '*') actions = '*';
        else if (actions !== '*') for (const x of a) actions.add(x);
        if (r === '*') resources = '*';
        else if (resources !== '*') for (const x of r) resources.add(x);
      }
      const sorted = (s: Set<string> | '*'): string[] | '*' => (s === '*' ? '*' : [...s].sort(compareCodePoints));
      return { actions: sorted(actions), resources: sorted(resources) };
    } catch {
      return none();
    }
  }

  /**
   * Runs an authorization, turning any failure into a refusal and recording
   * refusals. The check's own data properties are copied once up front, so
   * accessors are refused and nothing is read twice.
   */
  private guard(check: unknown, what: string, run: (now: Now, c: Record<string, unknown>) => AuthorizationResult): AuthorizationResult {
    let result: AuthorizationResult;
    let c: Record<string, unknown> = {};
    try {
      c = readOnce(check, `${what} check`);
      const now = this.clock();
      result = run(now, c);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      result = { allowed: false, code: 'grant.denied', reason: e instanceof GrantError ? message : `refused after an unexpected error: ${message}` };
    }
    if (!result.allowed) {
      try {
        const data: Record<string, unknown> = { check: what };
        for (const key of ['capability', 'contract', 'scope', 'origin', 'path', 'module', 'part', 'action', 'resource']) {
          const v = own(c, key);
          if (typeof v === 'string' || (Array.isArray(v) && v.every((x) => typeof x === 'string'))) data[key] = v;
        }
        // The message never names a grant; the record does.
        if (result.grantId !== undefined) data['grant'] = result.grantId;
        const app = own(c, 'app');
        const principal = own(c, 'principal') ?? (isAppRef(app) ? appPrincipal(app) : undefined);
        this.refusal(app, principal, own(c, 'cause'), data, { code: result.code, message: result.reason });
      } catch {
        // A refusal stands even if it cannot be described or recorded.
      }
    }
    return result;
  }

  private choose(
    candidates: IssuedGrant[],
    now: Now,
    opts: {
      covers: (g: IssuedGrant) => boolean;
      extra?: (chain: IssuedGrant[]) => string | null;
      input?: unknown;
      env?: unknown;
      none: string;
      /** When true, rates are neither checked nor consumed. */
      unmetered?: boolean;
    },
  ): AuthorizationResult {
    let best: Attempt | undefined;
    /** Plain JSON copies of input and env, made once and only when a condition needs them; `null` when they are not JSON. */
    let data: { input: unknown; env: unknown } | null | undefined;
    let dataError = '';
    const note = (a: Attempt): void => {
      if (best === undefined || CODE_RANK[a.code] > CODE_RANK[best.code]) best = a;
    };
    for (const g of this.ordered(candidates)) {
      const chain = this.chainOf(g);
      if (chain === null) {
        note({ code: 'grant.denied', reason: 'the grant for this use has a broken chain', grant: g.id });
        continue;
      }
      let failed: Attempt | undefined;
      for (const a of chain) {
        const s = this.ownState(a, now.ms);
        if (s === 'expired') failed = failed ?? { code: 'grant.expired', reason: a === g ? 'the grant for this use has expired' : 'a grant the grant for this use derives from has expired', grant: g.id };
        else if (s === 'revoked') failed = { code: 'grant.denied', reason: a === g ? 'the grant for this use was revoked' : 'a grant the grant for this use derives from was revoked', grant: g.id };
        else if (s === 'notYetValid') failed = { code: 'grant.denied', reason: 'the grant for this use is not valid yet', grant: g.id };
        if (failed !== undefined && failed.code === 'grant.denied') break;
      }
      if (failed !== undefined) {
        note(failed);
        continue;
      }
      if (!chain.every((a) => opts.covers(a))) {
        note({ code: 'grant.denied', reason: 'the grant for this use derives from a grant that does not cover it', grant: g.id });
        continue;
      }
      if (opts.extra !== undefined) {
        const why = opts.extra(chain);
        if (why !== null) {
          note({ code: 'grant.denied', reason: why, grant: g.id });
          continue;
        }
      }
      const conditions = mergeWhere(...chain.map((a) => a.where));
      if (conditions.length > 0 && data === undefined) {
        try {
          data = { input: opts.input === undefined ? undefined : cloneJson(opts.input), env: opts.env === undefined ? undefined : cloneJson(opts.env) };
        } catch (e) {
          data = null;
          dataError = e instanceof Error ? e.message : String(e);
        }
      }
      if (data === null) {
        note({ code: 'grant.denied', reason: `the input or environment is not plain data (${dataError})`, grant: g.id });
        continue;
      }
      const w = conditions.length === 0 ? ({ ok: true } as const) : whereHolds(conditions, data?.input, data?.env);
      if (!w.ok) {
        note({ code: 'grant.denied', reason: w.reason, grant: g.id });
        continue;
      }
      if (opts.unmetered === true) return { allowed: true, grant: g };
      const limited = chain.find((a) => a.rate !== undefined && this.inWindow(a, now.ms) >= a.rate.count);
      if (limited !== undefined) {
        note({ code: 'grant.rateLimited', reason: limited === g ? 'the grant for this use has reached its rate limit' : 'a grant the grant for this use derives from has reached its rate limit', grant: g.id });
        continue;
      }
      for (const a of chain) if (a.rate !== undefined) this.recordUse(a, now);
      return { allowed: true, grant: g };
    }
    const b = best as Attempt | undefined;
    if (b === undefined) return { allowed: false, code: 'grant.denied', reason: opts.none };
    return b.grant === undefined ? { allowed: false, code: b.code, reason: b.reason } : { allowed: false, code: b.code, reason: b.reason, grantId: b.grant };
  }

  private inWindow(g: IssuedGrant, ms: number): number {
    const uses = this.usage.get(g.id);
    if (uses === undefined) return 0;
    const live = uses.filter((u) => u.until > ms);
    if (live.length !== uses.length) {
      if (live.length === 0) this.usage.delete(g.id);
      else this.usage.set(g.id, live);
    }
    return live.length;
  }

  private recordUse(g: IssuedGrant, now: Now): void {
    const per = (g.rate as Rate).per;
    const end = addDuration(now.iso, per);
    const until = end === undefined ? Infinity : toMs(end);
    const uses = this.usage.get(g.id) ?? [];
    uses.push({ at: now.iso, until });
    this.usage.set(g.id, uses);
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
      if (filter.part !== undefined && !samePath(g.part, filter.part)) return false;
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
    return this.descendantIds(id).map((k) => this.grants.get(k) as IssuedGrant);
  }

  /** Whether the grant is valid now, or why not. */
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

  /** A JSON copy of every grant and of the rate-window usage. */
  snapshot(): GrantSnapshot {
    const usage: Record<string, string[]> = {};
    for (const [id, uses] of this.usage) {
      if (uses.length > 0) Object.defineProperty(usage, id, { value: uses.map((u) => u.at), enumerable: true, writable: true, configurable: true });
    }
    return { format: 'oad-grants', version: 1, grants: [...this.grants.values()].map((g) => cloneJson(g) as IssuedGrant), usage };
  }

  /**
   * Replaces the store's contents with a snapshot after checking its
   * integrity: known shapes only, unique ids, every parent present and
   * earlier, no cycles, root grants issued by a person, and every derived
   * grant issued by its parent's holder and no wider than its parent.
   * Usage must name rate-limited grants and hold UTC datetimes. Throws a
   * `GrantError` with reason `tampered` and leaves the store unchanged if
   * any check fails.
   */
  restore(snapshot: unknown): void {
    const r: GrantErrorReason = 'tampered';
    if (!isPlainObject(snapshot)) fail(r, 'a grant snapshot must be an object');
    onlyKeys(snapshot, ['format', 'version', 'grants', 'usage'], 'grant snapshot', r);
    if (own(snapshot, 'format') !== 'oad-grants' || own(snapshot, 'version') !== 1) fail(r, 'not an oad-grants version 1 snapshot');
    const rawGrants = own(snapshot, 'grants');
    if (!Array.isArray(rawGrants)) fail(r, 'grants must be an array');
    const grants = new Map<string, IssuedGrant>();
    const children = new Map<string, string[]>();
    for (const item of rawGrants) {
      const g = readGrant(item);
      if (grants.has(g.id)) fail(r, `duplicate grant id ${JSON.stringify(g.id)}`);
      if (g.parent === undefined) {
        if (g.issuer.kind !== 'person') fail(r, `root grant ${g.id} was not issued by a person`);
        if (g.kind === 'access' && !sameRef(g.holder, g.issuer)) fail(r, `root access grant ${g.id} is not held by the person who issued it`);
      } else {
        const p = grants.get(g.parent);
        if (p === undefined) fail(r, `grant ${g.id} names a parent that is not earlier in the snapshot`);
        if (p.id === g.id) fail(r, `grant ${g.id} is its own parent`);
        checkDerivation(p, g, r);
        const kids = children.get(p.id) ?? [];
        kids.push(g.id);
        children.set(p.id, kids);
      }
      grants.set(g.id, deepFreeze(g));
    }
    // Parents always precede children, so the parent graph is acyclic; check anyway.
    for (const g of grants.values()) {
      const seen = new Set<string>();
      for (let cur: IssuedGrant | undefined = g; cur !== undefined; cur = cur.parent === undefined ? undefined : grants.get(cur.parent)) {
        if (seen.has(cur.id)) fail(r, `grant ${g.id} is part of a cycle`);
        seen.add(cur.id);
      }
    }
    const rawUsage = own(snapshot, 'usage');
    if (!isPlainObject(rawUsage)) fail(r, 'usage must be an object');
    const usage = new Map<string, Use[]>();
    for (const id of Object.keys(rawUsage)) {
      const g = grants.get(id);
      if (g === undefined || g.rate === undefined) fail(r, `usage names ${JSON.stringify(id)}, which is not a rate-limited grant`);
      const list = own(rawUsage, id);
      if (!Array.isArray(list)) fail(r, 'usage entries must be arrays');
      const uses: Use[] = [];
      for (const at of list) {
        const iso = readStoredDateTime(at, 'usage time');
        const end = addDuration(iso, g.rate.per);
        uses.push({ at: iso, until: end === undefined ? Infinity : toMs(end) });
      }
      if (uses.length > 0) usage.set(id, uses);
    }
    this.grants = grants;
    this.children = children;
    this.usage = usage;
  }
}

/** The optional `contract` of an operation or event check. */
function readCheckContract(v: unknown): string | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || !QUALIFIED_CONTRACT_RE.test(v)) fail('invalid', 'contract must be catalogId:contractName');
  return v;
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
